# TP-Link VC220-G3u v2 — Açık Kaynak OpenWrt 6.18.39 Derleme Deposu

Bu depo, **TP-Link VC220-G3u v2** (EcoNet EN751221) için sıfırdan temiz **OpenWrt 6.18.39** imajı derlemek ve kendi paket/sürücü geliştirmelerinizi eklemek için hazırlanmış katman (overlay + patch) kaynağıdır. Hiçbir kişisel ayar, PPPoE bilgisi, Wi-Fi şifresi, MAC adresi veya seri numarası içermez.

> [!NOTE]
> Hazır derlenmiş imajı bilgisayarınıza doğrudan kurmak için son kullanıcı kurulum deposunu kullanabilirsiniz:
> **https://github.com/sarss58/vc220-g3u-v2-openwrt-kolay-kurulum**
>
> %100 açık kaynak (sıfır kapalı ikili) VDSL2/PTM sürücü geliştirme ve resmi OpenWrt hazırlık deposu için:
> **https://github.com/sarss58/econet-en751221-open-drivers**

---

## Donanım ve İmaj Özellikleri

- **SoC / Donanım:** EcoNet EN751221 (`VC220-G3u v2 00000001`), 128 MB RAM / 128 MB SPI-NAND
- **Çekirdek & OpenWrt:** Linux `6.18.39` (baz OpenWrt commit: `ba9f212b567ee1cda360ba1fdb98629862ec974b`) — **V3.7.3** (28.12.2026)
- **Ağ, Hızlandırma & QoS:** MT7530 4-port DSA (`lan1`, `lan2`, `lan3`, `wan`), QDMA verim düzeltmeleri, donanımsal PPE HWNAT / `fw4` VLAN offload, asimetrik hibrit QoS (`07-econet-eth-qos-hybrid.patch`, `08-econet-eth-qdma-aqm.patch`, `CAKE` + `QDMA0` AQM + Wi-Fi `TBF/fq_codel`)
- **DSL:** VDSL2 PTM + ADSL2+ (`ecnt_dmt_612` + `econet_ptm`), sıfır-`dmesg` ek istatistikler (`xTU-C Vendor ID`, `Bitswap`, `RA Mode`, `INP`, `FECS`, `LOSS`), **`Durum → xDSL → SNR Ayarları`** sekmesi (`Q9 = dB × 512`, `multimode` öncesi, `restart` sonrası `eth1 up`) ve canlı `rpcd` `dsl.uc`
- **Kablosuz (Wi-Fi) & Kararlılık:** 2.4 GHz (`MT7603E`, `904` deadlock + `905` `Beacon stuck` / `skb` sızıntı düzeltmesi) & 5 GHz (`MT7663`, DFS dışı `36–48`), tek tıkla `DSL / AP / Kablosuz Köprü` (`Router/NAT` + `relayd`), paralel çift bant tarama (`econet-wifi-scan`), `Hızlı Wi-Fi Ayarları` ve `econet-guard`
- **SPI-NAND & Arayüz:** 2020 parti `ESMT F50L1G41A` (`0xc8:0x21`) + `en75_bmt` ayrık OOB desteği (`922-mtd-spinand-esmt-add-f50l1g41a.patch`), reset butonu uyumluluk düzeltmesi (`gpio0 0`), `uhttpd` statik dosya `no-cache` (`900-nocache-static-ui.patch`) ve `view.ut` önbellek kırma
- **Paketler & Sistem:** Türkçe LuCI, USB depolama (`vfat`/`ext4`), USB yazıcı sunucusu (`p910nd` + `luci-app-p910nd`), ayarları koruyan Dual-Boot `sysupgrade` (`tclinux_2` / `ubi`) ve stok yazılıma dönüş (`en75_chboot factory && reboot`)

---

## Depo Yapısı

| Dizin / Dosya | Açıklama |
| --- | --- |
| [`patches/00-upstream-vc220-g3u-v2.patch`](patches/00-upstream-vc220-g3u-v2.patch) | Ana OpenWrt çekirdek ağacındaki 9 dosya üzerinde yapılan minimal değişiklikler |
| [`overlay/`](overlay/) | VC220-G3u v2 için eklenen tüm yeni sürücüler, DTS, çekirdek yamaları, `base-files` ve `mktplinkfw2` yamaları |
| [`config/vc220-g3u-v2.diffconfig`](config/vc220-g3u-v2.diffconfig) | Temiz hedef ve LuCI Türkçe yapılandırması (`make defconfig` için minimal fark) |
| [`feeds.conf.pinned`](feeds.conf.pinned) | Doğrulanmış `packages` ve `luci` feed commit sabitlemesi |
| [`scripts/hazirla.sh`](scripts/hazirla.sh) | Kaynak ağacını indirip feed, yama, overlay ve yapılandırmayı otomatik uygular |
| [`scripts/derle.sh`](scripts/derle.sh) | Tek komutla hazırlık + tam derleme yapıp `.bin` çıktısını ve SHA-256 özetini üretir |
| [`MIMARI_VE_GELISTIRME.md`](MIMARI_VE_GELISTIRME.md) | Sürücülerin çalışma mantığı, bölüm haritası ve geliştirme rehberi |

---

## Derleme Gereksinimleri (Ubuntu 22.04 / 24.04 veya WSL2)

```bash
sudo apt-get update
sudo apt-get install -y build-essential clang flex bison g++ gawk \
  gcc-multilib g++-multilib gettext git libncurses5-dev libssl-dev \
  python3-setuptools rsync swig unzip zlib1g-dev file wget curl
```

> **Windows / WSL2 Notu:** Derlemeyi `/mnt/c/...` (NTFS) altında çalıştırmak çok yavaştır ve büyük/küçük harf sorunlarına yol açabilir. Depoyu WSL içinde `$HOME/vc220-kaynak` gibi yerel Linux dosya sistemine alıp derleme dizini olarak da Linux yolunu kullanın.

---

## Hızlı Derleme (Tek Komut)

```bash
git clone https://github.com/sarss58/vc220-g3u-v2-openwrt-acik-kaynak-derleme.git ~/vc220-kaynak
cd ~/vc220-kaynak
chmod +x scripts/hazirla.sh scripts/derle.sh
./scripts/derle.sh ~/openwrt-vc220-build
```

Derleme tamamlandığında kurulum/yükseltme imajı `~/openwrt-vc220-build/bin/targets/econet/en751221/openwrt-econet-en751221-tplink_vc220-g3u-v2-squashfs-sysupgrade.bin` ve `cikti/openwrt-vc220-g3u-v2-sysupgrade.bin` konumunda oluşur.

---

## Kendi Paketlerinizi Ekleyerek Özelleştirme (`menuconfig`)

```bash
./scripts/hazirla.sh ~/openwrt-vc220-build
cd ~/openwrt-vc220-build
make menuconfig
make -j$(nproc)
```

---

## Özel DSL PHY İkilisi Hakkında Not (`tc3162_dmt.ko`)

EcoNet EN751221 xDSL donanımının kapalı kaynak DMT PHY bileşeni (`overlay/package/kernel/ecnt-dmt-612/files/tc3162_dmt.ko`), TP-Link VC220-G3u v2 stok yazılımından çıkarılan salt okunur çekirdek modülüdür ve yalnızca donanım uyumluluk katmanı (`ecnt_dmt_wrapper.c` + `prepare_dmt_obj.sh`) aracılığıyla Linux 6.18 ile yeniden bağlanır. Kendi stok modeminizin `/lib/modules/tc3162_dmt.ko` dosyasıyla doğrudan değiştirebilirsiniz; açık kaynak kalan tüm sarmalayıcı kodlar, PTM sürücüsü, DSA/PPE yamaları ve DTS tanımları özgürce incelenip geliştirilebilir. Kapalı `tc3162_dmt.ko` bileşeninin yerini alacak %100 GPL-2.0 açık kaynak sürücü çalışmaları ve resmi OpenWrt yol haritası ayrı ortak geliştirme deposunda sürdürülmektedir: https://github.com/sarss58/econet-en751221-open-drivers
