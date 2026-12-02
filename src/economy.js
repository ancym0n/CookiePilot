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
