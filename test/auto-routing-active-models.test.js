'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Auto picker: simple asks stay on a fast model (even with Swarm on), rate-limited
// rows are skipped, and the browser bot's akron-default uses the same picker.
const test = require('node:test');
const assert = require('node:assert');

process.env.AKRON_ISOLATE_RUNTIMES = '1';
const taskRouter = require('../electron/task-router');
const gate = require('../electron/provider-gate');

const claude = (model) => ({ model, oauthProvider: 'claude:claude-code', accessToken: 'test-token' });
const orch = () => ({ enabled: true, providers: [claude('claude-opus-5-5'), claude('claude-sonnet-5-5'), claude('claude-haiku-5-5')] });
const ask = (text) => [{ role: 'user', content: text }];

test.beforeEach(() => { try { gate.reset(); } catch (_) {} });

test('Swarm on: a one-line reply request stays on the fast model, not Opus', async () => {
  const r = await taskRouter.classifyAndSelect({ messages: ask('Reply with exactly this text and nothing else: OK-123'), orchestrator: orch(), store: false, swarm: true });
  assert.strictEqual(r.chosen.model, 'claude-haiku-5-5');
});

test('Swarm on: real multi-file work still goes to the planner tier', async () => {
  const r = await taskRouter.classifyAndSelect({ messages: ask('Build a multi-file dashboard app with React and tests'), orchestrator: orch(), store: false, swarm: true });
  assert.strictEqual(r.chosen.model, 'claude-opus-5-5');
});

test('a rate-limited model is skipped by Auto and left out of its failover chain', async () => {
  gate.rateLimited(claude('claude-haiku-5-5'), 60000);
  const r = await taskRouter.classifyAndSelect({ messages: ask('what is 2+2'), orchestrator: orch(), store: false, gate });
  assert.notStrictEqual(r.chosen.model, 'claude-haiku-5-5');
  assert.ok(!r.failoverChain.some((x) => x.model === 'claude-haiku-5-5'));
});

test('browser bot akron-default picks by difficulty and skips limited rows', async () => {
  const eb = require('../electron/extbridge');
  const st = eb._internal.state;
  st.getProvider = () => ({ model: 'deepseek-reasoner', baseURL: 'https://api.deepseek.com/v1', apiKey: 'k' });
  st.getOrchestrator = () => orch();
  st.getExtraProviders = () => [];
  const sys = { role: 'system', content: 'You are a browser agent.' };
  const first = async (text) => (await eb._internal.resolveCandidateList('akron-default', [sys, { role: 'user', content: text }]))[0].model;
  assert.strictEqual(await first('hi'), 'claude-haiku-5-5');
  // A hard task uses a planner-tier model; the owner's own DeepSeek Reasoner fits that tier, so it leads.
  assert.strictEqual(await first('Plan and research a full migration strategy comparing five vendors, then architect the rollout and write a detailed report'), 'deepseek-reasoner');
  gate.rateLimited(claude('claude-haiku-5-5'), 60000);
  assert.notStrictEqual(await first('hi'), 'claude-haiku-5-5');
});

test('Swarm on: a question that asks for a short answer is not lifted to the planner tier', async () => {
  const r = await taskRouter.classifyAndSelect({ messages: ask('What error did I just get in my terminal, and why? Answer in two sentences.'), orchestrator: orch(), store: false, swarm: true });
  assert.notStrictEqual(r.chosen.model, 'claude-opus-5-5');
  assert.notStrictEqual(r.classification.reason, 'Swarm multi-agent orchestration');
});
