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
	callIwDevices: rpc.declare({
		object: 'iwinfo',
		method: 'devices',
		expect: { devices: [] }
	}),
	callIwScan: rpc.declare({
		object: 'iwinfo',
		method: 'scan',
		params: [ 'device' ],
		expect: { results: [] }
	}),
	callWifiScanExec: rpc.declare({
		object: 'file',
		method: 'exec',
		params: [ 'command', 'params' ],
		nobatch: true
	}),
	callWwanStatus: rpc.declare({
		object: 'network.interface.wwan',
		method: 'status',
		expect: {}
	}),
	callWirelessStatus: rpc.declare({
		object: 'network.wireless',
		method: 'status',
		expect: {}
	}),

	load: function() {
		return Promise.all([
			uci.load('econet_mode'),
			uci.load('network'),
			uci.load('dhcp'),
			uci.load('econet_qos'),
			L.resolveDefault(this.callWwanStatus(), {}),
			L.resolveDefault(this.callWirelessStatus(), {}),
			L.resolveDefault(this.callIwDevices(), [])
		]);
	},

	stripCidr: function(val, fallback) {
		var raw = Array.isArray(val) ? (val.length > 0 ? val[0] : '') : val;
		var s = String((raw != null && raw !== '') ? raw : (fallback || '')).trim();
		var idx = s.indexOf('/');
		return (idx > 0) ? s.slice(0, idx) : s;
	},

	addCidr: function(val, fallback) {
		var raw = Array.isArray(val) ? (val.length > 0 ? val[0] : '') : val;
		var s = String((raw != null && raw !== '') ? raw : (fallback || '')).trim();
		if (!s) return fallback;
		return (s.indexOf('/') === -1) ? (s + '/24') : s;
	},

	validIpv4: function(val) {
		var parts = String(val || '').trim().split('.');
		if (parts.length !== 4) return false;
		for (var i = 0; i < 4; i++) {
			if (!/^\d+$/.test(parts[i])) return false;
			var n = parseInt(parts[i], 10);
			if (n < 0 || n > 255) return false;
		}
		return true;
	},

	sameSubnet24: function(a, b) {
		var pa = this.stripCidr(a, '').split('.');
		var pb = this.stripCidr(b, '').split('.');
		return pa.length === 4 && pb.length === 4 && pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2];
	},

	validCidr4: function(val) {
		var s = String(val || '').trim();
		var idx = s.indexOf('/');
		if (idx === -1) return this.validIpv4(s);
		var ip = s.slice(0, idx);
		var mask = s.slice(idx + 1);
		if (!this.validIpv4(ip) || !/^\d+$/.test(mask)) return false;
		var m = parseInt(mask, 10);
		return m >= 8 && m <= 32;
	},

	getTargetHost: function(mode) {
		if (mode === 'ap')
			return this.stripCidr(uci.get('econet_mode', 'device', 'ap_ip'), '192.168.1.200');
		if (mode === 'repeater')
			return this.stripCidr(uci.get('econet_mode', 'device', 'rep_lan_ip'), '192.168.2.1');
		return this.stripCidr(uci.get('econet_mode', 'device', 'dsl_ip'), '192.168.1.1');
	},

	guessEncryption: function(enc) {
		if (!enc || !enc.enabled)
			return 'none';
		if (Array.isArray(enc.authentication)) {
			if (enc.authentication.indexOf('sae') !== -1 && enc.authentication.indexOf('psk') !== -1)
				return 'sae-mixed';
			if (enc.authentication.indexOf('sae') !== -1)
				return 'sae';
		}
		if (enc.wpa && Array.isArray(enc.wpa)) {
			if (enc.wpa.indexOf(2) !== -1 && enc.wpa.indexOf(1) !== -1)
				return 'psk-mixed';
			if (enc.wpa.indexOf(2) !== -1)
				return 'psk2';
			if (enc.wpa.indexOf(1) !== -1)
				return 'psk';
		}
		return 'psk2';
	},

	encLabel: function(encVal) {
		var map = {
			'psk2': 'WPA2-PSK',
			'psk-mixed': 'WPA/WPA2',
			'sae-mixed': 'WPA2/WPA3',
			'sae': 'WPA3-SAE',
			'psk': 'WPA-PSK',
			'none': 'Şifresiz (Açık)'
		};
		return map[encVal] || encVal;
	},

	findStaIfname: function(wstatus) {
		var radios = [ 'radio1', 'radio0' ];
		for (var r = 0; r < radios.length; r++) {
			var info = wstatus && wstatus[radios[r]];
			if (!info || !Array.isArray(info.interfaces)) continue;
			for (var i = 0; i < info.interfaces.length; i++) {
				var iface = info.interfaces[i];
				if (iface && iface.config && iface.config.mode === 'sta' && iface.ifname)
					return iface.ifname;
			}
		}
		return null;
	},

	collectScanDevices: function(iwDevs, wstatus) {
		var devs = Array.isArray(iwDevs) ? iwDevs : [];
		var chosen = [];
		var pickForPhy = function(radio, prefix) {
			var i;
			if (wstatus && wstatus[radio] && Array.isArray(wstatus[radio].interfaces)) {
				var ifaces = wstatus[radio].interfaces;
				for (i = 0; i < ifaces.length; i++) {
					if (ifaces[i] && ifaces[i].ifname && ifaces[i].config && ifaces[i].config.mode === 'sta')
						return ifaces[i].ifname;
				}
				for (i = 0; i < ifaces.length; i++) {
					if (ifaces[i] && ifaces[i].ifname)
						return ifaces[i].ifname;
				}
			}
			for (i = 0; i < devs.length; i++) {
				if (typeof devs[i] === 'string' && devs[i].indexOf(prefix) === 0)
					return devs[i];
			}
			return null;
		};

		var d5 = pickForPhy('radio1', 'phy1-');
		var d2 = pickForPhy('radio0', 'phy0-');
		if (d5) chosen.push(d5);
		if (d2 && d2 !== d5) chosen.push(d2);
		if (chosen.length === 0 && devs.length > 0) {
			for (var j = 0; j < devs.length; j++) {
				if (typeof devs[j] === 'string' && devs[j]) {
					chosen.push(devs[j]);
					break;
				}
			}
		}
		return chosen;
	},

	ssidByteLen: function(s) {
		var str = String(s || '');
		if (typeof TextEncoder !== 'undefined')
			return new TextEncoder().encode(str).length;
		return unescape(encodeURIComponent(str)).length;
	},

	bandOfChannel: function(ch, freq) {
		var n = parseInt(ch, 10);
		if (!isNaN(n) && n >= 36) return { label: '5 GHz', radio: 'radio1', color: '#7c3aed' };
		var f = parseInt(freq, 10);
		if ((isNaN(n) || n <= 0) && !isNaN(f) && f >= 4900)
			return { label: '5 GHz', radio: 'radio1', color: '#7c3aed' };
		return { label: '2.4 GHz', radio: 'radio0', color: '#0284c7' };
	},

	getEffectiveRepBridgeType: function() {
		if (this._pendingRepOpts && this._pendingRepOpts.rep_bridge_type)
			return this._pendingRepOpts.rep_bridge_type;
		return uci.get('econet_mode', 'device', 'rep_bridge_type') || 'router';
	},

	showSwitchModal: function(targetMode, targetHost, titleOverride) {
		var targetUrl = window.location.protocol + '//' + targetHost + '/cgi-bin/luci/admin/network/econet_mode';
		var repBridgeType = this.getEffectiveRepBridgeType();
		var msg = (targetMode === 'ap')
			? 'Kablolu AP moduna geçiliyor — yönetim adresi: '
			: (targetMode === 'repeater')
				? 'Kablosuz Köprü ayarları uygulanıyor — br-lan korunuyor, kurtarma adresi: '
				: 'DSL Ana Modem moduna geçiliyor — yönetim adresi: ';

		var extraNote = (targetMode === 'repeater' && repBridgeType === 'relay')
			? 'Şeffaf Köprü bağlandığında cihazlarınız ana modemden otomatik IP alır; yönetim adresi ana modem cihaz listesinde görünen IP olur. Bağlanana kadar yukarıdaki kurtarma adresi aktiftir.'
			: 'Ağ arayüzü yenilenirken tarayıcıda "ERR_NETWORK_CHANGED" görünürse birkaç saniye bekleyip yukarıdaki bağlantıya tıklayın.';

		ui.showModal(titleOverride || 'Çalışma Modu Değiştiriliyor', [
			E('p', { 'class': 'spinning' }, msg + targetHost + ' ...'),
			E('p', { 'style': 'margin-top:8px;' }, [
				(targetMode === 'repeater' && repBridgeType === 'relay') ? 'Kurtarma adresi: ' : 'Yeni adres: ',
				E('a', { 'href': targetUrl, 'style': 'font-weight:bold;' }, targetUrl)
			]),
			E('p', { 'style': 'color:#666;font-size:12px;margin-top:6px;margin-bottom:0;' }, extraNote)
		]);
		return targetUrl;
	},

	pollRepeaterAndRedirect: function(recoveryHost, titleOverride) {
		var self = this;
		var repFallbackHost = self.stripCidr(uci.get('econet_mode', 'device', 'rep_lan_ip'), '192.168.2.1');
		var recoveryUrl = window.location.protocol + '//' + recoveryHost + '/cgi-bin/luci/admin/network/econet_mode';
		var repFallbackUrl = window.location.protocol + '//' + repFallbackHost + '/cgi-bin/luci/admin/network/econet_mode';
		var statusEl = E('p', { 'class': 'spinning' }, 'Üst Wi-Fi ağına bağlanılıp yeni yönetim IP adresi alınıyor...');
		var linkBox = E('div', { 'style': 'margin-top:10px;font-size:13px;color:#475569;' }, [
			'Lütfen bekleyin (en fazla ~33 sn). Bağlantı kurulamazsa kurtarma adresi: ',
			E('a', { 'href': recoveryUrl, 'style': 'font-weight:bold;' }, recoveryUrl)
		]);

		var attempts = 0;
		var maxAttempts = 25;
		var timer = null;
		var cdTimer = null;
		var finished = false;

		var stopPolling = function(hideModal) {
			finished = true;
			if (timer !== null) {
				window.clearTimeout(timer);
				timer = null;
			}
			if (cdTimer !== null) {
				window.clearInterval(cdTimer);
				cdTimer = null;
			}
			if (hideModal)
				ui.hideModal();
		};

		var closeBtn = E('button', {
			'type': 'button',
			'class': 'btn',
			'click': function() { stopPolling(true); }
		}, 'Kapat / İptal');

		ui.showModal(titleOverride || 'Kablosuz Köprüye Bağlanılıyor', [
			statusEl,
			linkBox,
			E('div', { 'class': 'right', 'style': 'margin-top:14px;display:flex;justify-content:flex-end;' }, [ closeBtn ])
		]);

		var check = function() {
			if (finished || statusEl.isConnected === false) {
				stopPolling(false);
				return;
			}
			attempts++;
			L.resolveDefault(self.callWwanStatus(), {}).then(function(wwan) {
				if (finished || statusEl.isConnected === false) {
					stopPolling(false);
					return;
				}
				var ip = (wwan && wwan.up && Array.isArray(wwan['ipv4-address']) && wwan['ipv4-address'].length > 0)
					? wwan['ipv4-address'][0].address : null;
				if (ip) {
					finished = true;
					timer = null;
					var newUrl = window.location.protocol + '//' + ip + '/cgi-bin/luci/admin/network/econet_mode';
					statusEl.className = '';
					statusEl.innerHTML = '';
					statusEl.appendChild(E('div', {
						'style': 'background:#dcfce7;border:1px solid #86efac;border-left:4px solid #16a34a;padding:10px 12px;border-radius:4px;color:#14532d;line-height:1.5;'
					}, [
						E('strong', {}, 'Bağlandı! Yeni yönetim adresiniz:'),
						E('br'),
						E('a', { 'href': newUrl, 'style': 'font-size:16px;font-weight:bold;color:#15803d;' }, newUrl)
					]));
					linkBox.innerHTML = '';
					var left = 16;
					var cdText = E('p', { 'style': 'margin:8px 0 0 0;font-size:13px;color:#334155;' },
						'Bilgisayarınız ana modemden yeni IP alırken ' + left + ' sn içinde otomatik yönlendirileceksiniz...');
					linkBox.appendChild(cdText);
					linkBox.appendChild(E('p', { 'style': 'margin:4px 0 0 0;font-size:11px;color:#64748b;' },
						'İsterseniz port yenilemesi bitince yukarıdaki bağlantıya doğrudan tıklayabilirsiniz.'));
					cdTimer = window.setInterval(function() {
						if (statusEl.isConnected === false) {
							stopPolling(false);
							return;
						}
						left--;
						if (left <= 0) {
							stopPolling(false);
							window.location.href = newUrl;
						} else {
							cdText.textContent = 'Bilgisayarınız ana modemden yeni IP alırken ' + left + ' sn içinde otomatik yönlendirileceksiniz...';
						}
					}, 1000);
					return;
				}
				if (attempts >= maxAttempts) {
					stopPolling(false);
					statusEl.className = '';
					statusEl.textContent = 'Üst ağa henüz bağlanılamadı veya geçiş penceresi aşıldı. Şifreyi / sinyal gücünü kontrol etmek için kurtarma adresini açın:';
					linkBox.innerHTML = '';
					linkBox.appendChild(E('p', { 'style': 'margin:8px 0 0 0;' }, [
						E('span', { 'style': 'font-size:12px;color:#475569;' }, 'Yönetim / Kurtarma IP (rep_lan_ip): '),
						E('a', { 'href': repFallbackUrl, 'style': 'font-size:15px;font-weight:bold;' }, repFallbackUrl)
					]));
					if (recoveryUrl !== repFallbackUrl) {
						linkBox.appendChild(E('p', { 'style': 'margin:6px 0 0 0;font-size:12px;color:#475569;' }, [
							'Alternatif adres: ',
							E('a', { 'href': recoveryUrl, 'style': 'font-weight:bold;' }, recoveryUrl)
						]));
					}
					return;
				}
				var nextDelay = (attempts < 10) ? 1000 : 1500;
				timer = window.setTimeout(check, nextDelay);
			});
		};

		// Dar 192.168.1.1 -> 192.168.2.1 gecis penceresini yakalamak icin 1 sn sonra sik yoklamaya basla
		timer = window.setTimeout(check, 1000);
		return timer;
	},

	applyModeWithUci: function(targetMode, titleOverride) {
		var self = this;
		var targetHost = this.getTargetHost(targetMode);
		var savedBridgeType = uci.get('econet_mode', 'device', 'rep_bridge_type') || 'router';
		var wasDhcpOff = (uci.get('dhcp', 'lan', 'ignore') === '1');
		var repBridgeType = this.getEffectiveRepBridgeType();

		if (targetMode === 'repeater' && repBridgeType === 'relay') {
			ui.showModal(titleOverride || 'Kablosuz Köprüye Bağlanılıyor', [
				E('p', { 'class': 'spinning' }, 'Ayarlar kaydediliyor...')
			]);
			uci.set('econet_mode', 'device', 'mode', 'repeater');
			return uci.save()
				.then(function() { return self.callUciCommit('econet_mode'); })
				.then(function() { return self.callRcInit('econet-mode', 'reload'); })
				.then(function() {
					self.pollRepeaterAndRedirect(targetHost, titleOverride);
				})
				.catch(function(err) {
					ui.hideModal();
					ui.addNotification(null, E('p', 'İşlem hatası: ' + (err && err.message ? err.message : err)), 'error');
				});
		}

		var targetUrl = this.showSwitchModal(targetMode, targetHost, titleOverride);

		uci.set('econet_mode', 'device', 'mode', targetMode);
		return uci.save()
			.then(function() { return self.callUciCommit('econet_mode'); })
			.then(function() { return self.callRcInit('econet-mode', 'reload'); })
			.then(function() {
				var waitMs = (targetMode !== 'ap' && (wasDhcpOff || savedBridgeType === 'relay')) ? 12000 : 5500;
				window.setTimeout(function() {
					window.location.href = targetUrl;
				}, waitMs);
			})
			.catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', 'İşlem hatası: ' + (err && err.message ? err.message : err)), 'error');
			});
	},

	confirmApMode: function(apIpHost, onConfirm) {
		ui.showModal('Kablolu AP Modu Uyarısı', [
			E('div', { 'style': 'background:#fef2f2;border:1px solid #fecaca;border-left:4px solid #dc2626;padding:10px 12px;border-radius:4px;margin-bottom:12px;line-height:1.5;' }, [
				E('strong', { 'style': 'color:#991b1b;' }, 'Ana modem kablosu bağlı değilse bu moda geçmeyin!'),
				E('p', { 'style': 'margin:6px 0 0 0;font-size:13px;color:#7f1d1d;' },
					'Kablolu AP modunda DHCP sunucusu kapanır (IP dağıtımını ana modem yapar). Ana modemden bu cihazın LAN portuna Ethernet kablosu bağlı değilse — özellikle yeniden başlatma veya kablo söküp takma sonrası — bilgisayarınız IP alamaz ve arayüze ulaşamazsınız.')
			]),
			E('p', { 'style': 'font-size:13px;color:#334155;margin:0 0 8px 0;' },
				'Yeni yönetim adresi: http://' + apIpHost),
			E('p', { 'style': 'font-size:12px;color:#64748b;margin:0;' },
				'Ana modem olmadan erişmeniz gerekirse bilgisayarınızın Ethernet IPv4 ayarını geçici olarak 192.168.1.50 / 255.255.255.0 yapmanız gerekir.'),
			E('div', { 'class': 'right', 'style': 'margin-top:14px;display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, 'İptal'),
				E('button', {
					'class': 'btn cbi-button-action',
					'style': 'background:#0284c7;border-color:#0284c7;color:#fff;',
					'click': function() {
						ui.hideModal();
						onConfirm();
					}
				}, 'Ana Modem Bağlı, AP Moduna Geç')
			])
		]);
	},

	openConnectModal: function(net, backList) {
		var self = this;
		var encVal = self.guessEncryption(net.encryption);
		var isOpen = (encVal === 'none');
		var band = self.bandOfChannel(net.channel, net.frequency);
		var bridgeType = self.getEffectiveRepBridgeType();
		var bridgeLabel = (bridgeType === 'router') ? 'Router / NAT' : 'Şeffaf Köprü (relayd)';

		var errBox = E('div', {
			'style': 'display:none;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;padding:6px 10px;border-radius:4px;margin-top:10px;font-size:13px;'
		}, '');

		var passInput = E('input', {
			'type': 'password',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:340px;',
			'placeholder': 'Wi-Fi şifresini girin',
			'autocomplete': 'off'
		});

		var toggleBtn = E('button', {
			'type': 'button',
			'class': 'btn',
			'style': 'margin-left:6px;',
			'click': function() {
				var showing = (passInput.type === 'text');
				passInput.type = showing ? 'password' : 'text';
				toggleBtn.textContent = showing ? 'Göster' : 'Gizle';
			}
		}, 'Göster');

		var bssidCheck = E('input', {
			'type': 'checkbox',
			'id': 'econet-rep-lock-bssid'
		});

		var doConnect = function() {
			var keyVal = isOpen ? '' : (passInput.value || '');
			if (!isOpen) {
				if (keyVal.length < 8) {
					errBox.textContent = 'Wi-Fi şifresi en az 8 karakter olmalıdır.';
					errBox.style.display = 'block';
					passInput.focus();
					return;
				}
				if (keyVal.length > 63 && !/^[0-9a-fA-F]{64}$/.test(keyVal)) {
					errBox.textContent = 'Wi-Fi şifresi en fazla 63 karakter (veya tam 64 hex karakter) olabilir.';
					errBox.style.display = 'block';
					passInput.focus();
					return;
				}
			}
			errBox.style.display = 'none';

			if (self._pendingRepOpts) {
				Object.keys(self._pendingRepOpts).forEach(function(k) {
					uci.set('econet_mode', 'device', k, self._pendingRepOpts[k]);
				});
			}
			uci.set('econet_mode', 'device', 'rep_uplink_radio', band.radio);
			uci.set('econet_mode', 'device', 'rep_ssid', net.ssid);
			uci.set('econet_mode', 'device', 'rep_bssid', (bssidCheck.checked && net.bssid) ? net.bssid : '');
			uci.set('econet_mode', 'device', 'rep_encryption', encVal);
			uci.set('econet_mode', 'device', 'rep_key', keyVal);

			return self.applyModeWithUci('repeater', 'Ağa Bağlanılıyor: ' + net.ssid);
		};

		if (!isOpen) {
			passInput.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					doConnect();
				}
			});
		}

		var body = [
			E('div', { 'style': 'background:#f5f3ff;border-left:3px solid #7c3aed;padding:8px 12px;margin-bottom:12px;line-height:1.5;' }, [
				E('div', {}, [
					E('strong', { 'style': 'font-size:15px;' }, net.ssid),
					' ',
					E('span', {
						'style': 'display:inline-block;padding:1px 6px;border-radius:3px;font-size:11px;color:#fff;background:' + band.color + ';vertical-align:middle;'
					}, band.label)
				]),
				E('div', { 'style': 'font-size:12px;color:#444;' },
					'Kanal ' + (net.channel || '-') + '  |  Sinyal: ' + ((typeof net.signal === 'number') ? net.signal : '-') + ' dBm  |  Şifreleme: ' + self.encLabel(encVal) + '  |  Mod: ' + bridgeLabel),
				E('div', { 'style': 'font-size:11px;color:#666;' }, 'BSSID: ' + (net.bssid || '-'))
			])
		];

		if (isOpen) {
			body.push(E('p', { 'style': 'margin:8px 0;' }, 'Bu ağ şifresizdir. Doğrudan bağlanabilirsiniz.'));
		} else {
			body.push(E('div', { 'style': 'margin:10px 0;' }, [
				E('label', { 'style': 'display:block;font-weight:bold;margin-bottom:5px;' }, 'Üst Ağ Şifresi'),
				E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;' }, [ passInput, toggleBtn ])
			]));
		}

		if (net.bssid) {
			body.push(E('label', { 'style': 'display:flex;align-items:center;gap:6px;margin-top:10px;font-size:13px;cursor:pointer;' }, [
				bssidCheck,
				E('span', {}, 'Bu cihaza (BSSID) sabitle — yurt veya çoklu erişim noktası varsa işaretleyin')
			]));
		}

		body.push(E('p', { 'style': 'color:#666;font-size:12px;margin-top:10px;margin-bottom:0;' },
			'Bağlantı kurulana kadar kurtarma DHCP erişiminiz açık tutulur; üst ağa bağlanıldığında ' + bridgeLabel + ' otomatik devreye girer.'));
		body.push(errBox);

		body.push(E('div', { 'class': 'right', 'style': 'margin-top:14px;display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;' }, [
			E('button', {
				'class': 'btn',
				'click': function() {
					if (backList)
						self.renderScanResults(backList, self._lastScanNote);
					else
						self.openScanModal();
				}
			}, '← Listeye Dön'),
			E('button', { 'class': 'btn', 'click': ui.hideModal }, 'İptal'),
			E('button', {
				'class': 'btn cbi-button-apply',
				'style': 'background:#7c3aed;border-color:#7c3aed;color:#fff;',
				'click': doConnect
			}, 'Bağlan')
		]));

		ui.showModal('Üst Wi-Fi Ağına Bağlan', body);
		if (!isOpen)
			window.setTimeout(function() { passInput.focus(); }, 60);
	},

	renderScanResults: function(list, scanNote) {
		var self = this;
		if (typeof scanNote === 'string') self._lastScanNote = scanNote;
		var curSsid = uci.get('econet_mode', 'device', 'rep_ssid') || '';
		var rows = list.slice(0, 30).map(function(net) {
			var encVal = self.guessEncryption(net.encryption);
			var band = self.bandOfChannel(net.channel, net.frequency);
			var isCur = (curSsid && net.ssid === curSsid);
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, [
					E('strong', {}, net.ssid),
					' ',
					E('span', {
						'style': 'display:inline-block;padding:1px 5px;border-radius:3px;font-size:10px;color:#fff;background:' + band.color + ';vertical-align:middle;'
					}, band.label),
					isCur ? E('span', {
						'style': 'display:inline-block;margin-left:4px;padding:1px 5px;border-radius:3px;font-size:10px;color:#166534;background:#dcfce7;vertical-align:middle;'
					}, 'Seçili') : '',
					E('br'),
					E('small', { 'style': 'color:#666;' }, net.bssid || '')
				]),
				E('td', { 'class': 'td left' }, 'K' + (net.channel || '-')),
				E('td', { 'class': 'td left' }, ((typeof net.signal === 'number') ? net.signal : '-') + ' dBm'),
				E('td', { 'class': 'td left' }, self.encLabel(encVal)),
				E('td', { 'class': 'td right' }, [
					E('button', {
						'class': 'btn cbi-button-action',
						'click': function() {
							self.openConnectModal(net, list);
						}
					}, 'Seç')
				])
			]);
		});

		ui.showModal('Bulunan Ağlar (' + list.length + ')', [
			E('p', { 'style': 'margin-top:0;color:#555;font-size:13px;' },
				'En kararlı hız için mümkünse 5 GHz ağını seçin. "Seç" butonuna bastığınızda şifre girip doğrudan bağlanabilirsiniz.'),
			scanNote ? E('div', { 'style': 'margin:-4px 0 8px 0;font-size:11px;color:#64748b;' }, scanNote) : '',
			E('div', { 'style': 'max-height:55vh;overflow-y:auto;' }, [
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th left' }, 'Ağ Adı / Bant / BSSID'),
						E('th', { 'class': 'th left' }, 'Kanal'),
						E('th', { 'class': 'th left' }, 'Sinyal'),
						E('th', { 'class': 'th left' }, 'Şifreleme'),
						E('th', { 'class': 'th right' }, '')
					])
				].concat(rows))
			]),
			E('div', { 'class': 'right', 'style': 'margin-top:12px;display:flex;gap:8px;justify-content:flex-end;' }, [
				E('button', { 'class': 'btn cbi-button-neutral', 'click': function() { self.openScanModal(); } }, 'Yeniden Tara'),
				E('button', { 'class': 'btn', 'click': ui.hideModal }, 'Kapat')
			])
		]);
	},

	showScanEmptyOrError: function(title, msg) {
		var self = this;
		ui.showModal(title, [
			E('p', {}, msg),
			E('div', { 'class': 'right', 'style': 'display:flex;gap:8px;justify-content:flex-end;' }, [
				E('button', { 'class': 'btn cbi-button-neutral', 'click': function() { self.openScanModal(); } }, 'Tekrar Tara'),
				E('button', { 'class': 'btn', 'click': ui.hideModal }, 'Kapat')
			])
		]);
	},

	mergeScanResults: function(allResults) {
		var seen = {};
		var list = [];
		for (var a = 0; a < allResults.length; a++) {
			var arr = Array.isArray(allResults[a]) ? allResults[a] : [];
			for (var i = 0; i < arr.length; i++) {
				var net = arr[i];
				if (!net || typeof net.ssid !== 'string' || !net.ssid) continue;
				var key = (net.bssid || net.ssid) + '|' + (net.channel || '');
				var sig = (typeof net.signal === 'number') ? net.signal : -100;
				if (seen[key]) {
					var ps = (typeof seen[key].signal === 'number') ? seen[key].signal : -100;
					if (sig > ps) seen[key].signal = sig;
					continue;
				}
				seen[key] = net;
				list.push(net);
			}
		}
		list.sort(function(x, y) {
			var sx = (typeof x.signal === 'number') ? x.signal : -100;
			var sy = (typeof y.signal === 'number') ? y.signal : -100;
			return sy - sx;
		});
		return list;
	},

	openScanModal: function() {
		var self = this;
		ui.showModal('Çevredeki Wi-Fi Ağları Taranıyor', [
			E('p', { 'class': 'spinning' }, '2.4 GHz ve 5 GHz ağlar taranıyor, lütfen birkaç saniye bekleyin...')
		]);

		var fallbackReason = '';
		L.resolveDefault(this.callWifiScanExec('/usr/sbin/econet-wifi-scan', []), null).then(function(resExec) {
			var stdout = (resExec && typeof resExec === 'object') ? (resExec.stdout || '') : (resExec || '');
			if (!resExec) fallbackReason = 'exec yanıt vermedi';
			else if (typeof resExec === 'object' && resExec.code !== 0) fallbackReason = 'exec kod=' + resExec.code;
			if (stdout && String(stdout).trim().charAt(0) === '{') {
				try {
					var parsed = JSON.parse(stdout);
					if (parsed && parsed.busy) {
						self.showScanEmptyOrError('Tarama Sürüyor', 'Başka bir Wi-Fi taraması devam ediyor; birkaç saniye sonra tekrar deneyin.');
						return true;
					}
					if (parsed && Array.isArray(parsed.devices) && parsed.devices.length > 0) {
						var listExec = self.mergeScanResults([ parsed.results || [] ]);
						if (listExec.length === 0) {
							self.showScanEmptyOrError('Tarama Sonucu', 'Çevrede görüntülenecek Wi-Fi ağı bulunamadı (' + parsed.devices.join(', ') + ' tarandı). Radyo durumunu kontrol edip tekrar deneyin.');
							return true;
						}
						self.renderScanResults(listExec, 'Taranan arayüzler: ' + parsed.devices.join(', '));
						return true;
					}
					fallbackReason = 'boş devices';
				} catch (e) {
					fallbackReason = 'JSON hatası';
				}
			} else if (!fallbackReason) {
				fallbackReason = 'stdout boş';
			}
			return false;
		}).then(function(handled) {
			if (handled) return;
			return Promise.all([
				L.resolveDefault(self.callIwDevices(), []),
				L.resolveDefault(self.callWirelessStatus(), {})
			]).then(function(res) {
				var scanDevs = self.collectScanDevices(res[0], res[1]);
				if (scanDevs.length === 0) {
					self.showScanEmptyOrError('Tarama Yapılamadı', 'Şu anda açık bir Wi-Fi arayüzü bulunmuyor. Lütfen önce Ağ → Hızlı Wi-Fi Ayarları sayfasından en az bir radyoyu etkinleştirin.');
					return;
				}
				ui.showModal('Çevredeki Wi-Fi Ağları Taranıyor', [
					E('p', { 'class': 'spinning' }, scanDevs.join(', ') + ' üzerinden ağlar taranıyor, lütfen bekleyin...')
				]);
				return Promise.all(scanDevs.map(function(dev) {
					return L.resolveDefault(self.callIwScan(dev), []);
				})).then(function(allResults) {
					var list = self.mergeScanResults(allResults);
					if (list.length === 0) {
						self.showScanEmptyOrError('Tarama Sonucu', 'Çevrede görüntülenecek Wi-Fi ağı bulunamadı. Radyo durumunu kontrol edip tekrar deneyin.');
						return;
					}
					self.renderScanResults(list, 'Yedek tarama (' + scanDevs.join(', ') + (fallbackReason ? ' — ' + fallbackReason : '') + ')');
				});
			});
		}).catch(function(err) {
			self.showScanEmptyOrError('Tarama Hatası', 'Tarama başarısız: ' + (err && err.message ? err.message : err));
		});
	},

	buildField: function(label, control, hint) {
		var children = [ control ];
		if (hint)
			children.push(E('div', { 'style': 'font-size:11px;color:#64748b;margin-top:3px;line-height:1.35;' }, hint));
		return E('div', { 'style': 'margin-bottom:12px;' }, [
			E('label', { 'style': 'display:block;font-weight:600;font-size:13px;margin-bottom:4px;color:#1e293b;' }, label),
			E('div', {}, children)
		]);
	},

	makeSelect: function(options, selectedVal) {
		return E('select', {
			'class': 'cbi-input-select',
			'style': 'width:100%;max-width:340px;'
		}, options.map(function(opt) {
			var attrs = { 'value': opt[0] };
			if (String(opt[0]) === String(selectedVal))
				attrs.selected = 'selected';
			return E('option', attrs, opt[1]);
		}));
	},

	render: function(data) {
		var self = this;
		var wwan = data[4] || {};
		var wstatus = data[5] || {};

		var activeMode = uci.get('econet_mode', 'device', 'mode') || 'dsl';
		if (activeMode !== 'ap' && activeMode !== 'repeater') activeMode = 'dsl';

		var curLanIp = uci.get('network', 'lan', 'ipaddr') || '-';
		if (Array.isArray(curLanIp)) curLanIp = curLanIp.join(', ');
		var curGw = uci.get('network', 'lan', 'gateway') || 'Yok (Ana Modem / Köprü)';
		if (Array.isArray(curGw)) curGw = curGw.join(', ');
		var curDns = uci.get('network', 'lan', 'dns') || 'Otomatik / Yerel';
		if (Array.isArray(curDns)) curDns = curDns.join(', ');
		var dhcpDisabled = uci.get('dhcp', 'lan', 'ignore') === '1';
		var qosRole = uci.get('econet_qos', 'global', 'role') || 'main';

		var dslIpVal = uci.get('econet_mode', 'device', 'dsl_ip') || '192.168.1.1/24';
		var apIpVal = uci.get('econet_mode', 'device', 'ap_ip') || '192.168.1.200/24';
		var apGwVal = uci.get('econet_mode', 'device', 'ap_gateway') || '192.168.1.1';
		var apDnsVal = uci.get('econet_mode', 'device', 'ap_dns') || '192.168.1.1';

		var repBridgeType = uci.get('econet_mode', 'device', 'rep_bridge_type') || 'router';
		var repLanIpVal = uci.get('econet_mode', 'device', 'rep_lan_ip') || '192.168.2.1/24';
		var repSsid = uci.get('econet_mode', 'device', 'rep_ssid') || '';
		var repEnc = uci.get('econet_mode', 'device', 'rep_encryption') || 'psk2';
		var repApSsid = uci.get('econet_mode', 'device', 'rep_ap_ssid') || '';
		var repApEnc = uci.get('econet_mode', 'device', 'rep_ap_encryption') || 'psk2';
		var repApKey = uci.get('econet_mode', 'device', 'rep_ap_key') || '';
		var repDualAp = uci.get('econet_mode', 'device', 'rep_dual_ap') === '1';
		var repDisableRebind = uci.get('econet_mode', 'device', 'rep_disable_rebind') === '1';

		var badgeColor = (activeMode === 'repeater') ? '#7c3aed' : (activeMode === 'ap' ? '#0284c7' : '#15803d');
		var badgeText = (activeMode === 'repeater')
			? ('KABLOSUZ KÖPRÜ (' + (repBridgeType === 'router' ? 'ROUTER / NAT' : 'RELAYD ŞEFFAF') + ')')
			: (activeMode === 'ap' ? 'KABLOLU AP MODU' : 'DSL ANA MODEM MODU');

		var errBox = E('div', {
			'style': 'display:none;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;padding:8px 12px;border-radius:4px;margin-bottom:12px;'
		}, '');
		var showErr = function(msg) {
			errBox.textContent = msg;
			errBox.style.display = 'block';
			errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
		};
		var clearErr = function() { errBox.style.display = 'none'; };

		// --- SEKME 1: DSL ANA MODEM ---
		var dslIpInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:340px;',
			'value': dslIpVal
		});
		var dslPanel = E('div', { 'class': 'cbi-section', 'style': 'padding:16px;border-top:4px solid #15803d;margin-bottom:0;' }, [
			E('h3', { 'style': 'margin-top:0;color:#14532d;' }, 'DSL Ana Modem Ayarları'),
			E('p', { 'style': 'font-size:13px;color:#475569;margin-top:0;' },
				'Cihaz VDSL2/PPPoE ana modem olarak çalışır. DHCP sunucusu açıktır ve bağlı cihazlara otomatik IP dağıtır.'),
			self.buildField('DSL Modu Yönetim / LAN IP (CIDR)', dslIpInput, 'Varsayılan: 192.168.1.1/24'),
			E('div', { 'style': 'margin-top:14px;' }, [
				E('button', {
					'class': 'btn cbi-button-apply',
					'style': 'padding:6px 18px;font-weight:bold;',
					'click': function() {
						clearErr();
						var ip = self.addCidr(dslIpInput.value, '192.168.1.1/24');
						if (!self.validCidr4(ip)) return showErr('Geçerli bir DSL IP/CIDR adresi girin (ör. 192.168.1.1/24).');
						uci.set('econet_mode', 'device', 'dsl_ip', ip);
						return self.applyModeWithUci('dsl');
					}
				}, (activeMode === 'dsl') ? 'DSL Ayarını Kaydet ve Uygula' : 'DSL Ana Modem Moduna Geç')
			])
		]);

		// --- SEKME 2: KABLOLU AP ---
		var apIpInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:340px;',
			'value': apIpVal
		});
		var apGwInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:340px;',
			'value': apGwVal
		});
		var apDnsInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:340px;',
			'value': apDnsVal
		});
		var apPanel = E('div', { 'class': 'cbi-section', 'style': 'padding:16px;border-top:4px solid #0284c7;margin-bottom:0;' }, [
			E('h3', { 'style': 'margin-top:0;color:#0c4a6e;' }, 'Kablolu AP (Erişim Noktası) Ayarları'),
			E('div', { 'style': 'background:#fef3c7;border:1px solid #fde68a;border-left:4px solid #d97706;padding:10px 12px;border-radius:4px;margin-bottom:14px;font-size:13px;line-height:1.45;color:#78350f;' }, [
				E('strong', {}, 'Önemli Uyarı: '),
				'Kablolu AP modunda DHCP kapanır. Ana modemden bu cihazın LAN portuna Ethernet kablosu bağlı değilse (özellikle modem yeniden başlatıldığında veya kablo sökülüp takıldığında) bilgisayarınız IP alamayabilir ve arayüze erişemezsiniz. ',
				E('strong', {}, 'Ana modem bağlantısı yoksa bu moda geçmeyin.')
			]),
			self.buildField('AP Modu IP Adresi (CIDR)', apIpInput, 'Ana modemle çakışmayan sabit IP (varsayılan: 192.168.1.200/24).'),
			self.buildField('AP Ağ Geçidi (Ana Modem IP)', apGwInput, 'Varsayılan: 192.168.1.1'),
			self.buildField('AP DNS Sunucusu', apDnsInput, 'Varsayılan: 192.168.1.1'),
			E('div', { 'style': 'margin-top:14px;' }, [
				E('button', {
					'class': 'btn cbi-button-action',
					'style': 'background:#0284c7;border-color:#0284c7;color:#fff;padding:6px 18px;font-weight:bold;',
					'click': function() {
						clearErr();
						var ip = self.addCidr(apIpInput.value, '192.168.1.200/24');
						var gw = (apGwInput.value || '').trim();
						var dns = (apDnsInput.value || '').trim();
						if (!self.validCidr4(ip)) return showErr('Geçerli bir AP IP/CIDR adresi girin (ör. 192.168.1.200/24).');
						if (!self.validIpv4(gw)) return showErr('Geçerli bir AP Ağ Geçidi IP adresi girin.');
						if (!self.validIpv4(dns)) return showErr('Geçerli bir AP DNS IP adresi girin.');

						var proceed = function() {
							uci.set('econet_mode', 'device', 'ap_ip', ip);
							uci.set('econet_mode', 'device', 'ap_gateway', gw);
							uci.set('econet_mode', 'device', 'ap_dns', dns);
							return self.applyModeWithUci('ap');
						};

						if (activeMode !== 'ap') {
							self.confirmApMode(self.stripCidr(ip, '192.168.1.200'), proceed);
						} else {
							proceed();
						}
					}
				}, (activeMode === 'ap') ? 'AP Ayarlarını Kaydet ve Uygula' : 'Kablolu AP Moduna Geç')
			])
		]);

		// --- SEKME 3: KABLOSUZ KÖPRÜ ---
		var repUp = !!(wwan && wwan.up);
		var wwanIp = (wwan && Array.isArray(wwan['ipv4-address']) && wwan['ipv4-address'].length > 0)
			? wwan['ipv4-address'][0].address : '-';
		var staIf = this.findStaIfname(wstatus) || (wwan && (wwan.l3_device || wwan.device)) || '-';
		var mgmtUrl = null;
		if (activeMode === 'repeater') {
			if (repBridgeType === 'relay' && repUp && wwanIp !== '-')
				mgmtUrl = window.location.protocol + '//' + wwanIp + '/cgi-bin/luci/admin/network/econet_mode';
			else if (repBridgeType === 'router')
				mgmtUrl = window.location.protocol + '//' + self.stripCidr(repLanIpVal, '192.168.2.1') + '/cgi-bin/luci/admin/network/econet_mode';
		}

		var repStatusChildren = [
			E('div', { 'style': 'margin-bottom:4px;word-break:break-word;' }, [
				E('strong', {}, 'Üst Ağ (WWAN): '),
				E('span', { 'style': 'color:' + (repUp ? '#166534' : '#9a3412') + ';font-weight:bold;' },
					repUp ? 'Bağlı' : (activeMode === 'repeater' ? 'Bağlantı bekleniyor' : 'Henüz aktif değil')),
				'  |  Arayüz: ' + staIf +
				'  |  IP: ' + wwanIp +
				'  |  Ağ: ' + (repSsid ? (repSsid + ' (' + self.encLabel(repEnc) + ')') : '(Seçilmedi)')
			])
		];
		if (mgmtUrl) {
			repStatusChildren.push(E('div', { 'style': 'margin-bottom:4px;font-size:13px;' }, [
				E('strong', {}, 'Yönetim Adresi: '),
				E('a', { 'href': mgmtUrl, 'style': 'color:#6d28d9;font-weight:bold;' }, mgmtUrl)
			]));
		}
		repStatusChildren.push(E('p', { 'style': 'margin:4px 0 10px 0;font-size:13px;color:#444;' },
			repUp
				? 'Başka bir üst Wi-Fi ağına geçmek için aşağıdaki butonu kullanarak ağları tarayın ve bağlanın.'
				: 'Üst ağa bağlanmak için aşağıdaki butonu kullanarak çevredeki ağları tarayın ve bağlanın. (Bağlanana kadar kurtarma DHCP açık tutulur.)'));
		var captureRepForm = function() {
			clearErr();
			var ip = self.addCidr(repLanIpInput.value, '192.168.2.1/24');
			if (!self.validCidr4(ip)) {
				showErr('Geçerli bir Yönetim / Kurtarma IP/CIDR adresi girin.');
				return null;
			}
			if (repUp && wwanIp !== '-' && self.sameSubnet24(ip, wwanIp)) {
				showErr((repBridgeSel.value === 'relay' ? 'Şeffaf Köprü (relayd)' : 'Router / NAT') + ' modunda Yönetim / Kurtarma IP\'si üst ağ (' + wwanIp + ') ile aynı /24 bloğunda olamaz. Örnek: 192.168.2.1/24');
				return null;
			}
			if (!repUp) {
				var gwRef = self.stripCidr(uci.get('network', 'lan', 'gateway'), '');
				var lanRef = self.stripCidr(uci.get('network', 'lan', 'ipaddr'), '');
				var refIp = self.validIpv4(gwRef) ? gwRef : (self.validIpv4(lanRef) ? lanRef : '');
				var refLabel = self.validIpv4(gwRef) ? 'mevcut ağ geçidi' : 'mevcut LAN IP';
				if (refIp && self.sameSubnet24(ip, refIp)) {
					ui.addNotification(null, E('p', 'Uyarı: Seçtiğiniz Yönetim / Kurtarma IP (' + ip + '), ' + refLabel + ' (' + refIp + ') ile aynı /24 alt ağ bloğundadır. Üst ağınız da aynı bloktaysa çakışma olmaması için farklı bir blok (ör. 192.168.2.1/24) kullanın.'), 'warning');
				} else if (repBridgeSel.value === 'relay') {
					ui.addNotification(null, E('p', 'Bilgi: Üst ağ henüz bağlı olmadığı için /24 alt ağ çakışması tam doğrulanamıyor. Üst modeminiz 192.168.1.x ise Yönetim IP\'sinin farklı blokta (ör. 192.168.2.1/24) olduğundan emin olun.'), 'info');
				}
			}
			var apSsid = (repApSsidInput.value || '').trim();
			var apEnc = repApEncSel.value;
			var apKey = repApKeyInput.value || '';
			if (apSsid && self.ssidByteLen(apSsid) > 32) {
				showErr('Yerel yayın Wi-Fi adı en fazla 32 bayt olabilir.');
				return null;
			}
			if (apSsid && repDualChk.checked && self.ssidByteLen(apSsid + '_EXT') > 32) {
				showErr('Uplink radyosunda da AP açıldığında "_EXT" ekiyle toplam Wi-Fi adı en fazla 32 bayt olabilir (en çok 28 karakter önerilir).');
				return null;
			}
			if (apSsid && apEnc !== 'none') {
				if (apKey.length < 8) {
					showErr('Yerel yayın şifresi en az 8 karakter olmalıdır.');
					return null;
				}
				if (apKey.length > 63 && !/^[0-9a-fA-F]{64}$/.test(apKey)) {
					showErr('Yerel yayın şifresi en fazla 63 karakter (veya tam 64 hex karakter) olabilir.');
					return null;
				}
			}
			var opts = {
				rep_bridge_type: repBridgeSel.value,
				rep_lan_ip: ip,
				rep_ap_ssid: apSsid,
				rep_ap_encryption: apEnc,
				rep_ap_key: (apEnc === 'none') ? '' : apKey,
				rep_dual_ap: repDualChk.checked ? '1' : '0',
				rep_disable_rebind: repRebindChk.checked ? '1' : '0'
			};
			self._pendingRepOpts = opts;
			return opts;
		};

		repStatusChildren.push(E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, [
			E('button', {
				'class': 'btn cbi-button-action',
				'style': 'background:#7c3aed;border-color:#7c3aed;color:#fff;font-weight:bold;',
				'click': ui.createHandlerFn(this, function() {
					if (!captureRepForm()) return;
					return this.openScanModal();
				})
			}, repUp ? 'Ağ Değiştir (Tara ve Bağlan)' : 'Çevredeki Ağları Tara ve Bağlan'),
			repSsid ? E('button', {
				'type': 'button',
				'class': 'btn',
				'click': function() {
					uci.set('econet_mode', 'device', 'rep_ssid', '');
					uci.set('econet_mode', 'device', 'rep_bssid', '');
					uci.set('econet_mode', 'device', 'rep_key', '');
					return uci.save()
						.then(function() { return self.callUciCommit('econet_mode'); })
						.then(function() {
							if (activeMode === 'repeater')
								return self.callRcInit('econet-mode', 'reload');
						})
						.then(function() {
							if (activeMode === 'repeater' && repBridgeType === 'relay') {
								var recUrl = window.location.protocol + '//' + self.stripCidr(repLanIpVal, '192.168.2.1') + '/cgi-bin/luci/admin/network/econet_mode';
								ui.showModal('Üst Ağ Temizlendi', [
									E('p', { 'class': 'spinning' }, 'Kayıtlı üst Wi-Fi ağı kaldırıldı. Kurtarma adresine yönlendiriliyorsunuz:'),
									E('p', {}, [ E('a', { 'href': recUrl, 'style': 'font-weight:bold;' }, recUrl) ])
								]);
								window.setTimeout(function() { window.location.href = recUrl; }, 5000);
							} else {
								ui.addNotification(null, E('p',
									activeMode === 'repeater'
										? 'Kayıtlı üst Wi-Fi ağı temizlendi ve aktif bağlantı kaldırıldı.'
										: 'Kayıtlı üst Wi-Fi ağı temizlendi.'), 'info');
								window.setTimeout(function() { window.location.reload(); }, activeMode === 'repeater' ? 2500 : 300);
							}
						})
						.catch(function(err) {
							ui.hideModal();
							ui.addNotification(null, E('p', 'İşlem hatası: ' + (err && err.message ? err.message : err)), 'error');
						});
				}
			}, 'Kayıtlı Ağı Temizle') : ''
		]));

		var repBridgeSel = self.makeSelect([
			[ 'router', 'Router / NAT (Önerilen — En Kararlı)' ],
			[ 'relay', 'Şeffaf Köprü (relayd — Aynı IP Bloğu Gereken Ağlar)' ]
		], repBridgeType);
		var repLanIpInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:340px;',
			'value': repLanIpVal
		});
		var repSubnetWarn = E('div', {
			'style': 'display:none;background:#fef3c7;border:1px solid #fde68a;border-left:4px solid #d97706;padding:8px 10px;border-radius:4px;margin-bottom:12px;font-size:12px;line-height:1.45;color:#78350f;'
		}, '');
		var updateRepSubnetWarn = function() {
			var cand = self.addCidr(repLanIpInput.value, '192.168.2.1/24');
			if (!self.validCidr4(cand)) {
				repSubnetWarn.style.display = 'none';
				return;
			}
			if (repUp && wwanIp !== '-') {
				if (self.sameSubnet24(cand, wwanIp)) {
					repSubnetWarn.textContent = 'Alt ağ çakışması: Yönetim / Kurtarma IP (' + cand + ') aktif üst ağ (' + wwanIp + ') ile aynı /24 bloğunda! Farklı bir blok (ör. 192.168.2.1/24) girin.';
					repSubnetWarn.style.display = 'block';
				} else {
					repSubnetWarn.style.display = 'none';
				}
				return;
			}
			var gwRef = self.stripCidr(uci.get('network', 'lan', 'gateway'), '');
			var lanRef = self.stripCidr(uci.get('network', 'lan', 'ipaddr'), '');
			var refIp = self.validIpv4(gwRef) ? gwRef : (self.validIpv4(lanRef) ? lanRef : '');
			var refLabel = self.validIpv4(gwRef) ? 'mevcut ağ geçidi' : 'mevcut LAN IP';
			if (refIp && self.sameSubnet24(cand, refIp)) {
				repSubnetWarn.textContent = 'Alt ağ çakışma uyarısı: ' + cand + ' adresi ' + refLabel + ' (' + refIp + ') ile aynı /24 bloğunda. Üst ağınız da bu bloktaysa çakışma olmaması için farklı bir blok (ör. 192.168.2.1/24) kullanın.';
				repSubnetWarn.style.display = 'block';
			} else if (repBridgeSel.value === 'relay') {
				repSubnetWarn.textContent = 'Üst ağ henüz bağlı olmadığı için /24 çakışma kontrolü geçici olarak ' + (refIp ? (refLabel + ' (' + refIp + ')') : 'bilinmeyen üst ağ') + ' üzerinden yapılıyor. Üst ağınızla farklı blokta (ör. 192.168.2.1/24) kalın.';
				repSubnetWarn.style.display = 'block';
			} else {
				repSubnetWarn.style.display = 'none';
			}
		};
		repLanIpInput.addEventListener('input', updateRepSubnetWarn);
		repBridgeSel.addEventListener('change', updateRepSubnetWarn);
		updateRepSubnetWarn();
		var repApSsidInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%;max-width:340px;',
			'value': repApSsid,
			'placeholder': 'Boş bırakılırsa mevcut Wi-Fi korunur'
		});
		var repApEncSel = self.makeSelect([
			[ 'psk2', 'WPA2-PSK' ],
			[ 'psk-mixed', 'WPA/WPA2 Karışık' ],
			[ 'sae-mixed', 'WPA2/WPA3 Karışık' ],
			[ 'none', 'Şifresiz (Açık)' ]
		], repApEnc);
		var repApKeyInput = E('input', {
			'type': 'password',
			'class': 'cbi-input-text',
			'style': 'flex:1;min-width:160px;max-width:260px;',
			'value': repApKey,
			'placeholder': 'En az 8 karakter'
		});
		var repToggleKey = E('button', {
			'type': 'button',
			'class': 'btn',
			'click': function() {
				var showing = (repApKeyInput.type === 'text');
				repApKeyInput.type = showing ? 'password' : 'text';
				repToggleKey.textContent = showing ? 'Göster' : 'Gizle';
			}
		}, 'Göster');
		var repKeyRow = E('div', { 'style': repApEncSel.value === 'none' ? 'display:none;margin-bottom:12px;' : 'margin-bottom:12px;' }, [
			E('label', { 'style': 'display:block;font-weight:600;font-size:13px;margin-bottom:4px;color:#1e293b;' }, 'Yerel Yayın Şifresi'),
			E('div', { 'style': 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;' }, [ repApKeyInput, repToggleKey ])
		]);
		repApEncSel.addEventListener('change', function() {
			repKeyRow.style.display = (repApEncSel.value === 'none') ? 'none' : '';
		});

		var repDualChk = E('input', { 'type': 'checkbox', 'style': 'width:15px;height:15px;vertical-align:middle;' });
		repDualChk.checked = repDualAp;
		var repRebindChk = E('input', { 'type': 'checkbox', 'style': 'width:15px;height:15px;vertical-align:middle;' });
		repRebindChk.checked = repDisableRebind;

		var repPanel = E('div', { 'class': 'cbi-section', 'style': 'padding:16px;border-top:4px solid #7c3aed;margin-bottom:0;' }, [
			E('h3', { 'style': 'margin-top:0;color:#4c1d95;' }, 'Kablosuz Köprü (Wi-Fi Tekrarlayıcı) Ayarları'),
			E('div', { 'style': 'padding:12px 14px;background:#f5f3ff;border:1px solid #ddd6fe;border-left:4px solid #7c3aed;border-radius:4px;margin-bottom:14px;' }, repStatusChildren),
			self.buildField('Köprü Alt Modu', repBridgeSel, 'Router / NAT en kararlı moddur (ayrı alt ağ, DHCP ve NAT; yurt/otel/giriş ekranı uyumlu). Üst modemle aynı IP bloğu gerekiyorsa Şeffaf Köprü (relayd) seçin.'),
			self.buildField('Yönetim / Kurtarma IP (CIDR)', repLanIpInput, 'Üst modemle çakışmaması için farklı /24 bloğu kullanın (varsayılan: 192.168.2.1/24).'),
			repSubnetWarn,
			self.buildField('Yerel Yayın Wi-Fi Adı (İsteğe Bağlı)', repApSsidInput, 'Doldurursanız bu modemin yayını otomatik oluşturulur. Boş bırakılırsa mevcut Kablosuz ayarlarınız korunur.'),
			self.buildField('Yerel Yayın Şifrelemesi', repApEncSel),
			repKeyRow,
			E('label', { 'style': 'display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:13px;cursor:pointer;' }, [
				repDualChk, E('span', {}, 'Uplink radyosunda da AP aç (Önerilmez: üst ağ koparsa bu AP de düşer)')
			]),
			E('label', { 'style': 'display:flex;align-items:center;gap:8px;margin-bottom:14px;font-size:13px;cursor:pointer;' }, [
				repRebindChk, E('span', {}, 'Rebind korumasını kapat (Captive portal / yurt giriş ekranları için)')
			]),
			E('button', {
				'class': 'btn cbi-button-apply',
				'style': 'background:#7c3aed;border-color:#7c3aed;color:#fff;padding:6px 18px;font-weight:bold;',
				'click': function() {
					var opts = captureRepForm();
					if (!opts) return;
					Object.keys(opts).forEach(function(k) {
						uci.set('econet_mode', 'device', k, opts[k]);
					});

					if (activeMode !== 'repeater' && !repSsid) {
						return uci.save()
							.then(function() { return self.callUciCommit('econet_mode'); })
							.then(function() { return self.openScanModal(); })
							.catch(function(err) {
								ui.hideModal();
								ui.addNotification(null, E('p', 'İşlem hatası: ' + (err && err.message ? err.message : err)), 'error');
							});
					}
					return self.applyModeWithUci('repeater');
				}
			}, (activeMode === 'repeater') ? 'Köprü Ayarlarını Kaydet ve Uygula' : 'Kaydet ve Kablosuz Köprüye Geç')
		]);

		// --- SEKME GEÇİŞ YÖNETİMİ ---
		var panels = { dsl: dslPanel, ap: apPanel, repeater: repPanel };
		var tabBtns = {};
		var tabMeta = [
			{ id: 'dsl', label: 'DSL Ana Modem', color: '#15803d', bg: '#dcfce7', text: '#14532d' },
			{ id: 'ap', label: 'Kablolu AP', color: '#0284c7', bg: '#e0f2fe', text: '#0c4a6e' },
			{ id: 'repeater', label: 'Kablosuz Köprü', color: '#7c3aed', bg: '#ede9fe', text: '#4c1d95' }
		];

		var selectTab = function(tabId) {
			clearErr();
			tabMeta.forEach(function(m) {
				var isSel = (m.id === tabId);
				panels[m.id].style.display = isSel ? 'block' : 'none';
				var btn = tabBtns[m.id];
				if (isSel) {
					btn.style.background = m.color;
					btn.style.borderColor = m.color;
					btn.style.color = '#fff';
					btn.style.fontWeight = 'bold';
				} else {
					btn.style.background = '#fff';
					btn.style.borderColor = m.color;
					btn.style.color = m.text;
					btn.style.fontWeight = '600';
				}
			});
		};

		var tabRow = E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;' }, tabMeta.map(function(m) {
			var b = E('button', {
				'type': 'button',
				'class': 'btn',
				'style': 'padding:7px 16px;border-width:2px;',
				'click': function() { selectTab(m.id); }
			}, m.label + (activeMode === m.id ? ' (Aktif)' : ''));
			tabBtns[m.id] = b;
			return b;
		}));

		selectTab(activeMode);

		var headerCard = E('div', { 'class': 'cbi-section', 'style': 'padding:14px 16px;margin-bottom:14px;' }, [
			E('h2', { 'style': 'margin:0 0 8px 0;' }, 'Çalışma Modu Seçimi'),
			E('div', { 'style': 'margin-bottom:6px;' }, [
				E('strong', {}, 'Mevcut Çalışma Modu: '),
				E('span', {
					'style': 'display:inline-block;padding:3px 10px;border-radius:4px;background:' + badgeColor + ';color:#fff;font-weight:bold;font-size:12px;'
				}, badgeText)
			]),
			E('div', { 'style': 'font-size:13px;color:#334155;line-height:1.5;word-break:break-word;' },
				'Aktif LAN IP: ' + curLanIp + '  |  Ağ Geçidi: ' + curGw + '  |  DNS: ' + curDns),
			E('div', { 'style': 'font-size:13px;color:#334155;line-height:1.5;word-break:break-word;' },
				'DHCP: ' + (dhcpDisabled ? 'Kapalı (Üst modem dağıtır)' : 'Açık (Bu cihaz dağıtır)') +
				'  |  QoS Rolü: ' + (qosRole === 'ap' ? 'AP/Köprü (Hafif AQL/BQL)' : 'Ana Modem (QDMA + CAKE + PPE)')),
			tabRow,
			E('p', { 'style': 'color:#64748b;font-size:12px;margin:10px 0 0 0;' },
				'Ayarlarını görmek ve değiştirmek için yukarıdan bir mod sekmesine tıklayın. Her mod geçişinde LAN1–3 ve WAN portlarının br-lan köprüsü otomatik korunur.')
		]);

		return E('div', {}, [ headerCard, errBox, dslPanel, apPanel, repPanel ]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
