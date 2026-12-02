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
