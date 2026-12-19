'use strict';
require('./helpers/seal-home');
// Re-hunt 24: the env-var key fallback must only apply to the vendor's own API host.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const t = require('../electron/providertransport');

const VARS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'XAI_API_KEY',
  'ZAI_CODING_API_KEY', 'ZAI_API_KEY', 'ZHIPUAI_API_KEY', 'GLM_API_KEY'];
const FAKE = 'test-env-key-000';
let saved;
test.beforeEach(() => { saved = {}; for (const v of VARS) { saved[v] = process.env[v]; process.env[v] = FAKE; } });
test.afterEach(() => { for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; } });

function serve() {
  const seen = [];
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      seen.push(req.headers);
      req.resume();
      req.on('end', () => { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":{"message":"stub"}}'); });
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      seen, base: 'http://127.0.0.1:' + srv.address().port,
      close: () => new Promise((r) => { try { srv.closeAllConnections(); } catch (_) {} srv.close(r); }),
    }));
  });
}
const MSGS = [{ role: 'user', content: 'go' }];
const leaked = (h) => JSON.stringify(h).includes(FAKE);

for (const [transport, model, suffix] of [
  ['anthropic', 'claude-sonnet-4-5', ''],
  ['codex', 'gpt-5-codex', '/v1'],
  ['google', 'gemini-3-pro', '/v1beta'],
]) {
  test(`${transport}: env key is not sent to a custom-host baseURL`, async () => {
    const s = await serve();
    try {
      await t.chatCompletion({ transport, model, baseURL: s.base + suffix }, MSGS, null, () => {}).catch(() => {});
      assert.ok(!s.seen.some(leaked), 'env key must not reach a non-vendor host');
    } finally { await s.close(); }
  });
}

test('assertOfficialApiKey: env fallback only for empty or official-host baseURL', () => {
  const a = t._internal.assertOfficialApiKey;
  assert.equal(a({}, ['OPENAI_API_KEY'], 'openai'), FAKE);
  assert.equal(a({ baseURL: '' }, ['OPENAI_API_KEY'], 'openai'), FAKE);
  assert.equal(a({ baseURL: 'https://api.openai.com/v1' }, ['OPENAI_API_KEY'], 'openai'), FAKE);
  assert.equal(a({ baseURL: 'https://api.anthropic.com' }, ['ANTHROPIC_API_KEY'], 'anthropic'), FAKE);
  assert.equal(a({ baseURL: 'https://generativelanguage.googleapis.com/v1beta' }, ['GEMINI_API_KEY'], 'google'), FAKE);
  assert.equal(a({ baseURL: 'https://api.x.ai/v1' }, ['XAI_API_KEY'], 'grok'), FAKE);
  assert.equal(a({ baseURL: 'https://api.z.ai/api/paas/v4' }, ['ZAI_API_KEY'], 'zai'), FAKE);
  assert.equal(a({ baseURL: 'http://127.0.0.1:9' }, ['OPENAI_API_KEY'], 'openai'), '');
  assert.equal(a({ baseURL: 'https://api.openai.com.evil.example/v1' }, ['OPENAI_API_KEY'], 'openai'), '');
  assert.equal(a({ baseURL: 'https://evilopenai.com' }, ['OPENAI_API_KEY'], 'openai'), '');
  assert.equal(a({ baseURL: 'https://gw.example.com' }, ['ANTHROPIC_API_KEY'], 'anthropic'), '');
  assert.equal(a({ baseURL: 'https://gw.example.com' }, ['XAI_API_KEY'], 'grok'), '');
  assert.equal(a({ baseURL: 'https://gw.example.com' }, ['ZAI_API_KEY'], 'zai'), '');
  assert.equal(a({ baseURL: 'https://gw.example.com', apiKey: 'explicit-fake' }, ['OPENAI_API_KEY'], 'openai'), 'explicit-fake');
});
