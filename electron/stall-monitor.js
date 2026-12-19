'use strict';
// Item 70 (owner, 2 Dec 22:45: the Windows app "is freezing every 1 minute" on a 64 GB Core i9).
// Measure, do not guess: the main process checks its own event loop every half second and logs
// any stall over 200 ms together with what was running (an IPC handler or a timer, named by
// where it was registered). The window reports its long tasks here too (perf:report).
// Everything goes to the debug log (~/.autobot/logs/debug.jsonl, category "perf"), rate-limited.

const path = require('path');

let current = '';            // what the main thread is running now (set around IPC handlers and timers)
let started = false;
const last = new Map();      // key -> last time logged (rate limit)
const counts = new Map();    // key -> stalls since start (shown by summary())

function now() { return Number(process.hrtime.bigint() / 1000000n); }

function record(kind, detail) {
  const key = `${kind}:${detail.during || detail.where || detail.channel || ''}`;
  counts.set(key, (counts.get(key) || 0) + 1);
  const t = Date.now();
  if (t - (last.get(key) || 0) < 5000) return; // at most one line per cause every 5 s
  last.set(key, t);
  try { require('./debug-logger').record('warn', 'perf', kind, detail); } catch (_) {}
}

/** Where a timer was registered: the first stack frame outside this file and node internals. */
function callerSite() { return siteFrom(new Error().stack); }
function siteFrom(stack) {
  const lines = String(stack || '').split('\n').slice(1);
  for (const l of lines) {
    if (l.includes('stall-monitor.js') || /\bnode:/.test(l) || l.includes('(timers.js')) continue;
    const m = /\(?([^()\s]+):(\d+):\d+\)?\s*$/.exec(l);
    if (m) return `${path.basename(m[1])}:${m[2]}`;
  }
  return 'unknown';
}

/** Wrap a callback so its synchronous run time is measured and named. */
function timed(label, fn, thresholdMs) {
  return function wrappedForStallMonitor(...args) {
    const prev = current;
    current = label;
    const t0 = now();
    try { return fn.apply(this, args); } finally {
      const ms = now() - t0;
      current = prev;
      if (ms >= thresholdMs) record(label.startsWith('ipc:') ? 'slow-ipc' : 'slow-timer', { ms, [label.startsWith('ipc:') ? 'channel' : 'where']: label.replace(/^(ipc|timer):/, '') });
    }
  };
}

/**
 * Start once, as early as possible in the main process.
 * @param {{ipcMain?: object, intervalMs?: number, thresholdMs?: number, slowMs?: number}} opts
 */
function start(opts = {}) {
  if (started || process.env.AKRON_STALL_MONITOR === '0') return false;
  started = true;
  const intervalMs = opts.intervalMs || 500;
  // AKRON_STALL_MS / AKRON_STALL_SLOW_MS lower the bars for a diagnosis run (a task that takes
  // 60 ms on a fast Mac can take seconds on a Windows PC with Defender scanning every file).
  const thresholdMs = Number(process.env.AKRON_STALL_MS) || opts.thresholdMs || 200;
  const slowMs = Number(process.env.AKRON_STALL_SLOW_MS) || opts.slowMs || 100;

  // Every setInterval callback is timed and named by where it was set up (they are few).
  const origSetInterval = global.setInterval;
  global.setInterval = function setIntervalWithStallMonitor(fn, ms, ...rest) {
    if (typeof fn !== 'function') return origSetInterval(fn, ms, ...rest);
    return origSetInterval(timed(`timer:${callerSite()}`, fn, slowMs), ms, ...rest);
  };
  keepOwnProps(global.setInterval, origSetInterval);

  // One-shot timers too (start-up work is mostly `setTimeout(fn, n)`): the stack is captured as an
  // Error object (cheap; V8 formats it only if read) and turned into a name only for a slow callback.
  const origSetTimeout = global.setTimeout;
  global.setTimeout = function setTimeoutWithStallMonitor(fn, ms, ...rest) {
    if (typeof fn !== 'function') return origSetTimeout(fn, ms, ...rest);
    const born = new Error();
    return origSetTimeout(function timedTimeout(...args) {
      const prev = current;
      current = 'timeout';
      const t0 = now();
      try { return fn.apply(this, args); } finally {
        const took = now() - t0;
        current = prev;
        if (took >= slowMs) record('slow-timer', { ms: took, where: siteFrom(born.stack) });
      }
    }, ms, ...rest);
  };
  // Hunt 58: util.promisify(setTimeout) reads setTimeout[util.promisify.custom]; the bare wrapper dropped it and
  // promisify threw ERR_INVALID_ARG_TYPE in any dependency that used it. Every own property comes along.
  keepOwnProps(global.setTimeout, origSetTimeout);

  // Every IPC handler's synchronous part is timed and named by its channel.
  const ipc = opts.ipcMain;
  if (ipc && typeof ipc.handle === 'function' && !ipc.__stallMonitored) {
    const origHandle = ipc.handle.bind(ipc);
    ipc.handle = (channel, fn) => origHandle(channel, typeof fn === 'function' ? timed(`ipc:${channel}`, fn, slowMs) : fn);
    const origOn = ipc.on.bind(ipc);
    // Hunt 58: ipc.on hands Electron a wrapper, so removeListener(channel, handler) with the caller's own handler
    // never matched and the listener stayed for good. Each wrapper is remembered per channel and handler, and
    // removeListener / off / removeAllListeners take it back out.
    const wrappers = new Map(); // channel -> Map(handler -> [wrapper, ...])
    ipc.on = (channel, fn) => {
      if (typeof fn !== 'function') return origOn(channel, fn);
      const w = timed(`ipc:${channel}`, fn, slowMs);
      if (!wrappers.has(channel)) wrappers.set(channel, new Map());
      const byFn = wrappers.get(channel);
      if (!byFn.has(fn)) byFn.set(fn, []);
      byFn.get(fn).push(w);
      return origOn(channel, w);
    };
    if (typeof ipc.removeListener === 'function') {
      const origRemove = ipc.removeListener.bind(ipc);
      const remove = (channel, fn) => {
        const byFn = wrappers.get(channel);
        const list = byFn && byFn.get(fn);
        if (list && list.length) {
          const w = list.pop();
          if (!list.length) byFn.delete(fn);
          if (!byFn.size) wrappers.delete(channel);
          return origRemove(channel, w);
        }
        return origRemove(channel, fn);
      };
      ipc.removeListener = remove;
      ipc.off = remove;
    }
    if (typeof ipc.removeAllListeners === 'function') {
      const origRemoveAll = ipc.removeAllListeners.bind(ipc);
      ipc.removeAllListeners = (...a) => {
        if (a.length) wrappers.delete(a[0]); else wrappers.clear();
        return origRemoveAll(...a);
      };
    }
    ipc.__stallMonitored = true;
  }

  // Blocking calls name themselves: starting a process (synchronous in Node; on Windows with
  // Defender it can take hundreds of ms) and the *Sync child_process calls. A stall that used to read
  // "unknown (between named tasks)" (9 Dec, Windows 11: 1-2 s freezes) now names the line that did it.
  watchBlockingCalls(slowMs);

  // The lag probe: a stall shows up as a late tick.
  let expected = now() + intervalMs;
  const probe = origSetInterval(() => {
    const t = now();
    const lag = t - expected;
    expected = t + intervalMs;
    if (lag >= thresholdMs) record('main-stall', { lagMs: lag, during: current || 'unknown (between named tasks)' });
  }, intervalMs);
  if (probe && probe.unref) probe.unref();

  // Long tasks reported by the window (src/utils/stallMonitor.js).
  if (ipc && typeof ipc.on === 'function') {
    ipc.on('perf:report', (_e, r) => {
      if (!r || typeof r !== 'object') return;
      const ms = Math.round(Number(r.ms) || 0);
      if (ms < thresholdMs) return;
      record('window-stall', { ms, kind: String(r.kind || 'longtask').slice(0, 40), where: String(r.where || '').slice(0, 120) });
    });
  }
  return true;
}

/** Copy every own property (util.promisify.custom, __promisify__, name...) from the original onto its wrapper. */
function keepOwnProps(wrapped, orig) {
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(orig)).concat(Object.getOwnPropertySymbols(orig).map((sym) => [sym, Object.getOwnPropertyDescriptor(orig, sym)]))) {
    try { Object.defineProperty(wrapped, k, d); } catch (_) { /* a non-configurable slot (prototype) stays the wrapper's */ }
  }
  return wrapped;
}

const BLOCKING = { child_process: ['spawn', 'execFile', 'exec', 'spawnSync', 'execFileSync', 'execSync'] };
function watchBlockingCalls(slowMs, mods = { child_process: require('child_process') }) {
  for (const [name, fns] of Object.entries(BLOCKING)) {
    const mod = mods[name];
    if (!mod || mod.__stallMonitored) continue;
    for (const fn of fns) {
      const orig = mod[fn];
      if (typeof orig !== 'function') continue;
      const wrapped = function blockingCallWithStallMonitor(...args) {
        const t0 = now();
        try { return orig.apply(this, args); } finally {
          const ms = now() - t0;
          if (ms >= slowMs) record('slow-call', { ms, call: `${fn} ${String(args[0] || '').split(/[\\/]/).pop().slice(0, 40)}`, where: callerSite() });
        }
      };
      // util.promisify(execFile) / (exec) rely on a non-enumerable promisify.custom: keep every own property.
      Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(orig));
      mod[fn] = wrapped;
    }
    mod.__stallMonitored = true;
  }
}

/** Stalls counted since start, most frequent first (for Diagnose & repair and tests). */
function summary() {
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ key, n }));
}

module.exports = { start, summary, _keepOwnProps: keepOwnProps, _timed: timed, _record: record, _callerSite: callerSite, _watchBlockingCalls: watchBlockingCalls };
