'use strict';
/**
 * Housekeeping: keeps Akron's data folder from growing forever, the way Claude
 * Code does with `cleanupPeriodDays` (default 30): operational files older than
 * the retention period are removed on a schedule, logs are capped by size, and
 * leftovers are cleared. Runs at startup (delayed) and once a day.
 *
 * Never touched: chats and the chat database, sessions, memory, settings,
 * secrets, skills, plugins, project folders, chat images (media-cache), the
 * audit ledger. Retention 0 = keep everything forever (log caps still apply).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_RETENTION_DAYS = 30;
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const LOG_KEEP = 2;
const LEGACY_RUNTIME_IDLE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

// Folders of operational records that are safe to age out (relative to ~/.autobot).
const AGED_DIRS = [
  { rel: 'agent-runs', label: 'Sub-agent run records' },
  { rel: 'spills', label: 'Long tool outputs' },
  { rel: 'swarm-runs', label: 'Swarm run records' },
  { rel: 'checkpoints', label: 'File checkpoints', unitDepth: 2 }, // <conv>/<snapshot> removed whole
  { rel: path.join('logs', 'reports'), label: 'Log reports' },
  { rel: path.join('tasks', 'swarm'), label: 'Team-run tracked tasks' }, // tracked-tasks.js
];
// Append-only logs capped by size (debug.jsonl rotates itself in debug-logger).
const CAPPED_LOGS = [path.join('logs', 'rate-limits.jsonl'), path.join('doctor', 'doctor.log')];

function sizeOf(p) {
  let total = 0;
  try {
    const st = fs.lstatSync(p);
    if (!st.isDirectory()) return st.size;
    for (const e of fs.readdirSync(p)) total += sizeOf(path.join(p, e));
  } catch (_) {}
  return total;
}

/** Remove entries under `dir` not modified for `days`; recurse into folders, drop emptied ones. */
function pruneOlderThan(dir, days, now) {
  const cutoff = now - days * DAY;
  let freed = 0;
  let removed = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return { freed, removed }; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    try {
      if (e.isDirectory()) {
        const sub = pruneOlderThan(p, days, now);
        freed += sub.freed; removed += sub.removed;
        if (!fs.readdirSync(p).length && (sub.removed > 0 || fs.statSync(p).mtimeMs < cutoff)) fs.rmdirSync(p); // emptied by us, or long empty
      } else if (fs.lstatSync(p).mtimeMs < cutoff) {
        const sz = fs.lstatSync(p).size;
        fs.rmSync(p, { force: true });
        freed += sz; removed += 1;
      }
    } catch (_) {}
  }
  return { freed, removed };
}

function newestMtime(p) {
  let t = 0;
  try {
    const st = fs.lstatSync(p);
    if (!st.isDirectory()) return st.mtimeMs;
    // A folder counts by its files (its own time changes whenever a file is added or removed).
    const kids = fs.readdirSync(p);
    if (!kids.length) return st.mtimeMs;
    for (const e of kids) t = Math.max(t, newestMtime(path.join(p, e)));
  } catch (_) {}
  return t;
}

/** Remove whole units (folders at `depth` below `dir`) whose newest file is older than `days`. */
function pruneUnits(dir, depth, days, now) {
  const cutoff = now - days * DAY;
  let freed = 0;
  let removed = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch (_) { return { freed, removed }; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (depth > 1) {
      const sub = pruneUnits(p, depth - 1, days, now);
      freed += sub.freed; removed += sub.removed;
      try { if (!fs.readdirSync(p).length) fs.rmdirSync(p); } catch (_) {}
    } else if (newestMtime(p) < cutoff) {
      const sz = sizeOf(p);
      try { fs.rmSync(p, { recursive: true, force: true }); freed += sz; removed += 1; } catch (_) {}
    }
  }
  return { freed, removed };
}

/** Rotate `file` to file.1 … file.N when it passes maxBytes. Returns bytes dropped. */
function capLog(file, maxBytes = LOG_MAX_BYTES, keep = LOG_KEEP) {
  try {
    if (fs.statSync(file).size < maxBytes) return 0;
  } catch (_) { return 0; }
  let dropped = 0;
  try { dropped = fs.statSync(file + '.' + keep).size; } catch (_) {}
  for (let i = keep; i >= 1; i--) {
    const src = i === 1 ? file : file + '.' + (i - 1);
    try { if (fs.existsSync(src)) fs.renameSync(src, file + '.' + i); } catch (_) {}
  }
  return dropped;
}

/** Old CLI copies in ~/.autobot/runtimes that the app's own runtimes folder has replaced. */
function pruneLegacyRuntimes(home, userData, now) {
  let freed = 0;
  const removedIds = [];
  const legacy = path.join(home, 'runtimes');
  const current = userData ? path.join(userData, 'runtimes') : '';
  if (!current || path.resolve(legacy) === path.resolve(current)) return { freed, removedIds };
  let ids = [];
  try { ids = fs.readdirSync(legacy, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (_) { return { freed, removedIds }; }
  for (const id of ids) {
    const live = path.join(current, id, 'current');
    let healthy = false;
    try { healthy = fs.statSync(live).isDirectory(); } catch (_) {}
    if (!healthy) continue; // the legacy copy may still be the one in use
    const dir = path.join(legacy, id);
    let idle = false;
    try { idle = now - fs.statSync(dir).mtimeMs > LEGACY_RUNTIME_IDLE_DAYS * DAY; } catch (_) {}
    if (!idle) continue;
    const sz = sizeOf(dir);
    try { fs.rmSync(dir, { recursive: true, force: true }); freed += sz; removedIds.push(id); } catch (_) {}
  }
  return { freed, removedIds };
}

/**
 * One pass. opts: { home, userData, retentionDays, now, clearCaches (async fn,
 * used only when the disk is nearly full), freeBytes (fn) }.
 */
async function run(opts = {}) {
  const home = path.resolve(opts.home || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'))));
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const days = Number.isFinite(Number(opts.retentionDays)) ? Number(opts.retentionDays) : DEFAULT_RETENTION_DAYS;
  const report = { at: now, retentionDays: days, freed: 0, items: [] };
  const add = (label, freed, extra) => { if (freed > 0 || (extra && extra.removed)) { report.freed += freed; report.items.push({ label, freed, ...(extra || {}) }); } };

  if (days > 0) {
    for (const d of AGED_DIRS) {
      const r = d.unitDepth ? pruneUnits(path.join(home, d.rel), d.unitDepth, days, now) : pruneOlderThan(path.join(home, d.rel), days, now);
      add(d.label, r.freed, { removed: r.removed });
    }
  }
  for (const rel of CAPPED_LOGS) add('Log ' + path.basename(rel), capLog(path.join(home, rel)));
  const leg = pruneLegacyRuntimes(home, opts.userData, now);
  add('Old CLI copies (' + leg.removedIds.join(', ') + ')', leg.freed);
  for (const tmp of [opts.userData && path.join(opts.userData, 'runtimes', '.tmp'), opts.userData && path.join(opts.userData, 'vscode-engine', '.tmp')].filter(Boolean)) {
    try {
      if (fs.existsSync(tmp) && now - fs.statSync(tmp).mtimeMs > DAY) { const sz = sizeOf(tmp); fs.rmSync(tmp, { recursive: true, force: true }); add('Interrupted installs', sz); }
    } catch (_) {}
  }
  // Akron's own worktrees in the folder the caller names (the temp folder): at most 25 and
  // 50 GB, oldest unused first, never one in use or with uncommitted changes (plan item 29).
  if (opts.worktreeDir) {
    try {
      const wl = require('./worktree-limits');
      const r = await wl.reclaim({ baseDir: opts.worktreeDir, now, maxCount: opts.worktreeMaxCount, maxBytes: opts.worktreeMaxBytes });
      if (r.removed.length) add('Old worker worktrees', r.removed.reduce((s, x) => s + x.bytes, 0), { removed: r.removed.length });
      if (r.keptDirty.length) report.items.push({ label: 'Worker worktrees kept (uncommitted changes)', freed: 0, kept: r.keptDirty.length });
      report.worktrees = { count: r.count, bytes: r.bytes, inUse: r.inUse };
    } catch (_) {}
  }
  // Nearly full disk: also drop rebuildable web caches.
  try {
    const free = typeof opts.freeBytes === 'function' ? opts.freeBytes(home) : null;
    if (free != null && free < 10 * 1024 * 1024 * 1024 && typeof opts.clearCaches === 'function') {
      await opts.clearCaches();
      report.items.push({ label: 'Web caches (disk nearly full)', freed: 0 });
    }
  } catch (_) {}
  try { fs.writeFileSync(path.join(home, 'housekeeping.json'), JSON.stringify(report, null, 2)); } catch (_) {}
  return report;
}

module.exports = { run, pruneOlderThan, pruneUnits, capLog, pruneLegacyRuntimes, DEFAULT_RETENTION_DAYS, AGED_DIRS, CAPPED_LOGS };
