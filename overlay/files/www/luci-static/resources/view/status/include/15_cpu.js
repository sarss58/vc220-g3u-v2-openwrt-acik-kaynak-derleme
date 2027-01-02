'use strict';
'require baseclass';
'require fs';

function progressbar(value) {
	var vn = Math.max(0, Math.min(100, Math.round(value || 0)));
	return E('div', {
		'class': 'cbi-progressbar',
		'title': '%d%%'.format(vn)
	}, E('div', { 'style': 'width:%d%%'.format(vn) }));
}

function parseProcStat(raw) {
	if (typeof raw !== 'string' || !raw) return null;
	var lines = raw.split('\n');
	for (var i = 0; i < lines.length; i++) {
		if (lines[i].indexOf('cpu ') === 0) {
			var parts = lines[i].trim().split(/\s+/);
			if (parts.length < 8) return null;
			var u = parseInt(parts[1], 10) || 0;
			var n = parseInt(parts[2], 10) || 0;
			var s = parseInt(parts[3], 10) || 0;
			var id = parseInt(parts[4], 10) || 0;
			var iow = parseInt(parts[5], 10) || 0;
			var irq = parseInt(parts[6], 10) || 0;
			var sirq = parseInt(parts[7], 10) || 0;
			var st = parseInt(parts[8], 10) || 0;
			var tot = u + n + s + id + iow + irq + sirq + st;
			return { user: u + n, sys: s, idle: id + iow, irq: irq, sirq: sirq, busy: tot - id - iow, total: tot };
		}
	}
	return null;
}

return baseclass.extend({
	title: 'İşlemci (CPU)',

	load: function() {
		return L.resolveDefault(fs.read('/proc/stat'), '').then(function(raw) {
			var cur = parseProcStat(raw);
			if (!cur) return null;
			if (!window._econetCpuPrev) {
				window._econetCpuPrev = cur;
				return new Promise(function(resolve) {
					window.setTimeout(function() {
						L.resolveDefault(fs.read('/proc/stat'), '').then(function(raw2) {
							var cur2 = parseProcStat(raw2);
							var prev = window._econetCpuPrev;
							window._econetCpuPrev = cur2 || prev;
							resolve({ prev: prev, cur: cur2 });
						});
					}, 250);
				});
			}
			var prev = window._econetCpuPrev;
			window._econetCpuPrev = cur;
			return { prev: prev, cur: cur };
		});
	},

	render: function(data) {
		var totPct = 0, sirqPct = 0, usrSysPct = 0;
		if (data && data.prev && data.cur) {
			var dTot = data.cur.total - data.prev.total;
			if (dTot > 0) {
				totPct = ((data.cur.busy - data.prev.busy) * 100) / dTot;
				sirqPct = ((data.cur.sirq - data.prev.sirq + data.cur.irq - data.prev.irq) * 100) / dTot;
				usrSysPct = ((data.cur.user - data.prev.user + data.cur.sys - data.prev.sys) * 100) / dTot;
			}
		}

		var rows = [
			[ 'Toplam CPU Kullanımı', totPct ],
			[ 'Ağ / Kesme Yükü (SoftIRQ)', sirqPct ],
			[ 'Sistem & Uygulamalar', usrSysPct ]
		];

		var table = E('table', { 'class': 'table' });
		rows.forEach(function(r) {
			table.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'width': '33%' }, [ r[0] ]),
				E('td', { 'class': 'td left' }, [ progressbar(r[1]) ])
			]));
		});
		return table;
	}
});
