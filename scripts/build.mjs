import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const MODULE_ORDER = [
	'config.js',
	'perf.js',
	'clicker.js',
	'economy.js',
	'shimmers.js',
	'minigames.js',
	'progression.js',
	'ui.js',
	'main.js'
];

// Explicit allowlist for Steam Workshop uploads (Cookie Clicker zips the whole folder)
const WORKSHOP_ALLOWLIST = ['info.txt', 'main.js', 'thumbnail.png'];

const STEAM_LOCAL_MOD_DIR = process.env.CC_STEAM_MODS_DIR || path.join(
	process.env.HOME || '',
	'.local/share/Steam/steamapps/common/Cookie Clicker/resources/app/mods/local/CookiePilot'
);

function buildBundle() {
	const chunks = MODULE_ORDER.map((file) => {
		const fullPath = path.join(ROOT, 'src', file);
		const body = fs.readFileSync(fullPath, 'utf8').trimEnd();
		return `\t// --- ${file.replace(/\.js$/, '')} ---\n${body}`;
	});

	const banner = [
		'/*',
		' * CookiePilot - Autonomous autopilot mod for Cookie Clicker',
		' * Author: ancymon (https://ancymon.dev)',
		' * Source: https://github.com/ancym0n/CookiePilot',
		' * License: GPL-3.0-only',
		' */',
		'(function () {',
		"\t'use strict';",
		''
	].join('\n');

	const footer = '\n})();\n';
	const bundle = banner + chunks.join('\n\n') + footer;

	fs.mkdirSync(path.join(ROOT, 'mod'), { recursive: true });
	fs.writeFileSync(path.join(ROOT, 'mod', 'main.js'), bundle, 'utf8');
	return bundle;
}

function validateInfoTxt(infoPath) {
	const raw = fs.readFileSync(infoPath, 'utf8');
	const parsed = JSON.parse(raw);
	if (!parsed.Name || !parsed.ID) {
		throw new Error('info.txt missing required Name or ID');
	}
	if (!/^[a-zA-Z0-9 ]+$/.test(parsed.ID)) {
		throw new Error(`info.txt ID "${parsed.ID}" must contain only alphanumeric characters and spaces`);
	}
	return parsed;
}

function stageWorkshopDir(targetDir) {
	fs.rmSync(targetDir, { recursive: true, force: true });
	fs.mkdirSync(targetDir, { recursive: true });

	for (const file of WORKSHOP_ALLOWLIST) {
		const srcPath = path.join(ROOT, 'mod', file);
		if (!fs.existsSync(srcPath)) {
			if (file === 'thumbnail.png') {
				console.warn(`warn: ${srcPath} not found yet, skipping thumbnail`);
				continue;
			}
			throw new Error(`Missing required workshop file: ${srcPath}`);
		}
		if (file === 'info.txt') {
			validateInfoTxt(srcPath);
		}
		if (file === 'thumbnail.png') {
			const sizeMb = fs.statSync(srcPath).size / (1024 * 1024);
			if (sizeMb >= 1) {
				throw new Error(`thumbnail.png is ${sizeMb.toFixed(2)} MB (Steam Workshop limit is < 1 MB)`);
			}
		}
		fs.copyFileSync(srcPath, path.join(targetDir, file));
	}

	return fs.readdirSync(targetDir).sort();
}

const syncSteam = process.argv.includes('--sync-steam');
const bundle = buildBundle();
const distDir = path.join(ROOT, 'dist', 'workshop', 'CookiePilot');
const stagedFiles = stageWorkshopDir(distDir);

console.log(`Built mod/main.js (${(bundle.length / 1024).toFixed(1)} KB)`);
console.log(`Staged ${distDir}: ${stagedFiles.join(', ')}`);

if (syncSteam) {
	const parentDir = path.dirname(STEAM_LOCAL_MOD_DIR);
	if (fs.existsSync(parentDir)) {
		const synced = stageWorkshopDir(STEAM_LOCAL_MOD_DIR);
		console.log(`Synced Steam local mod ${STEAM_LOCAL_MOD_DIR}: ${synced.join(', ')}`);
	} else {
		console.warn(`Steam mods/local directory not found at ${parentDir}`);
	}
}
