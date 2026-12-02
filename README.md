<div align="center">

![CookiePilot Banner](assets/banner.png)

<p>
  <a href="https://github.com/ancym0n/CookiePilot/releases"><img src="https://img.shields.io/badge/Version-1.1.0-d49836?labelColor=1b1511&style=for-the-badge" alt="Version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-5fc18c?labelColor=1b1511&style=for-the-badge" alt="GPLv3 License" /></a>
  <a href="https://ancymon.dev/CookiePilot/"><img src="https://img.shields.io/badge/Website-ancymon.dev-f7c96e?labelColor=1b1511&style=for-the-badge" alt="Website" /></a>
  <img src="https://img.shields.io/badge/Cookie_Clicker-v2.053-8a6a3a?labelColor=1b1511&style=for-the-badge" alt="Cookie Clicker 2.053" />
</p>

</div>

**CookiePilot** is an open-source Steam Workshop mod for **Cookie Clicker** (`v2.053`) that automates the full progression loop from zero cookies through late-game ascensions while keeping frame pacing locked to your monitor's native refresh rate.

Unlike simple `setInterval` clickers that tank frame times or buy whatever is cheapest, CookiePilot decouples rendering from Cookie Clicker's 30 Hz simulation, evaluates exact unbuffed marginal CpS + click-CpS payback across every building and upgrade, coordinates Golden Cookie and Grimoire combos, runs all four minigames, and handles prestige ascensions hands-free.

## Highlights

| Subsystem | What CookiePilot Does |
| --- | --- |
| **Native Refresh-Rate Engine** | Keeps `Game.fps` pinned to `30` so buffs, timers, and achievements stay vanilla-accurate while driving `Game.Draw()` on `requestAnimationFrame` with fractional interpolation and adaptive frame-budget throttling. |
| **Precision Auto-Clicker** | Frame-aligned accumulator hits an exact `50/s` (Cookie Clicker's native click cap) on 60/120/144/240 Hz monitors without timer polling or particle/audio floods. Optional overdrive presets (`150/s`, `300/s`) included. |
| **Payback Economy Engine** | Dry-runs `Game.CalculateGains()` without leaking CpS achievements or distorting `cookiesPsRawHighest`, picking optimal buildings and upgrades by `waitTime + paybackTime` with save-up lookahead, Lucky bank reserves, and safe upgrade blacklists (`Chocolate egg`, `Elder Covenant`, `Golden switch`). |
| **Shimmers & Wrinklers** | Pops Golden Cookies, Reindeer, Cookie Storms, and Fortune news tickers. Holds Wrath Cookies during active click combos so Clot/Ruin cannot break a combo, and protects Shiny Wrinklers automatically. |
| **All 4 Minigames** | **Grimoire** (Force the Hand of Fate during Frenzy / Building Specials + Godzamok sell-and-rebuy bursts), **Pantheon** (optimal spirit slotting), **Stock Market** (brokers, offices, mean-reversion trading around resting value), and **Garden** (soil switching, 34-plant mutation breeding, locked-seed & decay harvesting). |
| **Meta-Progression & Ascensions** | Harvests ripe Sugar Lumps, levels buildings in optimal order (`Wizard tower -> Temple -> Farm -> Bank -> Farm 9 -> Cursor 12 -> 100 lump bank`), evolves Santa, trains & pets Krumblor with optimal auras, rotates Seasons, cashes out Wrinklers + Earth Shatterer + Chocolate Egg, buys Heavenly Upgrades, sets Permanent Upgrade slots, and reincarnates automatically. |
| **Steam Achievements** | Ships with `"AllowSteamAchievs": 1` and routes every click through `Game.ClickCookie()` -> `Game.Earn()`, never triggering `Cheated cookies taste awful`. |

<div align="center">

![CookiePilot In-Game HUD](assets/screenshot.png)

</div>

## Installation

### Steam Workshop

1. Subscribe to **CookiePilot** on the Cookie Clicker Steam Workshop.
2. Launch Cookie Clicker, open **Options -> Manage mods**, make sure **CookiePilot** is enabled, and restart.

### Local Steam Mod (Manual)

1. Build the clean Workshop bundle or grab the files from `mod/`:
   ```bash
   npm run build
   ```
2. Copy `dist/workshop/CookiePilot/` (containing `info.txt`, `main.js`, and `thumbnail.png`) into:
   ```text
   <Steam>/steamapps/common/Cookie Clicker/resources/app/mods/local/CookiePilot/
   ```
   Or sync directly on Linux:
   ```bash
   npm run sync:steam
   ```
3. Enable **CookiePilot** under **Options -> Manage mods** and restart Cookie Clicker.

## Controls & HUD

- A collapsible **CookiePilot** panel appears in the lower-right of the middle column with live render FPS / frame time, click rate, next planned buy + ETA, prestige target, and quick toggles.
- Full per-subsystem settings live in **Options -> CookiePilot** (compatible with both vanilla Cookie Clicker and CCSE) and persist automatically inside your Cookie Clicker save and Steam Cloud.

## Development & Testing

```bash
npm run build        # Assemble src/* into mod/main.js and dist/workshop/CookiePilot/
npm run sync:steam   # Deploy allowlisted Workshop files to local Steam mods folder
npm run test:unit    # Run manifest, allowlist, and syntax checks
npm run test:e2e     # Run Playwright E2E suite against local Steam Cookie Clicker v2.053
npm test             # Run build + unit + E2E
```

A `Dockerfile` and `scripts/test-docker.sh` are included for containerized test runs.

## License

Released under the [GNU General Public License v3.0](LICENSE) by [ancymon](https://ancymon.dev).
