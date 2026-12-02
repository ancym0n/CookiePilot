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
