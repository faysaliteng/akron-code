'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const lg = require('../electron/loop-guard');

function drive(g, name, args, { isError = false, result = 'same' } = {}) {
  const pre = g.beforeCall(name, args);
  if (pre.blocked) return { pre };
  return { pre, post: g.afterCall(name, args, { isError, resultHash: lg.hashResult(result) }) };
}

test('blocked npm test is runnable again after a successful Edit', () => {
  const g = lg.createLoopGuard({ circuitBreakerThreshold: 8 });
  const T = ['Bash', { command: 'npm test' }];
  let blocked = false;
  for (let i = 0; i < 12; i++) {
    const r = drive(g, ...T, { isError: true, result: 'FAIL' });
    if (r.pre.blocked) blocked = true;
  }
  assert.ok(blocked, 'repeat is blocked first');
  assert.ok(drive(g, 'Bash', { command: 'npm test' }, { isError: true, result: 'FAIL' }).pre.blocked);
  assert.strictEqual(drive(g, 'Edit', { file_path: 'a.js', old_string: 'x', new_string: 'y' }).pre.blocked, false);
  assert.strictEqual(drive(g, ...T, { result: 'PASS' }).pre.blocked, false, 'npm test runs after the edit');
});

test('a failed Edit does not reset the window', () => {
  const g = lg.createLoopGuard({ circuitBreakerThreshold: 8 });
  for (let i = 0; i < 8; i++) drive(g, 'Bash', { command: 'npm test' }, { isError: true, result: 'FAIL' });
  drive(g, 'Edit', { file_path: 'a.js' }, { isError: true, result: 'no match' });
  assert.ok(drive(g, 'Bash', { command: 'npm test' }, { isError: true, result: 'FAIL' }).pre.blocked);
});

test('blocked entries are not counted by the window', () => {
  const g = lg.createLoopGuard({ circuitBreakerThreshold: 100, windowBlock: 3, windowSize: 6 });
  const A = ['Read', { file_path: 'a.js' }];
  const B = ['Grep', { pattern: 'q' }];
  let blockedAt = 0;
  for (let i = 0; i < 3; i++) { const r = drive(g, ...A); if (r.pre.blocked) blockedAt = i + 1; drive(g, ...B, { result: 'b' + i }); }
  assert.strictEqual(blockedAt, 3);
  // fill the window with other calls so the real A entries slide out; blocked one must not keep A locked
  for (let i = 0; i < 6; i++) drive(g, 'Grep', { pattern: 'z' + i }, { result: 'r' + i });
  assert.strictEqual(drive(g, ...A).pre.blocked, false);
});

test('Read after Edit of the file does not count old reads', () => {
  const g = lg.createLoopGuard({ circuitBreakerThreshold: 100, windowBlock: 4 });
  for (let i = 0; i < 3; i++) drive(g, 'Read', { file_path: 'a.js' });
  drive(g, 'Edit', { file_path: 'a.js' });
  for (let i = 0; i < 3; i++) assert.strictEqual(drive(g, 'Read', { file_path: 'a.js' }).pre.blocked, false);
});

// ---- agent-loop batch hard-stop ----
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
const fn = (i, name, args) => ({ index: i, id: `${name}${i}-${Math.random().toString(36).slice(2, 7)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });

async function run({ edit }) {
  const llm = require('../electron/llm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lg21-'));
  const src = path.join(dir, 'a.js');
  const other = path.join(dir, 'b.js');
  fs.writeFileSync(src, 'x\n'); fs.writeFileSync(other, 'y\n');
  let n = 0;
  const srv = await startMock((body, res) => {
    n++;
    if (n > 14) return sse(res, { content: 'done' });
    const calls = [
      fn(0, 'Grep', { pattern: 'zzz-none', path: dir }),
      fn(1, 'Grep', { pattern: 'qqq-none', path: dir }),
    ];
    if (edit) calls.push(fn(2, 'Write', { path: path.join(dir, `new${n}.js`), content: `v${n}\n` }));
    sse(res, { toolCalls: calls });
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
  if (process.env.DBG) console.log(events.filter((e) => e.type === 'toolResult' || e.type === 'done').map((e) => e.type + ':' + e.name + ':' + String(e.result).slice(0, 90)).join('\n'));
  return { requests: n, events };
}

test('identical batches with no edits still halt', async () => {
  const { requests, events } = await run({ edit: false });
  assert.ok(requests <= 8, 'requests=' + requests);
  assert.ok(events.filter((e) => e.type === 'done').pop().loopHalted);
});

test('identical batches with an edit between them never halt', async () => {
  const { requests, events } = await run({ edit: true });
  assert.ok(requests > 8, 'kept going, requests=' + requests);
  const done = events.filter((e) => e.type === 'done').pop();
  assert.ok(!done || !done.loopHalted);
});
