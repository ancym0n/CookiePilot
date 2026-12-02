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
