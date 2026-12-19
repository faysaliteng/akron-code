'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-rules (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rules = require('../electron/swarm-rules');
const swarm = require('../electron/swarm');

test('SWARM.md: default, edits read back, reset, worker section extracted', () => {
  process.env.AKRON_SWARM_MD = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-swmd-')), 'SWARM.md');
  assert.equal(rules.readSwarmRules(), rules.DEFAULT_SWARM_MD);
  rules.writeSwarmRules(rules.DEFAULT_SWARM_MD.replace('- (example) Prefer Cursor models for coding subtasks.', '- Always write tests first.'));
  const w = rules.workerSection();
  assert.match(w, /touch only the files you own/);
  assert.match(w, /Always write tests first/);
  assert.doesNotMatch(w, /Supervisor/);
  assert.equal(rules.writeSwarmRules('').isDefault, true);
  delete process.env.AKRON_SWARM_MD;
});

test('verifier detection uses the title first', () => {
  assert.equal(rules.isVerifierTask({ title: 'Security verifier: disprove findings' }), true);
  assert.equal(rules.isVerifierTask({ title: 'Security hunt: admin auth', prompt: 'a verifier will review this later' }), false);
});

test('swarm: the supervisor sees SWARM.md; workers get their section; a verifier is moved off the hunters\' account; an unknown named model is ignored', async () => {
  const seen = { plan: '', workers: {} };
  const events = [];
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    if (/Reply with ONLY a JSON object/.test(text)) {
      seen.plan = text;
      return [{ role: 'assistant', content: JSON.stringify({ subtasks: [
        { id: 'h1', title: 'Security hunt: auth', prompt: 'find auth bugs', tier: 'critical', isolation: 'readonly' },
        { id: 'v1', title: 'Security verifier: disprove findings', prompt: 'try to disprove', tier: 'critical', isolation: 'readonly' },
        { id: 'x1', title: 'Write docs', prompt: 'write README', tier: 'small', model: 'made-up-model-9' },
      ] }) }];
    }
    const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
    if (m) seen.workers[m[1].trim()] = { text, model: o.provider && o.provider.model, account: o.provider && o.provider.oauthProvider };
    return [{ role: 'assistant', content: 'done' }];
  };
  await swarm.swarm('Audit the auth code and verify the findings', {
    runAgent, emit: (e) => events.push(e), critique: false, useMemory: false, assignSkills: false,
    oauthAccounts: [{ id: 'claude:me', provider: 'claude' }, { id: 'chatgpt:me', provider: 'chatgpt' }], // never this Mac's real sign-ins
    provider: { model: 'claude-opus-5-5', oauthProvider: 'claude:me', frontier: true, tier: 'critical', routingMode: 'orchestrator' },
    orchestrator: { enabled: true, activeIndex: 0, providers: [
      { model: 'claude-opus-5-5', oauthProvider: 'claude:me', tier: 'critical', frontier: true },
      { model: 'gpt-5.4', oauthProvider: 'chatgpt:me', tier: 'critical', frontier: true },
    ] },
  });
  assert.match(seen.plan, /SWARM INSTRUCTIONS \(SWARM\.md/);
  const hunter = seen.workers['Security hunt: auth'];
  const verifier = seen.workers['Security verifier: disprove findings'];
  assert.ok(hunter && verifier, JSON.stringify(Object.keys(seen.workers)));
  assert.notEqual(verifier.account, hunter.account, 'verifier on a different account than the hunter');
  assert.match(verifier.text, /Swarm rules for workers \(SWARM\.md\)/);
  assert.ok(events.some((e) => e.phase === 'model-rejected' && e.model === 'made-up-model-9'));
});

test('Auto supervisor: judges complexity first and never offers a model that just failed the live test', async () => {
  const roster = [
    { model: 'claude-fable-5-2', frontier: true, tier: 'critical' },
    { model: 'gpt-5.4', frontier: true, tier: 'critical' },
    { model: 'claude-sonnet-5-5', frontier: true, tier: 'heavy' },
  ];
  let offered = null; let prompt = '';
  const taskRouter = { dispatchWithDeepSeekFlash: async (o) => { offered = o.availableModels; prompt = o.prompt; return { model: o.availableModels[0] }; } };
  const big = Array.from({ length: 12 }, (_, i) => `${i + 1}. build part ${i} of the security audit, UI and API`).join('\n');
  const picked = await swarm.pickSupervisorWithDispatcher(big, roster, { autoRouterConfig: { hasKey: true }, taskRouter, failedModels: new Set(['claude-fable-5-2']) });
  assert.match(prompt, /Task complexity: complex/);
  assert.deepEqual(offered, ['gpt-5.4'], 'complex work: critical models only, minus the one that failed');
  assert.equal(picked.model, 'gpt-5.4');
  await swarm.pickSupervisorWithDispatcher('Fix the typo in the README title', roster, { autoRouterConfig: { hasKey: true }, taskRouter, failedModels: new Set() });
  assert.deepEqual(offered, ['claude-sonnet-5-5'], 'simple work does not burn a critical model');
});

test('pre-flight: only accounts that answer right now get work; a dead account is marked and dropped; results are cached', async () => {
  const roster = [
    { model: 'claude-opus-5-5', oauthProvider: 'claude:pf', tier: 'critical' },
    { model: 'claude-sonnet-5-5', oauthProvider: 'claude:pf', tier: 'heavy' },
    { model: 'claude-opus-5-5-low', oauthProvider: 'antigravity:pf', tier: 'critical' },
    { model: 'glm-5.4', oauthProvider: 'zai:pf', tier: 'critical' },
  ];
  swarm._preflightCache.clear();
  const pinged = [];
  const ping = async (r) => { pinged.push(r.model); return r.oauthProvider === 'antigravity:pf' ? { ok: false, error: 'Your AI credits balance is too low to continue.' } : r.oauthProvider === 'zai:pf' ? new Promise(() => {}) : { ok: true }; };
  const events = [];
  const live = await swarm.preflightRoster(roster, ping, { emit: (e) => events.push(e), timeoutMs: 60 });
  assert.deepEqual(live.map((r) => r.model), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.equal(pinged.length, 3, 'one probe per account');
  const ev = events.find((e) => e.phase === 'preflight');
  assert.equal(ev.checked, 3); assert.equal(ev.live, 1);
  assert.match(ev.accounts.find((a) => /antigravity/.test(a.account)).why, /credits/);
  assert.match(ev.accounts.find((a) => /zai/.test(a.account)).why, /no reply/);
  const gate = require('../electron/provider-gate');
  assert.equal(gate.usable(roster[2]), false, 'dead account marked in the gate');
  pinged.length = 0;
  await swarm.preflightRoster(roster, ping, { timeoutMs: 60 });
  assert.equal(pinged.length, 0, 'cached for 20 minutes');
  // Nothing answers: keep the roster so per-worker failover can still try.
  swarm._preflightCache.clear();
  const all = await swarm.preflightRoster(roster.slice(2), async () => ({ ok: false, error: 'x' }), { timeoutMs: 60 });
  assert.equal(all.length, 2);
});

test('a verifier starts only after the hunters it checks have finished', async () => {
  const order = [];
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
    if (!m) return [{ role: 'assistant', content: 'ok' }];
    const title = m[1].trim();
    order.push('start ' + title);
    await new Promise((r) => setTimeout(r, title.includes('hunt') ? 120 : 10));
    order.push('end ' + title);
    return [{ role: 'assistant', content: 'done' }];
  };
  await swarm.swarm('audit', {
    runAgent, critique: false, useMemory: false, assignSkills: false, concurrency: 4,
    provider: { model: 'm', baseURL: 'https://x.example/v1', apiKey: 'k' },
    tasks: [
      { title: 'Security verifier: disprove findings', prompt: 'verify' },
      { title: 'Security hunt: auth', prompt: 'a' },
      { title: 'Security hunt: injection', prompt: 'b' },
      { title: 'Write the README', prompt: 'c' },
    ],
  });
  const vStart = order.indexOf('start Security verifier: disprove findings');
  assert.ok(vStart > order.indexOf('end Security hunt: auth') && vStart > order.indexOf('end Security hunt: injection'), order.join(' | '));
  assert.ok(order.indexOf('start Write the README') < order.indexOf('end Security hunt: auth'), 'unrelated work is not held back');
});

test('the worker stall timer: a busy worker is never cut off; a silent one is', async () => {
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
    if (!m) return [{ role: 'assistant', content: 'ok' }];
    if (m[1].includes('busy')) {
      for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 40)); o.emit({ type: 'delta', text: '.' }); }
      return [{ role: 'assistant', content: 'busy done' }];
    }
    await new Promise((r, j) => { const t = setTimeout(r, 2000); if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')); }); });
    return [{ role: 'assistant', content: 'silent done' }];
  };
  const out = await swarm.swarm('x', {
    runAgent, critique: false, useMemory: false, assignSkills: false, retryFailed: false, workerTimeoutMs: 150,
    provider: { model: 'm', baseURL: 'https://x.example/v1', apiKey: 'k' },
    tasks: [{ title: 'busy worker', prompt: 'a' }, { title: 'silent worker', prompt: 'b' }],
  });
  const busy = out.results.find((r) => r.title === 'busy worker');
  const silent = out.results.find((r) => r.title === 'silent worker');
  assert.equal(busy.status, 'done', 'ran 320 ms with a 150 ms stall timer, but kept making progress');
  assert.equal(silent.status, 'error');
  assert.match(silent.result, /no progress/);
});

test('desktop workers take turns on the one screen; other work still runs alongside', async () => {
  assert.equal(rules.drivesDesktop({ title: 'Computer Use steps 1-3: TextEdit new doc' }), true);
  assert.equal(rules.drivesDesktop({ title: 'x', tools: ['desktop'] }), true);
  assert.equal(rules.drivesDesktop({ title: 'Refactor auth', prompt: 'edit src/auth.js' }), false);

  const spans = {};
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
    if (!m) return [{ role: 'assistant', content: 'ok' }];
    const key = m[1].trim();
    spans[key] = { start: Date.now() };
    await new Promise((r) => setTimeout(r, 120));
    spans[key].end = Date.now();
    return [{ role: 'assistant', content: key + ' done' }];
  };
  await swarm.swarm('x', {
    runAgent, critique: false, useMemory: false, assignSkills: false, retryFailed: false,
    provider: { model: 'm', baseURL: 'https://x.example/v1', apiKey: 'k' },
    tasks: [
      { title: 'type the text', prompt: 'Computer Use: type into TextEdit' },
      { title: 'read it back', prompt: 'Computer Use: take a screenshot and read the first line' },
      { title: 'write docs', prompt: 'edit README.md' },
    ],
  });
  const a = spans['type the text'];
  const b = spans['read it back'];
  const c = spans['write docs'];
  assert.ok(a && b && c, JSON.stringify(spans));
  assert.ok(b.start >= a.end, `second desktop worker started ${a.end - b.start} ms before the first finished`);
  assert.ok(c.start < a.end, 'non-desktop work must not wait for the desktop queue');
});
