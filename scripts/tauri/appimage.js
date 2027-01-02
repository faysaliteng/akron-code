#!/usr/bin/env node
'use strict';
// The AppImage. Tauri's way hands the whole app to linuxdeploy, and that tool writes a library path into every library
// it finds below usr/lib: the app's own files would no longer match their seal (seal.js) and the app would not start.
// It also stops at the first library whose needs this computer cannot meet. So linuxdeploy gets the shell without the
// app (it collects WebKit and GTK), the app goes in afterwards, unchanged, and the same packing tool runs once more.
//   node scripts/tauri/appimage.js [more arguments for `tauri bundle`]      after `tauri build --no-bundle`
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const CONF = path.join(ROOT, 'src-tauri', 'tauri.conf.json');

/** The app and what lies beside it, as `bundle.resources` places them, into an unpacked AppImage; checked by its seal. */
function fill(appDir, conf, from = path.dirname(CONF)) {
  const lib = path.join(appDir, 'usr', 'lib', conf.productName);
  for (const [src, to] of Object.entries(conf.bundle.resources)) fs.cpSync(path.resolve(from, src), path.join(lib, to), { recursive: true, dereference: true });
  const seal = fs.readFileSync(path.join(lib, 'app.seal'), 'utf8');
  if (require('./seal').list(path.join(lib, 'app')) !== seal) throw new Error('the app in the AppImage does not match its seal');
  return seal.split('\n').length - 1;
}

/**
 * linuxdeploy takes libraries of this computer (WebKitGTK, GTK and what they need) and puts the licence of each into
 * usr/share/doc; licenses/pages/linux.txt sends people there. What it left out is added here from the package that owns
 * the library. Without any the AppImage is not made. `owner`: the name of a library -> its package, '' when nobody knows.
 */
function libraryLicences(appDir, { docs = '/usr/share/doc', owner = ownerOf } = {}) {
  const doc = path.join(appDir, 'usr', 'share', 'doc'); const has = (d, p) => fs.existsSync(path.join(d, p, 'copyright')); const unknown = []; let added = 0;
  const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [e.name]));
  const libs = [...new Set(['lib', 'lib64'].flatMap((d) => walk(path.join(appDir, 'usr', d))).filter((n) => /\.so(?:\.|$)/.test(n)))].sort();
  for (const n of libs) {
    const p = owner(n); if (!p || !(has(doc, p) || has(docs, p))) { unknown.push(n); continue; }
    if (!has(doc, p)) { fs.mkdirSync(path.join(doc, p), { recursive: true }); fs.copyFileSync(path.join(docs, p, 'copyright'), path.join(doc, p, 'copyright')); added++; }
  }
  const told = fs.existsSync(doc) ? fs.readdirSync(doc).filter((p) => has(doc, p)).length : 0;
  if (!told) throw new Error('the AppImage has no licence of any library in usr/share/doc');
  console.log(`AppImage: the licences of ${told} library packages are in usr/share/doc (${added} added here), ${libs.length} libraries`);
  if (unknown.length) console.log(`::warning::AppImage: no licence found here for ${unknown.join(', ')}`);
  return { told, added, unknown };
}
function ownerOf(lib) {
  try { return String(execFileSync('dpkg-query', ['-S', `*/${lib}`], { stdio: ['ignore', 'pipe', 'ignore'] })).split('\n')[0].split(/[:,]/)[0]; } catch (_) { return ''; }
}

function make(args) {
  if (process.platform !== 'linux') throw new Error('an AppImage is made on Linux');
  const conf = require('./conf').read(args, { cwd: ROOT }); // the released app has another name than a test build
  const run = (cmd, a, env = {}) => execFileSync(cmd, a, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1', ...env } });
  run(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), 'bundle', ...args, '--config', JSON.stringify({ bundle: { resources: null } }), '--bundles', 'appimage']);
  const out = path.join(process.env.CARGO_TARGET_DIR || path.join(ROOT, 'src-tauri', 'target'), 'release', 'bundle', 'appimage');
  const image = fs.readdirSync(out).filter((f) => f.endsWith('.AppImage')).map((f) => path.join(out, f));
  if (image.length !== 1) throw new Error(`expected one AppImage in ${out}, found ${image.length}`);
  const appDir = path.join(out, `${conf.productName}.AppDir`);
  libraryLicences(appDir); // before the app goes in: its own libraries have their pages
  const files = fill(appDir, conf);
  fs.rmSync(image[0]);
  run(path.join(out, 'tools', 'linuxdeploy-plugin-appimage.AppImage'), ['--appdir', appDir], { LDAI_OUTPUT: image[0], ARCH: process.arch === 'arm64' ? 'aarch64' : 'x86_64' });
  console.log(`AppImage: ${path.basename(image[0])}, ${(fs.statSync(image[0]).size / 1e6).toFixed(1)} MB, ${files} files of the app under seal`);
}

module.exports = { fill, libraryLicences };
if (require.main === module) {
  try { make(process.argv.slice(2)); } catch (e) { console.error(`[tauri:appimage] ${e.message}`); process.exit(1); }
}
