'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core('swarm-routing'); if (why) { require('node:test').test('swarm-routing (private part)', { skip: why }, () => {}); return; } } // item 79b: skipped in the public copy
// Team & Routing: tier -> model routing, per-subtask overrides, and visible
// automatic re-routing to the tier's next fallback model when a worker fails.
// No network, no model: runAgent is a fake worker.

const test = require('node:test');
const assert = require('node:assert');

const swarm = require('../electron/swarm');
const routing = require('../electron/swarm-routing');
const usageEstimator = require('../electron/usage-estimator');
// Finished-run records go to a temp folder, never the real ~/.autobot.
process.env.AKRON_SWARM_RUNS_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-swruns-'));

const orch = {
  enabled: true,
  activeIndex: 1,
  providers: [
    { id: 'a', name: 'cheap', baseURL: 'https://small.example/v1', apiKey: 'k1', model: 'tiny-1', tier: 'small', frontier: true },
    { id: 'b', name: 'mid', baseURL: 'https://mid.example/v1', apiKey: 'k2', model: 'mid-1', tier: 'heavy', frontier: true },
    { id: 'b2', name: 'mid2', baseURL: 'https://mid2.example/v1', apiKey: 'k4', model: 'mid-2', tier: 'heavy', frontier: true },
    { id: 'c', name: 'front', baseURL: 'https://front.example/v1', apiKey: 'k3', model: 'front-1', tier: 'critical', frontier: true },
  ],
};
const active = { baseURL: 'https://mid.example/v1', apiKey: 'k2', model: 'mid-1' };

// Fake worker: answers the supervisor's merge prompt, reports usage, and can
// be told to fail on given models.
function fakeRunner({ failOn = new Set(), onWorker = null } = {}) {
  const calls = [];
  const runAgent = async (opts) => {
    const prompt = String((opts.messages && opts.messages[0] && opts.messages[0].content) || '');
    const model = (opts.provider && opts.provider.model) || 'unknown';
    if (/SUBTASK RESULTS:/.test(prompt)) return [{ role: 'assistant', content: 'MERGED' }];
    const title = (prompt.match(/YOUR SUBTASK[^\n]*\n?([^\n]*)/i) || [])[1] || '';
    calls.push({ model, prompt, title });
    if (onWorker) onWorker({ model, prompt });
    if (typeof opts.emit === 'function') {
      opts.emit({ type: 'usage', usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 }, model });
    }
    await new Promise((r) => setTimeout(r, 5));
    if (failOn.has(model)) throw new Error(`HTTP 503 from ${model}`);
    return [{ role: 'assistant', content: `done on ${model}` }];
  };
  return { runAgent, calls };
}

const tasks = [
  { id: 'w1', title: 'write index', tier: 'small', prompt: 'create index.html' },
  { id: 'w2', title: 'write engine', tier: 'heavy', prompt: 'create engine.js' },
  { id: 'w3', title: 'threat model', tier: 'critical', prompt: 'review security of the app' },
];
const callFor = (calls, re) => calls.filter((c) => re.test(c.prompt));
const lastRun = () => routing.state().runs[0];

test('fallback list: exact tier first, then nearest tiers; next model skips the failed one', () => {
  const roster = swarm.buildRoster({ orchestrator: orch, provider: active });
  assert.deepStrictEqual(routing.fallbackList(roster, 'heavy').map((r) => r.model), ['mid-1', 'mid-2', 'front-1', 'tiny-1']);
  assert.deepStrictEqual(routing.fallbackList(roster, 'small').map((r) => r.model), ['tiny-1', 'mid-1', 'mid-2', 'front-1']);
  assert.strictEqual(routing.nextFallback(roster, 'heavy', 'mid-1').row.model, 'mid-2');
  assert.strictEqual(routing.nextFallback(roster, 'heavy', 'mid-2').row.model, 'front-1');
  assert.strictEqual(routing.nextFallback(roster, 'small', 'tiny-1').row.model, 'mid-1');
  const ov = routing.nextFallback(roster, 'heavy', 'mid-1', { override: 'tiny-1' });
  assert.deepStrictEqual([ov.row.model, ov.reason], ['tiny-1', 'override']);
  const pinned = routing.nextFallback(roster, 'heavy', 'mid-1', { override: 'brand-new-model', base: roster[1] });
  assert.strictEqual(pinned.row.model, 'brand-new-model', 'an override outside the roster is pinned onto a connection');
  assert.strictEqual(routing.nextFallback([{ model: 'only', tier: 'heavy' }], 'heavy', 'only'), null);
});

test('each subtask routes to its tier; the board shows tier, model, provider, status, tokens and cost', async () => {
  routing._reset();
  const { runAgent, calls } = fakeRunner();
  const events = [];
  await swarm.swarm('build the routing demo app', { runAgent, emit: (e) => events.push(e), orchestrator: orch, provider: active, tasks, useMemory: false });
  assert.strictEqual(callFor(calls, /index\.html/)[0].model, 'tiny-1');
  assert.match(callFor(calls, /engine\.js/)[0].model, /^mid-/);
  assert.strictEqual(callFor(calls, /review security/)[0].model, 'front-1');

  const run = lastRun();
  assert.strictEqual(run.status, 'done');
  assert.strictEqual(run.tasks.length, 3);
  const byTitle = Object.fromEntries(run.tasks.map((t) => [t.title, t]));
  assert.strictEqual(byTitle['write index'].tier, 'small');
  assert.strictEqual(byTitle['write index'].model, 'tiny-1');
  assert.strictEqual(byTitle['write index'].provider, 'small.example');
  assert.strictEqual(byTitle['threat model'].tier, 'critical');
  for (const t of run.tasks) {
    assert.strictEqual(t.status, 'done');
    assert.strictEqual(t.tokens.total, 1500, 'live tokens from the worker usage event');
    assert.ok(t.costUsd > 0);
  }
  const expected = usageEstimator.estimateCostUsd('front-1', { prompt_tokens: 1000, completion_tokens: 500 });
  assert.ok(Math.abs(byTitle['threat model'].costUsd - expected) < 1e-12);
  assert.ok(Math.abs(run.totals.costUsd - run.tasks.reduce((a, t) => a + t.costUsd, 0)) < 1e-12);
  assert.strictEqual(run.reroutes.length, 0);
});

test('a per-subtask override is honoured on the next run', async () => {
  routing._reset();
  routing.setOverride('write engine', 'front-1');
  assert.strictEqual(routing.overrideFor({ title: 'Write Engine' }), 'front-1', 'keyed by title slug');
  const { runAgent, calls } = fakeRunner();
  await swarm.swarm('build the routing demo app', { runAgent, orchestrator: orch, provider: active, tasks, useMemory: false });
  assert.strictEqual(callFor(calls, /engine\.js/)[0].model, 'front-1');
  const t = lastRun().tasks.find((x) => x.title === 'write engine');
  assert.strictEqual(t.override, 'front-1');
  assert.strictEqual(t.model, 'front-1');

  routing.clearOverride('write engine');
  const second = fakeRunner();
  await swarm.swarm('build the routing demo app', { runAgent: second.runAgent, orchestrator: orch, provider: active, tasks, useMemory: false });
  assert.match(callFor(second.calls, /engine\.js/)[0].model, /^mid-/, 'cleared override returns to tier routing');
});

test('a failing worker is re-routed once to the next model of its tier, visibly', async () => {
  routing._reset();
  const { runAgent, calls } = fakeRunner({ failOn: new Set(['mid-1']) });
  const events = [];
  const out = await swarm.swarm('build the routing demo app', {
    runAgent, emit: (e) => events.push(e), orchestrator: orch, provider: active, useMemory: false,
    tasks: [{ id: 'e1', title: 'write engine', tier: 'heavy', prompt: 'create engine.js', model: 'mid-1' }],
  });
  const engineCalls = callFor(calls, /engine\.js/);
  assert.deepStrictEqual(engineCalls.map((c) => c.model), ['mid-1', 'mid-2'], 'one retry, on the next heavy model');
  const rr = events.find((e) => e.type === 'swarm' && e.phase === 'reroute');
  assert.ok(rr, 'reroute event emitted');
  assert.deepStrictEqual([rr.from, rr.to, rr.tier, rr.reason], ['mid-1', 'mid-2', 'heavy', 'fallback']);
  assert.match(rr.error, /503/);
  assert.ok(events.some((e) => e.type === 'notice' && /retrying on mid-2/.test(e.text)), 'user-visible notice');
  assert.strictEqual(out.results[0].status, 'done');
  assert.strictEqual(out.results[0].model, 'mid-2');

  const run = lastRun();
  assert.strictEqual(run.reroutes.length, 1);
  assert.deepStrictEqual([run.reroutes[0].from, run.reroutes[0].to], ['mid-1', 'mid-2']);
  const t = run.tasks[0];
  assert.strictEqual(t.status, 'done');
  assert.strictEqual(t.model, 'mid-2');
  assert.strictEqual(t.reroutedFrom, 'mid-1');
  assert.strictEqual(t.tokens.total, 3000, 'both attempts are counted');
});

test('an override set while a subtask is failing is used for its retry', async () => {
  routing._reset();
  const { runAgent, calls } = fakeRunner({
    failOn: new Set(['mid-1']),
    onWorker: ({ model }) => { if (model === 'mid-1') routing.setOverride('write engine', 'tiny-1'); },
  });
  const events = [];
  await swarm.swarm('build the routing demo app', {
    runAgent, emit: (e) => events.push(e), orchestrator: orch, provider: active, useMemory: false,
    tasks: [{ id: 'e1', title: 'write engine', tier: 'heavy', prompt: 'create engine.js', model: 'mid-1' }],
  });
  assert.deepStrictEqual(callFor(calls, /engine\.js/).map((c) => c.model), ['mid-1', 'tiny-1']);
  const rr = events.find((e) => e.type === 'swarm' && e.phase === 'reroute');
  assert.deepStrictEqual([rr.to, rr.reason], ['tiny-1', 'override']);
  routing._reset();
});

test('owner, 2 Dec (Windows): only Opus signed in → implementation goes to the same account\'s Sonnet, not 14 Opus workers', () => {
  const swarm = require('../electron/swarm');
  const opus = { id: 'oauth|claude:me|claude-opus-5-5', model: 'claude-opus-5-5', oauthProvider: 'claude:me', transport: 'cli', cliMode: true };
  for (const frontierOnly of [false, true]) {
    const roster = swarm.buildRoster({ orchestrator: { enabled: true, activeIndex: 0, providers: [opus] }, provider: opus, frontierOnly });
    const heavy = roster.filter((r) => r.tier === 'heavy');
    assert.deepStrictEqual(heavy.map((r) => [r.model, r.oauthProvider, r.cliMode]), [['claude-sonnet-5-5', 'claude:me', true]], `frontierOnly=${frontierOnly}`);
    assert.strictEqual(swarm.pickProvider(roster, 'heavy', 0).model, 'claude-sonnet-5-5');
    assert.strictEqual(swarm.pickProvider(roster, 'heavy', 7).model, 'claude-sonnet-5-5');
    assert.strictEqual(swarm.pickProvider(roster, 'critical', 0).model, 'claude-opus-5-5', 'Opus keeps the critical work');
  }
  // A roster that already has a heavy model is left as it was.
  const gpt = { model: 'gpt-5.5', oauthProvider: 'chatgpt:me', tier: 'heavy', transport: 'codex' };
  const mixed = swarm.buildRoster({ orchestrator: { enabled: true, providers: [opus, gpt] } });
  assert.ok(!mixed.some((r) => r.model === 'claude-sonnet-5-5'));
});
