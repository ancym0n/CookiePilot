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

		var lastNow = 0;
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

		var lastCookieMarkup = '';

		var onFrameCallback = null;
		var onLogicCallback = null;

		function stepLogic() {
			if (Game.timedout) return;
			prevCookiesd = Game.cookiesd;
			prevBigCookieSize = Game.BigCookieSize;

			Game.catchupLogic = 0;
			Game.Logic();
			Game.time = Date.now();
			Game.loopT++;
			logicStepsThisFrame++;

			// Keep text particles and notifications ticking at native 30 Hz cadence
			if (origTextParticlesUpdate && !Game.OnAscend) origTextParticlesUpdate.call(Game);
			if (origNotesDraw) origNotesDraw.call(Game);

			if (onLogicCallback) onLogicCallback();
		}

		function renderInterpolated(now, alpha) {
			if (!Game.visible || Game.timedout) return;

			var renderStart = performance.now();
			var savedT = Game.T;
			var savedCookiesd = Game.cookiesd;
			var savedSize = Game.BigCookieSize;
			var savedDrawT = Game.drawT;
			var savedFancy = Game.prefs.fancy;
			var savedAnimate = Game.prefs.animate;

			// Advance fractional T for smooth shines, milk, cursors, and starfield
			Game.T = savedT + alpha;
			if (prevCookiesd > 0 && savedCookiesd >= prevCookiesd) {
				Game.cookiesd = prevCookiesd + (savedCookiesd - prevCookiesd) * alpha;
			}
			if (prevBigCookieSize > 0) {
				Game.BigCookieSize = prevBigCookieSize + (savedSize - prevBigCookieSize) * alpha;
			}

			// Only allow DOM store/background-pattern passes on frames that ran a logic step
			// so drawT%5 still fires 6 times/sec instead of spamming DOM at 144/240 Hz.
			var allowSlowDom = logicStepsThisFrame > 0;
			if (!allowSlowDom && savedDrawT % 5 === 0) {
				Game.drawT = savedDrawT + 1;
			}

			if (throttleLevel >= 2) {
				Game.prefs.animate = 0;
			}

			var cookiesEl = l('cookies');

			try {
				Game.Draw();
			} finally {
				Game.T = savedT;
				Game.cookiesd = savedCookiesd;
				Game.BigCookieSize = savedSize;
				Game.prefs.fancy = savedFancy;
				Game.prefs.animate = savedAnimate;
				// Advance drawT once per logic tick, not per display frame
				Game.drawT = allowSlowDom ? (savedDrawT + 1) : savedDrawT;
			}

			// Avoid redundant layout invalidation when cookie text is unchanged
			if (cookiesEl) {
				lastCookieMarkup = cookiesEl.innerHTML;
			}

			var frameMs = performance.now() - renderStart;
			avgFrameMs = avgFrameMs * 0.9 + frameMs * 0.1;

			if (lastRenderAt > 0) {
				var dt = now - lastRenderAt;
				if (dt > 1 && dt < 200) {
					var instHz = 1000 / dt;
					detectedHz = detectedHz * 0.95 + instHz * 0.05;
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
					if (avgFrameMs > budgetMs * 0.78) {
						throttleLevel = Math.min(2, throttleLevel + 1);
					} else if (avgFrameMs < budgetMs * 0.4 && throttleLevel > 0) {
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

			// Keep Game.fps pinned to 30 so buffs, shimmers, and minigame timers never drift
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

			if (onFrameCallback) onFrameCallback(now);

			var alpha = Math.max(0, Math.min(0.999, accumulator / STEP_MS));
			renderInterpolated(now, alpha);
		}

		function backgroundTick() {
			if (!active || Game.visible || Game.timedout) return;
			var now = performance.now();
			if (!lastNow) lastNow = now;
			var dt = now - lastNow;
			lastNow = now;
			if (dt < 0) dt = 0;
			if (dt > 5000) dt = 5000;

			accumulator += dt;
			logicStepsThisFrame = 0;
			var steps = 0;
			while (accumulator >= STEP_MS && steps < 30) {
				accumulator -= STEP_MS;
				stepLogic();
				steps++;
			}
			if (onFrameCallback) onFrameCallback(now);
		}

		function start(hooks) {
			onFrameCallback = hooks && hooks.onFrame ? hooks.onFrame : null;
			onLogicCallback = hooks && hooks.onLogic ? hooks.onLogic : null;
			if (active) return;

			if (!origLoop) origLoop = Game.Loop;
			if (!origTextParticlesUpdate) origTextParticlesUpdate = Game.textParticlesUpdate;
			if (!origNotesDraw) origNotesDraw = Game.NotesDraw;

			// Stop vanilla 30Hz setTimeout loop
			Game.Loop = function () {};
			// We drive these inside fixed 30Hz stepLogic so high-Hz renders don't speed them up
			Game.textParticlesUpdate = function () {};
			Game.NotesDraw = function () {};

			Game.fps = LOGIC_HZ;
			prevCookiesd = Game.cookiesd || 0;
			prevBigCookieSize = Game.BigCookieSize || 1;
			lastNow = 0;
			lastRenderAt = 0;
			accumulator = 0;
			frameCount = 0;
			throttleLevel = 0;
			active = true;

			rafId = window.requestAnimationFrame(tick);
			bgTimer = window.setInterval(backgroundTick, 100);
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
				throttleLevel: throttleLevel,
				lastMarkupLen: lastCookieMarkup.length
			};
		}

		return {
			start: start,
			stop: stop,
			getStats: getStats,
			isActive: function () { return active; }
		};
	})();
