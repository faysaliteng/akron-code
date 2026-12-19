'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 4: the release benchmark runs evals/real through Akron's own agent loop, appends the
// pass rate per app version to evals/results/history.json, skips cleanly without a model key, and the
// CI job runs it on release tags only. Here the "model" is a local fake server (no paid API).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const bench = require('../scripts/bench-release');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'bench-release.js');
const cleanEnv = () => {
  const env = { ...process.env };
  for (const k of ['AKRON_BENCH_API_KEY', 'AKRON_BENCH_BASE_URL', 'AKRON_BENCH_MODEL', 'NODE_TEST_CONTEXT']) delete env[k];
  return env;
};

test('no model key: a clean skip that records nothing', () => {
  const hist = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-h-')), 'history.json');
  const r = spawnSync(process.execPath, [SCRIPT], { env: { ...cleanEnv(), AKRON_BENCH_HISTORY: hist }, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /skipped, no model configured \(set AKRON_BENCH_API_KEY, AKRON_BENCH_BASE_URL, AKRON_BENCH_MODEL\)/);
  assert.equal(fs.existsSync(hist), false);
  assert.deepEqual(bench.benchConfig({ AKRON_BENCH_API_KEY: 'k', AKRON_BENCH_MODEL: 'm' }), { ok: false, missing: ['AKRON_BENCH_BASE_URL'] });
});

test('summarize + appendHistory: one row per version and model, re-runs replace', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-h-')), 'history.json');
  const rows = [
    { tool: 'akron', task: 'a', model: 'm1', pass: 5, total: 5, solved: true, seconds: 10, tokens: 100 },
    { tool: 'akron', task: 'b', model: 'm1', pass: 2, total: 4, solved: false, seconds: 20, tokens: 50 },
    { tool: 'claude-code', task: 'a', pass: 5, total: 5, solved: true },
  ];
  const e = bench.summarize(rows, { version: '1.7.90', model: 'm1', at: '2026-12-11T10:00:00.000Z' });
  assert.deepEqual({ ...e }, { version: '1.7.90', model: 'm1', at: '2026-12-11T10:00:00.000Z', tasks: 2, solved: 1, passRatePct: 50, testsPassed: 7, testsTotal: 9, testPassRatePct: 77.8, seconds: 30, tokens: 150, failed: ['b'] });
  bench.appendHistory(e, file);
  bench.appendHistory({ ...e, version: '1.7.91', at: '2026-12-12T10:00:00.000Z' }, file);
  bench.appendHistory({ ...e, solved: 2, passRatePct: 100, at: '2026-12-13T10:00:00.000Z' }, file);
  const h = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(h.runs.map((r) => `${r.version}:${r.passRatePct}`), ['1.7.91:50', '1.7.90:100']);
  assert.equal(fs.readdirSync(path.dirname(file)).length, 1, 'no temp file left behind');
  assert.equal(bench.sumTokens({ prompt_tokens: 10, completion_tokens: 5, cost: 3 }), 15);
});

test('end to end: a task runs through Akron\'s agent loop, is scored by the hidden tests and recorded', async () => {
  const reference = fs.readFileSync(path.join(ROOT, 'evals', 'real', 'tasks', 'slugify', 'reference', 'slug.js'), 'utf8');
  let calls = 0;
  let sawAuth = false;
  const srv = http.createServer((req, res) => {
    if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url)) { res.writeHead(404); res.end(); return; }
    calls += 1;
    if (req.headers.authorization === 'Bearer sk-local-fake') sawAuth = true;
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const msgs = body.messages || [];
      const user = [...msgs].reverse().find((m) => m.role === 'user');
      const text = typeof (user && user.content) === 'string' ? user.content : JSON.stringify(user && user.content);
      const dir = (/In the folder (\S+?), write slug\.js/.exec(text) || [])[1];
      const done = msgs.some((m) => m.role === 'tool');
      const msg = !done && dir
        ? { role: 'assistant', content: '', tool_calls: [{ id: 'w1', type: 'function', function: { name: 'Write', arguments: JSON.stringify({ file_path: path.join(dir, 'slug.js'), content: reference }) } }] }
        : { role: 'assistant', content: 'Done: slug.js is written and tested.' };
      const finish = msg.tool_calls ? 'tool_calls' : 'stop';
      const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = msg.tool_calls ? { role: 'assistant', tool_calls: msg.tool_calls.map((tc, index) => ({ index, ...tc })) } : { role: 'assistant', content: msg.content };
        res.write(`data: ${JSON.stringify({ id: `c${calls}`, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: `c${calls}`, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: `c${calls}`, object: 'chat.completion', model: body.model, choices: [{ index: 0, message: msg, finish_reason: finish }], usage }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const hist = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-h-')), 'history.json');
  try {
    const env = { ...cleanEnv(), AKRON_BENCH_API_KEY: 'sk-local-fake', AKRON_BENCH_BASE_URL: `http://127.0.0.1:${srv.address().port}/v1`, AKRON_BENCH_MODEL: 'fake-coder', AKRON_BENCH_HISTORY: hist };
    const out = await new Promise((resolve) => {
      const p = spawn(process.execPath, [SCRIPT, 'slugify'], { env, cwd: ROOT });
      let s = '';
      p.stdout.on('data', (d) => { s += d; });
      p.stderr.on('data', (d) => { s += d; });
      const t = setTimeout(() => p.kill('SIGKILL'), 150000);
      p.on('close', (code) => { clearTimeout(t); resolve({ code, s }); });
    });
    assert.equal(out.code, 0, out.s.slice(-2000));
    assert.ok(calls >= 2 && sawAuth, 'the agent loop called the configured endpoint with the key');
    assert.ok(!out.s.includes('sk-local-fake'), 'the key is never printed');
    const h = JSON.parse(fs.readFileSync(hist, 'utf8'));
    assert.equal(h.runs.length, 1);
    const row = h.runs[0];
    assert.equal(row.version, require('../package.json').version);
    assert.equal(row.model, 'fake-coder');
    assert.equal(row.tasks, 1);
    assert.equal(row.solved, 1, out.s.slice(-1500));
    assert.equal(row.passRatePct, 100);
    assert.ok(row.testsTotal >= 5 && row.testsPassed === row.testsTotal);
  } finally { srv.close(); }
});

test('CI: release tags only, and a clean skip without the key secret', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'bench-release.yml'), 'utf8');
  assert.match(y, /on:\n {2}push:\n {4}tags: \['v\*'\]/);
  assert.doesNotMatch(y, /branches:|pull_request/);
  assert.match(y, /AKRON_BENCH_API_KEY: \$\{\{ secrets\.AKRON_BENCH_API_KEY \}\}/);
  assert.match(y, /if \[ -z "\$AKRON_BENCH_API_KEY" \]/);
  assert.match(y, /node scripts\/bench-release\.js/);
});

test('the Akron-repo tasks are in the eval set and well formed', () => {
  const tasks = path.join(ROOT, 'evals', 'real', 'tasks');
  const mine = ['akron-verify-gate', 'akron-cursor-args', 'akron-tap-parse', 'akron-model-score', 'akron-artifact-path'];
  for (const t of mine) {
    assert.match(fs.readFileSync(path.join(tasks, t, 'prompt.md'), 'utf8'), /\{DIR\}/, t);
    assert.ok(fs.readdirSync(path.join(tasks, t, 'hidden')).some((f) => f.endsWith('.test.js')), t);
    assert.ok(fs.existsSync(path.join(tasks, t, 'reference')), t);
  }
  const r = spawnSync(process.execPath, [path.join(ROOT, 'evals', 'real', 'run.mjs'), 'verify', ...mine], { encoding: 'utf8', env: cleanEnv(), timeout: 120000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal((r.stdout.match(/^ok {3}/gm) || []).length, mine.length);
});
