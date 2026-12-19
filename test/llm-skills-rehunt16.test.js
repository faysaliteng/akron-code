'use strict';
require('./helpers/seal-home');
process.env.HELIO_STREAM_STALL_MS = '300';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pt = require('../electron/providertransport');
const llm = require('../electron/llm');
const ext = require('../electron/skill-extractor');
const learner = require('../electron/skill-learner');
const I = pt._internal;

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
const err400 = (r, message) => { r.writeHead(400, { 'content-type': 'application/json' }); r.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } })); };
const anth = (model, base, extra) => Object.assign({ transport: 'anthropic', model, apiKey: 'sk-ant-api03-z', baseURL: base }, extra);
const msgs = [{ role: 'user', content: 'hi' }];

test('thinking support: 3.5 sonnet no, 3.7 sonnet and 4+ yes, across Vertex/Bedrock spellings', () => {
  const yes = ['claude-3-7-sonnet-20250219', 'claude-3-7-sonnet@20250219', 'anthropic.claude-3-7-sonnet-20250219-v1:0',
    'us.anthropic.claude-3-7-sonnet-20250219-v1:0', 'claude-sonnet-4-5', 'claude-opus-4-1@20250805', 'anthropic.claude-opus-4-20250514-v1:0'];
  const no = ['claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-v2@20241022', 'anthropic.claude-3-5-sonnet-20240620-v1:0',
    'claude-3-sonnet-20240229', 'claude-3-opus-20240229', 'claude-3-haiku@20240307', 'claude-3-5-haiku-20241022', 'gpt-4o', ''];
  for (const m of yes) assert.ok(I.anthropicSupportsThinking(m), m);
  for (const m of no) assert.ok(!I.anthropicSupportsThinking(m), m);
});

test('output cap: Vertex and Bedrock ids are normalised', () => {
  assert.strictEqual(I.anthropicOutputCap('claude-3-sonnet@20240229'), 4096);
  assert.strictEqual(I.anthropicOutputCap('anthropic.claude-3-haiku-20240307-v1:0'), 4096);
  assert.strictEqual(I.anthropicOutputCap('us.anthropic.claude-3-5-sonnet-20240620-v1:0'), 8192);
  assert.strictEqual(I.anthropicOutputCap('claude-opus-4-1@20250805'), 32000);
  assert.strictEqual(I.anthropicOutputCap('claude-opus-4-20250514'), 32000);
  assert.strictEqual(I.anthropicOutputCap('claude-sonnet-4-5'), 0);
});

test('learned cap: second turn goes straight to the stated limit', async () => {
  const model = 'claude-learn-test-1';
  const s = await listen((q, r, b) => {
    if (b.max_tokens > 12000) return err400(r, 'max_tokens: ' + b.max_tokens + ' > 12000, which is the maximum allowed number of output tokens for ' + model);
    aSse(r, okEvents);
  });
  try {
    await pt.chatCompletion(anth(model, s.base), msgs, null, () => {}, undefined, 32000);
    await pt.chatCompletion(anth(model, s.base), msgs, null, () => {}, undefined, 32000);
    assert.deepStrictEqual(s.reqs.map((b) => b.max_tokens), [32000, 12000, 12000]);
  } finally { await s.close(); pt._internal.learnedOutputCaps.clear(); }
});

test('thinking-budget 400 lowers the budget, keeps max_tokens', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) return err400(r, 'max_tokens must be greater than thinking.budget_tokens');
    aSse(r, okEvents);
  });
  try {
    const m = await pt.chatCompletion(anth('claude-sonnet-4-5', s.base, { reasoningLevel: 'high' }), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(m.content, 'ok');
    assert.strictEqual(s.reqs[1].max_tokens, s.reqs[0].max_tokens);
    assert.ok(s.reqs[1].thinking.budget_tokens < s.reqs[1].max_tokens);
    assert.ok(!m.thinkingDropped);
  } finally { await s.close(); }
});

test('context-overflow 400 sets max_tokens = limit - input - margin', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) return err400(r, 'input length and `max_tokens` exceed context limit: 190000 + 32000 > 200000, decrease input length or `max_tokens` and try again');
    aSse(r, okEvents);
  });
  try {
    await pt.chatCompletion(anth('claude-sonnet-4-5', s.base), msgs, null, () => {}, undefined, 32000);
    const n = s.reqs[1].max_tokens;
    assert.ok(n < 10000 && n >= 9000, String(n));
    assert.strictEqual(pt._internal.anthropicOutputCap('claude-sonnet-4-5'), 0, 'context overflow is not learned as a model cap');
  } finally { await s.close(); }
});

test('context-overflow with no room floors at 1024', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) return err400(r, 'input length and `max_tokens` exceed context limit: 199900 + 32000 > 200000');
    aSse(r, okEvents);
  });
  try {
    await pt.chatCompletion(anth('claude-sonnet-4-5', s.base), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(s.reqs[1].max_tokens, 1024);
  } finally { await s.close(); }
});

test('thinking dropped on retry is surfaced as thinkingDropped', async () => {
  const s = await listen((q, r, b, n) => {
    if (b.thinking) return err400(r, 'thinking.signature: Invalid signature in thinking block');
    aSse(r, okEvents);
  });
  try {
    const m = await pt.chatCompletion(anth('claude-sonnet-4-5', s.base, { reasoningLevel: 'high' }), msgs, null, () => {}, undefined, 32000);
    assert.strictEqual(m.content, 'ok');
    assert.strictEqual(m.thinkingDropped, true);
    const m2 = await (async () => {
      const s2 = await listen((q, r) => aSse(r, okEvents));
      try { return await pt.chatCompletion(anth('claude-sonnet-4-5', s2.base), msgs, null, () => {}, undefined, 32000); } finally { await s2.close(); }
    })();
    assert.ok(!m2.thinkingDropped);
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
  list: [llm.normalizeProvider({ baseURL: base + '/v1/', apiKey: 'k', model: 'stub-model', maxTokens: 4096, supportsTools: true })],
  getIndex: () => 0, setIndex: () => {},
  messages: msgs, onDelta: () => {}, emit: () => {},
  tools: [{ type: 'function', function: { name: 'Write', description: 'w', parameters: { type: 'object', properties: {} } } }],
});
const call = (args) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Write', arguments: args } }] } }] });

test('stalled stream: truncated (non-JSON) arguments are dropped', async () => {
  const s = await oaiServer([{ choices: [{ delta: { content: 'working' } }] }, call('{"path":"a","content":"half')], { hold: true });
  try {
    const m = await run(s.base);
    assert.strictEqual(m.tool_calls.length, 0);
  } finally { await s.close(); }
});

test('card word: Japan/span/acc are not card words; epoch-ms look-alike excluded even near one', () => {
  const VISA = '4111111111111111';
  // ungrouped, no card word: only the real-prefix rule decides; "Japan" must not force it
  const mastercardish = '5555555555554444';
  assert.ok(ext.isCardNumber(mastercardish, 'card ' + mastercardish, 5));
  // a Luhn-valid 13-digit epoch-ms-looking number
  let epoch = null;
  for (let i = 0; i < 10 && !epoch; i++) { const c = '170000000000' + i; if (ext.luhnOk(c)) epoch = c; }
  assert.ok(epoch);
  assert.strictEqual(ext.isCardNumber(epoch, 'card ' + epoch, 5), false);
  assert.ok(ext.scrubPii('timestamp card ' + epoch).includes(epoch));
  // word boundary: "Japan" before a Luhn-valid 13-digit number that is otherwise not card-like
  let thirteen = null;
  for (let i = 0; i < 10 && !thirteen; i++) { const c = '300000000000' + i; if (ext.luhnOk(c)) thirteen = c; }
  assert.ok(thirteen);
  assert.strictEqual(ext.isCardNumber(thirteen, 'Japan ' + thirteen, 6), false);
});

test('ip: version prefix keeps real versions, scrubs real addresses', () => {
  assert.strictEqual(ext.scrubPii('version 1.2.3.4'), 'version 1.2.3.4');
  assert.strictEqual(ext.scrubPii('v10.20.30.0'), 'v10.20.30.0');
  assert.strictEqual(ext.scrubPii('version 192.168.1.1'), 'version <ip_address>');
  assert.strictEqual(ext.scrubPii('v8.8.8.8 '), 'v8.8.8.8 ');
  assert.strictEqual(ext.scrubPii('ver 203.0.113.9'), 'ver <ip_address>');
});

test('skill write failure leaves no empty skill folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-r16-'));
  const realLink = fs.linkSync; const realWrite = fs.writeFileSync;
  fs.linkSync = () => { const e = new Error('nope'); e.code = 'EIO'; throw e; };
  fs.writeFileSync = function (f, t, o) {
    if (o && o.flag === 'wx') { const e = new Error('nope'); e.code = 'EIO'; throw e; }
    return realWrite.apply(this, arguments);
  };
  try {
    assert.throws(() => learner.extractSkillToDisk({ name: 'fail skill', content: 'body', userSkillsDir: dir }));
  } finally { fs.linkSync = realLink; fs.writeFileSync = realWrite; }
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});
