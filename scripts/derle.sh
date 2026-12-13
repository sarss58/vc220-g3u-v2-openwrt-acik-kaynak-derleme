#!/usr/bin/env bash
# TP-Link VC220-G3u v2 — Hazırla ve Tam İmajı Derle
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OWRT_DIR="${1:-$HOME/openwrt-vc220-build}"
JOBS="${JOBS:-$(nproc)}"

"$ROOT_DIR/scripts/hazirla.sh" "$OWRT_DIR"

echo
echo "[*] Kaynak arşivler indiriliyor (-j$JOBS)..."
make -C "$OWRT_DIR" download -j"$JOBS"

echo
echo "[*] OpenWrt 6.18.39 imajı derleniyor (-j$JOBS)..."
make -C "$OWRT_DIR" -j"$JOBS"

OUT_BIN="$OWRT_DIR/bin/targets/econet/en751221/openwrt-econet-en751221-tplink_vc220-g3u-v2-squashfs-sysupgrade.bin"
if [ ! -f "$OUT_BIN" ]; then
    echo "[HATA] Çıktı imajı oluşturulamadı: $OUT_BIN" >&2
    exit 1
fi

mkdir -p "$ROOT_DIR/cikti"
cp -f "$OUT_BIN" "$ROOT_DIR/cikti/openwrt-vc220-g3u-v2-sysupgrade.bin"
sha256sum "$OUT_BIN" | tee "$ROOT_DIR/cikti/SHA256SUMS"

echo
echo "============================================================"
echo " DERLEME BAŞARILI!"
echo " İmaj   : $OUT_BIN"
echo " Kopyası: $ROOT_DIR/cikti/openwrt-vc220-g3u-v2-sysupgrade.bin"
echo "============================================================"
