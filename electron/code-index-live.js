'use strict';
/**
 * Live code index (roadmap Phase 4). The index (ide/codebase-index.js) used to refresh only when
 * someone searched; now the workspace watcher (ide/fs-watcher.js subscribeWorkspace) feeds it: changed
 * files are collected, and after a quiet moment (DEBOUNCE_MS) only those files are re-indexed
 * (codebaseIndex.indexFiles). Started for a project that already has an index, at the start of a coding
 * turn or by CodebaseSearch, so a folder nobody searches never gets one. At most MAX_ROOTS projects are
 * watched; the least recently used stops first.
 *
 * Re-hunt 41: while a project is watched, a search does not need the full walk. After one complete
 * walk that started once the watcher was listening, the index is "clean" until the watcher reports
 * something the live re-index cannot apply on its own (a folder, .gitignore, any non-source path) or
 * a re-index fails; pending changes are flushed before a search (flushNow), and a full walk still
 * runs every FRESH_MS in case the watcher missed events.
 */
const path = require('path');

const DEBOUNCE_MS = 1500;
const MAX_ROOTS = 4;
const MAX_BATCH = 500;
const FRESH_MS = 5 * 60 * 1000;
const INDEXABLE = /\.(js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|kt|swift|c|cpp|h|hpp|rb|php|css|scss|html|md|json|yaml|yml|toml|sql|sh)$/i;

const live = new Map(); // root -> { unsubscribe, pending:Set, timer, running, stats }

function defaults() {
  return { index: require('./ide/codebase-index'), watcher: require('./ide/fs-watcher') };
}

function flush(root, rec, deps) {
  rec.timer = null;
  if (rec.stopped) return Promise.resolve();
  if (rec.running) { rec.again = true; return Promise.resolve(); }
  const batch = [...rec.pending].slice(0, MAX_BATCH);
  for (const f of batch) rec.pending.delete(f);
  if (!batch.length) return Promise.resolve();
  rec.running = true;
  return Promise.resolve()
    .then(() => deps.index.indexFiles(root, batch))
    .then((r) => { rec.stats.batches += 1; rec.stats.indexed += (r && r.indexed) || 0; rec.stats.removed += (r && r.removed) || 0; rec.stats.last = Date.now(); })
    .catch((e) => { rec.synced = false; rec.stats.errors += 1; rec.stats.lastError = String((e && e.message) || e).slice(0, 200); })
    .finally(() => {
      rec.running = false;
      if (rec.stopped) return;
      if (rec.pending.size || rec.again) { rec.again = false; schedule(root, rec, deps); }
    });
}

function schedule(root, rec, deps) {
  if (rec.timer) clearTimeout(rec.timer);
  rec.timer = null;
  // Hunt 58: a flush still running when the project was stopped rescheduled itself from its finally, so a
  // stopped root went on being re-indexed. A stopped record never schedules again.
  if (rec.stopped) return;
  rec.timer = setTimeout(() => { rec.flushing = flush(root, rec, deps); }, rec.debounceMs);
  if (rec.timer.unref) rec.timer.unref();
}

/**
 * Watch a project and keep its index current. Returns { ok, started, root } ({ ok:false } when the
 * project has no index yet, unless `force`).
 */
function startLiveIndex(cwd, { debounceMs = DEBOUNCE_MS, force = false, deps = null } = {}) {
  const d = deps || defaults();
  const root = path.resolve(cwd || '');
  if (!cwd) return { ok: false, error: 'cwd required' };
  if (live.has(root)) {
    const rec = live.get(root);
    live.delete(root); live.set(root, rec); // most recently used last
    return { ok: true, started: false, root };
  }
  if (!force && !(d.index.hasIndex && d.index.hasIndex(root))) return { ok: false, error: 'no index yet', root };
  // A watcher that reports nested changes reliably: recursive fs.watch (macOS, Windows) or @parcel/watcher.
  const reliable = process.platform !== 'linux' || Boolean(d.watcher.watcherBackend && d.watcher.watcherBackend() === 'parcel');
  const rec = { pending: new Set(), timer: null, running: false, again: false, debounceMs, unsubscribe: null, flushing: null, deps: d, reliable, synced: false, subscribedAt: Date.now(), fullPassAt: 0, stats: { batches: 0, indexed: 0, removed: 0, errors: 0, last: 0, lastError: '' } };
  rec.unsubscribe = d.watcher.subscribeWorkspace(root, (events) => {
    for (const ev of events || []) {
      const rel = String((ev && ev.relPath) || '').replace(/\\/g, '/');
      // Not a source file: a folder (renamed or deleted with its files), an ignore file, the root itself.
      if (!rel || !INDEXABLE.test(rel)) { rec.synced = false; continue; }
      rec.pending.add(rel);
    }
    if (rec.pending.size) schedule(root, rec, d);
  });
  live.set(root, rec);
  while (live.size > MAX_ROOTS) stopLiveIndex(live.keys().next().value);
  return { ok: true, started: true, root };
}

function stopLiveIndex(cwd) {
  const root = path.resolve(cwd || '');
  const rec = live.get(root);
  if (!rec) return false;
  rec.stopped = true;
  if (rec.timer) clearTimeout(rec.timer);
  rec.timer = null;
  rec.pending.clear();
  rec.again = false;
  try { if (rec.unsubscribe) rec.unsubscribe(); } catch (_) {}
  live.delete(root);
  return true;
}

function stopAll() { for (const k of [...live.keys()]) stopLiveIndex(k); }

/** For tests and the status line: what the live index did for a project. */
function liveStatus(cwd) {
  const rec = live.get(path.resolve(cwd || ''));
  return rec ? { watching: true, pending: rec.pending.size, ...rec.stats } : { watching: false };
}

/** A complete walk of this project that started at startedAt has finished (codebase-index). */
function noteFullPass(cwd, startedAt) {
  const rec = live.get(path.resolve(cwd || ''));
  if (!rec || !(startedAt >= rec.subscribedAt)) return false;
  rec.synced = true;
  rec.fullPassAt = startedAt;
  return true;
}

/** Can a search skip the full walk? Only while the watcher has reported nothing it could not apply. */
function isClean(cwd) {
  const rec = live.get(path.resolve(cwd || ''));
  return Boolean(rec && rec.reliable && rec.synced && !rec.pending.size && !rec.running && !rec.timer && !rec.again
    && Date.now() - rec.fullPassAt < FRESH_MS);
}

/** Apply the changes the watcher already reported, now instead of after the quiet moment (before a search). */
async function flushNow(cwd) {
  const rec = live.get(path.resolve(cwd || ''));
  if (!rec) return;
  for (let i = 0; i < 3; i++) {
    if (rec.running && rec.flushing) { await rec.flushing; continue; }
    if (!rec.pending.size) return;
    if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
    rec.flushing = flush(path.resolve(cwd), rec, rec.deps);
    await rec.flushing;
  }
}

/** Wait for a scheduled re-index to finish (tests). */
async function settle(cwd) {
  const rec = live.get(path.resolve(cwd || ''));
  if (!rec) return;
  for (let i = 0; i < 50 && (rec.timer || rec.running || rec.flushing); i++) {
    if (rec.flushing) { const f = rec.flushing; await f; if (rec.flushing === f) rec.flushing = null; } else await new Promise((r) => setTimeout(r, Math.max(20, rec.debounceMs)));
  }
}

module.exports = { startLiveIndex, stopLiveIndex, stopAll, liveStatus, settle, noteFullPass, isClean, flushNow, DEBOUNCE_MS, MAX_ROOTS, FRESH_MS };
