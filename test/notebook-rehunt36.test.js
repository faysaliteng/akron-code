require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const esbuild = require('esbuild');
const runner = require('../electron/ide/notebook-runner');

const NB = {
  cells: [
    { cell_type: 'raw', id: 'r1', metadata: { format: 'text/html' }, source: ['<b>x</b>\n', 'y'] },
    { cell_type: 'markdown', id: 'm1', metadata: { tags: ['a'] }, attachments: { 'i.png': { 'image/png': 'AAAA' } }, source: ['![i](attachment:i.png)'] },
    { cell_type: 'code', id: 'c1', metadata: { custom: 1 }, execution_count: 3, outputs: [{ output_type: 'stream', name: 'stdout', text: ['hi\n'] }], source: ['print(1)\n', 'x'] },
  ],
  metadata: { kernelspec: { name: 'python3' }, custom: { a: [1, 2] } },
  nbformat: 4,
  nbformat_minor: 5,
};

test('runner round-trip keeps raw cells, attachments, ids, metadata', () => {
  const out = JSON.parse(runner.serializeNotebook(JSON.stringify(NB)));
  assert.deepEqual(out, NB);
});

test('raw/markdown cells never gain outputs or execution_count', () => {
  const nb = runner.parseNotebook(JSON.stringify({ cells: [{ cell_type: 'raw', source: 'a', outputs: [1], execution_count: 2 }] }));
  assert.equal(nb.cells[0].cell_type, 'raw');
  assert.ok(!('outputs' in nb.cells[0]) && !('execution_count' in nb.cells[0]));
});

test('NotebookPane serialize round-trip keeps unknown fields', async () => {
  const src = fs.readFileSync(require.resolve('../src/ide/NotebookPane.jsx'), 'utf8');
  esbuild.transformSync(src, { loader: 'jsx' });
  const a = src.indexOf('function safeParseNotebook');
  const b = src.indexOf('export function NotebookPane');
  const fns = new Function(src.slice(a, b) + '; return { safeParseNotebook, serializeNb };')();
  const out = JSON.parse(fns.serializeNb(fns.safeParseNotebook(JSON.stringify(NB))));
  assert.deepEqual(out, NB);
});

function stubSpawn(respondToSigint) {
  const calls = [];
  const spawnFn = () => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.stdin = new PassThrough();
    let lastId = null;
    proc.stdin.on('data', (d) => { try { lastId = JSON.parse(String(d)).id; } catch (_) {} });
    proc.kill = (sig) => {
      calls.push(sig);
      if (sig === 'SIGINT' && respondToSigint) {
        proc.stdout.write(JSON.stringify({ id: lastId, ok: false, error: { ename: 'KeyboardInterrupt', evalue: '', traceback: [] } }) + '\n');
      }
      if (sig === 'SIGKILL') setImmediate(() => proc.emit('exit', null));
      return true;
    };
    return proc;
  };
  return { spawnFn, calls };
}

// The runner's cell-timeout timer is deliberately .unref()'d (notebook-runner.js) so a pending
// timeout never keeps the Electron app alive. The stub process below has no other I/O, so that
// unref'd timer is the only pending work: without a ref'd keep-alive, node can exit before it
// fires and node:test cancels the test (flaky under the concurrent suite — it blocked the runner).
test('timeout sends SIGINT and keeps kernel when it answers', async () => {
  const { spawnFn, calls } = stubSpawn(true);
  runner._test.setSpawn(spawnFn); runner._test.setGrace(100);
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const r = await runner.executeCell({ notebookPath: 'a36.ipynb', code: 'while 1: pass', timeoutMs: 30 });
    assert.equal(r.error.ename, 'TimeoutError');
    assert.deepEqual(calls, ['SIGINT']);
    assert.match(r.error.evalue, /interrupted/);
  } finally { clearInterval(keepAlive); runner.shutdownAllKernels(); runner._test.setSpawn(null); runner._test.setGrace(2000); }
});

test('timeout restarts kernel when SIGINT is ignored', async () => {
  const { spawnFn, calls } = stubSpawn(false);
  runner._test.setSpawn(spawnFn); runner._test.setGrace(50);
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const r = await runner.executeCell({ notebookPath: 'b36.ipynb', code: 'x', timeoutMs: 30 });
    assert.equal(r.error.ename, 'TimeoutError');
    assert.deepEqual(calls, ['SIGINT', 'SIGKILL']);
    assert.match(r.error.evalue, /restarted/);
    assert.equal(runner.kernelStatus('b36.ipynb').python, 'stopped');
  } finally { clearInterval(keepAlive); runner.shutdownAllKernels(); runner._test.setSpawn(null); runner._test.setGrace(2000); }
});
