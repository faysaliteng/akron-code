'use strict';
require('./helpers/seal-home');
// Quit closed the window, but the process stayed: Node waits for its file threads before it ends (installed 1.8.53).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { endIfStuck, createQuitGuard, STUCK_SECONDS } = require('../electron/quit-guard');
const skip = process.platform === 'win32';
const ended = (child, ms) => new Promise((resolve) => { const t = setTimeout(() => resolve(false), ms); child.on('exit', () => { clearTimeout(t); resolve(true); }); });

test('a process that waits for a file that never answers is ended', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quit-hang-'));
  const pipe = path.join(dir, 'pipe'); execFileSync('mkfifo', [pipe]);
  const child = spawn(process.execPath, ['-e', `require('fs').readFile(${JSON.stringify(pipe)}, () => {}); setTimeout(() => process.exit(0), 200);`], { stdio: 'ignore' });
  const gone = ended(child, 15000);
  await new Promise((r) => setTimeout(r, 1500));
  assert.strictEqual(child.exitCode, null, 'this process should be stuck, or the test shows nothing');
  endIfStuck(child.pid, { seconds: 1 });
  const ok = await gone; if (!ok) child.kill('SIGKILL');
  assert.strictEqual(ok, true);
  assert.strictEqual(child.signalCode, 'SIGKILL');
});

test('a process that ends by itself is left alone, and the watcher goes with it', { skip }, async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1200)'], { stdio: 'ignore' });
  const watcher = endIfStuck(child.pid, { seconds: 30 });
  assert.strictEqual(await ended(watcher, 10000), true);
  assert.strictEqual(child.signalCode, null);
});

test('the quit guard starts it at the very last event, never before', () => {
  const on = {};
  createQuitGuard({ app: { on: (n, f) => { on[n] = f; }, quit() {} }, dialog: {}, runs: new Map(), ideIpc: {} });
  assert.strictEqual(typeof on.quit, 'function');
  assert.ok(STUCK_SECONDS >= 10);
  assert.strictEqual(endIfStuck(1, { platform: 'win32', spawnImpl: () => { throw new Error('no'); } }), null);
});
