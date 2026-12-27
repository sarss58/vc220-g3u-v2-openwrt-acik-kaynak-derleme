#!/usr/bin/env ucode
/*
 * TP-Link VC220-G3u v2 (EcoNet EN751221) için OpenWrt ubus `dsl` sağlayıcısı
 * Çekirdek ecnt_dmt_612 modülünün /proc/ecnt_dsl/metrics çıktısını okur ve
 * luci-mod-status (50_dsl.js) ile luci-mod-dsl (stats.js) şemasına dönüştürür.
 */

'use strict';

import { readfile } from 'fs';

const METRICS_PATH = '/proc/ecnt_dsl/metrics';

const MODE_NAMES = {
	'5':  'ANSI T1.413',
	'6':  'ITU G.992.1 (G.DMT)',
	'7':  'ITU G.992.2 (G.Lite)',
	'9':  'ITU G.992.3 (ADSL2)',
	'10': 'ITU G.992.5 (ADSL2+)',
	'11': 'ITU G.993.2 (VDSL2)',
	'12': 'ITU G.993.5 (G.Vectoring)',
	'13': 'ITU G.993.5 (G.Vectoring, G.INP)',
	'14': 'ITU G.993.2 (VDSL2, G.INP)',
	'15': 'ITU G.992.3 (ADSL2, G.INP)',
	'16': 'ITU G.992.5 (ADSL2+, G.INP)'
};

const PROFILE_NAMES = {
	'0': '8a',
	'1': '8b',
	'2': '8c',
	'3': '8d',
	'4': '12a',
	'5': '12b',
	'6': '17a',
	'7': '30a'
};

function parse_metrics() {
	const raw = readfile(METRICS_PATH);
	const out = {};
	if (!raw)
		return null;

	for (let line in split(raw, '\n')) {
		const idx = index(line, ':');
		if (idx <= 0)
			continue;
		const k = trim(substr(line, 0, idx));
		const v = trim(substr(line, idx + 1));
		out[k] = v;
	}
	return out;
}

function to_int(val, fallback) {
	if (val == null)
		return fallback;
	const n = int(val);
	return (n != null) ? n : fallback;
}

function state_label(hex_str) {
	switch (lc(hex_str || '')) {
	case '0x20': return 'Showtime';
	case '0x10': return 'Initializing';
	case '0x08': return 'Handshake';
	case '0x00': return 'Down';
	default:     return 'Down';
	}
}

function empty_spectrum_band() {
	return {
		groupsize: 1,
		groups: 512,
		data: []
	};
}

const methods = {
	metrics: {
		call: function() {
			const m = parse_metrics();
			if (!m || m.initialized != '1') {
				return {
					api_version: 'ecnt-dmt-6.12',
					chipset: 'EcoNet EN751221 (TC3162 DMT)',
					driver_version: 'ecnt_dmt_612',
					up: false,
					state: 'Down',
					uptime: 0,
					downstream: {},
					upstream: {},
					atu_c: {},
					errors: { near: {}, far: {} }
				};
			}

			const up = (lc(m.link_state) == '0x20');
			const state = state_label(m.link_state);
			const profile = PROFILE_NAMES[m.profile_idx];
			let mode_str = MODE_NAMES[m.mode_id];
			if (!mode_str && up && profile)
				mode_str = 'ITU G.993.2 (VDSL2)';
			if (mode_str && profile)
				mode_str = `${mode_str} - Profile ${profile}`;

			let annex_str = null;
			if (m.fw_ver) {
				if (index(m.fw_ver, '_B') >= 0)
					annex_str = 'Annex B';
				else if (index(m.fw_ver, '_A') >= 0)
					annex_str = 'Annex A';
			}

			const rate_ds = to_int(m.rate_ds_kbps, 0) * 1000;
			const rate_us = to_int(m.rate_us_kbps, 0) * 1000;
			const att_ds  = to_int(m.attndr_ds_kbps, 0) * 1000;
			const att_us  = to_int(m.attndr_us_kbps, 0) * 1000;

			const near_fec = to_int(m.near_fec, 0);
			const near_crc = to_int(m.near_crc, 0);
			const near_hec = to_int(m.near_hec, 0);
			const far_fec  = to_int(m.far_fec, 0);
			const far_crc  = to_int(m.far_crc, 0);
			const far_hec  = to_int(m.far_hec, 0);

			const mode_num = to_int(m.mode_id, 0);
			const ginp_on = (to_int(m.ginp_0, 0) > 0 || to_int(m.ginp_2, 0) > 0 ||
					 mode_num == 13 || mode_num == 14 || mode_num == 15 || mode_num == 16);

			const fw_full = m.fw_ver ? (m.hw_ver ? `${m.fw_ver} (${m.hw_ver})` : m.fw_ver) : null;
			const vendor = (up && m.xtuc_vendor && m.xtuc_vendor != 'Unknow' && m.xtuc_vendor != 'Unknown')
				? m.xtuc_vendor : null;
			const bitswap_ds = (m.bitswap_ds == '1') ? true : ((m.bitswap_ds == '0') ? false : null);
			const bitswap_us = (m.bitswap_us == '1') ? true : ((m.bitswap_us == '0') ? false : null);
			const ra_ds = (up && m.ra_mode_ds) ? m.ra_mode_ds : null;
			const inp_ds = (up && m.inp_ds_valid == '1') ? (to_int(m.inp_ds_h, 0) / 100.0) : null;
			const inp_us = (up && m.inp_us_valid == '1') ? (to_int(m.inp_us_h, 0) / 100.0) : null;
			const mgcnt_ok = (up && m.mgcnt_valid == '1');
			const fecs_near = mgcnt_ok ? to_int(m.fecs_near, null) : null;
			const fecs_far  = mgcnt_ok ? to_int(m.fecs_far, null) : null;
			const los_near  = mgcnt_ok ? to_int(m.los_near, null) : null;
			const los_far   = mgcnt_ok ? to_int(m.los_far, null) : null;

			return {
				api_version: 'ecnt-dmt-6.12',
				firmware_version: fw_full,
				chipset: 'EcoNet EN751221 (TC3162 DMT)',
				driver_version: 'ecnt_dmt_612',
				state: state,
				up: up,
				uptime: up ? to_int(m.uptime_s, 0) : 0,
				mode: mode_str || null,
				annex: annex_str,
				power_state: up ? 'L0 - Synchronized' : 'L3 - No power',
				atu_c: {
					vendor: vendor,
					vendor_id: null
				},
				downstream: up ? {
					data_rate: rate_ds,
					attndr: att_ds > 0 ? att_ds : null,
					bitswap: bitswap_ds,
					ra_mode: ra_ds,
					inp: inp_ds,
					snr: to_int(m.snr_ds_tenth_db, 0) / 10.0,
					latn: to_int(m.latn_ds_tenth_db, 0) / 10.0,
					actatp: to_int(m.actatp_ds_tenth_dbm, 0) / 10.0,
					interleave_delay: to_int(m.delay_ds_us, 0),
					retx: ginp_on
				} : {
					data_rate: 0
				},
				upstream: up ? {
					data_rate: rate_us,
					attndr: att_us > 0 ? att_us : null,
					bitswap: bitswap_us,
					inp: inp_us,
					snr: to_int(m.snr_us_tenth_db, 0) / 10.0,
					latn: to_int(m.latn_us_tenth_db, 0) / 10.0,
					actatp: to_int(m.actatp_us_tenth_dbm, 0) / 10.0,
					interleave_delay: to_int(m.delay_us_us, 0),
					retx: ginp_on
				} : {
					data_rate: 0
				},
				errors: {
					near: {
						fecs: fecs_near,
						es: to_int(m.es_ds, 0),
						ses: to_int(m.ses_ds, 0),
						loss: los_near,
						uas: to_int(m.uas_ds, 0),
						cv_c: near_crc,
						fec_c: near_fec,
						hec: near_hec
					},
					far: {
						fecs: fecs_far,
						es: to_int(m.es_us, 0),
						ses: to_int(m.ses_us, 0),
						loss: los_far,
						uas: to_int(m.uas_us, 0),
						cv_c: far_crc,
						fec_c: far_fec,
						hec: far_hec
					}
				}
			};
		}
	},

	statistics: {
		call: function() {
			return {
				snr:  { downstream: empty_spectrum_band(), upstream: empty_spectrum_band() },
				bits: { downstream: empty_spectrum_band(), upstream: empty_spectrum_band() },
				qln:  { downstream: empty_spectrum_band(), upstream: empty_spectrum_band() },
				hlog: { downstream: empty_spectrum_band(), upstream: empty_spectrum_band() },
				pilot_tones: []
			};
		}
	}
};

return { 'dsl': methods };
