	var Minigames = (function () {
		var lastMarketCheck = 0;
		var lastGardenCheck = 0;
		var lastPantheonCheck = 0;
		var lastGrimoireCheck = 0;
		var godzamokSold = [];
		var godzamokActiveUntil = 0;

		// Priority breeding recipes: target key -> [parentA, parentB]
		var MUTATION_RECIPES = [
			['thumbcorn', 'bakerWheat', 'bakerWheat'],
			['bakeberry', 'bakerWheat', 'bakerWheat'],
			['cronerice', 'bakerWheat', 'thumbcorn'],
			['gildmillet', 'cronerice', 'thumbcorn'],
			['clover', 'bakerWheat', 'gildmillet'],
			['goldenClover', 'bakerWheat', 'gildmillet'],
			['shimmerlily', 'clover', 'gildmillet'],
			['elderwort', 'shimmerlily', 'cronerice'],
			['chocoroot', 'bakerWheat', 'brownMold'],
			['whiteChocoroot', 'chocoroot', 'whiteMildew'],
			['queenbeet', 'chocoroot', 'bakeberry'],
			['whiskerbloom', 'shimmerlily', 'whiteChocoroot'],
			['chimerose', 'shimmerlily', 'whiskerbloom'],
			['nursetulip', 'whiskerbloom', 'whiskerbloom'],
			['drowsyfern', 'chocoroot', 'keenmoss'],
			['wardlichen', 'cronerice', 'keenmoss'],
			['keenmoss', 'greenRot', 'brownMold'],
			['greenRot', 'whiteMildew', 'clover'],
			['duketater', 'queenbeet', 'queenbeet'],
			['glovemorel', 'crumbspore', 'thumbcorn'],
			['cheapcap', 'crumbspore', 'shimmerlily'],
			['foolBolete', 'doughshroom', 'greenRot'],
			['wrinklegill', 'crumbspore', 'brownMold'],
			['tidygrass', 'bakerWheat', 'whiteChocoroot'],
			['everdaisy', 'tidygrass', 'elderwort'],
			['ichorpuff', 'elderwort', 'crumbspore']
		];

		var WEED_KEYS = {
			meddleweed: true,
			crumbspore: true,
			doughshroom: true
		};

		// -------- Grimoire & Godzamok Combo Engine --------

		function hasBuildingSpecial() {
			for (var k in Game.buffs) {
				var b = Game.buffs[k];
				if (b && b.type && b.type.name === 'building buff') return true;
			}
			return false;
		}

		function triggerGodzamokSell() {
			if (!Pilot.config.autoGodzamok) return;
			if (!Game.hasGod || !Game.hasGod('ruin')) return;
			if (Game.hasBuff('Devastation')) return;

			var totalBuildingCps = Math.max(1, Game.buildingCps || 1);
			// Cheap low-CpS buildings safe to dump and rebuy (skip Farm to protect Garden, skip Wizard tower for mana)
			var candidates = ['Mine', 'Factory', 'Shipment', 'Alchemy lab', 'Portal'];
			var soldNow = [];
			var prevMode = Game.buyMode;
			var prevBulk = Game.buyBulk;

			for (var i = 0; i < candidates.length; i++) {
				var b = Game.Objects[candidates[i]];
				if (!b || b.amount < 20) continue;
				// Only sacrifice buildings contributing under 1.5% of total building CpS
				if (b.storedTotalCps / totalBuildingCps > 0.015) continue;
				var amt = b.amount;
				b.sell(amt, 1);
				soldNow.push({ id: b.id, amount: amt });
			}

			Game.buyMode = prevMode;
			Game.buyBulk = prevBulk;

			if (soldNow.length > 0) {
				godzamokSold = godzamokSold.concat(soldNow);
				godzamokActiveUntil = Date.now() + 10500;
			}
		}

		function rebuyGodzamokBuildings() {
			if (godzamokSold.length === 0) return;
			if (Date.now() < godzamokActiveUntil && Shimmers.hasActiveClickCombo()) return;

			var prevMode = Game.buyMode;
			var prevBulk = Game.buyBulk;
			Game.buyMode = 1;

			var remaining = [];
			for (var i = 0; i < godzamokSold.length; i++) {
				var entry = godzamokSold[i];
				var b = Game.ObjectsById[entry.id];
				if (!b) continue;
				var missing = entry.amount - b.amount;
				if (missing <= 0) continue;

				// Buy back in chunks we can afford without draining everything
				while (missing > 0) {
					var chunk = missing >= 100 ? 100 : (missing >= 10 ? 10 : 1);
					if (b.getSumPrice(chunk) <= Game.cookies * 0.5) {
						Game.buyBulk = chunk;
						b.buy(chunk);
						missing -= chunk;
					} else {
						break;
					}
				}
				if (b.amount < entry.amount && Date.now() - godzamokActiveUntil < 60000) {
					remaining.push(entry);
				}
			}

			Game.buyMode = prevMode;
			Game.buyBulk = prevBulk;
			godzamokSold = remaining;
		}

		function stepGrimoire() {
			if (!Pilot.config.autoGrimoire) return;
			var now = Date.now();
			if (now - lastGrimoireCheck < 1000) return;
			lastGrimoireCheck = now;

			if (Shimmers.hasActiveClickCombo()) {
				triggerGodzamokSell();
			} else {
				rebuyGodzamokBuildings();
			}

			var wt = Game.Objects['Wizard tower'];
			if (!wt || !Game.isMinigameReady(wt)) return;
			var M = wt.minigame;
			if (!M || !M.spells) return;

			var fthof = M.spells['hand of fate'];
			var fthofCost = M.getSpellCost(fthof);
			var hasGoodBuff = Game.hasBuff('Frenzy') || Game.hasBuff('Dragon Harvest') || hasBuildingSpecial();
			var noGoldenOnScreen = Game.shimmerTypes && Game.shimmerTypes['golden'] && Game.shimmerTypes['golden'].n === 0;

			// Cast Force the Hand of Fate during Frenzy / Building Special with clean screen for lowest backfire risk
			if (hasGoodBuff && noGoldenOnScreen && M.magic >= fthofCost) {
				M.castSpell(fthof);
				return;
			}

			// Avoid wasting regen at full magic: spend small excess on Haggler's Charm or Conjure Baked Goods
			if (M.magic >= M.magicM - 0.05 && M.magicM >= 15) {
				var cbg = M.spells['conjure baked goods'];
				var haggler = M.spells['haggler\'s charm'];
				if (hasGoodBuff && !Game.hasBuff('Clot') && M.magic >= M.getSpellCost(cbg) && Game.cookies > Game.cookiesPsRaw * 1800) {
					M.castSpell(cbg);
				} else if (haggler && M.magic >= M.getSpellCost(haggler) && M.magicM - M.getSpellCost(haggler) >= fthofCost * 0.5) {
					M.castSpell(haggler);
				}
			}
		}

		// -------- Pantheon --------

		function assignSpirit(M, godKey, targetSlot) {
			var god = M.gods[godKey];
			if (!god) return false;
			if (M.slot[targetSlot] === god.id) return false;
			if (M.swaps <= 0) return false;

			var prevId = M.slot[targetSlot];
			var oldSlot = god.slot;

			M.useSwap(1);
			M.lastSwapT = 0;
			M.slotGod(god, targetSlot);

			// Keep Pantheon DOM slots synced if mounted
			var div = l('templeGod' + god.id);
			var slotEl = l('templeSlot' + targetSlot);
			if (div && slotEl) {
				if (prevId !== -1) {
					var prevDiv = l('templeGod' + prevId);
					if (prevDiv) {
						if (oldSlot !== -1 && l('templeSlot' + oldSlot)) {
							l('templeSlot' + oldSlot).appendChild(prevDiv);
						} else {
							var ph = l('templeGodPlaceholder' + prevId);
							if (ph && ph.parentNode) ph.parentNode.insertBefore(prevDiv, ph);
						}
					}
				}
				slotEl.appendChild(div);
			}
			return true;
		}

		function stepPantheon() {
			if (!Pilot.config.autoPantheon) return;
			var now = Date.now();
			if (now - lastPantheonCheck < 15000) return;
			lastPantheonCheck = now;

			var temple = Game.Objects['Temple'];
			if (!temple || !Game.isMinigameReady(temple)) return;
			var M = temple.minigame;
			if (!M || !M.gods || M.swaps <= 0) return;

			// Active clicking setup: Godzamok (Diamond), Mokalsium (Ruby once milk scales, else Muridal), Muridal/Jeremy (Jade)
			var diamond = Pilot.config.autoGodzamok ? 'ruin' : 'mother';
			var ruby = Game.milkProgress >= 3 ? 'mother' : 'labor';
			var jade = ruby === 'mother' ? 'labor' : 'industry';

			if (M.slot[0] !== M.gods[diamond].id) {
				assignSpirit(M, diamond, 0);
				return;
			}
			if (M.slot[1] !== M.gods[ruby].id) {
				assignSpirit(M, ruby, 1);
				return;
			}
			if (M.slot[2] !== M.gods[jade].id) {
				assignSpirit(M, jade, 2);
			}
		}

		// -------- Stock Market --------

		function stepMarket() {
			if (!Pilot.config.autoMarket) return;
			var now = Date.now();
			if (now - lastMarketCheck < 10000) return;
			lastMarketCheck = now;

			var bank = Game.Objects['Bank'];
			if (!bank || !Game.isMinigameReady(bank)) return;
			var M = bank.minigame;
			if (!M || !M.goodsById) return;

			// Hire brokers while cheap (< 5% of current bank)
			if (M.brokers < M.getMaxBrokers()) {
				var brokerPrice = M.getBrokerPrice();
				if (Game.cookies >= brokerPrice && brokerPrice < Game.cookies * 0.05) {
					var btn = l('bankBrokersBuy');
					if (btn) btn.click();
				}
			}

			// Upgrade offices when cursor count and level satisfy requirement safely
			var curOffice = M.offices && M.offices[M.officeLevel];
			if (curOffice && curOffice.cost) {
				var cursors = Game.Objects['Cursor'];
				if (cursors && cursors.amount >= curOffice.cost[0] + 10 && cursors.level >= curOffice.cost[1]) {
					var upBtn = l('bankOfficeUpgrade');
					if (upBtn) upBtn.click();
				}
			}

			var overhead = 1 + 0.01 * (20 * Math.pow(0.95, M.brokers));
			var rawHigh = Game.cookiesPsRawHighest || 0;
			if (rawHigh <= 0) return;

			for (var i = 0; i < M.goodsById.length; i++) {
				var g = M.goodsById[i];
				if (!g || !g.active) continue;

				var rest = M.getRestingVal(g.id);
				var price = M.getGoodPrice(g);
				var maxStock = M.getGoodMaxStock(g);
				var delta = M.goodDelta(g.id, 0);

				// Sell high: clearly above resting value (or peaking above entry)
				if (g.stock > 0 && g.last !== 1) {
					var sellThresh = Math.max(rest * 1.15, (g.prev || rest) * 1.25);
					var strongPeak = price >= rest * 1.35 || (price >= sellThresh && delta < 0);
					if (strongPeak) {
						M.sellGood(g.id, 10000);
						continue;
					}
				}

				// Buy low: deep discount relative to resting value without draining core cookie upgrades
				if (g.stock < maxStock && g.last !== 2) {
					var buyThresh = Math.max(4, Math.min(rest * 0.42, rest - 12));
					var deepDip = price <= Math.max(5, rest * 0.25);
					if (price <= buyThresh && (delta >= 0 || deepDip)) {
						var unitCost = rawHigh * price * overhead;
						// Spend at most 15% of bank per stock trade so main progression never stalls
						var maxAffordable = Math.floor((Game.cookies * 0.15) / Math.max(1, unitCost));
						var qty = Math.min(maxStock - g.stock, maxAffordable);
						if (qty > 0) {
							M.buyGood(g.id, qty);
						}
					}
				}
			}
		}

		// -------- Garden --------

		function setGardenSoil(M, soilId) {
			if (M.freeze || M.soil === soilId) return false;
			if (M.nextSoil > Date.now()) return false;
			var soil = M.soilsById[soilId];
			if (!soil || M.parent.amount < soil.req) return false;

			M.nextSoil = Date.now() + (Game.Has('Turbo-charged soil') ? 1 : (1000 * 60 * 10));
			M.soil = soilId;
			M.toCompute = true;
			M.computeStepT();

			for (var i = 0; i < M.soilsById.length; i++) {
				var el = l('gardenSoil-' + i);
				if (el) {
					if (i === soilId) el.classList.add('on');
					else el.classList.remove('on');
				}
			}
			return true;
		}

		function findNextBreedingGoal(M) {
			// If we don't have meddleweed yet, leave empty space for it to spawn naturally
			for (var i = 0; i < MUTATION_RECIPES.length; i++) {
				var rec = MUTATION_RECIPES[i];
				var target = M.plants[rec[0]];
				var pA = M.plants[rec[1]];
				var pB = M.plants[rec[2]];
				if (!target || !pA || !pB) continue;
				if (!target.unlocked && pA.unlocked && pB.unlocked) {
					return { target: target, a: pA, b: pB };
				}
			}
			return null;
		}

		function pickProductionPlant(M) {
			var order = ['goldenClover', 'whiskerbloom', 'bakeberry', 'thumbcorn', 'clover', 'bakerWheat'];
			for (var i = 0; i < order.length; i++) {
				var p = M.plants[order[i]];
				if (p && p.unlocked && M.canPlant(p)) return p;
			}
			return null;
		}

		function stepGarden() {
			if (!Pilot.config.autoGarden) return;
			var now = Date.now();
			if (now - lastGardenCheck < 15000) return;
			lastGardenCheck = now;

			var farm = Game.Objects['Farm'];
			if (!farm || !Game.isMinigameReady(farm)) return;
			var M = farm.minigame;
			if (!M || !M.plot || !M.plantsById || M.freeze) return;

			var unlockedTiles = [];
			var matureCount = 0;
			var growingCount = 0;

			// Pass 1: harvest mature locked seeds, decaying plants, harvestable Bakeberries during buffs, and unlocked weeds
			for (var y = 0; y < 6; y++) {
				for (var x = 0; x < 6; x++) {
					if (!M.isTileUnlocked(x, y)) continue;
					unlockedTiles.push([x, y]);

					var tile = M.plot[y][x];
					if (tile[0] < 1) continue;

					var plant = M.plantsById[tile[0] - 1];
					if (!plant) continue;
					var age = tile[1];
					var isMature = age >= plant.mature;

					// Always secure any newly discovered locked seed once mature
					if (!plant.unlocked && isMature) {
						M.harvest(x, y, 1);
						continue;
					}

					// Harvest Bakeberry/Queenbeet during CpS buffs for massive payouts
					if (isMature && (plant.key === 'bakeberry' || plant.key === 'queenbeet') && Shimmers.hasActiveCpsBuff()) {
						M.harvest(x, y, 1);
						continue;
					}

					// Harvest mortal plants right before they die of old age
					if (!plant.immortal && isMature && age + (plant.ageTick + plant.ageTickR) * 1.5 >= 100) {
						M.harvest(x, y, 1);
						continue;
					}

					// Clear nuisance weeds once their seeds are already unlocked
					if (WEED_KEYS[plant.key] && plant.unlocked) {
						M.harvest(x, y, 1);
						continue;
					}

					if (isMature) matureCount++;
					else growingCount++;
				}
			}

			var goal = findNextBreedingGoal(M);

			// Soil choice: Wood chips when breeding with mature parents, Fertilizer when growing, Clay for passive production
			if (goal) {
				if (matureCount >= 2 && M.parent.amount >= 300) {
					setGardenSoil(M, 4); // Wood chips (3x mutation)
				} else if (M.parent.amount >= 50) {
					setGardenSoil(M, 1); // Fertilizer (3 min ticks)
				}
			} else if (growingCount > 0 && M.parent.amount >= 50) {
				setGardenSoil(M, 1);
			} else if (M.parent.amount >= 100) {
				setGardenSoil(M, 2); // Clay (+25% passive crop boost)
			}

			// Pass 2: plant breeding pattern or production field without spending > 10% of current bank
			if (goal) {
				// Plant parents on staggered coordinates leaving empty mutation tiles adjacent to both parents
				for (var i = 0; i < unlockedTiles.length; i++) {
					var tx = unlockedTiles[i][0];
					var ty = unlockedTiles[i][1];
					if (M.plot[ty][tx][0] >= 1) continue;

					// Checker-stripe spacing leaves maximal empty cells adjacent to both parent species
					var wantParent = null;
					if (ty % 3 === 1 && tx % 2 === 0) wantParent = goal.a;
					else if (ty % 3 === 1 && tx % 2 === 1) wantParent = goal.b;
					else if (unlockedTiles.length <= 6 && (tx + ty) % 2 === 0) wantParent = (i % 2 === 0 ? goal.a : goal.b);

					if (wantParent && M.canPlant(wantParent) && M.getCost(wantParent) <= Game.cookies * 0.1) {
						M.useTool(wantParent.id, tx, ty);
					}
				}
			} else {
				var crop = pickProductionPlant(M);
				if (crop) {
					for (var j = 0; j < unlockedTiles.length; j++) {
						var px = unlockedTiles[j][0];
						var py = unlockedTiles[j][1];
						if (M.plot[py][px][0] >= 1) continue;
						if (M.canPlant(crop) && M.getCost(crop) <= Game.cookies * 0.08) {
							M.useTool(crop.id, px, py);
						} else {
							break;
						}
					}
				}
			}
		}

		function step() {
			if (!Pilot.config.enabled) return;
			if (Game.OnAscend || Game.AscendTimer > 0 || Game.ascensionMode === 1) return;
			stepGrimoire();
			stepPantheon();
			stepMarket();
			stepGarden();
		}

		return {
			step: step,
			stepGrimoire: stepGrimoire,
			stepPantheon: stepPantheon,
			stepMarket: stepMarket,
			stepGarden: stepGarden
		};
	})();
