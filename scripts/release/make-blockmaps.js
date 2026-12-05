#!/usr/bin/env node
'use strict';
// Item 80 (d): a `<installer>.blockmap` next to every Akron Code installer, so an update downloads only the
// parts that changed (electron/update-delta.js). The map is electron-builder's own (app-builder-lib
// buildBlockMap: content-defined chunks, gzip JSON, version 2), so the files electron-builder already wrote
// (the NSIS setup's) and the ones made here (the Mac zip and dmg that scripts/inject-mac-ext-folder.js
// rebuilds, the AppImage and tar.gz) all read the same way.
//
//   node scripts/release/make-blockmaps.js release        (CI, after packaging; skips maps that exist)
//
// The maps go into CI's checksum list with the installers (they are small: ~2 MB for a 500 MB zip).
const fs = require('fs');
const path = require('path');

const INSTALLER_RE = /^AkronCode-[0-9][0-9A-Za-z._+-]*\.(?:dmg|zip|exe|AppImage|tar\.gz)$/;

/** The installers in `dir` that should carry a blockmap (never the browser-extension zip or crx). */
function installersIn(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  // The portable .exe is never an update (electron/updater.js picks the setup), so it gets no map.
  return names.filter((n) => INSTALLER_RE.test(n) && !/\.tmp\.|-portable-/.test(n)).sort();
}

async function makeBlockmaps(dir, { force = false, build = null } = {}) {
  const buildBlockMap = build || require('app-builder-lib/out/targets/blockmap/blockmap').buildBlockMap;
  const made = [];
  for (const name of installersIn(dir)) {
    const file = path.join(dir, name);
    const out = file + '.blockmap';
    if (!force && fs.existsSync(out)) continue;
    await buildBlockMap(file, 'gzip', out);
    made.push({ name: name + '.blockmap', bytes: fs.statSync(out).size, of: fs.statSync(file).size });
  }
  return made;
}

module.exports = { makeBlockmaps, installersIn, INSTALLER_RE };

if (require.main === module) {
  const dir = path.resolve(process.argv[2] || 'release');
  makeBlockmaps(dir, { force: process.argv.includes('--force') }).then((made) => {
    for (const m of made) console.log(`[blockmap] ${m.name}: ${(m.bytes / 1e6).toFixed(1)} MB for ${(m.of / 1e6).toFixed(0)} MB`);
    if (!made.length) console.log('[blockmap] nothing to do in ' + dir);
  }).catch((e) => { console.error('[blockmap] ' + (e && e.message || e)); process.exit(1); });
}
