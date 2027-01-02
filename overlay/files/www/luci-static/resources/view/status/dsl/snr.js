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
	var n = Number(val);
	return (val != null && val !== '' && isFinite(n)) ? '%.1f dB'.format(n) : '-';
}

function getSavedSnrValue() {
	const val = uci.get('network', 'dsl', 'snr_target');
	if (val != null && val !== '')
		return val;
	const sections = uci.sections('network', 'dsl');
	if (sections && sections.length > 0 && sections[0].snr_target != null)
		return sections[0].snr_target;
	return '';
}

function formatSavedSnrLabel(savedSnr) {
	const raw = (savedSnr != null) ? String(savedSnr).trim() : '';
	const savedNum = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
	return (!isNaN(savedNum) && savedNum >= 2 && savedNum <= 30)
		? '%d dB (Q9: %d)'.format(savedNum, savedNum * 512)
		: _('Varsayılan (DSLAM)');
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load() {
		return Promise.all([
			L.resolveDefault(callDSLMetrics(), {}),
			uci.load('network')
		]);
	},

	render([metrics]) {
		const savedSnrCell = E('td', { 'class': 'td left' }, [
			formatSavedSnrLabel(getSavedSnrValue())
		]);

		const dsSnr = (metrics && metrics.downstream) ? metrics.downstream.snr : null;
		const usSnr = (metrics && metrics.upstream) ? metrics.upstream.snr : null;

		const rows = [
			[ _('Hat Durumu'), (metrics && metrics.state) || '-' ],
			[ _('Hat Modu'), (metrics && metrics.mode) || '-' ],
			[ _('Anlık İndirme SNR'), formatSnr(dsSnr) ],
			[ _('Anlık Yükleme SNR'), formatSnr(usSnr) ],
			[ _('Kayıtlı Hedef SNR'), savedSnrCell ]
		];
		const table = E('table', { 'class': 'table' });
		rows.forEach(function(item, i) {
			const valCell = (item[1] && item[1].nodeType === 1 && item[1].tagName === 'TD')
				? item[1]
				: E('td', { 'class': 'td left' }, [ item[1] ]);
			table.appendChild(E('tr', { 'class': 'tr ' + (i % 2 === 0 ? 'cbi-rowstyle-1' : 'cbi-rowstyle-2') }, [
				E('td', { 'class': 'td left', 'width': '33%' }, [ item[0] ]),
				valCell
			]));
		});
		const statusCard = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('Mevcut Durum') ]),
			table
		]);

		const m = new form.Map('network', _('VDSL2 SNR Ayarları'),
			_('EcoNet EN751221 (VC220-G3u v2) için mutlak hedef downstream SNR marjını (target_snrm, Q9 = dB × 512) ayarlar.'));

		const s = m.section(form.TypedSection, 'dsl', _('Hedef SNR Ayarı'),
			_('Hedef SNR değerini seçip doğrudan "Uygula ve yeniden eğit" düğmesine tıklayın. Bekleyen UCI değişikliği önce kaydedilip uygulanır, ardından DSL servisi yeniden başlatılır. Aktif DSL bağlantısı kısa süreli kesilir.'));
		s.anonymous = true;
		s.addremove = false;

		let o = s.option(form.ListValue, 'snr_target', _('Hedef SNR (VDSL2, dB)'),
			_('Mutlak hedef downstream SNR marjı. Eğitim başlamadan önce multimode öncesinde gönderilir.'));
		o.value('', _('Varsayılan (DSLAM)'));
		for (let i = 2; i <= 30; i++)
			o.value(String(i), '%d dB'.format(i));
		o.rmempty = true;

		o = s.option(form.DummyValue, '_offset_note', _('Not (ds_snr_offset)'));
		o.rawhtml = false;
		o.renderWidget = function() {
			const curOff = uci.get('network', 'dsl', 'ds_snr_offset')
				|| (uci.sections('network', 'dsl')[0] || {}).ds_snr_offset;
			const children = [
				_('OpenWrt göreli ofset ayarı ('),
				E('code', {}, 'ds_snr_offset'),
				_(') EcoNet VDSL2 üzerinde hedef SNR olarak uygulanmaz; yukarıdaki alanı kullanın.')
			];
			if (curOff != null && curOff !== '' && String(curOff) !== '0')
				children.push(' ' + _('(Şu an tanımlı değer: %s)').format(String(curOff)));
			return E('output', {}, children);
		};

		o = s.option(form.Button, '_apply_dsl_snr', _('DSL Yeniden Eğit'),
			_('Seçili Hedef SNR ayarını kaydeder, uygular ve DSL servisini yeniden başlatır (/etc/init.d/ecnt_dsl restart).'));
		o.inputstyle = 'apply';
		o.inputtitle = _('Uygula ve yeniden eğit');
		o.onclick = function() {
			return m.save(null, true)
				.then(function() {
					return uci.apply().catch(function(err) {
						if (err === 5) return;
						throw err;
					});
				})
				.then(function() {
					if (ui.changes && typeof ui.changes.init === 'function')
						return L.resolveDefault(ui.changes.init(), null);
				})
				.then(function() { return fs.exec('/etc/init.d/ecnt_dsl', [ 'restart' ]); })
				.then(function(res) {
					if (res && res.code === 0) {
						uci.unload('network');
						return L.resolveDefault(uci.load('network'), null).then(function() {
							savedSnrCell.textContent = formatSavedSnrLabel(getSavedSnrValue());
							ui.addNotification(null, E('p', _('Hedef SNR ayarı kaydedildi ve DSL servisi yeniden başlatıldı. Hat yeniden eğitiliyor.')), 'info');
						});
					} else {
						ui.addNotification(null, E('p', _('Hedef SNR ayarı kaydedildi ancak DSL servisi yeniden başlatılamadı (kod: %s).').format(res ? res.code : '?')), 'error');
					}
				})
				.catch(function(e) {
					ui.addNotification(null, E('p', _('Hata: %s').format(e && e.message ? e.message : e)), 'error');
				});
		};

		return m.render().then(function(mapEl) {
			return E([], [ statusCard, mapEl ]);
		});
	}
});
