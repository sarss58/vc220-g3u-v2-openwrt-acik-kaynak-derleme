// SPDX-License-Identifier: GPL-2.0
/*
 * ecnt_dmt_wrapper.c - TP-Link VC220-G3u v2 (EcoNet EN751221) için
 * Linux 2.6.36 tc3162_dmt.ko VDSL2/ADSL2+ PHY ikilisini Linux 6.12
 * çekirdeğine bağlayan ABI uyumluluk ve kanca katmanı.
 */

#include <linux/module.h>
#include <linux/kernel.h>
#include <linux/init.h>
#include <linux/slab.h>
#include <linux/spinlock.h>
#include <linux/interrupt.h>
#include <linux/hrtimer.h>
#include <linux/io.h>
#include <linux/workqueue.h>
#include <linux/kthread.h>
#include <linux/sched.h>
#include <linux/sched/signal.h>
#include <linux/sched/task_stack.h>
#include <linux/etherdevice.h>
#include <linux/delay.h>
#include <linux/skbuff.h>
#include <linux/netdevice.h>
#include <linux/proc_fs.h>
#include <linux/seq_file.h>
#include <linux/random.h>
#include <linux/of.h>
#include <linux/of_irq.h>
#include <linux/hash.h>
#include <linux/uaccess.h>
#include <linux/version.h>
#include <linux/leds.h>
#include <linux/ktime.h>

/* tc3162_dmt.ko içindeki yeniden adlandırılmış giriş/çıkış noktaları */
extern int ecnt_dmt_core_init(void);
extern void ecnt_dmt_core_exit(void);
/* Doğrudan metrik okuması için tc3162_dmt.ko sembolleri (prepare_dmt_obj.sh) */
extern u8 aoc_us_bitswap;
extern u8 aoc_ds_bitswap;
extern void *ecnt_dmt_ghs_ctx_ptr;
extern void *ecnt_dmt_vdsl2_ctx_ptr;

struct ecnt_dsl_ops;
struct ecnt_vdsl_ops;

/* -Werror=missing-prototypes uyumluluğu için ileri bildirimler */
void *ecnt_shim_kmalloc(size_t size, unsigned int flags_26);
void ecnt_shim_kfree(const void *ptr);
unsigned long ecnt_shim_spin_lock_irqsave(void *legacy_lock);
void ecnt_shim_spin_unlock_irqrestore(void *legacy_lock, unsigned long flags);
struct task_struct *ecnt_shim_kthread_create(int (*threadfn)(void *data),
					     void *data,
					     const char *namefmt, ...);
int ecnt_shim_kthread_should_stop(void);
void ecnt_shim_set_user_nice(struct task_struct *p, long nice);
int ecnt_shim_wake_up_process(struct task_struct *p);
void ecnt_shim_schedule(void);
long ecnt_shim_schedule_timeout(long ticks_10ms);
long ecnt_shim_schedule_timeout_interruptible(long ticks_10ms);
void ecnt_shim_delay1ms(unsigned int ms);
void ecnt_shim_delayDmtSymbols(unsigned int syms);
void ecnt_shim_linux_pause(int ms);
void ecnt_shim_tasklet_init(void *legacy_t, void (*func)(unsigned long),
			    unsigned long data);
void ecnt_shim_tasklet_hi_schedule(void *legacy_t);
int ecnt_shim_request_threaded_irq(unsigned int irq, irq_handler_t handler,
				   irq_handler_t thread_fn,
				   unsigned long irqflags, const char *devname,
				   void *dev_id);
const void *ecnt_shim_free_irq(unsigned int irq, void *dev_id);
struct sk_buff *ecnt_shim_dev_alloc_skb(unsigned int length);
void ecnt_shim_consume_skb(struct sk_buff *skb);
u32 ecnt_shim_random32(void);
int ecnt_shim_printk(const char *fmt, ...);
void *ecnt_shim_create_proc_entry(const char *name, umode_t mode,
				  struct proc_dir_entry *parent);
void ecnt_shim_remove_proc_entry(const char *name,
				 struct proc_dir_entry *parent);
int ecnt_shim_prom_printf(const char *fmt, ...);
void ecnt_shim_uartMacPutchar(char c);
u32 ecnt_shim_GetIpAddr(void);
const u8 *ecnt_shim_GetMacAddr(void);
void ecnt_shim_TCConsole(int enable);
int ecnt_shim_macSend(u32 chan, struct sk_buff *skb);
typedef void (*ecnt_dsl_event_cb_t)(int event, int arg);
int ecnt_dmt_set_no_dummy_rw(int enable);
int ecnt_dmt_register_event_cb(ecnt_dsl_event_cb_t cb);
void ecnt_dmt_unregister_event_cb(void);
int ecnt_dmt_get_last_event(void);
int ecnt_shim_cmd_reg_add(const char *name, void *cmd);
int ecnt_shim_cmdparse(void *cmds, char *line, void *p);
int ecnt_shim_subcmd(void *cmds, int argc, char *argv[], void *p);
int adsl_dev_ops_register(struct ecnt_dsl_ops *ops);
void adsl_dev_ops_deregister(void);
int vdsl_dev_ops_register(struct ecnt_vdsl_ops *ops);
void vdsl_dev_ops_deregister(void);
int dslEventNotify(int event, int arg);
static noinline void ecnt_check_dmtd_stack(const char *tag, void *caller);

/* --------------------------------------------------------------------------
 * 1. Bellek ve Spinlock ABI Uyumluluğu
 * -------------------------------------------------------------------------- */

void *ecnt_shim_kmalloc(size_t size, unsigned int flags_26)
{
	/* Linux 2.6.36 GFP_KERNEL = 0xd0, GFP_ATOMIC = 0x20 */
	gfp_t gfp = (flags_26 == 0xd0 && !in_atomic()) ? GFP_KERNEL : GFP_ATOMIC;
	ecnt_check_dmtd_stack("kmalloc", __builtin_return_address(0));
	return kmalloc(size, gfp);
}
EXPORT_SYMBOL(ecnt_shim_kmalloc);

void ecnt_shim_kfree(const void *ptr)
{
	kfree(ptr);
}
EXPORT_SYMBOL(ecnt_shim_kfree);

#define ECNT_LOCK_SLOTS 64
struct ecnt_lock_slot {
	void *key;
	spinlock_t lock;
	int held;
	int owner_cpu;
};

static struct ecnt_lock_slot ecnt_dmt_locks[ECNT_LOCK_SLOTS];
static DEFINE_SPINLOCK(ecnt_dmt_lock_alloc);
static atomic_t ecnt_dmt_lock_count = ATOMIC_INIT(0);

static void ecnt_init_locks(void)
{
	int i;

	for (i = 0; i < ECNT_LOCK_SLOTS; i++) {
		ecnt_dmt_locks[i].key = NULL;
		ecnt_dmt_locks[i].held = 0;
		ecnt_dmt_locks[i].owner_cpu = -1;
		spin_lock_init(&ecnt_dmt_locks[i].lock);
	}
	atomic_set(&ecnt_dmt_lock_count, 0);
}

static struct ecnt_lock_slot *ecnt_get_lock_slot(void *legacy_lock)
{
	int i, n;
	unsigned long aflags;

	n = atomic_read_acquire(&ecnt_dmt_lock_count);
	for (i = 0; i < n; i++) {
		if (READ_ONCE(ecnt_dmt_locks[i].key) == legacy_lock)
			return &ecnt_dmt_locks[i];
	}

	spin_lock_irqsave(&ecnt_dmt_lock_alloc, aflags);
	n = atomic_read(&ecnt_dmt_lock_count);
	for (i = 0; i < n; i++) {
		if (ecnt_dmt_locks[i].key == legacy_lock) {
			spin_unlock_irqrestore(&ecnt_dmt_lock_alloc, aflags);
			return &ecnt_dmt_locks[i];
		}
	}
	if (unlikely(n >= ECNT_LOCK_SLOTS)) {
		spin_unlock_irqrestore(&ecnt_dmt_lock_alloc, aflags);
		pr_err_once("ecnt_dmt: lock table overflow (>%d locks)\n",
			    ECNT_LOCK_SLOTS);
		return &ecnt_dmt_locks[ECNT_LOCK_SLOTS - 1];
	}
	ecnt_dmt_locks[n].key = legacy_lock;
	atomic_set_release(&ecnt_dmt_lock_count, n + 1);
	spin_unlock_irqrestore(&ecnt_dmt_lock_alloc, aflags);
	return &ecnt_dmt_locks[n];
}

unsigned long ecnt_shim_spin_lock_irqsave(void *legacy_lock)
{
	struct ecnt_lock_slot *slot = ecnt_get_lock_slot(legacy_lock);
	unsigned long flags;
	int cpu = raw_smp_processor_id();

	if (unlikely(READ_ONCE(slot->held) && READ_ONCE(slot->owner_cpu) == cpu)) {
		local_irq_save(flags);
		pr_emerg("ecnt_dmt: spinlock reentrancy key=%px caller=%pS\n",
			 legacy_lock, __builtin_return_address(0));
		return flags;
	}

	spin_lock_irqsave(&slot->lock, flags);
	WRITE_ONCE(slot->owner_cpu, cpu);
	WRITE_ONCE(slot->held, 1);
	return flags;
}
EXPORT_SYMBOL(ecnt_shim_spin_lock_irqsave);

void ecnt_shim_spin_unlock_irqrestore(void *legacy_lock, unsigned long flags)
{
	struct ecnt_lock_slot *slot = ecnt_get_lock_slot(legacy_lock);

	WRITE_ONCE(slot->held, 0);
	WRITE_ONCE(slot->owner_cpu, -1);
	spin_unlock_irqrestore(&slot->lock, flags);
}
EXPORT_SYMBOL(ecnt_shim_spin_unlock_irqrestore);

/* --------------------------------------------------------------------------
 * 2. Kthread, Schedule ve Sahte 2.6.36 task_struct Köprüsü
 *
 * tc3162_dmt.ko içinde AdslTaskProc_thread ve linux_pause doğrudan
 * task_struct offset 0 (state) ve offset 0xc (flags |= 0x8000) alanlarına
 * yazar. Linux 6.12 task_struct yapısını bozmamak için 2.6.36 uyumlu bi
 * vekil yapı döndürülür.
 * -------------------------------------------------------------------------- */

struct ecnt_fake_task {
	volatile long state;		/* offset 0x00: 0=RUNNING, 1=INTERRUPTIBLE, 2=UNINTERRUPTIBLE */
	void *stack;			/* offset 0x04 */
	atomic_t usage;			/* offset 0x08 */
	unsigned int pad_0c;		/* offset 0x0c: 2.6.36->6.18 dolgu */
	unsigned int flags;		/* offset 0x10: prepare_dmt_obj.sh PF_NOFREEZE (0x8000) yamasi */
	struct task_struct *real_task;	/* offset 0x14 */
};

static struct ecnt_fake_task ecnt_dmt_fake_task;
static struct task_struct *ecnt_dmt_real_task;
static atomic_t ecnt_min_free_stack = ATOMIC_INIT(THREAD_SIZE);

static noinline void ecnt_check_dmtd_stack(const char *tag, void *caller)
{
	unsigned long sp_now = (unsigned long)&sp_now;
	unsigned long base;
	int free_b, prev;

	if (!ecnt_dmt_real_task || current != ecnt_dmt_real_task)
		return;

	base = (unsigned long)end_of_stack(current);
	if (sp_now <= base)
		return;
	free_b = (int)(sp_now - base);
	prev = atomic_read(&ecnt_min_free_stack);
	while (free_b < prev) {
		if (atomic_try_cmpxchg(&ecnt_min_free_stack, &prev, free_b)) {
			if (free_b < 1536)
				pr_warn("ecnt_dmt: LOW STACK %d/%lu B (%s, %pS)\n",
					free_b, (unsigned long)THREAD_SIZE, tag, caller);
			break;
		}
	}
}

static struct task_struct *ecnt_unwrap_task(struct task_struct *p)
{
	if ((void *)p == (void *)&ecnt_dmt_fake_task)
		return ecnt_dmt_real_task ? ecnt_dmt_real_task : ecnt_dmt_fake_task.real_task;
	return p;
}

struct task_struct *ecnt_shim_kthread_create(int (*threadfn)(void *data),
					     void *data,
					     const char *namefmt, ...)
{
	struct task_struct *t;
	char name[TASK_COMM_LEN];
	va_list args;

	va_start(args, namefmt);
	vsnprintf(name, sizeof(name), namefmt, args);
	va_end(args);

	t = kthread_create(threadfn, data, "%s", name);
	if (IS_ERR(t))
		return t;

	BUILD_BUG_ON(offsetof(struct ecnt_fake_task, flags) != 0x10);
	memset(&ecnt_dmt_fake_task, 0, sizeof(ecnt_dmt_fake_task));
	ecnt_dmt_fake_task.real_task = t;
	ecnt_dmt_real_task = t;
	return (struct task_struct *)&ecnt_dmt_fake_task;
}
EXPORT_SYMBOL(ecnt_shim_kthread_create);

int ecnt_shim_kthread_should_stop(void)
{
	return kthread_should_stop();
}
EXPORT_SYMBOL(ecnt_shim_kthread_should_stop);

void ecnt_shim_set_user_nice(struct task_struct *p, long nice)
{
	struct task_struct *real = ecnt_unwrap_task(p);
	if (real)
		set_user_nice(real, nice);
}
EXPORT_SYMBOL(ecnt_shim_set_user_nice);

int ecnt_shim_wake_up_process(struct task_struct *p)
{
	struct task_struct *real = ecnt_unwrap_task(p);
	if (!real || !virt_addr_valid(real)) {
		pr_warn_once("ecnt_dmt: gecersiz task ptr %px -> %px\n", p, real);
		return 0;
	}
	return wake_up_process(real);
}
EXPORT_SYMBOL(ecnt_shim_wake_up_process);

void ecnt_shim_schedule(void)
{
	if (in_atomic() || irqs_disabled()) {
		pr_warn_once("ecnt_dmt: atomic baglamda schedule engellendi (%pS)\n",
			     __builtin_return_address(0));
		return;
	}
	if (current == ecnt_dmt_real_task) {
		set_current_state(TASK_INTERRUPTIBLE);
		schedule_timeout_interruptible(msecs_to_jiffies(20));
		ecnt_dmt_fake_task.state = 0;
		return;
	}
	schedule();
}
EXPORT_SYMBOL(ecnt_shim_schedule);

long ecnt_shim_schedule_timeout(long ticks_10ms)
{
	unsigned long j = msecs_to_jiffies((unsigned long)ticks_10ms * 10UL);
	if (in_atomic() || irqs_disabled()) {
		pr_warn_once("ecnt_dmt: atomic baglamda schedule_timeout engellendi (%pS)\n",
			     __builtin_return_address(0));
		return 0;
	}
	if (current == ecnt_dmt_real_task) {
		set_current_state(TASK_INTERRUPTIBLE);
		j = schedule_timeout_interruptible(j);
		ecnt_dmt_fake_task.state = 0;
		return (long)(jiffies_to_msecs(j) / 10UL);
	}
	j = schedule_timeout(j);
	return (long)(jiffies_to_msecs(j) / 10UL);
}
EXPORT_SYMBOL(ecnt_shim_schedule_timeout);

long ecnt_shim_schedule_timeout_interruptible(long ticks_10ms)
{
	unsigned long j = msecs_to_jiffies((unsigned long)ticks_10ms * 10UL);
	if (in_atomic() || irqs_disabled()) {
		pr_warn_once("ecnt_dmt: atomic baglamda schedule_timeout_interruptible engellendi (%pS)\n",
			     __builtin_return_address(0));
		return 0;
	}
	j = schedule_timeout_interruptible(j);
	return (long)(jiffies_to_msecs(j) / 10UL);
}
EXPORT_SYMBOL(ecnt_shim_schedule_timeout_interruptible);

void ecnt_shim_delay1ms(unsigned int ms)
{
	if (!ms)
		return;
	if (!in_atomic() && !irqs_disabled()) {
		if (ms <= 20)
			usleep_range(ms * 1000UL, ms * 1000UL + 200UL);
		else
			msleep_interruptible(ms);
	} else {
		mdelay(ms);
	}
}
EXPORT_SYMBOL(ecnt_shim_delay1ms);

void ecnt_shim_delayDmtSymbols(unsigned int syms)
{
	unsigned long us = (unsigned long)syms * 250UL;

	if (!us)
		return;
	if (us <= 2000UL) {
		udelay(us);
	} else if (!in_atomic() && !irqs_disabled()) {
		msleep_interruptible(DIV_ROUND_UP(us, 1000UL));
	} else {
		mdelay(DIV_ROUND_UP(us, 1000UL));
	}
}
EXPORT_SYMBOL(ecnt_shim_delayDmtSymbols);

void ecnt_shim_linux_pause(int ms)
{
	if (ms <= 0)
		return;
	if (!in_atomic() && !irqs_disabled()) {
		if (ms <= 20)
			usleep_range((unsigned long)ms * 1000UL,
				     (unsigned long)ms * 1000UL + 200UL);
		else
			msleep_interruptible((unsigned int)ms);
	} else {
		mdelay((unsigned int)ms);
	}
}
EXPORT_SYMBOL(ecnt_shim_linux_pause);

/* --------------------------------------------------------------------------
 * 3. Tasklet ve IRQ Köprüleri
 * -------------------------------------------------------------------------- */

struct ecnt_tasklet_slot {
	struct tasklet_struct t612;
	void *legacy_ptr;
	void (*legacy_func)(unsigned long);
	unsigned long legacy_data;
	bool used;
};

#define ECNT_MAX_TASKLETS 4
static struct ecnt_tasklet_slot ecnt_tasklets[ECNT_MAX_TASKLETS];

/*
 * EN751221 INTC üzerinde dmt20 (hwirq 19) kendi basina CPU0'i uyandirmadigi
 * icin 200 us'lik hafif bir hrtimer ile timer IRQ (hwirq 30) uzerinden
 * en751221-intc REG_PENDING0'in her 250 us DMT sembolunde okunmasini sagliyoruz.
 */
static struct hrtimer ecnt_dmt_irq_kick;
static unsigned long ecnt_kick_us;
static bool ecnt_kick_active;
static void __iomem *ecnt_intc_base;

static enum hrtimer_restart ecnt_dmt_irq_kick_fn(struct hrtimer *t)
{
	unsigned long us = READ_ONCE(ecnt_kick_us);
	if (!us)
		return HRTIMER_NORESTART;
	/* Overrun/catch-up fırtınasını önlemek için gerçek güncel zamana göre ileri sar */
	hrtimer_forward_now(t, ns_to_ktime((u64)us * 1000ULL));
	return HRTIMER_RESTART;
}

static void ecnt_set_kick_us(unsigned long us)
{
	if (us > 0 && us < 150)
		us = 150;
	WRITE_ONCE(ecnt_kick_us, us);
	if (us == 0) {
		if (ecnt_kick_active) {
			hrtimer_cancel(&ecnt_dmt_irq_kick);
			ecnt_kick_active = false;
		}
		pr_info("ecnt_dmt: IRQ kick durduruldu\n");
	} else {
		if (ecnt_kick_active)
			hrtimer_cancel(&ecnt_dmt_irq_kick);
		hrtimer_start(&ecnt_dmt_irq_kick, ns_to_ktime((u64)us * 1000ULL),
			      HRTIMER_MODE_REL_PINNED);
		ecnt_kick_active = true;
		pr_info("ecnt_dmt: IRQ kick = %lu us baslatildi\n", us);
	}
}

static void ecnt_dump_intc(void)
{
	static const u32 offs[] = {
		0x00, 0x04, 0x08, 0x0c, 0x10, 0x14, 0x18, 0x1c,
		0x30, 0x34, 0x38, 0x3c, 0x40, 0x44, 0x48, 0x4c,
		0x50, 0x54, 0x60, 0x64, 0x80
	};
	int i;
	if (!ecnt_intc_base)
		return;
	for (i = 0; i < ARRAY_SIZE(offs); i++) {
		pr_info("ecnt_intc[0x%02x] = 0x%08x\n",
			offs[i], ioread32(ecnt_intc_base + offs[i]));
	}
}

static void ecnt_tasklet_trampoline(struct tasklet_struct *t)
{
	struct ecnt_tasklet_slot *slot =
		container_of(t, struct ecnt_tasklet_slot, t612);
	if (slot->legacy_ptr) {
		clear_bit(0, (unsigned long *)((u8 *)slot->legacy_ptr + 4));
		smp_mb__after_atomic();
	}
	if (slot->legacy_func)
		slot->legacy_func(slot->legacy_data);
}

void ecnt_shim_tasklet_init(void *legacy_t, void (*func)(unsigned long),
			    unsigned long data)
{
	int i;
	for (i = 0; i < ECNT_MAX_TASKLETS; i++) {
		if (!ecnt_tasklets[i].used ||
		    ecnt_tasklets[i].legacy_ptr == legacy_t) {
			ecnt_tasklets[i].used = true;
			ecnt_tasklets[i].legacy_ptr = legacy_t;
			ecnt_tasklets[i].legacy_func = func;
			ecnt_tasklets[i].legacy_data = data;
			if (legacy_t)
				*(unsigned long *)((u8 *)legacy_t + 4) = 0;
			tasklet_setup(&ecnt_tasklets[i].t612,
				      ecnt_tasklet_trampoline);
			return;
		}
	}
	pr_err("ecnt_dmt: tasklet slot dolu\n");
}
EXPORT_SYMBOL(ecnt_shim_tasklet_init);

void ecnt_shim_tasklet_hi_schedule(void *legacy_t)
{
	int i;
	for (i = 0; i < ECNT_MAX_TASKLETS; i++) {
		if (ecnt_tasklets[i].used &&
		    ecnt_tasklets[i].legacy_ptr == legacy_t) {
			tasklet_hi_schedule(&ecnt_tasklets[i].t612);
			return;
		}
	}
}
EXPORT_SYMBOL(ecnt_shim_tasklet_hi_schedule);

static unsigned int ecnt_dmt_mapped_irq;

static unsigned int ecnt_resolve_dmt_irq(unsigned int legacy_irq)
{
	struct device_node *np;
	unsigned int virq;

	if (ecnt_dmt_mapped_irq)
		return ecnt_dmt_mapped_irq;

	np = of_find_compatible_node(NULL, NULL, "econet,en751221-dmt");
	if (np) {
		virq = irq_of_parse_and_map(np, 0);
		of_node_put(np);
		if (virq) {
			ecnt_dmt_mapped_irq = virq;
			return virq;
		}
	}
	/* DT düğümü yoksa stok IRQ numarası (20) geri dönüş olarak denenir */
	return legacy_irq;
}

int ecnt_shim_request_threaded_irq(unsigned int irq, irq_handler_t handler,
				   irq_handler_t thread_fn,
				   unsigned long irqflags, const char *devname,
				   void *dev_id)
{
	unsigned int target_irq = ecnt_resolve_dmt_irq(irq);
	pr_info("ecnt_dmt: DMT IRQ %u -> Linux virq %u (%s)\n",
		irq, target_irq, devname ? devname : "dmt");
	if (!thread_fn)
		irqflags |= IRQF_NO_THREAD;
	return request_threaded_irq(target_irq, handler, thread_fn,
				    irqflags, devname, dev_id);
}
EXPORT_SYMBOL(ecnt_shim_request_threaded_irq);

const void *ecnt_shim_free_irq(unsigned int irq, void *dev_id)
{
	unsigned int target_irq = ecnt_dmt_mapped_irq ? ecnt_dmt_mapped_irq : irq;
	ecnt_dmt_mapped_irq = 0;
	return free_irq(target_irq, dev_id);
}
EXPORT_SYMBOL(ecnt_shim_free_irq);

/* --------------------------------------------------------------------------
 * 4. SKB, Rastgelelik ve Ctype
 * -------------------------------------------------------------------------- */

struct sk_buff *ecnt_shim_dev_alloc_skb(unsigned int length)
{
	return netdev_alloc_skb(NULL, length);
}
EXPORT_SYMBOL(ecnt_shim_dev_alloc_skb);

void ecnt_shim_consume_skb(struct sk_buff *skb)
{
	consume_skb(skb);
}
EXPORT_SYMBOL(ecnt_shim_consume_skb);

u32 ecnt_shim_random32(void)
{
	return get_random_u32();
}
EXPORT_SYMBOL(ecnt_shim_random32);

int ecnt_shim_printk(const char *fmt, ...)
{
	va_list args;
	int r;

	ecnt_check_dmtd_stack("printk", __builtin_return_address(0));
	va_start(args, fmt);
	r = vprintk(fmt, args);
	va_end(args);
	return r;
}
EXPORT_SYMBOL(ecnt_shim_printk);

/* Linux 2.6.36 _ctype tablosu (_U=0x01, _L=0x02, _D=0x04, _S=0x20) */
const unsigned char ecnt_shim_ctype[256] = {
	[0 ... 8] = 0x20,
	[9 ... 13] = 0x20,
	[' '] = 0x20,
	['0' ... '9'] = 0x04,
	['A' ... 'Z'] = 0x01,
	['a' ... 'z'] = 0x02,
};
EXPORT_SYMBOL(ecnt_shim_ctype);

/* --------------------------------------------------------------------------
 * 5. ProcFS Köprüleri ve Konsol/Yardımcı Stub'la
 * -------------------------------------------------------------------------- */

static struct proc_dir_entry *ecnt_dmt_proc_dir;

void *ecnt_shim_create_proc_entry(const char *name, umode_t mode,
				  struct proc_dir_entry *parent)
{
	/* 2.6.36 eski proc_dir_entry dönen çağrılar için zararsız NULL/yer tutucu */
	pr_debug("ecnt_dmt: legacy create_proc_entry(%s) atlandi\n",
		 name ? name : "");
	return NULL;
}
EXPORT_SYMBOL(ecnt_shim_create_proc_entry);

void ecnt_shim_remove_proc_entry(const char *name,
				 struct proc_dir_entry *parent)
{
	/* /proc/ecnt_dsl altını ayrıca yönettiğimiz için no-op */
}
EXPORT_SYMBOL(ecnt_shim_remove_proc_entry);

int ecnt_shim_prom_printf(const char *fmt, ...)
{
	struct va_format vaf;
	va_list args;
	int r;

	va_start(args, fmt);
	vaf.fmt = fmt;
	vaf.va = &args;
	r = printk(KERN_INFO "ecnt_dmt: %pV", &vaf);
	va_end(args);
	return r;
}
EXPORT_SYMBOL(ecnt_shim_prom_printf);

void ecnt_shim_uartMacPutchar(char c) { }
EXPORT_SYMBOL(ecnt_shim_uartMacPutchar);

u32 ecnt_shim_GetIpAddr(void) { return 0; }
EXPORT_SYMBOL(ecnt_shim_GetIpAddr);

static u8 ecnt_router_mac[ETH_ALEN] = { 0x02, 0x00, 0x00, 0x75, 0x12, 0x21 };

static void ecnt_init_router_mac(void)
{
	static const char * const ifnames[] = { "eth1", "eth0", "br-lan" };
	int i;

	for (i = 0; i < ARRAY_SIZE(ifnames); i++) {
		struct net_device *ndev = dev_get_by_name(&init_net, ifnames[i]);
		if (ndev) {
			if (ndev->addr_len == ETH_ALEN && is_valid_ether_addr(ndev->dev_addr)) {
				memcpy(ecnt_router_mac, ndev->dev_addr, ETH_ALEN);
				dev_put(ndev);
				return;
			}
			dev_put(ndev);
		}
	}
}

const u8 *ecnt_shim_GetMacAddr(void)
{
	return ecnt_router_mac;
}
EXPORT_SYMBOL(ecnt_shim_GetMacAddr);

int ecnt_shim_macSend(u32 chan, struct sk_buff *skb)
{
	if (skb)
		consume_skb(skb);
	return 0;
}
EXPORT_SYMBOL(ecnt_shim_macSend);

/* --------------------------------------------------------------------------
 * 6. EcoNet VDSL/ADSL Vtable ve Komut Kayıt Kancaları (tccicmd.ko yerine)
 * -------------------------------------------------------------------------- */

typedef int (*ecnt_ci_cmd_fn)(int argc, char *argv[], void *p);

struct ecnt_dsl_ops {
	int (*query)(unsigned short id, void *p1, void *p2);	/* +0x00 TCIfQuery */
	int (*set)(unsigned short id, void *p1, void *p2);	/* +0x04 TCIfSet */
	int (*mac_rts_recv)(void *p);				/* +0x08 MacRtsRecvPkt */
	int (*rts_ci_cmd)(int argc, char *argv[], void *p);	/* +0x0c */
	int (*dmt_ci_cmd)(int argc, char *argv[], void *p);	/* +0x10 */
	int (*dmt2_ci_cmd)(int argc, char *argv[], void *p);	/* +0x14 */
	int (*hw_ci_cmd)(int argc, char *argv[], void *p);	/* +0x18 */
	int (*sw_ci_cmd)(int argc, char *argv[], void *p);	/* +0x1c */
	int (*ghs_ci_cmd)(int argc, char *argv[], void *p);	/* +0x20 */
	int (*tcif_ci_cmd)(int argc, char *argv[], void *p);	/* +0x24 */
};

struct ecnt_vdsl_ops {
	int (*vdsl2_ci_cmd)(int argc, char *argv[], void *p);	/* +0x00 */
};

static struct ecnt_dsl_ops *g_adsl_ops;
static struct ecnt_vdsl_ops *g_vdsl_ops;

/* ECNT_HOOK_PTM_L2_ENCAP (ptm_L2encap_gen_hook_func): PTM sürücüsü tarafından kullanılır */
int (*ptm_L2encap_gen_hook_func)(void *data, size_t len) = NULL;
EXPORT_SYMBOL(ptm_L2encap_gen_hook_func);

int ecnt_dmt_set_no_dummy_rw(int enable)
{
	/* Stok tc3162_dmt.ko::Vdsl2Set(0x3002) param_1[0]'i u8 (lbu) olarak okur; Big-Endian MIPS'te int gecilmez */
	u8 val = enable ? 1 : 0;

	if (!g_adsl_ops || !g_adsl_ops->set)
		return -ENODEV;

	return g_adsl_ops->set(0x3002, &val, NULL);
}
EXPORT_SYMBOL(ecnt_dmt_set_no_dummy_rw);

/* tccicmd komut tabloları için sembolik yer tutucular */
int ecnt_shim_Cmds[64];
EXPORT_SYMBOL(ecnt_shim_Cmds);
void ecnt_shim_TCConsole(int enable)
{
}
EXPORT_SYMBOL(ecnt_shim_TCConsole);

int ecnt_shim_cmd_reg_add(const char *name, void *cmd) { return 0; }
EXPORT_SYMBOL(ecnt_shim_cmd_reg_add);

int ecnt_shim_cmdparse(void *cmds, char *line, void *p) { return 0; }
EXPORT_SYMBOL(ecnt_shim_cmdparse);

struct ecnt_cmd_t {
	const char *name;
	int (*func)(int argc, char *argv[], void *p);
	int flags;
	int argcmin;
	const char *argc_errmsg;
};

int ecnt_shim_subcmd(void *cmds, int argc, char *argv[], void *p)
{
	const struct ecnt_cmd_t *tab = cmds;
	size_t len;

	if (!tab)
		return 0;

	if (argc < 2 || !argv || !argv[1] || !strcmp(argv[1], "?")) {
		char list[160] = "";
		for (; tab->name; tab++) {
			if (strlen(list) + strlen(tab->name) + 2 < sizeof(list)) {
				strcat(list, tab->name);
				strcat(list, " ");
			}
		}
		pr_info("ecnt_dmt: subcmds: %s\n", list);
		return 0;
	}

	len = strlen(argv[1]);
	for (; tab->name; tab++) {
		if (!strncmp(argv[1], tab->name, len)) {
			if (argc - 1 < tab->argcmin) {
				pr_info("ecnt_dmt: %s: %s\n", tab->name,
					tab->argc_errmsg ? tab->argc_errmsg : "argc");
				return -EINVAL;
			}
			if (tab->func)
				return tab->func(argc - 1, argv + 1, p);
			return 0;
		}
	}
	pr_info("ecnt_dmt: bilinmeyen alt komut: %s\n", argv[1]);
	return -EINVAL;
}
EXPORT_SYMBOL(ecnt_shim_subcmd);

int adsl_dev_ops_register(struct ecnt_dsl_ops *ops)
{
	g_adsl_ops = ops;
	pr_info("ecnt_dmt: ADSL ops kaydedildi (%px)\n", ops);
	return 0;
}
EXPORT_SYMBOL(adsl_dev_ops_register);

void adsl_dev_ops_deregister(void)
{
	g_adsl_ops = NULL;
}
EXPORT_SYMBOL(adsl_dev_ops_deregister);

int vdsl_dev_ops_register(struct ecnt_vdsl_ops *ops)
{
	g_vdsl_ops = ops;
	pr_info("ecnt_dmt: VDSL2 ops kaydedildi (%px)\n", ops);
	return 0;
}
EXPORT_SYMBOL(vdsl_dev_ops_register);

void vdsl_dev_ops_deregister(void)
{
	g_vdsl_ops = NULL;
}
EXPORT_SYMBOL(vdsl_dev_ops_deregister);

static DEFINE_SPINLOCK(g_dsl_event_lock);
static ecnt_dsl_event_cb_t g_dsl_event_cb;
static int g_last_dsl_event = -1;
static int g_last_dsl_arg;
static atomic64_t g_dsl_showtime_start = ATOMIC64_INIT(-1);
static struct led_trigger *ecnt_dsl_led_trig;
static int g_dsl_led_state = -1;
static atomic_t g_dsl_led_pending_ev = ATOMIC_INIT(0);

static void ecnt_dsl_led_apply(int event)
{
	if (!ecnt_dsl_led_trig)
		return;

	if (event == 1) {
		if (g_dsl_led_state != 1) {
			g_dsl_led_state = 1;
			led_trigger_blink(ecnt_dsl_led_trig, 1, 0);
			led_trigger_event(ecnt_dsl_led_trig, LED_FULL);
		}
	} else if (event == 2 || event == 3) {
		if (g_dsl_led_state != 2) {
			g_dsl_led_state = 2;
			led_trigger_blink(ecnt_dsl_led_trig, 250, 250);
		}
	} else if (g_dsl_led_state != 0) {
		g_dsl_led_state = 0;
		led_trigger_blink(ecnt_dsl_led_trig, 0, 1);
		led_trigger_event(ecnt_dsl_led_trig, LED_OFF);
	}
}

static void ecnt_dsl_led_work_fn(struct work_struct *work)
{
	ecnt_dsl_led_apply(atomic_read(&g_dsl_led_pending_ev));
}

static DECLARE_WORK(g_dsl_led_work, ecnt_dsl_led_work_fn);

static void ecnt_dsl_update_led(int event)
{
	/* dslEventNotify softirq bağlamında çalıştığı için timer_delete_sync güvenliği */
	atomic_set(&g_dsl_led_pending_ev, event);
	schedule_work(&g_dsl_led_work);
}

int ecnt_dmt_register_event_cb(ecnt_dsl_event_cb_t cb)
{
	unsigned long flags;

	spin_lock_irqsave(&g_dsl_event_lock, flags);
	g_dsl_event_cb = cb;
	spin_unlock_irqrestore(&g_dsl_event_lock, flags);
	return 0;
}
EXPORT_SYMBOL(ecnt_dmt_register_event_cb);

void ecnt_dmt_unregister_event_cb(void)
{
	unsigned long flags;

	spin_lock_irqsave(&g_dsl_event_lock, flags);
	g_dsl_event_cb = NULL;
	spin_unlock_irqrestore(&g_dsl_event_lock, flags);
}
EXPORT_SYMBOL(ecnt_dmt_unregister_event_cb);

int ecnt_dmt_get_last_event(void)
{
	return READ_ONCE(g_last_dsl_event);
}
EXPORT_SYMBOL(ecnt_dmt_get_last_event);

int dslEventNotify(int event, int arg)
{
	unsigned long flags;
	ecnt_dsl_event_cb_t cb;

	ecnt_check_dmtd_stack("dslEvent", __builtin_return_address(0));
	WRITE_ONCE(g_last_dsl_event, event);
	WRITE_ONCE(g_last_dsl_arg, arg);
	if (event == 1) {
		if (atomic64_read(&g_dsl_showtime_start) < 0)
			atomic64_set(&g_dsl_showtime_start,
				     ktime_get_boottime_seconds());
	} else {
		atomic64_set(&g_dsl_showtime_start, -1);
	}
	pr_info("ecnt_dmt: dslEventNotify(event=%d, arg=%d)\n", event, arg);

	spin_lock_irqsave(&g_dsl_event_lock, flags);
	cb = g_dsl_event_cb;
	if (cb)
		cb(event, arg);
	spin_unlock_irqrestore(&g_dsl_event_lock, flags);
	ecnt_dsl_update_led(event);
	return 0;
}
EXPORT_SYMBOL(dslEventNotify);

/* --------------------------------------------------------------------------
 * 7. /proc/ecnt_dsl/status ve /proc/ecnt_dsl/cmd Kullanıcı Arayüzü
 * -------------------------------------------------------------------------- */

static void ecnt_dsl_start_mode(u16 mode_id, const char *label)
{
	u16 one = 1;
	s32 neg2 = -2;

	if (!g_adsl_ops || !g_adsl_ops->set)
		return;

	/* Stok tccicmd.ko: mode set (0x1002=Multimode, 0x100e=VDSL2) + adslReset */
	g_adsl_ops->set(mode_id, NULL, NULL);
	g_adsl_ops->set(0x1a, NULL, NULL);
	g_adsl_ops->set(0x19, &one, NULL);
	g_adsl_ops->set(0x1b, &neg2, NULL);
	pr_info("ecnt_dmt: %s modu ve hat egitimi baslatildi (0x%x/1a/19/1b)\n",
		label, mode_id);
}

static int ecnt_dsl_status_show(struct seq_file *m, void *v)
{
	u8 link_state = 0;
	u32 rates[8] = { 0 };
	struct ecnt_dsl_ops *ops = g_adsl_ops;

	if (!ops || !ops->query) {
		seq_puts(m, "state: uninitialized\n");
		return 0;
	}

	/* Stok tccicmd.ko: ID 0x02 = link state (u8), ID 0x07 = 4x u32 (ADSL1 memset 32B) */
	ops->query(0x02, &link_state, NULL);
	ops->query(0x07, rates, NULL);

	seq_printf(m, "adsl_ops: %s\n", g_adsl_ops ? "registered" : "none");
	seq_printf(m, "vdsl_ops: %s\n", g_vdsl_ops ? "registered" : "none");
	seq_printf(m, "link_state: 0x%02x\n", link_state);
	seq_printf(m, "rate0: %u\n", rates[0]);
	seq_printf(m, "rate1: %u\n", rates[1]);
	seq_printf(m, "rate2: %u\n", rates[2]);
	seq_printf(m, "rate3: %u\n", rates[3]);
	seq_printf(m, "kick_us: %lu\n", READ_ONCE(ecnt_kick_us));
	seq_printf(m, "last_event: %d (arg=%d)\n",
		   READ_ONCE(g_last_dsl_event), READ_ONCE(g_last_dsl_arg));
	seq_printf(m, "min_free_stack: %d / %lu\n",
		   atomic_read(&ecnt_min_free_stack), (unsigned long)THREAD_SIZE);
	return 0;
}

static int ecnt_dsl_status_open(struct inode *inode, struct file *file)
{
	return single_open(file, ecnt_dsl_status_show, NULL);
}

static const struct proc_ops ecnt_dsl_status_fops = {
	.proc_open    = ecnt_dsl_status_open,
	.proc_read    = seq_read,
	.proc_lseek   = seq_lseek,
	.proc_release = single_release,
};

static inline u16 qbuf_u16(const u8 *b, size_t off)
{
	return ((u16)b[off] << 8) | b[off + 1];
}

static inline s16 qbuf_s16(const u8 *b, size_t off)
{
	return (s16)qbuf_u16(b, off);
}

static inline u32 qbuf_u32(const u8 *b, size_t off)
{
	return ((u32)b[off] << 24) | ((u32)b[off + 1] << 16) |
	       ((u32)b[off + 2] << 8) | b[off + 3];
}

/* IEEE-754 tek duyarlıklı float (ms) değerini FPU kullanmadan mikrosaniyeye (us) çevirir */
static inline u32 ecnt_f32_ms_to_us(u32 bits)
{
	int exp, rshift;
	u32 mant;
	u64 num;

	if (!bits || (bits & 0x80000000U))
		return 0;

	exp = (int)((bits >> 23) & 0xffU) - 127;
	if (exp < -14 || exp > 16)
		return 0;

	mant = 0x800000U | (bits & 0x7fffffU);
	num = (u64)mant * 1000ULL;
	rshift = 23 - exp;
	return (u32)((num + (1ULL << (rshift - 1))) >> rshift);
}

/* IEEE-754 tek duyarlıklı float değerini FPU kullanmadan 0,01 birime çevirir */
static inline u32 ecnt_f32_to_hundredths(u32 bits)
{
	int exp, rshift;
	u32 mant;
	u64 num;

	if (!bits || (bits & 0x80000000U))
		return 0;

	exp = (int)((bits >> 23) & 0xffU) - 127;
	if (exp < -7 || exp > 16)
		return 0;

	mant = 0x800000U | (bits & 0x7fffffU);
	num = (u64)mant * 100ULL;
	rshift = 23 - exp;
	return (u32)((num + (1ULL << (rshift - 1))) >> rshift);
}

/* tc3162_dmt.ko GhsCmdShowVendorId (0..24) tablosu */
static const char *ecnt_xtuc_vendor_name(u8 idx)
{
	static const char * const names[25] = {
		[0]  = "TC",
		[1]  = "ALCATEL",
		[2]  = "ALCATEL",
		[3]  = "GSPAN",
		[4]  = "GSPAN",
		[5]  = "GSPAN",
		[6]  = "TI",
		[7]  = "ADI",
		[8]  = "INFINEON",
		[9]  = "INFINEON VDSL2",
		[10] = "CATENA",
		[11] = "BRCM",
		[12] = "",
		[13] = "CTLM",
		[14] = "CTLM",
		[15] = "CTLM",
		[16] = "ST",
		[17] = "",
		[18] = "IKANOS",
		[19] = "CNXT VDSL2",
		[20] = "TC NEW",
		[21] = "TRID",
		[22] = "HISI",
		[23] = "META",
		[24] = "HUAW",
	};

	if (idx >= ARRAY_SIZE(names))
		return "";
	return names[idx];
}

/* tc3162_dmt.ko Vdsl2OMsg1Parse (o_msg1 + 6) RA_MODE eşlemesi */
static const char *ecnt_ra_mode_name(u8 ra_raw)
{
	switch (ra_raw) {
	case 1:  return "MANUAL";
	case 2:  return "AT_INIT";
	case 3:  return "DYNAMIC";
	case 4:  return "DS SOS/SRA";
	default: return "";
	}
}

static int ecnt_dsl_metrics_show(struct seq_file *m, void *v)
{
	struct ecnt_dsl_ops *ops = g_adsl_ops;
	u8 *qbuf;
	const u8 *ghs_ctx, *vdsl2_ctx;
	u8 link_state = 0, link_annex = 0, mode_id = 0, defect_id = 5, chan_mode = 0;
	u8 fw14 = 0, fw14_b = 0, fw15 = 0, fw15_b = 0;
	u8 fw16 = 0, fw16_b = 0, fw1a = 0, fw1a_b = 0, fw1d = 0;
	u32 rate_ds_fast = 0, rate_ds_intl = 0, rate_us_fast = 0, rate_us_intl = 0;
	u32 attn_ds = 0, attn_us = 0;
	s16 ds_snr_10 = 0, us_snr_10 = 0, ds_actatp_10 = 0, us_actatp_10 = 0;
	u16 ds_latn_10 = 0, us_latn_10 = 0;
	u16 d_ds = 0, d_us = 0;
	u32 delay_ds_f32 = 0, delay_us_f32 = 0, delay_ds_us = 0, delay_us_us = 0;
	u32 near_fec = 0, near_crc = 0, near_hec = 0;
	u32 far_fec = 0, far_crc = 0, far_hec = 0;
	u32 es_ds = 0, es_us = 0, ses_ds = 0, ses_us = 0, uas_ds = 0, uas_us = 0;
	u32 init_errors = 0, init_timeouts = 0, lof = 0, link_retrain = 0;
	u16 ginp_0 = 0, ginp_2 = 0;
	u8 ginp_4 = 0, ginp_5 = 0;
	u8 profile_idx = 0xff, trellis_ds = 0, trellis_us = 0;
	u8 actsnr_ds = 0, actsnr_us = 0;
	u16 upbokle_10 = 0, actualce = 0;
	u8 bitswap_ds = 0, bitswap_us = 0, xtuc_vendor_idx = 0xff, ra_mode_raw = 0;
	u8 inp_ds_valid = 0, inp_us_valid = 0, mgcnt_valid = 0;
	u32 inp_ds_h = 0, inp_us_h = 0;
	u32 fecs_near = 0, fecs_far = 0, los_near = 0, los_far = 0;
	const char *xtuc_vendor = "";
	const char *ra_mode_ds = "";
	s64 showtime_start, now_sec, uptime = 0;

	if (!ops || !ops->query) {
		seq_puts(m, "initialized: 0\n");
		return 0;
	}

	/* En büyük sorgu tamponu (id=0x06 -> 264 B) için heap kullan; 8 KiB stack'i koru */
	qbuf = kzalloc(288, GFP_KERNEL);
	if (!qbuf)
		return -ENOMEM;

	ops->query(0x02, &link_state, &link_annex);
	ops->query(0x01, &mode_id, NULL);
	ops->query(0x2a, &defect_id, NULL);
	ops->query(0x25, &chan_mode, NULL);
	ops->query(0x14, &fw14, &fw14_b);
	ops->query(0x15, &fw15, &fw15_b);
	ops->query(0x16, &fw16, &fw16_b);
	ops->query(0x1a, &fw1a, &fw1a_b);
	ops->query(0x1d, &fw1d, NULL);

	ops->query(0x07, qbuf, NULL);
	rate_ds_fast = qbuf_u32(qbuf, 0);
	rate_ds_intl = qbuf_u32(qbuf, 4);
	rate_us_fast = qbuf_u32(qbuf, 8);
	rate_us_intl = qbuf_u32(qbuf, 12);

	now_sec = ktime_get_boottime_seconds();
	bitswap_ds = READ_ONCE(aoc_ds_bitswap) ? 1 : 0;
	bitswap_us = READ_ONCE(aoc_us_bitswap) ? 1 : 0;
	ghs_ctx = READ_ONCE(ecnt_dmt_ghs_ctx_ptr);
	if (link_state == 0x20 && ghs_ctx) {
		xtuc_vendor_idx = ghs_ctx[849];
		xtuc_vendor = ecnt_xtuc_vendor_name(xtuc_vendor_idx);
	}

	if (link_state == 0x20) {
		showtime_start = atomic64_read(&g_dsl_showtime_start);
		if (showtime_start < 0) {
			atomic64_set(&g_dsl_showtime_start, now_sec);
			uptime = 0;
		} else if (now_sec >= showtime_start) {
			uptime = now_sec - showtime_start;
		}

		/* ID 0x05 (Near-end: DS SNR, US TX Pwr, DS Attn), memset 8 */
		memset(qbuf, 0, 288);
		ops->query(0x05, qbuf, NULL);
		ds_snr_10 = qbuf_s16(qbuf, 2);
		us_actatp_10 = qbuf_s16(qbuf, 4);
		ds_latn_10 = qbuf_u16(qbuf, 6);

		/* ID 0x06 (Far-end: US SNR, DS TX Pwr, US Attn), memset 264 */
		memset(qbuf, 0, 288);
		ops->query(0x06, qbuf, NULL);
		us_snr_10 = qbuf_s16(qbuf, 2);
		ds_actatp_10 = qbuf_s16(qbuf, 4);
		us_latn_10 = qbuf_u16(qbuf, 6);

		/* ID 0x23 (Attainable data rate Kbps) */
		ops->query(0x23, &attn_ds, &attn_us);

		/* ID 0x20 (Framing & Interleave delay: +20 DS / +52 US IEEE-754 float ms), memset 64 */
		memset(qbuf, 0, 288);
		ops->query(0x20, qbuf, NULL);
		d_ds = qbuf_u16(qbuf, 8);
		delay_ds_f32 = qbuf_u32(qbuf, 20);
		delay_ds_us = ecnt_f32_ms_to_us(delay_ds_f32);
		d_us = qbuf_u16(qbuf, 40);
		delay_us_f32 = qbuf_u32(qbuf, 52);
		delay_us_us = ecnt_f32_ms_to_us(delay_us_f32);

		/* ID 0x08 (FEC/CRC/HEC sayaçları), memset 48 */
		memset(qbuf, 0, 288);
		ops->query(0x08, qbuf, NULL);
		near_fec = qbuf_u32(qbuf, 0) + qbuf_u32(qbuf, 4);
		near_crc = qbuf_u32(qbuf, 8) + qbuf_u32(qbuf, 12);
		near_hec = qbuf_u32(qbuf, 16) + qbuf_u32(qbuf, 20);
		far_fec  = qbuf_u32(qbuf, 24) + qbuf_u32(qbuf, 28);
		far_crc  = qbuf_u32(qbuf, 32) + qbuf_u32(qbuf, 36);
		far_hec  = qbuf_u32(qbuf, 40) + qbuf_u32(qbuf, 44);

		/* ID 0x1f (Genel sayaçlar), memset 36 */
		memset(qbuf, 0, 288);
		ops->query(0x1f, qbuf, NULL);
		link_retrain  = qbuf_u32(qbuf, 12);
		init_errors   = qbuf_u32(qbuf, 16);
		init_timeouts = qbuf_u32(qbuf, 20);
		lof           = qbuf_u32(qbuf, 24);

		/* ID 0x32 (UAS/ES/SES VDSL2), memset 40 */
		memset(qbuf, 0, 288);
		ops->query(0x32, qbuf, NULL);
		uas_ds = qbuf_u32(qbuf, 8);
		uas_us = qbuf_u32(qbuf, 12);
		es_ds  = qbuf_u32(qbuf, 24);
		es_us  = qbuf_u16(qbuf, 28);
		ses_ds = qbuf_u32(qbuf, 32);
		ses_us = qbuf_u16(qbuf, 36);

		/* ID 0x40 (G.INP gerçek değerleri), memset 6 */
		memset(qbuf, 0, 288);
		ops->query(0x40, qbuf, NULL);
		ginp_0 = qbuf_u16(qbuf, 0);
		ginp_2 = qbuf_u16(qbuf, 2);
		ginp_4 = qbuf[4];
		ginp_5 = qbuf[5];

		/* ID 0x2001 (VDSL2 profil ve hat parametreleri), memset 30
		 * Not: TCIfQuery id >= 50 ("dsl" görevi) için dönüş değerini v0=28 ile ezer,
		 * bu nedenle stok getVDSLInterfaceCfg gibi dönüş değerini ==1 ile sınamıyoruz. */
		if (mode_id >= 11 && mode_id <= 14) {
			memset(qbuf, 0, 288);
			ops->query(0x2001, qbuf, NULL);
			profile_idx = qbuf[0];
			upbokle_10  = qbuf_u16(qbuf, 2);
			trellis_ds  = qbuf[4];
			trellis_us  = qbuf[5];
			actsnr_ds   = qbuf[6];
			actsnr_us   = qbuf[7];
			actualce    = qbuf_u16(qbuf, 8);

			/* tc3162_dmt.ko içinden sıfır-dmesg doğrudan VDSL2 metrikleri:
			 * o_msg1+6 = RA_MODE, pms_rx=27688, pms_tx=27448 (INP +96/+100),
			 * mgcnt aktif sayaçları: fecs_near=26992, los_near=27004,
			 * fecs_far=27228, los_far=27240. */
			vdsl2_ctx = READ_ONCE(ecnt_dmt_vdsl2_ctx_ptr);
			if (vdsl2_ctx) {
				const u8 *pms_rx = vdsl2_ctx + 27688;
				const u8 *pms_tx = vdsl2_ctx + 27448;

				ra_mode_raw = vdsl2_ctx[11006 + 6];
				ra_mode_ds = ecnt_ra_mode_name(ra_mode_raw);

				if (pms_rx[132] == 1) {
					inp_ds_h = ecnt_f32_to_hundredths(qbuf_u32(pms_rx, 96));
					inp_ds_valid = 1;
				} else if (pms_rx[133] == 1) {
					inp_ds_h = ecnt_f32_to_hundredths(qbuf_u32(pms_rx, 100));
					inp_ds_valid = 1;
				}

				if (pms_tx[132] == 1) {
					inp_us_h = ecnt_f32_to_hundredths(qbuf_u32(pms_tx, 96));
					inp_us_valid = 1;
				} else if (pms_tx[133] == 1) {
					inp_us_h = ecnt_f32_to_hundredths(qbuf_u32(pms_tx, 100));
					inp_us_valid = 1;
				}

				fecs_near = qbuf_u32(vdsl2_ctx, 26992);
				los_near  = qbuf_u32(vdsl2_ctx, 27004);
				fecs_far  = qbuf_u32(vdsl2_ctx, 27228);
				los_far   = qbuf_u32(vdsl2_ctx, 27240);
				mgcnt_valid = 1;
			}
		}
	} else {
		atomic64_set(&g_dsl_showtime_start, -1);
	}

	kfree(qbuf);

	seq_puts(m, "initialized: 1\n");
	seq_printf(m, "link_state: 0x%02x\n", link_state);
	seq_printf(m, "link_annex_raw: %u\n", link_annex);
	seq_printf(m, "mode_id: %u\n", mode_id);
	seq_printf(m, "defect_id: %u\n", defect_id);
	seq_printf(m, "chan_mode: %u\n", chan_mode);
	seq_printf(m, "uptime_s: %lld\n", uptime);
	seq_printf(m, "fw_ver: %u.%u.%u.%u_%c\n",
		   fw14, fw14_b, fw15, fw1d, (fw15_b & 0x02) ? 'A' : 'B');
	seq_printf(m, "hw_ver: T%u.F%u_%u.%u\n", fw1a, fw1a_b, fw16, fw16_b);
	seq_printf(m, "rate_ds_kbps: %u\n", rate_ds_fast + rate_ds_intl);
	seq_printf(m, "rate_us_kbps: %u\n", rate_us_fast + rate_us_intl);
	seq_printf(m, "rate_ds_fast_kbps: %u\n", rate_ds_fast);
	seq_printf(m, "rate_ds_intl_kbps: %u\n", rate_ds_intl);
	seq_printf(m, "rate_us_fast_kbps: %u\n", rate_us_fast);
	seq_printf(m, "rate_us_intl_kbps: %u\n", rate_us_intl);
	seq_printf(m, "attndr_ds_kbps: %u\n", attn_ds);
	seq_printf(m, "attndr_us_kbps: %u\n", attn_us);
	seq_printf(m, "snr_ds_tenth_db: %d\n", ds_snr_10);
	seq_printf(m, "snr_us_tenth_db: %d\n", us_snr_10);
	seq_printf(m, "latn_ds_tenth_db: %u\n", ds_latn_10);
	seq_printf(m, "latn_us_tenth_db: %u\n", us_latn_10);
	seq_printf(m, "actatp_ds_tenth_dbm: %d\n", ds_actatp_10);
	seq_printf(m, "actatp_us_tenth_dbm: %d\n", us_actatp_10);
	seq_printf(m, "intl_depth_ds: %u\n", d_ds);
	seq_printf(m, "intl_depth_us: %u\n", d_us);
	seq_printf(m, "delay_ds_us: %u\n", delay_ds_us);
	seq_printf(m, "delay_us_us: %u\n", delay_us_us);
	seq_printf(m, "delay_ds_f32: 0x%08x\n", delay_ds_f32);
	seq_printf(m, "delay_us_f32: 0x%08x\n", delay_us_f32);
	seq_printf(m, "near_fec: %u\n", near_fec);
	seq_printf(m, "near_crc: %u\n", near_crc);
	seq_printf(m, "near_hec: %u\n", near_hec);
	seq_printf(m, "far_fec: %u\n", far_fec);
	seq_printf(m, "far_crc: %u\n", far_crc);
	seq_printf(m, "far_hec: %u\n", far_hec);
	seq_printf(m, "es_ds: %u\n", es_ds);
	seq_printf(m, "es_us: %u\n", es_us);
	seq_printf(m, "ses_ds: %u\n", ses_ds);
	seq_printf(m, "ses_us: %u\n", ses_us);
	seq_printf(m, "uas_ds: %u\n", uas_ds);
	seq_printf(m, "uas_us: %u\n", uas_us);
	seq_printf(m, "link_retrain: %u\n", link_retrain);
	seq_printf(m, "init_errors: %u\n", init_errors);
	seq_printf(m, "init_timeouts: %u\n", init_timeouts);
	seq_printf(m, "lof: %u\n", lof);
	seq_printf(m, "ginp_0: %u\n", ginp_0);
	seq_printf(m, "ginp_2: %u\n", ginp_2);
	seq_printf(m, "ginp_4: %u\n", ginp_4);
	seq_printf(m, "ginp_5: %u\n", ginp_5);
	seq_printf(m, "profile_idx: %u\n", profile_idx);
	seq_printf(m, "upbokle_tenth_db: %u\n", upbokle_10);
	seq_printf(m, "trellis_ds: %u\n", trellis_ds);
	seq_printf(m, "trellis_us: %u\n", trellis_us);
	seq_printf(m, "actsnr_ds: %u\n", actsnr_ds);
	seq_printf(m, "actsnr_us: %u\n", actsnr_us);
	seq_printf(m, "actualce: %u\n", actualce);
	seq_printf(m, "bitswap_ds: %u\n", bitswap_ds);
	seq_printf(m, "bitswap_us: %u\n", bitswap_us);
	seq_printf(m, "xtuc_vendor_idx: %u\n", xtuc_vendor_idx);
	seq_printf(m, "xtuc_vendor: %s\n", xtuc_vendor);
	seq_printf(m, "ra_mode_ds_raw: %u\n", ra_mode_raw);
	seq_printf(m, "ra_mode_ds: %s\n", ra_mode_ds);
	seq_printf(m, "inp_ds_valid: %u\n", inp_ds_valid);
	seq_printf(m, "inp_ds_h: %u\n", inp_ds_h);
	seq_printf(m, "inp_us_valid: %u\n", inp_us_valid);
	seq_printf(m, "inp_us_h: %u\n", inp_us_h);
	seq_printf(m, "mgcnt_valid: %u\n", mgcnt_valid);
	seq_printf(m, "fecs_near: %u\n", fecs_near);
	seq_printf(m, "fecs_far: %u\n", fecs_far);
	seq_printf(m, "los_near: %u\n", los_near);
	seq_printf(m, "los_far: %u\n", los_far);
	return 0;
}

static int ecnt_dsl_metrics_open(struct inode *inode, struct file *file)
{
	return single_open(file, ecnt_dsl_metrics_show, NULL);
}

static const struct proc_ops ecnt_dsl_metrics_fops = {
	.proc_open    = ecnt_dsl_metrics_open,
	.proc_read    = seq_read,
	.proc_lseek   = seq_lseek,
	.proc_release = single_release,
};

static ssize_t ecnt_dsl_cmd_write(struct file *file, const char __user *buf,
				  size_t count, loff_t *ppos)
{
	char kbuf[128];
	char *argv[9] = { NULL };
	int argc = 0;
	char *p, *tok;

	if (count >= sizeof(kbuf))
		return -EINVAL;
	if (copy_from_user(kbuf, buf, count))
		return -EFAULT;

	kbuf[count] = '\0';
	p = strim(kbuf);
	while (argc < 8 && (tok = strsep(&p, " \t")) != NULL) {
		if (*tok)
			argv[argc++] = tok;
	}
	if (argc > 0) {
		if (!strcmp(argv[0], "multimode")) {
			ecnt_dsl_start_mode(0x1002, "Multimode");
			return count;
		}
		if (!strcmp(argv[0], "vdsl2_open")) {
			ecnt_dsl_start_mode(0x100e, "VDSL2");
			return count;
		}
		if (!strcmp(argv[0], "kick") && argc >= 2) {
			unsigned long us = 0;
			if (!kstrtoul(argv[1], 0, &us))
				ecnt_set_kick_us(us);
			return count;
		}
		if (!strcmp(argv[0], "intc_dump")) {
			ecnt_dump_intc();
			return count;
		}
		if (!strcmp(argv[0], "intc_w") && argc >= 3 && ecnt_intc_base) {
			u32 off = 0, val = 0;
			if (!kstrtou32(argv[1], 16, &off) && !kstrtou32(argv[2], 16, &val) && off <= 0xfc) {
				u32 before = ioread32(ecnt_intc_base + off);
				iowrite32(val, ecnt_intc_base + off);
				pr_info("ecnt_intc[0x%02x]: 0x%08x -> 0x%08x\n",
					off, before, ioread32(ecnt_intc_base + off));
			}
			return count;
		}
		if (!strcmp(argv[0], "memr") && argc >= 2) {
			u32 phys = 0, cnt = 1, i;
			if (!kstrtou32(argv[1], 16, &phys)) {
				if (argc >= 3 && kstrtou32(argv[2], 0, &cnt))
					cnt = 1;
				if (cnt > 16) cnt = 16;
				for (i = 0; i < cnt; i++) {
					void __iomem *m = ioremap(phys + i * 4, 4);
					if (m) {
						pr_info("mem[0x%08x] = 0x%08x\n", phys + i * 4, ioread32(m));
						iounmap(m);
					}
				}
			}
			return count;
		}
		if (!strcmp(argv[0], "set") && argc >= 2) {
			unsigned long id = 0;
			u32 val = 0;
			if (!kstrtoul(argv[1], 0, &id) && g_adsl_ops && g_adsl_ops->set) {
				if (argc >= 3 && !kstrtou32(argv[2], 0, &val)) {
					if (id == 0x3002) {
						u8 bval = (u8)val;
						g_adsl_ops->set((u16)id, &bval, NULL);
					} else {
						g_adsl_ops->set((u16)id, &val, NULL);
					}
				} else {
					g_adsl_ops->set((u16)id, NULL, NULL);
				}
				pr_info("ecnt_dmt: TCIfSet(0x%lx, val=0x%x) cagrildi\n", id, val);
			}
			return count;
		}
		if (!strcmp(argv[0], "rts")) {
			if (!g_adsl_ops || !g_adsl_ops->rts_ci_cmd)
				return -ENODEV;
			g_adsl_ops->rts_ci_cmd(argc, argv, NULL);
		} else if (!strcmp(argv[0], "ghs")) {
			if (!g_adsl_ops || !g_adsl_ops->ghs_ci_cmd)
				return -ENODEV;
			g_adsl_ops->ghs_ci_cmd(argc, argv, NULL);
		} else if (!strcmp(argv[0], "dmt")) {
			if (!g_adsl_ops || !g_adsl_ops->dmt_ci_cmd)
				return -ENODEV;
			g_adsl_ops->dmt_ci_cmd(argc, argv, NULL);
		} else if (!strcmp(argv[0], "dmt2")) {
			if (!g_adsl_ops || !g_adsl_ops->dmt2_ci_cmd)
				return -ENODEV;
			g_adsl_ops->dmt2_ci_cmd(argc, argv, NULL);
		} else if (!strcmp(argv[0], "hw")) {
			if (!g_adsl_ops || !g_adsl_ops->hw_ci_cmd)
				return -ENODEV;
			g_adsl_ops->hw_ci_cmd(argc, argv, NULL);
		} else if (!strcmp(argv[0], "sw")) {
			if (!g_adsl_ops || !g_adsl_ops->sw_ci_cmd)
				return -ENODEV;
			g_adsl_ops->sw_ci_cmd(argc, argv, NULL);
		} else if (!strcmp(argv[0], "vdsl2")) {
			if (!g_vdsl_ops || !g_vdsl_ops->vdsl2_ci_cmd)
				return -ENODEV;
			g_vdsl_ops->vdsl2_ci_cmd(argc, argv, NULL);
		} else {
			if (!g_adsl_ops || !g_adsl_ops->tcif_ci_cmd)
				return -ENODEV;
			g_adsl_ops->tcif_ci_cmd(argc, argv, NULL);
		}
	}

	return count;
}

static const struct proc_ops ecnt_dsl_cmd_fops = {
	.proc_write = ecnt_dsl_cmd_write,
};

/* --------------------------------------------------------------------------
 * 8. Modül Giriş / Çıkış
 * -------------------------------------------------------------------------- */

static int __init ecnt_dmt_612_init(void)
{
	int ret;

	ecnt_init_locks();
	ecnt_init_router_mac();
	ecnt_dmt_proc_dir = proc_mkdir("ecnt_dsl", NULL);
	if (ecnt_dmt_proc_dir) {
		proc_create("status", 0444, ecnt_dmt_proc_dir,
			    &ecnt_dsl_status_fops);
		proc_create("metrics", 0444, ecnt_dmt_proc_dir,
			    &ecnt_dsl_metrics_fops);
		proc_create("cmd", 0200, ecnt_dmt_proc_dir,
			    &ecnt_dsl_cmd_fops);
	}

	ret = ecnt_dmt_core_init();
	if (ret) {
		pr_err("ecnt_dmt: tc3162_dmt çekirdek başlatma hatası: %d\n", ret);
		remove_proc_subtree("ecnt_dsl", NULL);
		return ret;
	}

	ecnt_intc_base = ioremap(0x1fb40000, 0x100);
	ecnt_dump_intc();
	hrtimer_setup(&ecnt_dmt_irq_kick, ecnt_dmt_irq_kick_fn,
		      CLOCK_MONOTONIC, HRTIMER_MODE_REL);
	ecnt_dsl_start_mode(0x100e, "VDSL2");
	led_trigger_register_simple("ecnt-dsl", &ecnt_dsl_led_trig);
	ecnt_dsl_led_apply(2);
	pr_info("ecnt_dmt: EN751221 VDSL2/ADSL2+ DMT PHY (Linux 6.12, intc_diag, kick=0) hazır\n");
	return 0;
}

static void __exit ecnt_dmt_612_exit(void)
{
	ecnt_set_kick_us(0);
	cancel_work_sync(&g_dsl_led_work);
	ecnt_dsl_led_apply(0);
	led_trigger_unregister_simple(ecnt_dsl_led_trig);
	ecnt_dsl_led_trig = NULL;
	ecnt_dmt_core_exit();
	if (ecnt_intc_base) {
		iounmap(ecnt_intc_base);
		ecnt_intc_base = NULL;
	}
	remove_proc_subtree("ecnt_dsl", NULL);
	pr_info("ecnt_dmt: DMT PHY kaldırıldı\n");
}

module_init(ecnt_dmt_612_init);
module_exit(ecnt_dmt_612_exit);

MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("EcoNet EN751221 tc3162_dmt Linux 6.12 ABI Wrapper");
