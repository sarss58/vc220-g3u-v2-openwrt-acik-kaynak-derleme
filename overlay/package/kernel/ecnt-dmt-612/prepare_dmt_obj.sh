#!/bin/sh
# tc3162_dmt.ko (Linux 2.6.36 MIPS32 BE O32 non-PIC) dosyasını
# Linux 6.12/6.18 ile yeniden bağlanabilir (relinkable) .o nesnesine dönüştürür.
set -eu

SRC_KO="${1:?Kullanim: prepare_dmt_obj.sh <tc3162_dmt.ko> <out.o>}"
OUT_O="${2:?Kullanim: prepare_dmt_obj.sh <tc3162_dmt.ko> <out.o>}"
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
OBJCOPY="${OBJCOPY:-mips-openwrt-linux-musl-objcopy}"
LD_BIN="${LD_BIN:-mips-openwrt-linux-musl-ld}"
GCC_BIN="${OBJCOPY%objcopy}gcc"
AR_BIN="${OBJCOPY%objcopy}ar"
TOOLCHAIN_BUILD_DIR="${TOOLCHAIN_BUILD_DIR:-}"

if ! command -v "$OBJCOPY" >/dev/null 2>&1; then
    echo "HATA: objcopy bulunamadi ($OBJCOPY)" >&2
    exit 1
fi

if [ ! -f "$SRC_KO" ]; then
    echo "HATA: kaynak tc3162_dmt.ko bulunamadi ($SRC_KO)" >&2
    exit 1
fi

EXPECTED_SHA256="da9bf18f6088a0905b20037f01d2cbd8f67169225966bbb9a4358a201d8584d9"
ACTUAL_SHA256="$(sha256sum "$SRC_KO" | awk '{print $1}')"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ] && [ "${ALLOW_UNVERIFIED_DMT_KO:-0}" != "1" ]; then
    echo "HATA: tc3162_dmt.ko SHA-256 dogrulamasi basarisiz! Sabit .bss ofsetleri (0x11994, 0x2de54) farkli binaryde kernel Oops/panic olusturur." >&2
    echo "  Beklenen : $EXPECTED_SHA256" >&2
    echo "  Bulunan  : $ACTUAL_SHA256" >&2
    echo "  Gecersiz kilmak icin ALLOW_UNVERIFIED_DMT_KO=1 verilebilir (onerilmez)." >&2
    exit 1
fi

TMP_O="${OUT_O}.redef.o"
TMP2_O="${OUT_O}.stripped.o"

# 1. 2.6.36 modul metadata bolumlerini kaldir ve sembolleri ecnt_shim_* olarak yeniden adlandir
"$OBJCOPY" \
    --remove-section=.modinfo \
    --remove-section=__versions \
    --remove-section=.gnu.linkonce.this_module \
    --remove-section=.rel.gnu.linkonce.this_module \
    --remove-section=.pdr \
    --remove-section=.rel.pdr \
    --redefine-syms="${SCRIPT_DIR}/redefine_syms.txt" \
    --add-symbol ecnt_dmt_ghs_ctx_ptr=.bss:0x11994,global,object \
    --add-symbol ecnt_dmt_vdsl2_ctx_ptr=.bss:0x2de54,global,object \
    "$SRC_KO" "$TMP_O"

# 2. PF_NOFREEZE task_struct->flags offset yamasi (0x0c -> 0x10) ve
#    ecnt_shim_{delay1ms,delayDmtSymbols,linux_pause} sembollerini UND (SHN_UNDEF) yap
python3 - "$TMP_O" << 'PYEOF'
import struct
import sys
from pathlib import Path

p = Path(sys.argv[1])
b = bytearray(p.read_bytes())

old = bytes.fromhex("8c62000c34428000ac62000c")
new = bytes.fromhex("8c62001034428000ac620010")
cnt = bytes(b).count(old)
if cnt != 1:
    raise SystemExit(f"HATA: PF_NOFREEZE kalibi beklenen 1 yerine {cnt} kez bulundu")
idx = bytes(b).index(old)
b[idx:idx + len(old)] = new

# ELF32 Big-Endian section header & symtab parse
e_shoff, = struct.unpack(">I", b[32:36])
e_shentsize, e_shnum, e_shstrndx = struct.unpack(">HHH", b[46:52])
shdrs = [struct.unpack(">IIIIIIIIII", b[e_shoff + i * e_shentsize:e_shoff + (i + 1) * e_shentsize]) for i in range(e_shnum)]

shstr_off = shdrs[e_shstrndx][4]
def get_cstr(base, off):
    end = b.index(0, base + off)
    return b[base + off:end].decode("ascii", errors="replace")

rts_stub_names = {
    "Vdsl2RtsLogRPmdMsg",
    "Vdsl2RtsLogOPmdMsg",
    "Vdsl2RtsLogPhase1Msg",
    "Vdsl2RtsLogTeqTimeDomainPattern",
    "Vdsl2RtsLogTeqPattern",
    "Vdsl2RtsLogSTSnrSnrm",
    "Vdsl2RtsLogSignalPwr",
    "Vdsl2RtsLogErrPwr",
    "Vdsl2RtsLogPhase3Msg",
    "Adsl2RtsLogMsg4",
    "Adsl2RtsLogErrPwr",
    "Adsl2RtsLogNoise",
    "Adsl2RtsLogTeqPattern",
    "Adsl2RtsLogReverbTeqPattern",
    "Adsl2RtsLogReverbPattern",
    "Adsl2RtsLogQuietBeforeTeq",
    "Adsl1RtsInitbngRec",
    "Adsl1RtsCrvb2FFTSig2",
    "Adsl1RtsCrvb2FFTSig",
    "Adsl1RtsB1Rec",
}
rts_stub_secs = {".text." + name: name for name in rts_stub_names}
sec_by_idx = {}
stubbed_secs = set()
stub_insn = bytes.fromhex("03e0000800001021")  # jr ra; move v0, zero

for idx_sh, sh in enumerate(shdrs):
    sh_name, sh_type, _, _, sh_offset, sh_size, sh_link, _, _, sh_entsize = sh
    sname = get_cstr(shstr_off, sh_name)
    sec_by_idx[idx_sh] = sname
    if sname in rts_stub_secs:
        if sh_size < 8:
            raise SystemExit(f"HATA: {sname} boyutu cok kucuk: {sh_size}")
        b[sh_offset:sh_offset + 8] = stub_insn
        stubbed_secs.add(sname)

if len(stubbed_secs) != len(rts_stub_secs):
    raise SystemExit(f"HATA: Eksik RTS stub bolumleri: {set(rts_stub_secs) - stubbed_secs}")

targets = {"ecnt_shim_delay1ms", "ecnt_shim_delayDmtSymbols", "ecnt_shim_linux_pause"}
found = set()
verified_stubs = set()
for sh in shdrs:
    sh_name, sh_type, _, _, sh_offset, sh_size, sh_link, _, _, sh_entsize = sh
    if sh_type == 2:  # SHT_SYMTAB
        str_off = shdrs[sh_link][4]
        n = sh_size // sh_entsize
        for j in range(n):
            off = sh_offset + j * sh_entsize
            st_name, st_value, st_size, st_info, st_other, st_shndx = struct.unpack(">IIIBBH", b[off:off + 16])
            name = get_cstr(str_off, st_name)
            if name in targets:
                found.add(name)
                # STB_GLOBAL (1) << 4 | STT_NOTYPE (0) = 0x10, SHN_UNDEF = 0
                struct.pack_into(">IIIBBH", b, off, st_name, 0, 0, 0x10, 0, 0)
            elif name in rts_stub_names:
                sname = sec_by_idx.get(st_shndx, "")
                if sname != ".text." + name or st_value != 0:
                    raise SystemExit(f"HATA: {name} beklenmeyen sembol yerlesimi: sec={sname} val={st_value}")
                verified_stubs.add(name)

if found != targets:
    raise SystemExit(f"HATA: Eksik UND hedefleri: {targets - found}")
if verified_stubs != rts_stub_names:
    raise SystemExit(f"HATA: Eksik RTS stub sembolleri: {rts_stub_names - verified_stubs}")

print(f"RTS log stack korumasi: {len(verified_stubs)} fonksiyon stublandi (>= 1120B frame)")
p.write_bytes(bytes(b))
PYEOF

# 3. Artik referanssiz kalan Timer0/2.6.36-gp bagimli delay/pause bolumlerini ve stublanan RTS reloclarini kaldir
"$OBJCOPY" \
    --remove-section=.text.delay1ms \
    --remove-section=.rel.text.delay1ms \
    --remove-section=.text.delayDmtSymbols \
    --remove-section=.rel.text.delayDmtSymbols \
    --remove-section=.text.linux_pause \
    --remove-section=.rel.text.linux_pause \
    --remove-section=.rel.text.Vdsl2RtsLogRPmdMsg \
    --remove-section=.rel.text.Vdsl2RtsLogOPmdMsg \
    --remove-section=.rel.text.Vdsl2RtsLogPhase1Msg \
    --remove-section=.rel.text.Vdsl2RtsLogTeqTimeDomainPattern \
    --remove-section=.rel.text.Vdsl2RtsLogTeqPattern \
    --remove-section=.rel.text.Vdsl2RtsLogSTSnrSnrm \
    --remove-section=.rel.text.Vdsl2RtsLogSignalPwr \
    --remove-section=.rel.text.Vdsl2RtsLogErrPwr \
    --remove-section=.rel.text.Vdsl2RtsLogPhase3Msg \
    --remove-section=.rel.text.Adsl2RtsLogMsg4 \
    --remove-section=.rel.text.Adsl2RtsLogErrPwr \
    --remove-section=.rel.text.Adsl2RtsLogNoise \
    --remove-section=.rel.text.Adsl2RtsLogTeqPattern \
    --remove-section=.rel.text.Adsl2RtsLogReverbTeqPattern \
    --remove-section=.rel.text.Adsl2RtsLogReverbPattern \
    --remove-section=.rel.text.Adsl2RtsLogQuietBeforeTeq \
    --remove-section=.rel.text.Adsl1RtsInitbngRec \
    --remove-section=.rel.text.Adsl1RtsCrvb2FFTSig2 \
    --remove-section=.rel.text.Adsl1RtsCrvb2FFTSig \
    --remove-section=.rel.text.Adsl1RtsB1Rec \
    "$TMP_O" "$TMP2_O"
rm -f "$TMP_O"
TMP_O="$TMP2_O"

# 3. GCC soft-fp kaynaklarını -mno-abicalls -fno-pic -msoft-float ile derleyip
#    non-PIC çekirdek modülüyle uyumlu libsoftfp.a oluştur ve relink et
LIBGCC_SRC=""
if [ -n "$TOOLCHAIN_BUILD_DIR" ]; then
    LIBGCC_SRC="$(find "$TOOLCHAIN_BUILD_DIR" -maxdepth 3 -type d -name libgcc 2>/dev/null | head -n 1)"
fi
if [ -z "$LIBGCC_SRC" ] || [ ! -d "$LIBGCC_SRC/soft-fp" ]; then
    echo "HATA: GCC soft-fp dizini bulunamadi ($TOOLCHAIN_BUILD_DIR)" >&2
    exit 1
fi

SFP_TMP="$(dirname "$OUT_O")/softfp_build"
rm -rf "$SFP_TMP"
mkdir -p "$SFP_TMP"
GCC_ROOT="$(dirname "$LIBGCC_SRC")"

SFP_SRCS="adddf3 addsf3 divdf3 divsf3 eqdf2 eqsf2 extendsfdf2 fixdfsi fixsfsi fixunsdfsi fixunssfsi floatsidf floatsisf floatunsidf floatunsisf gedf2 gesf2 ledf2 lesf2 muldf3 mulsf3 subdf3 subsf3 truncdfsf2"
SFP_OBJS=""
for f in $SFP_SRCS; do
    "$GCC_BIN" -mno-abicalls -fno-pic -msoft-float -mips32r2 -mtune=24kc -Os \
        -fno-stack-protector -fno-asynchronous-unwind-tables \
        -I"$SFP_TMP" -I"$LIBGCC_SRC/config/mips" -I"$LIBGCC_SRC/soft-fp" -I"$LIBGCC_SRC" -I"$GCC_ROOT/include" \
        -include "$LIBGCC_SRC/config/mips/sfp-machine.h" \
        -c "$LIBGCC_SRC/soft-fp/${f}.c" -o "$SFP_TMP/${f}.o"
    SFP_OBJS="$SFP_OBJS $SFP_TMP/${f}.o"
done

"$AR_BIN" rcs "$SFP_TMP/libsoftfp.a" $SFP_OBJS
"$LD_BIN" -EB -r -o "$OUT_O" "$TMP_O" "$SFP_TMP/libsoftfp.a"
rm -rf "$TMP_O" "$SFP_TMP"

echo "Hazir: $OUT_O"
