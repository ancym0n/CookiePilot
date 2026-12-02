	var Clicker = (function () {
		var clickDebt = 0;
		var lastTickAt = 0;
		var lastVisualAt = 0;
		var lastSoundAt = 0;
		var windowClicks = 0;
		var windowStart = 0;
		var liveCps = 0;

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

		// Accumulator aligns any target CPS (including 50/s) cleanly to 60/120/144/240 Hz frames
		// with zero background timer polling and bounded per-frame work.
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

			clickDebt = Math.min(25, clickDebt + targetRate * dtSec);
			var batch = Math.floor(clickDebt);
			var executed = 0;

			if (batch > 0) {
				clickDebt -= batch;
				var showVisualOnce = (now - lastVisualAt) >= 85 && PerfEngine.getStats().throttleLevel < 2;
				var playSndOnce = Pilot.config.clickAudio && (now - lastSoundAt) >= 120;
				var wallNow = Date.now();

				for (var i = 0; i < batch; i++) {
					// Avoid 60 Hz (16.67 ms) vs 20 ms phase beating; overall cadence stays capped to targetRate
					Game.lastClick = wallNow - 25;
					if (performQuietClick(showVisualOnce && i === 0, playSndOnce && i === 0)) {
						executed++;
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
			step: step,
			getEffectiveClickRate: getEffectiveClickRate,
			getStats: getStats
		};
	})();
