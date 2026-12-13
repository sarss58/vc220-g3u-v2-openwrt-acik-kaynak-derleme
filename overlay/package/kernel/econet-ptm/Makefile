include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=econet-ptm
PKG_RELEASE:=1

include $(INCLUDE_DIR)/package.mk

define KernelPackage/econet-ptm
  SECTION:=kernel
  CATEGORY:=Kernel modules
  SUBMENU:=Network Devices
  DEPENDS:=@TARGET_econet_en751221 +kmod-ecnt-dmt-612 +kmod-econet-eth
  TITLE:=EcoNet EN751221 VDSL2 PTM Driver (Open-Source 6.18)
  FILES:=$(PKG_BUILD_DIR)/econet_ptm.ko
  AUTOLOAD:=$(call AutoLoad,36,econet_ptm)
endef

define KernelPackage/econet-ptm/description
  TP-Link VC220-G3u v2 (EN751221) için Linux 6.18 uyumlu açık kaynaklı
  VDSL2 PTM (GDM2/QDMA1 -> eth1) köprü sürücüsü.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./econet_ptm.c ./Kbuild $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(KERNEL_MAKE) M="$(PKG_BUILD_DIR)" modules
endef

define KernelPackage/econet-ptm/install
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/ecnt_dsl.init $(1)/etc/init.d/ecnt_dsl
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_BIN) ./files/99-vc220-wan-led $(1)/etc/hotplug.d/iface/99-vc220-wan-led
endef

$(eval $(call KernelPackage,econet-ptm))
