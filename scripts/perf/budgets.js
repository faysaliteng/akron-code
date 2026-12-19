'use strict';
// Roadmap Phase 2, "Performance budgets enforced in CI": the pure part. Reads perf-budgets.json,
// turns probe output into metrics, and decides pass / near / warn / fail per budget. No I/O apart
// from loadBudgets() and installerSizes(); the probes themselves live in run-budgets.js and
// electron/perf-probe.js. Unit-tested in test/perf-budgets.test.js (the probes never run in npm test).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const BUDGETS_FILE = path.join(ROOT, 'perf-budgets.json');
const MB = 1024 * 1024;
const PROBE_TAG = 'PERF_PROBE_RESULT';
const INSTALLER = /\.(dmg|zip|exe|AppImage|tar\.gz|deb|rpm|msi)$/;

/**
 * The budgets for one platform: defaults overlaid by platforms[platform].budgets, plus the run settings.
 * With `ci: true` (a hosted CI runner) platforms[platform].ci.budgets is overlaid last, field by field, and
 * each budget it touches is marked `ciRunner: true` so the report says the budget is the runner's, not the
 * product's. Hunt 53: GitHub's macOS runners are shared virtual machines without a real GPU; they measured
 * a 3.6-3.9 s cold start and 88 ms frames (19 Dec 2026) while the same build on the owner's Mac did
 * 0.9-1.3 s and 18 ms, so the product budgets cannot be judged there as they are.
 */
function resolveBudgets(cfg, platform = process.platform, { ci = false } = {}) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const plat = (c.platforms && c.platforms[platform]) || {};
  const budgets = {};
  for (const [k, v] of Object.entries(c.defaults || {})) budgets[k] = { ...v };
  for (const [k, v] of Object.entries(plat.budgets || {})) budgets[k] = { ...(budgets[k] || {}), ...v };
  const ciOverlay = ci && plat.ci && plat.ci.budgets ? plat.ci.budgets : null;
  if (ciOverlay) for (const [k, v] of Object.entries(ciOverlay)) budgets[k] = { ...(budgets[k] || {}), ...v, ciRunner: true };
  return {
    platform,
    ci: Boolean(ciOverlay),
    tolerancePct: Number.isFinite(Number(c.tolerancePct)) ? Number(c.tolerancePct) : 10,
    runs: Math.max(1, Number(plat.runs || c.runs) || 3),
    settleMs: Number(plat.settleMs || c.settleMs) || 1500,
    frameSampleMs: Number(plat.frameSampleMs || c.frameSampleMs) || 3000,
    timeoutMs: Number(plat.timeoutMs || c.timeoutMs) || 90000,
    mock: { chunks: 500, chunkDelayMs: 10, latencyMs: 0, ...(c.mock || {}), ...(plat.mock || {}) },
    launchArgs: Array.isArray(plat.launchArgs) ? plat.launchArgs.map(String) : [],
    budgets,
  };
}

function loadBudgets(file = BUDGETS_FILE, platform = process.platform, opts = {}) {
  return resolveBudgets(JSON.parse(fs.readFileSync(file, 'utf8')), platform, opts);
}

/** The p-th percentile (0..100) of a list of numbers, nearest-rank; null for an empty list. */
function percentile(values, p) {
  const xs = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  const rank = Math.ceil((Math.min(100, Math.max(0, p)) / 100) * xs.length);
  return xs[Math.min(xs.length - 1, Math.max(0, rank - 1))];
}

function median(values) { return percentile(values, 50); }

/** Frame-time summary from requestAnimationFrame deltas (ms). */
function frameStats(deltas) {
  const xs = (Array.isArray(deltas) ? deltas : []).map(Number).filter((d) => Number.isFinite(d) && d > 0);
  if (!xs.length) return { count: 0, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null, over50Ms: 0 };
  const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
  return {
    count: xs.length,
    p50Ms: r1(percentile(xs, 50)),
    p95Ms: r1(percentile(xs, 95)),
    p99Ms: r1(percentile(xs, 99)),
    maxMs: r1(Math.max(...xs)),
    over50Ms: xs.filter((d) => d > 50).length,
  };
}

/** The probe's JSON result from an app run's stdout (the last PERF_PROBE_RESULT line), or null. */
function parseProbeOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).filter((l) => l.includes(PROBE_TAG));
  for (let i = lines.length - 1; i >= 0; i--) {
    const at = lines[i].indexOf(PROBE_TAG) + PROBE_TAG.length;
    try { return JSON.parse(lines[i].slice(at).trim()); } catch (_) {}
  }
  return null;
}

/**
 * One app run's metrics from its probe result. `spawnedAt` is the launcher's clock just before the
 * spawn (same machine clock as the probe's epoch times), so cold start includes Electron's own load.
 */
function metricsFromProbe(probe, { spawnedAt } = {}) {
  const p = probe && typeof probe === 'object' ? probe : {};
  const t = p.times || {};
  const base = Number(spawnedAt) || Number(t.processCreatedAt) || Number(t.mainStartAt) || null;
  const since = (v) => (base && Number(v) ? Math.max(0, Math.round(Number(v) - base)) : null);
  const mem = p.memory || {};
  const sumMb = (m) => (m && Number.isFinite(m.mainMb) && Number.isFinite(m.rendererMb) ? Math.round(m.mainMb + m.rendererMb) : null);
  const turn = p.turn || {};
  const frames = frameStats(turn.frameDeltas);
  return {
    'coldStart.readyToShowMs': since(t.readyToShowAt),
    'coldStart.firstPaintMs': since(t.firstPaintAt),
    'coldStart.firstContentfulPaintMs': since(t.firstContentfulPaintAt),
    'coldStart.mainScriptMs': since(t.mainStartAt),
    'firstToken.appMs': Number.isFinite(turn.firstTokenMs) ? Math.round(turn.firstTokenMs) : null,
    'memory.afterStartMb': sumMb(mem.afterStart),
    'memory.afterTurnMb': sumMb(mem.afterTurn),
    'memory.totalAfterTurnMb': mem.afterTurn && Number.isFinite(mem.afterTurn.totalMb) ? Math.round(mem.afterTurn.totalMb) : null,
    'frames.p95Ms': frames.p95Ms,
    'frames.count': frames.count,
  };
}

/** The median of each metric across runs (null where no run had it). */
function combineRuns(runMetrics) {
  const keys = new Set();
  for (const m of runMetrics || []) for (const k of Object.keys(m || {})) keys.add(k);
  const out = {};
  for (const k of keys) out[k] = median((runMetrics || []).map((m) => (m || {})[k]).filter((v) => v != null));
  return out;
}

/**
 * Judge each budget. status: pass (<= max), near (over max but within tolerance), warn (a miss on a
 * warn-only budget), fail, or skipped (no value; fail instead when the budget is `required`).
 */
function evaluate(metrics, resolved, { gpu = true } = {}) {
  const m = metrics || {};
  const results = [];
  for (const [name, b] of Object.entries((resolved && resolved.budgets) || {})) {
    const max = Number(b.max);
    const tol = Number.isFinite(Number(b.tolerancePct)) ? Number(b.tolerancePct) : (resolved.tolerancePct || 0);
    const limit = Math.round(max * (1 + tol / 100) * 100) / 100;
    const value = m[name];
    const row = { name, value: value == null ? null : value, max, limit, unit: b.unit || '', status: 'pass', note: '' };
    if (b.ciRunner) row.ciRunner = true;
    if (value == null || !Number.isFinite(Number(value))) {
      row.status = b.required ? 'fail' : 'skipped';
      row.note = (m[`${name}.why`] || 'not measured');
    } else if (Number(value) <= max) {
      row.status = 'pass';
    } else if (Number(value) <= limit) {
      row.status = 'near';
      row.note = `over ${max} but within the ${tol}% tolerance`;
    } else if (b.warnOnly || (b.warnOnlyWithoutGpu && !gpu)) {
      row.status = 'warn';
      row.note = b.warnOnly ? (b.note || 'warn-only budget') : 'warn-only: no GPU compositing on this machine';
    } else {
      row.status = 'fail';
      if (b.note) row.note = b.note;
    }
    results.push(row);
  }
  return { ok: results.every((r) => r.status !== 'fail'), results };
}

/** The installers of `version` in `dir` and the biggest one, in MB. */
function installerSizes(dir, { version } = {}) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { names = []; }
  const files = names
    .filter((n) => INSTALLER.test(n) && /^AkronCode-/.test(n) && (!version || n.includes(version)))
    .map((n) => ({ name: n, mb: Math.round((fs.statSync(path.join(dir, n)).size / MB) * 10) / 10 }));
  const maxMb = files.length ? Math.max(...files.map((f) => f.mb)) : null;
  return { files, maxMb };
}

/** Plain-text table of the evaluation, one line per budget. */
function formatResults(evaluation) {
  const mark = { pass: 'PASS', near: 'NEAR', warn: 'WARN', fail: 'FAIL', skipped: 'SKIP' };
  const lines = (evaluation && evaluation.results || []).map((r) => {
    const v = r.value == null ? '-' : `${r.value}${r.unit ? ' ' + r.unit : ''}`;
    const budget = `(budget ${r.max}${r.unit ? ' ' + r.unit : ''}${r.ciRunner ? ', CI runner' : ''})`;
    return `${mark[r.status] || r.status}  ${r.name.padEnd(26)} ${String(v).padStart(10)}  ${budget}${r.note ? '  ' + r.note : ''}`;
  });
  lines.push(evaluation && evaluation.ok ? 'perf budgets: OK' : 'perf budgets: FAILED');
  return lines.join('\n');
}

module.exports = {
  BUDGETS_FILE, PROBE_TAG,
  resolveBudgets, loadBudgets, percentile, median, frameStats, parseProbeOutput, metricsFromProbe,
  combineRuns, evaluate, installerSizes, formatResults,
};
