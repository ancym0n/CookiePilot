	var MOD_ID = 'cookiepilot';
	var MOD_NAME = 'CookiePilot';
	var MOD_VERSION = '1.0.0';
	var MOD_URL = 'https://ancymon.dev/CookiePilot/';
	var REPO_URL = 'https://github.com/ancym0n/CookiePilot';

	var DEFAULT_CONFIG = {
		enabled: true,
		autoClick: true,
		clickRate: 50,         // 50 = vanilla Game.ClickCookie cap; higher uses overdrive batching
		clickAudio: false,     // mute auto-click sound spam
		autoBuy: true,
		smartSave: true,       // save up for high-ROI upgrades instead of buying worse fillers
		luckyReserve: true,    // keep Lucky/Frenzy bank floor once mid-game starts
		autoGolden: true,
		autoWrath: true,       // smart wrath clicking (avoids ruining active click combos)
		autoReindeer: true,
		autoFortune: true,
		autoWrinklers: true,
		protectShiny: true,
		autoGrimoire: true,
		autoGodzamok: true,    // sell cheap buildings during Click Frenzy / Dragonflight
		autoPantheon: true,
		autoMarket: true,
		autoGarden: true,
		autoLumps: true,
		autoLevelBuildings: true,
		autoDragon: true,
		autoSanta: true,
		autoSeasons: true,
		autoAscend: true,
		firstAscendPrestige: 365,
		nativeRefresh: true,   // decoupled 30 Hz logic + monitor-Hz interpolated render
		adaptiveThrottle: true,
		hudVisible: true,
		hudCollapsed: false
	};

	function cloneConfig(src) {
		var out = {};
		for (var k in DEFAULT_CONFIG) {
			if (Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, k)) {
				out[k] = src && typeof src[k] !== 'undefined' ? src[k] : DEFAULT_CONFIG[k];
			}
		}
		return out;
	}

	function sanitizeConfig(raw) {
		var cfg = cloneConfig(raw);
		cfg.clickRate = Math.max(1, Math.min(500, Math.round(Number(cfg.clickRate) || 50)));
		cfg.firstAscendPrestige = Math.max(1, Math.round(Number(cfg.firstAscendPrestige) || 365));
		return cfg;
	}

	function serializeConfig(cfg) {
		try {
			return JSON.stringify({ v: 1, cfg: cfg });
		} catch (err) {
			return '';
		}
	}

	function deserializeConfig(str) {
		if (!str || typeof str !== 'string') return cloneConfig(DEFAULT_CONFIG);
		try {
			var parsed = JSON.parse(str);
			if (parsed && parsed.cfg) return sanitizeConfig(parsed.cfg);
			return sanitizeConfig(parsed);
		} catch (err) {
			return cloneConfig(DEFAULT_CONFIG);
		}
	}

	function fmtTime(sec) {
		if (!isFinite(sec) || sec <= 0) return 'now';
		if (sec < 60) return Math.ceil(sec) + 's';
		var m = Math.floor(sec / 60);
		var s = Math.floor(sec % 60);
		if (m < 60) return m + 'm ' + (s < 10 ? '0' : '') + s + 's';
		var h = Math.floor(m / 60);
		m = m % 60;
		if (h < 24) return h + 'h ' + m + 'm';
		var d = Math.floor(h / 24);
		return d + 'd ' + (h % 24) + 'h';
	}
