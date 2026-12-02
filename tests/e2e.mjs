import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MOD_DIR = path.join(ROOT, 'dist', 'workshop', 'CookiePilot');
const CC_APP_DIR = process.env.CC_APP_DIR || path.join(
	process.env.HOME || '',
	'.local/share/Steam/steamapps/common/Cookie Clicker/resources/app'
);

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'application/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.ico': 'image/x-icon',
	'.mp3': 'audio/mpeg',
	'.ogg': 'audio/ogg',
	'.ttf': 'font/ttf',
	'.json': 'application/json',
	'.txt': 'text/plain; charset=utf-8'
};

function startGameServer() {
	return new Promise((resolve) => {
		const server = http.createServer((req, res) => {
			const cleanUrl = (req.url || '/').split('?')[0];

			// Serve staged Workshop mod under /mod/
			if (cleanUrl.startsWith('/mod/')) {
				const rel = cleanUrl.slice('/mod/'.length);
				const filePath = path.join(MOD_DIR, path.normalize(rel));
				if (filePath.startsWith(MOD_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
					const ext = path.extname(filePath).toLowerCase();
					res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
					fs.createReadStream(filePath).pipe(res);
					return;
				}
				res.writeHead(404);
				res.end('Not found');
				return;
			}

			// Serve Cookie Clicker resources/app/*
			const targetRel = cleanUrl === '/' ? '/src/index.html' : cleanUrl;
			const fullPath = path.join(CC_APP_DIR, path.normalize(targetRel));
			if (fullPath.startsWith(CC_APP_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
				const ext = path.extname(fullPath).toLowerCase();
				res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
				fs.createReadStream(fullPath).pipe(res);
				return;
			}

			res.writeHead(404);
			res.end('Not found');
		});

		server.listen(0, '127.0.0.1', () => {
			const addr = server.address();
			resolve({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}/src/index.html` });
		});
	});
}

async function loadPlaywright() {
	try {
		return await import('playwright');
	} catch {}

	const miseRoot = path.join(process.env.HOME || '', '.local/share/mise/installs/playwright');
	const candidates = [
		path.join(ROOT, 'node_modules/playwright'),
		path.join(miseRoot, 'latest/node_modules/playwright'),
		path.join(miseRoot, 'latest/lib/node_modules/playwright')
	];
	if (fs.existsSync(miseRoot)) {
		for (const entry of fs.readdirSync(miseRoot)) {
			candidates.push(path.join(miseRoot, entry, 'node_modules/playwright'));
			candidates.push(path.join(miseRoot, entry, 'lib/node_modules/playwright'));
		}
	}
	for (const cand of candidates) {
		if (fs.existsSync(path.join(cand, 'package.json'))) {
			const req = createRequire(path.join(cand, 'package.json'));
			return req(cand);
		}
	}
	throw new Error('Playwright not found. Install it with `npm i -D playwright` or via Docker.');
}

async function runTests() {
	assert.ok(fs.existsSync(path.join(CC_APP_DIR, 'src/main.js')), `Cookie Clicker not found at ${CC_APP_DIR}`);
	assert.ok(fs.existsSync(path.join(MOD_DIR, 'main.js')), `Built mod not found at ${MOD_DIR}/main.js`);

	const infoTxt = JSON.parse(fs.readFileSync(path.join(MOD_DIR, 'info.txt'), 'utf8'));
	const { server, url } = await startGameServer();
	const { chromium } = await loadPlaywright();

	const launchOpts = {
		headless: true,
		args: ['--no-sandbox', '--disable-dev-shm-usage']
	};
	if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
		launchOpts.executablePath = process.env.CHROMIUM_PATH;
	} else if (!fs.existsSync(chromium.executablePath()) && fs.existsSync('/usr/bin/chromium')) {
		launchOpts.executablePath = '/usr/bin/chromium';
	}

	const browser = await chromium.launch(launchOpts);

	const pageErrors = [];
	const consoleErrors = [];

	try {
		const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
		const page = await context.newPage();

		page.on('pageerror', (err) => {
			const msg = String(err);
			// Ignore Chromium headless WebAudio autoplay interruption from Cookie Clicker's own music player
			if (/play\(\) request was interrupted/i.test(msg)) return;
			pageErrors.push(msg);
			console.error('[pageerror]', err);
		});
		page.on('console', (msg) => {
			if (msg.type() === 'error') consoleErrors.push(msg.text());
		});

		// Emulate Electron preload.js + start.js Steam IPC bridge so steam.js loads our mod identically to Steam
		await page.addInitScript((modInfo) => {
			try { window.localStorage.setItem('CookieClickerLang', 'EN'); } catch {}
			let recvHandler = null;
			let savedData = '';
			window.api = {
				send: function (_channel, req) {
					const id = typeof req === 'string' ? req : req.id;
					const cb = typeof req === 'object' ? req.callback : 0;
					const reply = (resId, data) => {
						if (recvHandler) {
							setTimeout(() => recvHandler({ id: resId, data, callback: cb }), 0);
						}
					};
					if (id === 'init bridge') reply('greenworks loaded', { DEV: 0, BETA: 0, timesLoaded: 1 });
					else if (id === 'sync mods') reply('mods synced', []);
					else if (id === 'load mods') {
						reply('mods loaded', [{
							local: true,
							dir: '/mod',
							path: 'CookiePilot',
							infoFile: '/mod/info.txt',
							jsFile: '/mod/main.js',
							info: modInfo,
							id: modInfo.ID,
							disabled: false,
							dependencies: [],
							workshop: false
						}]);
					} else if (id === 'cloud read') reply('cloud read', 0);
					else if (id === 'load') reply('load', savedData || 0);
					else if (id === 'save') { savedData = req.data || ''; reply('saved', 0); }
					else if (id === 'cloud save') reply('cloud saved', 0);
					else if (id === 'cloud check') reply('cloud off', 0);
					else if (id === 'get playersN') reply('data', { playersN: 100 });
					else if (id === 'ping') reply('ping', req);
				},
				receive: function (_channel, fn) {
					recvHandler = fn;
				}
			};
		}, infoTxt);

		await page.goto(url, { waitUntil: 'domcontentloaded' });

		// Wait until Cookie Clicker and CookiePilot finish booting
		await page.waitForFunction(() => (
			typeof Game !== 'undefined' &&
			Game.ready === 1 &&
			Game.mods &&
			Game.mods['cookiepilot'] &&
			Game.mods['cookiepilot'].initialized === true
		), { timeout: 20000 });

		console.log('[1/6] Boot + Steam mod loader registration: PASS');

		// 1. Fresh-save autonomous clicking + smart buying + native refresh-rate perf
		await page.waitForTimeout(3500);
		const bootStats = await page.evaluate(() => {
			const diag = Game.mods['cookiepilot'].getDiagnostics();
			return {
				fpsGame: Game.fps,
				allowAchievs: typeof Steam !== 'undefined' ? Steam.allowSteamAchievs : true,
				cheated: Game.HasAchiev('Cheated cookies taste awful'),
				clicks: Game.cookieClicks,
				cookiesEarned: Game.cookiesEarned,
				buildingsOwned: Game.BuildingsOwned,
				upgradesOwned: Game.UpgradesOwned,
				hudExists: !!document.getElementById('cookiepilot-hud'),
				diag
			};
		});

		console.log('      Fresh-save 3.5s snapshot:', JSON.stringify(bootStats));
		assert.equal(bootStats.fpsGame, 30, 'Game.fps must stay 30 for vanilla physics accuracy');
		assert.equal(bootStats.allowAchievs, true, 'AllowSteamAchievs must keep Steam achievements enabled');
		assert.equal(bootStats.cheated, 0, 'Must never trigger Cheated cookies taste awful');
		assert.ok(bootStats.clicks >= 150, `Expected near-50 CPS auto-clicking (>=150 clicks in 3.5s), got ${bootStats.clicks}`);
		assert.ok(bootStats.diag.clicker.cps >= 45 && bootStats.diag.clicker.cps <= 55, `Expected ~50 CPS at 60Hz, got ${bootStats.diag.clicker.cps}`);
		assert.ok(bootStats.buildingsOwned >= 1, `Expected autonomous building purchases, got ${bootStats.buildingsOwned}`);
		assert.ok(bootStats.hudExists, 'Floating HUD must be mounted');
		assert.equal(bootStats.diag.perf.active, true, 'Native refresh-rate PerfEngine must be active');
		assert.ok(bootStats.diag.perf.frameMs < 25, `Render frame time should stay fast, got ${bootStats.diag.perf.frameMs}ms`);
		console.log('[2/6] Auto-clicker, Economy brain & Native-Hz renderer: PASS');

		// Test Overdrive clicker mode (150 CPS) + rAF-stall watchdog resilience
		await page.evaluate(() => {
			Game.mods['cookiepilot'].setClickRate(150);
		});
		const clicksBeforeOD = await page.evaluate(() => Game.cookieClicks);
		await page.waitForTimeout(1200);
		const clicksAfterOD = await page.evaluate(() => Game.cookieClicks);
		const odDelta = clicksAfterOD - clicksBeforeOD;
		console.log(`      Overdrive 150/s delta in 1.2s: ${odDelta} clicks`);
		assert.ok(odDelta >= 120, `Expected >=120 clicks in overdrive 150/s, got ${odDelta}`);

		// Simulate rAF stopping while Game.visible stays true (e.g. Wayland workspace switch)
		const stallBefore = await page.evaluate(() => {
			window.__origRAF = window.requestAnimationFrame;
			window.__heldRAFs = [];
			window.requestAnimationFrame = (cb) => { window.__heldRAFs.push(cb); return 1; };
			return Game.cookieClicks;
		});
		await page.waitForTimeout(900);
		const stallAfter = await page.evaluate(() => {
			window.requestAnimationFrame = window.__origRAF;
			const held = window.__heldRAFs || [];
			window.__heldRAFs = [];
			held.forEach((cb) => window.requestAnimationFrame(cb));
			return Game.cookieClicks;
		});
		const stallDelta = stallAfter - stallBefore;
		console.log(`      rAF-stall click resilience (0.9s): ${stallDelta} clicks`);
		assert.ok(stallDelta >= 70, `Clicker must keep running when rAF stalls, got ${stallDelta}`);

		// Instant smart burst buying check: inject a cookie windfall and verify immediate multi-item spend
		const burstResult = await page.evaluate(async () => {
			const bBefore = Game.BuildingsOwned;
			const uBefore = Game.UpgradesOwned;
			Game.Earn(1e9);
			await new Promise((r) => setTimeout(r, 600));
			return {
				buildingsBought: Game.BuildingsOwned - bBefore,
				upgradesBought: Game.UpgradesOwned - uBefore
			};
		});
		console.log('      Instant smart burst (0.6s after 1e9 windfall):', JSON.stringify(burstResult));
		assert.ok(burstResult.buildingsBought >= 40, `Expected instant bulk building purchases (>=40), got ${burstResult.buildingsBought}`);
		assert.ok(burstResult.upgradesBought >= 5, `Expected instant upgrade sweep (>=5), got ${burstResult.upgradesBought}`);

		await page.evaluate(() => Game.mods['cookiepilot'].setClickRate(50));

		// 2. Shimmers (Golden, Reindeer, Wrath combo protection), Fortune ticker, Shiny Wrinkler protection
		const shimmerResults = await page.evaluate(async () => {
			const goldenBefore = Game.goldenClicks;
			const reindeerBefore = Game.reindeerClicked;

			const g = new Game.shimmer('golden', { noWrath: true });
			g.spawnLead = 1;
			const r = new Game.shimmer('reindeer');
			r.spawnLead = 1;
			await new Promise((res) => setTimeout(res, 250));

			const goldenAfter = Game.goldenClicks;
			const reindeerAfter = Game.reindeerClicked;
			const bothRemoved = !Game.shimmers.includes(g) && !Game.shimmers.includes(r);

			// Activate Click frenzy and spawn a Wrath cookie: bot should hold off popping Wrath during click combo
			Game.gainBuff('click frenzy', 10, 777);
			const wrath = new Game.shimmer('golden', { wrath: true });
			await new Promise((r) => setTimeout(r, 250));
			const wrathKeptDuringCombo = Game.shimmers.includes(wrath) && wrath.life > 0;

			// Clear click frenzy: wrath cookie should now be popped
			Game.killBuff('Click frenzy');
			await new Promise((r) => setTimeout(r, 250));
			const wrathPoppedAfterCombo = !Game.shimmers.includes(wrath);

			// Verify Chocolate egg is never bought by regular economy loop
			Game.Earn(1e9);
			Game.Unlock('Chocolate egg');
			await new Promise((r) => setTimeout(r, 400));
			const chocEggSaved = !Game.Has('Chocolate egg');

			// Verify Shiny wrinkler protection
			Game.elderWrath = 3;
			const w0 = Game.wrinklers[0];
			w0.phase = 2; w0.type = 1; w0.hp = Game.wrinklerHP * 3; w0.sucked = 1e8;
			await new Promise((r) => setTimeout(r, 300));
			const shinySurvived = w0.phase === 2 && w0.hp > 0;
			w0.phase = 0; w0.type = 0; w0.sucked = 0; Game.elderWrath = 0;

			return {
				goldenPopped: goldenAfter > goldenBefore && bothRemoved,
				reindeerPopped: reindeerAfter > reindeerBefore && bothRemoved,
				wrathKeptDuringCombo,
				wrathPoppedAfterCombo,
				chocEggSaved,
				shinySurvived
			};
		});

		console.log('      Shimmer/Wrinkler/Blacklist checks:', JSON.stringify(shimmerResults));
		assert.equal(shimmerResults.goldenPopped, true);
		assert.equal(shimmerResults.reindeerPopped, true);
		assert.equal(shimmerResults.wrathKeptDuringCombo, true);
		assert.equal(shimmerResults.wrathPoppedAfterCombo, true);
		assert.equal(shimmerResults.chocEggSaved, true);
		assert.equal(shimmerResults.shinySurvived, true);
		console.log('[3/6] Shimmers, combo safety, upgrade blacklist & Shiny protection: PASS');

		// 3. Sugar Lumps + All 4 Minigames (Grimoire, Pantheon, Stock Market, Garden)
		await page.evaluate(() => {
			Game.Earn(1e15);
			['Cursor', 'Grandma', 'Farm', 'Mine', 'Factory', 'Bank', 'Temple', 'Wizard tower'].forEach((name) => {
				const b = Game.Objects[name];
				if (b.amount < 10) b.getFree(10 - b.amount);
			});
			Game.lumps = 10;
			Game.lumpsTotal = 10;
			Game.prefs.askLumps = 1; // Ensure bot handles askLumps without hanging on a modal
		});

		// Let Progression spend lumps across Wizard tower, Temple, Farm, Bank (runs every 3s -> wait 13s or trigger directly)
		await page.waitForFunction(() => (
			Game.Objects['Wizard tower'].level >= 1 &&
			Game.Objects['Temple'].level >= 1 &&
			Game.Objects['Farm'].level >= 1 &&
			Game.Objects['Bank'].level >= 1 &&
			Game.isMinigameReady(Game.Objects['Wizard tower']) &&
			Game.isMinigameReady(Game.Objects['Temple']) &&
			Game.isMinigameReady(Game.Objects['Farm']) &&
			Game.isMinigameReady(Game.Objects['Bank'])
		), { timeout: 20000 });

		const minigameResults = await page.evaluate(async () => {
			// Verify no stray askLumps modal
			const promptOpen = !!Game.promptOn;

			// Grimoire: give Frenzy + full magic and clear golden cookies -> should cast Force the Hand of Fate
			const wt = Game.Objects['Wizard tower'].minigame;
			wt.magic = wt.magicM;
			Game.killShimmers();
			Game.gainBuff('frenzy', 30, 7);
			const castsBefore = wt.spellsCastTotal;

			// Stock Market: force good 0 low to buy, then check later
			const mkt = Game.Objects['Bank'].minigame;
			mkt.goodsById[0].active = true;
			mkt.goodsById[0].val = 3;
			mkt.goodsById[0].vals = [3, 2.8];
			mkt.goodsById[0].last = 0;

			// Garden: place a mature locked thumbcorn at an unlocked tile (2,2) -> should harvest & unlock seed
			const grd = Game.Objects['Farm'].minigame;
			const tc = grd.plants['thumbcorn'];
			grd.lockSeed(tc);
			grd.plot[2][2] = [tc.id + 1, tc.mature + 2];

			// Wait for minigame loops (Pantheon/Garden 15s, Market 10s, Grimoire 1s)
			await new Promise((r) => setTimeout(r, 16000));

			const castsAfter = wt.spellsCastTotal;
			const boughtStock = mkt.goodsById[0].stock > 0;
			const seedUnlocked = !!grd.plants['thumbcorn'].unlocked;

			// Now spike stock price to trigger sell
			if (mkt.goodsById[0].stock > 0) {
				mkt.goodsById[0].last = 0;
				mkt.goodsById[0].val = 250;
				mkt.goodsById[0].vals = [250, 260];
			}
			await new Promise((r) => setTimeout(r, 11000));
			const soldForProfit = mkt.goodsById[0].stock === 0 && mkt.profit > 0;

			const pan = Game.Objects['Temple'].minigame;
			const spiritsSlotted = pan.slot.filter((s) => s !== -1).length;

			return {
				promptOpen,
				fthofCast: castsAfter > castsBefore,
				spiritsSlotted,
				boughtStock,
				soldForProfit,
				seedUnlocked
			};
		});

		console.log('      Minigames check:', JSON.stringify(minigameResults));
		assert.equal(minigameResults.promptOpen, false, 'askLumps must not leave a blocking prompt');
		assert.equal(minigameResults.fthofCast, true, 'Grimoire should cast Force the Hand of Fate during Frenzy');
		assert.ok(minigameResults.spiritsSlotted >= 1, 'Pantheon should slot optimal spirits');
		assert.equal(minigameResults.boughtStock, true, 'Stock Market should buy deeply discounted stock');
		assert.equal(minigameResults.soldForProfit, true, 'Stock Market should sell spiked stock for profit');
		assert.equal(minigameResults.seedUnlocked, true, 'Garden should harvest mature locked seed');
		console.log('[4/6] Sugar lumps & all 4 minigames (Grimoire, Pantheon, Market, Garden): PASS');

		// 4. Santa + Dragon + Full Autonomous Ascension + Heavenly Upgrades + Reincarnation
		await page.evaluate(() => {
			Game.Earn(1e24); // > 365 Prestige (365^3 * 1e12 = ~4.86e19)
			Game.killBuffs();
			Game.Unlock('A festive hat');
			Game.Upgrades['A festive hat'].buy(1);
		});

		// Wait for full autonomous Ascension -> Heavenly Upgrades -> Reincarnate back to mortal world
		await page.waitForFunction(() => (
			Game.resets >= 1 &&
			Game.OnAscend === 0 &&
			Game.AscendTimer === 0 &&
			Game.Has('Legacy')
		), { timeout: 25000 });

		const ascendResult = await page.evaluate(() => ({
			resets: Game.resets,
			hasLegacy: !!Game.Has('Legacy'),
			hasDragonUnlock: !!Game.Has('How to bake your dragon'),
			hasHeavenlyCookies: !!Game.Has('Heavenly cookies'),
			heavenlyChipsSpent: Game.heavenlyChipsSpent,
			cheated: Game.HasAchiev('Cheated cookies taste awful')
		}));

		console.log('      Ascension cycle result:', JSON.stringify(ascendResult));
		assert.ok(ascendResult.resets >= 1);
		assert.equal(ascendResult.hasLegacy, true);
		assert.equal(ascendResult.hasHeavenlyCookies, true);
		assert.equal(ascendResult.hasDragonUnlock, true);
		assert.ok(ascendResult.heavenlyChipsSpent > 0);
		assert.equal(ascendResult.cheated, 0);
		console.log('[5/6] Full autonomous Ascension, Heavenly Upgrades & Reincarnation: PASS');

		// 5. Options Menu integration & Save/Load persistence
		const uiAndSave = await page.evaluate(() => {
			Game.ShowMenu('prefs');
			const menuText = l('menu').textContent || '';
			const hasOptionsSection = menuText.includes('CookiePilot') && menuText.includes('Native Refresh Rate');

			const mod = Game.mods['cookiepilot'];
			mod.setClickRate(25);
			const saved = mod.save();
			mod.setClickRate(50);
			mod.load(saved);
			const restoredRate = mod.config.clickRate;

			Game.ShowMenu('');
			return { hasOptionsSection, restoredRate, savedLen: saved.length };
		});

		console.log('      UI & Save/Load:', JSON.stringify(uiAndSave));
		assert.equal(uiAndSave.hasOptionsSection, true);
		assert.equal(uiAndSave.restoredRate, 25);
		assert.ok(uiAndSave.savedLen > 20);
		console.log('[6/6] Options menu integration & save persistence: PASS');

		assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
		const realConsoleErrors = consoleErrors.filter((e) => !/favicon|ERR_FILE_NOT_FOUND|404/i.test(e));
		assert.equal(realConsoleErrors.length, 0, `Unexpected console errors: ${realConsoleErrors.join(' | ')}`);

		console.log('\nALL E2E CHECKS PASSED WITH ZERO ERRORS.');
	} finally {
		await browser.close();
		server.close();
	}
}

runTests().catch((err) => {
	console.error(err);
	process.exit(1);
});
