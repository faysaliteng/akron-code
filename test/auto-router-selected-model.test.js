'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Auto-router ("ignition") source `selected_model`: any connected model the
// user picks in Settings, called through chatOnce/hydrateProvider instead of
// an OpenAI-compatible POST, with the same timeout and heuristic fallback.
const test = require('node:test');
// The router's timeout timers are unref'ed (in the app the process is always
// alive). On Node 22 a bare test process then exits while a test still awaits
// them, so hold the event loop open for this file.
const keepAlive = setInterval(() => {}, 100);
test.after(() => clearInterval(keepAlive));
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-router-sel-'));
const taskRouter = require('../electron/task-router');

const roster = {
  fast: ['claude-haiku-5-5'],
  coder: ['claude-sonnet-5-5'],
  planner: ['claude-opus-5-5', 'gemini-4-carbon-high'],
  vision: ['gemini-4-carbon-medium'],
  longctx: ['gemini-4-carbon-high'],
};
const choice = { model: 'claude-haiku-5-5', oauthProvider: 'claude:me', label: 'Haiku', apiKey: 'sk-leak' };
const orchestrator = { providers: [{ model: 'claude-haiku-5-5', oauthProvider: 'claude:me', accessToken: 'live-token', enabled: true }] };

test('selected_model resolves to the connected row and never serializes its token', () => {
  assert.ok(taskRouter.AUTO_SWITCH_SOURCES.selected_model);
  const cfg = taskRouter.resolveAutoRouterConfig({ settings: { autoSwitch: { source: 'selected_model', routerModel: choice } }, orchestrator, env: {} });
  assert.strictEqual(cfg.source, 'selected_model');
  assert.strictEqual(cfg.hasKey, true);
  assert.strictEqual(cfg.model, 'claude-haiku-5-5');
  assert.strictEqual(cfg.routerProvider.accessToken, 'live-token', 'the call uses the hydrated connected row');
  const wire = JSON.stringify(cfg);
  assert.ok(!wire.includes('live-token') && !wire.includes('sk-leak'), 'no credentials in JSON copies: ' + wire);
  // A resolved config passed back in (classifyAndSelect / classifyWithDeepSeek do this) stays the same.
  const again = taskRouter.resolveAutoRouterConfig({ autoRouterConfig: cfg, env: {} });
  assert.strictEqual(again.routerProvider, cfg.routerProvider);
  // No model picked → not configured → heuristic only.
  assert.strictEqual(taskRouter.resolveAutoRouterConfig({ settings: { autoSwitch: { source: 'selected_model' } }, env: {} }).hasKey, false);
  assert.deepStrictEqual(taskRouter.sanitizeRouterModelRow({ model: 'gpt-5.6-luna', apiKey: 'k', accessToken: 't', baseURL: 'https://x/v1' }), { model: 'gpt-5.6-luna', baseURL: 'https://x/v1' });
  assert.strictEqual(taskRouter.sanitizeRouterModelRow({ model: 'auto' }), null);
});

test('classification goes through the chosen model (hydrated), not fetch', async () => {
  const cfg = taskRouter.resolveAutoRouterConfig({ autoRouterConfig: { source: 'selected_model', routerModel: choice }, orchestrator, env: {} });
  let fetched = 0;
  let hydrated = 0;
  let called = null;
  const res = await taskRouter.classifyWithDeepSeek({
    prompt: 'Design a zero-trust multi-tenant architecture with threat model',
    roster,
    autoRouterConfig: cfg,
    fetchImpl: async () => { fetched++; throw new Error('no fetch'); },
    hydrateProvider: async (p) => { hydrated++; return { ...p, transport: 'cli', cliKind: 'claude' }; },
    callRouterModel: async (p, msgs, maxTok) => {
      called = { p, msgs, maxTok };
      return { content: '{"role":"planner","tier":5,"modelId":"claude-opus-5-5","reason":"architecture"}', model: p.model };
    },
  });
  assert.strictEqual(fetched, 0);
  assert.strictEqual(hydrated, 1);
  assert.strictEqual(res.via, 'selected-model');
  assert.strictEqual(res.source, 'selected_model');
  assert.strictEqual(res.model, 'claude-opus-5-5');
  assert.strictEqual(called.p.transport, 'cli', 'hydrated row is the one called');
  assert.strictEqual(called.p.routingMode, 'direct', 'the router call never re-enters Auto routing');
  assert.strictEqual(called.msgs[0].role, 'system');
  assert.ok(/model router/i.test(called.msgs[0].content));
  assert.strictEqual(taskRouter.getDispatcherTelemetry().lastSource, 'selected_model');
});

test('a slow or failing router model falls back to the heuristic within the timeout', async () => {
  const cfg = taskRouter.resolveAutoRouterConfig({ autoRouterConfig: { source: 'selected_model', routerModel: choice }, orchestrator, env: {} });
  let sawAbort = false;
  const t0 = Date.now();
  const slow = await taskRouter.classifyWithDeepSeek({
    prompt: 'hi',
    roster,
    autoRouterConfig: cfg,
    timeoutMs: 120,
    hydrateProvider: async (p) => p,
    callRouterModel: (p, msgs, maxTok, sig) => new Promise((resolve) => {
      sig.addEventListener('abort', () => { sawAbort = true; });
      setTimeout(() => resolve({ content: '{"role":"planner"}' }), 1500).unref();
    }),
  });
  const ms = Date.now() - t0;
  assert.strictEqual(slow.via, 'heuristic');
  assert.ok(ms < 1000, 'gave up at the timeout, took ' + ms + 'ms');
  assert.ok(sawAbort, 'the in-flight router call is aborted (kills a CLI run)');

  const broken = await taskRouter.classifyWithDeepSeek({
    prompt: 'Fix the failing unit test in parser.js',
    roster,
    autoRouterConfig: cfg,
    hydrateProvider: async () => { throw new Error('signed out'); },
    callRouterModel: async () => ({ content: '{}' }),
  });
  assert.strictEqual(broken.via, 'heuristic');
  const garbage = await taskRouter.classifyWithDeepSeek({
    prompt: 'Fix the failing unit test in parser.js',
    roster,
    autoRouterConfig: cfg,
    hydrateProvider: async (p) => p,
    callRouterModel: async () => ({ content: 'I think you should use Opus.' }),
  });
  assert.strictEqual(garbage.via, 'heuristic');
});

test('the Swarm supervisor picker (dispatchWithDeepSeekFlash) uses the selected model and the registered hydrator', async () => {
  const seen = [];
  taskRouter.setRouterModelHydrator(async (p) => { seen.push(p.model); return { ...p, accessToken: 'fresh' }; });
  try {
    const cfg = taskRouter.resolveAutoRouterConfig({ autoRouterConfig: { source: 'selected_model', routerModel: { model: 'gemini-3.8-flash-low', oauthProvider: 'antigravity:me' } }, env: {} });
    const out = await taskRouter.dispatchWithDeepSeekFlash({
      prompt: 'Pick the PLANNER/SUPERVISOR model for a multi-agent swarm. Goal: rebuild the auth layer',
      availableModels: ['claude-opus-5-5', 'gemini-4-carbon-high'],
      autoRouterConfig: cfg,
      callRouterModel: async (p) => {
        assert.strictEqual(p.accessToken, 'fresh');
        return { content: '{"role":"planner","tier":5,"modelId":"gemini-4-carbon-high","reason":"long plan"}' };
      },
    });
    assert.deepStrictEqual(seen, ['gemini-3.8-flash-low']);
    assert.strictEqual(out.model, 'gemini-4-carbon-high');
    assert.strictEqual(out.via, 'selected-model');
  } finally {
    taskRouter.setRouterModelHydrator(null);
  }
});

test('classifyAndSelect hands its chatOnce caller to the selected model', async () => {
  let calls = 0;
  const res = await taskRouter.classifyAndSelect({
    messages: [{ role: 'user', content: 'hello there' }],
    provider: { model: 'auto', routingMode: 'auto' },
    orchestrator: { providers: [{ model: 'claude-haiku-5-5', oauthProvider: 'claude:me', enabled: true }] },
    autoRouterConfig: { source: 'selected_model', routerModel: { model: 'claude-haiku-5-5', oauthProvider: 'claude:me' } },
    store: false,
    oauthAccounts: [],
    hydrateProvider: async (p) => p,
    callClassifier: async () => { calls++; return { content: '{"role":"fast","tier":1,"modelId":"claude-haiku-5-5","reason":"greeting"}' }; },
  });
  assert.strictEqual(calls, 1);
  assert.ok(res, 'a routing decision comes back');
});

test('Settings and IPC expose the selected-model source', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), 'utf8');
  assert.ok(ui.includes("selected_model: {") && ui.includes('autoswitch-router-model-select'), 'Option D picker in the Auto-router section');
  const ipc = require('./helpers/split-src').readSplit('electron/ipc/ipc-features.js');
  assert.ok(ipc.includes('tr.sanitizeRouterModelRow(payload.routerModel)'), 'save stores identity only');
  assert.ok(/source === 'selected_model'[\s\S]{0,1200}callSelectedRouterModel/.test(ipc), 'Test button calls the chosen model');
  const oauthIpc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-oauth-models.js'), 'utf8');
  assert.ok(oauthIpc.includes('setRouterModelHydrator(hydrateProvider)'));
});
