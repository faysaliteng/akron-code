#!/usr/bin/env node
'use strict';
/**
 * Release benchmark (roadmap Phase 4): run the real coding evals (evals/real) through Akron's own
 * agent loop on one model and append the pass rate for this app version to evals/results/history.json,
 * so every release shows whether coding quality went up or down.
 *
 *   node scripts/bench-release.js                    run every task, record the result
 *   node scripts/bench-release.js task-a task-b      run only these tasks
 *   node scripts/bench-release.js --from <results.json> [--model M]   record an already scored run
 *
 * The model comes from the environment and nothing runs without it (a clean skip, exit 0):
 *   AKRON_BENCH_API_KEY   key for an OpenAI-compatible endpoint (never printed)
 *   AKRON_BENCH_BASE_URL  that endpoint, e.g. https://api.openai.com/v1
 *   AKRON_BENCH_MODEL     the model id
 * Each task runs in a fresh folder under a temporary eval root with a temporary Akron home, so the
 * benchmark never reads or writes the real ~/.autobot or ~/akron-evals. Scoring is evals/real/run.mjs.
 * AKRON_BENCH_HISTORY points the history somewhere else (tests); AKRON_BENCH_KEEP=1 keeps the run folders.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RUN_MJS = path.join(ROOT, 'evals', 'real', 'run.mjs');
const TASKS = path.join(ROOT, 'evals', 'real', 'tasks');
const HISTORY = process.env.AKRON_BENCH_HISTORY ? path.resolve(process.env.AKRON_BENCH_HISTORY) : path.join(ROOT, 'evals', 'results', 'history.json');
const TASK_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_TURNS = 60;

/** The model settings from the environment, or null (skip). */
function benchConfig(env = process.env) {
  const apiKey = String(env.AKRON_BENCH_API_KEY || '').trim();
  const baseURL = String(env.AKRON_BENCH_BASE_URL || '').trim();
  const model = String(env.AKRON_BENCH_MODEL || '').trim();
  if (!apiKey || !baseURL || !model) {
    const missing = [!apiKey && 'AKRON_BENCH_API_KEY', !baseURL && 'AKRON_BENCH_BASE_URL', !model && 'AKRON_BENCH_MODEL'].filter(Boolean);
    return { ok: false, missing };
  }
  return { ok: true, apiKey, baseURL, model };
}

/** One history row from run.mjs's results.json rows (pure). */
function summarize(results, { version, model, at = new Date().toISOString(), run = '' } = {}) {
  const rows = (results || []).filter((r) => r && r.tool === 'akron');
  const solved = rows.filter((r) => r.solved).length;
  const testsPassed = rows.reduce((a, r) => a + (Number(r.pass) || 0), 0);
  const testsTotal = rows.reduce((a, r) => a + (Number(r.total) || 0), 0);
  const seconds = rows.reduce((a, r) => a + (Number(r.seconds) || 0), 0);
  const tokens = rows.reduce((a, r) => a + (Number(r.tokens) || 0), 0);
  return {
    version: String(version || ''),
    model: String(model || [...new Set(rows.map((r) => r.model).filter(Boolean))].join(', ')),
    at,
    tasks: rows.length,
    solved,
    passRatePct: rows.length ? Math.round((solved / rows.length) * 1000) / 10 : 0,
    testsPassed,
    testsTotal,
    testPassRatePct: testsTotal ? Math.round((testsPassed / testsTotal) * 1000) / 10 : 0,
    seconds: Math.round(seconds),
    tokens,
    failed: rows.filter((r) => !r.solved).map((r) => r.task).sort(),
    ...(run ? { run } : {}),
  };
}

function readHistory(file = HISTORY) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(j.runs) ? j : { runs: [] };
  } catch (_) { return { runs: [] }; }
}

/** Append a row (a re-run of the same version and model replaces its row); atomic write. */
function appendHistory(entry, file = HISTORY) {
  const h = readHistory(file);
  h.runs = h.runs.filter((r) => !(r.version === entry.version && r.model === entry.model));
  h.runs.push(entry);
  h.runs.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  h.note = 'Release benchmark: evals/real solved through Akron\'s own agent loop, one row per app version and model (scripts/bench-release.js).';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(h, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return h;
}

function appVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || ''; } catch (_) { return ''; }
}

function taskIds() {
  return fs.readdirSync(TASKS).filter((t) => fs.existsSync(path.join(TASKS, t, 'prompt.md'))).sort();
}

function sumTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  return Object.entries(usage).reduce((a, [k, v]) => a + (/tokens?$|^input$|^output$|^cached$/i.test(k) && Number.isFinite(Number(v)) ? Number(v) : 0), 0);
}

/** Child mode: one task through Akron's agent loop (runAgentCliTurn, the `akron -p` path). */
async function runOne(dir, promptFile) {
  const cfg = benchConfig();
  if (!cfg.ok) { process.stderr.write('bench: no model configured\n'); return 2; }
  const { runAgentCliTurn } = require('../electron/cli/index.js');
  const res = await runAgentCliTurn({
    prompt: fs.readFileSync(promptFile, 'utf8'),
    cwd: dir,
    yolo: true,
    maxTurns: MAX_TURNS,
    providerOverride: { baseURL: cfg.baseURL, apiKey: cfg.apiKey, model: cfg.model, supportsTools: true },
    exitImpl: () => {},
  });
  const s = (res && res.summary) || {};
  process.stdout.write(`\n@@bench ${JSON.stringify({ ok: !!s.ok, tokens: sumTokens(s.usage), turns: s.turns || 0 })}\n`);
  return 0;
}

function node(args, env, opts = {}) {
  return spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}

async function main(argv = process.argv.slice(2)) {
  if (argv[0] === '--one') return runOne(argv[1], argv[2]);
  const fi = argv.indexOf('--from');
  const mi = argv.indexOf('--model');
  if (fi >= 0) {
    const results = JSON.parse(fs.readFileSync(argv[fi + 1], 'utf8'));
    const entry = summarize(results, { version: appVersion(), model: mi >= 0 ? argv[mi + 1] : '' });
    appendHistory(entry);
    console.log(`bench: recorded ${entry.version} ${entry.model}: ${entry.solved}/${entry.tasks} solved (${entry.passRatePct}%)`);
    return 0;
  }
  const cfg = benchConfig();
  if (!cfg.ok) {
    console.log(`bench: skipped, no model configured (set ${cfg.missing.join(', ')})`);
    return 0;
  }
  const only = argv.filter((a) => !a.startsWith('--'));
  const tasks = only.length ? only : taskIds();
  const unknown = tasks.filter((t) => !taskIds().includes(t));
  if (unknown.length) { console.error(`bench: unknown task(s): ${unknown.join(', ')}`); return 1; }

  const evalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-bench-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-bench-home-'));
  const run = `bench-${appVersion()}-${Date.now().toString(36)}`;
  const env = { ...process.env, AKRON_EVALS_ROOT: evalRoot, AUTOBOT_HOME: home, AKRON_CLI_NO_BRIDGE: '1', NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  try {
    const prep = node([RUN_MJS, 'prepare', run, 'akron'], env);
    if (prep.status !== 0) { console.error(prep.stderr || prep.stdout); return 1; }
    const prompts = path.join(evalRoot, run, 'akron', '.prompts');
    fs.mkdirSync(prompts, { recursive: true });
    for (const t of tasks) {
      const dir = path.join(evalRoot, run, 'akron', t);
      const promptFile = path.join(prompts, `${t}.md`);
      fs.writeFileSync(promptFile, fs.readFileSync(path.join(TASKS, t, 'prompt.md'), 'utf8').trim().split('{DIR}').join(dir));
      const t0 = Date.now();
      const r = node([__filename, '--one', dir, promptFile], env, { timeout: TASK_TIMEOUT_MS });
      const seconds = Math.round((Date.now() - t0) / 100) / 10;
      let info = {};
      const m = /@@bench (\{.*\})/.exec(r.stdout || '');
      if (m) { try { info = JSON.parse(m[1]); } catch (_) {} }
      node([RUN_MJS, 'meta', run, 'akron', t, String(seconds), String(info.tokens || 0), cfg.model], env);
      console.log(`bench ${t}: ${seconds}s${r.status === null ? ' (timed out)' : ''}${info.tokens ? ` tokens ${info.tokens}` : ''}`);
    }
    const sc = node([RUN_MJS, 'score', run], env, { timeout: 30 * 60 * 1000 });
    if (sc.status !== 0) { console.error(sc.stderr || sc.stdout); return 1; }
    const results = JSON.parse(fs.readFileSync(path.join(evalRoot, run, 'results.json'), 'utf8'));
    const entry = summarize(results, { version: appVersion(), model: cfg.model, run });
    appendHistory(entry);
    console.log(sc.stdout);
    console.log(`bench: ${entry.version} ${entry.model}: ${entry.solved}/${entry.tasks} solved (${entry.passRatePct}%), tests ${entry.testsPassed}/${entry.testsTotal}`);
    return 0;
  } finally {
    if (process.env.AKRON_BENCH_KEEP !== '1') {
      fs.rmSync(evalRoot, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
}

if (require.main === module) {
  main().then((code) => process.exit(code || 0), (e) => { console.error(`bench: ${e && e.message ? e.message : e}`); process.exit(1); });
}

module.exports = { benchConfig, summarize, appendHistory, readHistory, sumTokens, HISTORY };
