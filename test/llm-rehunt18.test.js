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
const errBody = (r, body) => { r.writeHead(400, { 'content-type': 'application/json' }); r.end(JSON.stringify(body)); };
const fakeKey = 'sk' + '-ant-' + 'x'.repeat(12);
const anth = (base) => ({ transport: 'anthropic', model: 'claude-sonnet-4-5', apiKey: fakeKey, baseURL: base });
const bigMsgs = [{ role: 'user', content: 'a'.repeat(900000) }];

test('unrelated 400 whose request_id contains "1m" does not trigger a beta demotion retry', async () => {
  const s = await listen((q, r) => errBody(r, { type: 'error', error: { type: 'invalid_request_error', message: 'messages.0: invalid role' }, request_id: 'req_01m' + 'Z'.repeat(8) }));
  try {
    await assert.rejects(pt.chatCompletion(anth(s.base), bigMsgs, null, () => {}, undefined, 8000));
    assert.strictEqual(s.reqs.length, 1);
  } finally { await s.close(); }
});

test('a real long-context refusal still demotes and retries once without the beta', async () => {
  const s = await listen((q, r, b, n) => {
    if (n === 1) return errBody(r, { type: 'error', error: { type: 'invalid_request_error', message: 'The long context beta is not available for this account.' } });
    aSse(r, okEvents);
  });
  try {
    await pt.chatCompletion(anth(s.base), bigMsgs, null, () => {}, undefined, 8000);
    assert.strictEqual(s.reqs.length, 2);
    assert.ok(!/context-1m/.test(s.reqs[1].headers['anthropic-beta'] || ''));
  } finally { await s.close(); }
});

test('a small turn (no beta header sent) never takes the beta-demotion retry', async () => {
  const s = await listen((q, r) => errBody(r, { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: not available' } }));
  try {
    await assert.rejects(pt.chatCompletion(anth(s.base), [{ role: 'user', content: 'hi' }], null, () => {}, undefined, 8000));
    assert.strictEqual(s.reqs.length, 1);
  } finally { await s.close(); }
});

test('scrubPii keeps product names after "by" and only scrubs real author intros', () => {
  const out = scrubPii('Built by Docker Compose. Powered by Webpack. Ships by Monday. Docker Compose and Webpack run.');
  assert.ok(/Docker Compose/.test(out) && /Webpack/.test(out) && /Monday/.test(out), out);
  const out2 = scrubPii('My name is Zelda Quimby. Zelda Quimby wrote this.');
  assert.ok(!/Quimby/.test(out2), out2);
});

test('scrubPii removes the whole Bearer token including trailing = . - characters', () => {
  for (const tail of ['==', '.', '-', '=']) {
    const tok = 'abcdEFGH1234' + tail;
    const out = scrubPii('Authorization header: Bearer ' + tok + ' end');
    assert.ok(!out.includes('abcdEFGH'), out);
    assert.ok(!/Bearer abcd/.test(out) && !/<api_key>[=.-]/.test(out), out);
  }
});
