# TP-Link VC220-G3u v2 — Açık Kaynak OpenWrt 6.18.39 Derleme Deposu

## Proje Hakkında ve Teşekkür

Bu proje; hiçbir maddi beklenti olmadan, hiçbir maddi getiri sağlamadan ve herhangi bir bağış ya da ücret alınmadan, tamamen eğitim amaçlı, gönüllü olarak ve kişisel gelişim adına geliştirilmiştir. Herkesin faydalanabilmesi için ücretsiz ve açık kaynak olarak paylaşılmıştır.

Projenin gelişmesinde fikriyle, testiyle, geri bildirimiyle ve katkısıyla emeği geçen başta **Recep Baltaş**, **noper** ve **erkanagri** olmak üzere, adını hatırladığımız ve burada anamadığımız tüm topluluk üyelerine gönülden teşekkür ederiz.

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
- **Çekirdek & OpenWrt:** Linux `6.18.39` (`1-VPE`, baz OpenWrt commit: `ba9f212b567ee1cda360ba1fdb98629862ec974b`) — **V3.7.6** (02.01.2027), MIPS32 34Kc `arch_sync_dma_for_cpu` post-DMA flush (`923`), `KERNEL_SIZE := 4223k`
- **Ağ, Hızlandırma & QoS:** MT7530 4-port DSA (`920` + `MT7530_CKGCR` clock gating temizliği), `econet-eth` (`06`/`09`/`10`/`11`/`12` — `ppe_bind_rate=30`, `BND_AGE=60s`, tek slot cooldown, `done_queue=16/400µs`, `NAPI weight=64`, `en75_qdma_unuse` temizliği, **`12-econet-eth-v376-aqm-tuning.patch`** `QDMA0` altın nokta `0x05000280 / 0x018000c0 / 0x01000080` + canlı `aqm_thr` komutu), `firewall4` 802.1Q VLAN devtype (`001`), `99-vc220-ppe-fw4` kullanıcı offload koruma (`99-vc220-defaults` kaldırıldı), `99-vc220-tuning`, oyun odaklı hibrit QoS (`CAKE diffserv4 nat rtt 60ms`, `eth0 fq_codel 5ms/100ms ecn`, korumalı `30000-35000` oyun UDP, çift yönlü WAN MTU fixing, `noqueue` Wi-Fi, `wifi_cap_en='0'` varsayılanı, `awk` `econet_vip` ve hotplug `flock`/`reload` düzeltmeleri, `econet-qos-fw4.sh` `flow add @ft` + IPv4 doğrulama, `net.core.netdev_budget=300`, `wan.ipv6='0'`)
- **DSL:** VDSL2 PTM + ADSL2+ (`ecnt_dmt_612` + `prepare_dmt_obj.sh` SHA-256 kilidi + `econet_ptm`), sıfır-`dmesg` ek istatistikler (`xTU-C Vendor ID`, `Bitswap`, `RA Mode`, `INP`, `FECS`, `LOSS`), `ecnt_dsl.init` resmi `32767` DSLAM sıfırlama sentineli ve `08`/`09` oktal temizliği, tek tık **`Durum → xDSL → SNR Ayarları`** (`snr.js` tip korumalı), `97-vc220-dsl-board` (`network.dsl=dsl`) ve canlı `rpcd` `dsl.uc`
- **Kablosuz (Wi-Fi) & Kararlılık:** 2.4 GHz (`MT7603E`: `904` deadlock, `905` `beacon_stuck_cnt` fix, `906` `set_key`/PN race, `907` watchdog/`failed_pse_reset_attempts`/`WPDMA_RST_IDX`/`set_channel`, `908` async start, `909` WCID/`mt7615`, `910` `MT7663` kanal koruma, `911` upstream *dead broadcast recovery* + `41b98d773f` + `ed62359710` + `c50f17ec04` + `REMAP_2` spinlock) & 5 GHz (`MT7663`, DFS dışı `36–48`), `econet-guard` 2 kademeli 2.4 GHz güvenlik ağı, `econet-mode-apply` (async token, taze UCI okuma, `list dns`, geçersiz `rep_key` hızlı geçiş), `HT20` varsayılan + yetim `wwan2` temizliği + `98-econet-relayd` IP normalizasyonu, sertleştirilmiş özel LuCI görünümleri (`econet_mode.js`, `econet_wifi.js`, `econet_qos.js`, `snr.js`, `15_cpu.js`, `16_econet_qos.js`, `eklentiler/overview.js`, `eklentiler/wireguard.js`) ve daraltılmış RPCD/ACL izinleri
- **SPI-NAND & Arayüz:** 2020 parti `ESMT F50L1G41A` (`0xc8:0x21`) + `en75_bmt` ayrık OOB desteği (`922-mtd-spinand-esmt-add-f50l1g41a.patch`), reset butonu uyumluluk düzeltmesi (`gpio0 0`), kesin mobil önbellek çözümü (`uhttpd` `900-nocache-static-ui.patch` `no-store` / `ETag`+`304` kapalı + `view.ut` HTML `no-store` ve `?_v=` XHR kancası), ayrı **`Eklentiler`** üst menüsü (`luci-app-econet-eklentiler.json`) ve boş/çift stok menü temizliği (`zzz-vc220-menu-cleanup.json`)
- **Paketler & Sistem (Tek TLS `libmbedtls`):** Türkçe LuCI, çekirdek içi `WireGuard VPN` (`kmod-wireguard` + `wireguard-tools` + `luci-proto-wireguard`), `kmod-tun` (`/dev/net/tun` — sonradan `tailscale`/`zerotier` kurulumuna hazır), `kmod-zram` + `zram-swap` (`lzo`), `AdBlock Fast`, `HTTPS DNS Proxy (DoH)`, `DDNS`, `UPnP (miniupnpd-nftables)`, `Wake-on-LAN (etherwake)` (tüm isteğe bağlı servisler `98-vc220-optional-services-off` sentineliyle ilk kurulumda pasif), USB depolama (`vfat`/`ext4`/`exfat`/`ntfs3` + `block-mount`), Android/4G USB Tethering (`rndis`/`cdc-ether`/`cdc-ncm`), USB yazıcı sunucusu (`p910nd` + `luci-app-p910nd`), ayarları koruyan Dual-Boot `sysupgrade` (`tclinux_2` / `ubi`) ve stok yazılıma dönüş (`en75_chboot factory && reboot`)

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
