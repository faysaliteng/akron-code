'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const lg = require('../electron/loop-guard');

function drive(guard, name, args, { isError = true, result = 'same' } = {}) {
  const pre = guard.beforeCall(name, args);
  if (pre.blocked) return { pre };
  const post = guard.afterCall(name, args, { isError, resultHash: lg.hashResult(result) });
  return { pre, post };
}

test('alternating failing pair (A,B,A,B) is warned then blocked by the 8th repeat', () => {
  const g = lg.createLoopGuard({ circuitBreakerThreshold: 8 });
  const A = ['Bash', { command: 'npm test' }];
  const B = ['Read', { file_path: '/tmp/x.log' }];
  let blockedAt = 0;
  let warned = false;
  for (let i = 1; i <= 12 && !blockedAt; i++) {
    const a = drive(g, ...A, { result: 'FAIL' });
    if (a.pre.blocked) { blockedAt = i; break; }
    if (a.post && a.post.level === 'strong') warned = true;
    const b = drive(g, ...B, { isError: false, result: 'log' });
    if (b.pre.blocked) { blockedAt = i; break; }
  }
  assert.strictEqual(blockedAt, 8);
  assert.ok(warned, 'a warning precedes the block');
});

test('repeated calls whose result changes (progress) are never blocked', () => {
  const g = lg.createLoopGuard({ circuitBreakerThreshold: 8 });
  for (let i = 0; i < 40; i++) {
    const a = drive(g, 'Read', { file_path: 'a.js' }, { isError: false, result: 'version ' + i });
    assert.strictEqual(a.pre.blocked, false);
    const b = drive(g, 'Edit', { file_path: 'a.js', n: i }, { isError: false, result: 'ok' });
    assert.strictEqual(b.pre.blocked, false);
  }
});

test('polling-style tools alternating with others are not blocked', () => {
  const g = lg.createLoopGuard({ circuitBreakerThreshold: 8 });
  for (let i = 0; i < 30; i++) {
    const a = drive(g, 'TaskOutput', { task_id: 't1' }, { isError: false, result: 'running' });
    assert.strictEqual(a.pre.blocked, false);
    const b = drive(g, 'Read', { file_path: 'progress.txt' }, { isError: false, result: 'p' + i });
    assert.strictEqual(b.pre.blocked, false);
  }
});

function startMock(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => handler(JSON.parse(body || '{}'), res));
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      baseURL: `http://127.0.0.1:${srv.address().port}/v1`,
      close: () => new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); }),
    }));
  });
}
function sse(res, { content = '', toolCalls = null }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const delta = {};
  if (content) delta.content = content;
  if (toolCalls) delta.tool_calls = toolCalls;
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: toolCalls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}
const batchCalls = (n, readPath) => [
  { index: 0, id: `r${n}`, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: readPath }) } },
  { index: 1, id: `g${n}`, type: 'function', function: { name: 'Grep', arguments: JSON.stringify({ pattern: 'zzz-not-there', path: path.dirname(readPath) }) } },
];

async function runLoop({ mutate }) {
  const llm = require('../electron/llm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lg20-'));
  const file = path.join(dir, 'a.js');
  fs.writeFileSync(file, 'v0\n');
  let n = 0;
  const srv = await startMock((body, res) => {
    n++;
    if (n > 30) return sse(res, { content: 'done' });
    if (mutate) fs.writeFileSync(file, `v${n}\n`);
    sse(res, { toolCalls: batchCalls(n, file) });
  });
  const events = [];
  try {
    await llm.runAgent({
      provider: { baseURL: srv.baseURL, model: 'mock', apiKey: 'test', transport: 'openai' },
      messages: [{ role: 'user', content: 'go' }],
      cwd: dir,
      emit: (e) => events.push(e),
      approveTool: async () => true,
    });
  } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  return { requests: n, events };
}

test('the same parallel batch repeated with identical results stops the turn', async () => {
  const { requests, events } = await runLoop({ mutate: false });
  assert.ok(requests <= 8, 'stopped early, requests=' + requests);
  const done = events.filter((e) => e.type === 'done').pop();
  assert.ok(done && done.loopHalted, 'done event flags loopHalted');
  assert.ok(events.some((e) => e.type === 'toolResult' && /CIRCUIT BREAKER/.test(e.result)));
});

test('the same batch with changing results (progress) is not halted', async () => {
  const { requests, events } = await runLoop({ mutate: true });
  assert.ok(requests > 8, 'kept going, requests=' + requests);
  const done = events.filter((e) => e.type === 'done').pop();
  assert.ok(!done || !done.loopHalted);
});
