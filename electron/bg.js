'use strict';
// Background job registry.
//
// Claude Code can start work that outlives the tool call:
//   Bash  { run_in_background: true }      -> id you poll with TaskOutput / stop with KillShell
//   Agent { run_in_background: true }      -> id you poll with TaskOutput / stop with TaskStop
//   Monitor                                -> id you stop with TaskStop
// One registry keyed by a single id space keeps all three addressable, so
// TaskOutput({task_id}) works for whichever kind the model started.
//
// Everything here is transport-free: it only needs child_process + spawn so it
// loads under plain Node (tests import it directly).

const { spawn } = require('child_process');

const MAX_BUFFER = 2 * 1024 * 1024; // chars kept per job
// Finished jobs stay readable (TaskOutput after the fact) but not forever:
// each can hold MAX_BUFFER of output, so keep only the newest MAX_FINISHED.
const MAX_FINISHED = 64;
const jobs = new Map();
let seq = 0;

function newId(kind) {
  seq += 1;
  return `${kind === 'shell' ? 'shell' : kind === 'monitor' ? 'mon' : 'agent'}_${Date.now().toString(36)}${seq}`;
}

// Re-hunt 41: the run and chat that started a job, so cancelling the run or deleting the chat can stop it
// (a `npm run dev` started in the background used to hold its port until the app quit).
function ownerMeta(owner) {
  const o = owner && typeof owner === 'object' ? owner : {};
  return { ownerRunId: o.runId ? String(o.runId) : '', ownerConvId: o.convId ? String(o.convId) : '' };
}

function create(kind, meta) {
  const job = {
    id: newId(kind),
    kind,                     // 'shell' | 'agent' | 'monitor'
    status: 'running',        // running | completed | failed | stopped
    startedAt: Date.now(),
    endedAt: null,
    output: '',
    result: null,
    error: null,
    meta: meta || {},
    stop: null,
    done: null,               // Promise<void>, always resolves (never rejects)
  };
  jobs.set(job.id, job);
  pruneFinished();
  return job;
}

function pruneFinished(max = MAX_FINISHED) {
  const finished = [...jobs.values()].filter((j) => j.status !== 'running');
  if (finished.length <= max) return 0;
  finished.sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
  const drop = finished.slice(0, finished.length - max);
  for (const j of drop) jobs.delete(j.id);
  return drop.length;
}

function append(job, text) {
  if (!text) return;
  job.output += String(text);
  if (job.output.length > MAX_BUFFER) job.output = job.output.slice(-MAX_BUFFER).replace(/^[\uDC00-\uDFFF]/, '');
}

function finish(job, status, error) {
  if (job.status !== 'running') return;
  job.status = status;
  job.endedAt = Date.now();
  if (error) job.error = String(error && error.message ? error.message : error);
}

function view(job, { full = false } = {}) {
  const elapsed = Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000);
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    elapsedSeconds: elapsed,
    label: job.meta.label || job.meta.description || job.meta.command || '',
    output: full ? job.output : job.output.slice(-20000),
    result: job.result,
    error: job.error,
  };
}

// The env a background command gets by default: the same as the foreground Bash path (bundled Node/npm on PATH).
function baseEnv() {
  try { return require('./tools').bundledNodePathEnv(); } catch (_) { return process.env; }
}

// Hunt 42 fix: the model's `dangerouslyDisableSandbox` reaches the sandbox only when the user's settings allow
// unsandboxed commands (sandbox.allowUnsandboxedCommands); otherwise it is dropped here, whoever started the job.
function sandboxOptOut(flag) {
  if (flag !== true) return false;
  try { return require('./sandbox').unsandboxedAllowed() === true; } catch (_) { return false; }
}

// ── Shell jobs ─────────────────────────────────────────────────────────────
function startShell({ command, cwd, shell = process.platform === 'win32' ? 'powershell.exe' : require('./paths').defaultPosixShell(), env, dangerouslyDisableSandbox, owner } = {}) {
  if (!command) throw new Error('command required');
  const job = create('shell', { command, cwd, ...ownerMeta(owner) });
  let file = shell;
  let args = process.platform === 'win32'
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', String(command)]
    : ['-l', '-c', String(command)];
  try {
    const sandbox = require('./sandbox');
    const wrapped = sandbox.wrapShell(command, { dangerouslyDisableSandbox: sandboxOptOut(dangerouslyDisableSandbox), cwd: cwd || process.cwd() });
    file = wrapped.file; args = wrapped.args;
    if (wrapped.env) env = { ...(env || baseEnv()), ...wrapped.env };
    if (wrapped.note) append(job, `[${wrapped.note}]\n`);
  } catch (e) {
    append(job, `[sandbox] ${e.message}\n`);
    finish(job, 'failed', e);
    job.stop = () => {};
    job.done = Promise.resolve();
    return job;
  }
  const child = spawn(file, args, {
    cwd: cwd || process.cwd(),
    env: env || baseEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  job.stop = (opts) => {
    if (process.platform === 'win32' && child && child.pid) {
      try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); return; } catch (_) {}
    }
    // Kill the whole tree (detached group), not just zsh.
    try { process.kill(-child.pid, 'SIGTERM'); } catch (_) { try { child.kill('SIGTERM'); } catch (__) {} }
    // On quit the app exits before a delayed SIGKILL could fire: kill the group at once.
    if (opts && opts.force) { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} return; }
    setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} }, 3000).unref();
  };
  // setEncoding keeps a multibyte character split across chunks intact (d.toString() mangled it).
  try { child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); } catch (_) {}
  child.stdout.on('data', (d) => append(job, String(d)));
  child.stderr.on('data', (d) => append(job, String(d)));
  child.on('error', (e) => { append(job, `\n[spawn error] ${e.message}`); finish(job, 'failed', e); });
  job.done = new Promise((resolve) => {
    child.on('close', (code, signal) => {
      if (job.status === 'stopped') { resolve(); return; }
      if (code === 0) finish(job, 'completed');
      else finish(job, 'failed', signal ? `killed by ${signal}` : `exit ${code}`);
      resolve();
    });
    child.on('error', () => resolve());
  });
  job.pid = child.pid;
  return job;
}

// ── Agent jobs ─────────────────────────────────────────────────────────────
// `run` is any async function returning the agent's final text. It receives
// an AbortSignal that fires when the job is stopped (TaskStop), plus a helper
// object: run(signal, { signal, isStopped }). Callers may also pass their own
// `controller` (AbortController) and/or an `onStop` callback.
function startAgent({ label, description, model, run, controller, onStop, owner } = {}) {
  const job = create('agent', { label: label || description, description, model, ...ownerMeta(owner) });
  let stopped = false;
  const ac = controller || (typeof AbortController === 'function' ? new AbortController() : null);
  const signal = ac ? ac.signal : undefined;
  job.signal = signal;
  job.stop = () => {
    if (stopped) return;
    stopped = true;
    finish(job, 'stopped');
    try { if (ac && !ac.signal.aborted) ac.abort(new Error('stopped by TaskStop')); } catch (_) {}
    try { if (typeof onStop === 'function') onStop(job); } catch (_) {}
  };
  job.done = (async () => {
    try {
      const out = await Promise.resolve().then(() => (typeof run === 'function' ? run(signal, { signal, isStopped: () => stopped }) : ''));
      if (stopped) return;
      job.result = out == null ? '' : String(out);
      append(job, job.result);
      finish(job, 'completed');
    } catch (e) {
      if (stopped) return;
      finish(job, 'failed', e);
    }
  })();
  return job;
}

// ── Monitor jobs ───────────────────────────────────────────────────────────
// Each stdout line is an event; `onLine` receives them live.
function startMonitor({ command, description, timeoutMs = 300000, persistent = false, cwd, dangerouslyDisableSandbox, onLine, onExit, owner } = {}) {
  const job = create('monitor', { command, description, ...ownerMeta(owner) });
  let monitorEnv = baseEnv();
  let shFile = process.platform === 'win32' ? 'powershell.exe' : require('./paths').defaultPosixShell();
  let shArgs = process.platform === 'win32'
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', String(command)]
    : ['-l', '-c', String(command)];
  try {
    const sandbox = require('./sandbox');
    const wrapped = sandbox.wrapShell(command, { dangerouslyDisableSandbox: sandboxOptOut(dangerouslyDisableSandbox), cwd: cwd || process.cwd() });
    shFile = wrapped.file;
    shArgs = wrapped.args;
    if (wrapped.env) monitorEnv = { ...monitorEnv, ...wrapped.env };
    if (wrapped.note) append(job, `[${wrapped.note}]\n`);
  } catch (e) {
    append(job, `[sandbox] ${e.message}\n`);
    finish(job, 'failed', e);
    job.stop = () => {};
    job.done = Promise.resolve();
    return job;
  }
  const child = spawn(shFile, shArgs, {
    cwd: cwd || process.cwd(),
    env: monitorEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  let timer = null;
  job.stop = (opts) => {
    try {
      if (process.platform !== 'win32' && child.pid) {
        try { process.kill(-child.pid, 'SIGTERM'); } catch (_) {}
        if (opts && opts.force) { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} }
        const tKill = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} }, 1200);
        if (tKill && typeof tKill.unref === 'function') tKill.unref();
      } else if (process.platform === 'win32' && child.pid) {
        // The whole tree, like startShell: child.kill ended only the shell and left its command running.
        try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (_) { child.kill('SIGTERM'); }
      } else {
        child.kill('SIGTERM');
      }
    } catch (_) {}
    if (timer) clearTimeout(timer);
    finish(job, 'stopped');
  };
  let buf = '';
  try { child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); } catch (_) {}
  const feed = (d) => {
    d = String(d);
    append(job, d);
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();
    // A stream with no newline (a progress bar, `yes | tr -d '\\n'`) must not grow this without end:
    // past 64K it is reported as one line (re-hunt 41).
    while (buf.length > 65536) { lines.push(buf.slice(0, 65536)); buf = buf.slice(65536); }
    for (const line of lines) {
      if (!line.trim()) continue;
      try { if (onLine) onLine(line, job); } catch (_) {}
    }
  };
  child.stdout.on('data', feed);
  child.stderr.on('data', feed);
  let exited = false; // the timeout and the close handler both report the end; only the first counts
  const notifyExit = () => { if (exited) return; exited = true; try { if (onExit) onExit(job); } catch (_) {} };
  if (!persistent && timeoutMs > 0) {
    timer = setTimeout(() => { job.stop && job.stop(); notifyExit(); }, Math.min(Number(timeoutMs) || 300000, 3600000));
  }
  job.done = new Promise((resolve) => {
    child.on('close', () => {
      if (timer) clearTimeout(timer);
      // The last line may come without a newline (`printf done`): it is an event too (hunt 61).
      if (buf.trim()) { const line = buf; buf = ''; try { if (onLine) onLine(line, job); } catch (_) {} }
      if (job.status === 'running') finish(job, 'completed');
      notifyExit();
      resolve();
    });
    child.on('error', (e) => { finish(job, 'failed', e); resolve(); });
  });
  return job;
}

// ── Lookup / control ───────────────────────────────────────────────────────
// Hunt 60 r22: pass the calling chat (its convId, or { convId }) and a job another chat started is not found: a
// guessed or listed id from another chat could stop it (KillShell / TaskStop). Jobs with no owner stay reachable;
// no second argument is the app's own lookup (task notices, waiting on a job it started).
function ownerConvOf(owner) {
  if (owner && typeof owner === 'object') return String(owner.convId || '');
  return String(owner || '');
}
function getJob(id, owner) {
  const job = jobs.get(String(id || '')) || null;
  if (!job || owner === undefined) return job;
  const oc = job.meta ? String(job.meta.ownerConvId || '') : '';
  return !oc || oc === ownerConvOf(owner) ? job : null;
}

async function waitFor(id, { block = true, timeout = 30000 } = {}) {
  const job = getJob(id);
  if (!job) return null;
  if (!block) return job;
  const ms = Math.min(Math.max(Number(timeout) || 30000, 0), 600000);
  if (job.status !== 'running') return job;
  let timer = null;
  await Promise.race([
    job.done || Promise.resolve(),
    new Promise((r) => { timer = setTimeout(r, ms); }),
  ]);
  clearTimeout(timer); // a finished job must not leave a timer holding the process for up to 10 min
  return job;
}

function stopJob(id, owner) {
  const job = getJob(id, owner);
  if (!job) return false;
  if (job.stop) { try { job.stop(); } catch (_) {} }
  if (job.status === 'running') finish(job, 'stopped');
  return true;
}

// Stop every running job a chat (convId) or a run (runId) started. Pass a string for a chat id, or
// { convId, runId }: a job matches when every id given matches. Returns the ids stopped.
function stopOwnedBy(owner) {
  const o = typeof owner === 'string' ? { convId: owner } : (owner && typeof owner === 'object' ? owner : {});
  const convId = o.convId ? String(o.convId) : '';
  const runId = o.runId ? String(o.runId) : '';
  if (!convId && !runId) return [];
  const stopped = [];
  for (const job of jobs.values()) {
    if (job.status !== 'running') continue;
    if (convId && job.meta.ownerConvId !== convId) continue;
    if (runId && job.meta.ownerRunId !== runId) continue;
    try { if (job.stop) job.stop(); } catch (_) {}
    if (job.status === 'running') finish(job, 'stopped');
    stopped.push(job.id);
  }
  return stopped;
}

/** All jobs; with an owner ({ convId }) only those that this chat started, and without their output. */
function listJobs(owner) {
  if (owner === undefined) return Array.from(jobs.values()).map((j) => view(j, { full: false }));
  const chat = ownerConvOf(owner);
  return Array.from(jobs.values()).filter((j) => chat && j.meta.ownerConvId === chat).map((j) => { const { output, result, ...v } = view(j); return v; });
}
function reset() { for (const j of jobs.values()) { try { j.stop && j.stop({ force: true }); } catch (_) {} } jobs.clear(); }

module.exports = { startShell, startAgent, startMonitor, getJob, waitFor, stopJob, stopOwnedBy, listJobs, view, reset, pruneFinished, MAX_FINISHED, _create: create, _finish: finish };
