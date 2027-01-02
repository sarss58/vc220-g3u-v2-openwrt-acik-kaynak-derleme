'use strict';
'require ui';
'require rpc';
'require uci';
'require view';

return view.extend({
	callUciCommit: rpc.declare({
		object: 'uci',
		method: 'commit',
		params: [ 'config' ],
		reject: true
	}),
	callRcInit: rpc.declare({
		object: 'rc',
		method: 'init',
		params: [ 'name', 'action' ],
		reject: true
	}),
	callWirelessStatus: rpc.declare({
		object: 'network.wireless',
		method: 'status',
		expect: {}
	}),
	callIwInfo: rpc.declare({
		object: 'iwinfo',
		method: 'info',
		params: [ 'device' ],
		expect: {}
	}),
	callIwAssoc: rpc.declare({
		object: 'iwinfo',
		method: 'assoclist',
		params: [ 'device' ],
		expect: { results: [] }
	}),
	callHostHints: rpc.declare({
		object: 'luci-rpc',
		method: 'getHostHints',
		expect: {}
	}),

	load: function() {
		var self = this;
		return Promise.all([
			uci.load('wireless'),
			L.resolveDefault(uci.load('econet_mode'), null),
			L.resolveDefault(this.callWirelessStatus(), {}),
			L.resolveDefault(this.callHostHints(), {})
		]).then(function(res) {
			var wstatus = res[2] || {};
			var ifnames = [];
			[ 'radio0', 'radio1' ].forEach(function(r) {
				var info = wstatus[r];
				if (info && Array.isArray(info.interfaces)) {
					info.interfaces.forEach(function(iface) {
						if (iface && iface.ifname)
							ifnames.push(iface.ifname);
					});
				}
			});
			return Promise.all([
				Promise.all(ifnames.map(function(n) {
					return L.resolveDefault(self.callIwInfo(n), {}).then(function(d) { return [ n, d ]; });
				})),
				Promise.all(ifnames.map(function(n) {
					return L.resolveDefault(self.callIwAssoc(n), []).then(function(d) { return [ n, d ]; });
				}))
			]).then(function(extra) {
				var infoMap = {};
				var assocMap = {};
				extra[0].forEach(function(pair) { infoMap[pair[0]] = pair[1] || {}; });
				extra[1].forEach(function(pair) { assocMap[pair[0]] = Array.isArray(pair[1]) ? pair[1] : []; });
				return {
					wstatus: wstatus,
					hints: res[3] || {},
					infoMap: infoMap,
					assocMap: assocMap
				};
			});
		});
	},

	findRadioIfaces: function(radio, wstatus) {
		var uciIfaces = uci.sections('wireless', 'wifi-iface').filter(function(s) {
			return s.device === radio;
		});
		var staUci = uciIfaces.find(function(s) { return s.mode === 'sta' && s.disabled !== '1'; }) || null;
		var apUci = uciIfaces.find(function(s) { return (s.mode === 'ap' || !s.mode) && s.disabled !== '1'; })
			|| uciIfaces.find(function(s) { return s['.name'] === 'default_' + radio; })
			|| uciIfaces.find(function(s) { return (s.mode === 'ap' || !s.mode); })
			|| null;

		var rtIfaces = (wstatus && wstatus[radio] && Array.isArray(wstatus[radio].interfaces))
			? wstatus[radio].interfaces : [];
		var staRt = rtIfaces.find(function(i) { return i && i.config && i.config.mode === 'sta'; }) || null;
		var apRt = rtIfaces.find(function(i) { return i && i.config && i.config.mode === 'ap'; }) || null;

		return { staUci: staUci, apUci: apUci, staRt: staRt, apRt: apRt };
	},

	fmtRate: function(r) {
		if (!r || !r.rate) return '-';
		return (r.rate / 1000).toFixed(r.rate % 1000 ? 1 : 0) + ' Mbit/s';
	},

	countryOptions: function(cur) {
		var list = [
			[ 'TR', 'TR — Türkiye (Varsayılan)' ],
			[ 'DE', 'DE — Almanya' ],
			[ 'NL', 'NL — Hollanda' ],
			[ 'GB', 'GB — Birleşik Krallık' ],
			[ 'FR', 'FR — Fransa' ],
			[ 'US', 'US — ABD' ],
			[ '00', '00 — Genel (Dünya)' ]
		];
		var c = String(Array.isArray(cur) ? (cur[0] || 'TR') : (cur || 'TR')).toUpperCase();
		if (!list.some(function(x) { return x[0] === c; }))
			list.unshift([ c, c ]);
		return list;
	},

	channelOptions: function(is5g, cur) {
		var list = [ [ 'auto', is5g ? 'Otomatik (DFS Yok: 36–48 — Önerilen)' : 'Otomatik (Önerilen)' ] ];
		var chans = is5g
			? [ 36, 40, 44, 48 ]
			: [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 ];
		chans.forEach(function(ch) {
			var note = '';
			if (!is5g && (ch === 1 || ch === 6 || ch === 11)) note = ' (Önerilen)';
			if (is5g && ch >= 36 && ch <= 48) note = ' (DFS Yok — Önerilen)';
			list.push([ String(ch), 'Kanal ' + ch + note ]);
		});
		var s = String(cur || 'auto');
		var sn = parseInt(s, 10);
		if (!list.some(function(x) { return x[0] === s; })) {
			var warn = (is5g && sn >= 52 && sn <= 144) ? ' (DFS — MT7663 desteklemez!)' : '';
			list.push([ s, 'Kanal ' + s + warn ]);
		}
		return list;
	},

	buildFieldRow: function(label, control, hint) {
		var children = [ control ];
		if (hint)
			children.push(E('div', { 'style': 'font-size:11px;color:#64748b;margin-top:3px;line-height:1.35;' }, hint));
		return E('div', { 'style': 'margin-bottom:12px;' }, [
			E('label', { 'style': 'display:block;font-weight:600;font-size:13px;margin-bottom:4px;color:#1e293b;' }, label),
			E('div', {}, children)
		]);
	},

	makeSelect: function(options, selectedVal, style) {
		var sel = E('select', {
			'class': 'cbi-input-select',
			'style': style || 'width:100%;max-width:340px;'
		}, options.map(function(opt) {
			var attrs = { 'value': opt[0] };
			if (String(opt[0]) === String(selectedVal))
				attrs.selected = 'selected';
			return E('option', attrs, opt[1]);
		}));
		return sel;
	},

	buildClientTable: function(assoc, hints) {
		if (!Array.isArray(assoc) || assoc.length === 0) {
			return E('div', { 'style': 'font-size:12px;color:#64748b;padding:8px 10px;background:#f8fafc;border-radius:4px;' },
				'Şu anda bu ağa bağlı cihaz yok.');
		}
		var self = this;
		var rows = assoc.map(function(st) {
			if (!st) return null;
			var mac = String(st.mac || '').toUpperCase();
			var hint = hints && hints[mac];
			var ip = (hint && Array.isArray(hint.ipaddrs) && hint.ipaddrs[0]) ? hint.ipaddrs[0] : '';
			var name = (hint && (hint.name || ip)) || '-';
			var sig = (typeof st.signal === 'number') ? st.signal : '-';
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'style': 'font-size:12px;' }, [
					E('strong', {}, name),
					ip && name !== ip ? E('div', { 'style': 'color:#64748b;font-size:11px;' }, ip) : '',
					E('div', { 'style': 'color:#94a3b8;font-size:11px;' }, mac)
				]),
				E('td', { 'class': 'td left', 'style': 'font-size:12px;' }, sig + ' dBm'),
				E('td', { 'class': 'td left', 'style': 'font-size:12px;' },
					'↓ ' + self.fmtRate(st.tx) + ' / ↑ ' + self.fmtRate(st.rx))
			]);
		}).filter(Boolean);
		if (rows.length === 0) {
			return E('div', { 'style': 'font-size:12px;color:#64748b;padding:8px 10px;background:#f8fafc;border-radius:4px;' },
				'Şu anda bu ağa bağlı cihaz yok.');
		}
		return E('div', { 'style': 'overflow-x:auto;' }, [
			E('table', { 'class': 'table', 'style': 'margin-bottom:0;' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th left', 'style': 'font-size:12px;' }, 'Cihaz'),
					E('th', { 'class': 'th left', 'style': 'font-size:12px;' }, 'Sinyal'),
					E('th', { 'class': 'th left', 'style': 'font-size:12px;' }, 'Bağlantı Hızı')
				])
			].concat(rows))
		]);
	},

	render: function(ctx) {
		var self = this;
		var wstatus = ctx.wstatus || {};
		var infoMap = ctx.infoMap || {};
		var assocMap = ctx.assocMap || {};
		var hints = ctx.hints || {};

		var mode = uci.get('econet_mode', 'device', 'mode') || 'dsl';
		var modeLabel = (mode === 'repeater') ? 'Kablosuz Köprü' : (mode === 'ap' ? 'Kablolu AP' : 'DSL Ana Modem');
		var modeColor = (mode === 'repeater') ? '#7c3aed' : (mode === 'ap' ? '#0284c7' : '#15803d');

		var editors = [];
		var totalClients = 0;

		var buildRadioCard = function(radio, is5g) {
			var accent = is5g ? '#7c3aed' : '#0284c7';
			var title = is5g ? '5 GHz Wi-Fi (Yüksek Hız)' : '2.4 GHz Wi-Fi (Geniş Menzil)';
			var found = self.findRadioIfaces(radio, wstatus);
			var devDisabled = (uci.get('wireless', radio, 'disabled') === '1');
			var rawCountry = uci.get('wireless', radio, 'country');
			var curCountry = String(Array.isArray(rawCountry) ? (rawCountry[0] || 'TR') : (rawCountry || 'TR'));
			var curChannel = uci.get('wireless', radio, 'channel') || 'auto';
			var curHt = uci.get('wireless', radio, 'htmode') || (is5g ? 'VHT80' : 'HT20');

			var staBanner = null;
			var hasActiveAp = !!(found.apUci && found.apUci.disabled !== '1');
			if (found.staUci) {
				var staIfname = (found.staRt && found.staRt.ifname) || '';
				var staInfo = (staIfname && infoMap[staIfname]) || {};
				var staSsid = found.staUci.ssid || staInfo.ssid || '-';
				var staSig = (typeof staInfo.signal === 'number') ? (staInfo.signal + ' dBm') : '-';
				var staRate = (staInfo.bitrate) ? ((staInfo.bitrate / 1000).toFixed(1) + ' Mbit/s') : '-';
				var staCh = staInfo.channel ? ('Kanal ' + staInfo.channel) : '-';

				staBanner = E('div', { 'style': 'background:#f5f3ff;border-left:3px solid #7c3aed;padding:10px 12px;border-radius:4px;line-height:1.6;margin-bottom:12px;' }, [
					E('div', {}, [ E('strong', {}, 'Bağlı Üst Ağ (STA): '), staSsid ]),
					E('div', { 'style': 'font-size:13px;color:#334155;' },
						'Sinyal: ' + staSig + '  |  ' + staCh + '  |  Hız: ' + staRate + '  |  Ülke: ' + curCountry),
					hasActiveAp ? E('div', { 'style': 'font-size:11px;color:#5b21b6;margin-top:4px;' }, 'Bu radyoda üst ağ (STA) aktif; üst anahtarı kapatsanız bile yalnızca AP yayını kapanır, köprü bağlantısı korunur.') : ''
				]);

				if (!hasActiveAp) {
					return E('div', {
						'class': 'cbi-section',
						'style': 'padding:16px;border-top:4px solid ' + accent + ';margin-bottom:0;'
					}, [
						E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;' }, [
							E('h3', { 'style': 'margin:0;color:#0f172a;' }, title),
							E('span', {
								'style': 'padding:2px 9px;border-radius:999px;font-size:12px;font-weight:bold;background:#ede9fe;color:#5b21b6;'
							}, 'Üst Ağ (Köprü)')
						]),
						staBanner,
						E('p', { 'style': 'font-size:13px;color:#475569;margin:0 0 12px 0;line-height:1.45;' },
							'Bu radyo interneti üst modemden almak için ayrılmıştır. Hızın düşmemesi için aynı radyoda ekstra Wi-Fi yayını açılmaz; cihazlarınız diğer bant veya Ethernet üzerinden bağlanır.'),
						E('a', {
							'class': 'btn cbi-button-action',
							'style': 'background:#7c3aed;border-color:#7c3aed;color:#fff;',
							'href': L.url('admin/network/econet_mode')
						}, 'Ağ Değiştir / Çalışma Modu')
					]);
				}
			}

			var apSec = found.apUci;
			var apSecName = apSec ? apSec['.name'] : null;
			var apIfname = (found.apRt && found.apRt.ifname) || '';
			var apInfo = (apIfname && infoMap[apIfname]) || {};
			var assoc = (apIfname && assocMap[apIfname]) || [];
			totalClients += assoc.length;

			var isEnabled = !devDisabled && apSec && (apSec.disabled !== '1');
			var curSsid = (apSec && apSec.ssid) || 'OpenWrt';
			var curEnc = (apSec && apSec.encryption) || 'psk2';
			if ([ 'psk2', 'sae-mixed', 'psk-mixed', 'psk', 'none' ].indexOf(curEnc) === -1)
				curEnc = 'psk2';
			var curKey = (apSec && apSec.key) || '';

			var enableChk = E('input', { 'type': 'checkbox', 'style': 'width:16px;height:16px;vertical-align:middle;' });
			enableChk.checked = !!isEnabled;

			var ssidInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'style': 'width:100%;max-width:340px;',
				'value': curSsid,
				'placeholder': is5g ? 'Ev_WiFi_5G' : 'Ev_WiFi'
			});

			var encSelect = self.makeSelect([
				[ 'psk2', 'WPA2-PSK (Önerilen)' ],
				[ 'sae-mixed', 'WPA2/WPA3 Karışık' ],
				[ 'psk-mixed', 'WPA/WPA2 Karışık' ],
				[ 'none', 'Şifresiz (Açık — Önerilmez)' ]
			], curEnc);

			var keyInput = E('input', {
				'type': 'password',
				'class': 'cbi-input-text',
				'style': 'flex:1;min-width:160px;max-width:260px;',
				'value': curKey,
				'placeholder': 'En az 8 karakter'
			});
			var toggleKeyBtn = E('button', {
				'type': 'button',
				'class': 'btn',
				'click': function() {
					var showing = (keyInput.type === 'text');
					keyInput.type = showing ? 'password' : 'text';
					toggleKeyBtn.textContent = showing ? 'Göster' : 'Gizle';
				}
			}, 'Göster');

			var keyRow = E('div', { 'style': encSelect.value === 'none' ? 'display:none;margin-bottom:12px;' : 'margin-bottom:12px;' }, [
				E('label', { 'style': 'display:block;font-weight:600;font-size:13px;margin-bottom:4px;color:#1e293b;' }, 'Wi-Fi Şifresi'),
				E('div', { 'style': 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;' }, [ keyInput, toggleKeyBtn ])
			]);
			encSelect.addEventListener('change', function() {
				keyRow.style.display = (encSelect.value === 'none') ? 'none' : '';
			});

			var htOpts = is5g
				? [
					[ 'VHT80', '80 MHz — En Hızlı (Önerilen)' ],
					[ 'VHT40', '40 MHz — Dengeli' ],
					[ 'VHT20', '20 MHz — Uzun Menzil' ]
				]
				: [
					[ 'HT20', 'HT20 — 20 MHz (Önerilen / Kararlı)' ],
					[ 'HT40', 'HT40 — 40 MHz (Yüksek Hız — Uyarı: MT7603E Beacon stuck / kopma riski)' ]
				];
			var htSelect = self.makeSelect(htOpts, curHt);
			var chSelect = self.makeSelect(self.channelOptions(is5g, curChannel), curChannel);
			var countrySelect = self.makeSelect(self.countryOptions(curCountry), curCountry);
			var noscanChk = null;
			var noscanRow = '';
			if (!is5g) {
				noscanChk = E('input', { 'type': 'checkbox', 'style': 'width:15px;height:15px;vertical-align:middle;' });
				noscanChk.checked = (uci.get('wireless', radio, 'noscan') === '1');
				noscanRow = E('div', { 'style': htSelect.value === 'HT40' ? 'margin-bottom:12px;' : 'display:none;margin-bottom:12px;' }, [
					E('label', { 'style': 'display:flex;align-items:center;gap:8px;font-size:12px;color:#475569;cursor:pointer;' }, [
						noscanChk,
						E('span', {}, '40 MHz zorla (noscan — yalnızca temiz ortamda; yoğun ortamda kopma yapabilir)')
					])
				]);
				htSelect.addEventListener('change', function() {
					noscanRow.style.display = (htSelect.value === 'HT40') ? 'block' : 'none';
				});
			}

			editors.push({
				radio: radio,
				is5g: is5g,
				hasStaOnRadio: !!found.staUci,
				apSecName: apSecName,
				enableChk: enableChk,
				ssidInput: ssidInput,
				encSelect: encSelect,
				keyInput: keyInput,
				htSelect: htSelect,
				noscanChk: noscanChk,
				chSelect: chSelect,
				countrySelect: countrySelect
			});

			var liveInfo = '';
			if (apIfname && apInfo.channel) {
				liveInfo = 'Kanal ' + apInfo.channel + (apInfo.htmode ? (' (' + apInfo.htmode + ')') : '') +
					(apInfo.bitrate ? ('  |  Link: ' + (apInfo.bitrate / 1000).toFixed(1) + ' Mbit/s') : '');
			}

			return E('div', {
				'class': 'cbi-section',
				'style': 'padding:16px;border-top:4px solid ' + accent + ';margin-bottom:0;'
			}, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;' }, [
					E('h3', { 'style': 'margin:0;color:#0f172a;' }, title),
					E('label', { 'style': 'display:flex;align-items:center;gap:6px;font-weight:600;cursor:pointer;font-size:13px;' }, [
						enableChk,
						E('span', { 'style': 'color:' + (isEnabled ? '#15803d' : '#64748b') + ';' }, isEnabled ? 'Açık' : 'Kapalı')
					])
				]),
				staBanner || '',
				liveInfo ? E('div', { 'style': 'font-size:12px;color:#475569;margin-bottom:12px;padding:5px 8px;background:#f8fafc;border-radius:4px;' }, liveInfo) : '',
				self.buildFieldRow('Wi-Fi Adı (SSID)', ssidInput),
				self.buildFieldRow('Şifreleme', encSelect),
				keyRow,
				self.buildFieldRow(
					'Hız / Kanal Genişliği',
					htSelect,
					is5g
						? '80 MHz en yüksek hızı verir.'
						: 'MT7603E (2.4 GHz) için kararlılık adına HT20 önerilir. HT40 yoğun ortamda Beacon stuck / MCU kilitlenmesine ve kopmalara yol açabilir.'
				),
				noscanRow,
				self.buildFieldRow(
					'Kanal',
					chSelect,
					is5g ? 'MT7663 çipi DFS (radar) kanallarını desteklemediği için Otomatik seçim DFS dışı (36–48) kanallarla sınırlandırılır.' : null
				),
				self.buildFieldRow(
					'Ülke Kodu',
					countrySelect,
					'Varsayılan TR (Türkiye) seçilidir; bilmiyorsanız değiştirmeyin.'
				),
				E('div', { 'style': 'margin-top:14px;border-top:1px solid #e2e8f0;padding-top:10px;' }, [
					E('div', { 'style': 'font-weight:600;font-size:13px;margin-bottom:6px;color:#334155;' },
						'Bağlı Cihazlar (' + assoc.length + ')'),
					self.buildClientTable(assoc, hints)
				])
			]);
		};

		var cards = [
			buildRadioCard('radio0', false),
			buildRadioCard('radio1', true)
		];

		var errBox = E('div', {
			'style': 'display:none;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;padding:8px 12px;border-radius:4px;margin-bottom:12px;'
		}, '');

		var saveAll = function() {
			errBox.style.display = 'none';
			for (var i = 0; i < editors.length; i++) {
				var ed = editors[i];
				if (ed.enableChk.checked) {
					var ssid = (ed.ssidInput.value || '').trim();
					var enc = ed.encSelect.value;
					var key = ed.keyInput.value || '';
					if (!ssid) {
						errBox.textContent = (ed.is5g ? '5 GHz' : '2.4 GHz') + ' Wi-Fi adı boş bırakılamaz.';
						errBox.style.display = 'block';
						ed.ssidInput.focus();
						return;
					}
					var ssidBytes = (typeof TextEncoder !== 'undefined')
						? new TextEncoder().encode(ssid).length
						: unescape(encodeURIComponent(ssid)).length;
					if (ssidBytes > 32) {
						errBox.textContent = (ed.is5g ? '5 GHz' : '2.4 GHz') + ' Wi-Fi adı en fazla 32 bayt olabilir (Türkçe karakterler 2 bayt yer kaplar; şu an ' + ssidBytes + ' bayt).';
						errBox.style.display = 'block';
						ed.ssidInput.focus();
						return;
					}
					if (enc !== 'none') {
						if (key.length < 8) {
							errBox.textContent = (ed.is5g ? '5 GHz' : '2.4 GHz') + ' Wi-Fi şifresi en az 8 karakter olmalıdır.';
							errBox.style.display = 'block';
							ed.keyInput.focus();
							return;
						}
						if (key.length > 63 && !/^[0-9a-fA-F]{64}$/.test(key)) {
							errBox.textContent = (ed.is5g ? '5 GHz' : '2.4 GHz') + ' Wi-Fi şifresi en fazla 63 karakter (veya tam 64 hex karakter) olabilir.';
							errBox.style.display = 'block';
							ed.keyInput.focus();
							return;
						}
					}
					if (!ed.apSecName) {
						var newSec = uci.add('wireless', 'wifi-iface');
						if (!newSec) {
							errBox.textContent = (ed.is5g ? '5 GHz' : '2.4 GHz') + ' için Wi-Fi arayüz bölümü bulunamadı ve otomatik oluşturulamadı. Lütfen "Gelişmiş Kablosuz" sayfasından ekleyin.';
							errBox.style.display = 'block';
							return;
						}
						uci.set('wireless', newSec, 'device', ed.radio);
						uci.set('wireless', newSec, 'network', 'lan');
						uci.set('wireless', newSec, 'mode', 'ap');
						ed.apSecName = newSec;
					}
				}
			}

			ui.showModal('Wi-Fi Ayarları Uygulanıyor', [
				E('p', { 'class': 'spinning' }, 'Ayarlar kaydedilip kablosuz ağlar yenileniyor, birkaç saniye sürebilir...')
			]);

			editors.forEach(function(ed) {
				var enabled = ed.enableChk.checked;
				var ht = ed.htSelect.value;
				if (ed.hasStaOnRadio && !enabled)
					uci.set('wireless', ed.radio, 'disabled', '0');
				else
					uci.set('wireless', ed.radio, 'disabled', enabled ? '0' : '1');
				uci.set('wireless', ed.radio, 'country', ed.countrySelect.value || 'TR');
				uci.set('wireless', ed.radio, 'channel', ed.chSelect.value || 'auto');
				uci.set('wireless', ed.radio, 'htmode', ht);
				if (ed.is5g) {
					uci.set('wireless', ed.radio, 'acs_exclude_dfs', '1');
				} else {
					if (ht === 'HT40' && ed.noscanChk && ed.noscanChk.checked)
						uci.set('wireless', ed.radio, 'noscan', '1');
					else
						uci.unset('wireless', ed.radio, 'noscan');
				}
				if (ed.apSecName) {
					uci.set('wireless', ed.apSecName, 'disabled', enabled ? '0' : '1');
					uci.set('wireless', ed.apSecName, 'ssid', ed.ssidInput.value.trim());
					uci.set('wireless', ed.apSecName, 'encryption', ed.encSelect.value);
					if (ed.encSelect.value === 'none')
						uci.unset('wireless', ed.apSecName, 'key');
					else
						uci.set('wireless', ed.apSecName, 'key', ed.keyInput.value);
				}
			});

			return uci.save()
				.then(function() { return self.callUciCommit('wireless'); })
				.then(function() { return self.callRcInit('network', 'reload'); })
				.then(function() {
					window.setTimeout(function() {
						ui.hideModal();
						window.location.reload();
					}, 4500);
				})
				.catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', 'Kaydetme hatası: ' + (err && err.message ? err.message : err)), 'error');
				});
		};

		var headerBar = E('div', { 'class': 'cbi-section', 'style': 'padding:12px 16px;margin-bottom:16px;' }, [
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;' }, [
				E('div', {}, [
					E('h2', { 'style': 'margin:0 0 4px 0;' }, 'Hızlı Wi-Fi Ayarları'),
					E('div', { 'style': 'font-size:13px;color:#475569;' }, [
						'Mod: ',
						E('span', { 'style': 'display:inline-block;padding:1px 8px;border-radius:4px;background:' + modeColor + ';color:#fff;font-weight:bold;font-size:12px;' }, modeLabel),
						'  |  Toplam bağlı cihaz: ', E('strong', {}, String(totalClients)),
						'  |  Varsayılan ülke: ', E('strong', {}, 'TR (Türkiye)')
					])
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, [
					E('a', { 'class': 'btn', 'href': L.url('admin/network/econet_mode') }, 'Çalışma Modu'),
					E('a', { 'class': 'btn', 'href': L.url('admin/network/wireless') }, 'Gelişmiş Kablosuz')
				])
			])
		]);

		var grid = E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-bottom:16px;'
		}, cards);

		var footer = E('div', { 'class': 'cbi-section', 'style': 'padding:12px 16px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;' }, [
			E('span', { 'style': 'font-size:12px;color:#64748b;' },
				'Misafir ağı, çoklu SSID veya gelişmiş sürücü ayarları için sağ üstteki "Gelişmiş Kablosuz" sayfasını kullanabilirsiniz.'),
			editors.length > 0 ? E('button', {
				'class': 'btn cbi-button-apply',
				'style': 'padding:6px 18px;font-weight:bold;',
				'click': saveAll
			}, 'Tüm Wi-Fi Ayarlarını Kaydet ve Uygula') : ''
		]);

		return E('div', {}, [ headerBar, errBox, grid, footer ]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
