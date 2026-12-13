include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=ecnt-dmt-612
PKG_RELEASE:=1

include $(INCLUDE_DIR)/package.mk

define KernelPackage/ecnt-dmt-612
  SECTION:=kernel
  CATEGORY:=Kernel modules
  SUBMENU:=Network Devices
  DEPENDS:=@TARGET_econet_en751221
  TITLE:=EcoNet EN751221 VDSL2/ADSL2+ DMT PHY (Relinked 6.12)
  FILES:=$(PKG_BUILD_DIR)/ecnt_dmt_612.ko
  AUTOLOAD:=$(call AutoLoad,35,ecnt_dmt_612)
endef

define KernelPackage/ecnt-dmt-612/description
  TP-Link VC220-G3u v2 stok tc3162_dmt.ko VDSL2/ADSL2+ PHY ikilisini
  Linux 6.12 cekirdegine ABI uyumluluk katmani ile baglar.
  Derleme oncesi stok tc3162_dmt.ko dosyasini ./files/tc3162_dmt.ko
  konumuna yerlestirin.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./ecnt_dmt_wrapper.c ./Kbuild ./redefine_syms.txt ./prepare_dmt_obj.sh $(PKG_BUILD_DIR)/
	TOOLCHAIN_BUILD_DIR="$(BUILD_DIR_TOOLCHAIN)" \
	OBJCOPY="$(TOOLCHAIN_DIR)/bin/$(TARGET_CROSS)objcopy" \
	LD_BIN="$(TOOLCHAIN_DIR)/bin/$(TARGET_CROSS)ld" \
		$(SHELL) $(PKG_BUILD_DIR)/prepare_dmt_obj.sh \
		$(CURDIR)/files/tc3162_dmt.ko \
		$(PKG_BUILD_DIR)/tc3162_dmt_relinked.o
endef

define Build/Compile
	$(KERNEL_MAKE) M="$(PKG_BUILD_DIR)" modules
endef

$(eval $(call KernelPackage,ecnt-dmt-612))
