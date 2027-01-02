#!/bin/sh
ENABLED=$(uci -q get econet_qos.global.enabled)
VIP_MAC=$(uci -q get econet_qos.global.vip_mac | tr 'A-Z' 'a-z')
MODE=$(uci -q get econet_mode.device.mode)
REP_TYPE=$(uci -q get econet_mode.device.rep_bridge_type)
ROLE=$(uci -q get econet_qos.global.role)
VIP_IP=""

[ -n "$ENABLED" ] || ENABLED=1
[ -n "$REP_TYPE" ] || REP_TYPE=router
[ -n "$ROLE" ] || ROLE=main

is_ipv4() {
	local ip="$1" o1 o2 o3 o4 rest _o
	case "$ip" in
		""|*[!0-9.]*|.*|*.|*..*) return 1 ;;
	esac
	IFS=. read -r o1 o2 o3 o4 rest <<EOF
$ip
EOF
	[ -z "$rest" ] && [ -n "$o1" ] && [ -n "$o2" ] && [ -n "$o3" ] && [ -n "$o4" ] || return 1
	for _o in "$o1" "$o2" "$o3" "$o4"; do
		case "$_o" in
			0|[1-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5]) ;;
			*) return 1 ;;
		esac
	done
	return 0
}

if [ -n "$VIP_MAC" ]; then
	VIP_IP=$(uci -q get dhcp.econet_vip.ip)
	[ -n "$VIP_IP" ] || VIP_IP=$(awk -v m="$VIP_MAC" 'tolower($2)==m {print $3; exit}' /tmp/dhcp.leases 2>/dev/null)
	[ -n "$VIP_IP" ] || VIP_IP=$(awk -v m="$VIP_MAC" 'NR>1 && tolower($4)==m && $6=="br-lan" && $3!="0x0" {print $1; exit}' /proc/net/arp 2>/dev/null)
	if [ -n "$VIP_IP" ] && ! is_ipv4 "$VIP_IP"; then
		logger -t econet-qos "UYARI: Gecersiz VIP_IP='$VIP_IP' yoksayildi"
		VIP_IP=""
	fi
fi

nft list flowtable inet fw4 ft >/dev/null 2>&1 || exit 0

HANDLES=$(nft -a list chain inet fw4 forward 2>/dev/null | awk '/flow (add|offload) @ft/{print $NF}')
for h in $HANDLES; do
	nft delete rule inet fw4 forward handle "$h" 2>/dev/null || true
done
nft flush flowtable inet fw4 ft 2>/dev/null || true

# relayd seffaf kopru modunda politika yonlendirmesi / ARP proxy ile
# yazilimsal nf_flow_table cakismasini onlemek icin flow add ekleme.
if [ "$MODE" = "repeater" ] && [ "$REP_TYPE" = "relay" ]; then
	exit 0
fi

# AP veya Router/NAT kopru rollerinde eski ana-modem QoS kurallarini uygulama.
if [ "$ROLE" != "main" ]; then
	nft insert rule inet fw4 forward meta l4proto '{ tcp, udp }' flow add @ft
	exit 0
fi

if [ "$ENABLED" = "1" ]; then
	# Asimetrik DL-only PPE offload: Yalnizca avgpkt > 200 olan indirme akislari donanima iner;
	# yukleme akislari (yanitta yalnizca <200B ACK dondugu icin) pppoe-wan CAKE icinde kalir.
	nft insert rule inet fw4 forward ct mark and 0x1 == 0 meta l4proto udp ct reply bytes '>' 4194304 ct reply avgpkt '>' 200 flow add @ft
	nft insert rule inet fw4 forward ct mark and 0x1 == 0 meta l4proto udp udp sport '{ 80, 443 }' ct reply bytes '>' 262144 ct reply avgpkt '>' 200 flow add @ft
	nft insert rule inet fw4 forward ct mark and 0x1 == 0 meta l4proto udp udp dport '{ 80, 443 }' ct reply bytes '>' 262144 ct reply avgpkt '>' 200 flow add @ft
	if [ -n "$VIP_IP" ]; then
		nft insert rule inet fw4 forward ct mark and 0x1 == 0 meta l4proto tcp ip saddr "$VIP_IP" ct reply bytes '>' 131072 ct reply avgpkt '>' 200 flow add @ft
		nft insert rule inet fw4 forward ct mark and 0x1 == 0 meta l4proto tcp ip daddr "$VIP_IP" ct reply bytes '>' 131072 ct reply avgpkt '>' 200 flow add @ft
		nft insert rule inet fw4 forward ct mark and 0x1 == 0 meta l4proto tcp ip saddr != "$VIP_IP" ip daddr != "$VIP_IP" ct reply bytes '>' 262144 ct reply avgpkt '>' 200 flow add @ft
	else
		nft insert rule inet fw4 forward ct mark and 0x1 == 0 meta l4proto tcp ct reply bytes '>' 262144 ct reply avgpkt '>' 200 flow add @ft
	fi
else
	nft insert rule inet fw4 forward meta l4proto '{ tcp, udp }' flow add @ft
fi
