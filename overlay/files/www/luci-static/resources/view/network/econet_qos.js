'use strict';
'require fs';
'require ui';
'require rpc';
'require uci';
'require view';
'require form';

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

	load: function() {
		return Promise.all([
			uci.load('econet_qos'),
			L.resolveDefault(fs.read('/var/run/econet_qos.state'), ''),
			L.resolveDefault(fs.read('/tmp/dhcp.leases'), ''),
			L.resolveDefault(fs.read('/proc/net/arp'), '')
		]);
	},

	parseState: function(raw) {
		var res = {};
		if (typeof raw !== 'string' || !raw) return res;
		raw.split('\n').forEach(function(line) {
			var idx = line.indexOf('=');
			if (idx > 0) {
				res[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
			}
		});
		return res;
	},

	parseDevices: function(leasesRaw, arpRaw) {
		var byMac = {};
		if (typeof leasesRaw === 'string' && leasesRaw) {
			leasesRaw.split('\n').forEach(function(line) {
				var p = line.trim().split(/\s+/);
				if (p.length >= 4 && p[1].indexOf(':') > 0) {
					var mac = p[1].toLowerCase();
					var ip = p[2];
					var name = (p[3] && p[3] !== '*') ? p[3] : 'İsimsiz Cihaz';
					byMac[mac] = { mac: mac, ip: ip, name: name };
				}
			});
		}
		if (typeof arpRaw === 'string' && arpRaw) {
			arpRaw.split('\n').slice(1).forEach(function(line) {
				var p = line.trim().split(/\s+/);
				if (p.length >= 6 && p[5] === 'br-lan' && p[2] !== '0x0' && p[3].indexOf(':') > 0) {
					var mac = p[3].toLowerCase();
					if (!byMac[mac]) {
						byMac[mac] = { mac: mac, ip: p[0], name: 'Bağlı Cihaz' };
					}
				}
			});
		}
		return Object.keys(byMac).sort(function(a, b) {
			return byMac[a].name.localeCompare(byMac[b].name);
		}).map(function(mac) {
			var d = byMac[mac];
			return {
				mac: d.mac,
				label: d.name + ' (' + d.ip + ') [' + d.mac + ']'
			};
		});
	},

	applyProfile: function(newEnabled, dlKbps, ulKbps, wifiCap, w5g, w2g, msg) {
		var self = this;
		ui.showModal('QoS Profili Uygulanıyor', [
			E('p', { 'class': 'spinning' }, msg || 'Ayarlar uygulanıyor...')
		]);
		uci.set('econet_qos', 'global', 'enabled', newEnabled);
		if (dlKbps !== null) uci.set('econet_qos', 'global', 'dl_kbps', String(dlKbps));
		if (ulKbps !== null) uci.set('econet_qos', 'global', 'ul_kbps', String(ulKbps));
		if (wifiCap !== null) uci.set('econet_qos', 'global', 'wifi_cap_en', String(wifiCap));
		if (w5g !== null) uci.set('econet_qos', 'global', 'wifi_5g_kbps', String(w5g));
		if (w2g !== null) uci.set('econet_qos', 'global', 'wifi_2g_kbps', String(w2g));
		self._econetQosApplyingProfile = true;
		return uci.save()
			.then(function() { return self.callUciCommit('econet_qos'); })
			.then(function() { return self.callRcInit('econet-qos', 'reload'); })
			.then(function() {
				self._econetQosApplyingProfile = false;
				window.setTimeout(function() {
					ui.hideModal();
					location.reload();
				}, 1200);
			})
			.catch(function(err) {
				self._econetQosApplyingProfile = false;
				ui.hideModal();
				ui.addNotification(null, E('p', 'Hata: ' + (err && err.message ? err.message : err)), 'error');
			});
	},

	render: function(data) {
		var st = this.parseState(data[1]);
		var devices = this.parseDevices(data[2], data[3]);
		var enabled = String(uci.get('econet_qos', 'global', 'enabled') || '0');
		var role = uci.get('econet_qos', 'global', 'role') || 'main';
		var rawVip = uci.get('econet_qos', 'global', 'vip_mac');
		var vipMac = String(Array.isArray(rawVip) ? (rawVip[0] || '') : (rawVip || '')).toLowerCase();
		var isGaming = (enabled === '1');

		var vipText = 'Tanımlı değil (Tüm cihazlar eşit)';
		if (vipMac) {
			var namePart = st.vip_name ? (st.vip_name + ' ') : '';
			var ipPart = st.vip_ip ? ('→ Güncel IP: ' + st.vip_ip) : '(Çevrimdışı / IP bekleniyor)';
			vipText = namePart + '[' + vipMac + '] ' + ipPart;
		}

		var statusRows = [
			E('div', { 'style': 'margin-bottom: 10px;' }, [
				E('strong', {}, 'Aktif Mod: '),
				E('span', {
					'style': isGaming
						? 'display:inline-block;padding:3px 10px;border-radius:4px;background:#1e7e34;color:#fff;font-weight:bold;'
						: 'display:inline-block;padding:3px 10px;border-radius:4px;background:#d97706;color:#fff;font-weight:bold;'
				}, isGaming ? 'OYUN / A+ DÜŞÜK GECİKME (AÇIK)' : 'TAM HIZ İNDİRME (QoS KAPALI)')
			])
		];

		if (role === 'main') {
			statusRows.push(E('div', { 'style': 'margin-bottom: 4px;' },
				'Donanım QDMA: İndirme=' + (st.qdma0_rate === '0' ? 'Sınırsız (Tam Hız)' : (st.qdma0_rate || st.dl_kbps || '-') + ' kbps') +
				' | Yükleme=' + (st.qdma1_rate === '0' ? 'Sınırsız (Tam Hız)' : (st.qdma1_rate || st.ul_kbps || '-') + ' kbps')));
			var wCap = isGaming && (st.wifi_cap_en === '1');
			var wTxt = wCap
				? ('5 GHz=' + ((st.wifi_5g_kbps && st.wifi_5g_kbps !== '0') ? (st.wifi_5g_kbps + ' kbps') : 'Sınırsız') +
				   ' | 2.4 GHz=' + ((st.wifi_2g_kbps && st.wifi_2g_kbps !== '0') ? (st.wifi_2g_kbps + ' kbps') : 'Sınırsız'))
				: 'Sınırsız (Kapalı / Tam Hız)';
			statusRows.push(E('div', { 'style': 'margin-bottom: 4px;' },
				'Ana Modem Wi-Fi Koruması (TBF+fq_codel): ' + wTxt));
			statusRows.push(E('div', { 'style': 'margin-bottom: 4px;' },
				'VIP Oyun Cihazı: ' + vipText));
			statusRows.push(E('div', { 'style': 'margin-bottom: 4px;' },
				'Yükleme Kuyruğu (pppoe-wan/eth1): ' + (st.eth1_qdisc || '-')));
		}
		statusRows.push(E('div', { 'style': 'margin-bottom: 4px;' },
			'Wi-Fi AQL (Low/High us): ' + (st.aql || '-') + ' | Sağlık Bekçisi (econet-guard): ' + (st.guard || '-')));
		statusRows.push(E('div', { 'style': 'color:#666;font-size:12px;margin-bottom:12px;' },
			'Son Güncelleme: ' + (st.updated || '-')));

		var buttons = [];
		if (role === 'main') {
			buttons.push(E('button', {
				'class': 'btn cbi-button-apply',
				'click': ui.createHandlerFn(this, function() {
					return this.applyProfile('1', 70000, 16500, 1, 12000, 8000,
						'Maksimum A+ Oyun profili (Kablo 70/16.5M + Wi-Fi 12/8M) uygulanıyor...');
				})
			}, 'Maksimum A+ Oyun (70/16.5M + Wi-Fi 12M)'));
			buttons.push(E('button', {
				'class': 'btn cbi-button-action',
				'click': ui.createHandlerFn(this, function() {
					return this.applyProfile('1', 74000, 17000, 1, 14000, 10000,
						'Dengeli Oyun & Hız profili (Kablo 74/17M + Wi-Fi 14/10M) uygulanıyor...');
				})
			}, 'Dengeli (74/17M + Wi-Fi 14M)'));
			buttons.push(E('button', {
				'class': 'btn cbi-button-reset',
				'disabled': !isGaming ? true : null,
				'click': ui.createHandlerFn(this, function() {
					return this.applyProfile('0', null, null, null, null, null,
						'Tam Hız / QoS Kapalı moduna geçiliyor (Tüm kablolu ve Wi-Fi sınırları kalkar)...');
				})
			}, 'Tam Hız İndirme (QoS Kapat)'));
		} else {
			buttons.push(E('button', {
				'class': 'btn cbi-button-apply',
				'disabled': isGaming ? true : null,
				'click': ui.createHandlerFn(this, function() {
					return this.applyProfile('1', null, null, null, null, null, 'AP Oyun / Düşük Gecikme AQL modu açılıyor...');
				})
			}, 'Oyun Modunu Aç (Düşük Ping)'));
			buttons.push(E('button', {
				'class': 'btn cbi-button-reset',
				'disabled': !isGaming ? true : null,
				'click': ui.createHandlerFn(this, function() {
					return this.applyProfile('0', null, null, null, null, null, 'AP Tam Hız moduna geçiliyor...');
				})
			}, 'Tam Hız Moduna Geç'));
		}

		var quickCard = E('div', { 'class': 'cbi-section', 'style': 'padding:12px 16px;margin-bottom:16px;' }, [
			E('h3', { 'style': 'margin-top:0;' }, 'Hızlı Mod Profilleri (' + (role === 'main' ? 'Ana Modem' : 'AP Modem') + ')'),
			E('div', {}, statusRows),
			E('div', { 'style': 'display:flex;gap:10px;flex-wrap:wrap;' }, buttons)
		]);

		var m = new form.Map('econet_qos', 'Oyun & Hız QoS Yönetimi',
			'Oyun oynarken kablolu QDMA0/1 AQM ve Wi-Fi korumasını içeren A+ düşük gecikme profilini, büyük dosya indirirken Tam Hız (QoS Kapalı) modunu tek tıkla seçebilirsiniz.');

		var s = m.section(form.NamedSection, 'global', 'econet_qos', 'İnce Ayarlar');
		s.anonymous = true;

		var o = s.option(form.Flag, 'enabled', 'Oyun / A+ Düşük Gecikme Modu',
			'Açık: Oyun, ses ve küçük web paketlerini yüksek önceliğe alır ve donanım AQM ile tampon şişmesini önler. Kapalı: Tüm kablolu ve Wi-Fi hız sınırlarını kaldırır.');
		o.rmempty = false;

		if (role === 'main') {
			o = s.option(form.Value, 'dl_kbps', 'Kablolu İndirme Sınırı (QDMA0, kbps)',
				'Kablolu LAN ve AP çıkışı için indirme tavanı. Wi-Fi koruması açıksa Kablo + 5G Wi-Fi toplamını VDSL hat hızının birkaç Mbps altında tutun (ör. 70000 + 12000 = 82000 kbps).');
			o.datatype = 'range(1000,100000)';
			o.default = '70000';
			o.rmempty = false;

			o = s.option(form.Value, 'ul_kbps', 'Yükleme Hız Sınırı (QDMA1 + CAKE, kbps)',
				'Oyun modu açıkken yükleme tavanı (A+ önerilen: 16500, Dengeli: 17000).');
			o.datatype = 'range(500,50000)';
			o.default = '16500';
			o.rmempty = false;

			o = s.option(form.Flag, 'wifi_cap_en', 'Ana Modem Wi-Fi Koruması (TBF+fq_codel)',
				'Ana modemin kendi Wi-Fi kartı QDMA0 donanım şaperından geçmediği için, Oyun Modu açıkken Wi-Fi üzerinden video/indirme yapan cihazların VDSL hattını taşırmasını önler.');
			o.default = '1';
			o.rmempty = false;

			o = s.option(form.Value, 'wifi_5g_kbps', '5 GHz Wi-Fi İndirme Sınırı (kbps)',
				'Ana modemin 5 GHz (phy1-ap0) indirme tavanı (Önerilen: 12000, Sınırsız için: 0).');
			o.datatype = 'range(0,100000)';
			o.default = '12000';
			o.rmempty = false;
			o.depends('wifi_cap_en', '1');

			o = s.option(form.Value, 'wifi_2g_kbps', '2.4 GHz Wi-Fi İndirme Sınırı (kbps)',
				'Ana modemin 2.4 GHz (phy0-ap0) indirme tavanı (Önerilen: 8000, Sınırsız için: 0).');
			o.datatype = 'range(0,100000)';
			o.default = '8000';
			o.rmempty = false;
			o.depends('wifi_cap_en', '1');

			o = s.option(form.Value, 'vip_mac', 'VIP Oyun Cihazı (MAC + Ad)',
				'Seçilen cihaza özel statik DHCP IP ayrılır; Yok seçilince serbest bırakılır. Tüm UDP oyun/ses akışları (80/443 hariç) süresiz CS5, <=32 KB TCP bağlantıları CS3 önceliği alır.');
			o.datatype = 'macaddr';
			o.optional = true;
			o.value('', 'Yok (Tüm cihazlar eşit)');
			devices.forEach(function(item) {
				o.value(item.mac, item.label);
			});
			if (vipMac && !devices.some(function(d) { return d.mac === vipMac; })) {
				o.value(vipMac, (st.vip_name ? st.vip_name + ' ' : '') + '[' + vipMac + ']');
			}
		}

		var self = this;
		if (self._econetQosAppliedHandler) {
			document.removeEventListener('uci-applied', self._econetQosAppliedHandler);
			self._econetQosAppliedHandler = null;
		}

		return m.render().then(function(formEl) {
			var onApplied = function(ev) {
				if (!formEl || !formEl.isConnected) {
					document.removeEventListener('uci-applied', onApplied);
					if (self._econetQosAppliedHandler === onApplied)
						self._econetQosAppliedHandler = null;
					return;
				}
				if (self._econetQosApplyingProfile)
					return;
				var detail = ev && ev.detail;
				if (Array.isArray(detail) && detail.indexOf('econet_qos') === -1)
					return;
				if (detail && !Array.isArray(detail) && Array.isArray(detail.configs) && detail.configs.indexOf('econet_qos') === -1)
					return;
				Promise.resolve(self.callRcInit('econet-qos', 'reload')).catch(function(err) {
					ui.addNotification(null, E('p', 'QoS yenileme hatası: ' + (err && err.message ? err.message : err)), 'error');
				});
			};
			self._econetQosAppliedHandler = onApplied;
			document.addEventListener('uci-applied', onApplied);
			return E('div', {}, [ quickCard, formEl ]);
		});
	}
});
