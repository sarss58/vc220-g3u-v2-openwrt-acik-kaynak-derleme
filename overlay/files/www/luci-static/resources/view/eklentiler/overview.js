'use strict';
'require view';
'require rpc';
'require fs';
'require uci';
'require ui';

var callInitList = rpc.declare({
	object: 'luci',
	method: 'getInitList',
	expect: { '': {} }
});

var callInitAction = rpc.declare({
	object: 'luci',
	method: 'setInitAction',
	params: [ 'name', 'action' ],
	expect: { result: false }
});

var callRcInit = rpc.declare({
	object: 'rc',
	method: 'init',
	params: [ 'name', 'action' ]
});

var callWgInstances = rpc.declare({
	object: 'luci.wireguard',
	method: 'getWgInstances',
	expect: { '': {} }
});

function parseMemInfo(raw) {
	var res = { totalKb: 0, availKb: 0 };
	if (typeof raw !== 'string') return res;
	var lines = raw.split('\n');
	for (var i = 0; i < lines.length; i++) {
		var m = lines[i].match(/^(\w+):\s+(\d+)/);
		if (!m) continue;
		if (m[1] === 'MemTotal') res.totalKb = parseInt(m[2], 10) || 0;
		if (m[1] === 'MemAvailable') res.availKb = parseInt(m[2], 10) || 0;
	}
	return res;
}

function parseZram(diskRaw, compRaw, mmRaw, swapsRaw) {
	var active = typeof swapsRaw === 'string' && swapsRaw.indexOf('/dev/zram0') !== -1;
	var diskBytes = parseInt(String(diskRaw || '0').trim(), 10) || 0;
	var algo = '-';
	if (typeof compRaw === 'string') {
		var m = compRaw.match(/\[([^\]]+)\]/);
		algo = m ? m[1] : compRaw.trim().split(/\s+/)[0] || '-';
	}
	var origBytes = 0, comprBytes = 0;
	if (typeof mmRaw === 'string' && mmRaw.trim()) {
		var parts = mmRaw.trim().split(/\s+/);
		origBytes = parseInt(parts[0], 10) || 0;
		comprBytes = parseInt(parts[1], 10) || 0;
	}
	return {
		active: active,
		diskMb: Math.round(diskBytes / 1048576),
		algo: algo,
		origMb: (origBytes / 1048576).toFixed(1),
		comprMb: (comprBytes / 1048576).toFixed(1)
	};
}

function badge(text, bg, fg) {
	return E('span', {
		style: 'display:inline-block;padding:3px 9px;border-radius:12px;font-size:12px;font-weight:600;background:' + bg + ';color:' + (fg || '#fff') + ';white-space:nowrap;'
	}, text);
}

function okBadge(text) { return badge(text, '#2e7d32', '#fff'); }
function offBadge(text) { return badge(text, '#6c757d', '#fff'); }
function infoBadge(text) { return badge(text, '#1565c0', '#fff'); }

return view.extend({
	load: function() {
		return Promise.all([
			fs.read('/proc/meminfo').catch(function() { return ''; }),
			fs.read('/proc/swaps').catch(function() { return ''; }),
			fs.read('/sys/block/zram0/disksize').catch(function() { return '0'; }),
			fs.read('/sys/block/zram0/comp_algorithm').catch(function() { return ''; }),
			fs.read('/sys/block/zram0/mm_stat').catch(function() { return ''; }),
			fs.stat('/dev/net/tun').catch(function() { return null; }),
			fs.read('/proc/filesystems').catch(function() { return ''; }),
			callInitList().catch(function() { return {}; }),
			callWgInstances().catch(function() { return {}; }),
			uci.load('adblock-fast').catch(function() { return null; }),
			uci.load('https-dns-proxy').catch(function() { return null; }),
			uci.load('ddns').catch(function() { return null; }),
			uci.load('upnpd').catch(function() { return null; }),
			uci.load('p910nd').catch(function() { return null; }),
			uci.load('network').catch(function() { return null; })
		]);
	},

	toggleService: function(kind, enable) {
		var self = this;
		ui.showModal(_('İşlem uygulanıyor…'), [
			E('p', { 'class': 'spinning' }, _('Eklenti durumu güncelleniyor, lütfen bekleyin…'))
		]);

		var p;
		if (kind === 'adblock') {
			uci.set('adblock-fast', 'config', 'enabled', enable ? '1' : '0');
			if (enable) {
				// Hicbir liste acik degilse 118 MB RAM dostu AdAway + Yoyo listelerini otomatik sec
				var anyListOn = false;
				uci.sections('adblock-fast', 'file_url', function(s) {
					if (String(s.enabled || '0') === '1') anyListOn = true;
				});
				if (!anyListOn) {
					uci.sections('adblock-fast', 'file_url', function(s) {
						var nm = String(s.name || '');
						if (nm.indexOf('AdAway') !== -1 || nm.indexOf('Yoyo') !== -1) {
							uci.set('adblock-fast', s['.name'], 'enabled', '1');
						}
					});
				}
			}
			p = uci.save()
				.then(function() { return uci.apply(); })
				.then(function() { return callInitAction('adblock-fast', enable ? 'enable' : 'disable').catch(function() { return null; }); })
				.then(function() { return callRcInit('adblock-fast', enable ? 'start' : 'stop').catch(function() { return null; }); });
		} else if (kind === 'doh') {
			p = callInitAction('https-dns-proxy', enable ? 'enable' : 'disable')
				.then(function() { return callInitAction('https-dns-proxy', enable ? 'start' : 'stop'); })
				.catch(function() {
					return callRcInit('https-dns-proxy', enable ? 'start' : 'stop');
				});
		} else if (kind === 'upnp') {
			uci.set('upnpd', 'config', 'enabled', enable ? '1' : '0');
			p = uci.save()
				.then(function() { return uci.apply(); })
				.then(function() { return callInitAction('miniupnpd', enable ? 'enable' : 'disable').catch(function() { return null; }); })
				.then(function() { return callRcInit('miniupnpd', enable ? 'restart' : 'stop').catch(function() { return null; }); });
		} else {
			p = Promise.resolve();
		}

		return p.then(function() {
			ui.hideModal();
			ui.addNotification(null, E('p', _('İşlem tamamlandı. Sayfa yenileniyor…')), 'info');
			window.setTimeout(function() { window.location.reload(); }, 900);
		}).catch(function(err) {
			ui.hideModal();
			ui.addNotification(null, E('p', _('İşlem sırasında hata oluştu: ') + String(err && err.message ? err.message : err)), 'error');
		});
	},

	render: function(data) {
		var self = this;
		var mem = parseMemInfo(data[0]);
		var zram = parseZram(data[2], data[3], data[4], data[1]);
		var hasTun = Boolean(data[5]);
		var fsTxt = typeof data[6] === 'string' ? data[6] : '';
		var initList = (data[7] && typeof data[7] === 'object') ? data[7] : {};
		var wgLive = (data[8] && typeof data[8] === 'object') ? data[8] : {};

		// AdBlock Fast durumu
		var adbEnabled = String(uci.get('adblock-fast', 'config', 'enabled') || '0') === '1';
		var adbLists = 0;
		uci.sections('adblock-fast', 'file_url', function(s) {
			if (String(s.enabled || '0') === '1') adbLists++;
		});

		// HTTPS DNS Proxy (DoH) durumu
		var dohInit = initList['https-dns-proxy'] || {};
		var dohEnabled = Boolean(dohInit.enabled);
		var dohCount = 0;
		uci.sections('https-dns-proxy', 'https-dns-proxy', function() { dohCount++; });

		// WireGuard durumu
		var wgIfaces = [];
		uci.sections('network', 'interface', function(s) {
			if (s.proto === 'wireguard') wgIfaces.push(s['.name']);
		});
		var wgPeerCount = 0;
		Object.keys(wgLive).forEach(function(k) {
			var peers = wgLive[k] && Array.isArray(wgLive[k].peers) ? wgLive[k].peers : [];
			wgPeerCount += peers.length;
		});

		// DDNS durumu
		var ddnsActive = 0;
		uci.sections('ddns', 'service', function(s) {
			if (String(s.enabled || '0') === '1') ddnsActive++;
		});

		// UPnP durumu
		var upnpEnabled = String(uci.get('upnpd', 'config', 'enabled') || '0') === '1';

		// p910nd durumu
		var p910Enabled = false;
		uci.sections('p910nd', 'p910nd', function(s) {
			if (String(s.enabled || '0') === '1') p910Enabled = true;
		});

		var totalMb = (mem.totalKb / 1024).toFixed(1);
		var availMb = (mem.availKb / 1024).toFixed(1);

		var pluginRows = [
			{
				name: 'Reklam Engelleyici (AdBlock Fast)',
				desc: 'Sürekli arka plan yükü olmadan dnsmasq üzerinden tüm ev ağı için hafif reklam ve izleyici engelleme. (118 MB RAM için küçük/orta listeler önerilir.)',
				status: adbEnabled ? okBadge('Aktif (' + adbLists + ' liste)') : offBadge('Kapalı (0 RAM)'),
				href: L.url('admin', 'eklentiler', 'adblock'),
				btnLabel: 'Listeleri & Ayarları Aç',
				toggleKind: 'adblock',
				toggleState: adbEnabled
			},
			{
				name: 'Şifreli DNS (HTTPS DNS Proxy / DoH)',
				desc: 'Cloudflare, Google, Quad9, NextDNS veya AdGuard DNS ile şifreli DNS sorgusu (ISS DNS yönlendirmesini ve dinlemeyi önler).',
				status: dohEnabled ? okBadge('Aktif (' + dohCount + ' sunucu)') : offBadge('Kapalı (0 RAM)'),
				href: L.url('admin', 'eklentiler', 'doh'),
				btnLabel: 'Sağlayıcıları & Ayarları Aç',
				toggleKind: 'doh',
				toggleState: dohEnabled
			},
			{
				name: 'WireGuard VPN',
				desc: 'Çekirdek içi ultra-hafif VPN sunucusu/istemcisi. Tek tıkla anahtar üretin, ev ağınıza dışarıdan güvenle bağlanın.',
				status: wgIfaces.length > 0 ? okBadge(wgIfaces.length + ' tünel · ' + wgPeerCount + ' eş') : offBadge('Yapılandırılmadı (0 RAM)'),
				href: L.url('admin', 'eklentiler', 'wireguard'),
				btnLabel: 'WireGuard Kur / Yönet'
			},
			{
				name: 'Dinamik DNS (DDNS)',
				desc: 'Değişen internet IP adresinizi DuckDNS, No-IP vb. alan adıyla otomatik eşitleyerek uzaktan erişimi kolaylaştırır.',
				status: ddnsActive > 0 ? okBadge(ddnsActive + ' aktif servis') : offBadge('Kapalı (0 RAM)'),
				href: L.url('admin', 'eklentiler', 'ddns'),
				btnLabel: 'DDNS Ayarlarını Aç'
			},
			{
				name: 'Oyun Port Açma (UPnP / NAT-PMP)',
				desc: 'PlayStation, Xbox ve PC oyunları için otomatik port yönlendirme (NAT Type: Open). Güvenlik gereği varsayılan kapalıdır.',
				status: upnpEnabled ? okBadge('Aktif') : offBadge('Kapalı (0 RAM)'),
				href: L.url('admin', 'eklentiler', 'upnp'),
				btnLabel: 'UPnP Ayarlarını Aç',
				toggleKind: 'upnp',
				toggleState: upnpEnabled
			},
			{
				name: 'Uzaktan PC Aç (Wake-on-LAN)',
				desc: 'Kablolu ağdaki bilgisayarınızı telefon veya modem arayüzünden tek tıkla uyandırın (arka plan servisi yok).',
				status: infoBadge('Hazır (0 RAM)'),
				href: L.url('admin', 'eklentiler', 'wol'),
				btnLabel: 'PC Uyandır'
			},
			{
				name: 'USB Disk & Bağlama Noktaları',
				desc: 'Modemin USB portuna takılan exFAT, NTFS, FAT32 ve ext4 flash bellek/diskleri kolayca bağlayın ve yönetin.',
				status: infoBadge('exFAT / NTFS3 / ext4 Hazır'),
				href: L.url('admin', 'eklentiler', 'usb'),
				btnLabel: 'USB Diskleri Yönet'
			},
			{
				name: 'USB Yazıcı Sunucusu (p910nd)',
				desc: 'USB yazıcınızı ağdaki tüm bilgisayarlara ve telefonlara paylaştırın.',
				status: p910Enabled ? okBadge('Aktif') : offBadge('Kapalı (0 RAM)'),
				href: L.url('admin', 'eklentiler', 'printer'),
				btnLabel: 'Yazıcı Ayarlarını Aç'
			}
		];

		var cards = pluginRows.map(function(item) {
			var actions = [];
			if (item.toggleKind) {
				actions.push(E('button', {
					'class': item.toggleState ? 'btn cbi-button cbi-button-remove' : 'btn cbi-button cbi-button-positive',
					'style': 'margin-right:8px;',
					'click': function() { self.toggleService(item.toggleKind, !item.toggleState); }
				}, item.toggleState ? 'Kapat' : 'Etkinleştir'));
			}
			actions.push(E('a', {
				'class': 'btn cbi-button cbi-button-action',
				'href': item.href
			}, item.btnLabel));

			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'style': 'width:26%;font-weight:600;' }, item.name),
				E('td', { 'class': 'td', 'style': 'width:16%;' }, item.status),
				E('td', { 'class': 'td', 'style': 'width:34%;font-size:13px;' }, item.desc),
				E('td', { 'class': 'td right', 'style': 'width:24%;white-space:nowrap;' }, actions)
			]);
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, 'Eklenti Merkezi'),
			E('div', { 'class': 'cbi-map-descr' },
				'TP-Link VC220-G3u v2 için optimize edilmiş tüm topluluk eklentilerini tek ekrandan yönetin. Varsayılan olarak tüm isteğe bağlı eklentiler kapalı gelir; siz açmadıkça RAM ve işlemci tüketmez.'),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'Sistem Kaynakları & Çekirdek Altyapısı'),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'width:30%;font-weight:600;' }, 'Bellek (RAM)'),
						E('td', { 'class': 'td left' }, 'Toplam: ' + totalMb + ' MB · Müsait: ' + availMb + ' MB')
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'ZRAM Bellek Sıkıştırma'),
						E('td', { 'class': 'td left' }, [
							zram.active ? okBadge('Aktif · ' + zram.diskMb + ' MB (' + zram.algo + ')') : offBadge('Pasif'),
							E('span', { 'style': 'margin-left:10px;font-size:12px;' },
								zram.active ? ('Sıkıştırılan: ' + zram.origMb + ' MB → ' + zram.comprMb + ' MB') : '')
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Hazır Çekirdek Sürücüleri'),
						E('td', { 'class': 'td left' }, [
							okBadge('WireGuard'),
							E('span', {}, ' '),
							hasTun ? okBadge('/dev/net/tun (Tailscale/ZeroTier Hazır)') : infoBadge('kmod-tun Yüklü'),
							E('span', {}, ' '),
							infoBadge('exFAT / NTFS3 USB'),
							E('span', {}, ' '),
							infoBadge('Android / 4G USB Tethering')
						])
					])
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, 'Yüklü Eklentiler'),
				E('table', { 'class': 'table cbi-section-table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, 'Eklenti'),
						E('th', { 'class': 'th' }, 'Durum'),
						E('th', { 'class': 'th' }, 'Açıklama'),
						E('th', { 'class': 'th right' }, 'İşlemler')
					])
				].concat(cards))
			]),

			E('div', { 'class': 'alert-message notice', 'style': 'margin-top:12px;' }, [
				E('strong', {}, 'Tailscale / ZeroTier Hakkında Bilgi: '),
				E('span', {},
					'Bu modem 118 MB RAM kapasitesine sahip olduğu için Tailscale (~40–55 MB RAM) ve ZeroTier imaja varsayılan olarak gömülmemiştir. Ancak gerekli çekirdek altyapısı (kmod-tun + ZRAM bellek sıkıştırma) hazırdır. Denemek isteyen ileri seviye kullanıcılar SSH üzerinden "apk update && apk add tailscale" (veya "zerotier") komutuyla kurabilir; bu donanımda en yüksek hız ve kararlılık için çekirdek içi WireGuard VPN önerilir.')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
