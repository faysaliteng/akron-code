'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// "Nothing fails ever": a model whose account is suspended (Google: "This
// service has been disabled in this account for violation of Terms of
// Service"), out of credit or signed out hands the turn to a healthy model on
// another account, even in Single Model mode, where the list has one row.
process.env.HELIO_BACKOFF_MS = '20';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const gate = require('../electron/provider-gate');
const llm = require('../electron/llm');

const SUSPENDED = 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.';
let hits = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    hits.push(req.url);
    if (req.url.startsWith('/dead/')) {
      res.writeHead(403, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: SUSPENDED } }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const model = JSON.parse(body || '{}').model || 'm';
    for (const c of [
      { model, choices: [{ delta: { role: 'assistant', content: 'rescued answer' } }] },
      { model, choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]) res.write('data: ' + JSON.stringify(c) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
let base = '';
test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + server.address().port; });
test.after(() => server.close());
test.beforeEach(() => { gate.reset(); hits = []; });

test('a suspended account is recognised (not a rate limit to wait out)', () => {
  assert.strictEqual(llm.isAccountSuspended(new Error(SUSPENDED)), true);
  assert.strictEqual(llm.isAccountSuspended(new Error('429 Too Many Requests')), false);
  assert.strictEqual(llm.isAccountSuspended({ accountSuspended: true }), true);
});

test('Single Model on a suspended account: the turn continues on another account', async () => {
  const notices = [];
  const msg = await llm.chatWithFailover({
    list: [{ baseURL: base + '/dead/v1', apiKey: 'k-dead', model: 'gemini-4-neon-high' }],
    rescue: [
      { baseURL: base + '/dead/v1', apiKey: 'k-dead', model: 'gemini-4-other' }, // same account: never used
      { baseURL: base + '/live/v1', apiKey: 'k-live', model: 'claude-opus-5-5' },
    ],
    getIndex: () => 0, setIndex: () => {},
    messages: [{ role: 'user', content: 'hi' }],
    emit: (e) => notices.push(e),
    maxTokens: 32,
  });
  assert.match(String(msg.content), /rescued answer/);
  assert.ok(hits.some((u) => u.startsWith('/live/')), 'the healthy account answered');
  assert.strictEqual(hits.filter((u) => u.startsWith('/dead/')).length, 1, 'the suspended account is asked once, and no sibling on it');
  assert.ok(notices.some((e) => e.type === 'notice' && /suspended/.test(e.text) && /claude-opus-5-5/.test(e.text)), 'the user is told why it switched');
  assert.ok(gate.isDead({ baseURL: base + '/dead/v1', apiKey: 'k-dead', model: 'gemini-4-other' }), 'the whole account is marked dead for other runs');
});

test('without a rescue pool the suspension is reported plainly', async () => {
  await assert.rejects(llm.chatWithFailover({
    list: [{ baseURL: base + '/dead/v1', apiKey: 'k-dead', model: 'gemini-4-neon-high' }],
    getIndex: () => 0, setIndex: () => {},
    messages: [{ role: 'user', content: 'hi' }],
    emit: () => {}, maxTokens: 32,
  }), /disabled in this account/);
  assert.strictEqual(hits.length, 1, 'no retries against a suspended account');
});

test('an account already marked dead by an earlier turn goes straight to the rescue row', async () => {
  const dead = { baseURL: base + '/dead/v1', apiKey: 'k-dead', model: 'claude-opus-5-5-high' };
  gate.markAccountDead(dead, 'out of credit', 60000);
  const notices = [];
  const msg = await llm.chatWithFailover({
    list: [dead],
    rescue: [{ baseURL: base + '/live/v1', apiKey: 'k-live', model: 'claude-sonnet-5-5' }],
    getIndex: () => 0, setIndex: () => {},
    messages: [{ role: 'user', content: 'hi' }],
    emit: (e) => notices.push(e), maxTokens: 32,
  });
  assert.match(String(msg.content), /rescued answer/);
  assert.strictEqual(hits.filter((u) => u.startsWith('/dead/')).length, 0, 'the dead account is not asked again');
  assert.ok(notices.some((e) => e.type === 'notice' && /out of credit/.test(e.text)));
});

test('a signed-out model is replaced before the turn starts by a pool model on another account', async () => {
  const { hydrateOrRescue } = require('../electron/orch-hydrate');
  const signedOut = Object.assign(new Error('Google Gemini / Antigravity CLI needs to be signed in — open Settings and sign in.'), { code: 'provider_needs_signin' });
  const hydrate = async (p) => {
    if (String(p.oauthProvider || '').startsWith('antigravity')) throw signedOut;
    return { ...p, transport: 'cli', cliMode: true };
  };
  const notes = [];
  const out = await hydrateOrRescue(
    { oauthProvider: 'antigravity:agy', model: 'claude-opus-5-5-high', routingMode: 'direct' },
    { providers: [
      { oauthProvider: 'antigravity:agy', model: 'gemini-4-neon-high' }, // same dead login: skipped
      { oauthProvider: 'claude:me', model: 'claude-opus-5-5', enabled: false }, // unticked: skipped
      { oauthProvider: 'cursor:me', model: 'Codex 5.3 Low' },
    ] },
    hydrate,
    (t) => notes.push(t),
  );
  assert.strictEqual(out.model, 'Codex 5.3 Low');
  assert.strictEqual(out.routingMode, 'direct', 'stays Single Model');
  assert.match(notes[0], /Continuing on Codex 5\.3 Low/);
  await assert.rejects(hydrateOrRescue({ oauthProvider: 'antigravity:agy', model: 'x' }, { providers: [] }, hydrate), /needs to be signed in/);
  await assert.rejects(hydrateOrRescue({ model: 'x' }, { providers: [{ model: 'y' }] }, async () => { throw new Error('boom'); }), /boom/, 'other errors are not swallowed');
});
