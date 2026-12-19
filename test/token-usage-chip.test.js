'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The answer's token chip: totals by model/provider and by agent, from the
// main agent, the swarm supervisor, swarm workers and other sub-agents.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { buildSync } = require('esbuild');

function load() {
  const out = buildSync({
    entryPoints: [path.join(__dirname, '..', 'src/components/chat/TokenUsageChip.jsx')],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'transform',
    loader: { '.jsx': 'jsx', '.json': 'json', '.svg': 'text', '.png': 'dataurl' },
    external: ['react', 'react-dom'],
    logLevel: 'silent',
  });
  const mod = { exports: {} };
  const req = (id) => (id === 'react' ? { createElement: () => ({}), useMemo: (f) => f(), useState: (v) => [v, () => {}], useRef: () => ({}), useEffect: () => {} } : id === 'react-dom' ? { createPortal: (x) => x } : require(id));
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, req);
  return mod.exports;
}
const { usageBreakdown, agentUsage, providerName } = load();

const msg = {
  model: 'claude-opus-5-5',
  turnUsage: { total: 1000, prompt: 800, completion: 200, byModel: { a: { model: 'claude-opus-5-5', provider: 'claude', prompt: 800, completion: 200, total: 1000, calls: 2 } } },
  swarmInfo: { supervisor: { model: 'claude-opus-5-5', provider: 'claude:me', tokens: 500, prompt: 400, completion: 100, costUsd: 0.01 } },
  subAgents: [
    { key: '1', name: 'Hunter', model: 'gpt-5.5', provider: 'cursor', tokens: 300, prompt: 250, completion: 50, costUsd: 0.002, jobRole: 'coder', tier: 'heavy' },
    { key: '2', name: 'Verifier', model: 'deepseek-v4', provider: 'https://api.deepseek.com/v1', tokens: 200, prompt: 150, completion: 50 },
    { key: '3', name: 'Idle', model: 'x', tokens: 0 },
  ],
  subUsage: { explore: { name: 'explore', model: 'claude-sonnet-5-5', provider: 'claude', total: 100, prompt: 90, completion: 10 } },
};

test('provider names are short and readable', () => {
  assert.strictEqual(providerName('claude:me'), 'claude');
  assert.strictEqual(providerName('https://api.deepseek.com/v1'), 'deepseek');
  assert.strictEqual(providerName('http://127.0.0.1:3001/v1'), 'local');
  assert.strictEqual(providerName('api.deepseek.com'), 'deepseek');
  assert.strictEqual(providerName(''), '');
  assert.strictEqual(providerName('claude:someone_example.com'), 'claude', 'an account id with an email never shows');
  assert.strictEqual(providerName('oauth|cursor:user.name'), 'cursor');
});

test('total counts every agent once: main + supervisor + workers + sub-agents', () => {
  const { total, list } = usageBreakdown(msg);
  assert.strictEqual(total, 1000 + 500 + 300 + 200 + 100);
  const opus = list.find((r) => r.model === 'claude-opus-5-5' && r.provider === 'claude');
  assert.strictEqual(opus.total, 1500, 'main + supervisor on the same model and provider merge');
  assert.strictEqual(opus.billing, 'Subscription');
  assert.strictEqual(list.find((r) => r.model === 'deepseek-v4').billing, 'API');
  assert.ok(list.every((r, i) => i === 0 || list[i - 1].total >= r.total), 'sorted by tokens');
});

test('by-agent rows carry role, model, provider and the prompt/completion split', () => {
  const rows = agentUsage(msg);
  assert.deepStrictEqual(rows.map((r) => r.key), ['main', 'supervisor', 'w:1', 'w:2', 's:explore']);
  const sup = rows.find((r) => r.key === 'supervisor');
  assert.strictEqual(sup.provider, 'claude');
  assert.strictEqual(sup.cost, 0.01);
  const hunter = rows.find((r) => r.key === 'w:1');
  assert.strictEqual(hunter.role, 'coder');
  assert.strictEqual(hunter.tier, 'heavy');
  assert.strictEqual(hunter.prompt + hunter.completion, hunter.total);
  assert.ok(rows.find((r) => r.key === 'w:2').cost > 0, 'cost estimated when the worker had none');
});

test('nothing used: total is 0 (chip hides)', () => {
  assert.strictEqual(usageBreakdown({}).total, 0);
  assert.deepStrictEqual(agentUsage({}), []);
});

test('a CLI that priced its own calls (OpenCode, $0 for a free or unpriced model) is believed over the list-price guess', () => {
  const free = { model: 'mock-frontier', turnUsage: { total: 10757000, prompt: 10707000, completion: 50000, byModel: { a: { model: 'mock-frontier', provider: 'opencode', prompt: 10707000, completion: 50000, total: 10757000, calls: 1, costUsd: 0, costReported: true } } } };
  assert.strictEqual(agentUsage(free)[0].cost, 0);
  assert.strictEqual(usageBreakdown(free).cost, 0);
  const priced = { model: 'x', turnUsage: { total: 1000, prompt: 900, completion: 100, byModel: { a: { model: 'x', provider: 'opencode', prompt: 900, completion: 100, total: 1000, calls: 1, costUsd: 0.25, costReported: true } } } };
  assert.strictEqual(agentUsage(priced)[0].cost, 0.25);
  const guessed = { model: 'mock-frontier', turnUsage: { total: 1000000, prompt: 1000000, completion: 0, byModel: { a: { model: 'mock-frontier', provider: 'opencode', prompt: 1000000, completion: 0, total: 1000000, calls: 1 } } } };
  assert.ok(agentUsage(guessed)[0].cost > 0, 'without a reported cost the list price is still shown');
});
