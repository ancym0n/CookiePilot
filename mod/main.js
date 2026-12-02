/*
 * CookiePilot - Autonomous autopilot mod for Cookie Clicker
 * Author: ancymon (https://ancymon.dev)
 * Source: https://github.com/ancym0n/CookiePilot
 * License: GPL-3.0-only
 */
(function () {
	'use strict';
	// --- config ---
	var MOD_ID = 'cookiepilot';
	var MOD_NAME = 'CookiePilot';
	var MOD_VERSION = '1.1.0';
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

	// --- perf ---
	var PerfEngine = (function () {
		var LOGIC_HZ = 30;
		var STEP_MS = 1000 / LOGIC_HZ;
		var MAX_CATCHUP = 8;

		var active = false;
		var rafId = 0;
		var bgTimer = 0;
		var origLoop = null;
		var origTextParticlesUpdate = null;
		var origNotesDraw = null;
		var origDrawBuildings = null;

		var lastNow = 0;
		var lastRafAt = 0;
		var accumulator = 0;
		var prevCookiesd = 0;
		var prevBigCookieSize = 1;

		var frameCount = 0;
		var fpsWindowStart = 0;
		var measuredFps = 0;
		var avgFrameMs = 16.6;
		var detectedHz = 60;
		var lastRenderAt = 0;
		var logicStepsThisFrame = 0;
		var throttleLevel = 0;

		var onFrameCallback = null;
		var onLogicCallback = null;

		function safeCall(fn, arg) {
			if (!fn) return;
			try {
				fn(arg);
			} catch (err) {
				// Keep the main loop and clicker alive if a subsystem or another mod throws
			}
		}

		function keepAwake() {
			if (Pilot.config.enabled) {
				Game.lastActivity = Game.time || Date.now();
				Game.delayTimeouts = 0;
				if (Game.timedout) {
					Game.timedout = 0;
				}
			}
		}

		function stepLogic() {
			keepAwake();
			if (Game.timedout) return;

			prevCookiesd = Game.cookiesd;
			prevBigCookieSize = Game.BigCookieSize;

			Game.catchupLogic = 0;
			try {
				Game.Logic();
			} catch (err) {
				// Never let a transient error in a third-party hook halt the loop
			}
			Game.time = Date.now();
			Game.loopT++;
			logicStepsThisFrame++;

			if (origTextParticlesUpdate && !Game.OnAscend) {
				try { origTextParticlesUpdate.call(Game); } catch (err) {}
			}
			if (origNotesDraw) {
				try { origNotesDraw.call(Game); } catch (err) {}
			}

			safeCall(onLogicCallback);
		}

		function renderInterpolated(now, alpha) {
			if (!Game.visible || Game.timedout) return;

			var renderStart = performance.now();
			var savedT = Game.T;
			var savedCookiesd = Game.cookiesd;
			var savedSize = Game.BigCookieSize;
			var savedDrawT = Game.drawT;
			var savedAnimate = Game.prefs.animate;
			var cursorObj = Game.Objects && Game.Objects['Cursor'];
			var savedCursorAmt = cursorObj ? cursorObj.amount : 0;

			Game.T = savedT + alpha;
			if (prevCookiesd > 0 && savedCookiesd >= prevCookiesd) {
				Game.cookiesd = prevCookiesd + (savedCookiesd - prevCookiesd) * alpha;
			}
			if (prevBigCookieSize > 0) {
				Game.BigCookieSize = prevBigCookieSize + (savedSize - prevBigCookieSize) * alpha;
			}

			// Gate heavy DOM store passes and building canvas strips to 30 Hz logic frames
			var allowSlowDom = logicStepsThisFrame > 0;
			if (!allowSlowDom && savedDrawT % 5 === 0) {
				Game.drawT = savedDrawT + 1;
			}

			// Building strips only advance on 30 Hz ticks; skipping redundant 144Hz redraws saves major CPU/GPU
			if (!allowSlowDom || throttleLevel >= 2) {
				Game.prefs.animate = 0;
			}

			// Cull off-screen cursor rings (> 250 cursors render outside #sectionLeft) strictly during Draw
			if (cursorObj && savedCursorAmt > 250) {
				cursorObj.amount = 250;
			}

			try {
				Game.Draw();
			} catch (err) {
				// Restore interpolated globals cleanly even if a draw hook fails
			} finally {
				if (cursorObj) cursorObj.amount = savedCursorAmt;
				Game.T = savedT;
				Game.cookiesd = savedCookiesd;
				Game.BigCookieSize = savedSize;
				Game.prefs.animate = savedAnimate;
				Game.drawT = allowSlowDom ? (savedDrawT + 1) : savedDrawT;
			}

			var frameMs = performance.now() - renderStart;
			avgFrameMs = avgFrameMs * 0.88 + frameMs * 0.12;

			if (lastRenderAt > 0) {
				var dt = now - lastRenderAt;
				if (dt > 1 && dt < 250) {
					detectedHz = detectedHz * 0.94 + (1000 / dt) * 0.06;
				}
			}
			lastRenderAt = now;

			frameCount++;
			if (now - fpsWindowStart >= 500) {
				measuredFps = Math.round((frameCount * 1000) / Math.max(1, now - fpsWindowStart));
				frameCount = 0;
				fpsWindowStart = now;

				var budgetMs = 1000 / Math.max(30, Math.min(360, detectedHz));
				if (Pilot.config.adaptiveThrottle) {
					if (avgFrameMs > budgetMs * 0.72) {
						throttleLevel = Math.min(2, throttleLevel + 1);
					} else if (avgFrameMs < budgetMs * 0.38 && throttleLevel > 0) {
						throttleLevel--;
					}
				} else {
					throttleLevel = 0;
				}
			}
		}

		function tick(now) {
			if (!active) return;
			rafId = window.requestAnimationFrame(tick);
			lastRafAt = now;

			if (!lastNow) {
				lastNow = now;
				fpsWindowStart = now;
			}

			var dt = now - lastNow;
			lastNow = now;
			if (dt < 0) dt = 0;
			if (dt > 1000) dt = STEP_MS;

			accumulator += dt;
			logicStepsThisFrame = 0;

			if (Game.fps !== LOGIC_HZ) Game.fps = LOGIC_HZ;

			var steps = 0;
			while (accumulator >= STEP_MS && steps < MAX_CATCHUP) {
				accumulator -= STEP_MS;
				stepLogic();
				steps++;
			}
			if (steps >= MAX_CATCHUP && accumulator > STEP_MS * 2) {
				accumulator = 0;
			}

			// Always run clicker & HUD even if logic hit an exception
			safeCall(onFrameCallback, now);

			var alpha = Math.max(0, Math.min(0.999, accumulator / STEP_MS));
			renderInterpolated(now, alpha);
		}

		// Watchdog fallback: if rAF stalls (minimized, occluded, or moved to another Wayland workspace
		// where document.visibilityState stays "visible"), keep logic and clicking running at full speed.
		function backgroundTick() {
			if (!active) return;
			var now = performance.now();
			if (lastRafAt > 0 && (now - lastRafAt) < 120) return;
			if (!rafId) rafId = window.requestAnimationFrame(tick);

			keepAwake();
			if (Game.timedout) return;

			if (!lastNow) lastNow = now;
			var dt = now - lastNow;
			lastNow = now;
			if (dt < 0) dt = 0;
			if (dt > 3000) dt = 3000;

			accumulator += dt;
			logicStepsThisFrame = 0;
			var steps = 0;
			while (accumulator >= STEP_MS && steps < 20) {
				accumulator -= STEP_MS;
				stepLogic();
				steps++;
			}
			safeCall(onFrameCallback, now);
		}

		function start(hooks) {
			onFrameCallback = hooks && hooks.onFrame ? hooks.onFrame : null;
			onLogicCallback = hooks && hooks.onLogic ? hooks.onLogic : null;
			if (active) return;

			if (!origLoop) origLoop = Game.Loop;
			if (!origTextParticlesUpdate) origTextParticlesUpdate = Game.textParticlesUpdate;
			if (!origNotesDraw) origNotesDraw = Game.NotesDraw;
			if (!origDrawBuildings) origDrawBuildings = Game.DrawBuildings;

			Game.Loop = function () {};
			Game.textParticlesUpdate = function () {};
			Game.NotesDraw = function () {};

			Game.fps = LOGIC_HZ;
			prevCookiesd = Game.cookiesd || 0;
			prevBigCookieSize = Game.BigCookieSize || 1;
			lastNow = 0;
			lastRafAt = 0;
			lastRenderAt = 0;
			accumulator = 0;
			frameCount = 0;
			throttleLevel = 0;
			active = true;

			rafId = window.requestAnimationFrame(tick);
			bgTimer = window.setInterval(backgroundTick, 50);
		}

		function stop() {
			if (!active) return;
			active = false;
			if (rafId) {
				window.cancelAnimationFrame(rafId);
				rafId = 0;
			}
			if (bgTimer) {
				window.clearInterval(bgTimer);
				bgTimer = 0;
			}
			if (origTextParticlesUpdate) Game.textParticlesUpdate = origTextParticlesUpdate;
			if (origNotesDraw) Game.NotesDraw = origNotesDraw;
			if (origLoop) {
				Game.Loop = origLoop;
				Game.time = Date.now();
				Game.accumulatedDelay = 0;
				window.setTimeout(Game.Loop, STEP_MS);
			}
		}

		function getStats() {
			return {
				active: active,
				fps: active ? measuredFps : Math.round(Game.fps || 30),
				targetHz: Math.round(detectedHz),
				frameMs: Math.round(avgFrameMs * 10) / 10,
				throttleLevel: throttleLevel
			};
		}

		return {
			start: start,
			stop: stop,
			getStats: getStats,
			isActive: function () { return active; }
		};
	})();

	// --- clicker ---
	var Clicker = (function () {
		var clickDebt = 0;
		var lastTickAt = 0;
		var lastVisualAt = 0;
		var lastSoundAt = 0;
		var windowClicks = 0;
		var windowStart = 0;
		var liveCps = 0;
		var watchdogId = 0;

		function canClickNow() {
			if (!Pilot.config.enabled || !Pilot.config.autoClick) return false;
			if (Game.OnAscend || Game.AscendTimer > 0 || Game.ReincarnateTimer > 0) return false;
			if (Game.T < 3) return false;
			return true;
		}

		function performQuietClick(allowVisual, allowSound) {
			var savedParticles = Game.prefs.particles;
			var savedNumbers = Game.prefs.numbers;
			var savedPlaySound = Game.playCookieClickSound;

			if (!allowVisual) {
				Game.prefs.particles = 0;
				Game.prefs.numbers = 0;
			}
			if (!allowSound) {
				Game.playCookieClickSound = function () {};
			}

			var beforeClicks = Game.cookieClicks;
			try {
				Game.ClickCookie();
			} finally {
				Game.prefs.particles = savedParticles;
				Game.prefs.numbers = savedNumbers;
				Game.playCookieClickSound = savedPlaySound;
			}
			return Game.cookieClicks > beforeClicks;
		}

		function pulseCookieBounce() {
			if (Game.BigCookieState === 0) {
				Game.BigCookieSize = Math.max(0.95, Game.BigCookieSize - 0.015);
			}
		}

		function recordClicks(count, now) {
			windowClicks += count;
			if (!windowStart) windowStart = now;
			if (now - windowStart >= 500) {
				liveCps = Math.round((windowClicks * 1000) / Math.max(1, now - windowStart));
				windowClicks = 0;
				windowStart = now;
			}
		}

		function step(nowMs) {
			var now = nowMs || performance.now();
			if (!canClickNow()) {
				lastTickAt = now;
				clickDebt = 0;
				recordClicks(0, now);
				return;
			}

			var targetRate = Pilot.config.clickRate;
			var dtSec = lastTickAt > 0 ? Math.min(0.25, Math.max(0, (now - lastTickAt) / 1000)) : 0.016;
			lastTickAt = now;

			clickDebt = Math.min(120, clickDebt + targetRate * dtSec);
			var batch = Math.floor(clickDebt);
			var executed = 0;

			if (batch > 0) {
				clickDebt -= batch;
				var showVisualOnce = (now - lastVisualAt) >= 85 && PerfEngine.getStats().throttleLevel < 2;
				var playSndOnce = Pilot.config.clickAudio && (now - lastSoundAt) >= 120;
				var wallNow = Date.now();

				if (targetRate <= 50 || batch === 1) {
					// Vanilla-cap path: every click runs directly through Game.ClickCookie
					for (var i = 0; i < batch; i++) {
						Game.lastClick = 0;
						if (performQuietClick(showVisualOnce && i === 0, playSndOnce && i === 0)) {
							executed++;
						}
					}
				} else {
					// Overdrive batching: fire first click through full Game.ClickCookie (hooks, Uncanny clicker,
					// Shimmering veil, visuals) and fold remaining clicks cleanly through Game.Earn for zero stutter.
					Game.lastClick = 0;
					if (performQuietClick(showVisualOnce, playSndOnce)) {
						executed = 1;
						var extra = batch - 1;
						if (extra > 0) {
							var perClick = Game.computedMouseCps || 0;
							if (perClick > 0) {
								var extraCookies = perClick * extra;
								Game.Earn(extraCookies);
								Game.handmadeCookies += extraCookies;
							}
							Game.cookieClicks += extra;
							Game.clicksThisSession += extra;
							Game.lastClick = wallNow;
							executed += extra;
						}
					}
				}

				if (showVisualOnce && executed > 0) {
					lastVisualAt = now;
					pulseCookieBounce();
				}
				if (playSndOnce && executed > 0) lastSoundAt = now;
			}

			recordClicks(executed, now);
		}

		// Independent safety timer ensures clicking never halts even if rAF or another mod pauses
		function startWatchdog() {
			if (watchdogId) return;
			watchdogId = window.setInterval(function () {
				var now = performance.now();
				if (lastTickAt === 0 || (now - lastTickAt) >= 90) {
					try { step(now); } catch (err) {}
				}
			}, 60);
		}

		function getEffectiveClickRate() {
			if (!Pilot.config.enabled || !Pilot.config.autoClick) return 0;
			return liveCps > 5 ? liveCps : Pilot.config.clickRate;
		}

		function getStats() {
			return {
				cps: liveCps,
				target: Pilot.config.clickRate
			};
		}

		return {
			startWatchdog: startWatchdog,
			step: step,
			getEffectiveClickRate: getEffectiveClickRate,
			getStats: getStats
		};
	})();

	// --- economy ---
	var Economy = (function () {
		// Upgrades excluded from the generic ROI buyer
		var IGNORED_UPGRADES = {
			'Chocolate egg': true,          // Held for pre-ascension Earth Shatterer cashout
			'Elder Covenant': true,         // Permanent -5% CpS penalty; use Elder Pledge instead
			'Revoke Elder Covenant': true,
			'Golden switch [off]': true,
			'Golden switch [on]': true,
			'Shimmering veil [off]': true,
			'Shimmering veil [on]': true,
			'Sugar frenzy': true,
			'Milk selector': true,
			'Background selector': true,
			'Golden cookie sound selector': true,
			'Jukebox': true,
			'Festive biscuit': true,
			'Ghostly biscuit': true,
			'Lovesick biscuit': true,
			'Fool\'s biscuit': true,
			'Bunny biscuit': true,
			'Elder Pledge': true            // Managed explicitly by Grandmapocalypse policy
		};

		// Indirect/unlock upgrades valued via equivalent income multiplier
		var STRATEGIC_MULTIPLIERS = {
			'Lucky day': 0.55,
			'Serendipity': 0.65,
			'Get lucky': 1.25,
			'A crumbly egg': 1.5,
			'A festive hat': 1.2,
			'Bingo center/Research facility': 0.85,
			'One mind': 0.45,
			'Communal brainsweep': 0.35,
			'Elder Pact': 0.35,
			'Sacrificial rolling pins': 0.3,
			'Omelette': 0.4,
			'Faberge egg': 0.25,
			'Wrinklerspawn': 0.35,
			'Golden goose egg': 0.45,
			'Santa\'s bottomless bag': 0.2,
			'Santa\'s helpers': 0.3,
			'Ho ho ho-flavored frosting': 0.2,
			'Season savings': 0.25,
			'Toy workshop': 0.25,
			'Reindeer baking grounds': 0.25,
			'Weighted sleighs': 0.2,
			'Santa\'s milk and cookies': 0.35,
			'Santa\'s dominion': 0.7,
			'Dragon fang': 0.15,
			'Dragon claw': 0.15,
			'Dragon teddy bear': 0.15,
			'Fortune #102': 0.25,
			'Fortune #104': 0.2
		};

		var ACHIEVEMENT_THRESHOLDS = [1, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 900, 1000];

		// Cached exact delta-income per item, refreshed incrementally (<= 2 dry-runs/tick) so frames never spike
		var exactCache = {};
		var probeCursor = 0;
		var lastBaseRawCps = 0;
		var lastBaseMouseCps = 0;
		var lastGlobalMult = 1;
		var lastBaseProbeAt = 0;

		var planCache = {
			best: null,
			candidates: [],
			baseIncome: 0,
			bankFloor: 0
		};

		function isIgnoredUpgrade(up) {
			if (!up || up.bought) return true;
			if (up.pool === 'toggle' || up.pool === 'debug' || up.pool === 'prestige') return true;
			if (IGNORED_UPGRADES[up.name]) return true;
			return false;
		}

		// Run one or a few dry-run CalculateGains probes safely without leaking achievements or rawHigh
		function withDryRunSandbox(fn) {
			var savedWin = Game.Win;
			var savedBuffs = Game.buffs;
			var savedCookiesPs = Game.cookiesPs;
			var savedRaw = Game.cookiesPsRaw;
			var savedRawHigh = Game.cookiesPsRawHighest;
			var savedUnbuffed = Game.unbuffedCps;
			var savedGlobalMult = Game.globalCpsMult;
			var savedMouse = Game.computedMouseCps;
			var savedRecalc = Game.recalculateGains;
			var savedMilk = Game.milkProgress;

			var storedCps = [];
			var storedTotal = [];
			for (var i = 0; i < Game.ObjectsById.length; i++) {
				storedCps[i] = Game.ObjectsById[i].storedCps;
				storedTotal[i] = Game.ObjectsById[i].storedTotalCps;
			}

			var clickRate = Clicker.getEffectiveClickRate();
			Game.Win = function () {};
			Game.buffs = {};

			function evalCurrent() {
				Game.CalculateGains();
				var cps = Game.cookiesPsRaw || 0;
				var mouse = Game.computedMouseCps || 0;
				return { cps: cps, mouse: mouse, total: cps + mouse * clickRate };
			}

			try {
				return fn(evalCurrent);
			} finally {
				Game.Win = savedWin;
				Game.buffs = savedBuffs;
				Game.cookiesPs = savedCookiesPs;
				Game.cookiesPsRaw = savedRaw;
				Game.cookiesPsRawHighest = savedRawHigh;
				Game.unbuffedCps = savedUnbuffed;
				Game.globalCpsMult = savedGlobalMult;
				Game.computedMouseCps = savedMouse;
				Game.recalculateGains = savedRecalc;
				Game.milkProgress = savedMilk;
				for (var j = 0; j < Game.ObjectsById.length; j++) {
					Game.ObjectsById[j].storedCps = storedCps[j];
					Game.ObjectsById[j].storedTotalCps = storedTotal[j];
				}
			}
		}

		function refreshBaseRates(force) {
			var now = performance.now();
			var hasBuffs = false;
			for (var k in Game.buffs) { hasBuffs = true; break; }

			if (!hasBuffs) {
				lastBaseRawCps = Game.cookiesPsRaw || 0;
				lastBaseMouseCps = Game.computedMouseCps || 0;
				var bSum = (Game.buildingCps || 0) + (Game.Has('"egg"') ? 9 : 0);
				lastGlobalMult = bSum > 0 ? (lastBaseRawCps / bSum) : 1;
				lastBaseProbeAt = now;
				return;
			}

			// While buffs are active, measure exact unbuffed mouseCps at most once every 2s
			lastBaseRawCps = Game.cookiesPsRaw || 0;
			var bSum2 = (Game.buildingCps || 0) + (Game.Has('"egg"') ? 9 : 0);
			lastGlobalMult = bSum2 > 0 ? (lastBaseRawCps / bSum2) : 1;
			if (force || now - lastBaseProbeAt > 2000 || lastBaseMouseCps <= 0) {
				withDryRunSandbox(function (evalCurrent) {
					var cur = evalCurrent();
					lastBaseRawCps = cur.cps;
					lastBaseMouseCps = cur.mouse;
				});
				lastBaseProbeAt = now;
			}
		}

		// Time-sliced exact simulator: probes at most `budget` items per logic tick (< 1.5 ms)
		// so exact synergy/kitten/cursor deltas stay fresh without ever causing a frame spike.
		function probeIncremental(maxProbes) {
			var queue = [];
			for (var i = 0; i < Game.ObjectsById.length; i++) {
				if (!Game.ObjectsById[i].locked) queue.push({ kind: 'b', ref: Game.ObjectsById[i], key: 'b:' + i });
			}
			for (var u = 0; u < Game.UpgradesInStore.length; u++) {
				var up = Game.UpgradesInStore[u];
				if (!isIgnoredUpgrade(up)) queue.push({ kind: 'u', ref: up, key: 'u:' + up.id });
			}
			if (queue.length === 0) return;

			var now = performance.now();
			var toProbe = [];
			// Prioritize uncached items first so brand-new upgrades get exact values immediately
			for (var p = 0; p < queue.length && toProbe.length < maxProbes; p++) {
				var idx = (probeCursor + p) % queue.length;
				var item = queue[idx];
				var cached = exactCache[item.key];
				if (!cached || now - cached.at > 4500) {
					toProbe.push(item);
				}
			}
			probeCursor = (probeCursor + maxProbes) % queue.length;
			if (toProbe.length === 0) return;

			withDryRunSandbox(function (evalCurrent) {
				var base = evalCurrent();
				lastBaseRawCps = base.cps;
				lastBaseMouseCps = base.mouse;

				for (var t = 0; t < toProbe.length; t++) {
					var entry = toProbe[t];
					var after;
					if (entry.kind === 'b') {
						entry.ref.amount += 1;
						Game.BuildingsOwned += 1;
						after = evalCurrent();
						entry.ref.amount -= 1;
						Game.BuildingsOwned -= 1;
					} else {
						var prev = entry.ref.bought;
						entry.ref.bought = 1;
						after = evalCurrent();
						entry.ref.bought = prev;
					}
					exactCache[entry.key] = {
						deltaCps: Math.max(0, after.cps - base.cps),
						deltaMouse: Math.max(0, after.mouse - base.mouse),
						at: now
					};
				}
			});
		}

		// Instant O(1) analytical estimate used before an item is probed or right after a burst purchase
		function estimateBuildingDelta(b, clickRate) {
			var cached = exactCache['b:' + b.id];
			if (cached) {
				return cached.deltaCps + cached.deltaMouse * clickRate;
			}
			var direct = (b.storedCps || 0) * lastGlobalMult;
			// Cursor also boosts mouse clicks via Thousand Fingers; approximate cleanly until probed
			if (b.id === 0 && direct <= 0) direct = 0.1 * lastGlobalMult;
			return direct;
		}

		function estimateUpgradeDelta(up, baseCps, baseTotal, clickRate) {
			var cached = exactCache['u:' + up.id];
			var delta = cached ? (cached.deltaCps + cached.deltaMouse * clickRate) : 0;

			if (!cached) {
				// Fast analytical fallback on the exact frame a new upgrade unlocks
				if (up.buildingTie && up.buildingTie.storedTotalCps > 0) {
					delta = up.buildingTie.storedTotalCps * lastGlobalMult;
				} else if (up.kitten) {
					delta = baseCps * Math.max(0.1, Game.milkProgress * 0.15);
				} else if (up.pool === 'cookie') {
					var pwr = typeof up.power === 'function' ? up.power(up) : (up.power || 2);
					delta = baseCps * (pwr * 0.01);
				} else if (/mouse|finger|plastic|iron|titanium|adamantium|unobtainium|eludium|wishalloy|fantasteel|nevercrack|armythril|technobsidian|plasmarble|miraculite|aetherice|omniplast/i.test(up.name)) {
					delta = (lastBaseMouseCps * 0.5 + baseCps * 0.01) * clickRate;
				}
			}

			var stratMult = STRATEGIC_MULTIPLIERS[up.name];
			if (stratMult) {
				delta = Math.max(delta, baseTotal * stratMult);
			} else if (up.pool === 'tech') {
				delta = Math.max(delta, baseTotal * 0.25);
			} else if (delta <= 0 && up.pool === 'cookie') {
				delta = baseCps * 0.02;
			}

			return delta;
		}

		function computeBankFloor(rawCps) {
			if (!Pilot.config.luckyReserve) return 0;
			if (rawCps < 5000) return 0;
			if (Game.Has('Get lucky') && Game.cookies >= rawCps * 12000) {
				return rawCps * 42000;
			}
			if (Game.goldenClicks >= 3 && Game.cookies >= rawCps * 2500) {
				return rawCps * 6000;
			}
			return 0;
		}

		function getMilestoneBonus(building) {
			var nextAmt = building.amount + 1;
			for (var i = 0; i < ACHIEVEMENT_THRESHOLDS.length; i++) {
				if (nextAmt === ACHIEVEMENT_THRESHOLDS[i]) {
					return Game.Has('Kitten helpers') ? 0.04 : 0.015;
				}
			}
			return 0;
		}

		function buildPlan() {
			refreshBaseRates(false);
			var clickRate = Clicker.getEffectiveClickRate();
			var baseCps = lastBaseRawCps;
			var baseTotal = Math.max(0.1, baseCps + lastBaseMouseCps * clickRate);
			var bankFloor = computeBankFloor(baseCps);
			var spendable = Math.max(0, Game.cookies - bankFloor);

			var candidates = [];

			for (var i = 0; i < Game.ObjectsById.length; i++) {
				var b = Game.ObjectsById[i];
				if (b.locked) continue;
				var price = b.getPrice();
				if (!isFinite(price) || price <= 0) continue;

				var delta = estimateBuildingDelta(b, clickRate);
				var milestone = getMilestoneBonus(b);
				if (milestone > 0) delta += baseCps * milestone;
				if (delta <= 0) continue;

				var payback = price / delta;
				var rawWait = Math.max(0, price - Game.cookies) / baseTotal;
				var resWait = Math.max(0, price - spendable) / baseTotal;
				// Allow spending reserve for items that boost income significantly (>= 3% jump) or pay back quickly
				var bypassReserve = payback < 480 || (delta / baseTotal) >= 0.03;
				var effWait = bypassReserve ? rawWait : resWait;

				candidates.push({
					kind: 'building',
					id: b.id,
					name: b.name,
					ref: b,
					price: price,
					delta: delta,
					payback: payback,
					wait: effWait,
					score: effWait + payback,
					useReserve: bypassReserve
				});
			}

			for (var u = 0; u < Game.UpgradesInStore.length; u++) {
				var up = Game.UpgradesInStore[u];
				if (isIgnoredUpgrade(up)) continue;
				var uPrice = up.getPrice();
				if (!isFinite(uPrice) || uPrice <= 0) continue;

				var uDelta = estimateUpgradeDelta(up, baseCps, baseTotal, clickRate);
				if (uDelta <= 0) continue;

				var uPayback = uPrice / uDelta;
				var uRawWait = Math.max(0, uPrice - Game.cookies) / baseTotal;
				var uResWait = Math.max(0, uPrice - spendable) / baseTotal;
				var uBypassReserve = uPayback < 600 || (uDelta / baseTotal) >= 0.025 || !!STRATEGIC_MULTIPLIERS[up.name];
				var uEffWait = uBypassReserve ? uRawWait : uResWait;

				candidates.push({
					kind: 'upgrade',
					id: up.id,
					name: up.name,
					ref: up,
					price: uPrice,
					delta: uDelta,
					payback: uPayback,
					wait: uEffWait,
					score: uEffWait + uPayback,
					useReserve: uBypassReserve
				});
			}

			candidates.sort(function (a, b) {
				return a.score - b.score;
			});

			planCache.candidates = candidates;
			planCache.best = candidates.length > 0 ? candidates[0] : null;
			planCache.baseIncome = baseTotal;
			planCache.bankFloor = bankFloor;
			return planCache;
		}

		// Pick the smartest currently affordable item to buy while saving for `best`
		function pickSmartSecondary(plan) {
			var best = plan.best;
			if (!best) return null;

			var income = Math.max(0.1, plan.baseIncome);
			var targetBank = best.useReserve ? Game.cookies : Math.max(0, Game.cookies - plan.bankFloor);
			var timeToBestNow = Math.max(0, best.price - targetBank) / income;
			if (timeToBestNow <= 0) return best;

			for (var i = 1; i < plan.candidates.length; i++) {
				var c = plan.candidates[i];
				var avail = c.useReserve ? Game.cookies : Math.max(0, Game.cookies - plan.bankFloor);
				if (c.price > avail) continue;

				// 1. Strictly shortens ETA to `best`
				var newIncome = income + c.delta;
				var timeWithFiller = Math.max(0, best.price - (avail - c.price)) / newIncome;
				if (timeWithFiller < timeToBestNow) return c;

				// 2. Cheap permanent upgrade (<= 15% of target price) — snap up instantly without stalling `best`
				if (c.kind === 'upgrade' && c.price <= best.price * 0.15) return c;

				// 3. Very cheap building (<= 3% of target price) with competitive payback (or long wait for `best`)
				if (c.kind === 'building' && c.price <= best.price * 0.03 && c.payback <= best.payback * 3.5) return c;

				// 4. Do not stall all purchases for > 2 minutes when strong affordable items are waiting
				if (timeToBestNow > 120 && c.payback <= best.payback * 2.2) return c;
			}
			return null;
		}

		function handleGrandmapocalypsePledge() {
			if (Game.elderWrath < 3) return false;
			if (Game.season === 'halloween') return false;

			var pledge = Game.Upgrades['Elder Pledge'];
			if (!pledge || pledge.bought || !Game.HasUnlocked('Elder Pledge')) return false;
			var price = pledge.getPrice();
			if (price <= Game.cookies && price < Math.max(1, Game.cookiesPsRaw * 120)) {
				if (Game.Has('Get lucky') || Game.Objects['Wizard tower'].level >= 1) {
					pledge.buy(1);
					return true;
				}
			}
			return false;
		}

		// Buy a building in smart bulk (x100 / x10 / x1) when multiples are easily affordable and still cheap
		function executeBuildingPurchase(item, avail, nextCompetitorPrice) {
			var b = item.ref;
			var qty = 1;
			var maxSpend = nextCompetitorPrice > 0 ? Math.min(avail, nextCompetitorPrice * 0.25) : avail * 0.4;

			if (b.getSumPrice(100) <= maxSpend) qty = 100;
			else if (b.getSumPrice(10) <= maxSpend) qty = 10;

			if (Game.cookies < b.getSumPrice(qty)) qty = 1;
			if (Game.cookies < b.getPrice()) return false;

			var prevMode = Game.buyMode;
			var prevBulk = Game.buyBulk;
			Game.buyMode = 1;
			Game.buyBulk = qty;
			var beforeAmt = b.amount;
			try {
				b.buy(qty);
			} finally {
				Game.buyMode = prevMode;
				Game.buyBulk = prevBulk;
			}
			return b.amount > beforeAmt;
		}

		function executePurchase(item, avail, bestPrice) {
			if (!item || !item.ref) return false;
			if (item.kind === 'upgrade') {
				if (item.ref.bought || !item.ref.canBuy()) return false;
				var ok = item.ref.buy(1);
				if (ok) {
					delete exactCache['u:' + item.id];
					return true;
				}
				return false;
			}
			if (item.kind === 'building') {
				return executeBuildingPurchase(item, avail, bestPrice);
			}
			return false;
		}

		function step() {
			if (!Pilot.config.enabled || !Pilot.config.autoBuy) return;
			if (Game.OnAscend || Game.AscendTimer > 0 || Game.ReincarnateTimer > 0) return;

			// Refresh 2 exact probes per tick (< 1.5 ms) so synergies & kittens stay 100% accurate with zero lag
			probeIncremental(2);

			var boughtAny = handleGrandmapocalypsePledge();
			var burstStart = performance.now();

			// Instant burst loop: snaps up every optimal affordable item immediately within a 4 ms frame budget
			for (var n = 0; n < 40; n++) {
				if (n > 0 && (performance.now() - burstStart) > 4.0) break;

				var plan = buildPlan();
				if (!plan.best) break;

				var avail = plan.best.useReserve
					? Game.cookies
					: Math.max(0, Game.cookies - plan.bankFloor);

				var chosen = null;
				var chosenAvail = avail;

				if (plan.best.price <= avail) {
					chosen = plan.best;
				} else if (!Pilot.config.smartSave) {
					for (var i = 1; i < plan.candidates.length; i++) {
						var c = plan.candidates[i];
						var cAvail = c.useReserve ? Game.cookies : Math.max(0, Game.cookies - plan.bankFloor);
						if (c.price <= cAvail) {
							chosen = c;
							chosenAvail = cAvail;
							break;
						}
					}
				} else {
					chosen = pickSmartSecondary(plan);
					if (chosen) {
						chosenAvail = chosen.useReserve ? Game.cookies : Math.max(0, Game.cookies - plan.bankFloor);
					}
				}

				if (!chosen) break;

				var purchased = executePurchase(chosen, chosenAvail, plan.best.price);
				if (!purchased) break;
				boughtAny = true;

				// After buying an upgrade, recalculate gains once immediately so follow-up buys use updated CpS
				if (chosen.kind === 'upgrade') {
					Game.CalculateGains();
					invalidate();
				}
			}

			if (boughtAny) {
				Game.recalculateGains = 1;
				buildPlan();
			}
		}

		function getNextTarget() {
			if (!planCache.best) return null;
			var best = planCache.best;
			var income = Math.max(0.1, planCache.baseIncome);
			var avail = best.useReserve ? Game.cookies : Math.max(0, Game.cookies - planCache.bankFloor);
			var eta = Math.max(0, best.price - avail) / income;
			return {
				name: best.name,
				kind: best.kind,
				price: best.price,
				payback: best.payback,
				eta: eta
			};
		}

		function invalidate() {
			exactCache = {};
			probeCursor = 0;
		}

		return {
			step: step,
			evaluateCandidates: buildPlan,
			getNextTarget: getNextTarget,
			invalidate: invalidate
		};
	})();

	// --- shimmers ---
	var Shimmers = (function () {
		var lastWrinklerPopAt = 0;

		function hasActiveClickCombo() {
			return !!(
				Game.hasBuff('Click frenzy') ||
				Game.hasBuff('Dragonflight') ||
				Game.hasBuff('Cursed finger') ||
				Game.hasBuff('Elder frenzy')
			);
		}

		function hasActiveCpsBuff() {
			if (Game.hasBuff('Frenzy') || Game.hasBuff('Dragon Harvest')) return true;
			for (var k in Game.buffs) {
				var b = Game.buffs[k];
				if (b && b.multCpS && b.multCpS > 1.5) return true;
			}
			return false;
		}

		function popShimmers() {
			if (!Game.shimmers || Game.shimmers.length === 0) return;
			// Copy references first because popping mutates Game.shimmers
			var list = Game.shimmers.slice();
			for (var i = 0; i < list.length; i++) {
				var sh = list[i];
				if (!sh || sh.life <= 0) continue;

				if (sh.type === 'reindeer') {
					if (Pilot.config.autoReindeer) sh.pop();
					continue;
				}

				if (sh.type === 'golden') {
					// Always collect cookie storm drops immediately
					if (sh.force === 'cookie storm drop') {
						if (Pilot.config.autoGolden) sh.pop();
						continue;
					}

					if (sh.wrath) {
						if (!Pilot.config.autoWrath) continue;
						// Avoid risking Clot/Ruin while a big click combo is already active
						if (hasActiveClickCombo()) continue;
						sh.pop();
					} else {
						if (Pilot.config.autoGolden) sh.pop();
					}
				}
			}
		}

		function popFortuneTicker() {
			if (!Pilot.config.autoFortune) return;
			if (Game.TickerEffect && Game.TickerEffect.type === 'fortune') {
				if (Game.tickerL) {
					Game.tickerL.click();
				}
			}
		}

		function needsSeasonalWrinklerDrops() {
			if (Game.season === 'halloween') {
				var spooky = [
					'Skull cookies', 'Ghost cookies', 'Bat cookies', 'Slime cookies',
					'Pumpkin cookies', 'Eyeball cookies', 'Spider cookies'
				];
				for (var i = 0; i < spooky.length; i++) {
					if (!Game.HasUnlocked(spooky[i])) return true;
				}
			}
			if (Game.season === 'easter' && Game.easterEggs) {
				for (var j = 0; j < Game.easterEggs.length; j++) {
					if (!Game.HasUnlocked(Game.easterEggs[j])) return true;
				}
			}
			return false;
		}

		function getWrinklerReturnMultiplier() {
			var mult = 1.1;
			if (Game.Has('Sacrilegious corruption')) mult *= 1.05;
			if (Game.Has('Wrinklerspawn')) mult *= 1.05;
			if (Game.hasGod) {
				var lvl = Game.hasGod('scorn');
				if (lvl === 1) mult *= 1.15;
				else if (lvl === 2) mult *= 1.1;
				else if (lvl === 3) mult *= 1.05;
			}
			mult *= 1 + Game.auraMult('Dragon Guts') * 0.2;
			return mult;
		}

		function popAllWrinklers(includeShiny) {
			var popped = 0;
			for (var i = 0; i < Game.wrinklers.length; i++) {
				var w = Game.wrinklers[i];
				if (w.phase <= 0) continue;
				if (w.type === 1 && !includeShiny) continue;
				w.hp = 0;
				popped++;
			}
			return popped;
		}

		function manageWrinklers() {
			if (!Pilot.config.autoWrinklers) return;
			var now = Date.now();
			if (now - lastWrinklerPopAt < 5000) return;

			var maxSlots = Game.getWrinklersMax ? Game.getWrinklersMax() : 10;
			var feeding = [];
			var totalPotential = 0;
			var mult = getWrinklerReturnMultiplier();

			for (var i = 0; i < Game.wrinklers.length; i++) {
				var w = Game.wrinklers[i];
				if (w.phase === 2) {
					feeding.push(w);
					if (w.type !== 1 || !Pilot.config.protectShiny) {
						totalPotential += w.sucked * mult * (w.type === 1 ? 3 : 1);
					}
				}
			}

			if (feeding.length === 0) return;

			// Farm Halloween/Easter drops by popping any non-shiny wrinkler immediately
			if (needsSeasonalWrinklerDrops()) {
				for (var s = 0; s < feeding.length; s++) {
					if (feeding[s].type === 1 && Pilot.config.protectShiny) continue;
					feeding[s].hp = 0;
					lastWrinklerPopAt = now;
					return;
				}
			}

			// Harvest wrinklers if their stored cookies immediately fund our top high-ROI target
			var target = Economy.getNextTarget();
			if (target && target.price > Game.cookies && target.payback < 600) {
				if (Game.cookies + totalPotential >= target.price && totalPotential > Game.cookiesPsRaw * 300) {
					popAllWrinklers(!Pilot.config.protectShiny);
					lastWrinklerPopAt = now;
					return;
				}
			}

			// When full, periodically pop the fattest normal wrinkler to keep shiny-hunting & Moistburster ticking
			if (feeding.length >= maxSlots) {
				var fattest = null;
				for (var f = 0; f < feeding.length; f++) {
					var cand = feeding[f];
					if (cand.type === 1 && Pilot.config.protectShiny) continue;
					if (!fattest || cand.sucked > fattest.sucked) fattest = cand;
				}
				if (fattest && fattest.sucked > Game.cookiesPsRaw * 600) {
					fattest.hp = 0;
					lastWrinklerPopAt = now;
				}
			}
		}

		function step() {
			if (!Pilot.config.enabled) return;
			if (Game.OnAscend || Game.AscendTimer > 0) return;
			popShimmers();
			popFortuneTicker();
			manageWrinklers();
		}

		return {
			step: step,
			hasActiveClickCombo: hasActiveClickCombo,
			hasActiveCpsBuff: hasActiveCpsBuff,
			popAllWrinklers: popAllWrinklers
		};
	})();

	// --- minigames ---
	var Minigames = (function () {
		var lastMarketCheck = 0;
		var lastGardenCheck = 0;
		var lastPantheonCheck = 0;
		var lastGrimoireCheck = 0;
		var godzamokSold = [];
		var godzamokActiveUntil = 0;

		// Priority breeding recipes: target key -> [parentA, parentB]
		var MUTATION_RECIPES = [
			['thumbcorn', 'bakerWheat', 'bakerWheat'],
			['bakeberry', 'bakerWheat', 'bakerWheat'],
			['cronerice', 'bakerWheat', 'thumbcorn'],
			['gildmillet', 'cronerice', 'thumbcorn'],
			['clover', 'bakerWheat', 'gildmillet'],
			['goldenClover', 'bakerWheat', 'gildmillet'],
			['shimmerlily', 'clover', 'gildmillet'],
			['elderwort', 'shimmerlily', 'cronerice'],
			['chocoroot', 'bakerWheat', 'brownMold'],
			['whiteChocoroot', 'chocoroot', 'whiteMildew'],
			['queenbeet', 'chocoroot', 'bakeberry'],
			['whiskerbloom', 'shimmerlily', 'whiteChocoroot'],
			['chimerose', 'shimmerlily', 'whiskerbloom'],
			['nursetulip', 'whiskerbloom', 'whiskerbloom'],
			['drowsyfern', 'chocoroot', 'keenmoss'],
			['wardlichen', 'cronerice', 'keenmoss'],
			['keenmoss', 'greenRot', 'brownMold'],
			['greenRot', 'whiteMildew', 'clover'],
			['duketater', 'queenbeet', 'queenbeet'],
			['glovemorel', 'crumbspore', 'thumbcorn'],
			['cheapcap', 'crumbspore', 'shimmerlily'],
			['foolBolete', 'doughshroom', 'greenRot'],
			['wrinklegill', 'crumbspore', 'brownMold'],
			['tidygrass', 'bakerWheat', 'whiteChocoroot'],
			['everdaisy', 'tidygrass', 'elderwort'],
			['ichorpuff', 'elderwort', 'crumbspore']
		];

		var WEED_KEYS = {
			meddleweed: true,
			crumbspore: true,
			doughshroom: true
		};

		// -------- Grimoire & Godzamok Combo Engine --------

		function hasBuildingSpecial() {
			for (var k in Game.buffs) {
				var b = Game.buffs[k];
				if (b && b.type && b.type.name === 'building buff') return true;
			}
			return false;
		}

		function triggerGodzamokSell() {
			if (!Pilot.config.autoGodzamok) return;
			if (!Game.hasGod || !Game.hasGod('ruin')) return;
			if (Game.hasBuff('Devastation')) return;

			var totalBuildingCps = Math.max(1, Game.buildingCps || 1);
			// Cheap low-CpS buildings safe to dump and rebuy (skip Farm to protect Garden, skip Wizard tower for mana)
			var candidates = ['Mine', 'Factory', 'Shipment', 'Alchemy lab', 'Portal'];
			var soldNow = [];
			var prevMode = Game.buyMode;
			var prevBulk = Game.buyBulk;

			for (var i = 0; i < candidates.length; i++) {
				var b = Game.Objects[candidates[i]];
				if (!b || b.amount < 20) continue;
				// Only sacrifice buildings contributing under 1.5% of total building CpS
				if (b.storedTotalCps / totalBuildingCps > 0.015) continue;
				var amt = b.amount;
				b.sell(amt, 1);
				soldNow.push({ id: b.id, amount: amt });
			}

			Game.buyMode = prevMode;
			Game.buyBulk = prevBulk;

			if (soldNow.length > 0) {
				godzamokSold = godzamokSold.concat(soldNow);
				godzamokActiveUntil = Date.now() + 10500;
			}
		}

		function rebuyGodzamokBuildings() {
			if (godzamokSold.length === 0) return;
			if (Date.now() < godzamokActiveUntil && Shimmers.hasActiveClickCombo()) return;

			var prevMode = Game.buyMode;
			var prevBulk = Game.buyBulk;
			Game.buyMode = 1;

			var remaining = [];
			for (var i = 0; i < godzamokSold.length; i++) {
				var entry = godzamokSold[i];
				var b = Game.ObjectsById[entry.id];
				if (!b) continue;
				var missing = entry.amount - b.amount;
				if (missing <= 0) continue;

				// Buy back in chunks we can afford without draining everything
				while (missing > 0) {
					var chunk = missing >= 100 ? 100 : (missing >= 10 ? 10 : 1);
					if (b.getSumPrice(chunk) <= Game.cookies * 0.5) {
						Game.buyBulk = chunk;
						b.buy(chunk);
						missing -= chunk;
					} else {
						break;
					}
				}
				if (b.amount < entry.amount && Date.now() - godzamokActiveUntil < 60000) {
					remaining.push(entry);
				}
			}

			Game.buyMode = prevMode;
			Game.buyBulk = prevBulk;
			godzamokSold = remaining;
		}

		function stepGrimoire() {
			if (!Pilot.config.autoGrimoire) return;
			var now = Date.now();
			if (now - lastGrimoireCheck < 1000) return;
			lastGrimoireCheck = now;

			if (Shimmers.hasActiveClickCombo()) {
				triggerGodzamokSell();
			} else {
				rebuyGodzamokBuildings();
			}

			var wt = Game.Objects['Wizard tower'];
			if (!wt || !Game.isMinigameReady(wt)) return;
			var M = wt.minigame;
			if (!M || !M.spells) return;

			var fthof = M.spells['hand of fate'];
			var fthofCost = M.getSpellCost(fthof);
			var hasGoodBuff = Game.hasBuff('Frenzy') || Game.hasBuff('Dragon Harvest') || hasBuildingSpecial();
			var noGoldenOnScreen = Game.shimmerTypes && Game.shimmerTypes['golden'] && Game.shimmerTypes['golden'].n === 0;

			// Cast Force the Hand of Fate during Frenzy / Building Special with clean screen for lowest backfire risk
			if (hasGoodBuff && noGoldenOnScreen && M.magic >= fthofCost) {
				M.castSpell(fthof);
				return;
			}

			// Avoid wasting regen at full magic: spend small excess on Haggler's Charm or Conjure Baked Goods
			if (M.magic >= M.magicM - 0.05 && M.magicM >= 15) {
				var cbg = M.spells['conjure baked goods'];
				var haggler = M.spells['haggler\'s charm'];
				if (hasGoodBuff && !Game.hasBuff('Clot') && M.magic >= M.getSpellCost(cbg) && Game.cookies > Game.cookiesPsRaw * 1800) {
					M.castSpell(cbg);
				} else if (haggler && M.magic >= M.getSpellCost(haggler) && M.magicM - M.getSpellCost(haggler) >= fthofCost * 0.5) {
					M.castSpell(haggler);
				}
			}
		}

		// -------- Pantheon --------

		function assignSpirit(M, godKey, targetSlot) {
			var god = M.gods[godKey];
			if (!god) return false;
			if (M.slot[targetSlot] === god.id) return false;
			if (M.swaps <= 0) return false;

			var prevId = M.slot[targetSlot];
			var oldSlot = god.slot;

			M.useSwap(1);
			M.lastSwapT = 0;
			M.slotGod(god, targetSlot);

			// Keep Pantheon DOM slots synced if mounted
			var div = l('templeGod' + god.id);
			var slotEl = l('templeSlot' + targetSlot);
			if (div && slotEl) {
				if (prevId !== -1) {
					var prevDiv = l('templeGod' + prevId);
					if (prevDiv) {
						if (oldSlot !== -1 && l('templeSlot' + oldSlot)) {
							l('templeSlot' + oldSlot).appendChild(prevDiv);
						} else {
							var ph = l('templeGodPlaceholder' + prevId);
							if (ph && ph.parentNode) ph.parentNode.insertBefore(prevDiv, ph);
						}
					}
				}
				slotEl.appendChild(div);
			}
			return true;
		}

		function stepPantheon() {
			if (!Pilot.config.autoPantheon) return;
			var now = Date.now();
			if (now - lastPantheonCheck < 15000) return;
			lastPantheonCheck = now;

			var temple = Game.Objects['Temple'];
			if (!temple || !Game.isMinigameReady(temple)) return;
			var M = temple.minigame;
			if (!M || !M.gods || M.swaps <= 0) return;

			// Active clicking setup: Godzamok (Diamond), Mokalsium (Ruby once milk scales, else Muridal), Muridal/Jeremy (Jade)
			var diamond = Pilot.config.autoGodzamok ? 'ruin' : 'mother';
			var ruby = Game.milkProgress >= 3 ? 'mother' : 'labor';
			var jade = ruby === 'mother' ? 'labor' : 'industry';

			if (M.slot[0] !== M.gods[diamond].id) {
				assignSpirit(M, diamond, 0);
				return;
			}
			if (M.slot[1] !== M.gods[ruby].id) {
				assignSpirit(M, ruby, 1);
				return;
			}
			if (M.slot[2] !== M.gods[jade].id) {
				assignSpirit(M, jade, 2);
			}
		}

		// -------- Stock Market --------

		function stepMarket() {
			if (!Pilot.config.autoMarket) return;
			var now = Date.now();
			if (now - lastMarketCheck < 10000) return;
			lastMarketCheck = now;

			var bank = Game.Objects['Bank'];
			if (!bank || !Game.isMinigameReady(bank)) return;
			var M = bank.minigame;
			if (!M || !M.goodsById) return;

			// Hire brokers while cheap (< 5% of current bank)
			if (M.brokers < M.getMaxBrokers()) {
				var brokerPrice = M.getBrokerPrice();
				if (Game.cookies >= brokerPrice && brokerPrice < Game.cookies * 0.05) {
					var btn = l('bankBrokersBuy');
					if (btn) btn.click();
				}
			}

			// Upgrade offices when cursor count and level satisfy requirement safely
			var curOffice = M.offices && M.offices[M.officeLevel];
			if (curOffice && curOffice.cost) {
				var cursors = Game.Objects['Cursor'];
				if (cursors && cursors.amount >= curOffice.cost[0] + 10 && cursors.level >= curOffice.cost[1]) {
					var upBtn = l('bankOfficeUpgrade');
					if (upBtn) upBtn.click();
				}
			}

			var overhead = 1 + 0.01 * (20 * Math.pow(0.95, M.brokers));
			var rawHigh = Game.cookiesPsRawHighest || 0;
			if (rawHigh <= 0) return;

			for (var i = 0; i < M.goodsById.length; i++) {
				var g = M.goodsById[i];
				if (!g || !g.active) continue;

				var rest = M.getRestingVal(g.id);
				var price = M.getGoodPrice(g);
				var maxStock = M.getGoodMaxStock(g);
				var delta = M.goodDelta(g.id, 0);

				// Sell high: clearly above resting value (or peaking above entry)
				if (g.stock > 0 && g.last !== 1) {
					var sellThresh = Math.max(rest * 1.15, (g.prev || rest) * 1.25);
					var strongPeak = price >= rest * 1.35 || (price >= sellThresh && delta < 0);
					if (strongPeak) {
						M.sellGood(g.id, 10000);
						continue;
					}
				}

				// Buy low: deep discount relative to resting value without draining core cookie upgrades
				if (g.stock < maxStock && g.last !== 2) {
					var buyThresh = Math.max(4, Math.min(rest * 0.42, rest - 12));
					var deepDip = price <= Math.max(5, rest * 0.25);
					if (price <= buyThresh && (delta >= 0 || deepDip)) {
						var unitCost = rawHigh * price * overhead;
						// Spend at most 15% of bank per stock trade so main progression never stalls
						var maxAffordable = Math.floor((Game.cookies * 0.15) / Math.max(1, unitCost));
						var qty = Math.min(maxStock - g.stock, maxAffordable);
						if (qty > 0) {
							M.buyGood(g.id, qty);
						}
					}
				}
			}
		}

		// -------- Garden --------

		function setGardenSoil(M, soilId) {
			if (M.freeze || M.soil === soilId) return false;
			if (M.nextSoil > Date.now()) return false;
			var soil = M.soilsById[soilId];
			if (!soil || M.parent.amount < soil.req) return false;

			M.nextSoil = Date.now() + (Game.Has('Turbo-charged soil') ? 1 : (1000 * 60 * 10));
			M.soil = soilId;
			M.toCompute = true;
			M.computeStepT();

			for (var i = 0; i < M.soilsById.length; i++) {
				var el = l('gardenSoil-' + i);
				if (el) {
					if (i === soilId) el.classList.add('on');
					else el.classList.remove('on');
				}
			}
			return true;
		}

		function findNextBreedingGoal(M) {
			// If we don't have meddleweed yet, leave empty space for it to spawn naturally
			for (var i = 0; i < MUTATION_RECIPES.length; i++) {
				var rec = MUTATION_RECIPES[i];
				var target = M.plants[rec[0]];
				var pA = M.plants[rec[1]];
				var pB = M.plants[rec[2]];
				if (!target || !pA || !pB) continue;
				if (!target.unlocked && pA.unlocked && pB.unlocked) {
					return { target: target, a: pA, b: pB };
				}
			}
			return null;
		}

		function pickProductionPlant(M) {
			var order = ['goldenClover', 'whiskerbloom', 'bakeberry', 'thumbcorn', 'clover', 'bakerWheat'];
			for (var i = 0; i < order.length; i++) {
				var p = M.plants[order[i]];
				if (p && p.unlocked && M.canPlant(p)) return p;
			}
			return null;
		}

		function stepGarden() {
			if (!Pilot.config.autoGarden) return;
			var now = Date.now();
			if (now - lastGardenCheck < 15000) return;
			lastGardenCheck = now;

			var farm = Game.Objects['Farm'];
			if (!farm || !Game.isMinigameReady(farm)) return;
			var M = farm.minigame;
			if (!M || !M.plot || !M.plantsById || M.freeze) return;

			var unlockedTiles = [];
			var matureCount = 0;
			var growingCount = 0;

			// Pass 1: harvest mature locked seeds, decaying plants, harvestable Bakeberries during buffs, and unlocked weeds
			for (var y = 0; y < 6; y++) {
				for (var x = 0; x < 6; x++) {
					if (!M.isTileUnlocked(x, y)) continue;
					unlockedTiles.push([x, y]);

					var tile = M.plot[y][x];
					if (tile[0] < 1) continue;

					var plant = M.plantsById[tile[0] - 1];
					if (!plant) continue;
					var age = tile[1];
					var isMature = age >= plant.mature;

					// Always secure any newly discovered locked seed once mature
					if (!plant.unlocked && isMature) {
						M.harvest(x, y, 1);
						continue;
					}

					// Harvest Bakeberry/Queenbeet during CpS buffs for massive payouts
					if (isMature && (plant.key === 'bakeberry' || plant.key === 'queenbeet') && Shimmers.hasActiveCpsBuff()) {
						M.harvest(x, y, 1);
						continue;
					}

					// Harvest mortal plants right before they die of old age
					if (!plant.immortal && isMature && age + (plant.ageTick + plant.ageTickR) * 1.5 >= 100) {
						M.harvest(x, y, 1);
						continue;
					}

					// Clear nuisance weeds once their seeds are already unlocked
					if (WEED_KEYS[plant.key] && plant.unlocked) {
						M.harvest(x, y, 1);
						continue;
					}

					if (isMature) matureCount++;
					else growingCount++;
				}
			}

			var goal = findNextBreedingGoal(M);

			// Soil choice: Wood chips when breeding with mature parents, Fertilizer when growing, Clay for passive production
			if (goal) {
				if (matureCount >= 2 && M.parent.amount >= 300) {
					setGardenSoil(M, 4); // Wood chips (3x mutation)
				} else if (M.parent.amount >= 50) {
					setGardenSoil(M, 1); // Fertilizer (3 min ticks)
				}
			} else if (growingCount > 0 && M.parent.amount >= 50) {
				setGardenSoil(M, 1);
			} else if (M.parent.amount >= 100) {
				setGardenSoil(M, 2); // Clay (+25% passive crop boost)
			}

			// Pass 2: plant breeding pattern or production field without spending > 10% of current bank
			if (goal) {
				// Plant parents on staggered coordinates leaving empty mutation tiles adjacent to both parents
				for (var i = 0; i < unlockedTiles.length; i++) {
					var tx = unlockedTiles[i][0];
					var ty = unlockedTiles[i][1];
					if (M.plot[ty][tx][0] >= 1) continue;

					// Checker-stripe spacing leaves maximal empty cells adjacent to both parent species
					var wantParent = null;
					if (ty % 3 === 1 && tx % 2 === 0) wantParent = goal.a;
					else if (ty % 3 === 1 && tx % 2 === 1) wantParent = goal.b;
					else if (unlockedTiles.length <= 6 && (tx + ty) % 2 === 0) wantParent = (i % 2 === 0 ? goal.a : goal.b);

					if (wantParent && M.canPlant(wantParent) && M.getCost(wantParent) <= Game.cookies * 0.1) {
						M.useTool(wantParent.id, tx, ty);
					}
				}
			} else {
				var crop = pickProductionPlant(M);
				if (crop) {
					for (var j = 0; j < unlockedTiles.length; j++) {
						var px = unlockedTiles[j][0];
						var py = unlockedTiles[j][1];
						if (M.plot[py][px][0] >= 1) continue;
						if (M.canPlant(crop) && M.getCost(crop) <= Game.cookies * 0.08) {
							M.useTool(crop.id, px, py);
						} else {
							break;
						}
					}
				}
			}
		}

		function step() {
			if (!Pilot.config.enabled) return;
			if (Game.OnAscend || Game.AscendTimer > 0 || Game.ascensionMode === 1) return;
			stepGrimoire();
			stepPantheon();
			stepMarket();
			stepGarden();
		}

		return {
			step: step,
			stepGrimoire: stepGrimoire,
			stepPantheon: stepPantheon,
			stepMarket: stepMarket,
			stepGarden: stepGarden
		};
	})();

	// --- progression ---
	var Progression = (function () {
		var lastCheck = 0;
		var lastPetAt = 0;
		var ascendBuyTimer = 0;

		// Optimal Sugar Lump building-level milestones
		var LUMP_ROADMAP = [
			{ building: 'Wizard tower', target: 1 }, // Grimoire
			{ building: 'Temple', target: 1 },       // Pantheon
			{ building: 'Farm', target: 1 },         // Garden
			{ building: 'Bank', target: 1 },         // Stock Market
			{ building: 'Farm', target: 9 },         // 6x6 max Garden
			{ building: 'Cursor', target: 12 }       // Max Stock Market offices + loans
		];

		// High-impact Heavenly Upgrade purchase priority order
		var HEAVENLY_PRIORITY = [
			'Legacy',
			'Heavenly cookies',
			'How to bake your dragon',
			'Tin of british tea biscuits',
			'Box of macarons',
			'Box of brand biscuits',
			'Tin of butter cookies',
			'Starter kit',
			'Heavenly luck',
			'Permanent upgrade slot I',
			'Twin Gates of Transcendence',
			'Heralds',
			'Season switcher',
			'Persistent memory',
			'Lasting fortune',
			'Decisive fate',
			'Starter kitchen',
			'Permanent upgrade slot II',
			'Kitten angels',
			'Golden cookie alert sound',
			'Halo gloves',
			'Divine discount',
			'Divine sales',
			'Divine bakeries',
			'Synergies Vol. I',
			'Synergies Vol. II',
			'Permanent upgrade slot III',
			'Permanent upgrade slot IV',
			'Permanent upgrade slot V',
			'Unholy bait',
			'Sacrilegious corruption',
			'Elder spice',
			'Residual luck',
			'Golden switch',
			'Lucky digit',
			'Lucky number',
			'Lucky payout',
			'Distilled essence of redoubled luck',
			'Fortune cookies',
			'Sugar baking',
			'Sugar craving',
			'Sugar aging process',
			'Sucralosia Inutilis',
			'Pet the dragon',
			'Dragon fang',
			'Box of maybe cookies',
			'Box of not cookies',
			'Box of pastries',
			'Unshackled',
			'Cosmic beginner\'s luck'
		];

		var DRAGON_DROPS = ['Dragon scale', 'Dragon claw', 'Dragon fang', 'Dragon teddy bear'];

		// -------- Sugar Lumps --------

		function harvestRipeLump() {
			if (!Pilot.config.autoLumps || !Game.canLumps || !Game.canLumps()) return;
			var age = Date.now() - Game.lumpT;
			// Only harvest once ripe (100% safe, zero botch risk)
			if (age >= Game.lumpRipeAge) {
				Game.clickLump();
			}
		}

		function levelUpQuiet(building) {
			if (!building || Game.lumps < building.level + 1) return false;
			var prevAsk = Game.prefs.askLumps;
			Game.prefs.askLumps = 0;
			try {
				building.levelUp();
			} finally {
				Game.prefs.askLumps = prevAsk;
			}
			return true;
		}

		function spendLumpsOptimally() {
			if (!Pilot.config.autoLevelBuildings || Game.lumps <= 0) return;

			// Phase 1: essential minigame & plot unlocks
			for (var i = 0; i < LUMP_ROADMAP.length; i++) {
				var step = LUMP_ROADMAP[i];
				var b = Game.Objects[step.building];
				if (!b) continue;
				if (b.level < step.target) {
					if (b.amount > 0 && Game.lumps >= b.level + 1) {
						levelUpQuiet(b);
					}
					return;
				}
			}

			// Phase 2: preserve 100 lumps for Sugar Baking (+100% CpS)
			var reserve = Game.Has('Sugar baking') ? 100 : 0;
			if (Game.lumps <= reserve) return;

			// Phase 3: bring every building up to level 10 for +10% CpS and level-10 achievements
			for (var j = 0; j < Game.ObjectsById.length; j++) {
				var obj = Game.ObjectsById[j];
				if (obj.level < 10 && Game.lumps - (obj.level + 1) >= reserve) {
					levelUpQuiet(obj);
					return;
				}
			}
		}

		// -------- Santa & Krumblor --------

		function stepSanta() {
			if (!Pilot.config.autoSanta) return;
			if (!Game.Has('A festive hat') || Game.santaLevel >= 14) return;
			var cost = Math.pow(Game.santaLevel + 1, Game.santaLevel + 1);
			if (Game.cookies > cost && cost <= Game.cookies * 0.25) {
				Game.UpgradeSanta();
			}
		}

		function setDragonAuraDirect(slot, auraId) {
			var cur = slot === 0 ? Game.dragonAura : Game.dragonAura2;
			var other = slot === 0 ? Game.dragonAura2 : Game.dragonAura;
			if (cur === auraId || other === auraId) return false;
			if (Game.dragonLevel < auraId + 4) return false;

			var highest = null;
			for (var i = 0; i < Game.ObjectsById.length; i++) {
				if (Game.ObjectsById[i].amount > 0) highest = Game.ObjectsById[i];
			}
			// Only spend a building sacrifice if it is affordable to replace quickly
			if (highest && highest.getPrice() > Game.cookies * 2 && highest.amount < 15) return false;

			if (slot === 0) Game.dragonAura = auraId;
			else Game.dragonAura2 = auraId;
			if (highest) highest.sacrifice(1);
			Game.recalculateGains = 1;
			return true;
		}

		function stepDragon() {
			if (!Pilot.config.autoDragon) return;
			if (!Game.Has('A crumbly egg')) return;

			// Train Krumblor safely
			if (Game.dragonLevel < Game.dragonLevels.length - 1) {
				var lvl = Game.dragonLevels[Game.dragonLevel];
				if (lvl && lvl.cost && lvl.cost()) {
					var safeToTrain = false;
					if (Game.dragonLevel <= 4) {
						safeToTrain = Game.cookies >= 1000000 * Math.pow(2, Game.dragonLevel) * 2;
					} else if (Game.dragonLevel < Game.dragonLevels.length - 3) {
						var b = Game.ObjectsById[Game.dragonLevel - 5];
						safeToTrain = !!(b && b.amount >= 105);
					} else if (Game.dragonLevel === Game.dragonLevels.length - 3) {
						// 50 of every building
						safeToTrain = true;
						for (var i = 0; i < Game.ObjectsById.length; i++) {
							if (Game.ObjectsById[i].amount < 55) { safeToTrain = false; break; }
						}
					} else if (Game.dragonLevel === Game.dragonLevels.length - 2) {
						// 200 of every building
						safeToTrain = true;
						for (var j = 0; j < Game.ObjectsById.length; j++) {
							if (Game.ObjectsById[j].amount < 205) { safeToTrain = false; break; }
						}
					}
					if (safeToTrain) {
						Game.UpgradeDragon();
					}
				}
			}

			// Pet dragon for its 4 permanent drops
			if (Game.dragonLevel >= 8 && Game.Has('Pet the dragon')) {
				var missingDrop = false;
				for (var d = 0; d < DRAGON_DROPS.length; d++) {
					if (!Game.Has(DRAGON_DROPS[d]) && !Game.HasUnlocked(DRAGON_DROPS[d])) {
						missingDrop = true;
						break;
					}
				}
				if (missingDrop && Date.now() - lastPetAt > 4000) {
					lastPetAt = Date.now();
					var prevTab = Game.specialTab;
					if (!l('specialPic')) {
						Game.specialTab = 'dragon';
						Game.ToggleSpecialMenu(1);
					}
					if (Game.specialTab === 'dragon' && l('specialPic')) {
						Game.ClickSpecialPic();
					}
					if (prevTab === '') Game.ToggleSpecialMenu(0);
				}
			}

			// Equip optimal auras
			if (Game.dragonLevel >= 5) {
				var bestPrimary = 1; // Breath of Milk
				if (Game.dragonLevel >= 19) bestPrimary = 15; // Radiant Appetite (2x CpS)
				else if (!Game.Has('Kitten helpers') && Game.dragonLevel >= 6) bestPrimary = 2; // Dragon Cursor
				setDragonAuraDirect(0, bestPrimary);
			}
			if (Game.dragonLevel >= 27) {
				// Secondary slot: Breath of Milk (or Elder Battalion once late-game building counts soar)
				var bestSecondary = Game.BuildingsOwned >= 4000 ? 3 : 1;
				if (bestSecondary === Game.dragonAura) bestSecondary = 10; // Dragonflight
				setDragonAuraDirect(1, bestSecondary);
			}
		}

		// -------- Season Rotation --------

		function hasAllUpgrades(names) {
			for (var i = 0; i < names.length; i++) {
				if (!Game.Has(names[i])) return false;
			}
			return true;
		}

		function stepSeasons() {
			if (!Pilot.config.autoSeasons || !Game.Has('Season switcher')) return;

			var christmasDone = Game.santaLevel >= 14 && hasAllUpgrades([
				'Christmas tree biscuits', 'Snowflake biscuits', 'Snowman biscuits',
				'Holly biscuits', 'Candy cane biscuits', 'Bell biscuits', 'Present biscuits',
				'Ho ho ho-flavored frosting', 'Season savings', 'Toy workshop',
				'Naughty list', 'Santa\'s bottomless bag', 'Santa\'s helpers',
				'Santa\'s legacy', 'Santa\'s milk and cookies', 'Santa\'s dominion'
			]);
			var valentinesDone = hasAllUpgrades([
				'Pure heart biscuits', 'Ardent heart biscuits', 'Sour heart biscuits',
				'Weeping heart biscuits', 'Golden heart biscuits', 'Eternal heart biscuits',
				'Prism heart biscuits'
			]);
			var easterDone = true;
			if (Game.easterEggs) {
				for (var e = 0; e < Game.easterEggs.length; e++) {
					if (!Game.HasUnlocked(Game.easterEggs[e])) { easterDone = false; break; }
				}
			}
			var halloweenDone = hasAllUpgrades([
				'Skull cookies', 'Ghost cookies', 'Bat cookies', 'Slime cookies',
				'Pumpkin cookies', 'Eyeball cookies', 'Spider cookies'
			]);

			var desiredSeason = 'fools'; // Business Day gives +5% Golden Cookie frequency once seasonal drops are complete
			var triggerName = 'Fool\'s biscuit';

			if (!christmasDone) {
				desiredSeason = 'christmas';
				triggerName = 'Festive biscuit';
			} else if (!valentinesDone) {
				desiredSeason = 'valentines';
				triggerName = 'Lovesick biscuit';
			} else if (!easterDone) {
				desiredSeason = 'easter';
				triggerName = 'Bunny biscuit';
			} else if (!halloweenDone && Game.elderWrath > 0) {
				desiredSeason = 'halloween';
				triggerName = 'Ghostly biscuit';
			}

			if (Game.season !== desiredSeason) {
				var trigger = Game.Upgrades[triggerName];
				if (trigger && !trigger.bought && trigger.canBuy() && trigger.getPrice() <= Game.cookies * 0.05) {
					trigger.buy(1);
				}
			}
		}

		// -------- Autonomous Ascension & Heavenly Upgrades --------

		function getPendingPrestige() {
			var current = Math.floor(Game.HowMuchPrestige(Game.cookiesReset));
			var next = Math.floor(Game.HowMuchPrestige(Game.cookiesReset + Game.cookiesEarned));
			return Math.max(0, next - current);
		}

		function getNextAscendTarget() {
			var current = Math.floor(Game.HowMuchPrestige(Game.cookiesReset));
			if (current === 0) return Pilot.config.firstAscendPrestige;
			if (current < 1000) return Math.max(1000, Math.ceil(current * 3));
			if (current < 100000) return Math.ceil(current * 4);
			if (current < 10000000) return Math.ceil(current * 5);
			return Math.ceil(current * 3);
		}

		function preparePreAscensionCashout() {
			// 1. Pop every wrinkler (including shiny) so all sucked cookies convert into prestige
			Shimmers.popAllWrinklers(true);

			// 2. If Chocolate egg is unlocked and unbought, swap Earth Shatterer (50% sell-back), sell all buildings, then eat it
			var chocEgg = Game.Upgrades['Chocolate egg'];
			if (chocEgg && chocEgg.unlocked && !chocEgg.bought) {
				if (Game.dragonLevel >= 9) {
					setDragonAuraDirect(0, 5); // Earth Shatterer
				}
				for (var i = 0; i < Game.ObjectsById.length; i++) {
					var b = Game.ObjectsById[i];
					if (b.amount > 0) b.sell(b.amount, 1);
				}
				if (chocEgg.canBuy()) chocEgg.buy(1);
			}
		}

		function populatePermanentUpgradeSlots() {
			var slots = [
				'Permanent upgrade slot I',
				'Permanent upgrade slot II',
				'Permanent upgrade slot III',
				'Permanent upgrade slot IV',
				'Permanent upgrade slot V'
			];

			var unlockedSlots = 0;
			for (var s = 0; s < slots.length; s++) {
				if (Game.Has(slots[s])) unlockedSlots = s + 1;
			}
			if (unlockedSlots === 0) return;

			// Rank owned non-prestige/non-toggle/non-tech upgrades by basePrice (highest Kitten, highest Fingers, highest Building tier, Omelette)
			var chosen = [];
			function pickBest(filterFn) {
				var best = null;
				for (var k in Game.Upgrades) {
					var u = Game.Upgrades[k];
					if (!u || !u.bought || u.pool === 'prestige' || u.pool === 'toggle' || u.pool === 'tech' || u.pool === 'debug') continue;
					if (chosen.indexOf(u.id) !== -1) continue;
					if (!filterFn(u)) continue;
					if (!best || u.basePrice > best.basePrice) best = u;
				}
				if (best) chosen.push(best.id);
			}

			pickBest(function (u) { return u.kitten === 1; });
			pickBest(function (u) { return /fingers/i.test(u.name); });
			pickBest(function (u) { return u.name === 'Omelette'; });
			pickBest(function (u) { return u.pool === ''; });
			pickBest(function (u) { return u.pool === ''; });

			for (var i = 0; i < unlockedSlots && i < chosen.length; i++) {
				Game.permanentUpgrades[i] = chosen[i];
			}
		}

		function buyHeavenlyUpgrades() {
			if (!Game.PrestigeUpgrades) return 0;
			var bought = 0;

			// First pass: prioritized roadmap
			for (var pass = 0; pass < 3; pass++) {
				var boughtInPass = 0;
				for (var i = 0; i < HEAVENLY_PRIORITY.length; i++) {
					var up = Game.Upgrades[HEAVENLY_PRIORITY[i]];
					if (!up || up.bought || !up.canBePurchased) continue;
					if (Game.heavenlyChips >= up.getPrice()) {
						Game.PurchaseHeavenlyUpgrade(up.id);
						if (up.bought) {
							bought++;
							boughtInPass++;
						}
					}
				}
				if (boughtInPass === 0) break;
			}

			// Second pass: buy cheapest remaining unlocked heavenly upgrades with leftover chips
			for (var round = 0; round < 20; round++) {
				var cheapest = null;
				for (var j = 0; j < Game.PrestigeUpgrades.length; j++) {
					var p = Game.PrestigeUpgrades[j];
					if (!p || p.bought || !p.canBePurchased) continue;
					var cost = p.getPrice();
					if (cost <= Game.heavenlyChips && (!cheapest || cost < cheapest.getPrice())) {
						cheapest = p;
					}
				}
				if (!cheapest) break;
				Game.PurchaseHeavenlyUpgrade(cheapest.id);
				if (cheapest.bought) bought++;
				else break;
			}

			return bought;
		}

		function stepAscension() {
			if (!Pilot.config.autoAscend) return;

			if (Game.OnAscend) {
				if (Game.AscendTimer > 0) return;
				if (!ascendBuyTimer) {
					ascendBuyTimer = Date.now();
					return;
				}
				// Brief pause so ascend tree finishes building cleanly
				if (Date.now() - ascendBuyTimer < 600) return;

				buyHeavenlyUpgrades();
				populatePermanentUpgradeSlots();
				ascendBuyTimer = 0;
				Game.Reincarnate(1);
				return;
			}

			ascendBuyTimer = 0;
			if (Game.AscendTimer > 0 || Game.ReincarnateTimer > 0) return;
			// Do not ascend mid-combo while cookies are pouring in
			if (Shimmers.hasActiveClickCombo()) return;

			var pending = getPendingPrestige();
			var target = getNextAscendTarget();
			if (pending >= target) {
				preparePreAscensionCashout();
				Game.Ascend(1);
			}
		}

		function step() {
			if (!Pilot.config.enabled) return;
			var now = Date.now();
			if (Game.OnAscend) {
				stepAscension();
				return;
			}
			if (now - lastCheck < 3000) return;
			lastCheck = now;

			harvestRipeLump();
			spendLumpsOptimally();
			stepSanta();
			stepDragon();
			stepSeasons();
			stepAscension();
		}

		return {
			step: step,
			getPendingPrestige: getPendingPrestige,
			getNextAscendTarget: getNextAscendTarget,
			buyHeavenlyUpgrades: buyHeavenlyUpgrades,
			preparePreAscensionCashout: preparePreAscensionCashout
		};
	})();

	// --- ui ---
	var UI = (function () {
		var STYLE_ID = 'cookiepilot-styles';
		var HUD_ID = 'cookiepilot-hud';
		var lastHudPaint = 0;
		var menuHooked = false;

		var CSS = [
			'#' + HUD_ID + ' {',
			'  position: fixed; right: 332px; bottom: 12px; z-index: 100000;',
			'  width: 248px; font-family: Tahoma, Arial, sans-serif; font-size: 11px;',
			'  color: #f3e6cf; background: rgba(18, 14, 11, 0.92);',
			'  border: 1px solid #8a6a3a; border-radius: 6px;',
			'  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 215, 130, 0.14);',
			'  user-select: none; overflow: hidden;',
			'}',
			'#' + HUD_ID + '.cp-collapsed { width: 176px; }',
			'#' + HUD_ID + ' .cp-head {',
			'  display: flex; align-items: center; justify-content: space-between;',
			'  padding: 6px 8px; background: linear-gradient(180deg, rgba(64, 46, 26, 0.85), rgba(30, 22, 16, 0.9));',
			'  border-bottom: 1px solid rgba(176, 136, 72, 0.35); cursor: pointer;',
			'}',
			'#' + HUD_ID + ' .cp-title { font-weight: 700; letter-spacing: 0.3px; color: #f7c96e; display: flex; align-items: center; gap: 6px; }',
			'#' + HUD_ID + ' .cp-dot { width: 7px; height: 7px; border-radius: 50%; background: #4cd964; box-shadow: 0 0 6px #4cd964; }',
			'#' + HUD_ID + ' .cp-dot.off { background: #9b4b4b; box-shadow: none; }',
			'#' + HUD_ID + ' .cp-head-btns { display: flex; gap: 4px; }',
			'#' + HUD_ID + ' .cp-mini-btn {',
			'  background: rgba(255, 255, 255, 0.08); color: #f3e6cf; border: 1px solid rgba(255, 215, 130, 0.28);',
			'  border-radius: 3px; padding: 1px 6px; font-size: 10px; cursor: pointer;',
			'}',
			'#' + HUD_ID + ' .cp-mini-btn:hover { background: rgba(247, 201, 110, 0.22); }',
			'#' + HUD_ID + ' .cp-body { padding: 7px 8px; }',
			'#' + HUD_ID + '.cp-collapsed .cp-body { display: none; }',
			'#' + HUD_ID + ' .cp-row { display: flex; justify-content: space-between; margin-bottom: 4px; gap: 6px; }',
			'#' + HUD_ID + ' .cp-k { color: #b9a487; }',
			'#' + HUD_ID + ' .cp-v { color: #fff4df; font-weight: 600; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 155px; }',
			'#' + HUD_ID + ' .cp-sep { height: 1px; background: rgba(255, 215, 130, 0.16); margin: 6px 0; }',
			'#' + HUD_ID + ' .cp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }',
			'#' + HUD_ID + ' .cp-tog {',
			'  background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.14);',
			'  color: #b7a896; border-radius: 4px; padding: 4px 6px; font-size: 10px;',
			'  cursor: pointer; text-align: center; transition: background 0.12s, color 0.12s;',
			'}',
			'#' + HUD_ID + ' .cp-tog.on { background: rgba(212, 152, 54, 0.24); border-color: #d49836; color: #ffe2a4; font-weight: 700; }',
			'#' + HUD_ID + ' .cp-rate { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; gap: 4px; }',
			'#' + HUD_ID + ' .cp-rate-btn {',
			'  flex: 1; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.14);',
			'  color: #cbbba6; border-radius: 3px; padding: 2px 0; font-size: 10px; cursor: pointer;',
			'}',
			'#' + HUD_ID + ' .cp-rate-btn.on { background: rgba(76, 217, 100, 0.2); border-color: #4cd964; color: #c7ffd0; font-weight: 700; }'
		].join('\n');

		function injectStyles() {
			if (document.getElementById(STYLE_ID)) return;
			var style = document.createElement('style');
			style.id = STYLE_ID;
			style.textContent = CSS;
			document.head.appendChild(style);
		}

		function buildHud() {
			injectStyles();
			var existing = document.getElementById(HUD_ID);
			if (existing) existing.parentNode.removeChild(existing);

			var root = document.createElement('div');
			root.id = HUD_ID;
			if (Pilot.config.hudCollapsed) root.classList.add('cp-collapsed');
			if (!Pilot.config.hudVisible) root.style.display = 'none';

			root.innerHTML =
				'<div class="cp-head" id="cp-head">' +
					'<div class="cp-title"><span class="cp-dot" id="cp-dot"></span><span>' + MOD_NAME + '</span></div>' +
					'<div class="cp-head-btns">' +
						'<button class="cp-mini-btn" id="cp-master-btn" type="button">ON</button>' +
						'<button class="cp-mini-btn" id="cp-fold-btn" type="button">' + (Pilot.config.hudCollapsed ? '+' : '-') + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="cp-body">' +
					'<div class="cp-row"><span class="cp-k">Render</span><span class="cp-v" id="cp-fps">--</span></div>' +
					'<div class="cp-row"><span class="cp-k">Clicking</span><span class="cp-v" id="cp-cps">--</span></div>' +
					'<div class="cp-row"><span class="cp-k">Next Buy</span><span class="cp-v" id="cp-next">--</span></div>' +
					'<div class="cp-row"><span class="cp-k">Ascend</span><span class="cp-v" id="cp-asc">--</span></div>' +
					'<div class="cp-sep"></div>' +
					'<div class="cp-grid">' +
						'<button class="cp-tog" data-key="autoClick" type="button">Clicker</button>' +
						'<button class="cp-tog" data-key="autoBuy" type="button">Smart Buy</button>' +
						'<button class="cp-tog" data-key="autoGolden" type="button">Shimmers</button>' +
						'<button class="cp-tog" data-key="autoGrimoire" type="button">Combos</button>' +
						'<button class="cp-tog" data-key="autoGarden" type="button">Minigames</button>' +
						'<button class="cp-tog" data-key="autoAscend" type="button">Auto Ascend</button>' +
						'<button class="cp-tog" data-key="nativeRefresh" type="button">Native Hz</button>' +
						'<button class="cp-tog" data-key="autoDragon" type="button">Dragon/Lumps</button>' +
					'</div>' +
					'<div class="cp-rate">' +
						'<button class="cp-rate-btn" data-rate="25" type="button">25/s</button>' +
						'<button class="cp-rate-btn" data-rate="50" type="button">50/s</button>' +
						'<button class="cp-rate-btn" data-rate="150" type="button">150/s</button>' +
						'<button class="cp-rate-btn" data-rate="300" type="button">300/s</button>' +
					'</div>' +
				'</div>';

			document.body.appendChild(root);

			root.querySelector('#cp-master-btn').addEventListener('click', function (e) {
				e.stopPropagation();
				Pilot.toggle('enabled');
			});

			root.querySelector('#cp-fold-btn').addEventListener('click', function (e) {
				e.stopPropagation();
				Pilot.config.hudCollapsed = !Pilot.config.hudCollapsed;
				root.classList.toggle('cp-collapsed', Pilot.config.hudCollapsed);
				e.target.textContent = Pilot.config.hudCollapsed ? '+' : '-';
			});

			var toggles = root.querySelectorAll('.cp-tog');
			for (var i = 0; i < toggles.length; i++) {
				toggles[i].addEventListener('click', function () {
					var key = this.getAttribute('data-key');
					if (key === 'autoGarden') {
						var nextVal = !Pilot.config.autoGarden;
						Pilot.config.autoGarden = nextVal;
						Pilot.config.autoMarket = nextVal;
						Pilot.config.autoPantheon = nextVal;
					} else if (key === 'autoDragon') {
						var nextMeta = !Pilot.config.autoDragon;
						Pilot.config.autoDragon = nextMeta;
						Pilot.config.autoSanta = nextMeta;
						Pilot.config.autoLumps = nextMeta;
						Pilot.config.autoLevelBuildings = nextMeta;
						Pilot.config.autoSeasons = nextMeta;
					} else {
						Pilot.toggle(key);
					}
					syncButtons();
				});
			}

			var rateBtns = root.querySelectorAll('.cp-rate-btn');
			for (var r = 0; r < rateBtns.length; r++) {
				rateBtns[r].addEventListener('click', function () {
					Pilot.setClickRate(parseInt(this.getAttribute('data-rate'), 10));
					syncButtons();
				});
			}

			syncButtons();
		}

		function syncButtons() {
			var root = document.getElementById(HUD_ID);
			if (!root) return;
			root.style.display = Pilot.config.hudVisible ? 'block' : 'none';
			root.classList.toggle('cp-collapsed', !!Pilot.config.hudCollapsed);

			var dot = document.getElementById('cp-dot');
			var mBtn = document.getElementById('cp-master-btn');
			var fBtn = document.getElementById('cp-fold-btn');
			if (dot) dot.classList.toggle('off', !Pilot.config.enabled);
			if (mBtn) mBtn.textContent = Pilot.config.enabled ? 'ON' : 'OFF';
			if (fBtn) fBtn.textContent = Pilot.config.hudCollapsed ? '+' : '-';

			var toggles = root.querySelectorAll('.cp-tog');
			for (var i = 0; i < toggles.length; i++) {
				var key = toggles[i].getAttribute('data-key');
				toggles[i].classList.toggle('on', !!Pilot.config[key]);
			}

			var rateBtns = root.querySelectorAll('.cp-rate-btn');
			for (var r = 0; r < rateBtns.length; r++) {
				var rate = parseInt(rateBtns[r].getAttribute('data-rate'), 10);
				rateBtns[r].classList.toggle('on', Pilot.config.clickRate === rate);
			}
		}

		function updateHud(force) {
			var now = performance.now();
			if (!force && now - lastHudPaint < 350) return;
			lastHudPaint = now;

			var root = document.getElementById(HUD_ID);
			if (!root || !Pilot.config.hudVisible || Pilot.config.hudCollapsed) return;

			var pStats = PerfEngine.getStats();
			var cStats = Clicker.getStats();
			var next = Economy.getNextTarget();
			var pending = Progression.getPendingPrestige();
			var goal = Progression.getNextAscendTarget();

			var fpsEl = document.getElementById('cp-fps');
			var cpsEl = document.getElementById('cp-cps');
			var nextEl = document.getElementById('cp-next');
			var ascEl = document.getElementById('cp-asc');

			if (fpsEl) {
				fpsEl.textContent = pStats.fps + ' fps (' + pStats.frameMs.toFixed(1) + ' ms)';
			}
			if (cpsEl) {
				cpsEl.textContent = Pilot.config.autoClick ? (cStats.cps + ' / ' + cStats.target + ' cps') : 'off';
			}
			if (nextEl) {
				if (next) {
					nextEl.textContent = next.name + ' (' + fmtTime(next.eta) + ')';
				} else {
					nextEl.textContent = 'scanning...';
				}
			}
			if (ascEl) {
				ascEl.textContent = '+' + Beautify(pending) + ' / ' + Beautify(goal);
			}
		}

		function prefButton(key, label) {
			var on = !!Pilot.config[key];
			return '<a class="smallFancyButton prefButton option' + (on ? '' : ' off') + '" ' +
				Game.clickStr + '="Game.mods[\'' + MOD_ID + '\'].toggle(\'' + key + '\');Game.UpdateMenu();PlaySound(\'snd/tick.mp3\');">' +
				label + ' ' + (on ? 'ON' : 'OFF') + '</a>';
		}

		function buildOptionsMarkup() {
			return '' +
				'<div class="title">' + MOD_NAME + ' v' + MOD_VERSION + '</div>' +
				'<div class="listing">' +
					prefButton('enabled', 'Autopilot') +
					prefButton('nativeRefresh', 'Native Refresh Rate') +
					prefButton('hudVisible', 'Floating HUD') +
					prefButton('clickAudio', 'Auto-Click Audio') +
				'</div>' +
				'<div class="listing">' +
					prefButton('autoClick', 'Auto Clicker') +
					prefButton('autoBuy', 'Smart Buying') +
					prefButton('smartSave', 'Save-Up Lookahead') +
					prefButton('luckyReserve', 'Lucky Bank Floor') +
				'</div>' +
				'<div class="listing">' +
					prefButton('autoGolden', 'Golden Cookies') +
					prefButton('autoWrath', 'Smart Wrath Cookies') +
					prefButton('autoReindeer', 'Reindeer') +
					prefButton('autoFortune', 'Fortune Ticker') +
					prefButton('autoWrinklers', 'Wrinklers') +
					prefButton('protectShiny', 'Protect Shiny') +
				'</div>' +
				'<div class="listing">' +
					prefButton('autoGrimoire', 'Grimoire Combos') +
					prefButton('autoGodzamok', 'Godzamok Burst') +
					prefButton('autoPantheon', 'Pantheon') +
					prefButton('autoMarket', 'Stock Market') +
					prefButton('autoGarden', 'Garden') +
				'</div>' +
				'<div class="listing">' +
					prefButton('autoLumps', 'Sugar Lumps') +
					prefButton('autoLevelBuildings', 'Building Levels') +
					prefButton('autoDragon', 'Krumblor Dragon') +
					prefButton('autoSanta', 'Santa') +
					prefButton('autoSeasons', 'Season Cycle') +
					prefButton('autoAscend', 'Auto Ascend') +
				'</div>' +
				'<div class="listing">' +
					'<a class="smallFancyButton option" ' + Game.clickStr + '="Game.mods[\'' + MOD_ID + '\'].resetDefaults();Game.UpdateMenu();PlaySound(\'snd/tick.mp3\');">Reset defaults</a>' +
					'<label>by ancymon &middot; <a href="' + MOD_URL + '" target="_blank" style="color:#f7c96e;">ancymon.dev/CookiePilot</a></label>' +
				'</div>';
		}

		function hookOptionsMenu() {
			if (menuHooked) return;
			menuHooked = true;

			if (typeof CCSE !== 'undefined' && Game.customOptionsMenu) {
				Game.customOptionsMenu.push(function () {
					CCSE.AppendCollapsibleOptionsMenu(MOD_NAME, buildOptionsMarkup());
				});
				return;
			}

			var origUpdateMenu = Game.UpdateMenu;
			Game.UpdateMenu = function () {
				origUpdateMenu.apply(this, arguments);
				if (Game.onMenu === 'prefs') {
					var menuEl = l('menu');
					if (!menuEl) return;
					var wrapper = document.createElement('div');
					wrapper.className = 'framed';
					wrapper.style.margin = '4px 48px';
					wrapper.innerHTML = '<div class="block" style="padding:0px;margin:8px 4px;"><div class="subsection" style="padding:0px;">' + buildOptionsMarkup() + '</div></div>';
					var spacer = menuEl.querySelector('div[style*="height:128px"]');
					if (spacer && spacer.parentNode) {
						spacer.parentNode.insertBefore(wrapper, spacer);
					} else {
						menuEl.appendChild(wrapper);
					}
				}
			};
		}

		return {
			init: function () {
				buildHud();
				hookOptionsMenu();
			},
			syncButtons: syncButtons,
			updateHud: updateHud
		};
	})();

	// --- main ---
	var Pilot = {
		id: MOD_ID,
		name: MOD_NAME,
		version: MOD_VERSION,
		config: cloneConfig(DEFAULT_CONFIG),
		initialized: false,
		fallbackTimer: 0,

		init: function () {
			if (this.initialized) return;
			this.initialized = true;

			this.applyRenderMode();
			Clicker.startWatchdog();
			UI.init();

			Game.registerHook('reincarnate', function () {
				Economy.invalidate();
			});
			Game.registerHook('reset', function () {
				Economy.invalidate();
			});

			Game.Notify(MOD_NAME + ' v' + MOD_VERSION, 'Autopilot active.', [16, 5], 4);
		},

		onFrame: function (now) {
			try { Clicker.step(now); } catch (err) {}
			try { UI.updateHud(false); } catch (err) {}
		},

		onLogic: function () {
			try { Shimmers.step(); } catch (err) {}
			try { Economy.step(); } catch (err) {}
			try { Minigames.step(); } catch (err) {}
			try { Progression.step(); } catch (err) {}
		},

		applyRenderMode: function () {
			if (this.fallbackTimer) {
				window.clearInterval(this.fallbackTimer);
				this.fallbackTimer = 0;
			}
			if (this.config.nativeRefresh) {
				PerfEngine.start({
					onFrame: this.onFrame.bind(this),
					onLogic: this.onLogic.bind(this)
				});
			} else {
				PerfEngine.stop();
				var self = this;
				this.fallbackTimer = window.setInterval(function () {
					self.onFrame(performance.now());
					self.onLogic();
				}, 33);
			}
		},

		toggle: function (key) {
			if (!Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, key)) return;
			this.config[key] = !this.config[key];
			if (key === 'nativeRefresh') this.applyRenderMode();
			if (key === 'autoClick' || key === 'luckyReserve' || key === 'smartSave') Economy.invalidate();
			UI.syncButtons();
			UI.updateHud(true);
		},

		setClickRate: function (rate) {
			this.config.clickRate = Math.max(1, Math.min(500, Math.round(Number(rate) || 50)));
			Economy.invalidate();
			UI.syncButtons();
		},

		resetDefaults: function () {
			this.config = cloneConfig(DEFAULT_CONFIG);
			this.applyRenderMode();
			Economy.invalidate();
			UI.syncButtons();
			UI.updateHud(true);
		},

		getDiagnostics: function () {
			return {
				version: MOD_VERSION,
				enabled: this.config.enabled,
				perf: PerfEngine.getStats(),
				clicker: Clicker.getStats(),
				nextTarget: Economy.getNextTarget(),
				pendingPrestige: Progression.getPendingPrestige(),
				ascendTarget: Progression.getNextAscendTarget()
			};
		},

		save: function () {
			return serializeConfig(this.config);
		},

		load: function (str) {
			this.config = deserializeConfig(str);
			this.applyRenderMode();
			Economy.invalidate();
			UI.syncButtons();
			UI.updateHud(true);
		}
	};

	if (typeof Game !== 'undefined' && Game.registerMod) {
		Game.registerMod(MOD_ID, Pilot);
	}
})();
