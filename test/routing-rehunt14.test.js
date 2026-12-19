'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lr = require('../electron/local-router-url');
const orch = require('../electron/orch-router');
const cost = require('../electron/swarm-cost');
const ctl = require('../electron/swarm-control');
const presets = require('../electron/swarm-presets');
const rules = require('../electron/swarm-rules');
const routing = require('../electron/swarm-routing');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt14-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 1 ---------------------------------------------------------------------------
test('isLocalRouterBase: only the real loopback router, parsed not pattern-matched', () => {
  for (const ok of ['http://127.0.0.1:3001/v1', 'http://localhost:31415/v1', 'https://127.0.0.1:3001', 'http://[::1]:3001/v1']) assert.equal(lr.isLocalRouterBase(ok), true, ok);
  for (const bad of ['http://127.0.0.1:3001@evil.test/v1', 'https://evil.test/x?localhost:3001', 'https://evil.test/localhost:3001/v1',
    'http://localhost:3001.evil.test/v1', 'http://user:pw@127.0.0.1:3001/v1', 'ftp://127.0.0.1:3001', 'http://127.0.0.1:3002/v1', 'http://127.0.0.1/v1', '', 'nonsense']) {
    assert.equal(lr.isLocalRouterBase(bad), false, bad);
  }
  assert.equal(lr.isLoopbackBase('http://localhost:9999/v1'), true);
  assert.equal(lr.isLoopbackBase('http://localhost@evil.test/v1'), false);
});

test('orch-router gateway readiness and task-router token lookup reject look-alike hosts', () => {
  assert.equal(orch.isGatewayCredentialReady('http://127.0.0.1:3001@evil.test/v1', '', {}), false);
  assert.equal(orch.isGatewayCredentialReady('https://evil.test/x?localhost:3001', '', {}), false);
  assert.equal(orch.isGatewayCredentialReady('http://127.0.0.1:3001/v1', '', {}), false);
  assert.equal(orch.isGatewayCredentialReady('http://127.0.0.1:3001/v1', 'k', {}), true);
  const tr = require('../electron/task-router');
  const cand = { model: 'm', baseURL: 'http://127.0.0.1:3001@evil.test/v1' };
  assert.equal(tr.isCandidateUsable(cand, { store: false }), false);
  assert.equal(cand.apiKey, undefined);
});

// 2 ---------------------------------------------------------------------------
test('tightenLimit: the model only tightens, never raises or lifts', () => {
  assert.equal(cost.tightenLimit(5, 50), 5);
  assert.equal(cost.tightenLimit(5, 2), 2);
  assert.equal(cost.tightenLimit(5, -1), 5);
  assert.equal(cost.tightenLimit(5, 0), 5);
  assert.equal(cost.tightenLimit(5, NaN), 5);
  assert.equal(cost.tightenLimit(5, Infinity), 5);
  assert.equal(cost.tightenLimit(0, 7), 7);
  assert.equal(cost.tightenLimit(0, -1), 0);
  assert.equal(cost.tightenLimit(undefined, 'abc'), 0);
  const src = fs.readFileSync(path.join(__dirname, '../electron/tools.js'), 'utf8');
  assert.match(src, /tl\(f\.swarmBudgetUsd, args\.budgetUsd\)/);
  assert.doesNotMatch(src, /Number\(args\.budgetUsd\) \|\|/);
});

// 3 ---------------------------------------------------------------------------
test('a tiny positive dollar budget is still a limit; unknown-priced models are costed conservatively', () => {
  assert.equal(cost.usdLimit(0.004), 0.004);
  let hit = null;
  const m = cost.createCostMeter({ limitUsd: 0.004, onLimit: (i) => { hit = i; } });
  assert.equal(m.limit, 0.004);
  m.settle('a', 0.005);
  assert.ok(hit, 'limit reached');
  const usage = { prompt_tokens: 1_000_000, completion_tokens: 0 };
  const known = cost.callCost({ baseURL: 'https://api.example.test/v1' }, usage, 'claude-sonnet-4-6');
  const unknown = cost.callCost({ baseURL: 'https://api.example.test/v1' }, usage, 'mystery-model-x');
  assert.equal(cost.isPriceKnown('mystery-model-x'), false);
  assert.equal(cost.isPriceKnown('claude-opus-5-5'), true);
  assert.ok(known > 0);
  assert.equal(Math.round(unknown * 1000), Math.round(3 * cost.UNKNOWN_PRICE_FACTOR * 1000));
  assert.equal(cost.callCost({ baseURL: 'http://127.0.0.1:11434/v1' }, usage, 'mystery-model-x'), 0, 'local stays free');
});

// 4 ---------------------------------------------------------------------------
test('a pool model with its own host does not inherit the gateway or provider key', () => {
  const provider = { baseURL: 'https://gw.example.test/v1', apiKey: 'SECRET-GW', model: 'a' };
  const o = { pools: { enabled: true, gateway: { baseURL: '', apiKey: '' }, roles: { coder: { models: [
    { model: 'own-host', baseURL: 'https://other.evil.test/v1' },
    { model: 'same-host', baseURL: 'https://gw.example.test/v1/' },
    { model: 'no-url' },
    { model: 'with-key', baseURL: 'https://other.evil.test/v1', apiKey: 'OWN' },
  ] } } } };
  const rows = [];
  for (const role of orch.ROLES) rows.push(...orch.resolve(o, role, provider).filter((r) => r.role === 'coder'));
  const by = (n) => rows.find((r) => r.model === n);
  assert.ok(by('own-host'), 'pool rows resolved');
  {
    assert.equal(by('own-host').apiKey, '');
    assert.equal(by('same-host').apiKey, 'SECRET-GW');
    assert.equal(by('no-url').apiKey, 'SECRET-GW');
    assert.equal(by('with-key').apiKey, 'OWN');
  }
  assert.equal(orch.inheritKey('https://x.evil.test', 'https://gw.example.test', 'K'), '');
  assert.equal(orch.inheritKey('https://gw.example.test/other', 'https://gw.example.test/v1', 'K'), 'K');
  assert.equal(orch.inheritKey('', 'https://gw.example.test/v1', 'K'), 'K');
  // gateway on another host than the provider: the provider key is not sent there
  const o2 = { pools: { enabled: true, gateway: { baseURL: 'https://gw2.evil.test/v1' }, roles: { coder: { models: [{ model: 'g' }] } } } };
  for (const role of orch.ROLES) for (const r of orch.resolve(o2, role, provider)) if (r.model === 'g') assert.equal(r.apiKey, '');
});

// 5 ---------------------------------------------------------------------------
test('selectFastConversationalModel swaps only on first-party endpoints', () => {
  const fast = orch.selectFastConversationalModel;
  assert.equal(fast({ model: 'gpt-oss', baseURL: 'http://127.0.0.1:11434/v1' }).model, 'gpt-oss');
  assert.equal(fast({ model: 'gpt-5.6', baseURL: 'https://proxy.example.test/v1' }).model, 'gpt-5.6');
  assert.equal(fast({ model: 'gpt-oss', baseURL: 'https://api.openai.com.evil.test/v1' }).model, 'gpt-oss');
  assert.equal(fast({ model: 'gpt-5.6', baseURL: 'https://api.openai.com/v1' }).model, 'gpt-5.6-luna');
  assert.equal(fast({ model: 'gpt-5.6' }).model, 'gpt-5.6-luna');
  assert.equal(fast({ model: 'claude-sonnet-5-5', baseURL: 'http://localhost:3001/v1' }).model, 'claude-sonnet-5-5');
  assert.equal(fast({ model: 'x', oauthProvider: 'chatgpt' }).model, 'gpt-5.6-luna');
  assert.equal(fast({ model: 'gpt-oss', baseURL: 'http://127.0.0.1:11434/v1' })._disableThinking, true);
});

// 6 ---------------------------------------------------------------------------
test('launchers are keyed by chat; a resume never gets another chat\'s launcher', () => {
  ctl._reset();
  const a = async () => 'A';
  const b = async () => 'B';
  ctl.setLauncher(a, 'chat-a');
  ctl.setLauncher(b, 'chat-b');
  assert.equal(ctl.getLauncher({ chat: { convId: 'chat-a' } }), a);
  assert.equal(ctl.getLauncher({ chat: { convId: 'chat-b' } }), b);
  assert.equal(ctl.getLauncher({ chat: { convId: 'chat-gone' } }), null);
  assert.equal(ctl.getLauncher({}), null);
  assert.equal(ctl.getLauncher(), null);
  ctl.setLauncher(null, 'chat-a');
  assert.equal(ctl.getLauncher({ chat: { convId: 'chat-a' } }), null);
  ctl._reset();
});

test('stricterPermissionMode takes the stricter of saved and current', () => {
  const s = ctl.stricterPermissionMode;
  assert.equal(s('plan', 'bypass'), 'plan');
  assert.equal(s('bypass', 'ask'), 'ask');
  assert.equal(s('auto', 'acceptEdits'), 'acceptEdits');
  assert.equal(s(undefined, 'auto'), 'auto');
  assert.equal(s('', ''), 'ask');
});

// 7 ---------------------------------------------------------------------------
test('autoresearch forces worktree isolation, never resets, and refuses without git', async () => {
  const folder = path.join(tmp, 'proj');
  fs.mkdirSync(folder);
  let captured = null;
  const swarmFn = async (g, o) => { captured = o; return { results: [{ result: 'ok' }] }; };
  const out = await presets.runAutoresearch('go', { emit: () => {} }, { folder, swarmFn, gitCheck: async () => true });
  assert.equal(out.ok, true);
  assert.equal(captured.worktreeIsolation, 'worktree');
  assert.equal(captured.tasks[0].isolation, 'worktree');
  const prompt = captured.tasks[0].prompt;
  assert.match(prompt, /git revert/);
  assert.match(prompt, /Never run `git reset --hard`/);
  assert.doesNotMatch(prompt, /git reset back/);
  captured = null;
  const no = await presets.runAutoresearch('go', { emit: () => {} }, { folder, swarmFn, gitCheck: async () => false });
  assert.equal(no.ok, false);
  assert.equal(no.refused, true);
  assert.match(no.text, /git repository/);
  assert.equal(captured, null, 'no worker started');
  const plan = await presets.runAutoresearch('go', { permissionMode: 'plan' }, { folder, swarmFn, gitCheck: async () => true });
  assert.equal(plan.ok, false);
});

// 8 ---------------------------------------------------------------------------
test('router-token probe only goes to loopback servers', async () => {
  let calls = 0;
  const f = async () => { calls++; return { status: 400, text: async () => 'invalid JSON body' }; };
  const warn = console.warn; console.warn = () => {};
  try {
    assert.equal(await lr.probeRouter('https://evil.test/v1', { authorization: 'Bearer T' }, f), 'refused');
    assert.equal(calls, 0);
    assert.equal(await lr.pickOwnUpstream(['https://evil.test/v1', 'http://127.0.0.1:3001@evil.test/v1'], { authorization: 'Bearer T' }, f), false);
    assert.equal(calls, 0);
    assert.equal(await lr.pickOwnUpstream(['https://evil.test/v1', 'http://127.0.0.1:31415/v1'], {}, f), 'http://127.0.0.1:31415/v1');
    assert.equal(calls, 1);
  } finally { console.warn = warn; }
});

// 9 ---------------------------------------------------------------------------
test('swarm rules: atomic write, garbled file falls back to defaults', () => {
  const file = path.join(tmp, 'SWARM.md');
  process.env.AKRON_SWARM_MD = file;
  try {
    const r = rules.writeSwarmRules('## Workers\n- be careful\n');
    assert.equal(r.ok, true);
    assert.equal(fs.readdirSync(tmp).filter((x) => x.includes('.tmp')).length, 0, 'no tmp left');
    assert.match(rules.readSwarmRules(), /be careful/);
    for (const bad of ['', '   \n', '## Workers\n- ab\u0000\u0000']) {
      fs.writeFileSync(file, bad);
      assert.equal(rules.readSwarmRules(), rules.DEFAULT_SWARM_MD, JSON.stringify(bad));
    }
    // round 15: the user's own format is kept (no heading, ### only, a pasted odd character)
    for (const own of ['# My rules\n- Always use TypeScript', '### Workers\n- small', '- just bullets', '## Workers\n- cut �']) {
      fs.writeFileSync(file, own);
      assert.equal(rules.readSwarmRules(), own, JSON.stringify(own));
    }
    fs.writeFileSync(file, '## Workers\n- ok');
    assert.equal(rules.readSwarmRules(), '## Workers\n- ok');
  } finally { delete process.env.AKRON_SWARM_MD; }
});

test('swarm routing run record is written via tmp+rename', () => {
  const dir = path.join(tmp, 'runs');
  process.env.AKRON_SWARM_RUNS_DIR = dir;
  try {
    routing._reset && routing._reset();
    const id = routing.startRun({ goal: 'g', supervisor: 's', roster: [] });
    routing.finishRun(id, 'done');
    const files = fs.readdirSync(dir);
    assert.ok(files.some((f) => f.endsWith('.json')));
    assert.equal(files.filter((f) => f.endsWith('.tmp')).length, 0);
    JSON.parse(fs.readFileSync(path.join(dir, files.find((f) => f.endsWith('.json'))), 'utf8'));
  } finally { delete process.env.AKRON_SWARM_RUNS_DIR; }
});

// 10 --------------------------------------------------------------------------
test('run eviction drops only finished runs', () => {
  const dir = path.join(tmp, 'runs2');
  process.env.AKRON_SWARM_RUNS_DIR = dir;
  try {
    routing._reset && routing._reset();
    const first = routing.startRun({ goal: 'long' }); // stays running
    const done = [];
    for (let i = 0; i < 8; i++) { const id = routing.startRun({ goal: 'g' + i }); routing.finishRun(id, 'done'); done.push(id); }
    assert.ok(routing.upsertTask(first, 't1', { title: 'still here' }), 'the running run survived eviction');
    const snap = routing.snapshot ? routing.snapshot() : null;
    if (snap && Array.isArray(snap.runs)) assert.ok(snap.runs.length <= 7);
    assert.equal(routing.upsertTask(done[0], 'x', {}), null, 'old finished runs are gone');
  } finally { delete process.env.AKRON_SWARM_RUNS_DIR; }
});
