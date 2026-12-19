'use strict';
require('./helpers/seal-home');
process.env.HELIO_STREAM_STALL_MS = '300';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const pt = require('../electron/providertransport');
const { scrubPii } = require('../electron/skill-extractor');

function listen(handler) {
  return new Promise((resolve) => {
    const reqs = [];
    const sockets = new Set();
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null; try { body = JSON.parse(raw); } catch (_) {}
        reqs.push({ body, headers: req.headers });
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
const fakeKey = 'sk' + '-ant-' + 'x'.repeat(12);
const anth = (base, extra) => Object.assign({ transport: 'anthropic', model: 'claude-sonnet-4-5', apiKey: fakeKey, baseURL: base }, extra);
const bigMsgs = [{ role: 'user', content: 'a'.repeat(900000) }];

test('bigTurn + thinking: long-context beta 400 demotes and retries without the beta', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) return err400(r, 'prompt is too long: long context beta not available');
    aSse(r, okEvents);
  });
  try {
    await pt.chatCompletion(anth(s.base, { thinking: { type: 'enabled', budget_tokens: 4000 }, thinkingBudget: 4000, reasoning: 'high' }), bigMsgs, null, () => {}, undefined, 8000);
    assert.strictEqual(s.reqs.length, 2);
    assert.ok(!/context-1m/.test(s.reqs[1].headers['anthropic-beta'] || ''));
  } finally { await s.close(); }
});

test('step-down retry that then returns a thinking 400 drops thinking and succeeds', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) return err400(r, 'max_tokens: 32000 > 12000, which is the maximum allowed number of output tokens');
    if (n === 2 && b.thinking) return err400(r, 'thinking.enabled.budget_tokens: invalid thinking signature');
    aSse(r, okEvents);
  });
  try {
    await pt.chatCompletion(anth(s.base, { thinking: { type: 'enabled', budget_tokens: 4000 }, thinkingBudget: 4000, reasoning: 'high' }), [{ role: 'user', content: 'hi' }], null, () => {}, undefined, 32000);
    const last = s.reqs[s.reqs.length - 1].body;
    assert.ok(s.reqs.length <= 4);
    assert.ok(!last.thinking);
    assert.ok(last.max_tokens <= 12000);
  } finally { await s.close(); }
});

test('unclassified 400 throws after a single request', async () => {
  const s = await listen((q, r) => err400(r, 'messages: unexpected role banana'));
  try {
    await assert.rejects(() => pt.chatCompletion(anth(s.base), [{ role: 'user', content: 'hi' }], null, () => {}, undefined, 4000));
    assert.strictEqual(s.reqs.length, 1);
  } finally { await s.close(); }
});

const t = (parts) => parts.join('');
test('scrubPii: newer token formats', () => {
  const cases = [
    t(['sk', '-', 'A1b2'.repeat(12)]),
    t(['github', '_pat_', 'Q'.repeat(30)]),
    t(['gl', 'pat-', 'z'.repeat(20)]),
    t(['npm', '_', 'a1'.repeat(18)]),
    t(['hf', '_', 'b2'.repeat(18)]),
    t(['ya', '29.', 'c3'.repeat(15)]),
    t(['xox', 'a-', '1234567890-abcdef']),
    t(['xox', 's-', '1234567890-abcdef']),
    t(['xox', 'r-', '1234567890-abcdef']),
    t(['xox', 'e-', '1234567890-abcdef']),
    t(['rk', '_live_', 'Z9'.repeat(8)]),
    t(['rk', '_test_', 'Z9'.repeat(8)]),
    t(['pk', '_live_', 'Z9'.repeat(8)]),
    t(['wh', 'sec_', 'Y8'.repeat(8)]),
  ];
  for (const c of cases) {
    const out = scrubPii('value ' + c + ' end');
    assert.ok(!out.includes(c.slice(6)), 'leaked: ' + out);
    assert.ok(out.includes('<api_key>'), out);
  }
});

test('scrubPii: AWS secret pair, generic pairs, Authorization', () => {
  const aws = 'aB3/' + 'cD4+'.repeat(9);
  assert.strictEqual(aws.length, 40);
  assert.ok(!scrubPii('aws_secret_access_key = ' + aws).includes('cD4+'));
  assert.ok(!scrubPii('api_key: "Zq81xYt0pLm"').includes('Zq81xYt0pLm'));
  assert.ok(!scrubPii('client_secret=Zq81xYt0pLm').includes('Zq81xYt0pLm'));
  assert.ok(!scrubPii('apikey: Zq81xYt0pLm').includes('Zq81xYt0pLm'));
  assert.ok(!scrubPii('Authorization: Bearer Zq81xYt0pLm').includes('Zq81xYt0pLm'));
  assert.ok(!scrubPii('Authorization: Basic Zq81xYt0pLm').includes('Zq81xYt0pLm'));
  assert.ok(!scrubPii('access_token = Zq81xYt0pLm').includes('Zq81xYt0pLm'));
});

test('scrubPii: ordinary prose and identifiers survive', () => {
  for (const s of [
    'The tokenizer splits text into pieces.',
    'const secretName = lookup(name);',
    'Set the token: verification flow is described below.',
    'max_tokens: 4096 and tokens = 12',
    'apiKey: process.env.SERVICE_KEY_VALUE',
    'secret: ${SECRET_VALUE_HERE}',
    'The password policy and the secret santa event.',
  ]) assert.strictEqual(scrubPii(s), s);
});
