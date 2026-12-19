require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { spawnSync } = require('node:child_process');
const runner = require('../electron/ide/notebook-runner');

const hasPy = !spawnSync('python3', ['--version']).error;

test('python kernel survives an interrupt and keeps variables', { skip: !hasPy }, async () => {
  const nbp = '/tmp/rehunt37-interrupt.ipynb';
  try {
    await runner.executeCell({ notebookPath: nbp, code: 'keep = 41' });
    const p = runner.executeCell({ notebookPath: nbp, code: 'import time\ntime.sleep(30)', timeoutMs: 60000 });
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(runner.interruptKernel(nbp).ok, true);
    const res = await p;
    assert.equal(res.error && res.error.ename, 'KeyboardInterrupt');
    const after = await runner.executeCell({ notebookPath: nbp, code: 'keep + 1' });
    assert.equal(after.result, '42');
  } finally { runner.restartKernel(nbp); }
});

test('python kernel survives a SIGINT while idle', { skip: !hasPy }, async () => {
  const nbp = '/tmp/rehunt37-idle.ipynb';
  try {
    await runner.executeCell({ notebookPath: nbp, code: 'v = 7' });
    runner.interruptKernel(nbp);
    await new Promise((r) => setTimeout(r, 300));
    const after = await runner.executeCell({ notebookPath: nbp, code: 'v' });
    assert.equal(after.result, '7');
  } finally { runner.restartKernel(nbp); }
});

test('NotebookPane formats object errors and reads latest cells', () => {
  const src = fs.readFileSync(require.resolve('../src/ide/NotebookPane.jsx'), 'utf8');
  esbuild.transformSync(src, { loader: 'jsx' });
  assert.ok(!/String\(res\.error\)/.test(src));
  assert.ok(/nbRef\.current/.test(src));
});
