'use strict';
'require view';
'require form';
'require fs';
'require rpc';
'require uci';
'require ui';

const callDSLMetrics = rpc.declare({
	object: 'dsl',
	method: 'metrics',
	expect: { '': {} }
});

function formatSnr(val) {
	return (val != null) ? '%.1f dB'.format(val) : '-';
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callDSLMetrics(), {}),
			uci.load('network')
		]);
	},

	render([metrics]) {
		const savedSnr = uci.get('network', 'dsl', 'snr_target');
		const savedNum = savedSnr ? parseInt(savedSnr, 10) : NaN;
		const savedLabel = (!isNaN(savedNum) && savedNum >= 2 && savedNum <= 30)
			? '%d dB (Q9: %d)'.format(savedNum, savedNum * 512)
			: _('Varsayılan (DSLAM)');

		const dsSnr = (metrics && metrics.downstream) ? metrics.downstream.snr : null;
		const usSnr = (metrics && metrics.upstream) ? metrics.upstream.snr : null;

		const rows = [
			[ _('Hat Durumu'), (metrics && metrics.state) || '-' ],
			[ _('Hat Modu'), (metrics && metrics.mode) || '-' ],
			[ _('Anlık İndirme SNR'), formatSnr(dsSnr) ],
			[ _('Anlık Yükleme SNR'), formatSnr(usSnr) ],
			[ _('Kayıtlı Hedef SNR'), savedLabel ]
		];
		const table = E('table', { 'class': 'table' });
		rows.forEach(function(item, i) {
			table.appendChild(E('tr', { 'class': 'tr ' + (i % 2 === 0 ? 'cbi-rowstyle-1' : 'cbi-rowstyle-2') }, [
				E('td', { 'class': 'td left', 'width': '33%' }, [ item[0] ]),
				E('td', { 'class': 'td left' }, [ item[1] ])
			]));
		});
		const statusCard = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('Mevcut Durum') ]),
			table
		]);

		const m = new form.Map('network', _('VDSL2 SNR Ayarları'),
			_('EcoNet EN751221 (VC220-G3u v2) için mutlak hedef downstream SNR marjını (target_snrm, Q9 = dB × 512) ayarlar.'));

		const s = m.section(form.TypedSection, 'dsl', _('Hedef SNR Ayarı'),
			_('Değişikliği önce "Kaydet ve Uygula" ile kaydedin, ardından "Uygula ve yeniden eğit" düğmesi ile DSL servisini yeniden başlatın. Aktif DSL bağlantısı kısa süreli kesilir.'));
		s.anonymous = true;
		s.addremove = false;

		let o = s.option(form.ListValue, 'snr_target', _('Hedef SNR (VDSL2, dB)'),
			_('Mutlak hedef downstream SNR marjı. Eğitim başlamadan önce multimode öncesinde gönderilir.'));
		o.value('', _('Varsayılan (DSLAM)'));
		for (let i = 2; i <= 30; i++)
			o.value(String(i), '%d dB'.format(i));
		o.rmempty = true;

		o = s.option(form.DummyValue, '_offset_note', _('Not (ds_snr_offset)'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			const curOff = uci.get('network', 'dsl', 'ds_snr_offset');
			const extra = (curOff && curOff !== '0')
				? ' ' + _('(Şu an tanımlı değer: %s)').format(curOff)
				: '';
			return _('OpenWrt göreli ofset ayarı (<code>ds_snr_offset</code>) EcoNet VDSL2 üzerinde hedef SNR olarak uygulanmaz; yukarıdaki alanı kullanın.') + extra;
		};

		o = s.option(form.Button, '_apply_dsl_snr', _('DSL Yeniden Eğit'),
			_('Kayıtlı Hedef SNR ayarını uygular (/etc/init.d/ecnt_dsl restart).'));
		o.inputstyle = 'apply';
		o.inputtitle = _('Uygula ve yeniden eğit');
		o.onclick = function() {
			return fs.exec('/etc/init.d/ecnt_dsl', [ 'restart' ]).then(function(res) {
				if (res && res.code === 0)
					ui.addNotification(null, E('p', _('DSL servisi yeniden başlatıldı. Hat yeniden eğitiliyor.')), 'info');
				else
					ui.addNotification(null, E('p', _('DSL servisi yeniden başlatılamadı (kod: %s).').format(res ? res.code : '?')), 'error');
			}).catch(function(e) {
				ui.addNotification(null, E('p', _('Hata: %s').format(e.message || e)), 'error');
			});
		};

		return m.render().then(function(mapEl) {
			return E([], [ statusCard, mapEl ]);
		});
	}
});
