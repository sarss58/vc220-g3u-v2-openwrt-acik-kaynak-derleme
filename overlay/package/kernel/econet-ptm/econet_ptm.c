// SPDX-License-Identifier: GPL-2.0
/*
 * econet_ptm.c - EcoNet EN751221 için açık kaynaklı Linux 6.12+ PTM (VDSL2)
 * MAC + TPSTC + SCU WAN Mux + L2encap köprü sürücüsü.
 *
 * Veri yolu:
 *   DMT PHY (ecnt_dmt_612) <-> PTM MAC (0x1fb62000) <-> GDMA2 (0x1fb51400)
 *   <-> QDMA1 (0x1fb55000, econet-eth gmac1 / eth1).
 */

#include <linux/module.h>
#include <linux/kernel.h>
#include <linux/init.h>
#include <linux/io.h>
#include <linux/delay.h>
#include <linux/netdevice.h>
#include <linux/skbuff.h>
#include <linux/etherdevice.h>
#include <linux/workqueue.h>
#include <linux/of.h>
#include <linux/of_net.h>
#include <linux/proc_fs.h>
#include <linux/seq_file.h>
#include <linux/uaccess.h>
#include <linux/mutex.h>
#include <linux/atomic.h>

/* Fiziksel MMIO taban adresleri (MIPS KSEG1 0xbf... -> phys 0x1f...) */
#define ECNT_TPSTC_PHYS		0x1f900000UL
#define ECNT_TPSTC_SIZE		0x2000UL
#define TPSTC_TX_CTRL_OFF	0x0f00
#define TPSTC_RX_CTRL_OFF	0x1080

#define ECNT_SCU_PHYS		0x1fb00000UL
#define ECNT_SCU_SIZE		0x1000UL
#define SCU_WAN_CONF_OFF	0x0070	/* bits 2:0 -> 0=GPON, 1=EPON, 2=PTM, 3=ATM */
#define SCU_WAN_MODE_PTM	2U
#define SCU_CHIP_FEAT_OFF	0x008c	/* bit 5 (0x20): PTM/VDSL desteği */
#define SCU_RSTCTRL1_OFF	0x0834	/* bit 5 (0x20): EN751221_PTM_MAC_RST */
#define SCU_PTM_CLK_OFF		0x092c	/* bit 5 (0x20): PTM MAC saat kapısı (clock gate) */

/* Salt okunur teşhis amaçlı FE MMIO bölgesi */
#define ECNT_FE_PHYS		0x1fb50000UL
#define ECNT_FE_SIZE		0x2000UL

#define ECNT_PTM_MAC_PHYS	0x1fb62000UL
#define ECNT_PTM_MAC_SIZE	0x1000UL
#define PTM_MAC_STATUS_OFF	0x0000	/* 0x1fb62000: (val & 0xc) == 0xc -> idle */
#define PTM_MAC_CTRL_OFF	0x0004	/* 0x1fb62004: bit0 TX, bit8 RX, bit17 rst */

/* Stok mt7510ptm.ko PTM_API_Get_Reg içinde okunan doğrulanmış sayaç ofsetleri */
static const u16 ecnt_ptm_cnt_offs[] = {
	0x080, 0x084, 0x088, 0x08c, 0x094,
	0x100, 0x104, 0x108, 0x10c, 0x110, 0x114, 0x118, 0x11c,
	0x130, 0x134, 0x138, 0x13c, 0x140, 0x144, 0x148, 0x14c,
	0x160, 0x164, 0x168, 0x16c, 0x170, 0x174, 0x178, 0x17c,
};

/* ecnt_dmt_612 modülünden dışa aktarılan kanca ve yardımcı */
typedef void (*ecnt_dsl_event_cb_t)(int event, int arg);
extern int (*ptm_L2encap_gen_hook_func)(void *data, size_t len);
extern int ecnt_dmt_set_no_dummy_rw(int enable);
extern int ecnt_dmt_register_event_cb(ecnt_dsl_event_cb_t cb);
extern void ecnt_dmt_unregister_event_cb(void);
extern int ecnt_dmt_get_last_event(void);

static char *wan_dev = "eth1";
module_param(wan_dev, charp, 0444);
MODULE_PARM_DESC(wan_dev, "PTM GDMA2/QDMA1 için bağlı econet-eth ağ arayüzü (varsayılan: eth1)");

static bool l2encap_tx = true;
module_param(l2encap_tx, bool, 0644);
MODULE_PARM_DESC(l2encap_tx, "ptm_L2encap_gen paketlerini wan_dev uzerinden gonder (varsayilan: 1)");

struct econet_ptm_ctx {
	void __iomem *tpstc_base;
	void __iomem *scu_base;
	void __iomem *ptm_base;
	void __iomem *fe_base;
	struct proc_dir_entry *proc_dir;
	struct mutex hw_lock;
	struct sk_buff_head l2_txq;
	struct work_struct l2_work;
	struct work_struct link_work;
	atomic_t pending_event;
	char resolved_wan[IFNAMSIZ];
	bool active;
};

static struct econet_ptm_ctx *g_ptm;

static struct net_device *econet_ptm_resolve_wan_dev(void)
{
	struct device_node *np, *mac_np;
	struct net_device *ndev = NULL;

	np = of_find_compatible_node(NULL, NULL, "econet,en751221-ptm");
	if (np) {
		mac_np = of_parse_phandle(np, "econet,gmac", 0);
		of_node_put(np);
		if (mac_np) {
			ndev = of_find_net_device_by_node(mac_np);
			of_node_put(mac_np);
			if (ndev)
				return ndev;
		}
	}

	return dev_get_by_name(&init_net, wan_dev);
}

/*
 * PTM MAC (0x1fb62000) saat kapısının (0x1fb0092c bit 5) açık olduğundan emin ol.
 * DİKKAT: Bu bit asla kapatılmaz (0'a çekilmez); saat kapalıyken 0x1fb62xxx
 * okuması MIPS veri yolunu kilitler.
 */
static void econet_ptm_ensure_clk(struct econet_ptm_ctx *ctx)
{
	u32 clk = readl(ctx->scu_base + SCU_PTM_CLK_OFF);

	if (!(clk & 0x20U)) {
		writel(clk | 0x20U, ctx->scu_base + SCU_PTM_CLK_OFF);
		udelay(100);
		pr_info("econet_ptm: SCU PTM clock (0x1fb0092c) etkinleştirildi: 0x%08x -> 0x%08x\n",
			clk, readl(ctx->scu_base + SCU_PTM_CLK_OFF));
	}
}

static bool econet_ptm_mmio_ready(struct econet_ptm_ctx *ctx)
{
	u32 clk = readl(ctx->scu_base + SCU_PTM_CLK_OFF);
	u32 rst = readl(ctx->scu_base + SCU_RSTCTRL1_OFF);

	return (clk & 0x20U) && !(rst & 0x20U);
}

/*
 * Stok qdma_wan.ko:init_module (0xf0..0x140) ve airoha_xpon_select_wan:
 * WAN MAC mux (SCU 0x1fb00070) alt 3 bitini MAC_TYPE_PTM (2) olarak ayarlar.
 */
static void econet_ptm_set_mac_mux(struct econet_ptm_ctx *ctx)
{
	u32 old_val = readl(ctx->scu_base + SCU_WAN_CONF_OFF);
	u32 new_val = (old_val & ~0x7U) | SCU_WAN_MODE_PTM;

	if (old_val != new_val) {
		writel(new_val, ctx->scu_base + SCU_WAN_CONF_OFF);
		pr_info("econet_ptm: SCU WAN MAC mux 0x1fb00070: 0x%08x -> 0x%08x (MAC_TYPE_PTM)\n",
			old_val, readl(ctx->scu_base + SCU_WAN_CONF_OFF));
	}
}

static void econet_tpstc_txrx_reset(struct econet_ptm_ctx *ctx)
{
	u32 tx_val = readl(ctx->tpstc_base + TPSTC_TX_CTRL_OFF);
	u32 rx_val = readl(ctx->tpstc_base + TPSTC_RX_CTRL_OFF);

	if ((tx_val & 0xfU) == 2 && (rx_val & 0xfU) == 2) {
		writel((tx_val & ~0xfU) | 2U, ctx->tpstc_base + TPSTC_TX_CTRL_OFF);
		writel((rx_val & ~0xfU) | 2U, ctx->tpstc_base + TPSTC_RX_CTRL_OFF);
		pr_debug("econet_ptm: tpstc_txRxReset tamamlandı\n");
	} else {
		pr_debug("econet_ptm: TPSTC ATM modunda (tx=0x%x, rx=0x%x)\n",
			 tx_val, rx_val);
	}
}

static void econet_ptm_reset_hold(struct econet_ptm_ctx *ctx)
{
	u32 mac_st = 0, rst;
	int tries;

	econet_ptm_ensure_clk(ctx);
	rst = readl(ctx->scu_base + SCU_RSTCTRL1_OFF);
	if (rst & 0x20U) {
		/* Zaten reset basiliysa PTM MMIO'ya dokunmadan yalnizca TPSTC sifirla */
		econet_tpstc_txrx_reset(ctx);
		return;
	}

	udelay(2000);
	for (tries = 0; tries < 20; tries++) {
		mac_st = readl(ctx->ptm_base + PTM_MAC_STATUS_OFF);
		if ((mac_st & 0xcU) == 0xcU)
			break;
		udelay(1000);
	}
	if ((mac_st & 0xcU) == 0xcU) {
		rst = readl(ctx->scu_base + SCU_RSTCTRL1_OFF);
		writel(rst | 0x20U, ctx->scu_base + SCU_RSTCTRL1_OFF);
		/* Reset basiliyken ptm_base (0x1fb62xxx) adresine erisilmez! */
		econet_tpstc_txrx_reset(ctx);
		pr_debug("econet_ptm: PTM reset hold\n");
	} else {
		pr_warn("econet_ptm: PTM MAC idle değil (0x%08x), hold atlandı\n",
			mac_st);
	}
}

static void econet_ptm_reset_release(struct econet_ptm_ctx *ctx)
{
	u32 rst, ctrl;

	econet_ptm_ensure_clk(ctx);
	rst = readl(ctx->scu_base + SCU_RSTCTRL1_OFF);
	writel(rst & ~0x20U, ctx->scu_base + SCU_RSTCTRL1_OFF);
	udelay(1000);
	ctrl = readl(ctx->ptm_base + PTM_MAC_CTRL_OFF);
	writel(ctrl & ~0x20000U, ctx->ptm_base + PTM_MAC_CTRL_OFF);
	pr_debug("econet_ptm: PTM reset release\n");
}

static void econet_ptm_hw_stop(struct econet_ptm_ctx *ctx)
{
	u32 ctrl;

	if (!econet_ptm_mmio_ready(ctx))
		return;

	ctrl = readl(ctx->ptm_base + PTM_MAC_CTRL_OFF);
	ctrl &= ~0x1U;		/* PTM TX kapat */
	writel(ctrl, ctx->ptm_base + PTM_MAC_CTRL_OFF);
	ctrl &= ~0x100U;	/* PTM RX kapat */
	writel(ctrl, ctx->ptm_base + PTM_MAC_CTRL_OFF);
}

static void econet_ptm_hw_start(struct econet_ptm_ctx *ctx)
{
	u32 ctrl;

	if (!econet_ptm_mmio_ready(ctx))
		return;

	ctrl = readl(ctx->ptm_base + PTM_MAC_CTRL_OFF);
	ctrl |= 0x100U;		/* PTM RX (bit8) aç */
	writel(ctrl, ctx->ptm_base + PTM_MAC_CTRL_OFF);
	ctrl |= 0x1U;		/* PTM TX (bit0) aç */
	writel(ctrl, ctx->ptm_base + PTM_MAC_CTRL_OFF);
}

/*
 * Stok cos + mt7510ptm.ko::ptm_doResetSequence_write_proc karsiligi:
 * Showtime (event=1) sonrasi TPSTC PTM modundayken (tx&0xf==2 && rx&0xf==2)
 * PTM MAC + TPSTC eszamanli sifirlanir ve TX/RX etkinlestirilir.
 */
static void econet_ptm_do_reset_sequence(struct econet_ptm_ctx *ctx, bool start)
{
	u32 tx_ctrl, rx_ctrl;

	mutex_lock(&ctx->hw_lock);
	econet_ptm_hw_stop(ctx);
	econet_ptm_set_mac_mux(ctx);
	econet_ptm_reset_hold(ctx);

	if (start) {
		econet_ptm_reset_release(ctx);
		ecnt_dmt_set_no_dummy_rw(1);
		econet_ptm_hw_start(ctx);
		tx_ctrl = readl(ctx->tpstc_base + TPSTC_TX_CTRL_OFF);
		rx_ctrl = readl(ctx->tpstc_base + TPSTC_RX_CTRL_OFF);
		pr_info("econet_ptm: Showtime/reset tamamlandi (tpstc_tx=0x%08x, tpstc_rx=0x%08x, ptm_ctrl=0x%08x)\n",
			tx_ctrl, rx_ctrl,
			econet_ptm_mmio_ready(ctx) ? readl(ctx->ptm_base + PTM_MAC_CTRL_OFF) : 0);
	} else {
		pr_info("econet_ptm: link-down PTM durduruldu (reset hold)\n");
	}
	mutex_unlock(&ctx->hw_lock);
}

static void econet_ptm_link_work_fn(struct work_struct *work)
{
	struct econet_ptm_ctx *ctx = container_of(work, struct econet_ptm_ctx, link_work);
	int ev;

	if (!READ_ONCE(ctx->active))
		return;

	ev = atomic_xchg(&ctx->pending_event, -1);
	if (ev < 0)
		return;

	if (ev == 1) {
		/* TCIfEventNotify(0x20): DSL Showtime */
		econet_ptm_do_reset_sequence(ctx, true);
	} else if (ev == 2 || ev == 3) {
		/* TCIfEventNotify(0x10 / 0x08): hat koptu / yeniden egitim */
		econet_ptm_do_reset_sequence(ctx, false);
	}
}

static void econet_ptm_dsl_event_cb(int event, int arg)
{
	struct econet_ptm_ctx *ctx = READ_ONCE(g_ptm);

	if (!ctx || !READ_ONCE(ctx->active))
		return;
	if (event == 1 || event == 2 || event == 3) {
		atomic_set(&ctx->pending_event, event);
		schedule_work(&ctx->link_work);
	}
}

/*
 * Stok mt7510ptm_decompiled.c:ptm_L2encap_gen(void *data, size_t len) karşılığı.
 */
static void econet_ptm_l2encap_work_fn(struct work_struct *work)
{
	struct econet_ptm_ctx *ctx = container_of(work, struct econet_ptm_ctx, l2_work);
	const char *devname = ctx->resolved_wan[0] ? ctx->resolved_wan : wan_dev;
	struct sk_buff *skb;
	struct net_device *ndev;

	while ((skb = skb_dequeue(&ctx->l2_txq)) != NULL) {
		if (!READ_ONCE(ctx->active) || !READ_ONCE(l2encap_tx)) {
			consume_skb(skb);
			continue;
		}
		ndev = dev_get_by_name(&init_net, devname);
		if (!ndev || !netif_running(ndev)) {
			if (ndev)
				dev_put(ndev);
			consume_skb(skb);
			continue;
		}
		skb->dev = ndev;
		dev_queue_xmit(skb);
		dev_put(ndev);
	}
}

static int econet_ptm_l2encap_gen(void *data, size_t len)
{
	struct econet_ptm_ctx *ctx = READ_ONCE(g_ptm);
	struct sk_buff *skb;
	size_t alloc_len;

	if (!ctx || !READ_ONCE(ctx->active) || !READ_ONCE(l2encap_tx))
		return 0;
	if (!data || !len || len > 2048)
		return 0;
	if (skb_queue_len(&ctx->l2_txq) >= 64)
		return -ENOBUFS;

	alloc_len = max_t(size_t, len, ETH_ZLEN);
	skb = alloc_skb(alloc_len + NET_SKB_PAD, GFP_ATOMIC);
	if (!skb)
		return -ENOMEM;

	skb_reserve(skb, NET_SKB_PAD);
	skb_put_data(skb, data, len);
	if (len < ETH_ZLEN)
		skb_put_zero(skb, ETH_ZLEN - len);
	skb_reset_mac_header(skb);
	skb->protocol = htons(ETH_P_ALL);
	pr_info_ratelimited("econet_ptm: l2encap queued len=%zu\n", len);

	skb_queue_tail(&ctx->l2_txq, skb);
	schedule_work(&ctx->l2_work);
	return 0;
}

static int econet_ptm_status_show(struct seq_file *m, void *v)
{
	struct econet_ptm_ctx *ctx = g_ptm;
	struct net_device *ndev = econet_ptm_resolve_wan_dev();
	u32 rst, val;
	size_t i;
	int nz = 0;

	seq_printf(m, "active: %d\n", ctx && ctx->active ? 1 : 0);
	if (ctx) {
		rst = readl(ctx->scu_base + SCU_RSTCTRL1_OFF);
		seq_printf(m, "scu_wan_mux    (0x1fb00070): 0x%08x\n",
			   readl(ctx->scu_base + SCU_WAN_CONF_OFF));
		seq_printf(m, "scu_chip_feat  (0x1fb0008c): 0x%08x\n",
			   readl(ctx->scu_base + SCU_CHIP_FEAT_OFF));
		seq_printf(m, "scu_rstctrl1   (0x1fb00834): 0x%08x\n", rst);
		seq_printf(m, "scu_ptm_clk    (0x1fb0092c): 0x%08x\n",
			   readl(ctx->scu_base + SCU_PTM_CLK_OFF));

		if (econet_ptm_mmio_ready(ctx)) {
			seq_printf(m, "ptm_mac_status (0x1fb62000): 0x%08x\n",
				   readl(ctx->ptm_base + PTM_MAC_STATUS_OFF));
			seq_printf(m, "ptm_mac_ctrl   (0x1fb62004): 0x%08x\n",
				   readl(ctx->ptm_base + PTM_MAC_CTRL_OFF));
		} else {
			seq_puts(m, "ptm_mac: (clock gated or in reset)\n");
		}

		seq_printf(m, "tpstc_tx_ctrl  (0x1f900f00): 0x%08x\n",
			   readl(ctx->tpstc_base + TPSTC_TX_CTRL_OFF));
		seq_printf(m, "tpstc_rx_ctrl  (0x1f901080): 0x%08x\n",
			   readl(ctx->tpstc_base + TPSTC_RX_CTRL_OFF));
		seq_printf(m, "tpstc_tx_b0_ok (0x1f900f24): 0x%08x  underrun(0xf28): 0x%08x\n",
			   readl(ctx->tpstc_base + 0x0f24),
			   readl(ctx->tpstc_base + 0x0f28));
		seq_printf(m, "tpstc_tx_b1_ok (0x1f900f38): 0x%08x  underrun(0xf3c): 0x%08x\n",
			   readl(ctx->tpstc_base + 0x0f38),
			   readl(ctx->tpstc_base + 0x0f3c));
		seq_printf(m, "tpstc_rx_b0_ok (0x1f901094): 0x%08x  b1_ok(0x1098): 0x%08x  fifo_full(0x10a0): 0x%08x\n",
			   readl(ctx->tpstc_base + 0x1094),
			   readl(ctx->tpstc_base + 0x1098),
			   readl(ctx->tpstc_base + 0x10a0));

		if (ctx->fe_base && !(rst & 0x6U)) {
			seq_printf(m, "fe_cdma1_crsn0 (0x1fb50410): 0x%08x\n",
				   readl(ctx->fe_base + 0x0410));
			seq_printf(m, "fe_gdm1_fwd    (0x1fb50500): 0x%08x\n",
				   readl(ctx->fe_base + 0x0500));
			seq_printf(m, "fe_gdm1_vlan   (0x1fb50510): 0x%08x\n",
				   readl(ctx->fe_base + 0x0510));
			seq_printf(m, "fe_cdma2_vlan  (0x1fb51400): 0x%08x\n",
				   readl(ctx->fe_base + 0x1400));
			seq_printf(m, "fe_cdma2_ch    (0x1fb5140c): 0x%08x\n",
				   readl(ctx->fe_base + 0x140c));
			seq_printf(m, "fe_cdma2_crsn0 (0x1fb51410): 0x%08x\n",
				   readl(ctx->fe_base + 0x1410));
			seq_printf(m, "fe_gdm2_fwd    (0x1fb51500): 0x%08x\n",
				   readl(ctx->fe_base + 0x1500));
			seq_printf(m, "fe_gdm2_vlan   (0x1fb51510): 0x%08x\n",
				   readl(ctx->fe_base + 0x1510));
			seq_printf(m, "fe_gdm2_len    (0x1fb51514): 0x%08x\n",
				   readl(ctx->fe_base + 0x1514));
			seq_printf(m, "fe_gdm2_tx_ch  (0x1fb51524): 0x%08x\n",
				   readl(ctx->fe_base + 0x1524));
			seq_printf(m, "fe_gdm2_rx_ch  (0x1fb51528): 0x%08x\n",
				   readl(ctx->fe_base + 0x1528));
			seq_printf(m, "fe_gdm2_tx_vld (0x1fb51570): 0x%08x\n",
				   readl(ctx->fe_base + 0x1570));
		}

		if (econet_ptm_mmio_ready(ctx)) {
			seq_puts(m, "ptm_counters_nz:");
			for (i = 0; i < ARRAY_SIZE(ecnt_ptm_cnt_offs); i++) {
				u16 off = ecnt_ptm_cnt_offs[i];
				val = readl(ctx->ptm_base + off);
				if (val) {
					seq_printf(m, " +0x%03x=0x%08x", off, val);
					nz++;
				}
			}
			if (!nz)
				seq_puts(m, " (all zero)");
			seq_puts(m, "\n");
		}
	}
	seq_printf(m, "wan_dev: %s (%s)\n",
		   ndev ? ndev->name : wan_dev,
		   ndev ? (netif_running(ndev) ? "up" : "down") : "missing");
	if (ndev)
		dev_put(ndev);

	return 0;
}

static int econet_ptm_status_open(struct inode *inode, struct file *file)
{
	return single_open(file, econet_ptm_status_show, NULL);
}

static const struct proc_ops econet_ptm_status_fops = {
	.proc_open    = econet_ptm_status_open,
	.proc_read    = seq_read,
	.proc_lseek   = seq_lseek,
	.proc_release = single_release,
};

static ssize_t econet_ptm_reset_write(struct file *file, const char __user *buf,
				      size_t count, loff_t *ppos)
{
	struct econet_ptm_ctx *ctx = g_ptm;
	char kbuf[8];

	if (!ctx || count == 0 || count >= sizeof(kbuf))
		return -EINVAL;
	if (copy_from_user(kbuf, buf, count))
		return -EFAULT;
	kbuf[count] = '\0';

	if (kbuf[0] == '1') {
		econet_ptm_do_reset_sequence(ctx, true);
	} else if (kbuf[0] == '0') {
		econet_ptm_do_reset_sequence(ctx, false);
	}
	return count;
}

static const struct proc_ops econet_ptm_reset_fops = {
	.proc_write = econet_ptm_reset_write,
};

static int __init econet_ptm_init(void)
{
	struct econet_ptm_ctx *ctx;
	u32 feat;
	int err;

	ctx = kzalloc(sizeof(*ctx), GFP_KERNEL);
	if (!ctx)
		return -ENOMEM;

	ctx->scu_base = ioremap(ECNT_SCU_PHYS, ECNT_SCU_SIZE);
	if (!ctx->scu_base) {
		err = -ENOMEM;
		goto err_free;
	}

	feat = readl(ctx->scu_base + SCU_CHIP_FEAT_OFF);
	if (!(feat & 0x20U)) {
		pr_info("econet_ptm: donanım PTM desteği bildirmiyor (0x%08x)\n",
			feat);
		err = -ENODEV;
		goto err_unmap_scu;
	}

	ctx->tpstc_base = ioremap(ECNT_TPSTC_PHYS, ECNT_TPSTC_SIZE);
	ctx->ptm_base = ioremap(ECNT_PTM_MAC_PHYS, ECNT_PTM_MAC_SIZE);
	ctx->fe_base = ioremap(ECNT_FE_PHYS, ECNT_FE_SIZE);
	if (!ctx->tpstc_base || !ctx->ptm_base) {
		err = -ENOMEM;
		goto err_unmap_all;
	}

	mutex_init(&ctx->hw_lock);
	atomic_set(&ctx->pending_event, -1);
	INIT_WORK(&ctx->link_work, econet_ptm_link_work_fn);

	econet_ptm_do_reset_sequence(ctx, true);

	{
		struct net_device *ndev = econet_ptm_resolve_wan_dev();
		if (ndev) {
			strscpy(ctx->resolved_wan, ndev->name, sizeof(ctx->resolved_wan));
			dev_put(ndev);
		} else {
			strscpy(ctx->resolved_wan, wan_dev, sizeof(ctx->resolved_wan));
		}
	}

	skb_queue_head_init(&ctx->l2_txq);
	INIT_WORK(&ctx->l2_work, econet_ptm_l2encap_work_fn);
	g_ptm = ctx;
	ctx->active = true;
	ptm_L2encap_gen_hook_func = econet_ptm_l2encap_gen;
	ecnt_dmt_register_event_cb(econet_ptm_dsl_event_cb);

	/* Modul yuklenmeden hemen once Showtime gerceklestiyse tekrar senkronize et */
	if (ecnt_dmt_get_last_event() == 1)
		econet_ptm_do_reset_sequence(ctx, true);

	ctx->proc_dir = proc_mkdir("ecnt_ptm", NULL);
	if (ctx->proc_dir) {
		proc_create("status", 0444, ctx->proc_dir,
			    &econet_ptm_status_fops);
		proc_create("reset", 0200, ctx->proc_dir,
			    &econet_ptm_reset_fops);
	}

	pr_info("econet_ptm: EN751221 PTM MAC/TPSTC köprüsü hazır (wan_dev=%s)\n",
		wan_dev);
	return 0;

err_unmap_all:
	if (ctx->fe_base)
		iounmap(ctx->fe_base);
	if (ctx->ptm_base)
		iounmap(ctx->ptm_base);
	if (ctx->tpstc_base)
		iounmap(ctx->tpstc_base);
err_unmap_scu:
	iounmap(ctx->scu_base);
err_free:
	kfree(ctx);
	return err;
}

static void __exit econet_ptm_exit(void)
{
	struct econet_ptm_ctx *ctx = g_ptm;

	if (!ctx)
		return;

	ecnt_dmt_unregister_event_cb();
	ptm_L2encap_gen_hook_func = NULL;
	WRITE_ONCE(ctx->active, false);
	cancel_work_sync(&ctx->link_work);
	cancel_work_sync(&ctx->l2_work);
	skb_queue_purge(&ctx->l2_txq);
	g_ptm = NULL;

	remove_proc_subtree("ecnt_ptm", NULL);
	econet_ptm_hw_stop(ctx);
	mutex_destroy(&ctx->hw_lock);

	if (ctx->fe_base)
		iounmap(ctx->fe_base);
	iounmap(ctx->ptm_base);
	iounmap(ctx->tpstc_base);
	iounmap(ctx->scu_base);
	kfree(ctx);
	pr_info("econet_ptm: kaldırıldı\n");
}

module_init(econet_ptm_init);
module_exit(econet_ptm_exit);

MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("EcoNet EN751221 VDSL2 PTM MAC/TPSTC Bridge Driver (Linux 6.12+)");
