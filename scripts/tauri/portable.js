#!/usr/bin/env node
'use strict';
// Akron Code for Windows as one file without an installation: the files of the Store package's layout (scripts/tauri/msix.js),
// packed by NSIS into a launcher (src-tauri/portable.nsi). Tauri has no such package, and whoever has the portable copy of an
// earlier version is offered this file as its update.
//   node scripts/tauri/portable.js --out <file.exe> [--arch x64|arm64] [--target-dir <cargo target dir>] [--config <as for tauri>]
// Run on Windows after `release.js build` and `release.js bundle nsis` (which fetches NSIS).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const msix = require('./msix');

const TAURI = path.join(__dirname, '..', '..', 'src-tauri');

/** NSIS as Tauri fetched it (its folder's name has changed with Tauri's versions), else one that is installed. */
function makensis(env = process.env) {
  const tools = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'tauri') : '';
  const fetched = tools && fs.existsSync(tools) ? fs.readdirSync(tools).filter((n) => /^nsis/i.test(n)).sort().reverse().map((n) => path.join(tools, n)) : [];
  const places = [env.NSIS_PATH, ...fetched, path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'NSIS'), path.join(env.ProgramFiles || 'C:\\Program Files', 'NSIS')].filter(Boolean);
  const found = places.flatMap((d) => [path.join(d, 'makensis.exe'), path.join(d, 'Bin', 'makensis.exe')]).find((f) => fs.existsSync(f));
  if (!found) throw new Error(`no makensis.exe in ${places.join(', ')}${tools ? `; in ${tools}: ${fs.existsSync(tools) ? fs.readdirSync(tools).join(', ') || 'nothing' : 'not there'}` : ''}`);
  return found;
}

/** What belongs to the Store alone stays out. */
function clean(dir) {
  for (const n of ['AppxManifest.xml', 'Assets']) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  if (!fs.existsSync(path.join(dir, 'Akron Code.exe'))) throw new Error(`"Akron Code.exe" is not in ${dir}`);
  return dir;
}

function args({ version, layout, out }, slash = process.platform === 'win32' ? '/' : '-') {
  const def = { VERSION: version.split('-')[0], LAYOUT: layout, ICON: path.join(TAURI, 'icons', 'icon.ico'), OUT: out };
  return [`${slash}V2`, ...Object.entries(def).map(([k, v]) => `${slash}D${k}=${v}`), path.join(TAURI, 'portable.nsi')];
}

function main(argv = process.argv.slice(2)) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
  const out = path.resolve(opt('--out') || 'portable.exe'); const { version } = require('../../package.json');
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'akron-portable-'));
  try {
    const layout = clean(msix.main([...argv.filter((a, i) => a !== '--out' && argv[i - 1] !== '--out'), '--out', tmp, '--no-pack']));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    execFileSync(makensis(), args({ version, layout, out }), { stdio: 'inherit' });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(`[portable] ${out} ${fs.statSync(out).size} bytes`);
  return out;
}

module.exports = { makensis, clean, args, main };
if (require.main === module) { try { main(); } catch (e) { console.error(`[portable] ${e.message}`); process.exit(1); } }
