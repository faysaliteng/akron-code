'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 9 Dec 2026: "the app is not smooth on windows 11 at all. it is fine on macbook".
// Measured in the Windows 11 VM (1.7.76, debug log): main-process freezes of 1-2.2 s at launch
// (REA's `node -v` through execFileSync: slow-timer main.js:1540, 1212 ms), launch-time CLI updates
// at normal priority next to the window, and software rendering (display-only adapter) where every
// glow, pulse and carbon stripe is drawn by the CPU.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

test('a GPU crash no longer means software rendering for ever', () => {
  const { crashStillCounts, CRASH_TTL } = require('../electron/gpu-safe');
  const now = Date.parse('2026-12-09T12:00:00Z');
  const at = new Date(now - 3600_000).toISOString();
  assert.strictEqual(crashStillCounts({ crashed: true, at, version: '1.7.77' }, { version: '1.7.77', now }), true, 'same version, an hour ago');
  assert.strictEqual(crashStillCounts({ crashed: true, at, version: '1.7.76' }, { version: '1.7.77', now }), false, 'a new version tries the GPU again');
  assert.strictEqual(crashStillCounts({ crashed: true, at }, { version: '1.7.77', now }), false, 'an old flag without a version is dropped');
  const old = new Date(now - CRASH_TTL - 1000).toISOString();
  assert.strictEqual(crashStillCounts({ crashed: true, at: old, version: '1.7.77' }, { version: '1.7.77', now }), false, 'expires');
  assert.strictEqual(crashStillCounts(null, { version: '1.7.77', now }), false);
  assert.match(read('electron', 'gpu-safe.js'), /version: app\.getVersion\(\) \}\)\);/, 'the flag records the version');
});

test('the window learns when it is drawn without GPU compositing', () => {
  const { softGfx } = require('../electron/gpu-safe');
  assert.strictEqual(softGfx({ disable: true }, null), true);
  assert.strictEqual(softGfx({ disable: false }, { gpu_compositing: 'disabled_software' }), true);
  assert.strictEqual(softGfx({ disable: false }, { gpu_compositing: 'unavailable_software' }), true);
  assert.strictEqual(softGfx({ disable: false }, { gpu_compositing: 'enabled' }), false);
  assert.strictEqual(softGfx({ disable: false }, null), false, 'unknown: keep the full look');
  assert.match(read('electron', 'gpu-safe.js'), /ipcMain\.handle\('autobot:softGfx'/);
  assert.match(read('electron', 'preload.js'), /softGfx: \(\) => ipcRenderer\.invoke\('autobot:softGfx'\)/);
  assert.match(read('src', 'main.jsx'), /softGfx\?\.\(\)\.then\(\(on\) => \{ if \(on\) document\.documentElement\.classList\.add\('soft-gfx'\)/);
});

test('soft-gfx.css drops what the CPU would redraw every frame, keeps what shows life', () => {
  const css = read('src', 'styles', 'soft-gfx.css');
  assert.match(css, /backdrop-filter: none !important/);
  for (const t of ['--cf-weave', '--cf-card', '--cf-bar', '--cf-inset']) {
    const m = new RegExp(`html\\.soft-gfx\\[data-surface="emerald-carbon"\\] \\{[^}]*${t}: (#[0-9a-f]{6}|rgba\\([^)]*\\));`).exec(css);
    assert.ok(m, `${t} is a flat colour`);
  }
  assert.ok(!/repeating-linear-gradient/.test(css), 'no stripes');
  assert.match(css, /\.composer\.is-streaming \{\s*animation: none;/);
  assert.match(css, /\.thinkblock\.streaming \.think-verb \{\s*animation: none;/);
  assert.match(css, /\.logo-live \{ animation: none; filter: none; \}/);
  assert.match(css, /animation: soft-gfx-blink/, 'working dots still blink');
  assert.ok(!/\.spin\b[^{]*\{[^}]*animation: none/.test(css), 'spinners keep turning (nothing may look stuck)');
});

test('REA finds Node without blocking the main thread', async () => {
  const rea = read('electron', 'rea.js');
  assert.match(rea, /async function resolveNodeRuntimeAsync/);
  assert.match(rea, /inflightConnect = \(async \(\) => \{\n    await readyToStart\(opts\);/);
  assert.match(rea, /async function runCli\(cliArgs, opts = \{\}\) \{\n  await readyToStart\(opts\);/);
  assert.match(rea, /async function readyToStart\(opts\) \{\n  await resolveNodeRuntimeAsync\(\);/, 'the search that does not block comes first');
  assert.match(read('electron', 'main.js'), /setTimeout\(\(\) => \{ try \{ rea\.resolveNodeRuntimeAsync\(\)\.catch/); // REA itself starts with the first turn that asks for it (perf budgets, 11 Dec)
  const hit = await require('../electron/rea').resolveNodeRuntimeAsync({ force: true });
  assert.ok(hit === null || (hit.nodePath && /^v\d+/.test(hit.version)));
});

test('upkeep processes run below the window priority', () => {
  const { lowerPriority } = require('../electron/runtimes');
  const calls = [];
  const fakeOs = { constants: { priority: { PRIORITY_BELOW_NORMAL: 10 } }, setPriority: (pid, p) => calls.push([pid, p]) };
  assert.strictEqual(lowerPriority({ pid: 42 }, fakeOs), true);
  assert.deepStrictEqual(calls, [[42, 10]]);
  assert.strictEqual(lowerPriority({}, fakeOs), false, 'no pid (spawn failed): nothing to do');
  assert.strictEqual(lowerPriority({ pid: 1 }, { constants: fakeOs.constants, setPriority: () => { throw new Error('EPERM'); } }), false);
  assert.match(read('electron', 'runtimes.js'), /lowerPriority\(child\);/);
  assert.match(read('electron', 'rea.js'), /lowerPriority\(proc\)/);
  assert.match(read('electron', 'dep-manager.js'), /lowerPriority\(child\)/);
});

test('slow process starts and *Sync calls name themselves in the debug log', () => {
  const sm = require('../electron/stall-monitor');
  const util = require('util');
  const calls = [];
  function execFile() { calls.push('execFile'); const t = Date.now(); while (Date.now() - t < 5); return 'child'; }
  Object.defineProperty(execFile, util.promisify.custom, { enumerable: false, value: () => Promise.resolve('custom') });
  const mod = { execFile };
  sm._watchBlockingCalls(1, { child_process: mod });
  assert.notStrictEqual(mod.execFile, execFile, 'wrapped');
  assert.strictEqual(mod.execFile('x'), 'child');
  assert.strictEqual(mod.execFile[util.promisify.custom], execFile[util.promisify.custom], 'promisify keeps working');
  assert.ok(sm.summary().some((r) => /^slow-call:/.test(r.key)), 'recorded with where it came from');
});
