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
