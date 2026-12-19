'use strict';
// ---- Swarm Team & Routing registry ------------------------------------------
//
// Live state behind the Team & Routing board in Mission Control: for each
// subtask of the recent swarms, its tier, the model/provider it was routed to,
// status, tokens + cost (usage-estimator), and every automatic re-route.
//
// Also owns the per-subtask model overrides. An override is keyed by the
// subtask's title slug, so it applies to that subtask's retry inside the
// current swarm AND to the same subtask the next time a swarm plans it.

const { EventEmitter } = require('events');
const usageEstimator = require('./usage-estimator');

const TIER_RANK = { small: 0, heavy: 1, critical: 2 };
const MAX_RUNS = 6;
const MAX_REROUTES = 50;

const bus = new EventEmitter();
bus.setMaxListeners(50);
const overrides = new Map(); // key -> { model, setAt }
let runs = []; // newest last
let nextRun = 1;

function taskKey(task) {
  const t = task && typeof task === 'object' ? task : { title: String(task || '') };
  const base = String(t.key || t.title || t.id || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return base || 'task';
}

function publish(type, payload) {
  try { bus.emit('update', { type, ...payload }); } catch (_) {}
}

// ---------- overrides ----------
function setOverride(key, model) {
  const k = taskKey({ key });
  const m = String(model || '').trim();
  if (!m) return clearOverride(k);
  overrides.set(k, { model: m, setAt: Date.now() });
  for (const r of runs) for (const t of r.tasks) if (t.key === k) t.override = m;
  publish('override', { key: k, model: m });
  return { ok: true, key: k, model: m };
}

function clearOverride(key) {
  const k = taskKey({ key });
  overrides.delete(k);
  for (const r of runs) for (const t of r.tasks) if (t.key === k) t.override = null;
  publish('override', { key: k, model: null });
  return { ok: true, key: k, model: null };
}

function overrideFor(task) {
  const o = overrides.get(taskKey(task));
  return o ? o.model : null;
}

function listOverrides() {
  return [...overrides.entries()].map(([key, v]) => ({ key, ...v }));
}

// ---------- routing helpers ----------
const lc = (s) => String(s || '').trim().toLowerCase();

// The tier's fallback list: rows of the exact tier first (in roster order),
// then the nearest tiers — stronger before weaker for heavy/critical work,
// cheaper before stronger for small work. Unhealthy rows go last.
function fallbackList(roster, tier, { isUsable = null } = {}) {
  const want = TIER_RANK[tier] != null ? tier : 'heavy';
  const rank = TIER_RANK[want];
  const rows = (Array.isArray(roster) ? roster : []).filter((r) => r && r.model);
  const ordered = rows
    .map((r, i) => ({ r, i, d: Math.abs((TIER_RANK[r.tier] != null ? TIER_RANK[r.tier] : 1) - rank) }))
    .sort((a, b) => {
      if (a.d !== b.d) return a.d - b.d;
      const ta = TIER_RANK[a.r.tier] != null ? TIER_RANK[a.r.tier] : 1;
      const tb = TIER_RANK[b.r.tier] != null ? TIER_RANK[b.r.tier] : 1;
      if (ta !== tb) return want === 'small' ? ta - tb : tb - ta;
      return a.i - b.i;
    })
    .map((x) => x.r);
  if (typeof isUsable !== 'function') return ordered;
  return ordered.filter((r) => isUsable(r)).concat(ordered.filter((r) => !isUsable(r)));
}

// The next model after `failedModel` in the tier's fallback list (wrapping),
// never the failed model itself. An override wins when it names a roster row
// (or any model at all: it is pinned onto the failed row's connection).
// Only a usable row (not dead or cooling, per `isUsable`) and never the failed model: fallbackList
// keeps unusable rows at the end, and the wrap-around reached them (hunt 53). An override that is
// unusable, or the model that just failed, is not rebuilt on the failed connection: the fallback
// list is used; null when nothing usable is left, so the caller can say so.
function nextFallback(roster, tier, failedModel, { isUsable = null, override = null, base = null } = {}) {
  const list = fallbackList(roster, tier, { isUsable });
  const usable = (r) => Boolean(r && r.model) && (typeof isUsable !== 'function' || Boolean(isUsable(r)));
  const failed = lc(failedModel);
  const ok = (r) => usable(r) && lc(r.model) !== failed;
  if (override && lc(override) !== failed) {
    const hit = list.find((r) => lc(r.model) === lc(override));
    if (hit) {
      if (ok(hit)) return { row: hit, reason: 'override' };
    } else {
      const seed = (base && usable(base) ? base : null) || list.find(ok) || null;
      if (seed) return { row: { ...seed, model: String(override), id: 'override:' + override }, reason: 'override' };
    }
  }
  const candidates = list.filter(ok);
  if (!candidates.length) return null;
  const pos = list.findIndex((r) => lc(r.model) === failed);
  if (pos < 0) return { row: candidates[0], reason: 'fallback' };
  for (let step = 1; step <= list.length; step++) {
    const cand = list[(pos + step) % list.length];
    if (ok(cand)) return { row: cand, reason: 'fallback' };
  }
  return { row: candidates[0], reason: 'fallback' };
}

function providerLabel(p) {
  if (!p || typeof p !== 'object') return '';
  if (p.oauthProvider) return String(p.oauthProvider);
  if (p.cli) return String(p.cli);
  try { return new URL(String(p.baseURL || '')).hostname || String(p.name || ''); } catch (_) { return String(p.name || p.id || ''); }
}

// ---------- run registry ----------
function findRun(id) { return runs.find((r) => r.id === id) || null; }
function findTask(run, taskId) { return run ? run.tasks.find((t) => t.id === String(taskId)) : null; }

function startRun({ goal = '', supervisor = '', roster = [], resumeOf = '' } = {}) {
  const run = {
    // Unique across app launches: records in ~/.autobot/swarm-runs are named by id.
    id: 'sw' + (nextRun++) + '-' + Date.now().toString(36),
    goal: String(goal || '').slice(0, 300),
    supervisor: String(supervisor || ''),
    roster: (roster || []).map((r) => ({ model: r.model, tier: r.tier, provider: providerLabel(r) })).slice(0, 40),
    status: 'running',
    resumeOf: String(resumeOf || ''), // a resumed swarm: the saved run it continues (swarm-state.js)
    startedAt: Date.now(),
    endedAt: null,
    tasks: [],
    reroutes: [],
  };
  runs.push(run);
  // Only finished runs are evicted: dropping a running one made its later updates vanish (findRun -> null).
  while (runs.length > MAX_RUNS) {
    const i = runs.findIndex((r) => r !== run && r.status !== 'running' && r.endedAt);
    if (i < 0) break;
    runs.splice(i, 1);
  }
  publish('run', { run: snapshotRun(run) });
  return run.id;
}

function upsertTask(runId, taskId, patch = {}) {
  const run = findRun(runId);
  if (!run) return null;
  let t = findTask(run, taskId);
  if (!t) {
    t = {
      id: String(taskId), key: '', title: '', tier: 'heavy', model: null, provider: '', status: 'pending',
      tokens: { prompt: 0, completion: 0, total: 0 }, costUsd: 0, rounds: {}, override: null, attempts: 0, error: '',
    };
    run.tasks.push(t);
  }
  const { providerRow, report, branch, ...rest } = patch;
  Object.assign(t, rest);
  if (providerRow) t.provider = providerLabel(providerRow);
  if (!t.key) t.key = taskKey(t);
  // A tracked task on the board for every subtask (tracked-tasks.js, plan item 29).
  if (process.env.AKRON_TRACKED_TASKS !== '0') {
    try { t.taskKey = require('./tracked-tasks').mirror(run, t, patch) || t.taskKey || ''; } catch (_) {}
  }
  t.override = overrideFor(t);
  publish('task', { runId, task: snapshotTask(t) });
  return t;
}

// `usage` is the cumulative usage of one runAgent call (one round/attempt).
function setRoundUsage(runId, taskId, roundKey, usage, model, provider = '') {
  const run = findRun(runId);
  const t = findTask(run, taskId);
  if (!t) return null;
  const norm = usageEstimator.normalizeCallUsage(usage);
  if (!norm) return null;
  t.rounds[String(roundKey)] = {
    prompt: norm.prompt_tokens || 0,
    completion: norm.completion_tokens || 0,
    total: norm.total_tokens || 0,
    cost: usageEstimator.estimateCostUsd(model || t.model, norm, provider), // item 61: 0 on this computer
  };
  const vals = Object.values(t.rounds);
  t.tokens = {
    prompt: vals.reduce((a, v) => a + v.prompt, 0),
    completion: vals.reduce((a, v) => a + v.completion, 0),
    total: vals.reduce((a, v) => a + v.total, 0),
  };
  t.costUsd = vals.reduce((a, v) => a + v.cost, 0);
  publish('task', { runId, task: snapshotTask(t) });
  return t;
}

function noteReroute(runId, { taskId, worker = '', from = '', to = '', tier = '', reason = 'fallback', error = '' } = {}) {
  const run = findRun(runId);
  if (!run) return null;
  const ev = { at: Date.now(), taskId: String(taskId || ''), worker, from: String(from || ''), to: String(to || ''), tier, reason, error: String(error || '').slice(0, 200) };
  run.reroutes.push(ev);
  if (run.reroutes.length > MAX_REROUTES) run.reroutes = run.reroutes.slice(-MAX_REROUTES);
  const t = findTask(run, taskId);
  if (t) {
    t.reroutedFrom = ev.from;
    t.model = ev.to || t.model;
  }
  publish('reroute', { runId, reroute: ev });
  return ev;
}

function finishRun(runId, status = 'done') {
  const run = findRun(runId);
  if (!run || run.endedAt) return null;
  run.status = status;
  run.endedAt = Date.now();
  try { require('./tracked-tasks').forget(runId); } catch (_) {}
  const snap = snapshotRun(run);
  publish('run', { run: snap });
  saveRunRecord(snap);
  return run;
}

// Finished runs are kept on disk (~/.autobot/swarm-runs, last 50) so their
// telemetry (models, tokens, cost, skills, worktrees) survives a restart.
const RUNS_KEEP = 50;
function runsDir() {
  // AUTOBOT_HOME first: a test or demo copy (or `akron -p` with its own home) wrote its runs into the real ~/.autobot.
  return process.env.AKRON_SWARM_RUNS_DIR || require('path').join(process.env.AUTOBOT_HOME || require('path').join(require('os').homedir(), '.autobot'), 'swarm-runs');
}
function saveRunRecord(snap) {
  if (process.env.NODE_TEST_CONTEXT && !process.env.AKRON_SWARM_RUNS_DIR) return; // tests never write to the real ~/.autobot
  try {
    const fs = require('fs');
    const path = require('path');
    const dir = runsDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, String(snap.id).replace(/[^\w.-]/g, '_') + '.json');
    const tmp = `${target}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(snap, null, 1));
      fs.renameSync(tmp, target);
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} throw e; }
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((x, y) => y.t - x.t);
    for (const old of files.slice(RUNS_KEEP)) fs.rmSync(path.join(dir, old.f), { force: true });
  } catch (_) { /* best effort */ }
}

function snapshotTask(t) {
  const { rounds, ...rest } = t;
  return { ...rest, tokens: { ...t.tokens } };
}

function snapshotRun(r) {
  const tasks = r.tasks.map(snapshotTask);
  return {
    ...r,
    tasks,
    reroutes: r.reroutes.map((x) => ({ ...x })),
    totals: {
      tokens: tasks.reduce((a, t) => a + (t.tokens.total || 0), 0),
      costUsd: tasks.reduce((a, t) => a + (t.costUsd || 0), 0),
    },
  };
}

function state() {
  return { runs: runs.map(snapshotRun).reverse(), overrides: listOverrides() };
}

function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  bus.on('update', fn);
  return () => bus.removeListener('update', fn);
}

function _reset() {
  runs = [];
  overrides.clear();
}

module.exports = {
  taskKey,
  setOverride,
  clearOverride,
  overrideFor,
  listOverrides,
  fallbackList,
  nextFallback,
  providerLabel,
  startRun,
  upsertTask,
  setRoundUsage,
  noteReroute,
  finishRun,
  state,
  subscribe,
  _reset,
};
