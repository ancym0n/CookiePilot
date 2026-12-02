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
