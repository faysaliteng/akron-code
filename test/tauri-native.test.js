'use strict';
// The way from Node to the back end's Rust parts and back (electron/native, src-tauri/native). The library is made by
// scripts/tauri/native.js; without it only the fallback is tested, unless AKRON_NATIVE=1 asks for it.
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Worker } = require('worker_threads');

const ROOT = path.join(__dirname, '..');
const native = require('../electron/native');
const there = fs.existsSync(native.FILE) && process.env.AKRON_NATIVE !== '0';
const run = (code, env = {}) => execFileSync(process.execPath, ['-e', code], { cwd: ROOT, encoding: 'utf8', timeout: 15000, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });

test('without the library, or switched off, an area is null and the JavaScript way stays', () => {
  assert.strictEqual(run("console.log(require('./electron/native').area('example'))", { AKRON_NATIVE: '0' }).trim(), 'null');
  assert.strictEqual(native.area('no-such-area'), null);
  if (there) assert.strictEqual(run("console.log(require('./electron/native').area('example'))", { AKRON_NATIVE: '', AKRON_NATIVE_OFF: 'db,example' }).trim(), 'null');
});

test('every area in the Rust list has its file, its feature and its Node side', () => {
  const list = fs.readFileSync(path.join(ROOT, 'src-tauri/native/src/areas/mod.rs'), 'utf8').match(/areas! \{([^}]*)\}/)[1];
  const cargo = fs.readFileSync(path.join(ROOT, 'src-tauri/native/Cargo.toml'), 'utf8');
  const names = [...list.matchAll(/^\s*(?:#\[cfg\(feature = "(\w+)"\)\] )?(\w+),/gm)];
  assert.ok(names.length >= 5);
  for (const [, feature, name] of names) {
    const rust = fs.readFileSync(path.join(ROOT, `src-tauri/native/src/areas/${name}.rs`), 'utf8');
    if (name !== 'example') { assert.strictEqual(feature, name); assert.match(cargo, new RegExp(`^${name} = \\[`, 'm')); }
    const empty = /OPS: &\[Op\] = &\[\]/.test(rust);
    if (!empty && name !== 'example') assert.ok(fs.existsSync(path.join(ROOT, `electron/native/${name}.js`)), `electron/native/${name}.js`);
  }
});

test('a call, on this thread and on another, with its errors', { skip: !there }, async () => {
  const ex = native.area('example');
  assert.deepStrictEqual(ex.callSync('upper', { text: 'größe \u{1F600}' }), { text: 'GRÖSSE \u{1F600}' });
  assert.deepStrictEqual(await ex.call('upper', { text: 'a' }), { text: 'A' });
  assert.throws(() => ex.callSync('upper'), /'text' must be a string/);
  await assert.rejects(ex.call('upper'), /'text' must be a string/);
  await assert.rejects(ex.call('nothing'), /no operation 'example.nothing'/);
  // a fault inside Rust is an error for the caller, and the next call works
  await assert.rejects(ex.call('fault'), /on purpose/);
  assert.throws(() => ex.callSync('fault'), /on purpose/);
  assert.deepStrictEqual(ex.callSync('upper', { text: 'b' }), { text: 'B' });
  const many = await Promise.all(Array.from({ length: 500 }, (_, i) => ex.call('upper', { text: `x${i}` })));
  assert.deepStrictEqual(many.map((m) => m.text), Array.from({ length: 500 }, (_, i) => `X${i}`));
});

test('bytes go both ways', { skip: !there }, async () => {
  const ex = native.area('example');
  const big = Buffer.alloc(3 << 20, 1); big[0] = 9;
  for (const r of [ex.callSync('reverse', {}, big), await ex.call('reverse', {}, big)]) {
    assert.ok(Buffer.isBuffer(r));
    assert.strictEqual(r.length, big.length);
    assert.strictEqual(r[r.length - 1], 9);
  }
});

test('events arrive in order and end when stopped', { skip: !there }, async () => {
  const ex = native.area('example');
  const got = [];
  const { id } = ex.callSync('tick', { ms: 2 });
  // Listening alone does not keep Node running (electron/native/index.js), and the test runner of Node 22 does not either.
  await new Promise((resolve, reject) => {
    const limit = setTimeout(() => reject(new Error(`no end after ${got.length} events`)), 10000);
    ex.on('tick', (v) => { if (v.id === id) { got.push(v.n); if (v.n === 5) ex.callSync('stop', { id }); } });
    ex.on('end', (v) => { if (v.id === id) { clearTimeout(limit); resolve(); } });
  });
  assert.deepStrictEqual(got.slice(0, 5), [1, 2, 3, 4, 5]);
  assert.strictEqual(ex.callSync('stop', { id }), false);
});

test('Node ends by itself while something still sends, but not before an answer', { skip: !there }, () => {
  assert.strictEqual(run("const e=require('./electron/native').area('example');e.callSync('tick',{ms:5});e.on('tick',()=>{});console.log('done')").trim(), 'done');
  assert.strictEqual(run("require('./electron/native').area('example').call('upper',{text:'late'}).then((v)=>console.log(v.text))").trim(), 'LATE');
});

test('works in a worker thread, and the main thread goes on after the worker has ended', { skip: !there }, async () => {
  const w = new Worker(`const e=require(${JSON.stringify(path.join(ROOT, 'electron/native'))}).area('example');e.callSync('tick',{ms:1});require('worker_threads').parentPort.postMessage(e.callSync('upper',{text:'w'}).text)`, { eval: true });
  assert.strictEqual(await new Promise((resolve, reject) => { w.once('message', resolve); w.once('error', reject); }), 'W');
  await w.terminate();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(await native.area('example').call('upper', { text: 'm' }), { text: 'M' });
});

test('the finished library loads in a new process, and so does a copy signed again as the package does it', { skip: !there }, () => {
  const { loads } = require('../scripts/tauri/native');
  assert.strictEqual(loads(native.FILE), true);
  const copy = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-native-')), 'copy.node');
  fs.copyFileSync(native.FILE, copy);
  if (process.platform === 'darwin') execFileSync('/usr/bin/codesign', ['--force', '--options', 'runtime', '--timestamp=none', '--sign', '-', copy], { stdio: 'ignore' });
  assert.strictEqual(loads(copy), true);
});

test('idle time and permissions, as the stand-in for Electron answers them', { skip: !there }, () => {
  const os = require('../electron/native/os');
  const idle = os.idleSeconds();
  if (process.platform === 'linux') assert.strictEqual(idle, null); else assert.ok(Number.isInteger(idle) && idle >= 0, String(idle));
  assert.strictEqual(typeof os.accessibility(), 'boolean'); // never with a question: that would show on the screen
  assert.strictEqual(typeof os.screen(), 'boolean');
  const { powerMonitor, systemPreferences } = require('../src-tauri/sidecar/electron-shim/misc');
  assert.ok(Math.abs(powerMonitor.getSystemIdleTime() - (idle || 0)) <= 5);
  assert.match(systemPreferences.getMediaAccessStatus('screen'), /^(granted|denied)$/);
  assert.strictEqual(systemPreferences.isTrustedAccessibilityClient(false), os.accessibility());
});
