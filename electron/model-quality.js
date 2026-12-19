'use strict';
/**
 * Per-model quality, measured from Akron's own turns (roadmap Phase 4). usage-history.js knows how
 * much a model was used; this knows how well it did, per model × role:
 *   verifyPass / verifyFail   the verified-completion gate (typecheck, lint, syntax, related tests)
 *   reviewHigh                high-severity findings a second-model reviewer reported on its changes
 *   reviewClean               a review that found nothing blocking
 *   revert                    the user undid / rewound the agent's edits from that turn
 * Counts decay with a half-life (HALF_LIFE_DAYS), so a model that improved, or a bad week, fades.
 * model-autopick.js turns the score into a capability adjustment (adjustment()).
 *
 * Stored in <Akron home>/model-quality.json, written atomically (temp file + rename, 0600). Only model
 * ids and counts, never prompts, code or keys.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const HALF_LIFE_DAYS = 21;
const ROLES = new Set(['coder', 'reviewer', 'supervisor', 'worker', 'helper']);
const EVENTS = new Set(['verifyPass', 'verifyFail', 'reviewHigh', 'reviewClean', 'revert']);
const MAX_MODELS = 400;

function storeFile() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'model-quality.json');
}

/** Same id for "claude-opus-5-5", "anthropic/claude-opus-5-5" and "Claude-Opus-5-5-high". */
function modelKey(model) {
  return String(model || '').trim().toLowerCase().replace(/^.*\//, '').replace(/-(low|medium|high|xhigh|max)$/, '').slice(0, 120);
}

function load(file = storeFile()) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && typeof j === 'object' && j.models && typeof j.models === 'object') return j;
  } catch (_) {}
  return { version: 1, models: {} };
}

function save(data, file = storeFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Hunt 53: every read-modify-write of the store runs under a short lock file (exclusive create holding
// the writer's pid, as electron/secretstore.js and project-trust.js do), so two windows or processes
// recording at the same moment never lose each other's events to a stale copy. A lock whose owner is
// gone, or older than `staleMs`, is taken over; where no lock can be made (read-only folder) or the
// wait runs out, the work goes on unlocked, as before (the write itself stays atomic).
// Generic on purpose: media-gen.js uses it for the media library index.
function sleepSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {} }
function pidAlive(pid) {
  if (!pid || pid === process.pid) return pid === process.pid;
  try { process.kill(pid, 0); return true; } catch (e) { return Boolean(e && e.code === 'EPERM'); }
}
function withFileLock(file, fn, { waitMs = 3000, staleMs = 10000 } = {}) {
  const lock = `${file}.lock`;
  try { fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 }); } catch (_) {}
  const deadline = Date.now() + waitMs;
  let held = false;
  for (let i = 0; !held; i++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); held = true; break; } catch (e) {
      if (!e || e.code !== 'EEXIST') break;
    }
    try {
      const st = fs.statSync(lock);
      let pid = 0;
      try { pid = Number(String(fs.readFileSync(lock, 'utf8')).trim()) || 0; } catch (_) {}
      if ((pid && !pidAlive(pid)) || Date.now() - st.mtimeMs > staleMs) {
        // moved aside in one rename, so two waiters never both think they cleared it
        const aside = `${lock}.stale-${process.pid}-${Date.now()}`;
        try { fs.renameSync(lock, aside); fs.unlinkSync(aside); } catch (_) {}
        continue;
      }
    } catch (e) { if (e && e.code === 'ENOENT') continue; }
    if (Date.now() >= deadline) break;
    sleepSync(Math.min(50, 5 + i * 2));
  }
  try { return fn(); } finally {
    if (held) { try { if (String(fs.readFileSync(lock, 'utf8')).trim() === String(process.pid)) fs.unlinkSync(lock); } catch (_) {} }
  }
}

/** Decay one counter set from its timestamp to `now` (pure). */
function decayed(counts, at, now, halfLifeDays = HALF_LIFE_DAYS) {
  const f = Math.pow(0.5, Math.max(0, now - (Number(at) || now)) / (halfLifeDays * 86400000));
  const out = {};
  for (const [k, v] of Object.entries(counts || {})) if (EVENTS.has(k)) out[k] = (Number(v) || 0) * f;
  return out;
}

/**
 * Record one event. Never throws (quality tracking must not break a turn).
 * @param {string} model
 * @param {string} role   coder | reviewer | supervisor | worker | helper
 * @param {string} event  verifyPass | verifyFail | reviewHigh | reviewClean | revert
 * @param {number} [n]    how many (reviewHigh: the number of findings)
 */
function bump(data, model, role, event, n, now) {
  const key = modelKey(model);
  const r = ROLES.has(role) ? role : 'coder';
  if (!key || !EVENTS.has(event)) return false;
  const m = data.models[key] || (data.models[key] = {});
  const cell = m[r] || { at: now, counts: {} };
  const counts = decayed(cell.counts, cell.at, now);
  counts[event] = (counts[event] || 0) + Math.max(0, Number(n) || 0);
  for (const k of Object.keys(counts)) counts[k] = Math.round(counts[k] * 1000) / 1000;
  m[r] = { at: now, counts };
  const keys = Object.keys(data.models);
  if (keys.length > MAX_MODELS) {
    const newest = (k) => Math.max(0, ...Object.values(data.models[k]).map((c) => Number(c && c.at) || 0));
    keys.sort((a, b) => newest(a) - newest(b)).slice(0, keys.length - MAX_MODELS).forEach((k) => { delete data.models[k]; });
  }
  return true;
}

function record(model, role, event, n = 1, { now = Date.now(), file = storeFile() } = {}) {
  try {
    return withFileLock(file, () => {
      const data = load(file);
      if (!bump(data, model, role, event, n, now)) return false;
      save(data, file);
      return true;
    });
  } catch (_) { return false; }
}

// Which model wrote a turn's edits, so a later rewind of that turn counts against it.
const MAX_TURNS = 1000;
function noteTurn(convId, turnId, model, role = 'coder', { now = Date.now(), file = storeFile() } = {}) {
  try {
    if (!convId || !turnId || !modelKey(model)) return false;
    return withFileLock(file, () => {
      const data = load(file);
      data.turns = data.turns && typeof data.turns === 'object' ? data.turns : {};
      data.turns[`${convId}|${turnId}`] = { model: modelKey(model), role: ROLES.has(role) ? role : 'coder', at: now };
      const keys = Object.keys(data.turns);
      if (keys.length > MAX_TURNS) keys.sort((a, b) => data.turns[a].at - data.turns[b].at).slice(0, keys.length - MAX_TURNS).forEach((k) => { delete data.turns[k]; });
      save(data, file);
      return true;
    });
  } catch (_) { return false; }
}

/**
 * The user rewound the chat to `checkpointId` (checkpoints.restore undoes that turn and every later
 * one). Each undone turn with edits counts one revert for the model that wrote it, once.
 * `checkpoints` is checkpoints.listCheckpoints(convId) read BEFORE the restore.
 */
function recordRewind(convId, checkpointId, checkpoints, { now = Date.now(), file = storeFile() } = {}) {
  try {
    const all = Array.isArray(checkpoints) ? checkpoints : [];
    const idx = all.findIndex((c) => c && (c.id === checkpointId || path.basename(String(c.dir || '')) === checkpointId));
    if (idx < 0) return 0;
    return withFileLock(file, () => {
      const data = load(file);
      const turns = data.turns && typeof data.turns === 'object' ? data.turns : {};
      let n = 0;
      for (const cp of all.slice(idx)) {
        if (!cp || !(cp.files || []).length) continue;
        const t = turns[`${convId}|${cp.turn || cp.id}`] || turns[`${convId}|${cp.id}`];
        if (!t || t.reverted) continue;
        if (bump(data, t.model, t.role, 'revert', 1, now)) { t.reverted = true; n += 1; }
      }
      if (n) save(data, file);
      return n;
    });
  } catch (_) { return 0; }
}

/** Decayed counts for a model, one role or all roles summed. */
function stats(model, role = null, { now = Date.now(), data = null, file = storeFile() } = {}) {
  const d = data || load(file);
  const m = d.models[modelKey(model)] || {};
  const out = { verifyPass: 0, verifyFail: 0, reviewHigh: 0, reviewClean: 0, revert: 0 };
  for (const [r, cell] of Object.entries(m)) {
    if (role && r !== role) continue;
    const c = decayed(cell && cell.counts, cell && cell.at, now);
    for (const k of Object.keys(out)) out[k] += c[k] || 0;
  }
  return out;
}

/**
 * Quality score 0..1 (0.5 = no evidence), from a Beta(2,2) prior so a few events move it only a little.
 * Bad: a failed verify, each high-severity review finding (0.5 each), a revert (counts double).
 * Good: a passed verify, a clean review.
 */
function score(s) {
  const good = (s.verifyPass || 0) + (s.reviewClean || 0);
  const bad = (s.verifyFail || 0) + 0.5 * (s.reviewHigh || 0) + 2 * (s.revert || 0);
  return (good + 2) / (good + bad + 4);
}

/** Evidence (decayed event count) behind a score. */
function evidence(s) { return Object.values(s).reduce((a, b) => a + (b || 0), 0); }

/**
 * Capability points to add in model-autopick: weight × (score − 0.5) × 2, faded in until there are
 * MIN_EVIDENCE events. With WEIGHT 12 a model that fails everything loses up to 12 points (about one
 * capability tier is 12–14), and a flawless one gains up to 12, so evidence reorders peers but a
 * small model never outranks a frontier one on luck.
 */
const WEIGHT = 12;
const MIN_EVIDENCE = 5;
function adjustment(model, role = null, opts = {}) {
  try {
    const s = stats(model, role, opts);
    const ev = evidence(s);
    if (ev <= 0) return 0;
    const confidence = Math.min(1, ev / MIN_EVIDENCE);
    return Math.round(WEIGHT * (score(s) - 0.5) * 2 * confidence * 10) / 10;
  } catch (_) { return 0; }
}

/** One loaded snapshot for ranking many models without re-reading the file per model. */
function snapshot(file = storeFile()) {
  const data = load(file);
  return { adjustment: (model, role = null, now = Date.now()) => adjustment(model, role, { data, now }) };
}

module.exports = { noteTurn, recordRewind, record, stats, score, adjustment, snapshot, modelKey, decayed, storeFile, withFileLock, HALF_LIFE_DAYS, WEIGHT, MIN_EVIDENCE };
