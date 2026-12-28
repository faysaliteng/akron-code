require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { spawnSync } = require('node:child_process');
const runner = require('../electron/ide/notebook-runner');
const hasPy = !spawnSync('python3', ['--version']).error;

test('NotebookPane parses and wires cancel/interrupt handling', () => {
  const src = fs.readFileSync(require.resolve('../src/ide/NotebookPane.jsx'), 'utf8');
  esbuild.transformSync(src, { loader: 'jsx' });
  assert.match(src, /cancelRef\.current = true/);
  assert.doesNotMatch(src, /Interrupt isn't supported/); // JavaScript cells have a process of their own now, and can be stopped too
});

test('js interrupt reports not ok', async () => {
  const nbp = '/tmp/rehunt39-js.ipynb';
  try {
    await runner.executeCell({ notebookPath: nbp, kernel: 'javascript', code: '1' });
    assert.equal(runner.interruptKernel(nbp, 'javascript').ok, false);
  } finally { runner.restartKernel(nbp, 'javascript'); }
});

test('js async cell that never settles times out', async () => {
  const nbp = '/tmp/rehunt39-js2.ipynb';
  // The JS kernel's timeout timer is .unref()'d; the hung promise has no other I/O, so keep the
  // event loop alive until the timeout fires (else node exits early and node:test cancels the test).
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const res = await runner.executeCell({ notebookPath: nbp, kernel: 'javascript', code: 'new Promise(() => {})', timeoutMs: 300 });
    assert.equal(res.ok, false);
    assert.equal(res.error.ename, 'TimeoutError');
  } finally { clearInterval(keepAlive); runner.restartKernel(nbp, 'javascript'); }
});

test('python timeout keeps partial stdout and traceback', { skip: !hasPy }, async () => {
  const nbp = '/tmp/rehunt39-py.ipynb';
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const res = await runner.executeCell({ notebookPath: nbp, code: 'import time\nprint("partial", flush=True)\ntime.sleep(30)', timeoutMs: 1000 });
    assert.equal(res.error.ename, 'TimeoutError');
    assert.match(res.stdout, /partial/);
    assert.ok(res.error.traceback.length > 0);
  } finally { clearInterval(keepAlive); runner.restartKernel(nbp); }
});
