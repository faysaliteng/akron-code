'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What goes into a package of the Rust version, and how it gets into the AppImage unchanged (docs/RUST-PORT.md, section 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appFiles } = require('../scripts/tauri/stage');
const { fill } = require('../scripts/tauri/appimage');
const seal = require('../scripts/tauri/seal');

const put = (root, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); } };
const folder = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-stage-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('a Linux package takes the native packages for glibc and leaves those for musl out', (t) => {
  const root = folder(t);
  const deps = ['watcher', 'watcher-linux-x64-glibc', 'watcher-linux-x64-musl', 'sharp-linuxmusl-x64', 'musl-names'];
  put(root, { 'package.json': JSON.stringify({ name: 'x', version: '1.0.0', dependencies: Object.fromEntries(deps.map((d) => [d, '1.0.0'])) }), 'electron/main.js': '1' });
  for (const d of deps) put(root, { [`node_modules/${d}/package.json`]: JSON.stringify({ name: d, version: '1.0.0' }), [`node_modules/${d}/a.node`]: d });
  const taken = (platform) => appFiles(root, { files: ['electron/**'] }, platform).map((f) => f.to).filter((f) => f.endsWith('a.node')).map((f) => f.split('/')[1]).sort();
  assert.deepEqual(taken('linux'), ['musl-names', 'watcher', 'watcher-linux-x64-glibc']);
  assert.equal(taken('darwin').length, deps.length);
});

test('the app goes into the AppImage as it was sealed; one other byte, or a file too many, stops the packing', (t) => {
  const root = folder(t); const appDir = path.join(root, 'X.AppDir');
  put(root, { '.tauri-stage/app/electron/main.js': 'main', '.tauri-stage/app/electron/native/a.node': 'native', '.tauri-stage/res/speech-engine/b.so': 'beside' });
  seal.write(path.join(root, '.tauri-stage/app'), path.join(root, '.tauri-stage/res/app.seal'), path.join(root, 'gen/seal.txt'));
  fs.chmodSync(path.join(root, '.tauri-stage/res/speech-engine/b.so'), 0o755);
  const conf = { productName: 'X (test)', bundle: { resources: require('../src-tauri/tauri.conf.json').bundle.resources } };
  const from = path.join(root, 'src-tauri');
  assert.equal(fill(appDir, conf, from), 2);
  const lib = path.join(appDir, 'usr/lib/X (test)');
  assert.equal(fs.readFileSync(path.join(lib, 'app/electron/native/a.node'), 'utf8'), 'native');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(lib, 'speech-engine/b.so')).mode & 0o777, 0o755);
  put(lib, { 'app/electron/extra.js': 'x' });
  assert.throws(() => fill(appDir, conf, from), /does not match its seal/);
  fs.rmSync(path.join(lib, 'app/electron/extra.js'));
  put(root, { '.tauri-stage/app/electron/main.js': 'Main' });
  assert.throws(() => fill(appDir, conf, from), /does not match its seal/);
});

test('no package is made by the way that changes the sealed files', () => {
  assert.ok(!require('../src-tauri/tauri.conf.json').bundle.targets.includes('appimage'));
  assert.match(require('../package.json').scripts['tauri:build:linux'], /scripts\/tauri\/appimage\.js$/);
});
