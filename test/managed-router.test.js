'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Managed Auto routing (akroncode.dev): used only when the user has no routing key of
// their own; any failure falls back to the built-in rules; never blocks a message.
const test = require('node:test');
const assert = require('node:assert');
const tr = require('../electron/task-router');
const np = require('../electron/net-policy');

const models = ['claude-opus-5-5', 'gpt-5.5-mini', 'gemini-4-carbon-medium'];
const noKey = { source: 'openrouter_free', apiKey: '' };

test('managed router decides when no key is set', async () => {
  let seen = null;
  tr.setManagedRouter(async (q) => { seen = q; return { role: 'planner', tier: 5, modelId: 'claude-opus-5-5', reason: 'multi-file refactor' }; });
  try {
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'Refactor the auth module across all services', words: 'Refactor the auth module across all services', availableModels: models, autoSwitchConfig: noKey, fetchImpl: async () => { throw new Error('no direct calls'); } });
    assert.strictEqual(out.via, 'akron-router');
    assert.strictEqual(out.model, 'claude-opus-5-5');
    assert.ok(seen && seen.prompt.includes('Refactor') && seen.roster && Array.isArray(seen.roster.coder));
  } finally { tr.setManagedRouter(null); }
});

test('managed router failure falls back to built-in rules', async () => {
  tr.setManagedRouter(async () => { const e = new Error('429'); e.status = 429; throw e; });
  try {
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'hi', words: 'hi', availableModels: models, autoSwitchConfig: noKey });
    assert.strictEqual(out.via, 'heuristic');
    assert.ok(models.includes(out.model));
  } finally { tr.setManagedRouter(null); }
});

test('a model the server invents is never used', async () => {
  tr.setManagedRouter(async () => ({ role: 'coder', tier: 3, modelId: 'evil-model', reason: 'x' }));
  try {
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'write a function', words: 'write a function', availableModels: models, autoSwitchConfig: noKey });
    assert.ok(models.includes(out.model), out.model);
  } finally { tr.setManagedRouter(null); }
});

test('the user\'s own key wins over the managed router', async () => {
  let called = false;
  tr.setManagedRouter(async () => { called = true; return null; });
  try {
    const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ model: 'deepseek-v4-flash', choices: [{ message: { content: '{"role":"fast","tier":1,"modelId":"gpt-5.5-mini","reason":"greeting"}' } }] }) });
    const out = await tr.dispatchWithDeepSeekFlash({ prompt: 'hi', words: 'hi', availableModels: models, autoSwitchConfig: { source: 'deepseek_api', apiKey: 'sk-test' }, fetchImpl });
    assert.strictEqual(called, false);
    assert.strictEqual(out.source, 'deepseek_api');
  } finally { tr.setManagedRouter(null); }
});

test('the managed router is listed and Local-only turns it off', () => {
  const c = np.CONNECTIONS.find((x) => x.id === 'managedRouter');
  assert.ok(c && c.hosts.includes('akroncode.dev') && /1,200 characters/.test(c.sends));
  assert.strictEqual(np.allowed('managedRouter', { localOnly: true }), false);
  assert.strictEqual(np.allowed('managedRouter', {}), true);
});

// From 19 December 2026 to 1.8.70 the choice of Auto itself went past the hosted decision maker: only the function
// above asked it, which an ordinary chat does not use.
const rows = { enabled: true, providers: ['claude-opus-5-6', 'claude-haiku-5-5', 'claude-sonnet-5-6'].map((model, i) => ({ id: `p${i}`, model, baseURL: 'https://api.anthropic.com/v1', apiKey: 'k', enabled: true })) };
const auto = (text, extra = {}) => tr.classifyAndSelect({ messages: [{ role: 'user', content: text }], words: text, orchestrator: rows, provider: { routingMode: 'auto', model: 'auto' }, autoRouterConfig: noKey, ...extra });

test('Auto asks the hosted decision maker for a request, with the typed words only', async () => {
  const asked = [];
  tr.setManagedRouter(async (q) => { asked.push(q); return { role: 'planner', tier: 5, modelId: 'claude-opus-5-6', reason: 'hard' }; });
  try {
    const out = await auto('Fix the state bug in InputBar.jsx and add a test', { messages: [{ role: 'user', content: '[Tool actions taken in your previous turn — for your own context]\n- Read(src/pricing.js) → MARGIN\n\n---\n\nFix the state bug in InputBar.jsx and add a test\n\nAttached files:\n\n--- FILE: a.csv ---\nContoso\n--- END FILE: a.csv ---' }] });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].prompt, 'Fix the state bug in InputBar.jsx and add a test');
    assert.doesNotMatch(JSON.stringify(asked), /MARGIN|Contoso/);
    assert.ok(asked[0].roster.planner.includes('claude-opus-5-6'));
    assert.equal(out.chosen.model, 'claude-opus-5-6');
    assert.equal(out.classification.via, 'akron-router');
    // Nobody typed it (a command's text, an agent's report, a sub-agent), small talk, a picture, a key of one's own.
    await auto('Explain this file:\n\nexport const MARGIN = 0.42;', { words: '' });
    await auto('hi');
    await auto('what is on this picture', { messages: [{ role: 'user', content: [{ type: 'text', text: 'what is on this picture' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }] });
    await auto('Write a parser for dates', { autoRouterConfig: { source: 'deepseek_api', apiKey: 'sk-test' }, fetchImpl: async () => { throw new Error('offline'); } });
    await auto('Write a parser for dates', { autoRouterConfig: null, store: false });
    assert.equal(asked.length, 1);
  } finally { tr.setManagedRouter(null); }
});

test('no answer from the hosted decision maker: Auto chooses as before, and says once why', async () => {
  tr._resetPaidPlanNotice();
  const text = 'Fix the state bug in InputBar.jsx and add a test';
  const classifier = [];
  const callClassifier = async (...a) => { classifier.push(a); throw new Error('no'); };
  try {
    tr.setManagedRouter(null);
    const before = await auto(text, { callClassifier });
    tr.setManagedRouter(async () => { const e = new Error('Akron\'s hosted decision maker is part of Pro'); e.code = 'router_paid_only'; throw e; });
    const free = await auto(text, { callClassifier });
    assert.equal(free.chosen.model, before.chosen.model);
    assert.equal(free.classification.via, before.classification.via);
    assert.match(free.classification.notice, /part of Pro/);
    assert.equal(free.classification.noticeAction.label, 'Add a key');
    assert.equal((await auto(text, { callClassifier })).classification.notice, undefined, 'once');
    for (const answer of [async () => null, async () => { throw new Error('fetch failed'); }, async () => ({ role: 'coder', tier: 3, modelId: 'a-model-nobody-has' })]) {
      tr.setManagedRouter(answer);
      const out = await auto(text, { callClassifier });
      assert.ok(rows.providers.some((p) => p.model === out.chosen.model), out.chosen.model);
      assert.equal(out.classification.notice, undefined);
    }
    assert.ok(classifier.length >= 2, 'the small classifier is still asked when the hosted one has no answer');
  } finally { tr.setManagedRouter(null); tr._resetPaidPlanNotice(); }
});

test('a real turn on Auto hands its typed words over; a command, a sub-agent and a worker hand over none', async (t) => {
  const llm = require('../electron/llm');
  const asked = [];
  const srv = require('node:http').createServer(async (q, r) => { for await (const _ of q); r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(`data: ${JSON.stringify({ id: '1', model: 'm', choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.mock.method(require('../electron/akron-tiny'), 'isLocalChat', () => false); // this server stands for two models in the cloud
  const row = (model) => ({ id: model, model, baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'k', enabled: true });
  const orchestrator = { enabled: true, providers: [row('claude-opus-5-6'), row('claude-haiku-5-5')] };
  const text = 'Fix the state bug in InputBar.jsx and add a test';
  const go = (extra) => llm.runAgent({ provider: { model: 'auto', routingMode: 'auto' }, orchestrator, autoRouterConfig: noKey, messages: [{ role: 'user', content: text }], maxSteps: 1, useMemory: false, cwd: process.env.AUTOBOT_HOME, emit: () => {}, callClassifier: async () => { throw new Error('no'); }, ...extra });
  tr.setManagedRouter(async (q) => { asked.push(q.prompt); return { role: 'fast', tier: 1, modelId: 'claude-haiku-5-5', reason: 'small' }; });
  try {
    await go({ words: text });
    assert.deepEqual(asked, [text]);
    await go({});
    await go({ words: text, depth: 1 });
    await go({ words: text, workerTurn: true });
    assert.deepEqual(asked, [text]);
  } finally { tr.setManagedRouter(null); srv.closeAllConnections(); srv.close(); }
});

test('Auto with nothing but models on this computer asks nobody else', async () => {
  const asked = [];
  tr.setManagedRouter(async (q) => { asked.push(q.prompt); return { role: 'fast', tier: 1, modelId: 'qwen4:35b', reason: 'small' }; });
  const local = (model, port) => ({ model, baseURL: `http://localhost:${port}/v1`, apiKey: 'x', enabled: true });
  const text = 'Fix the state bug in InputBar.jsx and add a test';
  try {
    for (const providers of [[local('qwen4:35b', 11434)], [local('qwen4:35b', 11434), local('deepseek-coder-v4', 1234)], []]) {
      const out = await tr.classifyAndSelect({ messages: [{ role: 'user', content: text }], words: text, orchestrator: { enabled: true, providers }, provider: { routingMode: 'auto', model: 'auto' }, autoRouterConfig: noKey, callClassifier: async () => { throw new Error('no'); } });
      assert.deepEqual(asked, []);
      if (providers.length) assert.ok(providers.some((p) => p.model === out.chosen.model), 'the rules chose one of them');
    }
    await auto(text);
    assert.deepEqual(asked, [text], 'with a cloud model in the list it is asked');
  } finally { tr.setManagedRouter(null); }
});
