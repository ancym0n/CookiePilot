import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WORKSHOP_DIR = path.join(ROOT, 'dist', 'workshop', 'CookiePilot');

test('Steam Workshop info.txt schema is valid for Cookie Clicker 2.053', () => {
	const infoPath = path.join(WORKSHOP_DIR, 'info.txt');
	assert.ok(fs.existsSync(infoPath), 'dist info.txt must exist');

	const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
	assert.equal(info.Name, 'CookiePilot');
	assert.equal(info.ID, 'cookiepilot');
	assert.match(info.ID, /^[a-zA-Z0-9 ]+$/);
	assert.equal(info.Author, 'ancymon');
	assert.equal(info.AllowSteamAchievs, 1);
	assert.ok(Number(info.GameVersion) >= 2.053);
	assert.match(info.Date, /^\d{2}\/\d{2}\/\d{4}$/);
});

test('Workshop staging folder strictly contains allowlisted files only', () => {
	const files = fs.readdirSync(WORKSHOP_DIR).sort();
	assert.deepEqual(files, ['info.txt', 'main.js', 'thumbnail.png']);

	const thumbBytes = fs.statSync(path.join(WORKSHOP_DIR, 'thumbnail.png')).size;
	assert.ok(thumbBytes > 1000 && thumbBytes < 1024 * 1024, `thumbnail.png size (${thumbBytes}B) must be < 1 MB`);
});

test('Bundled main.js parses cleanly and registers cookiepilot mod', () => {
	const bundlePath = path.join(WORKSHOP_DIR, 'main.js');
	execFileSync(process.execPath, ['--check', bundlePath]);

	const src = fs.readFileSync(bundlePath, 'utf8');
	assert.ok(src.includes("Game.registerMod(MOD_ID, Pilot)"), 'must register via Game.registerMod');
	assert.ok(src.includes("var MOD_ID = 'cookiepilot'"), 'MOD_ID must match info.txt ID');
});

test('Mod package directory contains no markdown or dev files', () => {
	const modFiles = fs.readdirSync(path.join(ROOT, 'mod')).sort();
	assert.deepEqual(modFiles, ['info.txt', 'main.js', 'thumbnail.png']);
	for (const f of modFiles) {
		assert.doesNotMatch(f, /\.md$/i);
	}
});
