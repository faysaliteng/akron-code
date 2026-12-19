'use strict';
/**
 * One place that knows how to end a child process *and everything it started*,
 * and that makes sure nothing Akron started outlives the app.
 *
 * Why
 * ---
 * `child.kill('SIGTERM')` signals one pid. The CLI agents (claude, codex, agy,
 * gemini), `npx`/`uvx` MCP servers and hook scripts all start their own
 * children (node, python, language servers), and those were left running —
 * reparented to launchd/init — whenever a turn was stopped, timed out or the
 * app quit. Several call sites also used `if (!child.killed) child.kill('SIGKILL')`
 * as the escalation, but `child.killed` turns true as soon as the first signal
 * is *sent*, so the SIGKILL never fired.
 *
 *   killTree(child)   SIGTERM the process group (when the child leads one) and
 *                     every descendant found in the process table, then SIGKILL
 *                     whatever is still alive after `graceMs`. Windows:
 *                     `taskkill /PID <pid> /T /F`.
 *   track(child)      remember a long-lived child until it exits; `reapAll()`
 *                     kills every tracked tree. In the Electron main process
 *                     the first `track()` hooks `before-quit` (SIGTERM) and
 *                     `will-quit` / process `exit` (SIGKILL), so main.js needs
 *                     no extra wiring and nothing is orphaned after quit.
 *
 *   installRejectionLogger()
 *                     main-process `unhandledRejection` logger: appends to
 *                     ~/.autobot/logs/uncaught.log (scrubbed, 0600, size-capped) and never crashes
 *                     the app. Installed when this module loads in Electron
 *                     main (mcp.js / cli-runner.js load it at startup).
 *
 * Pure Node; no Electron import unless it is actually running in Electron.
 */

const { execFileSync, spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const tracked = new Map(); // pid -> { child, label, at }
let quitHooksInstalled = false;

function pidOf(target) {
  if (!target) return 0;
  if (typeof target === 'number') return target > 0 ? target : 0;
  return Number(target.pid) > 0 ? Number(target.pid) : 0;
}

/** True while the process has not exited (ChildProcess state first, then signal 0). */
function isAlive(target) {
  if (target && typeof target === 'object') {
    if (target.exitCode != null || target.signalCode != null) return false;
  }
  const pid = pidOf(target);
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

/** Every descendant pid of `rootPid`, deepest first, from one `ps` snapshot. */
function descendantsOf(rootPid, psImpl) {
  if (IS_WIN || !rootPid) return [];
  let table = '';
  try {
    table = (psImpl || defaultPs)();
  } catch (_) { return []; }
  const kids = new Map();
  for (const line of String(table).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const out = [];
  const seen = new Set([rootPid]);
  const queue = [rootPid];
  while (queue.length) {
    const p = queue.shift();
    for (const c of kids.get(p) || []) {
      if (seen.has(c)) continue;
      seen.add(c);
      out.push(c);
      queue.push(c);
    }
  }
  return out.reverse();
}

function defaultPs() {
  return execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
}

function signalPids(rootPid, pids, sig) {
  // A detached child leads its own group: one signal reaches all of it.
  try { process.kill(-rootPid, sig); } catch (_) {}
  for (const p of pids) { try { process.kill(p, sig); } catch (_) {} }
}

function taskkill(pid, sync) {
  const args = ['/PID', String(pid), '/T', '/F'];
  try {
    if (sync) execFileSync('taskkill', args, { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    else {
      const k = spawn('taskkill', args, { stdio: 'ignore', windowsHide: true });
      k.on('error', () => {});
    }
    return true;
  } catch (_) { return false; }
}

/**
 * End `target` (a ChildProcess or pid) and all of its descendants.
 * @param {object} [opts]
 * @param {string} [opts.signal='SIGTERM'] first signal (POSIX)
 * @param {number} [opts.graceMs=1500] wait before SIGKILL of survivors; 0 = no escalation
 * @param {boolean} [opts.sync=false] Windows: wait for taskkill (used at quit)
 * @param {Function} [opts.ps] test seam: returns `ps -A -o pid=,ppid=` text
 * @returns {number[]} the pids that were signalled
 */
function killTree(target, opts = {}) {
  const pid = pidOf(target);
  if (!pid) return [];
  if (!isAlive(target)) { untrack(target); return []; }
  const signal = opts.signal || 'SIGTERM';
  const graceMs = opts.graceMs == null ? 1500 : Number(opts.graceMs);
  if (IS_WIN) {
    if (!taskkill(pid, !!opts.sync) && target && typeof target.kill === 'function') {
      try { target.kill(); } catch (_) {}
    }
    return [pid];
  }
  // Snapshot descendants before the parent dies: once it is gone they are
  // reparented to pid 1 and the link back to us is lost.
  const kids = descendantsOf(pid, opts.ps);
  const all = [...kids, pid];
  signalPids(pid, all, signal);
  if (signal !== 'SIGKILL' && graceMs > 0) {
    const t = setTimeout(() => {
      if (isAlive(target) || kids.some((k) => isAlive(k))) signalPids(pid, all.filter((p) => p === pid ? isAlive(target) : isAlive(p)), 'SIGKILL');
    }, graceMs);
    if (t && typeof t.unref === 'function') t.unref();
  }
  return all;
}

/** Remember a long-lived child until it exits so quit can reap it. Returns the child. */
function track(child, label = '') {
  const pid = pidOf(child);
  if (!pid || !child || typeof child.once !== 'function') return child;
  tracked.set(pid, { child, label: String(label || ''), at: Date.now() });
  const drop = () => { if (tracked.get(pid) && tracked.get(pid).child === child) tracked.delete(pid); };
  child.once('exit', drop);
  child.once('error', drop);
  installQuitHooks();
  return child;
}

function untrack(child) {
  const pid = pidOf(child);
  if (pid && tracked.has(pid) && (typeof child === 'number' || tracked.get(pid).child === child)) tracked.delete(pid);
}

function list() {
  return [...tracked.entries()].map(([pid, r]) => ({ pid, label: r.label, ageMs: Date.now() - r.at }));
}

/**
 * Kill every tracked tree. `signal: 'SIGKILL'` is the final sweep.
 * @returns {number} how many tracked processes were signalled
 */
function reapAll(opts = {}) {
  let n = 0;
  for (const [pid, r] of [...tracked.entries()]) {
    if (!isAlive(r.child)) { tracked.delete(pid); continue; }
    killTree(r.child, { graceMs: 0, ...opts });
    n++;
    if (opts.signal === 'SIGKILL') tracked.delete(pid);
  }
  return n;
}

/** Electron main only: TERM on before-quit, KILL on will-quit and process exit. */
function installQuitHooks(appArg) {
  if (quitHooksInstalled) return true;
  let app = appArg || null;
  if (!app && process.versions && process.versions.electron && process.type === 'browser') {
    try { app = require('electron').app; } catch (_) { app = null; }
  }
  if (!app || typeof app.on !== 'function') return false;
  quitHooksInstalled = true;
  // A quit the user cancels (a quit-guard listener calls preventDefault) must not stop the children: look after
  // every before-quit listener has run.
  app.on('before-quit', (e) => { setImmediate(() => { if (e && e.defaultPrevented) return; try { reapAll({ signal: 'SIGTERM' }); } catch (_) {} }); });
  app.on('will-quit', () => { try { reapAll({ signal: 'SIGKILL', sync: true }); } catch (_) {} try { require('./cli-runner').sweepMcpConfigs(0); } catch (_) {} }); // the CLIs' MCP configs (tokens) go with the app
  try { setTimeout(() => { try { require('./cli-runner').sweepMcpConfigs(); } catch (_) {} }, 20000).unref(); } catch (_) {} // stale ones from a crash
  process.once('exit', () => { try { reapAll({ signal: 'SIGKILL', sync: true }); } catch (_) {} });
  return true;
}

// ---------------------------------------------------------------------------
// Unhandled promise rejections (main process)
// ---------------------------------------------------------------------------
const REJECTION_LOG_MAX_BYTES = 1024 * 1024;
let rejectionLoggerInstalled = false;

function rejectionLogPath() {
  const home = process.env.AUTOBOT_HOME || require('path').join(require('os').homedir(), '.autobot');
  return require('path').join(home, 'logs', 'uncaught.log');
}

/**
 * Append one scrubbed line to the uncaught-error log: a folder only the user can open (0700), a file only
 * the user can read (0600), never through a symlink, one rotation (.1) at 1 MB. Never throws.
 */
function appendUncaughtLog(text, file = rejectionLogPath()) {
  const fs = require('fs');
  const path = require('path');
  try {
    let line = String(text == null ? '' : text);
    try { line = require('./diagnostics').scrubDiagnosticText(line); } catch (_) { try { line = require('./secret-scrub').scrubSecrets(line); } catch (_) {} }
    line = line.slice(0, 4000);
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dst = fs.lstatSync(dir);
    if (!dst.isDirectory() || dst.isSymbolicLink()) return false;
    let st = null;
    try { st = fs.lstatSync(file); } catch (_) {}
    if (st && (st.isSymbolicLink() || !st.isFile())) return false; // a pre-planted link: write nothing
    if (st && st.size > REJECTION_LOG_MAX_BYTES) {
      try { const old = fs.lstatSync(file + '.1'); if (old.isSymbolicLink()) fs.unlinkSync(file + '.1'); } catch (_) {}
      fs.renameSync(file, file + '.1');
    }
    const c = fs.constants;
    const fd = fs.openSync(file, c.O_WRONLY | c.O_APPEND | c.O_CREAT | (c.O_NOFOLLOW || 0), 0o600);
    try { fs.writeSync(fd, line + (line.endsWith('\n') ? '' : '\n')); } finally { fs.closeSync(fd); }
    return true;
  } catch (_) { return false; }
}

/** Log, never throw: a stray rejection must not take the app down. */
function logRejection(reason, file = rejectionLogPath()) {
  const text = reason && (reason.stack || reason.message) ? (reason.stack || reason.message) : String(reason);
  const line = `[${new Date().toISOString()}] unhandledRejection: ${String(text).slice(0, 4000)}\n`;
  appendUncaughtLog(line, file);
  return line;
}

function installRejectionLogger(proc = process) {
  if (rejectionLoggerInstalled) return false;
  rejectionLoggerInstalled = true;
  proc.on('unhandledRejection', (reason) => { logRejection(reason); });
  return true;
}

if (process.versions && process.versions.electron && process.type === 'browser') {
  installRejectionLogger();
  installQuitHooks();
}

function _resetForTests() {
  tracked.clear();
  quitHooksInstalled = false;
}

module.exports = { killTree, track, untrack, list, reapAll, isAlive, descendantsOf, installQuitHooks, installRejectionLogger, logRejection, appendUncaughtLog, rejectionLogPath, _resetForTests };
