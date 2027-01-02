'use strict';
'require view';
'require rpc';
'require uci';
'require ui';

var callWgInstances = rpc.declare({
	object: 'luci.wireguard',
	method: 'getWgInstances',
	expect: { '': {} }
});

var callGenerateKeyPair = rpc.declare({
	object: 'luci.wireguard',
	method: 'generateKeyPair',
	expect: { keys: {} }
});

var callGetPubFromPriv = rpc.declare({
	object: 'luci.wireguard',
	method: 'getPublicAndPrivateKeyFromPrivate',
	params: [ 'privkey' ],
	expect: { keys: {} }
});

var callGeneratePsk = rpc.declare({
	object: 'luci.wireguard',
	method: 'generatePsk',
	expect: { psk: '' }
});

function formatBytes(b) {
	var n = Number(b) || 0;
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
	if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MB';
	return (n / 1073741824).toFixed(2) + ' GB';
}

function formatHandshake(ts) {
	var n = Number(ts) || 0;
	if (!n) return 'Henüz bağlantı yok';
	var diff = Math.max(0, Math.floor(Date.now() / 1000) - n);
	if (diff < 60) return diff + ' sn önce';
	if (diff < 3600) return Math.floor(diff / 60) + ' dk önce';
	return Math.floor(diff / 3600) + ' sa önce';
}

function copyText(txt, msg) {
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(txt).then(function() {
			ui.addNotification(null, E('p', msg || 'Panoya kopyalandı.'), 'info');
		}).catch(function() {
			window.prompt('Kopyalamak için Ctrl+C kullanın:', txt);
		});
	} else {
		window.prompt('Kopyalamak için Ctrl+C kullanın:', txt);
	}
}

function firstStr(val, fallback) {
	if (Array.isArray(val)) return val.length ? String(val[0] || '') : (fallback || '');
	if (val === null || val === undefined || val === '') return fallback || '';
	return String(val);
}

return view.extend({
	load: function() {
		return Promise.all([
			callWgInstances().catch(function() { return {}; }),
			uci.load('network').catch(function() { return null; }),
			uci.load('firewall').catch(function() { return null; })
		]);
	},

	render: function(data) {
		var wgLive = (data[0] && typeof data[0] === 'object') ? data[0] : {};

		// Mevcut ilk WireGuard arayuzunu bul (varsayilan wg0)
		var wgIfaceName = 'wg0';
		var wgSection = null;
		uci.sections('network', 'interface', function(s) {
			if (!wgSection && s.proto === 'wireguard') {
				wgSection = s;
				wgIfaceName = s['.name'];
			}
		});

		var curPriv = wgSection ? firstStr(wgSection.private_key, '') : '';
		var curPort = wgSection ? firstStr(wgSection.listen_port, '51820') : '51820';
		var curAddr = wgSection ? firstStr(wgSection.addresses, '10.8.0.1/24') : '10.8.0.1/24';
		var liveInst = wgLive[wgIfaceName] || null;
		var curPub = (liveInst && liveInst.public_key) ? liveInst.public_key : '';

		// Mevcut esleri (peers) topla
		var peerSections = [];
		uci.sections('network', 'wireguard_' + wgIfaceName, function(s) {
			peerSections.push(s);
		});

		// Form elemanlari
		var inName = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': wgIfaceName, 'readonly': wgSection ? 'readonly' : null });
		var inAddr = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': curAddr, 'placeholder': '10.8.0.1/24' });
		var inPort = E('input', { 'type': 'number', 'class': 'cbi-input-text', 'value': curPort, 'min': '1', 'max': '65535' });
		var inPriv = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': curPriv, 'placeholder': 'Otomatik anahtar üret butonuna basın', 'style': 'width:340px;max-width:100%;font-family:monospace;' });
		var pubDisplay = E('code', { 'style': 'word-break:break-all;' }, curPub || '(Kaydettikten veya anahtar ürettikten sonra görünür)');
		var chkFw = E('input', { 'type': 'checkbox', 'checked': 'checked' });

		if (curPriv && !curPub) {
			callGetPubFromPriv(curPriv).then(function(k) {
				if (k && k.pub) {
					curPub = k.pub;
					pubDisplay.textContent = k.pub;
				}
			}).catch(function() {});
		}

		function ensureFirewallForWg(ifaceName, port) {
			// lan bolgesine arayuzu ekle
			var lanZone = null;
			uci.sections('firewall', 'zone', function(z) {
				if (z.name === 'lan') lanZone = z['.name'];
			});
			if (lanZone) {
				var nets = uci.get('firewall', lanZone, 'network');
				var arr = Array.isArray(nets) ? nets.slice() : (nets ? String(nets).split(/\s+/).filter(Boolean) : []);
				if (arr.indexOf(ifaceName) === -1) {
					arr.push(ifaceName);
					uci.set('firewall', lanZone, 'network', arr);
				}
			}
			// WAN UDP izin kurali ekle/guncelle
			var ruleId = 'allow_wg_' + ifaceName;
			var existing = uci.get('firewall', ruleId);
			if (!existing) uci.add('firewall', 'rule', ruleId);
			uci.set('firewall', ruleId, 'name', 'Allow-WireGuard-' + ifaceName);
			uci.set('firewall', ruleId, 'src', 'wan');
			uci.set('firewall', ruleId, 'dest_port', String(port));
			uci.set('firewall', ruleId, 'proto', 'udp');
			uci.set('firewall', ruleId, 'target', 'ACCEPT');
		}

		function saveServer() {
			var name = String(inName.value || 'wg0').trim().replace(/[^a-zA-Z0-9_]/g, '');
			var addr = String(inAddr.value || '').trim();
			var port = parseInt(inPort.value, 10);
			var priv = String(inPriv.value || '').trim();

			if (!name) {
				ui.addNotification(null, E('p', 'Geçerli bir arayüz adı girin (ör. wg0).'), 'error');
				return;
			}
			if (!addr || addr.indexOf('/') === -1) {
				ui.addNotification(null, E('p', 'VPN IP adresini CIDR ile girin (ör. 10.8.0.1/24).'), 'error');
				return;
			}
			if (isNaN(port) || port < 1 || port > 65535) {
				ui.addNotification(null, E('p', 'Dinleme portu 1–65535 arasında olmalıdır.'), 'error');
				return;
			}

			var keyPromise = priv
				? Promise.resolve(priv)
				: callGenerateKeyPair().then(function(k) {
					if (!k || !k.priv) throw new Error('Anahtar üretilemedi');
					inPriv.value = k.priv;
					if (k.pub) { curPub = k.pub; pubDisplay.textContent = k.pub; }
					return k.priv;
				});

			ui.showModal('WireGuard kaydediliyor…', [ E('p', { 'class': 'spinning' }, 'Arayüz ve güvenlik duvarı ayarları uygulanıyor…') ]);

			keyPromise.then(function(finalPriv) {
				if (!uci.get('network', name)) {
					uci.add('network', 'interface', name);
				}
				uci.set('network', name, 'proto', 'wireguard');
				uci.set('network', name, 'private_key', finalPriv);
				uci.set('network', name, 'listen_port', String(port));
				uci.set('network', name, 'addresses', [ addr ]);
				if (chkFw.checked) {
					ensureFirewallForWg(name, port);
				}
				return uci.save().then(function() { return uci.apply(); });
			}).then(function() {
				ui.hideModal();
				ui.addNotification(null, E('p', 'WireGuard arayüzü kaydedildi ve etkinleştirildi.'), 'info');
				window.setTimeout(function() { window.location.reload(); }, 900);
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', 'Kaydetme hatası: ' + String(err && err.message ? err.message : err)), 'error');
			});
		}

		// Yeni istemci (Peer) ekleme formu
		var nextIpNum = 2 + peerSections.length;
		var basePrefix = curAddr.split('.').slice(0, 3).join('.') || '10.8.0';
		var inPeerDesc = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': 'Örn: Telefonum' });
		var inPeerIp = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': basePrefix + '.' + nextIpNum + '/32' });
		var inEndpointHost = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': 'DDNS veya sabit WAN IP (ör. evim.duckdns.org)' });

		function addQuickPeer() {
			if (!wgSection) {
				ui.addNotification(null, E('p', 'Önce yukarıdan WireGuard sunucu arayüzünü kaydedin.'), 'error');
				return;
			}
			var desc = String(inPeerDesc.value || '').trim() || ('Cihaz-' + nextIpNum);
			var peerIp = String(inPeerIp.value || '').trim();
			var epHost = String(inEndpointHost.value || '').trim() || '<DIS_IP_VEYA_DDNS>';
			if (!peerIp || peerIp.indexOf('/') === -1) {
				ui.addNotification(null, E('p', 'Cihaz VPN IP adresini CIDR ile girin (ör. 10.8.0.2/32).'), 'error');
				return;
			}

			ui.showModal('İstemci oluşturuluyor…', [ E('p', { 'class': 'spinning' }, 'WireGuard anahtarları ve istemci profili üretiliyor…') ]);

			Promise.all([ callGenerateKeyPair(), callGeneratePsk() ]).then(function(res) {
				var cKeys = res[0] || {};
				var psk = res[1] || '';
				if (!cKeys.priv || !cKeys.pub) throw new Error('İstemci anahtarı üretilemedi');

				var sid = uci.add('network', 'wireguard_' + wgIfaceName);
				uci.set('network', sid, 'description', desc);
				uci.set('network', sid, 'public_key', cKeys.pub);
				if (psk) uci.set('network', sid, 'preshared_key', psk);
				uci.set('network', sid, 'allowed_ips', [ peerIp ]);
				uci.set('network', sid, 'route_allowed_ips', '1');

				return uci.save().then(function() { return uci.apply(); }).then(function() {
					return { cKeys: cKeys, psk: psk };
				});
			}).then(function(out) {
				ui.hideModal();
				var serverPub = curPub || '<MODEM_ORTAK_ANAHTARI>';
				var confText = [
					'[Interface]',
					'PrivateKey = ' + out.cKeys.priv,
					'Address = ' + peerIp,
					'DNS = 192.168.1.1',
					'',
					'[Peer]',
					'PublicKey = ' + serverPub,
					out.psk ? ('PresharedKey = ' + out.psk) : null,
					'AllowedIPs = 0.0.0.0/0, ::/0',
					'Endpoint = ' + epHost + ':' + curPort,
					'PersistentKeepalive = 25'
				].filter(Boolean).join('\n');

				ui.showModal('İstemci Hazır — ' + desc, [
					E('p', {}, 'Aşağıdaki yapılandırmayı telefonunuzdaki veya bilgisayarınızdaki WireGuard uygulamasına yapıştırın (özel anahtar güvenlik gereği bir daha gösterilmez):'),
					E('textarea', {
						'readonly': 'readonly',
						'rows': 12,
						'style': 'width:100%;font-family:monospace;font-size:12px;'
					}, confText),
					E('div', { 'class': 'right', 'style': 'margin-top:10px;' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-positive',
							'style': 'margin-right:8px;',
							'click': function() { copyText(confText, 'WireGuard yapılandırması panoya kopyalandı.'); }
						}, 'Yapılandırmayı Kopyala'),
						E('button', {
							'class': 'btn cbi-button',
							'click': function() { ui.hideModal(); window.location.reload(); }
						}, 'Kapat ve Yenile')
					])
				]);
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', 'İstemci ekleme hatası: ' + String(err && err.message ? err.message : err)), 'error');
			});
		}

		function deletePeer(sid, label) {
			if (!window.confirm('"' + label + '" istemcisini silmek istiyor musunuz?')) return;
			uci.remove('network', sid);
			uci.save().then(function() { return uci.apply(); }).then(function() {
				window.location.reload();
			}).catch(function(err) {
				ui.addNotification(null, E('p', 'Silme hatası: ' + String(err && err.message ? err.message : err)), 'error');
			});
		}

		// Canli durum tablosu
		var liveRows = [];
		Object.keys(wgLive).forEach(function(iface) {
			var inst = wgLive[iface] || {};
			var peers = Array.isArray(inst.peers) ? inst.peers : [];
			if (peers.length === 0) {
				liveRows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, iface + ' (Port ' + (inst.listen_port || '-') + ')'),
					E('td', { 'class': 'td', 'colspan': 4 }, 'Henüz bağlı istemci (peer) yok.')
				]));
			} else {
				peers.forEach(function(p) {
					liveRows.push(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td' }, iface),
						E('td', { 'class': 'td' }, p.name || String(p.public_key || '').slice(0, 14) + '…'),
						E('td', { 'class': 'td' }, (p.allowed_ips || []).join(', ') || '-'),
						E('td', { 'class': 'td' }, formatHandshake(p.latest_handshake)),
						E('td', { 'class': 'td' }, '↓ ' + formatBytes(p.transfer_rx) + ' / ↑ ' + formatBytes(p.transfer_tx))
					]));
				});
			}
		});
		if (liveRows.length === 0) {
			liveRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': 5 }, 'Aktif WireGuard tüneli bulunmuyor. Aşağıdan tek tıkla kurabilirsiniz.')
			]));
		}

		var peerRows = peerSections.map(function(s) {
			var label = s.description || s['.name'];
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, label),
				E('td', { 'class': 'td' }, firstStr(s.allowed_ips, '-')),
				E('td', { 'class': 'td', 'style': 'font-family:monospace;font-size:12px;' }, String(s.public_key || '').slice(0, 24) + '…'),
				E('td', { 'class': 'td right' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-remove',
						'click': function() { deletePeer(s['.name'], label); }
					}, 'Sil')
				])
			]);
		});
		if (peerRows.length === 0) {
			peerRows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': 4 }, 'Henüz tanımlı istemci yok.')
			]));
		}

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, 'WireGuard VPN — Kolay Kurulum ve Yönetim'),
			E('div', { 'class': 'cbi-map-descr' },
				'Çekirdek içi WireGuard VPN ile telefonunuzdan veya dizüstü bilgisayarınızdan ev ağınıza düşük gecikmeyle bağlanın. Gelişmiş ayarlar için Ağ → Arayüzler ekranını da kullanabilirsiniz.'),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '1. Sunucu Tüneli Ayarı (' + wgIfaceName + ')'),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'width:28%;font-weight:600;' }, 'Arayüz Adı'),
						E('td', { 'class': 'td left' }, inName)
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Sunucu VPN IP (CIDR)'),
						E('td', { 'class': 'td left' }, inAddr)
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Dinleme Portu (UDP)'),
						E('td', { 'class': 'td left' }, inPort)
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Özel Anahtar (Private Key)'),
						E('td', { 'class': 'td left' }, [
							inPriv,
							E('span', {}, ' '),
							E('button', {
								'class': 'btn cbi-button',
								'click': function() {
									callGenerateKeyPair().then(function(k) {
										if (k && k.priv) {
											inPriv.value = k.priv;
											if (k.pub) { curPub = k.pub; pubDisplay.textContent = k.pub; }
										}
									}).catch(function(e) {
										ui.addNotification(null, E('p', 'Anahtar üretilemedi: ' + String(e)), 'error');
									});
								}
							}, 'Yeni Anahtar Üret')
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Ortak Anahtar (Public Key)'),
						E('td', { 'class': 'td left' }, [
							pubDisplay,
							E('span', {}, ' '),
							E('button', {
								'class': 'btn cbi-button',
								'click': function() { if (curPub) copyText(curPub, 'Ortak anahtar kopyalandı.'); }
							}, 'Kopyala')
						])
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Otomatik Güvenlik Duvarı'),
						E('td', { 'class': 'td left' }, [
							E('label', {}, [ chkFw, E('span', {}, ' LAN bölgesine ekle ve WAN UDP portuna izin ver') ])
						])
					])
				]),
				E('div', { 'style': 'margin-top:10px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-positive',
						'style': 'margin-right:8px;',
						'click': saveServer
					}, 'WireGuard Arayüzünü Kaydet ve Uygula'),
					E('a', {
						'class': 'btn cbi-button',
						'href': L.url('admin', 'network', 'network')
					}, 'Gelişmiş Arayüz Ayarlarını Aç')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '2. Hızlı İstemci (Telefon / PC) Ekle'),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'width:28%;font-weight:600;' }, 'Cihaz Adı'),
						E('td', { 'class': 'td left' }, inPeerDesc)
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Cihaz VPN IP (CIDR)'),
						E('td', { 'class': 'td left' }, inPeerIp)
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left', 'style': 'font-weight:600;' }, 'Dış Adres (DDNS / Sabit IP)'),
						E('td', { 'class': 'td left' }, inEndpointHost)
					])
				]),
				E('div', { 'style': 'margin-top:10px;' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': addQuickPeer
					}, 'İstemci Ekle ve Hazır .conf Üret')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '3. Kayıtlı İstemciler'),
				E('table', { 'class': 'table cbi-section-table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, 'Cihaz'),
						E('th', { 'class': 'th' }, 'İzinli IP'),
						E('th', { 'class': 'th' }, 'Ortak Anahtar'),
						E('th', { 'class': 'th right' }, 'İşlem')
					])
				].concat(peerRows))
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '4. Canlı WireGuard Bağlantı Durumu'),
				E('table', { 'class': 'table cbi-section-table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, 'Tünel'),
						E('th', { 'class': 'th' }, 'İstemci'),
						E('th', { 'class': 'th' }, 'İzinli IP'),
						E('th', { 'class': 'th' }, 'Son El Sıkışma'),
						E('th', { 'class': 'th' }, 'Aktarılan Veri')
					])
				].concat(liveRows))
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
