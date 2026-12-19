'use strict';
// ---- CLI turn watchdog -------------------------------------------------------
//
// Decides when a headless CLI turn is hung. The old rule was one flat cap: kill
// the CLI 300 s after launch, whatever it was doing. A CLI running its own agent
// loop (Antigravity, Claude, Codex writing files and running tests) is busy for
// far longer than that, so healthy turns were killed mid-work twice and the reply
// failed; and a CLI that was truly stuck (waiting on a spent allowance) still
// cost the full five minutes before anything else was tried.
//
// Four clocks instead of one:
//   first event  no model output at all since launch          -> stuck, fail over fast
//   idle         no output for a while and no tool running    -> stuck
//   tool idle    a tool is running (npm install, a test run)  -> allow much longer
//   absolute     hard ceiling for one turn
//
// Pure module: time and timers are injectable, so it is unit-tested in plain node.

const DEFAULTS = Object.freeze({
  firstEventMs: 150000,
  idleMs: 240000,
  toolIdleMs: 20 * 60000,
  absoluteMs: 60 * 60000,
});

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// `explicitAbsoluteMs` is a caller's own cap (a planner call, a probe, a test):
// it stays a hard limit, and the softer clocks never exceed it.
// The Antigravity CLI streams little while its model thinks: Gemini 4 Carbon High
// went quiet for over 240 s on a normal coding task (contacts-api, 2 Dec 2026),
// the watchdog called it stuck and the turn failed over to another model. Its
// silence clock is 10 minutes; the others keep 4.
const IDLE_BY_KIND = Object.freeze({ antigravity: 10 * 60000 });

function limitsFor(explicitAbsoluteMs, env, who) {
  const e = env || process.env || {};
  const explicit = num(explicitAbsoluteMs, 0);
  const absoluteMs = explicit || num(e.AKRON_CLI_TIMEOUT_MS, DEFAULTS.absoluteMs);
  const kindIdle = IDLE_BY_KIND[String((who && who.kind) || '')] || DEFAULTS.idleMs;
  return {
    absoluteMs,
    firstEventMs: Math.min(num(e.AKRON_CLI_FIRST_EVENT_MS, DEFAULTS.firstEventMs), absoluteMs),
    idleMs: Math.min(num(e.AKRON_CLI_IDLE_MS, kindIdle), absoluteMs),
    toolIdleMs: Math.min(num(e.AKRON_CLI_TOOL_IDLE_MS, DEFAULTS.toolIdleMs), absoluteMs),
    explicit: Boolean(explicit),
  };
}

function createCliWatchdog(opts) {
  const o = opts || {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const limits = o.limits || limitsFor(o.absoluteMs, o.env, { kind: o.kind });
  const onTimeout = typeof o.onTimeout === 'function' ? o.onTimeout : () => {};
  const startedAt = now();
  let lastAt = startedAt;
  let sawModel = false;
  let fired = false;
  let handle = null;
  const openTools = new Set();

  // null while healthy, else { reason, ms } for the clock that ran out.
  function verdict() {
    const t = now();
    if (t - startedAt >= limits.absoluteMs) return { reason: 'absolute', ms: limits.absoluteMs };
    if (!sawModel) {
      return t - startedAt >= limits.firstEventMs ? { reason: 'first-event', ms: limits.firstEventMs } : null;
    }
    const quiet = t - lastAt;
    if (openTools.size) return quiet >= limits.toolIdleMs ? { reason: 'tool-idle', ms: limits.toolIdleMs } : null;
    return quiet >= limits.idleMs ? { reason: 'idle', ms: limits.idleMs } : null;
  }

  function check() {
    if (fired) return null;
    const v = verdict();
    if (!v) return null;
    fired = true;
    stop();
    try { onTimeout(v); } catch (_) {}
    return v;
  }

  function start() {
    if (handle || fired) return api;
    const every = Math.max(25, Math.min(1000, Math.floor(Math.min(limits.firstEventMs, limits.idleMs, limits.absoluteMs) / 4)));
    handle = (o.setInterval || setInterval)(check, every);
    if (handle && typeof handle.unref === 'function') handle.unref();
    return api;
  }

  function stop() {
    if (handle) { (o.clearInterval || clearInterval)(handle); handle = null; }
  }

  const api = {
    limits,
    start,
    stop,
    check,
    verdict,
    // Bytes on stdout/stderr: the process is alive, but that alone does not prove
    // the model answered (CLIs print start-up lines before the first request).
    raw() { lastAt = now(); },
    // A parsed model event: text, thinking, a tool call or a tool result.
    model() { sawModel = true; lastAt = now(); },
    toolStart(id) { sawModel = true; lastAt = now(); openTools.add(String(id || 'tool')); },
    toolEnd(id) {
      lastAt = now();
      const k = String(id || '');
      if (k && openTools.has(k)) openTools.delete(k);
      else if (openTools.size) openTools.delete(openTools.values().next().value);
    },
    openTools: () => openTools.size,
  };
  return api;
}

function timeoutMessage(kind, v) {
  const s = Math.round((v && v.ms || 0) / 1000);
  const who = `${kind || 'provider'} CLI`;
  if (!v || v.reason === 'absolute') return `${who} timed out after ${s}s`;
  if (v.reason === 'first-event') return `${who} timed out: no answer in ${s}s`;
  if (v.reason === 'tool-idle') return `${who} timed out: a tool ran for ${s}s without output`;
  return `${who} timed out: no output for ${s}s`;
}

module.exports = { IDLE_BY_KIND, DEFAULTS, limitsFor, createCliWatchdog, timeoutMessage };
