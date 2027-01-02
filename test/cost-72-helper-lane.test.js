'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 72 (a): one cheap lane for helper calls, hard input caps, a fair share per file.
const test = require('node:test');
const assert = require('node:assert/strict');
const hl = require('../electron/helper-lane');

test('fairShare: small items keep everything, big ones split the rest', () => {
  assert.deepEqual(hl.fairShare([10, 1000, 20], 300), [10, 270, 20]);
  assert.deepEqual(hl.fairShare([500, 500], 300), [150, 150]);
  assert.deepEqual(hl.fairShare([], 100), []);
  const out = hl.fairShare([5000, 30, 40, 9000], 1000);
  assert.ok(out.reduce((a, b) => a + b, 0) <= 1000);
  assert.equal(out[1], 30);
  assert.equal(out[2], 40);
});

test('capMessages: under the cap is untouched, over the cap is cut fairly', () => {
  const small = [{ role: 'user', content: 'hi' }];
  assert.equal(hl.capMessages(small, 100).capped, false);
  const msgs = [
    { role: 'system', content: 'S'.repeat(4000) },
    { role: 'user', content: 'a'.repeat(200) },
    { role: 'user', content: 'b\n'.repeat(5000) },
  ];
  const r = hl.capMessages(msgs, 3000);
  assert.equal(r.capped, true);
  assert.ok(r.chars <= 3000 + 200, `chars ${r.chars}`);
  assert.ok(r.messages[0].content.length <= 750 + 5, 'system keeps at most a quarter');
  assert.equal(r.messages[1].content, 'a'.repeat(200), 'a short message is never cut');
  assert.match(r.messages[2].content, /cut by Akron's helper cap/);
});

test('fitDiff: every file gets a share, a big lock file no longer hides the rest', () => {
  const chunk = (name, n) => ({ header: `diff --git a/${name} b/${name}`, body: `diff --git a/${name} b/${name}\n` + `+line of ${name}\n`.repeat(n) });
  const chunks = [chunk('a.js', 20), chunk('package-lock.json', 4000), chunk('b.js', 30), chunk('c.js', 25)];
  const { parts, truncated } = hl.fitDiff(chunks, 8000);
  assert.equal(truncated, true);
  assert.equal(parts.length, 4);
  for (const name of ['a.js', 'b.js', 'c.js']) assert.ok(parts.join('').includes(`+line of ${name}`), name);
  assert.match(parts[1], /more bytes of this file's diff not shown/);
  assert.ok(parts.join('').length <= 8000 + 200);
});

test('scm.filterDiffForModel shows every file of a diff with a large early file', () => {
  const scm = require('../electron/ide/scm');
  const file = (name, n) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,1 +1,${n} @@\n` + `+x = ${name}\n`.repeat(n);
  const diff = [file('src/a.js', 10), file('package-lock.json', 3000), ...Array.from({ length: 10 }, (_, i) => file(`src/f${i}.js`, 15))].join('');
  const out = scm.filterDiffForModel(diff);
  const text = typeof out === 'string' ? out : (out.text || out.diff || JSON.stringify(out));
  for (let i = 0; i < 10; i++) assert.ok(text.includes(`src/f${i}.js`), `src/f${i}.js missing`);
});

test('rowsFor: cheap lane puts a small model first, the chat model last resort', () => {
  const rows = hl.rowsFor({ feature: 'commit-message', provider: { kind: 'anthropic', model: 'claude-opus-5-5', apiKey: 'k' } });
  assert.ok(rows.length >= 2, JSON.stringify(rows.map((r) => r.model)));
  assert.match(String(rows[0].model), hl.SMALL_RE);
  assert.equal(rows[rows.length - 1].model === 'claude-opus-5-5' || rows.some((r) => r.model === 'claude-opus-5-5'), true);
});

test('rowsFor: chat lane keeps the picked model; explicit rows are used as given', () => {
  const p = { kind: 'anthropic', model: 'claude-opus-5-5', apiKey: 'k' };
  const chat = hl.rowsFor({ feature: 'inline-edit', provider: p });
  assert.equal(chat.length, 1);
  assert.equal(chat[0].model, 'claude-opus-5-5');
  const given = [{ model: 'x-1', baseURL: 'u' }, { model: 'x-1', baseURL: 'u' }, { model: 'y-2', baseURL: 'u' }];
  assert.deepEqual(hl.rowsFor({ feature: 'change-review', rows: given }).map((r) => r.model), ['x-1', 'y-2']);
});

test('run: caps output tokens and input, takes the lean path, meters the call', async () => {
  hl.ledger.reset();
  let seen = null;
  const fake = async (o) => { seen = o; return { content: 'ok', model: 'claude-haiku-4-5', usage: { prompt_tokens: 100, completion_tokens: 10 } }; };
  const usageSeen = [];
  const r = await hl.run({
    feature: 'commit-message',
    rows: [{ model: 'claude-haiku-4-5' }],
    messages: [{ role: 'user', content: 'z'.repeat(100000) }],
    maxTokens: 9999,
    chatWithFailover: fake,
    onUsage: (u, m) => usageSeen.push([u, m]),
  });
  assert.equal(r.content, 'ok');
  assert.equal(r.capped, true);
  assert.equal(seen.maxTokens, hl.FEATURES['commit-message'].outputTokens);
  assert.ok(seen.messages[0].content.length <= hl.FEATURES['commit-message'].inputChars);
  assert.equal(seen.cliSingleTurn, true);
  assert.equal(seen.fastTurn, true);
  assert.equal(seen.localModel, false, 'a helper call never goes to Akron Tiny');
  assert.equal(usageSeen.length, 1);
  const s = hl.ledger.summary();
  const row = s.rows.find((x) => x.feature === 'commit-message');
  assert.equal(row.calls, 1);
  assert.equal(row.prompt, 100);
  assert.equal(row.completion, 10);
  assert.equal(row.inTurn, 1);
});

test('run: no helper asks Akron Tiny; unknown features fall back to chat-once', async () => {
  hl.ledger.reset();
  let seen = null;
  const fake = async (o) => { seen = o; return { content: 'x', usage: null }; };
  for (const feature of Object.keys(hl.FEATURES)) {
    await hl.run({ feature, rows: [{ model: 'm' }], messages: [{ role: 'user', content: 'q' }], chatWithFailover: fake });
    assert.equal(seen.localModel, false, feature);
  }
  await hl.run({ feature: 'no-such-thing', rows: [{ model: 'm' }], messages: [{ role: 'user', content: 'q' }], chatWithFailover: fake });
  assert.ok(hl.ledger.summary().rows.some((r) => r.feature === 'chat-once'));
});

test('ledger stores numbers only, never text', async () => {
  hl.ledger.reset();
  await hl.run({ feature: 'pr-summary', rows: [{ model: 'm' }], messages: [{ role: 'user', content: 'SECRET-PROMPT-TEXT' }], chatWithFailover: async () => ({ content: 'SECRET-REPLY', usage: { input_tokens: 5, output_tokens: 2 } }) });
  const dump = JSON.stringify(hl.ledger.summary());
  assert.ok(!dump.includes('SECRET'));
});

test('chatOnce delegates to the helper lane with a feature', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(src, /helper-lane/);
});

test('the fast model of a Gemini account is Neon Low, not the same Pro or Orchestrator model ("gemini" is not "mini")', () => {
  // Round on installed 1.7.51 (5 Dec): verify_ui ran on gemini-pro-orchestrator-neon, because a bare "mini"
  // in the already-fast pattern matched every "gemini" model.
  const orr = require('../electron/orch-router');
  for (const model of ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-4-carbon-high', 'gemini-4-neon-high']) {
    assert.equal(orr.selectFastConversationalModel({ model, oauthProvider: 'antigravity:agy' }).model, 'gemini-4-neon-low', model);
  }
  for (const model of ['gpt-5-mini', 'o4-mini', 'gemini-3.8-flash-high', 'gemini-4-neon-low', 'claude-haiku-5-5']) {
    assert.equal(orr.selectFastConversationalModel({ model, oauthProvider: 'x' }).model, model, `${model} is already fast`);
  }
  const vu = require('../electron/verify-ui');
  assert.equal(vu.visionProvider({ model: 'gemini-pro-orchestrator-neon', oauthProvider: 'antigravity:agy' }).model, 'gemini-4-neon-low');
});

test('verify_ui through a subscription CLI is metered in the side-call ledger like every other side call', async () => {
  // Round on installed 1.7.51 (5 Dec): a verify_ui call through the bridge on an Antigravity account left no
  // side-calls.json at all: the CLI branch is an agent run, not a chatOnce.
  hl.ledger.reset();
  const vu = require('../electron/verify-ui');
  const llm = { runAgent: async ({ emit }) => {
    emit({ type: 'usage', live: true, usage: { prompt_tokens: 1, completion_tokens: 1 } });
    emit({ type: 'delta', text: '{"pass": true, "summary": "ok", "issues": []}' });
    emit({ type: 'usage', model: 'gemini-4-neon-low', usage: { prompt_tokens: 3100, completion_tokens: 42, cache_read_input_tokens: 900 } });
    return [];
  } };
  const text = await vu.askModel({ provider: { model: 'gemini-4-neon-low', oauthProvider: 'antigravity:agy' }, shots: [], facts: {}, expect: 'x', dir: '' },
    { llm, cli: { isCliProvider: () => true }, lane: hl });
  assert.match(text, /"pass": true/);
  const row = hl.ledger.summary().rows.find((r) => r.feature === 'verify-ui');
  assert.ok(row, 'verify-ui is in the ledger');
  assert.equal(row.calls, 1); assert.equal(row.prompt, 3100); assert.equal(row.completion, 42); assert.equal(row.cacheRead, 900);
  assert.equal(row.lastModel, 'gemini-4-neon-low');
  // a run that fails is still counted (it cost something), and the error still reaches the caller
  await assert.rejects(vu.askModel({ provider: { model: 'm' }, shots: [], facts: {}, expect: '', dir: '' },
    { llm: { runAgent: async () => { throw new Error('signed out'); } }, cli: { isCliProvider: () => true }, lane: hl }), /signed out/);
  assert.equal(hl.ledger.summary().rows.find((r) => r.feature === 'verify-ui').calls, 2);
});
