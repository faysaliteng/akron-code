'use strict';
// Akron Bot — Scheduled tasks (Claude Desktop ScheduledTasksManager parity).
//
// Features:
// - Stores state in ~/.autobot/scheduled-tasks.json { tasks: [...] }
// - Stores each task's full prompt & frontmatter in ~/.autobot/scheduled-tasks/{taskId}/SKILL.md
//   (left on disk on delete for prompt recovery, matching Claude Desktop)
// - Mirrors durable cron tasks to .claude/scheduled_tasks.json
// - Supports cadences: once (fireAt/at) | every (min) | hourly | daily | weekdays | weekly | cron | manual
// - Missed-run catch-up on startup/wake (7-day expiry on one-time tasks) + retry backoff (1m -> 5m -> 15m)
// - Per-task run history (up to 25 runs), Stage-1 Attention Gate, cwd, model, permissionMode, & worktree flags.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const cronexpr = require('./cronexpr');

const AUTONOMOUS_SENTINEL = '<<autonomous-loop-dynamic>>';
const DEFAULT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const ONCE_LATE_PAUSE_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_BACKOFF_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
const MAX_RUN_HISTORY = 25;

function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }
function readJSON(file, fallback) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  return fallback;
}
// Written through a unique temp file and renamed over the target: a crash or a second process can never leave
// a half-written file behind.
function writeJSON(file, v) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    throw e;
  }
}
const isTasksShape = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && (v.tasks === undefined || Array.isArray(v.tasks));
// → { state: 'missing' | 'ok' | 'bad' | 'error', data }. 'bad' = the content is not JSON / not the right shape (the only
// case where the file is set aside); 'error' = it could not be read right now (EBUSY/EPERM/EMFILE while another
// process renames it, a Windows habit): retried briefly, never treated as damaged.
const IO_RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EAGAIN', 'EIO']);
function sleepSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {} }
function parseTasksFile(file) {
  let raw;
  for (let attempt = 0; ; attempt++) {
    try { raw = fs.readFileSync(file, 'utf8'); break; } catch (e) {
      if (e && e.code === 'ENOENT') return { state: 'missing', data: null };
      if (attempt < 4 && (!e || !e.code || IO_RETRY_CODES.has(e.code))) { sleepSync(15 * (attempt + 1)); continue; }
      return { state: 'error', data: null, error: e };
    }
  }
  try {
    const v = JSON.parse(raw);
    return isTasksShape(v) ? { state: 'ok', data: v } : { state: 'bad', data: null };
  } catch (_) { return { state: 'bad', data: null }; }
}

const PERMISSION_MODES = ['auto', 'default', 'plan', 'ask'];
const STRICTEST_PERMISSION_MODE = 'plan';
/** The mode a task runs with: its own when known, the strictest when it holds something unknown (never 'auto'). */
function effectivePermissionMode(mode) {
  if (mode == null || mode === '') return 'auto'; // a task saved before the field existed
  return PERMISSION_MODES.includes(mode) ? mode : STRICTEST_PERMISSION_MODE;
}
/**
 * The unattended-run permission profile (server-permissions.js spec) for a task, one mapping for the daemon and the
 * server schedules: the task's own serverPermissions when the app set one; else by its effective mode:
 * auto (also a legacy task with no mode) -> build (files and commands, as the desktop's auto), plan -> read,
 * default/ask -> read (nobody is there to approve), anything unknown -> read.
 */
// opts.server: a task copied to a remote server keeps the least privilege it had there ('edit', no commands);
// the local daemon runs the user's own machine like the app does ('build').
function profileFor(task, opts = {}) {
  if (task && task.serverPermissions && typeof task.serverPermissions === 'object') return task.serverPermissions;
  const m = effectivePermissionMode(task && task.permissionMode);
  if (m !== 'auto') return { profile: 'read' };
  return { profile: opts.server ? 'edit' : 'build' };
}

function createScheduler(opts = {}) {
  const DATA_DIR = opts.dataDir || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
  const TASKS_FILE = path.join(DATA_DIR, 'scheduled-tasks.json');
  const TASK_FILES_DIR = path.join(DATA_DIR, 'scheduled-tasks');
  // The full list of durable tasks lives in Akron's data folder; each task's own folder gets its copy below.
  // It was process.cwd()/.claude/: the folder the app happened to start in. From Finder that is "/", where the
  // write failed and stopped the per-project copies too; from a terminal it wrote into that folder (a checkout
  // got .claude/scheduled_tasks.json every time a task was saved; 46t round, 5 Dec 1.7.51).
  const DURABLE_FILE = opts.durableFile || path.join(DATA_DIR, '.claude', 'scheduled_tasks.json');

  let _timer = null;
  let _runner = null;
  let _busy = false;
  // Runs started by tick() that are still going. A long run no longer holds the whole tick, but at most
  // MAX_CONCURRENT_RUNS agents run at once; later due tasks wait (still due) for the next tick, in order.
  let _tickInflight = 0;
  const MAX_CONCURRENT_RUNS = Math.max(1, Number(opts.maxConcurrent) || 4);
  let _onEvent = null;
  let _resolveFastProvider = null;
  let _shouldSkipTick = null;
  // Phase 7: a task pushed to the Akron Server claims its slot there first, so the Mac and the
  // server never both run it (cloud-schedules.js). A gate answering { skip: true } skips the slot.
  let _runGate = null;
  const _watchers = new Map(); // taskId -> { watchers: FSWatcher[], debounceTimer }
  const _runningTasks = new Set();
  // What each running task is doing right now, for the Automations page:
  // taskId -> { startedAt, trigger, note, noteAt }
  const _runningInfo = new Map();
  // When each task last finished. A run that writes into its own watched folder
  // must not start itself again: file events from the run can arrive just after
  // it ends, and an unattended loop spends tokens with nobody looking.
  const _lastEndAt = new Map();
  const WATCH_SETTLE_MS = 5000;
  function emit(evt) { if (_onEvent) { try { _onEvent(evt); } catch (_) {} } }
  function noteProgress(taskId, note) {
    const info = _runningInfo.get(taskId);
    const text = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!info || !text || text === info.note) return;
    info.note = text;
    // At most one update a second reaches the window, and the last one always
    // does: "Running a command" is followed within milliseconds by the command.
    const send = () => {
      info.timer = null;
      if (_runningInfo.get(taskId) !== info || info.sent === info.note) return;
      info.sent = info.note;
      info.noteAt = Date.now();
      emit({ type: 'progress', taskId, note: info.note, startedAt: info.startedAt });
    };
    const wait = 1000 - (Date.now() - (info.noteAt || 0));
    if (wait <= 0) send();
    else if (!info.timer) { info.timer = setTimeout(send, wait); if (info.timer.unref) info.timer.unref(); }
  }

  function clearWatchersFor(taskId) {
    const entry = _watchers.get(taskId);
    if (!entry) return;
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    for (const w of entry.watchers || []) {
      try { w.close(); } catch (_) {}
    }
    _watchers.delete(taskId);
  }

  function clearAllWatchers() {
    for (const id of [..._watchers.keys()]) clearWatchersFor(id);
  }

  function normalizeTriggers(spec = {}, fallbackTask = null) {
    if (Array.isArray(spec.triggers) && spec.triggers.length) {
      return spec.triggers.map((tr, i) => {
        const type = ['schedule', 'watch', 'manual', 'webhook', 'github'].includes(tr && tr.type) ? tr.type : 'schedule';
        const id = (tr && tr.id) || ('trg_' + (i + 1));
        // Item 46d: event triggers, run by electron/event-triggers.js (never by the tick).
        if (type === 'webhook') {
          const token = String((tr && tr.token) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
          const source = ['slack', 'github', 'generic'].includes(tr && tr.source) ? tr.source : 'generic';
          // Slack only: reply in the thread with the result, run only for "@Akron …" mentions, post "Working on it…" first.
          const slackFlags = source === 'slack' ? Object.fromEntries(['slackReply', 'slackMention', 'slackAck'].filter((k) => tr && tr[k] === true).map((k) => [k, true])) : {};
          return { id, type: 'webhook', token: token.length >= 16 ? token : '', source, ...slackFlags };
        }
        if (type === 'github') {
          const kinds = ['issue_opened', 'pr_comment', 'ci_failed'];
          const events = (Array.isArray(tr && tr.events) ? tr.events : []).map(String).filter((k) => kinds.includes(k));
          return { id, type: 'github', events: events.length ? [...new Set(events)] : ['issue_opened'], pollSeconds: Math.max(60, Math.min(3600, Number(tr && tr.pollSeconds) || 120)) };
        }
        if (type === 'watch') {
          return {
            id,
            type: 'watch',
            watchGlob: String((tr && (tr.watchGlob || tr.watchPattern)) || '').trim(),
            watchGit: tr && tr.watchGit !== false,
            debounceMs: Math.max(100, Math.min(60000, Number(tr && tr.debounceMs) || 3500)),
          };
        }
        if (type === 'manual') {
          return { id, type: 'manual' };
        }
        const rawCron = String((tr && (tr.cronExpression || tr.cron)) || '').trim();
        const tz = String((tr && tr.timeZone) || spec.timeZone || (fallbackTask && fallbackTask.timeZone) || '').trim();
        const cadence = rawCron ? 'cron' : (tr && tr.cadence) || 'daily';
        const atVal = tr && (tr.fireAt != null ? tr.fireAt : tr.at);
        const parsedAt = atVal != null && String(atVal).trim() !== ''
          ? (typeof atVal === 'number' ? atVal : Date.parse(atVal))
          : null;
        return {
          id,
          type: 'schedule',
          cadence,
          cron: rawCron || null,
          cronExpression: rawCron || null,
          everyMinutes: tr && tr.everyMinutes ? Number(tr.everyMinutes) : null,
          minute: tr && tr.minute != null ? Number(tr.minute) : null,
          time: (tr && tr.time) || null,
          dayOfWeek: tr && tr.dayOfWeek != null ? Number(tr.dayOfWeek) : null,
          at: parsedAt && !isNaN(parsedAt) ? parsedAt : null,
          fireAt: parsedAt && !isNaN(parsedAt) ? parsedAt : null,
          timeZone: tz || cronexpr.detectLocalTimezone().timeZone,
        };
      });
    }
    const base = fallbackTask || spec || {};
    // A cron given without a cadence is a cron schedule, not a one-time run (hand test 21:46: a
    // teammate's weekday 9:00 check-in ran right after it was created and then switched itself off).
    const c = base.cadence || ((base.cronExpression || base.cron) ? 'cron' : 'once');
    if (c === 'manual') return [{ id: 'trg_1', type: 'manual' }];
    return [{
      id: 'trg_1',
      type: 'schedule',
      cadence: c,
      cron: base.cronExpression || base.cron || null,
      cronExpression: base.cronExpression || base.cron || null,
      everyMinutes: base.everyMinutes ? Number(base.everyMinutes) : null,
      minute: base.minute != null ? Number(base.minute) : null,
      time: base.time || null,
      dayOfWeek: base.dayOfWeek != null ? Number(base.dayOfWeek) : null,
      at: base.fireAt != null ? base.fireAt : (base.at != null ? base.at : null),
      fireAt: base.fireAt != null ? base.fireAt : (base.at != null ? base.at : null),
      timeZone: base.timeZone || cronexpr.detectLocalTimezone().timeZone,
    }];
  }

  function applyPrimaryFromTriggers(task) {
    const trgs = Array.isArray(task.triggers) ? task.triggers : [];
    const firstSched = trgs.find((x) => x && x.type === 'schedule');
    if (firstSched) {
      task.cadence = firstSched.cadence || 'daily';
      task.cron = firstSched.cron || null;
      task.cronExpression = firstSched.cronExpression || firstSched.cron || null;
      task.everyMinutes = firstSched.everyMinutes || null;
      task.minute = firstSched.minute != null ? firstSched.minute : null;
      task.time = firstSched.time || null;
      task.dayOfWeek = firstSched.dayOfWeek != null ? firstSched.dayOfWeek : null;
      if (firstSched.fireAt != null || firstSched.at != null) {
        task.at = firstSched.fireAt != null ? firstSched.fireAt : firstSched.at;
        task.fireAt = task.at;
      }
      if (firstSched.timeZone) task.timeZone = firstSched.timeZone;
    } else {
      task.cadence = 'manual';
      task.cron = null;
      task.cronExpression = null;
    }
  }

  const BAK_FILE = TASKS_FILE + '.bak';
  const KEEP_DAMAGED = 5;
  function pruneDamaged(file) {
    try {
      const dir = path.dirname(file), prefix = path.basename(file) + '.damaged-';
      const all = fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).map((f) => {
        let m = 0; try { m = fs.statSync(path.join(dir, f)).mtimeMs; } catch (_) {}
        return { f, m };
      }).sort((a, b) => b.m - a.m || (a.f < b.f ? 1 : -1));
      for (const o of all.slice(KEEP_DAMAGED)) { try { fs.rmSync(path.join(dir, o.f), { force: true }); } catch (_) {} }
    } catch (_) {}
  }
  function setAside(file) {
    const dest = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}`;
    try { fs.renameSync(file, dest); console.error('[scheduler] ' + path.basename(file) + ' was unreadable; kept as ' + path.basename(dest)); pruneDamaged(file); return dest; } catch (_) { return null; }
  }
  function unreadable(cur) {
    const e = new Error(`The scheduled tasks file cannot be read right now (${(cur.error && cur.error.code) || 'I/O error'}); nothing was changed.`);
    e.code = 'ETASKSIO';
    return e;
  }
  // A damaged tasks file is never read as "no tasks" (the next save would wipe every schedule): the last good
  // copy (.bak) is loaded instead, and the damaged file is kept aside with a timestamp. A file that merely cannot
  // be read now (I/O error) is left where it is: the load fails (or serves the .bak read-only) and nothing is renamed.
  function load() {
    const cur = parseTasksFile(TASKS_FILE);
    if (cur.state === 'ok') {
      if (!Array.isArray(cur.data.tasks)) cur.data.tasks = [];
      return cur.data;
    }
    const bak = parseTasksFile(BAK_FILE);
    if (cur.state === 'error') {
      if (bak.state === 'ok') { if (!Array.isArray(bak.data.tasks)) bak.data.tasks = []; return bak.data; }
      throw unreadable(cur);
    }
    if (cur.state === 'bad') {
      // Look again: another process may have just repaired it.
      if (bak.state === 'error') throw unreadable(bak); // nothing to fall back on and the .bak is unreadable: leave both files alone
      const again = parseTasksFile(TASKS_FILE);
      if (again.state === 'ok') { if (!Array.isArray(again.data.tasks)) again.data.tasks = []; return again.data; }
      if (again.state === 'error') throw unreadable(again);
      if (again.state === 'bad') setAside(TASKS_FILE);
    }
    if (bak.state === 'ok') {
      if (!Array.isArray(bak.data.tasks)) bak.data.tasks = [];
      if (cur.state === 'bad') { try { writeJSON(TASKS_FILE, bak.data); } catch (_) {} }
      return bak.data;
    }
    // .bak exists but cannot be read (I/O error): never treat it as "no tasks" (the next save would overwrite it).
    if (bak.state === 'error') throw unreadable(bak);
    return { tasks: [] };
  }
  function save(s) {
    const cur = parseTasksFile(TASKS_FILE);
    if (cur.state === 'error') throw unreadable(cur); // never overwrite what could not be read
    if (cur.state === 'bad') {
      const bak = parseTasksFile(BAK_FILE);
      if (bak.state === 'error') throw unreadable(bak); // the last good copy cannot be read: do not replace either file
      setAside(TASKS_FILE);
    }
    writeJSON(TASKS_FILE, s);
    // .bak = the last good file, kept current after every save, so a damaged file loses nothing.
    try { if (parseTasksFile(BAK_FILE).state !== 'error') writeJSON(BAK_FILE, s); } catch (_) {}
  }
  // One claim per slot (atomic `wx`): a second process that also believes it holds the scheduler lease cannot run it.
  // A claim carries { pid, startedAt, heartbeatAt, token }; the heartbeat is refreshed while the run goes and the
  // claim is removed when the run ends. A claim left by a crash/quit (its pid is gone, or its heartbeat is older
  // than CLAIM_STALE_MS) is taken over (the stale file is renamed aside, then ours is created with `wx`), so the
  // slot is not skipped until the 24 h prune.
  const CLAIM_DIR = path.join(DATA_DIR, 'scheduler-claims');
  const CLAIM_STALE_MS = Number(opts.claimStaleMs) > 0 ? Number(opts.claimStaleMs) : 4 * 60 * 1000;
  const CLAIM_BEAT_MS = Number(opts.claimHeartbeatMs) > 0 ? Number(opts.claimHeartbeatMs) : 30 * 1000;
  function pidState(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0) return 'dead';
    try { process.kill(n, 0); return 'alive'; } catch (e) { return e && e.code === 'ESRCH' ? 'dead' : 'alive'; }
  }
  function readClaim(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }
  function claimIsStale(c) {
    if (!c || typeof c !== 'object') return true; // empty / unreadable: never completed (or half written by a crash)
    if (pidState(c.pid) === 'dead') return true;
    // A "done" claim (the run finished, its owner is still saving the result) keeps the slot only while its owner keeps
    // beating: a reused pid or a stopped owner leaves an old heartbeat, so heartbeat age wins whatever the pid says.
    const hb = Number(c.heartbeatAt || c.startedAt || c.at || 0);
    return !hb || Date.now() - hb > CLAIM_STALE_MS;
  }
  function claimSlot(task, trigger) {
    const slot = trigger === 'retry' ? `retry-${task.retryAt}` : `slot-${task.nextRunAt}`;
    const name = `${String(task.id).replace(/[^A-Za-z0-9_.-]/g, '_')}.${slot}.run${task.runCount || 0}.claim`;
    const token = crypto.randomBytes(6).toString('hex');
    const startedAt = Date.now();
    const body = (hb) => JSON.stringify({ pid: process.pid, startedAt, heartbeatAt: hb, token });
    let file;
    try {
      ensureDir(CLAIM_DIR);
      file = path.join(CLAIM_DIR, name);
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        try { fs.writeFileSync(file, body(Date.now()), { flag: 'wx' }); ok = true; } catch (e) {
          if (!(e && e.code === 'EEXIST')) throw e;
          const seen = readClaim(file);
          if (!claimIsStale(seen)) return { ok: false, file: null };
          // Take the stale claim over: move it aside (atomic: one winner), check it was the one we judged, then create ours.
          const aside = `${file}.stale-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
          try { fs.renameSync(file, aside); } catch (_) { continue; }
          const moved = readClaim(aside);
          const same = (!seen && !moved) || (seen && moved && seen.token === moved.token && seen.pid === moved.pid && seen.startedAt === moved.startedAt && seen.at === moved.at);
          if (!same) { // we moved a fresh claim another process had just made: put it back
            try { fs.linkSync(aside, file); } catch (_) {}
            try { fs.rmSync(aside, { force: true }); } catch (_) {}
            return { ok: false, file: null };
          }
          try { fs.rmSync(aside, { force: true }); } catch (_) {}
        }
      }
      if (!ok) return { ok: false, file: null };
    } catch (e) {
      return { ok: !(e && e.code === 'EEXIST'), file: null }; // a disk problem must not stop every schedule; only a taken claim does
    }
    // A missing file or an unreadable one is usually a takeover race (the other process moved our fresh claim aside and
    // is linking it back): keep beating. Only a claim confirmed to belong to another token for several beats in a row
    // means the slot was really taken over.
    let foreign = 0, lostOwnership = false, done = false;
    let timer = setInterval(() => {
      const c = readClaim(file);
      if (!c) return;
      if (c.token !== token) {
        if (++foreign >= 3) {
          lostOwnership = true;
          console.error('[scheduler] lost ownership of claim ' + path.basename(file) + ' to another process');
          clearInterval(timer); timer = null;
        }
        return;
      }
      foreign = 0;
      try { writeJSON(file, { ...c, heartbeatAt: Date.now(), ...(done ? { done: true } : {}) }); } catch (_) {}
    }, CLAIM_BEAT_MS);
    if (timer.unref) timer.unref();
    return {
      ok: true,
      file,
      get lost() { return lostOwnership; },
      // Stop beating without touching the file: a done-claim whose save is still pending goes stale after CLAIM_STALE_MS.
      stopHeartbeat() { if (timer) { clearInterval(timer); timer = null; } },
      // The run is over but its result is not saved yet: keep the claim as a "done" marker so nobody re-runs the slot.
      markDone() {
        done = true;
        const c = readClaim(file);
        if (c && c.token === token) { try { writeJSON(file, { ...c, heartbeatAt: Date.now(), done: true }); } catch (_) {} }
      },
      release() {
        if (timer) { clearInterval(timer); timer = null; }
        const c = readClaim(file);
        if (c && c.token === token) { try { fs.rmSync(file, { force: true }); } catch (_) {} }
      },
    };
  }
  function pruneClaims() {
    try {
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (const f of fs.readdirSync(CLAIM_DIR)) {
        const p = path.join(CLAIM_DIR, f);
        try {
          const st = fs.statSync(p);
          if (st.mtimeMs < cutoff) { fs.rmSync(p, { force: true }); continue; }
          if (!f.endsWith('.claim')) continue;
          const seen = readClaim(p);
          if (!claimIsStale(seen)) continue;
          // Unreadable/empty may be a claim another process is writing right now: only an old one is dead.
          if (!seen && Date.now() - st.mtimeMs <= CLAIM_STALE_MS) continue;
          // Remove it atomically (one winner) and put it back if it was not the one judged stale.
          const aside = `${p}.stale-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
          try { fs.renameSync(p, aside); } catch (_) { continue; }
          const moved = readClaim(aside);
          const same = (!seen && !moved) || (seen && moved && seen.token === moved.token && seen.pid === moved.pid && seen.startedAt === moved.startedAt);
          if (!same) { try { fs.linkSync(aside, p); } catch (_) {} }
          try { fs.rmSync(aside, { force: true }); } catch (_) {}
        } catch (_) {}
      }
    } catch (_) {}
  }

function slugifyTaskId(raw, fallbackName = '') {
  const src = String(raw || fallbackName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (src && /[a-z0-9]/.test(src)) return src;
  return 'task-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

function nextUniqueId(requestedId, name, existingTasks) {
  const taken = new Set((existingTasks || []).map((t) => t && t.id).filter(Boolean));
  const base = slugifyTaskId(requestedId, name);
  if (!taken.has(base)) return base;
  for (let i = 2; i <= 99; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${crypto.randomBytes(2).toString('hex')}`;
}

function taskSkillFilePath(taskId) {
  const cleanId = slugifyTaskId(taskId);
  return path.join(TASK_FILES_DIR, cleanId, 'SKILL.md');
}

function yamlStr(v) {
  return JSON.stringify(String(v == null ? '' : v));
}

function writeTaskSkillFile(task) {
  if (!task || !task.id) return '';
  const fp = task.filePath || taskSkillFilePath(task.id);
  try {
    ensureDir(path.dirname(fp));
    const fm = [
      '---',
      `name: ${yamlStr(task.name || task.id)}`,
      `description: ${yamlStr(task.description || String(task.prompt || '').slice(0, 120))}`,
      `cadence: ${yamlStr(task.cadence || 'once')}`,
      ...(task.cron ? [`cronExpression: ${yamlStr(task.cron)}`] : []),
      ...(task.timeZone ? [`timeZone: ${yamlStr(task.timeZone)}`] : []),
      ...(task.model ? [`model: ${yamlStr(task.model)}`] : []),
      ...(task.cwd ? [`cwd: ${yamlStr(task.cwd)}`] : []),
      ...(task.permissionMode ? [`permissionMode: ${yamlStr(task.permissionMode)}`] : []),
      ...(task.notifyMode ? [`notifyMode: ${yamlStr(task.notifyMode)}`] : []),
      ...(task.environment && task.environment.kind ? [`environment: ${yamlStr(task.environment.kind + (task.environment.label ? ':' + task.environment.label : ''))}`] : []),
      `useWorktree: ${Boolean(task.useWorktree)}`,
      '---',
      '',
      String(task.prompt || ''),
      '',
    ].join('\n');
    fs.writeFileSync(fp, fm, 'utf8');
    return fp;
  } catch (_) {
    return fp;
  }
}

function computeNextForTrigger(tr, from) {
  const now = from || Date.now();
  if (!tr) return null;
  if (tr.type === 'manual' || tr.type === 'watch' || tr.type === 'webhook' || tr.type === 'github') return null;
  const cadence = tr.cadence || 'once';
  if (cadence === 'manual') return null;
  if (cadence === 'cron') {
    let expr = String(tr.cronExpression || tr.cron || '').trim();
    if (!expr) return null;
    if (tr.timeZone && !/^CRON_TZ=/.test(expr)) {
      expr = `CRON_TZ=${tr.timeZone} ${expr}`;
    }
    const nxt = cronexpr.next(expr, now);
    return nxt == null ? null : nxt;
  }
  if (cadence === 'once') {
    const targetAt = tr.fireAt != null ? tr.fireAt : tr.at;
    if (targetAt) {
      const t = typeof targetAt === 'number' ? targetAt : Date.parse(targetAt);
      // Beside other triggers (computeNext passes `shared`) an earlier run was not necessarily this one: the
      // one-time run is over only when the task ran at or after its time (hunt 61).
      if (!isNaN(t)) return (tr.shared ? tr.firedAt >= t : tr.firedAt) ? null : t;
    }
    return tr.firedAt ? null : now + 60 * 1000;
  }
  if (cadence === 'every') {
    const m = Math.max(1, Number(tr.everyMinutes) || 60);
    return now + m * 60 * 1000;
  }
  if (tr.timeZone && (cadence === 'hourly' || cadence === 'daily' || cadence === 'weekly' || cadence === 'weekdays')) {
    // An explicit zone: compute on that zone's wall clock (DST-correct), not the machine's.
    let expr = null;
    if (cadence === 'hourly') {
      const minute = Number(tr.minute);
      expr = (!isNaN(minute) && minute >= 0 && minute <= 59) ? `${Math.floor(minute)} * * * *` : null;
      if (!expr) return now + 60 * 60 * 1000;
    } else {
      const hm = String(tr.time || '09:00').split(':');
      const hh = Math.max(0, Math.min(23, parseInt(hm[0], 10) || 0));
      const mm = Math.max(0, Math.min(59, parseInt(hm[1], 10) || 0));
      const dow = Math.max(0, Math.min(6, Number(tr.dayOfWeek) || 0));
      expr = cadence === 'daily' ? `${mm} ${hh} * * *` : cadence === 'weekdays' ? `${mm} ${hh} * * 1-5` : `${mm} ${hh} * * ${Math.floor(dow)}`;
    }
    const zoned = cronexpr.next(`CRON_TZ=${tr.timeZone} ${expr}`, now);
    if (zoned != null) return zoned;
    // invalid zone name: fall through to the machine-zone behaviour below
  }
  if (cadence === 'hourly') {
    const minute = Number(tr.minute);
    if (!isNaN(minute) && minute >= 0 && minute <= 59) {
      const d = new Date(now);
      d.setMinutes(minute, 0, 0);
      if (d.getTime() <= now) d.setHours(d.getHours() + 1);
      return d.getTime();
    }
    return now + 60 * 60 * 1000;
  }
  if (cadence === 'daily' || cadence === 'weekly' || cadence === 'weekdays') {
    const hm = String(tr.time || '09:00').split(':');
    const hh = Math.max(0, Math.min(23, parseInt(hm[0], 10) || 0));
    const mm = Math.max(0, Math.min(59, parseInt(hm[1], 10) || 0));
    const d = new Date(now);
    d.setHours(hh, mm, 0, 0);
    if (cadence === 'weekly') {
      const dow = Math.max(0, Math.min(6, Number(tr.dayOfWeek) || 0));
      const delta = (dow - d.getDay() + 7) % 7;
      d.setDate(d.getDate() + delta);
      if (d.getTime() <= now) d.setDate(d.getDate() + 7);
    } else if (cadence === 'weekdays') {
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      while (d.getDay() === 0 || d.getDay() === 6) {
        d.setDate(d.getDate() + 1);
      }
    } else if (d.getTime() <= now) {
      d.setDate(d.getDate() + 1);
    }
    return d.getTime();
  }
  return null;
}

// Is the task over after the run it just had? A one-time task is; a one-time trigger beside others is not: with
// "once" first in the list, that single run switched the whole automation off, its weekly schedule, webhook or
// file watch included (hunt 61).
function endsAfterRun(task) {
  if (task.recurring === false) return true;
  if ((task.cadence || 'once') !== 'once') return false;
  const list = (Array.isArray(task.triggers) ? task.triggers : []).filter((tr) => tr && tr.type !== 'manual');
  return list.length < 2 || !list.some((tr) => {
    if (tr.type !== 'schedule' || (tr.cadence || 'once') !== 'once') return true;
    const at = Number(tr.fireAt != null ? tr.fireAt : tr.at) || 0;
    return at > (task.firedAt || 0);
  });
}

// Compute the earliest next fire time (epoch ms) across a task's triggers, or null.
function computeNext(task, from) {
  const now = from || Date.now();
  if (Array.isArray(task && task.triggers) && task.triggers.length) {
    let earliest = null;
    const shared = task.triggers.filter((tr) => tr && tr.type !== 'manual').length > 1;
    for (const tr of task.triggers) {
      if (!tr || tr.type !== 'schedule') continue;
      const candidate = computeNextForTrigger({ ...tr, firedAt: task.firedAt, shared }, now);
      if (candidate != null && (earliest == null || candidate < earliest)) {
        earliest = candidate;
      }
    }
    if (earliest != null) return earliest;
    if (!task.triggers.some((tr) => tr && tr.type === 'schedule')) return null;
  }
  return computeNextForTrigger(task, now);
}

function describe(task) {
  const trgs = Array.isArray(task && task.triggers) ? task.triggers : [];
  const watchCount = trgs.filter((tr) => tr && (tr.type === 'watch' || tr.type === 'webhook' || tr.type === 'github')).length;
  const schedTrgs = trgs.filter((tr) => tr && tr.type === 'schedule');
  let baseDesc = '';
  const c = task.cadence || 'once';
  const firstEvent = trgs.find((tr) => tr && (tr.type === 'watch' || tr.type === 'webhook' || tr.type === 'github'));
  const eventDesc = !firstEvent ? '' : firstEvent.type === 'webhook' ? `webhook (${firstEvent.source === 'slack' ? 'Slack' : firstEvent.source === 'github' ? 'GitHub' : 'any app'})`
    : firstEvent.type === 'github' ? 'repo events: ' + (firstEvent.events || []).map((k) => ({ issue_opened: 'new issue', pr_comment: 'PR comment', ci_failed: 'CI failed' }[k] || k)).join(', ')
      : 'Git / file watch trigger';
  if (c === 'manual') baseDesc = watchCount ? eventDesc : 'manual only (routine)';
  else if (c === 'cron') baseDesc = 'cron ' + task.cron + ' (' + cronexpr.describe(task.cron) + ')';
  else if (c === 'once') {
    const t = task.fireAt != null ? task.fireAt : task.at;
    baseDesc = 'once at ' + (t ? new Date(t).toLocaleString() : 'soon');
  } else if (c === 'every') baseDesc = 'every ' + (task.everyMinutes || 60) + ' min';
  else if (c === 'hourly') baseDesc = 'hourly' + (task.minute != null ? ' at :' + String(task.minute).padStart(2, '0') : '');
  else if (c === 'weekdays') baseDesc = 'weekdays (Mon–Fri) at ' + (task.time || '09:00');
  else if (c === 'weekly') {
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dayLabel = days[Math.max(0, Math.min(6, Number(task.dayOfWeek) || 0))] || 'Sun';
    baseDesc = 'weekly on ' + dayLabel + ' at ' + (task.time || '09:00');
  } else {
    baseDesc = 'daily at ' + (task.time || '09:00');
  }
  const extraCount = Math.max(0, schedTrgs.length - 1) + (c !== 'manual' ? watchCount : Math.max(0, watchCount - 1));
  if (extraCount > 0) baseDesc += ` (+${extraCount} trigger${extraCount > 1 ? 's' : ''})`;
  return baseDesc;
}

// A saved cron the parser now rejects (L/W/#, bad ranges) never fires; say so instead of staying silent.
function cronErrorFor(task) {
  if (!task) return '';
  const exprs = [];
  const trgs = Array.isArray(task.triggers) ? task.triggers : [];
  for (const tr of trgs) {
    if (tr && tr.type === 'schedule' && (tr.cadence || '') === 'cron') exprs.push(String(tr.cronExpression || tr.cron || '').trim());
  }
  if (!trgs.some((tr) => tr && tr.type === 'schedule') && task.cadence === 'cron') exprs.push(String(task.cronExpression || task.cron || '').trim());
  for (const e of exprs) {
    if (!e) continue;
    const p = cronexpr.parse(e);
    if (!p.ok) return `Schedule "${e}" is not valid (${p.error}). This automation will not run until the schedule is fixed.`;
  }
  return '';
}

function waitingReasonFor(task) {
  if (!task || task.enabled === false) {
    if (task && task.waitingReason === 'too_late') return 'One-time schedule missed by more than 7 days — paused.';
    return '';
  }
  const cronErr = cronErrorFor(task);
  if (cronErr) return cronErr;
  if (task.retryAt && Number(task.retryAt) > Date.now()) {
    return `Last run failed; retrying automatically at ${new Date(task.retryAt).toLocaleTimeString()}`;
  }
  return '';
}

function list() {
  const s = load();
  return s.tasks.map((t) => ({
    ...t,
    schedule: describe(t),
    nextRunAt: t.enabled === false ? null : (t.nextRunAt || null),
    waiting: waitingReasonFor(t),
    scheduleError: t.enabled === false ? '' : cronErrorFor(t),
    runs: Array.isArray(t.runs) ? t.runs : [],
    running: _runningInfo.has(t.id) ? (({ startedAt, trigger, note }) => ({ startedAt, trigger, note }))(_runningInfo.get(t.id)) : null,
  }));
}

function listRuns(taskId = '', { limit = 20 } = {}) {
  const s = load();
  const max = Math.max(1, Math.min(50, Number(limit) || 20));
  if (taskId) {
    const t = s.tasks.find((x) => x.id === taskId);
    if (!t) return { ok: false, error: `Unknown task: ${taskId}` };
    const runs = (Array.isArray(t.runs) ? t.runs : []).slice(0, max);
    return { ok: true, taskId: t.id, totalRuns: (t.runs || []).length, runs };
  }
  const all = [];
  for (const t of s.tasks) {
    for (const r of (Array.isArray(t.runs) ? t.runs : [])) {
      all.push({ ...r, taskName: t.name });
    }
  }
  all.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  return { ok: true, totalRuns: all.length, runs: all.slice(0, max) };
}

function create(input) {
  input = input || {};
  if (!input.prompt) return { ok: false, error: 'prompt required' };
  if (input.permissionMode != null && input.permissionMode !== '' && !PERMISSION_MODES.includes(input.permissionMode)) {
    return { ok: false, error: `invalid permissionMode "${String(input.permissionMode).slice(0, 40)}" (use ${PERMISSION_MODES.join(', ')})` };
  }
  const triggers = normalizeTriggers(input);
  for (const tr of triggers) {
    if (tr.type === 'schedule' && (tr.cadence === 'cron' || tr.cron)) {
      const expr = tr.timeZone && !/^CRON_TZ=/.test(tr.cron) ? `CRON_TZ=${tr.timeZone} ${tr.cron}` : tr.cron;
      const v = cronexpr.validate(expr);
      if (!v.ok) return { ok: false, error: 'invalid cron: ' + v.error };
    }
  }
  const fireAtRaw = input.fireAt != null ? input.fireAt : input.at;
  let parsedFireAt = null;
  if (fireAtRaw != null && String(fireAtRaw).trim() !== '') {
    const ts = typeof fireAtRaw === 'number' ? fireAtRaw : Date.parse(fireAtRaw);
    if (isNaN(ts)) return { ok: false, error: `Invalid fireAt timestamp: "${fireAtRaw}"` };
    parsedFireAt = ts;
  }

  const s = load();
  const displayName = String(input.title || input.name || String(input.prompt).slice(0, 48)).trim();
  const id = nextUniqueId(input.taskId || input.id || '', displayName, s.tasks);
  const cronExpr = String(input.cronExpression || input.cron || '').trim();
  const cadence = cronExpr
    ? 'cron'
    : (parsedFireAt != null ? 'once' : (input.cadence || 'once'));

  const task = {
    id,
    name: displayName,
    description: String(input.description || '').trim(),
    prompt: String(input.prompt),
    cadence,
    triggers,
    timeZone: String(input.timeZone || cronexpr.detectLocalTimezone().timeZone).trim(),
    cron: cronExpr || null,
    cronExpression: cronExpr || null,
    durable: Boolean(input.durable),
    mirrorToWorkspace: input.mirrorToWorkspace !== false,
    sentinel: input.sentinel || null,
    expiresAt: cronExpr ? Date.now() + DEFAULT_EXPIRY_MS : null,
    at: parsedFireAt,
    fireAt: parsedFireAt,
    everyMinutes: input.everyMinutes ? Number(input.everyMinutes) : null,
    minute: input.minute != null ? Number(input.minute) : null,
    time: input.time || null,
    dayOfWeek: input.dayOfWeek != null ? Number(input.dayOfWeek) : null,
    cwd: input.cwd ? String(input.cwd).trim() : '',
    projectId: input.projectId ? String(input.projectId).trim() : '',
    environment: input.environment && typeof input.environment === 'object' ? input.environment : { kind: 'local' },
    allowedMcpServers: input.allowedMcpServers === 'none' || Array.isArray(input.allowedMcpServers) ? input.allowedMcpServers : 'all',
    useWorktree: Boolean(input.useWorktree),
    sourceBranch: input.sourceBranch ? String(input.sourceBranch).trim() : '',
    model: input.model ? String(input.model).trim() : '',
    permissionMode: PERMISSION_MODES.includes(input.permissionMode) ? input.permissionMode : 'auto',
    maxSteps: Math.max(1, Math.min(80, Number(input.maxSteps) || 25)),
    attentionGate: Boolean(input.attentionGate),
    retryEnabled: input.retryEnabled !== false,
    notifyOnCompletion: input.notifyOnCompletion !== false,
    notifyMode: ['all', 'failure', 'never'].includes(input.notifyMode)
      ? input.notifyMode
      : (input.notifyOnCompletion === false ? 'never' : 'all'),
    respectQuietHours: input.respectQuietHours !== false,
    pushAlert: Boolean(input.pushAlert),
    // Phase 7: a task kept by the Akron Server (server-schedules.js) — its folder and permission profile there.
    ...(input.serverPermissions ? { serverPermissions: input.serverPermissions, serverCwd: String(input.serverCwd || '') } : {}),
    enabled: input.enabled !== false,
    recurring: input.recurring !== false,
    waitingReason: '',
    retryCount: 0,
    retryAt: null,
    createdAt: Date.now(),
    firedAt: null,
    runCount: 0,
    lastResult: null,
    lastRunAt: null,
    runs: [],
    filePath: '',
  };
  applyPrimaryFromTriggers(task);
  task.filePath = writeTaskSkillFile(task);
  task.nextRunAt = task.enabled ? computeNext(task) : null;
  s.tasks.push(task);
  save(s);
  if (task.durable && task.mirrorToWorkspace !== false) mirrorDurable(s);
  if (_timer) syncWatchers();
  return { ok: true, task: { ...task, schedule: describe(task), waiting: waitingReasonFor(task) } };
}

function mirrorDurable(state) {
  try {
    const durable = (state.tasks || []).filter((t) => t.durable && t.enabled !== false && t.mirrorToWorkspace !== false);
    // One folder that cannot be written never stops the others.
    try { writeJSON(DURABLE_FILE, { tasks: durable }); } catch (_) {}
    const byCwd = new Map();
    for (const t of durable) {
      if (!t.cwd || !fs.existsSync(t.cwd)) continue;
      if (!byCwd.has(t.cwd)) byCwd.set(t.cwd, []);
      byCwd.get(t.cwd).push(t);
    }
    for (const [taskCwd, cwdTasks] of byCwd.entries()) {
      const target = path.join(taskCwd, '.claude', 'scheduled_tasks.json');
      if (path.resolve(target) !== path.resolve(DURABLE_FILE)) {
        try { writeJSON(target, { tasks: cwdTasks }); } catch (_) {}
      }
    }
  } catch (_) {}
}

function update(id, patch) {
  const s = load();
  const t = s.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: `Unknown task: ${id}` };
  patch = patch || {};
  if ('title' in patch && !('name' in patch)) patch.name = patch.title;
  if ('cronExpression' in patch && !('cron' in patch)) patch.cron = patch.cronExpression;
  if ('fireAt' in patch && !('at' in patch)) patch.at = patch.fireAt;
  // null / '' mean "unset" (as in create(): the default mode); anything else must be a known mode.
  if ('permissionMode' in patch) {
    if (patch.permissionMode == null || patch.permissionMode === '') patch.permissionMode = 'auto';
    else if (!PERMISSION_MODES.includes(patch.permissionMode)) {
      return { ok: false, error: `invalid permissionMode "${String(patch.permissionMode).slice(0, 40)}" (use ${PERMISSION_MODES.join(', ')})` };
    }
  }
  const scheduleSnapshot = (x) => {
    const num = (v) => (v == null || v === '' ? null : (typeof v === 'number' ? v : (isNaN(Date.parse(v)) ? v : Date.parse(v))));
    return JSON.stringify([
      x.cadence || null, x.timeZone || null, x.cron || x.cronExpression || null, x.recurring !== false,
      num(x.at != null ? x.at : x.fireAt), x.everyMinutes || null, x.minute != null ? Number(x.minute) : null,
      x.time || null, x.dayOfWeek != null ? Number(x.dayOfWeek) : null,
      Array.isArray(x.triggers) && x.triggers.length ? x.triggers : normalizeTriggers({}, x),
    ]);
  };
  const scheduleBefore = scheduleSnapshot(t);
  const prevAt = t.at != null ? t.at : t.fireAt;
  const prevEnabled = t.enabled !== false;

  const allowed = [
    'name', 'description', 'prompt', 'cadence', 'triggers', 'timeZone', 'cron', 'cronExpression', 'recurring',
    'durable', 'mirrorToWorkspace', 'sentinel', 'at', 'fireAt', 'everyMinutes', 'minute', 'time',
    'dayOfWeek', 'cwd', 'projectId', 'environment', 'allowedMcpServers', 'useWorktree', 'sourceBranch',
    'model', 'permissionMode', 'maxSteps', 'attentionGate', 'retryEnabled',
    'notifyOnCompletion', 'notifyMode', 'respectQuietHours', 'pushAlert', 'enabled', 'serverCwd', 'serverPermissions',
  ];
  for (const k of allowed) if (k in patch) t[k] = patch[k];
  // The trigger list is rebuilt from fireAt below: keep it in step with a new `at`, or the old time wins.
  if ('at' in patch) {
    const ts0 = patch.at == null ? null : (typeof patch.at === 'number' ? patch.at : Date.parse(patch.at));
    if (ts0 == null || !isNaN(ts0)) t.fireAt = ts0;
  }
  if (patch.recurring === false && !('cadence' in patch)) {
    t.cadence = 'once';
    t.cron = null;
    t.cronExpression = null;
  }
  if (Array.isArray(patch.triggers)) {
    t.triggers = normalizeTriggers({ triggers: patch.triggers, timeZone: t.timeZone }, t);
    for (const tr of t.triggers) {
      if (tr.type === 'schedule' && (tr.cadence === 'cron' || tr.cron)) {
        const expr = tr.timeZone && !/^CRON_TZ=/.test(tr.cron) ? `CRON_TZ=${tr.timeZone} ${tr.cron}` : tr.cron;
        const v = cronexpr.validate(expr);
        if (!v.ok) return { ok: false, error: 'invalid cron: ' + v.error };
      }
    }
    applyPrimaryFromTriggers(t);
  } else {
    // A patch that moves a cron task to another cadence (daily at 10:00, every N minutes, ...) without an explicit
    // `cron: null` means "no cron any more": the old expression used to win the cadence back below, so the agent's
    // scheduled_tasks_update_scheduled_task answered "Updated" while the task kept its cron (hunt 53).
    if ('cadence' in patch && patch.cadence && patch.cadence !== 'cron' && !('cron' in patch) && !('cronExpression' in patch)) {
      t.cron = null;
      t.cronExpression = null;
    }
    if (t.cron && patch.recurring !== false && t.cadence !== 'once') {
      const v = cronexpr.validate(t.cron);
      if (!v.ok) return { ok: false, error: 'invalid cron: ' + v.error };
      t.cronExpression = t.cron;
      t.cadence = 'cron';
    }
    if ('cadence' in patch || 'cron' in patch || 'recurring' in patch || 'time' in patch || 'minute' in patch || 'everyMinutes' in patch || 'dayOfWeek' in patch || 'at' in patch) {
      // Only the schedule is replaced: a webhook, repo event or file watch of the same automation stays. "Change it to
      // 10:00" from the agent used to delete them, and with a webhook its address (hunt 61).
      const events = (Array.isArray(t.triggers) ? t.triggers : []).filter((tr) => tr && ['watch', 'webhook', 'github'].includes(tr.type));
      const sched = normalizeTriggers({}, t);
      while (events.some((tr) => tr.id === sched[0].id)) sched[0].id += '_s';
      t.triggers = [...sched, ...events];
    } else if ('timeZone' in patch && Array.isArray(t.triggers)) {
      // computeNext() reads the zone stored on each schedule trigger, not the task's: a zone change alone used to
      // recompute nextRunAt in the OLD zone (hunt 53). Carry it over without collapsing a multi-trigger list.
      const tz = String(t.timeZone || '').trim() || cronexpr.detectLocalTimezone().timeZone;
      for (const tr of t.triggers) if (tr && tr.type === 'schedule') tr.timeZone = tz;
    }
  }
  if (t.at != null) {
    const ts = typeof t.at === 'number' ? t.at : Date.parse(t.at);
    if (!isNaN(ts)) {
      t.at = ts;
      t.fireAt = ts;
      // Only a new time (or switching the task back on) re-arms a one-time run: a rename or a notification
      // toggle must not make a fired task run again or a waiting retry run early.
      if (ts !== prevAt || (t.enabled !== false && !prevEnabled)) t.firedAt = null;
    }
  }
  if ('notifyMode' in patch) t.notifyOnCompletion = patch.notifyMode !== 'never';
  if (patch.enabled === true && !prevEnabled) {
    t.waitingReason = '';
    t.retryAt = null;
  }
  t.filePath = writeTaskSkillFile(t);
  // Re-arm only when a schedule VALUE changed or the task was switched back on. The window sends the whole task
  // (enabled:true included) on every edit: recomputing then pushed the next slot away each time, so a task edited
  // more often than its interval never fired and a pending missed slot was lost.
  const scheduleChanged = scheduleSnapshot(t) !== scheduleBefore || (t.enabled !== false && !prevEnabled);
  if (t.enabled === false) t.nextRunAt = null;
  else if (scheduleChanged || t.nextRunAt == null) {
    t.nextRunAt = computeNext(t);
    t.retryAt = null;
    t.retryCount = 0;
  }
  save(s);
  if (t.durable && t.mirrorToWorkspace !== false) mirrorDurable(s);
  if (_timer) syncWatchers();
  return { ok: true, task: { ...t, schedule: describe(t), waiting: waitingReasonFor(t) } };
}

function createCron(input = {}) {
  const expr = String(input.cronExpression || input.cron || input.expression || '').trim();
  const v = cronexpr.validate(expr);
  if (!v.ok) return { ok: false, error: 'invalid cron: ' + v.error };
  const recurring = input.recurring !== false;
  return create({
    prompt: input.prompt,
    name: input.title || input.name || input.description,
    description: input.description,
    cadence: 'cron',
    cron: expr,
    cwd: input.cwd,
    model: input.model,
    permissionMode: input.permissionMode,
    durable: Boolean(input.durable),
    recurring,
    enabled: input.enabled !== false,
  });
}

function createWakeup(input = {}) {
  let delay = Number(input.delaySeconds || input.delay_seconds || input.delay || 300);
  if (!Number.isFinite(delay)) delay = 300;
  delay = Math.max(60, Math.min(3600, delay));
  const prompt = String(input.prompt || input.reason || 'Continue the task.');
  const r = create({
    prompt,
    name: input.reason || 'wakeup',
    cadence: 'once',
    at: Date.now() + delay * 1000,
    sentinel: input.sentinel || null,
  });
  if (r.ok) r.delaySeconds = delay;
  return r;
}

function remove(id, opts = {}) {
  const s = load();
  const i = s.tasks.findIndex((x) => x.id === id);
  if (i === -1) return { ok: false, error: `Unknown task: ${id}` };
  const removed = s.tasks[i];
  clearWatchersFor(id);
  // A deleted task must stop spending tokens: abort a run that is in flight (its result is dropped, the task is gone).
  const runInfo = _runningInfo.get(id);
  if (runInfo && runInfo.ac) { try { runInfo.ac.abort(new Error('removed')); } catch (_) {} }
  const skillPath = removed.filePath || taskSkillFilePath(removed.id);
  let purged = false;
  if (opts && opts.purge === true && skillPath) {
    try {
      const taskDir = path.resolve(path.dirname(skillPath));
      const rootDir = path.resolve(TASK_FILES_DIR);
      if (taskDir.startsWith(rootDir + path.sep) && fs.existsSync(taskDir)) {
        fs.rmSync(taskDir, { recursive: true, force: true });
        purged = true;
      } else if (fs.existsSync(skillPath)) {
        fs.rmSync(skillPath, { force: true });
        purged = true;
      }
    } catch (_) {}
  }
  s.tasks.splice(i, 1);
  save(s);
  mirrorDurable(s);
  return { ok: true, id, skillPath, purged };
}

async function fire(task, trigger = 'scheduled', extraCtx = {}) {
  const startedAt = Date.now();
  if (task && task.id && _runningTasks.has(task.id)) {
    return { at: startedAt, startedAt, completedAt: startedAt, durationMs: 0, ok: false, skipped: true, alreadyRunning: true, trigger, convId: null, modelUsed: '', toolsUsed: 0, output: null, error: 'This automation is already running.' };
  }
  const ac = new AbortController();
  const result = {
    at: startedAt,
    startedAt,
    completedAt: startedAt,
    durationMs: 0,
    ok: true,
    trigger,
    convId: null,
    modelUsed: '',
    toolsUsed: 0,
    output: null,
    error: null,
  };
  if (task && task.id) {
    _runningTasks.add(task.id);
    _runningInfo.set(task.id, { startedAt, trigger, note: '', noteAt: 0, ac });
    emit({ type: 'started', taskId: task.id, trigger, startedAt });
  }
  const onProgress = (note) => { if (task && task.id) noteProgress(task.id, note); };
  try {
    const proactivity = require('./proactivity');
    if (task && task.attentionGate) {
      let fastProvider = task.fastProvider || null;
      if (!fastProvider && typeof _resolveFastProvider === 'function') {
        try { fastProvider = await Promise.resolve(_resolveFastProvider(task)); } catch (_) {}
      }
      onProgress('Checking whether this needs a run');
      const gate = await proactivity.runAttentionGate({
        task,
        fastProvider,
      });
      if (gate && gate.review === false) {
        result.completedAt = Date.now();
        result.durationMs = result.completedAt - startedAt;
        result.skippedByAttentionGate = true;
        result.output = `Skipped by Attention Gate: ${gate.reason || 'no review needed'}`;
        return result;
      }
    }
    if (_runGate) {
      let gate = null;
      try { gate = await _runGate(task, trigger); } catch (_) { gate = null; }
      if (gate && gate.skip) {
        result.completedAt = Date.now();
        result.durationMs = result.completedAt - startedAt;
        result.skippedByServer = true;
        result.output = String(gate.reason || 'This slot ran on your server.');
        return result;
      }
    }
    if (!_runner) throw new Error('no runner wired');
    const out = await _runner({ task, trigger, ...(extraCtx || {}), onProgress, signal: ac.signal });
    result.completedAt = Date.now();
    result.durationMs = result.completedAt - startedAt;
    if (ac.signal.aborted) { result.ok = false; result.error = 'Stopped: this automation was removed.'; return result; }
    if (out && typeof out === 'object' && ('output' in out || 'convId' in out)) {
      const rawOut = out.output != null ? out.output : '';
      result.output = typeof rawOut === 'string' ? rawOut.slice(0, 4000) : JSON.stringify(rawOut).slice(0, 4000);
      result.convId = out.convId || null;
      result.modelUsed = out.model || task.model || '';
      result.toolsUsed = Number(out.toolsCount) || 0;
    } else {
      result.output = typeof out === 'string' ? out.slice(0, 4000) : JSON.stringify(out).slice(0, 4000);
    }
    try {
      proactivity.upsertMatter({
        source: 'scheduler',
        title: task.name || task.prompt || 'Scheduled check',
        fingerprint: task.id || '',
        summary: String(result.output || '').slice(0, 500),
        preparedWork: task.prompt || '',
        impact: task.impact || 'medium',
        evidence: 'strong',
        conditionData: result.output,
      });
    } catch (_) {}
  } catch (e) {
    result.completedAt = Date.now();
    result.durationMs = result.completedAt - startedAt;
    result.ok = false;
    result.error = e.message;
  } finally {
    if (task && task.id) {
      const info = _runningInfo.get(task.id);
      if (info && info.timer) clearTimeout(info.timer);
      _lastEndAt.set(task.id, Date.now());
      _runningTasks.delete(task.id);
      _runningInfo.delete(task.id);
    }
  }
  return result;
}

function recordRunOnTask(t, res) {
  // The server ran this slot (its run comes back through importRun): nothing to add here.
  if (res && res.skippedByServer) { t.firedAt = Math.max(Number(t.firedAt) || 0, res.at); return; }
  t.firedAt = res.at;
  t.runCount = (t.runCount || 0) + 1;
  t.lastRunAt = res.at;
  t.lastResult = res;
  if (!Array.isArray(t.runs)) t.runs = [];
  t.runs.unshift({
    runId: 'run_' + res.at.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    taskId: t.id,
    convId: res.convId || null,
    status: res.ok ? (res.skippedByAttentionGate ? 'skipped' : 'succeeded') : 'failed',
    trigger: res.trigger || 'scheduled',
    startedAt: res.startedAt || res.at,
    completedAt: res.completedAt || res.at,
    durationMs: res.durationMs || 0,
    model: res.modelUsed || t.model || '',
    toolsCount: Number(res.toolsUsed) || 0,
    cwd: t.cwd || '',
    output: res.output ? String(res.output).slice(0, 1200) : '',
    error: res.error || null,
    ...(res.claimLost ? { claimLost: true } : {}),
  });
  t.runs = t.runs.slice(0, MAX_RUN_HISTORY);
}

// A run that happened on the Akron Server, added to this task's history (newest first). A run newer
// than the last local one moves the next slot on, so the Mac does not repeat it as "missed".
function importRun(id, run = {}) {
  const s = load();
  const t = s.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: `Unknown task: ${id}` };
  if (!Array.isArray(t.runs)) t.runs = [];
  const runId = String(run.runId || '');
  if (runId && t.runs.some((r) => r.runId === runId)) return { ok: true, duplicate: true };
  const startedAt = Number(run.startedAt) || Date.now();
  const completedAt = Number(run.completedAt) || startedAt;
  t.runs.unshift({
    runId: runId || ('srv_' + startedAt.toString(36)),
    taskId: t.id,
    convId: run.convId || null,
    status: ['succeeded', 'failed', 'skipped'].includes(run.status) ? run.status : 'succeeded',
    trigger: 'server',
    startedAt,
    completedAt,
    durationMs: Math.max(0, completedAt - startedAt),
    model: String(run.model || ''),
    toolsCount: Number(run.toolsCount) || 0,
    cwd: String(run.cwd || ''),
    output: run.output ? String(run.output).slice(0, 1200) : '',
    error: run.error ? String(run.error).slice(0, 1200) : null,
    ranOn: 'server',
  });
  t.runs.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  t.runs = t.runs.slice(0, MAX_RUN_HISTORY);
  if (startedAt >= (t.lastRunAt || 0)) {
    t.lastRunAt = startedAt;
    t.runCount = (t.runCount || 0) + 1;
    t.firedAt = Math.max(Number(t.firedAt) || 0, startedAt);
    if (endsAfterRun(t)) { t.enabled = false; t.nextRunAt = null; }
    else if (t.enabled !== false) t.nextRunAt = computeNext(t, Math.max(completedAt, Date.now()));
  }
  save(s);
  emit({ type: 'ran', taskId: id, trigger: 'server', result: { ok: run.status !== 'failed', at: startedAt, output: run.output || '', error: run.error || null } });
  return { ok: true };
}

function setRunGate(fn) { _runGate = typeof fn === 'function' ? fn : null; }
// The automation runner start() was given (linear-agent.js runs Linear assignments through it).
function getRunner() { return _runner || null; }

// Phase 7: the task ran on another machine (the Mac ran a slot of an automation pushed to the Akron
// Server). Move this copy's next slot past it, so a slot computed before (an "every N minutes" slot
// is relative to the last run, so it never matches the other machine's) is not run again here.
function deferNextRun(id, from = Date.now()) {
  const s = load();
  const t = s.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: `Unknown task: ${id}` };
  if (t.enabled === false || (t.cadence || 'once') === 'manual') return { ok: true, nextRunAt: null };
  const next = computeNext(t, Math.max(Number(from) || 0, Date.now()));
  if (next != null && (t.nextRunAt == null || next > t.nextRunAt)) {
    t.nextRunAt = next;
    t.retryAt = null;
    t.retryCount = 0;
    save(s);
  }
  return { ok: true, nextRunAt: t.nextRunAt };
}

async function runNow(id, triggerName = 'manual', extraCtx = {}) {
  const s = load();
  const t = s.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: `Unknown task: ${id}` };
  // A run started by an event (webhook, GitHub poll, file watch) is not a schedule slot and not a click on
  // "Run now": it never runs a paused automation and leaves nextRunAt and the one-time handling alone.
  const fromEvent = Boolean(extraCtx && extraCtx.fromEvent) || triggerName === 'webhook' || triggerName === 'github' || triggerName === 'watch';
  if (fromEvent && t.enabled === false) return { ok: false, disabled: true, error: 'This automation is turned off.' };
  if (_runningTasks.has(id)) return { ok: false, alreadyRunning: true, error: 'This automation is already running.' };
  retryPendingSaves(); // an earlier run whose result could not be saved yet goes on disk first
  const trigger = triggerName || 'manual';
  const res = await fire(t, trigger, extraCtx);
  // The run happened; recording it may fail (tasks file unreadable: ETASKSIO). Then the result is kept and saved on a
  // later tick / run, exactly as runClaimed does: it used to be dropped, so the run never reached the history and a
  // one-time task stayed enabled and ran a second time (hunt 53).
  const pending = { key: `${id}.manual-${res.at}-${Math.random().toString(36).slice(2, 6)}`, taskId: id, trigger, res, task: t, manual: true, fromEvent };
  let saved = false;
  try { saved = persistResult(pending); } catch (e) {
    _ranSlots.set(pending.key, pending);
    console.error('[scheduler] ran ' + id + ' (' + trigger + ') but could not save the result yet: ' + ((e && e.message) || e));
  }
  emit({ type: 'ran', taskId: id, trigger, result: res, saved });
  return { ok: true, result: res, saved };
}

// Splits a watch pattern list on spaces, ; and commas, but not on the commas inside {a,b}.
function splitWatchGlobs(str) {
  const out = [];
  let cur = '';
  let depth = 0;
  for (const ch of String(str || '')) {
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s,;]/.test(ch)) { if (cur) out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// One glob to a RegExp over a "/" separated, lower-case relative path. * and ? stay inside a path segment,
// ** crosses folders ("src/**/*.ts" also matches src/a.ts), {a,b} alternates, [abc] is a class.
function globToRegExp(glob) {
  let re = '';
  let braces = 0;
  const g = String(glob);
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:[^/]+/)*'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { braces++; re += '(?:'; }
    else if (c === '}' && braces > 0) { braces--; re += ')'; }
    else if (c === ',' && braces > 0) re += '|';
    else if (c === '[') {
      const end = g.indexOf(']', i + 2);
      if (end < 0) re += '\\[';
      else { let cls = g.slice(i + 1, end); if (cls[0] === '!') cls = '^' + cls.slice(1); re += '[' + cls.replace(/\\/g, '\\\\') + ']'; i = end; }
    } else re += /[.+^$()|\\\]]/.test(c) ? '\\' + c : c;
  }
  while (braces-- > 0) re += ')';
  try { return new RegExp('^' + re + '$'); } catch (_) { return null; }
}

const WATCH_SKIP_SEGMENT = new Set(['.git', 'node_modules', '.autobot', '.claude']);
function watchPathExcluded(relPath) {
  return String(relPath || '').replace(/\\/g, '/').split('/').some((seg) => WATCH_SKIP_SEGMENT.has(seg));
}

function matchesWatchGlob(relPath, globStr) {
  const g = String(globStr || '').trim();
  if (!g) return true;
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const parts = splitWatchGlobs(g.toLowerCase()).map((x) => x.replace(/^\.\//, '')).filter(Boolean);
  if (!parts.length) return true;
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  return parts.some((pat) => {
    if (pat === '*' || pat === '**' || pat === '**/*') return true;
    const hasWild = /[*?[{]/.test(pat);
    if (!hasWild) {
      // A plain name or folder: a file with that name anywhere, or anything inside that folder.
      const p = pat.replace(/\/+$/, '');
      // A bare extension (".js", ".test.ts"), as older tasks were saved: any file ending with it.
      if (/^\.[^/]+$/.test(p)) return base.endsWith(p);
      return norm === p || norm.startsWith(p + '/') || (!p.includes('/') && norm.split('/').includes(p));
    }
    const re = globToRegExp(pat.replace(/^\/+/, ''));
    if (!re) return false;
    // Without a "/" the pattern is about the file name, at any depth ("*.ts" finds src/a/b.ts).
    return pat.includes('/') ? re.test(norm) : re.test(base);
  });
}

let _watchErrLogged = false;
// A watcher without an 'error' listener turns EPERM (a watched subfolder deleted on Windows) or ENOSPC (inotify
// limit on Linux) into an uncaught exception. Close and drop it instead, and say so once.
function guardWatcher(entry, w, taskId) {
  if (!w || typeof w.on !== 'function') return;
  w.on('error', (err) => {
    try { w.close(); } catch (_) {}
    const i = entry.watchers.indexOf(w);
    if (i >= 0) entry.watchers.splice(i, 1);
    if (!_watchErrLogged) {
      _watchErrLogged = true;
      try { console.warn(`[scheduler] file watcher for task ${taskId} stopped: ${(err && (err.code || err.message)) || err}`); } catch (_) {}
    }
  });
}

function syncWatchers() {
  clearAllWatchers();
  if (!_runner) return;
  const s = load();
  for (const t of s.tasks) {
    if (t.enabled === false || !t.cwd || !fs.existsSync(t.cwd)) continue;
    const trgs = Array.isArray(t.triggers) ? t.triggers : [];
    const watchTrg = trgs.find((tr) => tr && tr.type === 'watch');
    if (!watchTrg) continue;
    const entry = { watchers: [], debounceTimer: null };
    const scheduleWatchFire = (rel) => {
      if (_shouldSkipTick && _shouldSkipTick()) return;
      if (_runningTasks.has(t.id)) return;
      if (Date.now() - (_lastEndAt.get(t.id) || 0) < WATCH_SETTLE_MS) return;
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
      entry.debounceTimer = setTimeout(() => {
        entry.debounceTimer = null;
        if (!_runningTasks.has(t.id)) {
          runNow(t.id, 'watch', { watchFile: String(rel || '') }).catch(() => {});
        }
      }, watchTrg.debounceMs || 3500);
      if (entry.debounceTimer.unref) entry.debounceTimer.unref();
    };
    try {
      let realCwd = t.cwd;
      try { realCwd = fs.realpathSync(t.cwd); } catch (_) {}
      const onChange = (base) => (_evt, filename) => {
        // Akron's own bookkeeping (.autobot: mind map, worktrees), .git and node_modules are not changes to react to.
        // Checked before anything else, so a node_modules install storm costs almost nothing.
        if (!filename) return;
        const name = String(filename);
        if (watchPathExcluded(name)) return;
        const rel = (base ? base + '/' : '') + name;
        if (watchPathExcluded(rel)) return;
        if (!matchesWatchGlob(rel, watchTrg.watchGlob)) return;
        scheduleWatchFire(rel);
      };
      const add = (w) => { guardWatcher(entry, w, t.id); if (w && w.unref) w.unref(); entry.watchers.push(w); };
      try {
        const change = onChange('');
        // In Rust where it can (macOS), as the workspace watcher: two different users of FSEvents in one process once broke its memory (hunt 58).
        add(require('./native/files').watch({ root: realCwd, any: [...WATCH_SKIP_SEGMENT], ms: 100 }, (list) => {
          for (const [rel, kind] of list.sort((a, b) => a[2] - b[2])) change(kind, rel);
        }) || fs.watch(realCwd, { recursive: true }, change));
      } catch (e) {
        // No recursive watching here (older Linux): one watcher per folder, skipping .git and node_modules.
        const walk = (dir, rel, depth) => {
          if (entry.watchers.length >= 400 || depth > 8) return;
          try { add(fs.watch(dir, onChange(rel))); } catch (_) { return; }
          let names = [];
          try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) {}
          for (const d of names) if (d.isDirectory() && !WATCH_SKIP_SEGMENT.has(d.name)) walk(path.join(dir, d.name), rel ? rel + '/' + d.name : d.name, depth + 1);
        };
        walk(realCwd, '', 0);
      }
    } catch (_) {}
    if (watchTrg.watchGit !== false) {
      const gitHead = path.join(t.cwd, '.git', 'HEAD');
      if (fs.existsSync(gitHead)) {
        try {
          const gw = fs.watch(gitHead, () => scheduleWatchFire('.git/HEAD'));
          guardWatcher(entry, gw, t.id);
          if (gw && gw.unref) gw.unref();
          entry.watchers.push(gw);
        } catch (_) {}
      }
    }
    if (entry.watchers.length) _watchers.set(t.id, entry);
  }
}

const _ranSlots = new Map(); // slot key -> { res, claim, ... } for runs whose result is not saved yet
function slotKey(task, trigger) {
  const slot = trigger === 'retry' ? `retry-${task.retryAt}` : `slot-${task.nextRunAt}`;
  return `${task.id}.${slot}.run${task.runCount || 0}`;
}
// Record a finished run on its task. Throws (task file unreadable) with nothing changed; safe to call again.
function persistResult(p) {
  const { res, task } = p;
  if (p.claim && p.claim.lost && res && !res.claimLost) res.claimLost = true; // another process took the slot over while it ran
  const s2 = load();
  const t = s2.tasks.find((x) => x.id === task.id);
  if (t) {
    recordRunOnTask(t, res);
    if (p.manual) {
      // "Run now" or an event run (webhook, GitHub, watch): no retry schedule. A click on "Run now" also settles the
      // task: a one-time task is switched off, a recurring one gets its next slot; an event run leaves both alone.
      if (!p.fromEvent) {
        t.retryCount = 0;
        t.retryAt = null;
        if (endsAfterRun(t)) { t.enabled = false; t.nextRunAt = null; }
        else if (t.enabled !== false) t.nextRunAt = computeNext(t, res.at);
      }
    } else if (!res.ok && t.retryEnabled !== false && (t.retryCount || 0) < RETRY_BACKOFF_MS.length) {
      const delay = RETRY_BACKOFF_MS[t.retryCount || 0];
      t.retryCount = (t.retryCount || 0) + 1;
      t.retryAt = Date.now() + delay;
      // The missed slot is covered by the retry: left in the past it re-ran the task every 30 s tick
      // instead of waiting 1 / 5 / 15 minutes (hunt, 12 Dec 2026).
      if (t.nextRunAt != null && t.nextRunAt <= Date.now()) t.nextRunAt = t.retryAt;
    } else {
      t.retryCount = 0;
      t.retryAt = null;
      if (endsAfterRun(t)) { t.enabled = false; t.nextRunAt = null; }
      else if (t.enabled !== false) t.nextRunAt = computeNext(t, res.at);
    }
    save(s2);
  }
  return true;
}
function retryPendingSaves() {
  for (const [key, p] of [..._ranSlots]) {
    try {
      persistResult(p);
      _ranSlots.delete(key);
      if (p.claim && p.claim.release) p.claim.release();
    } catch (_) { continue; /* still unreadable: try again next tick */ }
    // The window already reloaded on 'ran' (before this save): tell it the result is on disk now.
    emit({ type: 'ran-saved', taskId: p.taskId, trigger: p.trigger, result: p.res, saved: true });
  }
}

async function runClaimed(task, trigger, key, claim) {
  let pending = null;
  try {
    const res = await fire(task, trigger);
    if (res && res.alreadyRunning) return;
    if (claim.lost && res) {
      res.claimLost = true;
      console.error('[scheduler] ' + task.id + ' ran, but its claim was taken over by another process meanwhile; the result is saved anyway');
    }
    pending = { key, taskId: task.id, trigger, res, claim, task };
    _ranSlots.set(key, pending);
    let saved = false;
    try { saved = persistResult(pending); } catch (e) {
      // The run happened; only recording it failed. It is retried on later ticks and never run again.
      console.error('[scheduler] ran ' + task.id + ' but could not save the result yet: ' + ((e && e.message) || e));
    }
    pending.emitted = true;
    emit({ type: 'ran', taskId: task.id, trigger, result: res, saved });
    if (saved) { _ranSlots.delete(key); pending = null; }
  } finally {
    if (pending) { // result not saved: leave the claim behind as "done" (its heartbeat only runs while we are started)
      if (claim.markDone) claim.markDone();
      if (!_timer && claim.stopHeartbeat) claim.stopHeartbeat();
    }
    else if (claim.release) claim.release();
  }
}

async function tick() {
  if (_busy) return;
  const started = [];
  // The lease moved: no new runs, but a finished run still has to be recorded (and its done-claim released).
  if (_shouldSkipTick && _shouldSkipTick()) { retryPendingSaves(); return; }
  _busy = true;
  try {
    pruneClaims();
    retryPendingSaves();
    const s = load();
    const now = Date.now();
    let changed = false;
    const due = [];
    for (const t of s.tasks) {
      if (t.enabled === false) continue;
      if ((t.cadence || 'once') === 'manual') continue;

      if (t.nextRunAt == null && !t.retryAt) {
        t.nextRunAt = computeNext(t, now);
        if (t.nextRunAt != null) changed = true;
        else {
          const ce = cronErrorFor(t);
          if (ce && t.scheduleError !== ce) { t.scheduleError = ce; changed = true; }
        }
        continue;
      }

      // Pause one-time tasks that were missed by more than 7 days (Claude Desktop rule)
      if ((t.cadence || 'once') === 'once' && t.nextRunAt != null && now - t.nextRunAt > ONCE_LATE_PAUSE_MS && endsAfterRun({ ...t, firedAt: now })) {
        t.enabled = false;
        t.waitingReason = 'too_late';
        t.nextRunAt = null;
        changed = true;
        continue;
      }

      const retryDue = t.retryAt != null && t.retryAt <= now;
      const slotDue = t.nextRunAt != null && t.nextRunAt <= now;
      if (!retryDue && !slotDue) continue;
      // Already running (Run now, or a file change): this slot is covered.
      if (_runningTasks.has(t.id)) continue;

      const trigger = retryDue
        ? 'retry'
        : ((t.nextRunAt != null && now - t.nextRunAt > 120 * 1000) ? 'missed' : 'scheduled');
      due.push({ task: { ...t }, trigger });
    }
    // Save the bookkeeping before any run starts: a run can take minutes, and
    // writing this copy back afterwards would undo whatever the user created,
    // edited or deleted in the meantime.
    if (changed) save(s);

    for (const { task: dueTask, trigger } of due) {
      if (_tickInflight >= MAX_CONCURRENT_RUNS) break; // the rest stay due and start on a later tick, in order
      // Look at the task again: it may have been disabled, edited, removed or started elsewhere since the scan.
      const fresh = load().tasks.find((x) => x.id === dueTask.id);
      if (!fresh || fresh.enabled === false || _runningTasks.has(fresh.id)) continue;
      const nowT = Date.now();
      if (!((fresh.retryAt != null && fresh.retryAt <= nowT) || (fresh.nextRunAt != null && fresh.nextRunAt <= nowT))) continue;
      // Still the lease holder? (sleep/wake or another process may have taken it.)
      if (_shouldSkipTick && _shouldSkipTick()) break;
      const task = { ...fresh };
      const key = slotKey(task, trigger);
      if (_ranSlots.has(key)) continue; // this slot already ran; only its save is pending (retried at the top of each tick)
      const claim = claimSlot(task, trigger);
      if (!claim.ok) continue;
      // Start without awaiting: a 40-minute run must not delay every other due task or later ticks.
      _tickInflight++;
      started.push(runClaimed(task, trigger, key, claim).catch((e) => {
        console.error('[scheduler] run of ' + task.id + ' failed: ' + ((e && e.message) || e));
      }).finally(() => { _tickInflight--; }));
    }
  } finally {
    _busy = false; // claims are taken: later ticks may run while these are still going
  }
  // Settles when this tick's runs finish; the 30 s timer does not await it, so nothing is held up.
  await Promise.all(started);
}

function start(runner, onEvent, startOpts = {}) {
  _runner = runner;
  _onEvent = onEvent || null;
  _resolveFastProvider = (startOpts && typeof startOpts.resolveFastProvider === 'function')
    ? startOpts.resolveFastProvider
    : null;
  _shouldSkipTick = (startOpts && typeof startOpts.shouldSkipTick === 'function')
    ? startOpts.shouldSkipTick
    : null;
  if (_timer) {
    syncWatchers();
    return;
  }
  const s = load();
  let changed = false;
  let hasOverdue = false;
  const now = Date.now();
  for (const t of s.tasks) {
    if (t.enabled === false || t.cadence === 'manual') continue;
    if (t.nextRunAt == null) { t.nextRunAt = computeNext(t, now); changed = true; }
    if (t.nextRunAt != null && t.nextRunAt <= now) hasOverdue = true;
  }
  if (changed) save(s);
  syncWatchers();
  if (hasOverdue) {
    const catchupTimer = setTimeout(() => { tick().catch(() => {}); }, 2500);
    if (catchupTimer.unref) catchupTimer.unref();
  }
  _timer = setInterval(() => { tick().catch(() => {}); }, 30000);
  if (_timer.unref) _timer.unref();
}

function stop() {
  if (_timer) { clearInterval(_timer); _timer = null; }
  _shouldSkipTick = null;
  clearAllWatchers();
  // One last save attempt for every run whose result is still pending, then no claim heartbeat may outlive us: a
  // saved slot's claim is released; an unsaved one stays as a "done" marker whose heartbeat stopped, so it goes
  // stale after CLAIM_STALE_MS and another process may record/run it.
  for (const [key, p] of [..._ranSlots]) {
    let saved = false;
    try { saved = persistResult(p); } catch (_) {}
    if (saved) {
      _ranSlots.delete(key);
      if (p.claim && p.claim.release) p.claim.release();
      emit({ type: 'ran-saved', taskId: p.taskId, trigger: p.trigger, result: p.res, saved: true });
    } else if (p.claim) {
      if (p.claim.markDone) p.claim.markDone();
      if (p.claim.stopHeartbeat) p.claim.stopHeartbeat();
    }
  }
}

  return {
    list, listRuns, create, update, remove, runNow, tick, start, stop, computeNext, describe, formatList, importRun, setRunGate, deferNextRun, getRunner,
    syncWatchers, createCron, createWakeup, mirrorDurable, taskSkillFilePath, AUTONOMOUS_SENTINEL, DURABLE_FILE,
    DATA_DIR, TASKS_FILE, claimSlot, matchesWatchGlob,
  };
}

// Same folder? Separators normalised, and case ignored where the file system is case-insensitive (Windows, macOS).
function samePath(a, b, platform = process.platform) {
  const norm = (p) => {
    let x = path.normalize(String(p || '')).replace(/[\\/]+/g, '/').replace(/\/+$/, '');
    if (platform === 'win32' || platform === 'darwin') x = x.toLowerCase();
    return x;
  };
  return norm(a) === norm(b);
}

/**
 * The folder an unattended run with "use a worktree" works in. Never the real checkout: when the worktree
 * cannot be made or checked, this throws and the run fails with the reason.
 * - an existing folder is reused only when `git worktree list` shows it as a worktree of this repo;
 * - the branch sched/<id> is reused in a fresh worktree, and a unique branch name is used when that is taken.
 */
async function prepareTaskWorktree(task, { git = require('./git'), homeDir, platform = process.platform } = {}) {
  const home = homeDir || process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  const id = (task && task.id) || ('sched-' + Date.now());
  const wtRoot = path.join(home, 'worktrees');
  const real = (p) => { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } };
  const execGit = (args, cwd) => new Promise((resolve) => require('child_process').execFile('git', args, { cwd, timeout: 15000, windowsHide: true }, (err, stdout) => resolve({ ok: !err, out: String(stdout || '') })));
  const wtRe = new RegExp('^' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.wt(\\d+)$');
  const inRoot = (p) => { const d = path.dirname(path.resolve(p)); return samePath(d, wtRoot, platform) || samePath(d, real(wtRoot), platform); };
  const isOwn = (p) => inRoot(p) && (path.basename(p) === id || wtRe.test(path.basename(p)));
  // Forget THIS task's worktrees whose folder is gone. Never `git worktree prune`: it would also drop the admin data of
  // every other missing worktree of the repo (a drive that is merely unmounted right now).
  const first = await git.listWorktrees(task.cwd);
  if (first && first.isRepo) {
    for (const w of first.worktrees || []) {
      if (w.main || !isOwn(w.path) || fs.existsSync(w.path)) continue;
      try {
        if (typeof git.removeWorktree === 'function') await git.removeWorktree(task.cwd, w.path, { skipScripts: true });
        else await execGit(['worktree', 'remove', '--force', w.path], task.cwd);
      } catch (_) {}
    }
  }
  const listed = await git.listWorktrees(task.cwd);
  if (!listed || !listed.isRepo) throw new Error(`This task needs its own worktree but ${task.cwd} is not a git repository. It was not run, to keep your checkout untouched.`);
  const isListed = (list, dir) => (list.worktrees || []).some((w) => !w.main && samePath(real(w.path), real(dir), platform));
  // A listed worktree is reused only when it is clean, on its own sched/ branch (or detached on a commit the source already
  // contains), and holds no commits of its own. A reused one is moved to the current source so runs never work on stale code;
  // one with its own commits or work is kept and the next .wtN is made.
  const resolveStart = async () => {
    const rev = async (ref) => { const r = await execGit(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], task.cwd); return r.ok ? r.out.trim() : ''; };
    return (task && task.sourceBranch ? await rev(String(task.sourceBranch)) : '') || await rev('HEAD');
  };
  const reusable = async (w, expectBranch) => {
    if (!fs.existsSync(w.path)) return false;
    if (w.branch === undefined) return true; // no branch info at all (a fake test listing, not a real git listing)
    const detached = w.branch === '';
    if (!detached && w.branch !== expectBranch && !w.branch.startsWith(expectBranch + '-')) return false;
    const st = await execGit(['status', '--porcelain'], w.path);
    if (!st.ok || st.out.trim()) return false;
    const start = await resolveStart();
    const headR = await execGit(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], w.path);
    const head = headR.ok ? headR.out.trim() : '';
    if (!head) return false;
    if (!start) return !detached; // cannot tell where the source is: a clean branch of ours is kept as it is
    if (head === start) return true;
    const anc = await execGit(['merge-base', '--is-ancestor', head, start], w.path);
    if (!anc.ok) return false; // its own commits (or unrelated history): keep it, use the next .wtN
    const moved = detached ? await execGit(['checkout', '--detach', start], w.path) : await execGit(['merge', '--ff-only', start], w.path);
    return moved.ok;
  };
  // The folder named after the task is reused only when git lists it as a worktree of the CURRENT repo. Otherwise a
  // sibling `<id>.wtN` is used: a suffix that task ids (generated, or `-N` after a name) do not use, so it does not collide
  // with another task. A `<id>.wtN` that git already lists for this repo is reused before a new one is made.
  const primary = path.join(wtRoot, id);
  const primaryEntry = (listed.worktrees || []).find((w) => !w.main && samePath(real(w.path), real(primary), platform));
  if (fs.existsSync(primary) && primaryEntry && await reusable(primaryEntry, 'sched/' + id)) return primary;
  const mine = (listed.worktrees || []).filter((w) => !w.main && inRoot(w.path) && wtRe.test(path.basename(w.path)) && fs.existsSync(w.path))
    .sort((x, y) => Number(path.basename(x.path).match(wtRe)[1]) - Number(path.basename(y.path).match(wtRe)[1]));
  for (const w of mine) if (await reusable(w, 'sched/' + path.basename(w.path))) return w.path;
  // Round 16: worktrees left with unsaved changes are kept (they are the person's work), but a task that leaves one
  // behind every run must not fill the disk with copies of the project: stop at a small number and say where they are.
  const KEPT_MAX = 8;
  const kept = mine.length + (primaryEntry && fs.existsSync(primary) ? 1 : 0);
  if (kept >= KEPT_MAX) throw new Error(`This task already has ${kept} worktrees with unsaved changes or their own commits in ${wtRoot} (${id}, ${id}.wt2 ...). It was not run. Review and remove the ones you no longer need (git worktree remove), then it runs again.`);
  let n = 1, wtDir = primary, suffix = '';
  const nextFree = () => {
    n++;
    while ((fs.existsSync(path.join(wtRoot, `${id}.wt${n}`)) || (listed.worktrees || []).some((w) => path.basename(w.path) === `${id}.wt${n}`)) && n < 200) n++;
    if (n >= 200) throw new Error(`Too many leftover worktree folders for this task in ${wtRoot}. It was not run, to keep your checkout untouched.`);
    suffix = `.wt${n}`;
    wtDir = path.join(wtRoot, id + suffix);
  };
  if (fs.existsSync(primary)) nextFree();
  let last = '';
  const srcOpts = { resetExisting: true, startPoint: (task && task.sourceBranch) || '' };
  for (let attempt = 0; attempt < 6; attempt++) {
    const base = 'sched/' + id + suffix;
    let r = await git.addWorktree(task.cwd, base, wtDir, srcOpts);
    if (r && !r.ok && r.diverged) { nextFree(); continue; } // the old branch holds commits of its own: leave it, use the next .wtN
    if (!(r && r.ok)) r = await git.addWorktree(task.cwd, `${base}-${Date.now().toString(36)}`, wtDir, srcOpts);
    if (r && r.ok && r.path && fs.existsSync(r.path)) {
      const after = await git.listWorktrees(task.cwd);
      if (after && isListed(after, r.path)) return r.path;
      last = 'git did not list the new worktree';
    } else last = String((r && r.error) || 'unknown error').trim().slice(0, 300);
    break;
  }
  throw new Error(`The worktree for this task could not be created (${last}). It was not run, to keep your checkout untouched.`);
}

const defaultScheduler = createScheduler();

module.exports = {
  ...defaultScheduler,
  createScheduler,
  PERMISSION_MODES,
  effectivePermissionMode,
  profileFor,
  prepareTaskWorktree,
  samePath,
};

function formatList(tasks) {
  if (!tasks || !tasks.length) return 'SCHEDULED TASKS:\n(none)';
  return 'SCHEDULED TASKS:\n' + tasks.map((t) => {
    const next = t.nextRunAt ? new Date(t.nextRunAt).toLocaleString() : '—';
    const meta = [t.cwd ? `cwd: ${t.cwd}` : '', t.model ? `model: ${t.model}` : '', t.filePath ? `skill: ${t.filePath}` : ''].filter(Boolean).join(' · ');
    return `- ${t.id} "${t.name}" [${t.schedule}] ${t.enabled === false ? '(disabled)' : 'next: ' + next}${meta ? '\n    ' + meta : ''}\n    prompt: ${String(t.prompt).slice(0, 160)}`;
  }).join('\n');
}
