'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const lg = require('../electron/loop-guard');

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


async function run({ realEdit }) {
  const llm = require('../electron/llm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lg22-'));
  fs.writeFileSync(path.join(dir, 'a.js'), 'x\n');
  let n = 0;
  const srv = await startMock((body, res) => {
    n++;
    if (n > 14) return sse(res, { content: 'done' });
    // Fails every run and rewrites generated files with fresh bytes each time.
    const cmd = 'mkdir -p coverage && date +%s%N > coverage/lcov.info && date +%s%N > run.log && date +%s%N > x.tsbuildinfo; ' +
      (realEdit ? `echo v${n} > a.js; ` : '') + 'echo FAIL; exit 1';
    sse(res, { toolCalls: [
      fn(0, 'Grep', { pattern: 'zzz-none', path: dir }),
      fn(1, 'Grep', { pattern: 'qqq-none', path: dir }),
      fn(2, 'Bash', { command: cmd, cwd: dir }),
    ] });
  });
  const events = [];
  try {
    await llm.runAgent({
      provider: { baseURL: srv.baseURL, model: 'mock', apiKey: 'test', transport: 'openai' },
      messages: [{ role: 'user', content: 'go' }],
      cwd: dir, convId: 'lg22-' + Date.now(), turnId: 't1',
      emit: (e) => events.push(e),
      approveTool: async () => true,
    });
  } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  if (process.env.DBG) console.log(events.filter((e) => e.type === 'toolResult' || e.type === 'done').map((e) => e.type + ':' + e.name + ':' + String(e.result).slice(0, 120)).join('\n'));
  return { requests: n, events };
}

test('identical failing batch rewriting coverage/, log and tsbuildinfo every run still halts', async () => {
  const { requests, events } = await run({ realEdit: false });
  assert.ok(requests <= 9, 'requests=' + requests);
  assert.ok(events.filter((e) => e.type === 'done').pop().loopHalted);
});

test('identical failing batch with a real source edit between runs does not halt', async () => {
  const { requests, events } = await run({ realEdit: true });
  assert.ok(requests > 9, 'kept going, requests=' + requests);
  const done = events.filter((e) => e.type === 'done').pop();
  assert.ok(!done || !done.loopHalted);
});
