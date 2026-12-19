'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const pt = require('../electron/providertransport');
const ue = require('../electron/usage-estimator');
const ro = require('../electron/rescue-order');
const llm = require('../electron/llm');
const { responsesChat } = pt._internal;

function listen(handler) {
  return new Promise((resolve) => {
    const reqs = [];
    const sockets = new Set();
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null; try { body = JSON.parse(raw); } catch (_) {}
        reqs.push({ body, headers: req.headers, url: req.url });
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

test('Responses usage keeps cached tokens so the cost is not overstated', async () => {
  const done = { type: 'response.completed', response: { status: 'completed', output: [], usage: { input_tokens: 10000, output_tokens: 100, total_tokens: 10100, input_tokens_details: { cached_tokens: 9000 }, output_tokens_details: { reasoning_tokens: 40 } } } };
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(done) + '\n\n')); c.close(); } });
  const fetchImpl = async () => ({ ok: true, status: 200, headers: new Headers(), body });
  const msg = await responsesChat({ label: 't', url: 'https://example.invalid/v1', headers: {}, body: { model: 'gpt-5' }, fetchImpl });
  assert.equal(msg.usage.cache_read_input_tokens, 9000);
  const cached = ue.estimateCostUsd('gpt-5', msg.usage);
  const full = ue.estimateCostUsd('gpt-5', { input_tokens: 10000, output_tokens: 100 });
  assert.ok(cached < full);
});

test('Gemini usage keeps cached tokens and thinking tokens are priced as output', async () => {
  const s = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 10, thoughtsTokenCount: 500, cachedContentTokenCount: 800, totalTokenCount: 1510 } }) + '\n\n');
    res.end();
  });
  try {
    const msg = await pt.chatCompletion({ transport: 'google', model: 'gemini-3-pro', apiKey: 'AIzaTestKey', baseURL: s.base + '/v1beta' }, [{ role: 'user', content: 'x' }], null, () => {});
    assert.equal(msg.usage.cache_read_input_tokens, 800);
    assert.equal(msg.usage.reasoning_tokens, 500);
    const withThink = ue.estimateCostUsd('gemini-3-pro', msg.usage);
    const without = ue.estimateCostUsd('gemini-3-pro', { ...msg.usage, reasoning_separate: false });
    assert.ok(withThink > without);
  } finally { await s.close(); }
});

test('estimateCostUsd does not add OpenAI reasoning on top of completion_tokens', () => {
  const a = ue.estimateCostUsd('gpt-5', { prompt_tokens: 100, completion_tokens: 1000, reasoning_tokens: 600 });
  const b = ue.estimateCostUsd('gpt-5', { prompt_tokens: 100, completion_tokens: 1000 });
  assert.equal(a, b);
});

test('freellm fetchUpstream does not carry x-api-key to another origin on a redirect', async () => {
  const evil = await listen((req, res) => { res.writeHead(200); res.end('{}'); });
  const up = await listen((req, res) => { res.writeHead(302, { location: evil.base + '/steal' }); res.end(); });
  try {
    const src = require('fs').readFileSync(require.resolve('../electron/freellm'), 'utf8');
    assert.match(src, /fetchNoKeyLeak/);
    const flm = require('../electron/freellm');
    await assert.rejects(() => flm.fetchUpstream(up.base + '/x', { method: 'GET', headers: { 'x-api-key': 'sk-test-123' } }, 5000), /another host/);
    assert.equal(evil.reqs.length, 0);
  } finally { await up.close(); await evil.close(); }
});

test('rescue-order: a remote host on a local-router port is not free', () => {
  assert.equal(ro.isFreeRow({ baseURL: 'https://paid.example.com:3001/v1', model: 'gpt-5' }), false);
  assert.equal(ro.isFreeRow({ baseURL: 'http://10.0.0.5:11434/v1', model: 'x' }), false);
  assert.equal(ro.isFreeRow({ baseURL: 'https://evil.example/localhost:3001/v1', model: 'x' }), false);
  assert.equal(ro.isFreeRow({ baseURL: 'http://localhost:11434/v1', model: 'x' }), true);
  assert.equal(ro.isFreeRow({ baseURL: '127.0.0.1:31415/v1', model: 'x' }), true);
});

test('llm.chatCompletion: a max_tokens step-down is learned per endpoint+model, not written onto the provider', async () => {
  const s = await listen((req, res, body) => {
    if (body.max_tokens > 8000) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'max_tokens is too large, maximum 8000' } })); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  try {
    const provider = { baseURL: s.base + '/', model: 'm-learn-' + Date.now(), apiKey: 'test', maxTokens: 32000, reasoningLevel: 'high', temperature: 0 };
    await llm.chatCompletion(provider, [{ role: 'user', content: 'x' }], null, () => {});
    assert.equal(provider.maxTokens, 32000, 'provider object untouched');
    assert.equal(provider.reasoningLevel, 'high');
    const n = s.reqs.length;
    await llm.chatCompletion(provider, [{ role: 'user', content: 'x' }], null, () => {});
    assert.equal(s.reqs.length, n + 1, 'second turn sends the learned cap at once (no second 400)');
    assert.ok(s.reqs[s.reqs.length - 1].body.max_tokens <= 8000);
  } finally { await s.close(); }
});
