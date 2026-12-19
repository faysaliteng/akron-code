'use strict';
// Scheduled automations the app pushed to the Akron Server (roadmap Phase 7, part 4): they keep
// running while the Mac is off.
//
// Who runs a slot:
//   - while the app is open it holds a lease here (a heartbeat every 30 s); the server leaves the
//     slots to the Mac;
//   - when the lease is older than 90 s (lid closed, Mac off) the server runs them itself;
//   - either side first claims the slot (task id + scheduled time) here, and only the first claim
//     wins, so a Mac waking up never repeats a slot the server already ran (the scheduler-lock rule,
//     across two machines).
// Runs go through the task runner (full agent loop, the task's permission profile, finish alert),
// and the app reads them back into its own Automations history.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const perms = require('./server-permissions');

const LEASE_MS = 90_000;
const MAX_CLAIMS = 3000;

function createServerSchedules({ dataDir, runner, now = () => Date.now(), leaseMs = LEASE_MS, canRun = () => true, schedulerFactory = null } = {}) {
  if (!dataDir) throw new Error('createServerSchedules needs a dataDir');
  const dir = path.join(dataDir, 'app-schedules');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const leaseFile = path.join(dir, 'lease.json');
  const claimsFile = path.join(dir, 'claims.json');
  const sched = (schedulerFactory || require('./scheduler').createScheduler)({ dataDir: dir, durableFile: path.join(dir, '.durable.json') });

  const readJson = (fp, fb) => { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (_) { return fb; } };
  const writeJson = (fp, v) => {
    const tmp = `${fp}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(v), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, fp);
  };

  function heartbeat({ device = 'desktop' } = {}) {
    const lease = { owner: 'desktop', remote: true, device: String(device).slice(0, 60), heartbeatAt: now() };
    writeJson(leaseFile, lease);
    return { ok: true, lease, leaseMs };
  }
  function release() { try { fs.unlinkSync(leaseFile); } catch (_) {} return { ok: true }; }
  function macActive() {
    const l = readJson(leaseFile, null);
    return Boolean(l && l.heartbeatAt && now() - l.heartbeatAt < leaseMs);
  }

  const slotMinute = (slot) => Math.floor(Number(slot) / 60_000);
  const slotKey = (taskId, slot) => `${taskId}@${slotMinute(slot)}`;
  /**
   * First claim on a slot wins, and a slot is also covered when the other side already ran this
   * task at a later slot: the Mac and the server each compute their own next slot, and an
   * "every N minutes" slot is relative to the last run, so the two never name the same minute. A
   * side that was away comes back with a stale slot; it must not run it again (two runs seconds
   * apart at the hand-over, seen 11 Dec). A missing slot (a manual run) is never claimed.
   */
  function claim(taskId, slot, by) {
    if (!taskId || !Number(slot)) return { ok: true, unclaimed: true };
    const claims = readJson(claimsFile, {});
    const key = slotKey(taskId, slot);
    if (claims[key] && claims[key].by !== by) return { ok: false, by: claims[key].by, at: claims[key].at };
    const prefix = `${taskId}@`;
    const minute = slotMinute(slot);
    for (const [k, c] of Object.entries(claims)) {
      if (!c || c.by === by || !k.startsWith(prefix)) continue;
      if (Number(k.slice(prefix.length)) >= minute) return { ok: false, by: c.by, at: c.at, later: true };
    }
    claims[key] = { by: String(by || 'unknown').slice(0, 20), at: now() };
    const keys = Object.keys(claims);
    if (keys.length > MAX_CLAIMS) {
      keys.sort((a, b) => claims[a].at - claims[b].at);
      for (const k of keys.slice(0, keys.length - MAX_CLAIMS)) delete claims[k];
    }
    writeJson(claimsFile, claims);
    // The Mac runs this slot: the server's own copy moves its next slot on from now, as if it had
    // run it here, so it does not run the same automation again when the Mac goes away.
    if (by !== 'server' && typeof sched.deferNextRun === 'function') {
      try { sched.deferNextRun(taskId, Math.max(Number(slot) || 0, now())); } catch (_) {}
    }
    return { ok: true };
  }

  // Only time-based triggers travel: a folder watch or a webhook belongs to the Mac.
  function cleanTask(t) {
    const triggers = (Array.isArray(t.triggers) ? t.triggers : []).filter((tr) => tr && (tr.type === 'schedule' || !tr.type));
    return {
      taskId: String(t.id || t.taskId || ''),
      name: String(t.name || t.title || 'Automation').slice(0, 120),
      prompt: String(t.prompt || ''),
      cadence: t.cadence,
      cronExpression: t.cronExpression || t.cron || '',
      timeZone: t.timeZone,
      everyMinutes: t.everyMinutes,
      minute: t.minute,
      time: t.time,
      dayOfWeek: t.dayOfWeek,
      fireAt: t.fireAt || t.at || null,
      triggers: triggers.length ? triggers : undefined,
      model: t.serverModel || t.model || '',
      maxSteps: t.maxSteps,
      enabled: t.enabled !== false,
      recurring: t.recurring !== false,
      pushAlert: t.pushAlert !== false,
      durable: false,
      mirrorToWorkspace: false,
      retryEnabled: t.retryEnabled !== false,
      cwd: '',
      serverCwd: String(t.serverCwd || '').slice(0, 300),
      serverPermissions: perms.normalize(require('./scheduler').profileFor(t, { server: true })),
    };
  }

  /** Add or update pushed tasks (same ids as in the app). */
  function upsert(tasks) {
    const out = [];
    const existing = new Map(sched.list().map((t) => [t.id, t]));
    for (const raw of (Array.isArray(tasks) ? tasks : []).slice(0, 100)) {
      const c = cleanTask(raw || {});
      if (!/^[A-Za-z0-9_.-]{1,80}$/.test(c.taskId) || !c.prompt) { out.push({ id: c.taskId, ok: false, error: 'needs an id and a prompt' }); continue; }
      if (existing.has(c.taskId)) {
        const { taskId, ...p } = c;
        const r = sched.update(taskId, p);
        out.push({ id: taskId, ok: r.ok !== false, updated: true, error: r.error });
      } else {
        const r = sched.create(c);
        out.push({ id: r.task ? r.task.id : c.taskId, ok: r.ok !== false, created: true, error: r.error });
      }
    }
    return { ok: out.every((r) => r.ok), results: out };
  }

  function remove(id) { return sched.remove(String(id || ''), { purge: true }); }

  function list() {
    return sched.list().map((t) => ({ id: t.id, name: t.name, schedule: t.schedule, enabled: t.enabled !== false, nextRunAt: t.nextRunAt, lastRunAt: t.lastRunAt, runCount: t.runCount || 0, permissions: t.serverPermissions }));
  }

  /** Server runs finished after `since`, for the app's history. */
  function runs(since = 0) {
    const out = [];
    for (const t of sched.list()) {
      for (const r of t.runs || []) {
        if ((r.completedAt || 0) > Number(since || 0)) out.push({ ...r, taskId: t.id, taskName: t.name });
      }
    }
    out.sort((a, b) => (a.completedAt || 0) - (b.completedAt || 0));
    // Hunt 58: oldest first, at most 200; when more wait, the cursor stops at the last run handed out (never at
    // `now`), so the client's next call picks up the rest instead of silently skipping them.
    const page = out.slice(0, 200);
    const more = out.length > page.length;
    return { runs: page, now: more ? (page[page.length - 1].completedAt || 0) : now(), more };
  }

  async function runTask({ task, trigger }) {
    const done = await runner.runAndWait({
      prompt: task.prompt,
      title: task.name,
      cwd: task.serverCwd || '',
      model: task.model || '',
      permissions: task.serverPermissions,
      maxSteps: task.maxSteps,
      origin: 'schedule',
      scheduleId: task.id,
      notify: task.pushAlert !== false,
    });
    if (!done || done.status !== 'succeeded') {
      throw new Error((done && done.error) || `The run ended: ${(done && done.status) || 'unknown'} (${trigger})`);
    }
    try { runner.ack(done.id); } catch (_) {}
    return { output: (done.result && done.result.text) || '', model: done.result && done.result.model, convId: done.id, toolsCount: done.result && done.result.toolCount };
  }

  function start() {
    sched.setRunGate((task, trigger) => {
      // Only a slot of the schedule is claimed; a manual run is not a slot.
      if (!['scheduled', 'missed', 'retry'].includes(trigger)) return null;
      const r = claim(task.id, task.nextRunAt, 'server');
      return r.ok ? null : { skip: true, reason: 'This slot ran on the Mac.' };
    });
    sched.start(runTask, () => {}, { shouldSkipTick: () => macActive() || !canRun() });
  }
  function stop() { try { sched.stop(); } catch (_) {} }

  return { heartbeat, release, macActive, claim, upsert, remove, list, runs, start, stop, scheduler: sched, runTask };
}

module.exports = { createServerSchedules, LEASE_MS };
