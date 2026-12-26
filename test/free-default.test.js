'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// "auto" with nothing behind it: whoever is signed in to an AI gets an answer to the first message, not "no AI model is connected yet".
const { describe, it } = require('node:test'); const assert = require('node:assert'); const http = require('node:http');
const { settle } = require('../electron/free-default'); const local = require('../electron/local-router-url'); const freellm = require('../electron/freellm');
const TOKEN = 'made-up-router-token'; const START = { baseURL: 'http://localhost:3001/v1', apiKey: TOKEN, model: 'auto', routingMode: 'direct' };
const NO_KEYS = () => freellm.normalizeConfig({ token: TOKEN }); const WITH_KEY = () => freellm.normalizeConfig({ token: TOKEN, providers: { groq: { apiKey: 'made-up' } } });
const says = (status, body = {}) => async () => ({ status, json: async () => body }); const refused = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };

describe('"auto" on a free router with nothing behind it', () => {
  it('means: from what the user is signed in to', async () => {
    for (const fetchImpl of [says(503), says(401), says(403), says(200, { data: [] }), refused]) assert.deepStrictEqual(await settle(START, { fetchImpl, config: NO_KEYS }), { ...START, routingMode: 'auto' });
    assert.strictEqual((await settle({ baseURL: START.baseURL, model: '', apiKey: '' }, { fetchImpl: says(503), config: NO_KEYS })).routingMode, 'auto');
  });
  it('stays the router when it has a key, when another router stands behind it, or when the answer is slow or unclear', async () => {
    let asked = 0; assert.strictEqual(await settle(START, { fetchImpl: async () => { asked++; }, config: WITH_KEY }), START); assert.strictEqual(asked, 0, 'with a key nothing is asked');
    for (const fetchImpl of [says(200, { data: [{ id: 'auto' }] }), says(500), says(200, null), async () => { throw new Error('timed out'); }]) assert.strictEqual(await settle(START, { fetchImpl, config: NO_KEYS }), START);
    assert.strictEqual(await settle(START, { fetchImpl: says(503), config: () => null }), START);
  });
  it('never touches what was picked: a model by name, an account, a key, another address, another way of routing', async () => {
    let asked = 0; const fetchImpl = async () => { asked++; return { status: 503 }; };
    for (const p of [{ ...START, model: 'groq/qwen' }, { ...START, oauthProvider: 'claude:me' }, { ...START, apiKey: 'another' }, { ...START, baseURL: 'http://127.0.0.1:3001@evil.test/v1' }, { ...START, baseURL: 'https://api.example.com/v1' }, { ...START, routingMode: 'orchestrator' }, { ...START, routingMode: 'auto' }, null, undefined]) assert.strictEqual(await settle(p, { fetchImpl, config: NO_KEYS }), p);
    assert.strictEqual(asked, 0, 'and nothing is asked for them');
  });
  it('the real router says so, too, and runs no model', async () => {
    const h = await freellm.start({ config: { token: TOKEN }, port: 0, upstreamURL: false }); local.setLocalRouterBase(h.url);
    try { assert.strictEqual((await settle(START, { config: NO_KEYS })).routingMode, 'auto'); } finally { local.setLocalRouterBase(''); await h.stop(); }
    const seen = []; const other = http.createServer((q, r) => { seen.push(q.method + ' ' + q.url); r.end('{"data":[{"id":"auto"},{"id":"small-one"}]}'); }); await new Promise((r) => other.listen(0, '127.0.0.1', r)); local.setLocalRouterBase(`http://127.0.0.1:${other.address().port}/v1`);
    try { assert.strictEqual(await settle(START, { config: NO_KEYS }), START); assert.deepStrictEqual(seen, ['GET /v1/models']); } finally { local.setLocalRouterBase(''); other.close(); }
  });
  it('shows no red dot beside "auto" on a first start: no key was rejected', async () => {
    const { probe } = require('../electron/providerstatus'); const fetchImpl = async () => ({ status: 401, text: async () => 'invalid router token' });
    assert.strictEqual((await probe(START.baseURL, TOKEN, { fetchImpl, withoutKeys: () => true })).state, 'unknown');
    assert.strictEqual((await probe(START.baseURL, TOKEN, { fetchImpl, withoutKeys: () => false })).state, 'badkey'); assert.strictEqual((await probe('https://api.example.com/v1', 'k', { fetchImpl, withoutKeys: () => true })).state, 'badkey');
  });
});
