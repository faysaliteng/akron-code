'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner's Windows 11 report, 9 Dec 2026: the Akron window jumped up every 10
// minutes. The Kimi sign-in check ran Kimi's .cmd launcher on Akron's own exe
// with ELECTRON_RUN_AS_NODE, which release builds ignore (RunAsNode fuse off),
// so a whole second app booted and the first one focused its window.
const test = require('node:test');
const assert = require('node:assert');
const hide = require('../electron/win-hide-console');

const read = () => '@echo off\r\nnode "%~dp0..\\dist\\main.mjs" %*\r\n';

test('inside Akron a node .cmd launcher runs on the bundled node.exe, never on the app exe', () => {
  hide._setShimEnv({ electron: true, node: 'C:\\Akron\\resources\\runtimes\\node\\node.exe' });
  const r = hide.withCmdCompat(['C:\\rt\\kimi-code\\bin\\kimi.cmd', ['provider', 'list', '--json'], { cwd: 'C:\\w' }], read);
  assert.strictEqual(r[0], 'C:\\Akron\\resources\\runtimes\\node\\node.exe');
  assert.notStrictEqual(r[0], process.execPath);
  assert.deepStrictEqual(r[1], ['C:\\rt\\kimi-code\\bin\\..\\dist\\main.mjs', 'provider', 'list', '--json']);
  assert.strictEqual(r[2].cwd, 'C:\\w');
  assert.ok(!r[2].env || !('ELECTRON_RUN_AS_NODE' in r[2].env), 'no RunAsNode switch is relied on');
});

test('with no node.exe found it falls back to node on PATH, still never the app exe', () => {
  hide._setShimEnv({ electron: true, node: null });
  const r = hide.withCmdCompat(['C:\\rt\\gemini\\bin\\gemini.cmd', ['-p', 'hi']], read);
  assert.strictEqual(r[0], 'node');
  hide._setShimEnv({ electron: false });
});

test('the source never runs scripts on the app exe through ELECTRON_RUN_AS_NODE', () => {
  const src = require('fs').readFileSync(require.resolve('../electron/win-hide-console'), 'utf8');
  assert.ok(!/ELECTRON_RUN_AS_NODE:\s*'1'/.test(src));
});

test('a script run on the app exe never focuses the open window; a real relaunch does', () => {
  const { shouldFocusOnSecondInstance } = require('../electron/second-instance-policy');
  const exe = 'C:\\Program Files\\Akron Code\\Akron Code.exe';
  assert.strictEqual(shouldFocusOnSecondInstance([exe, 'C:\\Users\\x\\.autobot\\runtimes\\kimi-code\\2.9.1\\dist\\main.mjs', 'provider', 'list', '--json']), false);
  assert.strictEqual(shouldFocusOnSecondInstance([exe, '--allow-file-access-from-files', 'C:\\a\\b.js']), false);
  assert.strictEqual(shouldFocusOnSecondInstance([exe]), true);
  assert.strictEqual(shouldFocusOnSecondInstance([exe, '--original-process-start-time=1']), true);
  assert.strictEqual(shouldFocusOnSecondInstance(['/Applications/Akron Code.app/Contents/MacOS/Akron Code', '-psn_0_1']), true);
});

test('old downloaded installers are removed: after each verified download and at startup', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { pruneInstalledUpdates } = require('../electron/updater');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-updates-'));
  const names = ['AkronCode-Setup-1.7.57.exe', 'AkronCode-Setup-1.7.57.exe.blockmap', 'AkronCode-Setup-1.7.70.exe',
    'AkronCode-Setup-1.7.78.exe', 'AkronCode-Setup-1.7.78.exe.blockmap', 'AkronCode-Setup-1.7.80.exe.part', 'notes.txt'];
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x');
  const removed = pruneInstalledUpdates({ currentVersion: '1.7.78', dir }).sort();
  assert.deepStrictEqual(removed, ['AkronCode-Setup-1.7.57.exe', 'AkronCode-Setup-1.7.57.exe.blockmap', 'AkronCode-Setup-1.7.70.exe']);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['AkronCode-Setup-1.7.78.exe', 'AkronCode-Setup-1.7.78.exe.blockmap', 'AkronCode-Setup-1.7.80.exe.part', 'notes.txt']);
  fs.rmSync(dir, { recursive: true, force: true });
  const src = fs.readFileSync(require.resolve('../electron/updater'), 'utf8');
  assert.ok(/let keepMap = pruneOld/.test(src), 'a full download (no blockmap) also drops older installers');
});

test('old AI-tool versions are cleaned at startup; the rollback copy goes after 7 days', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { createRuntimes } = require('../electron/runtimes');
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rt-'));
  const base = path.join(userDir, 'runtimes', 'kimi-code');
  const day = 86400000; const now = Date.now();
  for (const [v, ageDays] of [['2.7.0', 30], ['2.8.0', 20], ['2.9.1', 10]]) {
    fs.mkdirSync(path.join(base, v), { recursive: true });
    const t = new Date(now - ageDays * day); fs.utimesSync(path.join(base, v), t, t);
  }
  fs.writeFileSync(path.join(base, 'current.ptr'), '2.9.1\n');
  const mgr = createRuntimes({ userDir, platform: 'win32', arch: 'x64', fetchImpl: async () => { throw new Error('offline'); } });
  // Current is 10 days old: no rollback copy needed any more.
  const removed = (await mgr.pruneAll({ now })).sort();
  assert.deepStrictEqual(removed, ['kimi-code/2.7.0', 'kimi-code/2.8.0']);
  assert.deepStrictEqual(fs.readdirSync(base).filter((n) => /^\d/.test(n)), ['2.9.1']);
  // A fresh update keeps one previous version for rollback.
  fs.mkdirSync(path.join(base, '3.0.0')); fs.writeFileSync(path.join(base, 'current.ptr'), '3.0.0\n');
  await mgr.pruneAll({ now: Date.now() });
  assert.deepStrictEqual(fs.readdirSync(base).filter((n) => /^\d/.test(n)).sort(), ['2.9.1', '3.0.0']);
  fs.rmSync(userDir, { recursive: true, force: true });
});
