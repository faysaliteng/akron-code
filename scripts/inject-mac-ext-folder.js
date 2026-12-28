#!/usr/bin/env node
'use strict';
// Post-dist macOS packaging helper:
// Ensures both AkronCode-<ver>-arm64.zip AND AkronCode-<ver>-arm64.dmg ship
// a top-level "Akron Browser Bot" standalone extension folder alongside
// "Akron Code.app", without altering the .app bundle's code signatures.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execSync } = require('child_process');
const installer = require('../electron/browser-ext-installer');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const RELEASE_DIR = path.join(ROOT, 'release');
const VER = pkg.version || '1.5.0';

function sha512Base64(filePath) {
  const hash = crypto.createHash('sha512');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('base64');
}

// Item 80 (d): every file in the zip and dmg gets the same fixed time, so a file that did not change
// between two releases is byte-for-byte the same inside both archives (a CI checkout stamps every file
// with the build time), and an update can skip it (scripts/release/make-blockmaps.js).
const FIXED_TIME = new Date('2026-01-01T00:00:00Z');
function normalizeTimes(root, when = FIXED_TIME) {
  const walk = (p) => {
    const st = fs.lstatSync(p);
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    try { fs.lutimesSync(p, when, when); } catch (_) {}
  };
  walk(root);
}

// `output` 2 sends everything that is said to stderr (scripts/mac-sign.config.js: its caller reads stdout).
let output = 1;
const say = (...a) => (output === 2 ? console.error(...a) : console.log(...a));
function run(cmd, args = [], opts = {}) {
  return execFileSync(cmd, args, { stdio: ['ignore', output === 2 ? 2 : 'inherit', 'inherit'], ...opts });
}

// A Developer ID build: the app inside is already notarized and stapled (scripts/release/notarize.js);
// the disk image gets its own ticket too, before latest-mac.yml records its checksum. Only when the
// notarization login is configured; AKRON_NOTARIZE_DMG=0 skips it. A failure here leaves the dmg
// usable (the stapled app inside still passes Gatekeeper), so it warns instead of stopping the release.
function notarizeDmgIfConfigured(dmg, env = process.env, deps = {}) {
  const { macSigningPlan } = require('./release/signing');
  const plan = macSigningPlan(env);
  if (plan.mode !== 'developer-id' || !plan.notarize || env.AKRON_NOTARIZE_DMG === '0') return false;
  const notary = require('./release/notarize');
  try {
    notary.notarizeFile(dmg, env, deps);
    notary.stapleFile(dmg, deps);
    return true;
  } catch (e) {
    console.warn(`[inject-mac-ext-folder] dmg notarization skipped: ${e.message.split('\n')[0]}`);
    return false;
  }
}

// latest-mac.yml: what the updater and a new user's download are checked against. Written when both files are final.
function writeLatest(outDir, zipName, dmgName) {
  const zipOut = path.join(outDir, zipName);
  const dmgOut = path.join(outDir, dmgName);
  const latestMacYml = [
    `version: ${VER}`,
    'files:',
    `  - url: ${zipName}`,
    `    sha512: ${sha512Base64(zipOut)}`,
    `    size: ${fs.statSync(zipOut).size}`,
    `  - url: ${dmgName}`,
    `    sha512: ${sha512Base64(dmgOut)}`,
    `    size: ${fs.statSync(dmgOut).size}`,
    `path: ${zipName}`,
    `sha512: ${sha512Base64(zipOut)}`,
    `releaseDate: '${new Date().toISOString()}'`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'latest-mac.yml'), latestMacYml, 'utf8');
  say(`[inject-mac-ext-folder] Wrote ${path.join(outDir, 'latest-mac.yml')}`);
}

function main() {
  if (process.platform !== 'darwin') {
    console.log('[inject-mac-ext-folder] Non-darwin host — skipping.');
    return;
  }

  let arch = 'arm64';
  let macApp = path.join(RELEASE_DIR, 'mac-arm64', 'Akron Code.app');
  if (!fs.existsSync(macApp)) {
    macApp = path.join(RELEASE_DIR, 'mac', 'Akron Code.app');
    arch = 'x64';
  }
  if (!fs.existsSync(macApp)) {
    throw new Error(`Missing built macOS app in ${RELEASE_DIR}/mac-arm64 or ${RELEASE_DIR}/mac`);
  }
  packMac({ macApp, arch });
}

// The zip, the dmg and latest-mac.yml of a release out of a finished app. The app itself is copied, never changed.
function packMac({ macApp, arch, outDir = RELEASE_DIR, output: to = 1, notarizeDmg = true }) {
  output = to;
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mac-stage-'));
  const tmpKey = path.join(os.tmpdir(), `akron-stage-ext-key-${process.pid}.pem`);
  try {
    const stagedApp = path.join(stageDir, 'Akron Code.app');
    const stagedExt = path.join(stageDir, 'Akron Browser Bot');
    run('ditto', [macApp, stagedApp]);

    const synced = installer.syncStandaloneExtension({
      sourceDir: path.join(ROOT, 'resources', 'akron-browser-bot'),
      targetDir: stagedExt,
      keyPath: tmpKey,
      force: true,
    });
    if (!synced.ok) throw new Error(`syncStandaloneExtension failed: ${synced.error}`);

    // Verify codesign on staged app before repacking
    try {
      run('codesign', ['--verify', '--deep', '--strict', stagedApp]);
    } catch (err) {
      console.warn('[inject-mac-ext-folder] codesign note:', err.message);
    }

    normalizeTimes(stageDir);

    // Export standalone AkronBrowserBot-<extVer>.crx + .zip alongside app bundles
    const extVer = synced.version || '1.6.13';
    if (synced.crxPath && fs.existsSync(synced.crxPath)) {
      const crxDest = path.join(outDir, `AkronBrowserBot-${extVer}.crx`);
      fs.copyFileSync(synced.crxPath, crxDest);
      say(`[inject-mac-ext-folder] Exported ${crxDest}`);
    }
    const extZipDest = path.join(outDir, `AkronBrowserBot-${extVer}.zip`);
    if (fs.existsSync(extZipDest)) fs.unlinkSync(extZipDest);
    run('ditto', ['-c', '-k', '--sequesterRsrc', stagedExt, extZipDest]);
    say(`[inject-mac-ext-folder] Exported ${extZipDest}`);

    // 1. Rebuild release ZIP with top-level "Akron Code.app" + "Akron Browser Bot/"
    const zipName = `AkronCode-${VER}-${arch}.zip`;
    const zipOut = path.join(outDir, zipName);
    if (fs.existsSync(zipOut)) fs.unlinkSync(zipOut);
    run('ditto', ['-c', '-k', '--sequesterRsrc', stageDir, zipOut]);
    say(`[inject-mac-ext-folder] Updated ${zipOut} with Akron Code.app + Akron Browser Bot/`);

    // 2. Rebuild release DMG with Applications symlink + top-level "Akron Browser Bot/"
    const dmgName = `AkronCode-${VER}-${arch}.dmg`;
    const dmgOut = path.join(outDir, dmgName);
    const dmgTmp = path.join(outDir, `AkronCode-${VER}-${arch}.tmp.dmg`);
    if (fs.existsSync(dmgTmp)) fs.unlinkSync(dmgTmp);
    fs.symlinkSync('/Applications', path.join(stageDir, 'Applications'));
    run('hdiutil', [
      'create',
      '-volname', `Akron Code ${VER}`,
      '-srcfolder', stageDir,
      '-ov',
      '-format', 'ULMO', // macOS 10.15 and later; the same 1.8.71 has 386 MB in it and 803 MB in UDZO
      dmgTmp,
    ]);
    if (fs.existsSync(dmgOut)) fs.unlinkSync(dmgOut);
    fs.renameSync(dmgTmp, dmgOut);
    say(`[inject-mac-ext-folder] Updated ${dmgOut} with Akron Code.app + Applications + Akron Browser Bot/`);
    if (notarizeDmg) notarizeDmgIfConfigured(dmgOut);

    // 3. Emit latest-mac.yml for zero-rate-limit updater fallback
    writeLatest(outDir, zipName, dmgName);

    // Verify ZIP entries list both top-level items cleanly
    const entries = execSync(`unzip -Z -1 "${zipOut}" | cut -d/ -f1 | sort -u`, { encoding: 'utf8' });
    say('[inject-mac-ext-folder] ZIP top-level entries:\n' + entries.trim());
    return { zip: zipOut, dmg: dmgOut };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.rmSync(tmpKey, { force: true });
  }
}

if (require.main === module) main();
module.exports = { normalizeTimes, FIXED_TIME, notarizeDmgIfConfigured, packMac, writeLatest };
