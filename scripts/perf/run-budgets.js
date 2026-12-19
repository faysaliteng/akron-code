#!/usr/bin/env node
'use strict';
// `npm run perf:budgets` (roadmap Phase 2, docs/PERF-BUDGETS.md). Measures, against the budgets in
// perf-budgets.json for this platform:
//   cold start    the app (Electron from node_modules, this repository's dist/) started `runs` times,
//                 each in a fresh throwaway HOME / AUTOBOT_HOME / profile: spawn -> first window
//                 ready-to-show, and spawn -> the renderer's first meaningful paint;
//   first token   Akron's agent loop with the mock model (headless, scripts/perf/first-token.js), and
//                 the same through the real app (a chat sent from the UI to a streaming mock);
//   memory        main + renderer working set after start and after that one mock turn;
//   frames        p95 of requestAnimationFrame deltas while the mock reply streams in the window;
//   installer     the biggest installer of this version in --installers <dir> (default release/).
// Writes a JSON report (--out, default perf-report/perf-report.json) and exits 1 when a budget fails.
//   node scripts/perf/run-budgets.js [--only cold,first-token,installer] [--runs n] [--installers dir]
//                                    [--out file] [--no-fail]
// Needs `npm run build` first (dist/index.html). Never run by npm test. On Linux without a display,
// run it under xvfb-run.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('./budgets');
const { createStreamMock } = require('./stream-mock');
const { sealedEnv } = require('../../test/helpers/sealed-env');

const ROOT = path.join(__dirname, '..', '..');
const PROMPT = 'Explain in detail how a hash map handles collisions, with an example.';

function parseArgs(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const only = opt('--only');
  return {
    only: only ? new Set(only.split(',').map((s) => s.trim()).filter(Boolean)) : null,
    runs: opt('--runs') ? Number(opt('--runs')) : null,
    installers: opt('--installers') ? path.resolve(opt('--installers')) : path.join(ROOT, 'release'),
    out: path.resolve(opt('--out') || path.join(ROOT, 'perf-report', 'perf-report.json')),
    noFail: argv.includes('--no-fail'),
  };
}

/** A sealed environment for one app run or the headless probe: every home folder inside `root`. */
function probeEnv(root) {
  const env = sealedEnv(process.env, { root, realHome: os.homedir() });
  delete env.AKRON_TEST; // the app runs as it would for a person, only in a throwaway home
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  for (const k of Object.keys(env)) if (/^CLAUDE(CODE)?_/.test(k) && k !== 'CLAUDE_CONFIG_DIR') delete env[k];
  return { ...env, AKRON_PERF_SEALED: '1', AKRON_NO_DIALOG: '1' };
}

function electronBinary() {
  const p = require('electron'); // from plain Node this is the path of the Electron executable
  if (typeof p !== 'string' || !fs.existsSync(p)) throw new Error('Electron is not installed (npm ci)');
  return p;
}

function runChild(cmd, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, timeoutMs);
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + String(e && e.message) }); });
  });
}

async function appRuns(resolved, runs, log) {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist/index.html is missing: run `npm run build` first');
  const bin = electronBinary();
  const mock = createStreamMock({ prompt: 'hash map', ...resolved.mock });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockUrl = `http://127.0.0.1:${mock.address().port}/v1`;
  const results = [];
  try {
    for (let n = 0; n < runs; n++) {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-perf-run-')));
      const env = {
        ...probeEnv(root),
        AKRON_PERF_PROBE: '1',
        AKRON_PERF_USERDATA: path.join(root, 'profile'),
        AKRON_PERF_MOCK_URL: mockUrl,
        AKRON_PERF_PROMPT: PROMPT,
        AKRON_PERF_SETTLE_MS: String(resolved.settleMs),
        AKRON_PERF_FRAME_MS: String(resolved.frameSampleMs),
        AKRON_PERF_TIMEOUT_MS: String(resolved.timeoutMs),
      };
      const spawnedAt = Date.now();
      const r = await runChild(bin, [ROOT, ...resolved.launchArgs], { env, timeoutMs: resolved.timeoutMs + 15000 });
      const probe = B.parseProbeOutput(r.stdout);
      if (process.env.AKRON_PERF_KEEP === '1') log(`  kept ${root}`); else { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} }
      if (!probe || probe.error) {
        const tail = (r.stderr || r.stdout || '').split('\n').slice(-15).join('\n');
        results.push({ error: (probe && probe.error) || `no probe result (exit ${r.code}${r.signal ? ' ' + r.signal : ''})`, tail });
        log(`  run ${n + 1}: FAILED ${(probe && probe.error) || 'no result'}\n${tail}`);
        continue;
      }
      const metrics = B.metricsFromProbe(probe, { spawnedAt });
      const turn = probe.turn || {};
      results.push({ metrics, gpu: probe.gpu, reloadPaintMs: probe.reloadPaintMs, turn: { firstTokenMs: turn.firstTokenMs, streamMs: turn.streamMs, tokens: turn.tokens, rendered: turn.rendered, error: turn.error || turn.skipped || '', frames: B.frameStats(turn.frameDeltas) }, memory: probe.memory });
      log(`  run ${n + 1}: ready-to-show ${metrics['coldStart.readyToShowMs']} ms, first paint ${metrics['coldStart.firstPaintMs']} ms, first token (app) ${metrics['firstToken.appMs']} ms, frames p95 ${metrics['frames.p95Ms']} ms (${metrics['frames.count']} frames), memory ${metrics['memory.afterStartMb']} -> ${metrics['memory.afterTurnMb']} MB${turn.rendered === false ? ', reply NOT shown in the chat' : ''}${turn.error ? ', turn: ' + turn.error : ''}`);
    }
  } finally {
    await new Promise((r) => mock.close(() => r()));
  }
  return results;
}

async function headlessFirstToken(timeoutMs) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-perf-ft-')));
  try {
    const r = await runChild(process.execPath, [path.join(__dirname, 'first-token.js'), '--runs', '4'], { env: probeEnv(root), timeoutMs });
    const line = String(r.stdout).split('\n').reverse().find((l) => l.startsWith('FIRST_TOKEN_RESULT '));
    let res = null;
    try { res = line ? JSON.parse(line.slice('FIRST_TOKEN_RESULT '.length)) : null; } catch (_) {}
    return res || { error: `no result (exit ${r.code}): ${(r.stderr || '').split('\n').slice(-5).join(' ')}` };
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  }
}

function gitSha() {
  try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (_) { return ''; }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const want = (k) => !args.only || args.only.has(k);
  // Hosted CI runners get their own overlay (perf-budgets.json platforms.<os>.ci); a developer's machine never does.
  const resolved = B.loadBudgets(undefined, undefined, { ci: Boolean(process.env.GITHUB_ACTIONS) });
  const log = (s) => console.log(s);
  const metrics = {};
  const report = {
    date: new Date().toISOString(), commit: gitSha(), version: require('../../package.json').version,
    platform: process.platform, arch: process.arch, cpus: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model || '',
    memGb: Math.round(os.totalmem() / 1073741824), loadAvg: os.loadavg().map((v) => Math.round(v * 10) / 10), ci: Boolean(process.env.CI), budgetsFile: path.relative(ROOT, B.BUDGETS_FILE),
  };
  let gpu = true;

  if (want('cold')) {
    const runs = Math.max(1, args.runs || resolved.runs);
    log(`[perf] app: ${runs} cold start(s) with a mock turn (Electron ${require('electron/package.json').version})`);
    const runResults = await appRuns(resolved, runs, log);
    report.appRuns = runResults;
    const ok = runResults.filter((r) => r.metrics);
    Object.assign(metrics, B.combineRuns(ok.map((r) => r.metrics)));
    if (!ok.length) for (const k of ['coldStart.readyToShowMs', 'coldStart.firstPaintMs', 'firstToken.appMs', 'memory.afterStartMb', 'memory.afterTurnMb', 'frames.p95Ms']) metrics[`${k}.why`] = 'every app run failed';
    gpu = ok.length > 0 && ok.every((r) => r.gpu && r.gpu.enabled);
    report.gpu = ok.length ? ok[0].gpu : null;
  }

  if (want('first-token')) {
    log('[perf] agent loop: first token with the mock model (headless)');
    const ft = await headlessFirstToken(resolved.timeoutMs);
    report.firstTokenHeadless = ft;
    if (ft && Number.isFinite(ft.medianMs)) {
      metrics['firstToken.agentLoopMs'] = ft.medianMs;
      metrics['firstToken.agentLoopColdMs'] = ft.coldMs;
      log(`  runs ${ft.runs.join(', ')} ms (median after the first: ${ft.medianMs} ms)`);
    } else {
      metrics['firstToken.agentLoopMs.why'] = (ft && (ft.skipped || ft.error)) || 'no result';
      log(`  ${metrics['firstToken.agentLoopMs.why']}`);
    }
  }

  if (want('installer')) {
    const sizes = B.installerSizes(args.installers, { version: report.version });
    report.installers = { dir: path.relative(ROOT, args.installers) || '.', ...sizes };
    if (sizes.maxMb != null) metrics['installer.maxMb'] = sizes.maxMb;
    else metrics['installer.maxMb.why'] = `no ${report.version} installer in ${report.installers.dir}`;
    log(`[perf] installers: ${sizes.files.length ? sizes.files.map((f) => `${f.name} ${f.mb} MB`).join(', ') : metrics['installer.maxMb.why']}`);
  }

  // Only the budgets of what ran are judged.
  const groups = { cold: ['coldStart.', 'firstToken.appMs', 'memory.', 'frames.'], 'first-token': ['firstToken.agentLoop'], installer: ['installer.'] };
  const judged = { ...resolved, budgets: {} };
  for (const [name, b] of Object.entries(resolved.budgets)) {
    const g = Object.keys(groups).find((k) => groups[k].some((p) => name.startsWith(p)));
    if (!g || want(g)) judged.budgets[name] = b;
  }
  const evaluation = B.evaluate(metrics, judged, { gpu });
  Object.assign(report, { budgets: judged.budgets, metrics, evaluation });
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n');
  log('\n' + B.formatResults(evaluation));
  log(`[perf] report: ${path.relative(process.cwd(), args.out) || args.out}`);
  if (!evaluation.ok && !args.noFail) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((e) => { console.error(`[perf] ${e && e.stack ? e.stack : e}`); process.exit(1); });
}

module.exports = { parseArgs, probeEnv };
