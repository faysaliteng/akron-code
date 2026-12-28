'use strict';
require('./helpers/seal-home');
// The JavaScript kernel of a notebook runs in a process of its own (electron/ide/notebook-js-kernel.js). In the app's own
// process a cell that never ended held the whole app for up to 30 seconds, and "Interrupt" answered no.
const test = require('node:test');
const assert = require('node:assert/strict');
const runner = require('../electron/ide/notebook-runner');

const js = (nb, code, extra = {}) => runner.executeCell({ notebookPath: nb, kernel: 'javascript', code, ...extra });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const win = process.platform === 'win32';
test.after(() => runner.shutdownAllKernels());

test('a cell that computes for ever does not hold the app, and is stopped; what earlier cells made is still there', async () => {
  const nb = 'loop.ipynb'; await js(nb, 'globalThis.six = 6;'); let ticks = 0; const clock = setInterval(() => { ticks += 1; }, 20); clock.unref();
  const cell = js(nb, 'console.log("begun"); while (true) ;', { timeoutMs: 60000 }); await wait(500); assert.ok(ticks > 10, `the app went on (${ticks})`);
  const t = Date.now(); assert.equal(runner.interruptKernel(nb, 'javascript').ok, true); const r = await cell; clearInterval(clock);
  assert.equal(r.ok, false); assert.equal(r.error.ename, 'KeyboardInterrupt'); assert.ok(Date.now() - t < 5000);
  if (win) { assert.match(r.error.evalue, /variables from earlier cells are lost/); return; } // Windows has no signal that breaks a loop off
  assert.equal(r.stdout, 'begun\n'); assert.equal((await js(nb, 'six')).result, '6');
});

test('a cell that waits for ever is stopped on every system, and nothing is lost', async () => {
  const nb = 'wait.ipynb'; await js(nb, 'globalThis.six = 6;'); const cell = js(nb, 'new Promise(() => {})', { timeoutMs: 60000 }); await wait(200);
  assert.equal(runner.interruptKernel(nb, 'javascript').ok, true); const r = await cell; assert.equal(r.error.evalue, 'The cell was interrupted.'); assert.equal((await js(nb, 'six')).result, '6');
  assert.equal(runner.interruptKernel(nb, 'javascript').ok, false, 'nothing runs');
});

test('a cell that takes too long ends at its time, a loop after a wait too', async () => {
  const nb = 'late.ipynb'; const a = await js(nb, 'while (true) ;', { timeoutMs: 300 }); assert.match(a.error.evalue, /timed out after 300ms/);
  runner._test.setGrace(300); try { const b = await js(nb, '(async () => { await null; while (true) ; })()', { timeoutMs: 300 }); assert.match(b.error.evalue, /timed out after 300ms/); assert.match(b.error.evalue, /variables from earlier cells are lost/); } finally { runner._test.setGrace(2000); }
  assert.equal((await js(nb, '1 + 5')).result, '6', 'the next cell has a new kernel');
});

test('a kernel that ends by itself says so, and the next cell gets a new one', async () => {
  const nb = 'gone.ipynb'; const r = await js(nb, 'Buffer.constructor.constructor("return process")().exit(3)'); assert.equal(r.ok, false); assert.match(r.error.evalue, /ended by itself/); assert.equal((await js(nb, '1 + 5')).result, '6');
});

test('a restart ends the cell that runs', async () => {
  const nb = 'again.ipynb'; const cell = js(nb, 'while (true) ;', { timeoutMs: 60000 }); await wait(300); runner.restartKernel(nb, 'javascript'); const r = await cell; assert.equal(r.ok, false); assert.equal(runner.kernelStatus(nb).javascript, 'stopped');
});
