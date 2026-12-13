# Mimari ve Geliştirici Rehberi — TP-Link VC220-G3u v2 OpenWrt

Bu belge, projeye katkı sağlamak veya kendi özel imajını üretmek isteyen geliştiriciler için tüm bileşenlerin görevlerini özetler.

---

## 1. Flash Bölüm Düzeni (128 MB NAND, 128 KiB Blok)

| Bölüm | Adres Aralığı | Boyut | Açıklama |
| --- | --- | --- | --- |
| `bootloader` | `0x0000000 - 0x0020000` | 128 KiB | TCBoot önyükleyici |
| `romfile` | `0x0020000 - 0x00a0000` | 512 KiB | Cihaz MAC/donanım kalibrasyonu (`mtd_get_mac_binary "romfile" 0x2000`) |
| `config` | `0x00a0000 - 0x01a0000` | 1 MiB | `+0x80000` (`0x120000`) baytında `boot_flag` (`'0'` = Slot 0, `'1'` = Slot 1) |
| `radio` | `0x01a0000 - 0x01e0000` | 256 KiB | MT7603E & MT7663 EEPROM kalibrasyonu |
| `tclinux` (Slot 0) | `0x01e0000 - 0x23e0000` | 34 MiB | Orijinal TP-Link yazılımı (`boot_flag=0`) |
| `tclinux_2` (Slot 1) | `0x23e0000 - 0x45e0000` | 34 MiB | Dual-Boot OpenWrt çekirdek (`2 MiB` + `0x220000` dolgu) + `ubi` (`0x2800000`) |

---

## 2. Çekirdek ve Hedef Yamaları

- **DTS & IRQ:**
  - `overlay/target/linux/econet/dts/en751221_tplink_vc220-g3u-v2.dts`: SPI-NAND haritası, PCIe üzerinden MT7603E & MT7663 Wi-Fi (`mtd-mac-address` & `mtd-eeprom`), MT7530 DSA portları (`lan1`, `lan2`, `lan3`, `wan`), GPIO reset/WPS tuşları ve LED tanımları.
  - `overlay/target/linux/econet/patches-6.18/920-net-dsa-mt7530-add-en751221-mmio.patch`: EN751221 dahili MT7530 switch MMIO DSA desteği.
  - `overlay/target/linux/econet/patches-6.18/921-irq-econet-en751221-mask-pending.patch`: Bekleyen kesme maskeleme kararlılık düzeltmesi.
- **Ethernet, PPE & Switch (`econet-eth`):**
  - `01-econet-eth-vc220-throughput-fix.patch` – `04-econet-eth-perf-fix.patch`: QDMA ring kick, PTM GDM2 ve verim iyileştirmeleri.
  - `05-econet-eth-ppe-hwnat.patch`: EcoNet PPE donanımsal NAT / flow offload desteği.
  - `06-econet-eth-dsa.patch`: Dahili switch ile `econet-eth` DSA etiketleme/port uyumu.
- **VDSL2 / PTM & LuCI İstatistikleri (`ecnt-dmt-612`, `econet-ptm`):**
  - `overlay/package/kernel/ecnt-dmt-612/`: `prepare_dmt_obj.sh` stok `tc3162_dmt.ko` ELF bölümlerini temizleyip Linux 6.18 soft-fp ve sembol yeniden eşlemeleri (`redefine_syms.txt`, `ecnt_dmt_wrapper.c`) ile `ecnt_dmt_612.ko` olarak bağlar.
  - `overlay/package/kernel/econet-ptm/`: `ptm0` PTM ağ arayüzü (`econet_ptm.c`), DSL LED tetikleyicisi ve başlangıç betiği.
  - `overlay/target/linux/econet/base-files/usr/share/rpcd/ucode/dsl.uc`: `/proc/tc3162/...` verilerini okuyup LuCI **Durum → xDSL** sayfasına sunar.
- **Kablosuz Ağ (`mt76`):**
  - `overlay/package/kernel/mt76/patches/`: `100-mt7663-mcu-led.patch`, `900-mt7615-sw-active-low-led.patch`, `901-mt7603-accept-7592-eeprom.patch`, `902-mt7663-default-no-offload-fw.patch`, `903-mt7663-fix-chfreq-and-pm-stop.patch`.
- **İmaj Üretimi & Dual-Boot `sysupgrade`:**
  - `overlay/tools/firmware-utils/patches/010..012`: `mktplinkfw2` için `vc220g3u` flash düzeni, rootfs CRC ve kernel LZMA uzunluk düzeltmeleri.
  - `patches/00-upstream-vc220-g3u-v2.patch` içindeki `platform.sh`: Hem `Dual-Boot (boot_flag=1)` hem eski klasik (`boot_flag=0` salt okunur `tclinux`) kurulumlardan ayarları koruyarak `tclinux_2` + `ubi` üzerine sorunsuz `sysupgrade` yapılmasını sağlar.
  - `en75_chboot`: `en75_chboot factory` (`boot_flag='0'`) ve `en75_chboot openwrt` (`boot_flag='1'`) geçişini yapar.
