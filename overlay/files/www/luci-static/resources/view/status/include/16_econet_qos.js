'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';
'require ui';

return baseclass.extend({
	title: 'Oyun & Hız QoS Durumu',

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
			L.resolveDefault(fs.read('/var/run/econet_qos.state'), ''),
			L.resolveDefault(fs.read('/sys/kernel/debug/econet_eth_ppe/stats'), '')
		]);
	},

	parseKV: function(raw, sep) {
		var out = {};
		if (typeof raw !== 'string' || !raw) return out;
		raw.split('\n').forEach(function(line) {
			var i = line.indexOf(sep);
			if (i > 0) {
				out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
			}
		});
		return out;
	},

	quickToggle: function(targetEnabled) {
		var self = this;
		return uci.load('econet_qos').then(function() {
			uci.set('econet_qos', 'global', 'enabled', targetEnabled);
			return uci.save();
		}).then(function() {
			return self.callUciCommit('econet_qos');
		}).then(function() {
			return self.callRcInit('econet-qos', 'reload');
		}).then(function() {
			window.setTimeout(function() { location.reload(); }, 700);
		}).catch(function(err) {
			ui.addNotification(null, E('p', 'Mod değiştirilemedi: ' + (err && err.message ? err.message : err)), 'error');
		});
	},

	render: function(data) {
		var st = this.parseKV(data[0], '=');
		var ppe = this.parseKV(data[1], ':');
		var enabled = (st.enabled || '0') === '1';
		var role = st.role || 'main';
		var self = this;

		var table = E('table', { 'class': 'table' });
		var addRow = function(k, vNode) {
			table.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'width': '33%' }, [ k ]),
				E('td', { 'class': 'td left' }, [ vNode ])
			]));
		};

		var badge = E('span', {
			'style': enabled
				? 'display:inline-block;padding:2px 8px;border-radius:4px;background:#1e7e34;color:#fff;font-weight:bold;margin-right:10px;'
				: 'display:inline-block;padding:2px 8px;border-radius:4px;background:#d97706;color:#fff;font-weight:bold;margin-right:10px;'
		}, enabled ? 'OYUN / A+ DÜŞÜK GECİKME' : 'TAM HIZ (QoS KAPALI)');

		var btn = E('button', {
			'class': enabled ? 'btn cbi-button-reset' : 'btn cbi-button-apply',
			'style': 'padding:2px 10px;font-size:12px;',
			'click': ui.createHandlerFn(this, function() {
				return self.quickToggle(enabled ? '0' : '1');
			})
		}, enabled ? 'Tam Hız Moduna Geç' : 'Oyun Modunu Aç');

		addRow('Aktif Mod', E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;' }, [ badge, btn ]));

		if (role === 'main') {
			var dlTxt = st.qdma0_rate === '0' ? 'Sınırsız' : (st.qdma0_rate || st.dl_kbps || '-') + ' kbps';
			var ulTxt = st.qdma1_rate === '0' ? 'Sınırsız' : (st.qdma1_rate || st.ul_kbps || '-') + ' kbps';
			addRow('QDMA Hız Sınırları', 'İndirme: ' + dlTxt + '  |  Yükleme: ' + ulTxt);
			var wCap = enabled && (st.wifi_cap_en === '1');
			var wTxt = wCap
				? ('5 GHz: ' + ((st.wifi_5g_kbps && st.wifi_5g_kbps !== '0') ? (st.wifi_5g_kbps + ' kbps') : 'Sınırsız') +
				   '  |  2.4 GHz: ' + ((st.wifi_2g_kbps && st.wifi_2g_kbps !== '0') ? (st.wifi_2g_kbps + ' kbps') : 'Sınırsız'))
				: 'Sınırsız (Kapalı)';
			addRow('Ana Modem Wi-Fi Koruması', wTxt);
			if (st.vip_mac) {
				var vTxt = (st.vip_name ? st.vip_name + ' ' : '') + '[' + st.vip_mac + '] ' + (st.vip_ip ? ('→ ' + st.vip_ip) : '(IP bekleniyor)');
				addRow('VIP Oyun Cihazı', vTxt);
			}
			if (ppe.tb_used != null)
				addRow('Donanım Hızlandırıcı (PPE)', 'Aktif Tablo: ' + ppe.tb_used + ' / ' + (ppe.foe_entries || '4096') + '  |  Toplam Bind: ' + (ppe.bind_ok || '0'));
		}
		addRow('Wi-Fi AQL & Bekçi', 'AQL: ' + (st.aql || '-') + ' us  |  econet-guard: ' + (st.guard || '-'));
		return table;
	}
});
