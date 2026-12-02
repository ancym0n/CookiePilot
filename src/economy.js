	var Economy = (function () {
		// Upgrades that should never be bought by the generic ROI loop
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

		// Non-CpS upgrades whose indirect value is massive; valued via equivalent CpS multiplier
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

		var ACHIEVEMENT_THRESHOLDS = [1, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700];

		var planCache = {
			computedAt: 0,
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

		// Snapshot and restore globals around dry-run Game.CalculateGains so we never
		// leak CpS achievements, inflate cookiesPsRawHighest, or read temporary buff distortion.
		function measureUnbuffedState() {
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

			function evalCurrent() {
				Game.CalculateGains();
				var cps = Game.cookiesPsRaw || 0;
				var clickCps = (Game.computedMouseCps || 0) * clickRate;
				return {
					cps: cps,
					mouseCps: Game.computedMouseCps || 0,
					total: cps + clickCps
				};
			}

			function restore() {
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

			Game.Win = function () {};
			Game.buffs = {};

			return {
				evalCurrent: evalCurrent,
				restore: restore
			};
		}

		function computeBankFloor(rawCps) {
			if (!Pilot.config.luckyReserve) return 0;
			if (rawCps < 5000) return 0;
			// Lucky! pays min(cookies * 0.15, cps * 900) => cap at 6000 * cps.
			// During Frenzy + Get Lucky, cap scales to 42000 * cps; scale reserve smoothly.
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
					// Unlocking a building achievement adds +4% milk, boosting all kittens
					return Game.Has('Kitten helpers') ? 0.04 : 0.015;
				}
			}
			return 0;
		}

		function evaluateCandidates(force) {
			var now = performance.now();
			if (!force && now - planCache.computedAt < 900 && planCache.best) {
				return planCache;
			}

			var sim = measureUnbuffedState();
			var candidates = [];
			var base;

			try {
				base = sim.evalCurrent();
				var baseTotal = Math.max(0.1, base.total);
				var bankFloor = computeBankFloor(base.cps);
				var spendable = Math.max(0, Game.cookies - bankFloor);

				// Evaluate every unlocked building (single unit purchase for accurate marginal ROI)
				for (var i = 0; i < Game.ObjectsById.length; i++) {
					var b = Game.ObjectsById[i];
					if (b.locked) continue;

					var price = b.getPrice();
					if (!isFinite(price) || price <= 0) continue;

					b.amount += 1;
					Game.BuildingsOwned += 1;
					var after = sim.evalCurrent();
					b.amount -= 1;
					Game.BuildingsOwned -= 1;

					var delta = Math.max(0, after.total - base.total);
					var milestone = getMilestoneBonus(b);
					if (milestone > 0) {
						delta += base.cps * milestone;
					}

					if (delta <= 0) continue;

					var wait = Math.max(0, price - spendable) / baseTotal;
					var rawWait = Math.max(0, price - Game.cookies) / baseTotal;
					var payback = price / delta;
					// Never stall behind bankFloor if an upgrade/building pays back in under 8 minutes
					var effWait = payback < 480 ? rawWait : wait;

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
						useReserve: payback < 480
					});
				}

				// Evaluate all visible store upgrades
				for (var u = 0; u < Game.UpgradesInStore.length; u++) {
					var up = Game.UpgradesInStore[u];
					if (isIgnoredUpgrade(up)) continue;

					var uPrice = up.getPrice();
					if (!isFinite(uPrice) || uPrice <= 0) continue;

					var prevBought = up.bought;
					up.bought = 1;
					var uAfter = sim.evalCurrent();
					up.bought = prevBought;

					var uDelta = Math.max(0, uAfter.total - base.total);

					// Value indirect/unlock upgrades so the bot buys Lucky day, Get lucky, Dragon, Research, etc.
					var stratMult = STRATEGIC_MULTIPLIERS[up.name];
					if (stratMult) {
						uDelta = Math.max(uDelta, baseTotal * stratMult);
					} else if (up.pool === 'tech') {
						uDelta = Math.max(uDelta, baseTotal * 0.25);
					} else if (uDelta <= 0 && up.pool === 'cookie') {
						uDelta = base.cps * 0.02;
					}

					if (uDelta <= 0) continue;

					var uWait = Math.max(0, uPrice - spendable) / baseTotal;
					var uRawWait = Math.max(0, uPrice - Game.cookies) / baseTotal;
					var uPayback = uPrice / uDelta;
					var uEffWait = uPayback < 600 ? uRawWait : uWait;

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
						useReserve: uPayback < 600
					});
				}

				candidates.sort(function (a, b) {
					return a.score - b.score;
				});

				planCache.computedAt = now;
				planCache.candidates = candidates;
				planCache.best = candidates.length > 0 ? candidates[0] : null;
				planCache.baseIncome = baseTotal;
				planCache.bankFloor = bankFloor;
			} finally {
				sim.restore();
			}

			return planCache;
		}

		// Buy a secondary item while saving for `best` only if it strictly accelerates reaching `best`
		function findAcceleratingFiller(plan) {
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

				var newIncome = income + c.delta;
				var remainingAfterBuy = Math.max(0, best.price - (avail - c.price));
				var timeWithFiller = remainingAfterBuy / newIncome;

				if (timeWithFiller + 0.5 < timeToBestNow) {
					return c;
				}
			}
			return null;
		}

		function handleGrandmapocalypsePledge() {
			// Stay in wrath while farming Halloween cookies; otherwise pledge once Elder Pact is done
			// so Golden Cookie combos (Frenzy + Click Frenzy) dominate income.
			if (Game.elderWrath < 3) return false;
			if (Game.season === 'halloween') return false;

			var pledge = Game.Upgrades['Elder Pledge'];
			if (!pledge || pledge.bought || !Game.HasUnlocked('Elder Pledge')) return false;
			var price = pledge.getPrice();
			if (price <= Game.cookies && price < Math.max(1, Game.cookiesPsRaw * 120)) {
				// Let players keep wrinklers if autoWrinklers is on and combos aren't unlocked yet
				if (Game.Has('Get lucky') || Game.Objects['Wizard tower'].level >= 1) {
					pledge.buy();
					return true;
				}
			}
			return false;
		}

		function executePurchase(item) {
			if (!item || !item.ref) return false;
			if (item.kind === 'upgrade') {
				if (item.ref.bought || !item.ref.canBuy()) return false;
				var bought = item.ref.buy(1);
				if (bought) {
					planCache.computedAt = 0;
					return true;
				}
				return false;
			}
			if (item.kind === 'building') {
				var price = item.ref.getPrice();
				if (Game.cookies < price) return false;
				// Force buy-1 mode cleanly regardless of user's storeBulk selection
				var prevMode = Game.buyMode;
				var prevBulk = Game.buyBulk;
				Game.buyMode = 1;
				Game.buyBulk = 1;
				try {
					item.ref.buy(1);
				} finally {
					Game.buyMode = prevMode;
					Game.buyBulk = prevBulk;
				}
				planCache.computedAt = 0;
				return true;
			}
			return false;
		}

		function step() {
			if (!Pilot.config.enabled || !Pilot.config.autoBuy) return;
			if (Game.OnAscend || Game.AscendTimer > 0 || Game.ReincarnateTimer > 0) return;

			if (handleGrandmapocalypsePledge()) {
				planCache.computedAt = 0;
			}

			// Cap purchases per logic step so massive cookie bursts (Lucky/Click Frenzy) spend smoothly
			for (var n = 0; n < 3; n++) {
				var plan = evaluateCandidates(n > 0);
				if (!plan.best) break;

				var avail = plan.best.useReserve
					? Game.cookies
					: Math.max(0, Game.cookies - plan.bankFloor);

				if (plan.best.price <= avail) {
					if (!executePurchase(plan.best)) break;
					continue;
				}

				if (!Pilot.config.smartSave) {
					// Greedy fallback: buy best currently affordable candidate
					var boughtAny = false;
					for (var i = 1; i < plan.candidates.length; i++) {
						var c = plan.candidates[i];
						var cAvail = c.useReserve ? Game.cookies : Math.max(0, Game.cookies - plan.bankFloor);
						if (c.price <= cAvail && executePurchase(c)) {
							boughtAny = true;
							break;
						}
					}
					if (!boughtAny) break;
				} else {
					var filler = findAcceleratingFiller(plan);
					if (filler && executePurchase(filler)) continue;
					break;
				}
			}
		}

		function getNextTarget() {
			if (!planCache.best) return null;
			var best = planCache.best;
			var income = Math.max(0.1, planCache.baseIncome);
			var eta = Math.max(0, best.price - Game.cookies) / income;
			return {
				name: best.name,
				kind: best.kind,
				price: best.price,
				payback: best.payback,
				eta: eta
			};
		}

		function invalidate() {
			planCache.computedAt = 0;
		}

		return {
			step: step,
			evaluateCandidates: evaluateCandidates,
			getNextTarget: getNextTarget,
			invalidate: invalidate
		};
	})();
