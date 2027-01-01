#!/usr/bin/env bash
# TP-Link VC220-G3u v2 (EcoNet EN751221) — OpenWrt 6.18.39 Temiz Kaynak Hazırlama Betiği
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OWRT_DIR="${1:-$ROOT_DIR/openwrt}"
UPSTREAM_URL="${OPENWRT_REPO:-https://github.com/openwrt/openwrt.git}"
UPSTREAM_COMMIT="ba9f212b567ee1cda360ba1fdb98629862ec974b"

echo "============================================================"
echo " VC220-G3u v2 OpenWrt Kaynak Ağacı Hazırlanıyor"
echo " Hedef Dizin : $OWRT_DIR"
echo " Baz Commit  : $UPSTREAM_COMMIT"
echo "============================================================"

# WSL/NTFS dosya sisteminde derleme performans ve permission uyarılarını önlemek için uyarı
case "$OWRT_DIR" in
    /mnt/[a-z]/*)
        echo "[UYARI] Çalışma dizini Windows NTFS (/mnt/c/...) altında görünüyor."
        echo "        WSL2 içinde en hızlı ve sorunsuz derleme için Linux ev dizinine"
        echo "        kopyalayıp çalıştırmanız önerilir: $0 \$HOME/openwrt-vc220"
        ;;
esac

# 1. Upstream OpenWrt kaynağını sabit commit'e getir
if [ ! -d "$OWRT_DIR/.git" ]; then
    echo "[1/5] OpenWrt kaynak kodu indiriliyor ($UPSTREAM_COMMIT)..."
    mkdir -p "$OWRT_DIR"
    git -C "$OWRT_DIR" init -b vc220-build
    git -C "$OWRT_DIR" remote add origin "$UPSTREAM_URL"
    if git -C "$OWRT_DIR" fetch --depth 1 origin "$UPSTREAM_COMMIT"; then
        git -C "$OWRT_DIR" checkout -q FETCH_HEAD
    else
        echo "[*] Sığ indirme desteklenmedi; tam geçmiş çekiliyor..."
        git -C "$OWRT_DIR" fetch origin
        git -C "$OWRT_DIR" checkout -q "$UPSTREAM_COMMIT"
    fi
else
    echo "[1/5] Mevcut OpenWrt dizini doğrulandı: $OWRT_DIR"
fi

# 2. Sabitlenmiş feeds.conf yerleştir ve feed'leri kur
echo "[2/5] Sabitlenmiş feeds (packages + luci) güncelleniyor..."
tr -d '\r' < "$ROOT_DIR/feeds.conf.pinned" > "$OWRT_DIR/feeds.conf"
(
    cd "$OWRT_DIR"
    ./scripts/feeds update packages luci
    ./scripts/feeds install -a -p packages
    ./scripts/feeds install -a -p luci
)

# 3. Upstream dosyalar için yamayı uygula (idempotent)
PATCH_FILE="$ROOT_DIR/patches/00-upstream-vc220-g3u-v2.patch"
echo "[3/5] Çekirdek hedef yamaları uygulanıyor..."
if git -C "$OWRT_DIR" apply --check --whitespace=nowarn "$PATCH_FILE" 2>/dev/null; then
    git -C "$OWRT_DIR" apply --whitespace=nowarn "$PATCH_FILE"
elif git -C "$OWRT_DIR" apply --reverse --check --whitespace=nowarn "$PATCH_FILE" 2>/dev/null; then
    echo "      Yama zaten uygulanmış, atlanıyor."
else
    echo "[HATA] Yama temiz uygulanamadı: $PATCH_FILE" >&2
    exit 1
fi

# 4. VC220-G3u v2 overlay dosyalarını (sürücüler, DTS, yamalar, base-files) kopyala
echo "[4/5] VC220-G3u v2 sürücü ve hedef dosyaları kopyalanıyor..."
cp -af "$ROOT_DIR/overlay/." "$OWRT_DIR/"

# Windows üzerinden kopyalanmış olabilecek metin betiklerinde çalıştırma ve LF izinlerini garantiye al
for f in \
    "$OWRT_DIR/package/kernel/ecnt-dmt-612/prepare_dmt_obj.sh" \
    "$OWRT_DIR/package/kernel/econet-ptm/files/ecnt_dsl.init" \
    "$OWRT_DIR/package/kernel/econet-ptm/files/99-vc220-wan-led" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/board.d/01_leds" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/board.d/02_network" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/hotplug.d/ieee80211/10_fix_wifi_mac" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/hotplug.d/net/99-vc220-tuning" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/rc.local" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/uci-defaults/97-vc220-dsl-board" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/uci-defaults/98-vc220-dsa-migrate" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/uci-defaults/99-vc220-defaults" \
    "$OWRT_DIR/target/linux/econet/base-files/etc/uci-defaults/99-vc220-ppe-fw4" \
    "$OWRT_DIR/target/linux/econet/base-files/lib/upgrade/platform.sh" \
    "$OWRT_DIR/target/linux/econet/base-files/sbin/en75_chboot" \
    "$OWRT_DIR/files/etc/econet-qos-fw4.sh" \
    "$OWRT_DIR/files/etc/hotplug.d/ieee80211/20-econet-wifi-defaults" \
    "$OWRT_DIR/files/etc/hotplug.d/iface/98-econet-relayd" \
    "$OWRT_DIR/files/etc/hotplug.d/iface/99-econet-qos" \
    "$OWRT_DIR/files/etc/hotplug.d/net/99-econet-qos" \
    "$OWRT_DIR/files/etc/init.d/econet-guard" \
    "$OWRT_DIR/files/etc/init.d/econet-mode" \
    "$OWRT_DIR/files/etc/init.d/econet-qos" \
    "$OWRT_DIR/files/etc/uci-defaults/98-vc220-wan-ipv6" \
    "$OWRT_DIR/files/etc/uci-defaults/99-econet-qos-setup" \
    "$OWRT_DIR/files/etc/uci-defaults/99-econet-wifi-defaults" \
    "$OWRT_DIR/files/usr/sbin/econet-guard" \
    "$OWRT_DIR/files/usr/sbin/econet-mode-apply" \
    "$OWRT_DIR/files/usr/sbin/econet-wifi-scan"
do
    if [ -f "$f" ]; then
        sed -i 's/\r$//' "$f"
        chmod +x "$f"
    fi
done

# 5. Temiz yapılandırmayı uygula ve bağımlılıkları çöz
echo "[5/5] Hedef yapılandırması (defconfig) uygulanıyor..."
tr -d '\r' < "$ROOT_DIR/config/vc220-g3u-v2.diffconfig" > "$OWRT_DIR/.config"
make -C "$OWRT_DIR" defconfig

grep -q "^CONFIG_TARGET_econet_en751221_DEVICE_tplink_vc220-g3u-v2=y" "$OWRT_DIR/.config" || {
    echo "[HATA] Hedef profil .config içinde doğrulanamadı!" >&2
    exit 1
}

echo
echo "============================================================"
echo " Hazırlık Tamamlandı!"
echo " Derlemek için: cd \"$OWRT_DIR\" && make download -j\$(nproc) && make -j\$(nproc)"
echo " Veya        : ./scripts/derle.sh \"$OWRT_DIR\""
echo "============================================================"
