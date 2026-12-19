'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('freellm-offline-e2e (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Item 61 (owner, 2 Dec 20:20: "did you ever use the free llm api unified in any test?"), the part
// that runs with no account and no network: Akron's real free-model router (electron/freellm.js)
// in front of the mock model server (scripts/dev/mock-llm.mjs) as a free provider with credit, and
// two "providers at their limit" (HTTP 429) ahead of it in the order. Through it:
//   (a) short answers on Free auto, fast and smart, streamed and not;
//   (b) a coding turn of Akron's own agent loop on a free model that writes a file in a scratch folder;
//   (c) a provider at its limit falls through to the next before the first word (no restarted reply);
//   (d) a Swarm whose supervisor and workers are free models;
//   (e) the cost of all of it is 0 (a model served on this computer), in the token chip and history.
// And the check script the owner runs against the app's own router (scripts/dev/free-llm-check.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { buildSync } = require('esbuild');

process.env.HELIO_BACKOFF_MS = '20';

const ROOT = path.join(__dirname, '..');
const TOKEN = 'offline-router-token';
let mock; let mockSrv; let limitSrv; let router; let check;
let limitHits = 0;

test.before(async () => {
  mock = await import(pathToFileURL(path.join(ROOT, 'scripts', 'dev', 'mock-llm.mjs')).href);
  check = await import(pathToFileURL(path.join(ROOT, 'scripts', 'dev', 'free-llm-check.mjs')).href);
  mockSrv = mock.createMockServer({ latencyMs: 0, chunkDelayMs: 0, log: () => {} });
  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
  // A free provider that has used up its quota: every request is a 429.
  limitSrv = http.createServer((req, res) => {
    limitHits += 1;
    req.resume();
    res.writeHead(429, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Rate limit reached for requests per day. Try again tomorrow.' } }));
  });
  await new Promise((r) => limitSrv.listen(0, '127.0.0.1', r));
  const mockBase = `http://127.0.0.1:${mockSrv.address().port}/v1`;
  const limitBase = `http://127.0.0.1:${limitSrv.address().port}/v1`;
  const off = { enabled: false };
  router = await require('../electron/freellm').start({
    port: 0,
    config: {
      host: '127.0.0.1', port: 0, token: TOKEN, timeoutMs: 20000,
      order: ['groq', 'gemini', 'nvidia'],
      providers: {
        groq: { apiKey: 'k', baseURL: limitBase, defaultModel: 'limited-a' },
        gemini: { apiKey: 'k', baseURL: mockBase, defaultModel: 'mock-frontier' },
        nvidia: { apiKey: 'k', baseURL: limitBase, defaultModel: 'limited-b' },
        cloudflare: off, cohere: off, kilo: off, openrouter: off,
      },
    },
  });
});
test.after(async () => {
  if (router) await router.stop();
  await new Promise((r) => (mockSrv ? mockSrv.close(() => r()) : r()));
  await new Promise((r) => (limitSrv ? limitSrv.close(() => r()) : r()));
});

const freeProvider = (model = 'auto') => ({ baseURL: router.url, model, apiKey: TOKEN, supportsTools: true });
async function runTurn(content, { swarm = false, model = 'auto' } = {}) {
  const gate = require('../electron/provider-gate');
  if (typeof gate.reset === 'function') gate.reset();
  const llm = require('../electron/llm');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-free-e2e-'));
  const events = [];
  const out = await llm.runAgent({ provider: freeProvider(model), messages: [{ role: 'user', content }], cwd, permissions: 'auto', permissionMode: 'auto', swarm, emit: (e) => events.push(e) });
  const last = [...out].reverse().find((m) => m && m.role === 'assistant' && String(m.content || '').trim());
  return { events, cwd, answer: last ? String(last.content) : '' };
}

test('(a)+(c) Free auto, fast and smart answer, streamed and not; the provider at its limit is skipped before the first word', async () => {
  const hitsBefore = limitHits;
  const rows = await check.runFreeLlmCheck({ base: router.url, token: TOKEN, prompt: 'What is a linked list?' });
  assert.equal(rows.length, 6);
  for (const r of rows) {
    assert.ok(r.ok, `${r.alias} ${r.mode}: ${r.error}`);
    assert.equal(r.provider, 'gemini', 'answered by the provider with credit');
    assert.equal(r.model, 'mock-frontier');
    assert.equal(r.skipped, 1, `${r.alias}: the provider at its limit came first and was skipped`);
    assert.equal(r.restarts, 0, 'one continuous reply, never restarted');
    assert.equal(r.answer, 'Mock reply.', 'the mock\'s answer to a plain question');
    assert.ok(r.prompt_tokens > 0 && r.completion_tokens === 50, JSON.stringify(r));
    assert.equal(r.cost, 0);
  }
  assert.deepEqual(rows.map((r) => `${r.alias}/${r.mode}`), ['auto/stream', 'auto/json', 'fast/stream', 'fast/json', 'smart/stream', 'smart/json']);
  assert.equal(limitHits - hitsBefore, 6, 'each request tried the limited provider once (groq for auto/fast, nvidia for smart)');
  const streamed = rows.find((r) => r.alias === 'auto' && r.mode === 'stream').answer;
  const whole = rows.find((r) => r.alias === 'auto' && r.mode === 'json').answer;
  assert.equal(streamed, whole, 'the streamed reply is the same text as the whole one: nothing repeated');
  const table = check.formatProviders(rows);
  assert.match(table, /^\| Provider \| Answers \| Aliases \| Avg time \| Tokens in \/ out \| Skipped before \| Cost \|/);
  assert.match(table, /\| gemini \| 6 \| auto, fast, smart \| \d+\.\d s \| \d+ \/ 300 \| 6 \| \$0\.00 \|/);
  assert.match(check.formatRows(rows), /\| smart \| json \| gemini \| mock-frontier \| 1 \| 0 \| /);
});

test('(c) every free provider at its limit: a clear error, no answer invented', async () => {
  const r = await check.askOnce({ base: router.url, token: TOKEN, alias: 'groq/limited-a', stream: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /^HTTP 429: Rate limit reached/);
  const bad = await check.askOnce({ base: router.url, token: 'wrong', alias: 'auto', stream: false });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^HTTP 401: invalid router token/);
  const rows = [r, bad];
  assert.match(check.formatProviders(rows), /\| failed \| 2 \|/);
});

test('(b) a coding turn on a free model: Akron\'s agent loop writes the file in a scratch folder', async () => {
  const { events, cwd, answer } = await runTurn('Please write a file for me');
  assert.equal(fs.readFileSync(path.join(cwd, 'mock-llm-main.txt'), 'utf8'), 'written by the mock model server\n');
  assert.match(answer, /The Write step finished/);
  const done = events.find((e) => e.type === 'done');
  assert.ok(done && done.usage && done.usage.calls === 2, JSON.stringify(done && done.usage));
  // (e) its tokens are free: the usage history and the token chip price a model on this computer at 0.
  const rows = Object.values(done.usage.byModel || {});
  assert.ok(rows.length >= 1);
  const hist = require('../electron/usage-history').fromUsage(done.usage, 'auto');
  assert.equal(hist.provider, 'local', JSON.stringify(hist));
  assert.equal(hist.cost, 0);
  const chip = loadChip();
  const bd = chip.usageBreakdown({ model: 'auto', turnUsage: { total: done.usage.total_tokens, prompt: done.usage.prompt_tokens, completion: done.usage.completion_tokens, byModel: done.usage.byModel } });
  assert.ok(bd.total > 0 && bd.list.length >= 1);
  assert.equal(bd.cost, 0, 'the token chip shows $0.00');
  for (const row of bd.list) { assert.equal(row.cost, 0); assert.equal(row.billing, 'Local'); }
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('(d) Swarm with free models: the supervisor plans, two free workers write their files, the review answers', async () => {
  const { events, cwd, answer } = await runTurn('Run a swarm: build a tiny frontend and a backend in parallel', { swarm: true, model: 'gemini/mock-frontier' });
  for (const n of [1, 2]) assert.match(fs.readFileSync(path.join(cwd, 'mock-swarm', `part-${n}.txt`), 'utf8'), new RegExp(`mock-swarm/part-${n}\\.txt`));
  const doneSwarm = events.find((e) => e.type === 'swarm' && e.phase === 'done');
  assert.ok(doneSwarm, 'the swarm finished');
  assert.match(answer, /The Swarm step finished/);
  const costs = events.filter((e) => e.type === 'swarm' && e.phase === 'agent-usage');
  assert.ok(costs.length >= 3, 'the supervisor and both workers report usage');
  assert.ok(costs.every((e) => e.tokens > 0 && (Number(e.costUsd) || 0) === 0), JSON.stringify(costs.map((e) => [e.id, e.tokens, e.costUsd])));
  fs.rmSync(cwd, { recursive: true, force: true });
});

function loadChip() {
  const out = buildSync({
    entryPoints: [path.join(ROOT, 'src/components/chat/TokenUsageChip.jsx')],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'transform',
    loader: { '.jsx': 'jsx', '.json': 'json', '.svg': 'text', '.png': 'dataurl' },
    external: ['react', 'react-dom'], logLevel: 'silent',
  });
  const mod = { exports: {} };
  const req = (id) => (id === 'react' ? { createElement: () => ({}), useMemo: (f) => f(), useState: (v) => [v, () => {}], useRef: () => ({}), useEffect: () => {} } : id === 'react-dom' ? { createPortal: (x) => x } : require(id));
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, req);
  return mod.exports;
}

test('(e) a model served on this computer costs 0; others keep their list price', async () => {
  const est = require('../electron/usage-estimator');
  const u = { prompt_tokens: 1e6, completion_tokens: 1e6 };
  for (const p of ['http://127.0.0.1:3001/v1', 'http://localhost:11434/v1', '127.0.0.1', 'localhost', 'localhost:3001', 'local', 'http://[::1]:3001/v1']) {
    assert.equal(est.isLocalProvider(p), true, p);
    assert.equal(est.estimateCostUsd('auto', u, p), 0, p);
  }
  for (const p of ['', 'claude', 'https://api.deepseek.com/v1', 'api.groq.com', '10.0.2.2']) assert.equal(est.isLocalProvider(p), false, p);
  assert.ok(est.estimateCostUsd('auto', u) > 0, 'with no provider nothing changes');
  assert.ok(est.estimateCostUsd('deepseek-v4', u, 'https://api.deepseek.com/v1') > 0);
  const hist = require('../electron/usage-history');
  assert.equal(hist.providerName('127.0.0.1'), 'local', 'the agent loop\'s bare host (was "0")');
  assert.equal(hist.providerName('localhost'), 'local');
  assert.equal(hist.providerName('api.deepseek.com'), 'deepseek');
  const chip = loadChip();
  assert.equal(chip.providerName('127.0.0.1'), 'local');
  assert.equal(chip.providerName('claude:me@example.com'), 'claude');
  const a = chip.agentUsage({ model: 'auto', turnUsage: { total: 2e6, prompt: 1e6, completion: 1e6, byModel: { k: { model: 'auto', provider: '127.0.0.1', prompt: 1e6, completion: 1e6, total: 2e6 } } }, subAgents: [{ key: 'w', name: 'W', model: 'mock-frontier', provider: 'http://127.0.0.1:3001/v1', tokens: 10, prompt: 5, completion: 5 }] });
  assert.ok(a.every((r) => r.cost === 0), JSON.stringify(a));
  const { teamUsage } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'teamUsage.js')).href);
  const seen = [];
  teamUsage({ subAgents: [{ model: 'm', provider: 'http://127.0.0.1:3001/v1', tokens: 10, prompt: 5, completion: 5 }] }, (m, p, c, prov) => { seen.push(prov); return 0; });
  assert.deepEqual(seen, ['http://127.0.0.1:3001/v1'], 'the panel\'s estimate is told the provider');
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'EnvPanelView.jsx'), 'utf8'), /teamUsage\(streaming \? run : lastAnswer, \(m, p, c, prov\) => estimateCostFor\(m, prov, p, c\)\)/);
});

test('the check script: arguments, a router on this computer only, the token read from the app\'s config', async () => {
  const o = check.parseArgs(['--base', 'http://127.0.0.1:3002/v1', '--aliases', 'auto, smart', '--json']);
  assert.equal(o.base, 'http://127.0.0.1:3002/v1');
  assert.deepEqual(o.aliases, ['auto', 'smart']);
  assert.equal(o.json, true);
  assert.deepEqual(check.parseArgs([]).aliases, ['auto', 'fast', 'smart']);
  assert.throws(() => check.parseArgs(['--nope']), /unknown option/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-free-check-'));
  fs.writeFileSync(path.join(dir, 'freellm.json'), JSON.stringify({ token: 'abc' }));
  assert.equal(check.tokenFromConfig(path.join(dir, 'freellm.json')), 'abc');
  assert.equal(check.tokenFromConfig(path.join(dir, 'missing.json')), '');
  fs.rmSync(dir, { recursive: true, force: true });
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'dev', 'free-llm-check.mjs'), 'utf8');
  assert.match(src, /only a router on this computer \(127\.0\.0\.1 \/ localhost\) is checked/);
  assert.ok(!/console\.\w+\((?:token\b|[^)]*\$\{token\})/.test(src), 'the token is never printed');
});
