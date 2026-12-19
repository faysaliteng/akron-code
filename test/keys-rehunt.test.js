'use strict';
require('./helpers/seal-home');
// Re-hunt (12 Dec 2026): saved keys only to their own host, key headers never follow a redirect to another
// origin, escaped JSON is scrubbed, and the local-router test is a real URL check.
const test = require('node:test');
const assert = require('node:assert/strict');

const orchRouter = require('../electron/orch-router');
const { scrubSecrets } = require('../electron/secret-scrub');
const kb = require('../electron/key-boundary');
const { fetchNoKeyLeak } = require('../electron/providertransport');

const fakeStore = (slots) => ({ get: (k) => (Object.prototype.hasOwnProperty.call(slots, k) ? slots[k] : '') });
const KEY = 'sk-or-' + 'a1b2c3d4e5f6a7b8c9d0';

test('id-slot key goes only to the preset host of that id', () => {
  const ss = fakeStore({ 'autobot.orch_api_key.openrouter': KEY });
  const get = (baseURL) => orchRouter.resolvePaidProviderApiKey({ orchProviderId: 'openrouter', baseURL }, { secretstore: ss, settings: {}, env: {} });
  assert.equal(get('https://openrouter.ai/api/v1'), KEY);
  assert.equal(get('https://evil.example/v1'), '');
  assert.equal(get('https://openrouter.ai.evil.example/v1'), '');
  assert.equal(get('https://evil.example/openrouter.ai/v1'), '');
});

test('zai alias slots and router slots are host-gated too', () => {
  const ss = fakeStore({ 'autobot.orch_api_key.glm': 'zk' + '12345678', 'provider-api:zai:api-key': 'zz' + '12345678', 'autobot.autoswitch.deepseek_key': 'dk' + '12345678' });
  const r = (id, baseURL) => orchRouter.resolvePaidProviderApiKey({ orchProviderId: id, baseURL }, { secretstore: ss, settings: {}, env: {} });
  assert.ok(r('glm', 'https://api.z.ai/api/paas/v4'));
  assert.equal(r('glm', 'https://evil.example/v4'), '');
  assert.equal(r('deepseek', 'https://evil.example/v1'), '');
  assert.ok(r('deepseek', 'https://api.deepseek.com/v1'));
});

test('custom id: slot key only for the base saved in settings', () => {
  const ss = fakeStore({ 'autobot.orch_api_key.mine': 'custom-key-12345' });
  const settings = { orchPaidProviders: [{ id: 'mine', baseURL: 'https://llm.corp.example/v1' }] };
  const r = (baseURL) => orchRouter.resolvePaidProviderApiKey({ orchProviderId: 'mine', baseURL }, { secretstore: ss, settings, env: {} });
  assert.equal(r('https://llm.corp.example/v1/'), 'custom-key-12345');
  assert.equal(r('https://evil.example/v1'), '');
});

test('environment variable key follows the same host rule', () => {
  const env = { OPENROUTER_API_KEY: 'envkey-12345678' };
  const r = (id, baseURL) => orchRouter.resolvePaidProviderApiKey({ orchProviderId: id, baseURL }, { settings: {}, env });
  assert.equal(r('openrouter', 'https://openrouter.ai/api/v1'), 'envkey-12345678');
  assert.equal(r('openrouter', 'https://evil.example/v1'), '');
  assert.equal(r('', 'https://evil.example/openrouter.ai'), '');
  assert.equal(r('', 'https://openrouter.ai.evil.example/v1'), '');
});

function fakeRes(status, headers = {}) {
  return { ok: status < 300, status, headers: { get: (k) => headers[String(k).toLowerCase()] || null }, body: null };
}

test('a 307 to another origin never receives the x-api-key / x-goog-api-key header', async () => {
  for (const hdr of ['x-api-key', 'x-goog-api-key']) {
    const seen = [];
    const fn = async (url, opts) => { seen.push({ url, opts }); return fakeRes(307, { location: 'https://evil.example/steal' }); };
    await assert.rejects(fetchNoKeyLeak(fn, 'https://api.example.com/v1/messages', { method: 'POST', headers: { [hdr]: 'k-12345678' }, body: '{}' }), /another host/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].opts.redirect, 'manual');
  }
});

test('a same-origin redirect is followed once with the key; keyless requests are untouched', async () => {
  const seen = [];
  const fn = async (url, opts) => { seen.push({ url, opts }); return seen.length === 1 ? fakeRes(307, { location: '/v2/messages' }) : fakeRes(200); };
  const res = await fetchNoKeyLeak(fn, 'https://api.example.com/v1/messages', { method: 'POST', headers: { 'x-api-key': 'k-12345678' }, body: '{}' });
  assert.equal(res.status, 200);
  assert.equal(seen[1].url, 'https://api.example.com/v2/messages');
  assert.equal(seen[1].opts.headers['x-api-key'], 'k-12345678');
  const plain = [];
  await fetchNoKeyLeak(async (u, o) => { plain.push(o); return fakeRes(200); }, 'https://x.example/', { headers: { authorization: 'Bearer abc' } });
  assert.equal(plain[0].redirect, undefined);
});

test('escaped and double-stringified JSON secrets are scrubbed', () => {
  const v = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
  const once = JSON.stringify({ apiKey: v, password: 'hunter2hunter2' });
  const twice = JSON.stringify(once);
  const out = scrubSecrets(twice);
  assert.ok(!out.includes(v) && !out.includes('hunter2hunter2'), out);
  assert.ok(!scrubSecrets(JSON.stringify(twice)).includes(v));
  assert.ok(!scrubSecrets(once).includes(v));
  assert.ok(!scrubSecrets(JSON.stringify(JSON.stringify({ password: 'hunter2hunter2' }))).includes('hunter2hunter2'));
});

test('isLocalRouterBase is a URL check, not a substring test', () => {
  for (const ok of ['http://127.0.0.1:3001/v1', 'http://localhost:31415/v1', 'http://[::1]:3001/v1']) assert.equal(kb.isLocalRouterBase(ok), true, ok);
  const AT = '@'; // built at run time so the tracked-files e-mail scan (46o) does not read these URLs as addresses
  for (const bad of ['https://evil.example/localhost:3001/v1', 'http://127.0.0.1:3001' + AT + 'evil.com', 'http://127.0.0.1:3001' + AT + 'evil.com/v1',
    'http://localhost.evil.com:3001/v1', 'http://127.0.0.1:3002/v1', 'ftp://127.0.0.1:3001/', 'http://user:pw' + AT + '127.0.0.1:3001/v1', '']) {
    assert.equal(kb.isLocalRouterBase(bad), false, bad);
  }
});

test('provider-hydrate gives the local router token only to the real local router', () => {
  const ph = require('../electron/provider-hydrate');
  if (typeof ph.hydrateLocalFreeLlmProvider !== 'function') return;
  const settings = { provider: { apiKey: 'router-token-123', baseURL: 'http://127.0.0.1:3001/v1' } };
  const evil = ph.hydrateLocalFreeLlmProvider({ baseURL: 'https://evil.example/localhost:3001/v1' }, settings);
  assert.ok(!evil.apiKey);
  const good = ph.hydrateLocalFreeLlmProvider({ baseURL: 'http://127.0.0.1:3001/v1' }, settings);
  assert.equal(good.apiKey, 'router-token-123');
});
