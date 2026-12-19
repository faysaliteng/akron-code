'use strict';
require('./helpers/seal-home');
process.env.HELIO_STREAM_STALL_MS = '300';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const pt = require('../electron/providertransport');
const llm = require('../electron/llm');

function listen(handler) {
  return new Promise((resolve) => {
    const reqs = [];
    const sockets = new Set();
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null; try { body = JSON.parse(raw); } catch (_) {}
        reqs.push(body);
        handler(req, res, body, reqs.length);
      });
    });
    srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    srv.listen(0, '127.0.0.1', () => resolve({
      base: 'http://127.0.0.1:' + srv.address().port, reqs,
      close: () => new Promise((r) => { for (const s of sockets) s.destroy(); srv.close(r); }),
    }));
  });
}
const aSse = (res, evs) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of evs) res.write('event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n');
  res.end();
};
const okEvents = [
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
  { type: 'message_stop' },
];
const msgs = [{ role: 'user', content: 'hi' }];
const anth = (model, base, extra) => Object.assign({ transport: 'anthropic', model, apiKey: 'sk-ant-api03-z', baseURL: base }, extra);

test('old model: max_tokens clamped to its output cap up front', async () => {
  const s = await listen((q, r) => aSse(r, okEvents));
  try {
    await pt.chatCompletion(anth('claude-3-haiku-20240307', s.base), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(s.reqs[0].max_tokens, 4096);
    await pt.chatCompletion(anth('claude-3-5-haiku-20241022', s.base), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(s.reqs[1].max_tokens, 8192);
    await pt.chatCompletion(anth('claude-sonnet-4-5', s.base), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(s.reqs[2].max_tokens, 32000);
  } finally { await s.close(); }
});

test('400 "max_tokens: N > M" retries once with M', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) { r.writeHead(400, { 'content-type': 'application/json' }); r.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: 32000 > 12000, which is the maximum allowed number of output tokens for future-model' } })); return; }
    aSse(r, okEvents);
  });
  try {
    const m = await pt.chatCompletion(anth('claude-future-9', s.base), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(m.content, 'ok');
    assert.deepStrictEqual(s.reqs.map((b) => b.max_tokens), [32000, 12000]);
  } finally { await s.close(); }
});

test('400 too large without a number halves; thinking budget kept below max_tokens', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) { r.writeHead(400, { 'content-type': 'application/json' }); r.end(JSON.stringify({ error: { message: 'max_tokens is too large' } })); return; }
    aSse(r, okEvents);
  });
  try {
    await pt.chatCompletion(anth('claude-sonnet-4-5', s.base, { reasoningLevel: 'high' }), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(s.reqs[1].max_tokens, 16000);
    const th = s.reqs[1].thinking;
    assert.ok(!th || th.budget_tokens < s.reqs[1].max_tokens);
  } finally { await s.close(); }
});

test('unrelated 400 is not retried as a max_tokens step-down', async () => {
  const s = await listen((q, r) => { r.writeHead(400, { 'content-type': 'application/json' }); r.end('{"error":{"message":"bad things"}}'); });
  try {
    await assert.rejects(pt.chatCompletion(anth('claude-sonnet-4-5', s.base), msgs, null, () => {}, undefined, 32000));
    assert.strictEqual(s.reqs.length, 1);
  } finally { await s.close(); }
});

function oaiServer(chunks, { hold }) {
  return listen((q, r) => {
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const c of chunks) r.write('data: ' + JSON.stringify(c) + '\n\n');
    if (!hold) { r.write('data: [DONE]\n\n'); r.end(); }
  });
}
const run = (base) => llm.chatWithFailover({
  list: [llm.normalizeProvider(provFor(base))], getIndex: () => 0, setIndex: () => {},
  messages: msgs, onDelta: () => {}, emit: () => {},
  tools: [{ type: 'function', function: { name: 'Write', description: 'w', parameters: { type: 'object', properties: {} } } }],
});
const provFor = (base) => ({ baseURL: base + '/v1/', apiKey: 'k', model: 'stub-model', maxTokens: 4096, supportsTools: true });
const call = (args) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Write', arguments: args } }] } }] });

test('stalled stream: a tool call with no argument bytes is dropped, not run as {}', async () => {
  const s = await oaiServer([{ choices: [{ delta: { content: 'working' } }] }, call('')], { hold: true });
  try {
    const m = await run(s.base);
    assert.strictEqual(m.tool_calls.length, 0);
  } finally { await s.close(); }
});

test('stalled stream: a call whose arguments did arrive is kept', async () => {
  const s = await oaiServer([call('{"a":1}')], { hold: true });
  try {
    const m = await run(s.base);
    assert.strictEqual(m.tool_calls.length, 1);
    assert.strictEqual(m.tool_calls[0].function.arguments, '{"a":1}');
  } finally { await s.close(); }
});

test('completed stream: empty arguments for a no-argument tool still work', async () => {
  const s = await oaiServer([call(''), { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }], { hold: false });
  try {
    const m = await run(s.base);
    assert.strictEqual(m.tool_calls.length, 1);
    assert.strictEqual(m.tool_calls[0].function.name, 'Write');
  } finally { await s.close(); }
});
