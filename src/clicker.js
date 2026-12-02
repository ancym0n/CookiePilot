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
