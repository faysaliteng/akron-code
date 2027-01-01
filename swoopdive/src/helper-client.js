'use strict';
/**
 * Client for the native macOS helper (native/computer-helper/AkronComputerHelper.swift), shared by Akron's
 * Computer Use and SwoopDive. Part of the SwoopDive package: no Akron import here.
 *
 * One long-lived child process, JSON lines over stdin/stdout, one request in
 * flight at a time (the helper is single-threaded; input must stay ordered), and
 * a timeout per request: a request that times out kills the process and the next
 * call starts a fresh one. After repeated crashes the helper is switched off for
 * the session and electron/computer.js keeps using its JXA path.
 *
 * `tryCall` is what computer.js uses: it returns null whenever the helper cannot
 * answer (missing binary, not macOS, crashed, timed out), so the caller falls back,
 * and throws only a real answer from the helper (e.g. "No control named …").
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const BIN_NAME = 'akron-computer-helper';
// Commands that move the mouse, press keys or raise an app.
const INPUT_CMDS = new Set(['move', 'click', 'down', 'up', 'drag', 'scroll', 'type', 'key', 'paste', 'activate', 'open', 'ax_press', 'ax_node', 'hand']);

class HelperUnavailable extends Error {
  /** `sent`: the request had already reached the helper, so it may have partly run. */
  constructor(msg, { sent = false } = {}) { super(msg); this.name = 'HelperUnavailable'; this.transport = true; this.sent = sent; }
}

/** Where the helper binary lives: env override, the packaged app, a host-named folder, then the repo build. Installed by npm, only the one that came in the package. */
function locateHelper({ env = process.env, resourcesPath = process.resourcesPath, exists = fs.existsSync, helperDir = '', here = path.join(__dirname, '..') } = {}) {
  const override = String(env.AKRON_COMPUTER_HELPER || '').trim();
  if (/^(0|off|false|none|jxa)$/i.test(override)) return null;
  const candidates = [];
  if (override) candidates.push(override);
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'computer-helper', BIN_NAME));
  if (helperDir) candidates.push(path.join(helperDir, BIN_NAME));
  // SwoopDive as a folder of Akron Code. In node_modules the same path would be another package, the one called "build".
  if (path.basename(path.join(here, '..')) !== 'node_modules') candidates.push(path.join(here, '..', 'build', 'computer-helper', BIN_NAME));
  candidates.push(path.join(here, 'build', 'computer-helper', BIN_NAME)); // the package's own: shipped with it, or built in a clone
  return candidates.find((p) => { try { return exists(p); } catch (_) { return false; } }) || null;
}

/** Default per-command timeout: typing scales with the text, a tree walk with its budget. */
function timeoutFor(cmd, args = {}) {
  if (cmd === 'type') return 4000 + String(args.text || '').length * (Number(args.keyDelayMs) || 30) * 1.6 + String(args.text || '').length * 15;
  if (cmd === 'paste') return 20000 + (Number(args.waitMs) || 2500) + (Number(args.restMs) || 0); // it waits for a program that is busy, and the clipboard has to be given back: it is not cut off before
  if (cmd === 'key') return 4000 + Math.min(10000, Number(args.holdMs) || 0);
  if (cmd === 'ax_find' || cmd === 'ax_press') return 5000 + Math.min(15000, Number(args.budgetMs) || 4000);
  if (cmd === 'ax_tree') return 5000 + Math.min(15000, Number(args.budgetMs) || 2500); // SwoopDive: a whole-tree read
  if (cmd === 'diary') return 9000; // it reads for one second at most; all else is a busy computer
  if (cmd === 'ax_node' || cmd === 'hit') return 6000;
  if (cmd === 'drag') return 10000 + Math.min(10000, Number(args.restMs) || 0);
  if (cmd === 'click' || cmd === 'move') return 6000 + Math.min(10000, Number(args.pressMs) || 0);
  if (cmd === 'activate') return 5000 + Math.min(8000, Number(args.waitMs) || 0) * 1.5;
  if (cmd === 'open') return 40000; // starts an app and waits for its window
  if (cmd === 'watch_start') return 14000; // the helper itself gives up after 5 s (window list) + 8 s (first frame)
  return 5000;
}

/** They only look and may take long; nothing is pressed by them. */
const LOOKS = new Set(['ax_tree', 'shapes', 'ocr']);

/**
 * @param {object} [o]
 * @param {string} [o.binPath]   helper binary (default: locateHelper())
 * @param {Function} [o.spawnFn] (bin, args, opts) => ChildProcess; tests pass a fake helper here
 * @param {string} [o.platform]
 * @param {number} [o.restMs]  how long it rests after three answers that came too late
 * @param {number} [o.startMs]   how much longer a request may take that has to start the helper first
 */
function createHelperClient(o = {}) {
  const platform = o.platform || process.platform;
  // The macOS binary by default; SwoopDive's Windows (UIA) and Linux (AT-SPI) helpers speak the same
  // protocol and pass their own `platforms` plus a `spawnFn` that starts the interpreter.
  const platforms = Array.isArray(o.platforms) && o.platforms.length ? o.platforms : ['darwin'];
  const spawnFn = o.spawnFn || spawn;
  const isTestDouble = typeof o.spawnFn === 'function' && !o.spawnFn.real;
  let binPath = o.binPath !== undefined ? o.binPath : undefined;
  let child = null;
  let buf = '';
  /** What a program holds down through this helper (cmd hand): the button, keys. Whoever ends the helper then has to give it the moment to let go of them: killed, it leaves them pressed for good. */
  const full = new Set(); const holding = (cmd, a) => { if (cmd !== 'hand' || !a) return; const k = a.key === undefined ? 'button' : `key ${a.key}`; if (a.do === 'down' || a.do === 'keydown') full.add(k); else if (a.do === 'up' || a.do === 'keyup') full.delete(k); else if (a.do === 'off') full.clear(); };
  /**
   * What is on its way to the helper, by its number. Mostly one thing at a time and in order, but a program that plays (plays.js) has eyes and a hand of its own, and they do not wait while the loop has the list of all
   * controls read, which takes half a second and more: `eyes` and words read `aside` go beside everything, a `hand` beside a look. A look and whatever acts keep their order.
   */
  const lanes = o.lanes !== undefined ? !!o.lanes : platform !== 'linux'; // the Linux one does one thing after the other
  const flying = new Map(); // id → { resolve, reject, timer, cmd, kind }
  const kindOf = (cmd, a) => (cmd === 'shoot_cut' ? 'cut' : cmd === 'shoot' || cmd === 'shoot_end' ? 'shoot' : !lanes ? 'main' : cmd === 'eyes' ? 'eyes' : cmd === 'ocr' && a && a.aside ? 'aside' : cmd === 'hand' ? 'hand' : cmd === 'line' ? 'line' : LOOKS.has(cmd) ? 'look' : 'main');
  const NEXT = { cut: [], shoot: ['shoot'], eyes: ['eyes'], aside: ['aside'], line: ['line'], hand: ['hand', 'main'], look: ['look', 'main'], main: ['hand', 'look', 'main'] }; // none of these before it, sent or waiting
  const queue = [];
  let nextId = 1;
  let failures = [];
  let disabled = false; let disabledAt = 0; let slow = false;
  let lastError = '';
  let info = null;

  function bin() {
    if (binPath === undefined) binPath = locateHelper();
    return binPath;
  }

  /** After three failures in a minute it rests for half a minute, then it is tried again: the app that hung may be fine by now. When it was only too slow, on a busy computer, five seconds are enough. */
  function resting() { if (disabled && Date.now() - disabledAt >= (slow ? Number(o.restMs) || 5000 : 30000)) { disabled = false; failures = []; } return disabled; }
  function available() {
    if (resting() || !platforms.includes(platform)) return false;
    // Unit tests never drive (or read) the real screen through the real helper.
    if (!isTestDouble && process.env.NODE_TEST_CONTEXT && process.env.AKRON_TEST_REAL_INPUT !== '1') return false;
    return !!bin();
  }

  function noteFailure(msg, late = false) {
    slow = late;
    lastError = String(msg || 'helper failed');
    if (process.env.SWOOPDIVE_APP_TEST) console.log(`## helper: ${lastError}`);
    const now = Date.now();
    failures = failures.filter((t) => now - t < 60000).concat(now);
    if (failures.length >= 3) { disabled = true; disabledAt = now; }
  }

  function teardown(reason) {
    const c = child;
    child = null;
    buf = '';
    if (c) {
      try { c.stdin.end(); } catch (_) {}
      if (platform !== 'linux' && full.size) { const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch (_) {} }, 700); if (t.unref) t.unref(); } // its input is over: it lets go and ends by itself
      else if (platform !== 'linux') { try { c.kill('SIGKILL'); } catch (_) {} } else { try { c.kill('SIGTERM'); } catch (_) {} const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch (_) {} }, 700); if (t.unref) t.unref(); } // on X11 a key that is down stays down when its program is killed: it has a moment to let go
    }
    full.clear();
    const left = [...flying.values()]; flying.clear(); for (const f of left) { clearTimeout(f.timer); f.reject(new HelperUnavailable(reason || 'helper stopped', { sent: true })); }
  }

  function start() {
    if (child) return child;
    const b = bin();
    if (!b) throw new HelperUnavailable('helper binary not found');
    let c;
    try {
      c = spawnFn(b, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      noteFailure(e.message);
      throw new HelperUnavailable(`helper did not start: ${e.message}`);
    }
    child = c;
    // An idle helper never keeps the app (or the headless CLI) alive; a request in
    // flight does, through its timeout timer. It exits on its own when stdin closes.
    for (const s of [c, c.stdin, c.stdout, c.stderr]) { try { if (s && typeof s.unref === 'function') s.unref(); } catch (_) {} }
    c.stdout.setEncoding && c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => onData(c, d));
    if (c.stderr) c.stderr.on('data', () => {}); // never let a full stderr pipe block it
    c.stdin.on('error', () => {}); // EPIPE from a dead helper must not crash the app
    c.on('error', (e) => { if (child === c) { noteFailure(e.message); teardown(`helper error: ${e.message}`); pump(); } });
    c.on('exit', (code, sig) => { if (child === c) { noteFailure(`exit ${code}${sig ? ` ${sig}` : ''}`); teardown(`helper exited (${code}${sig ? `, ${sig}` : ''})`); pump(); } });
    return c;
  }

  function onData(c, d) {
    if (c !== child) return;
    buf += String(d);
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      const id = flying.has(msg.id) ? msg.id : msg.id === undefined || msg.id === null ? flying.keys().next().value : undefined; const f = flying.get(id); if (!f) continue; flying.delete(id);
      clearTimeout(f.timer);
      if (f.renew && msg.stopped && ![...flying.values()].some((x) => x.kind === 'shoot')) renew();
      f.resolve(msg);
      pump();
    }
  }

  function pump() {
    if (!queue.length) return;
    if (disabled) { for (const q of queue.splice(0)) q.reject(new HelperUnavailable(`helper disabled after repeated failures (${lastError})`)); return; }
    const before = new Set(); for (const f of flying.values()) before.add(f.kind);
    for (let i = 0; i < queue.length;) { const job = queue[i]; const may = !NEXT[job.kind].some((k) => before.has(k)); before.add(job.kind); if (!may) { i++; continue; } queue.splice(i, 1); if (!sends(job)) return; }
  }
  function sends(job) {
    let c; const extra = child ? 0 : Number(o.startMs) || 0;
    try { c = start(); } catch (e) { job.reject(e); pump(); return false; }
    const id = nextId++;
    flying.set(id, { resolve: job.resolve, reject: job.reject, cmd: job.cmd, args: job.args, kind: job.kind, renew: job.renew, timer: setTimeout(() => {
      noteFailure(`${job.cmd} timed out after ${job.timeoutMs} ms`, true);
      teardown(`helper timed out on ${job.cmd} after ${job.timeoutMs} ms`);
      pump();
    }, job.timeoutMs + extra) });
    try {
      holding(job.cmd, job.args); c.stdin.write(`${JSON.stringify({ ...job.args, id, cmd: job.cmd })}\n`); return true;
    } catch (e) {
      noteFailure(e.message);
      teardown(`helper write failed: ${e.message}`);
      pump(); return false;
    }
  }

  /**
   * A new process in place of this one, between two requests. macOS stops answering the second of two processes of the same
   * app that have recorded the screen, for as long as the other one lives: so a helper goes when its stream has ended.
   */
  function renew() {
    const c = child; child = null; buf = ''; const left = [...flying.values()]; flying.clear(); for (const f of left) { clearTimeout(f.timer); if (f.kind === 'hand') f.reject(new HelperUnavailable('helper renewed', { sent: true })); else f.resolve({ ok: false, code: 'renewed', error: 'the helper was started anew' }); }
    if (c) { try { c.stdin.end(); } catch (_) {} const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch (_) {} }, 1000); if (t.unref) t.unref(); }
    try { start(); } catch (_) {} // ready before it is asked for
  }

  /**
   * A picture or a film for the user (shots.js), by the process that watches the screen: a second one that records it breaks that picture. `onGoing`: the film has its first one.
   */
  async function shoot(a, { onGoing = () => {} } = {}) {
    const r = await request('shoot', a, { timeoutMs: 30000 }); if (!r || !r.ok || !r.going) return r; try { onGoing(); } catch (_) {}
    return request('shoot_end', {}, { timeoutMs: (Number(a.seconds) || 0) * 1000 + 40000 });
  }

  /** Is a click, a drag, a key, a text or a turn of the mouse going on just now? Until it is over nothing else is answered. */
  const holds = () => [...flying.values()].some((f) => /^(?:click|drag|key|turn|type)$/.test(f.cmd));
  /** Ends a long press, a rest, a held key, a text, a long line or turn that is going on: the helper lets go as soon as anything comes in. An empty line is no request. */
  function letGo() { if (child && (holds() || (platform === 'win32' && [...flying.values()].some((f) => f.cmd === 'open')))) { try { child.stdin.write('\n'); return true; } catch (_) {} } return false; }

  /** Raw call: resolves the helper's JSON answer (ok true or false); rejects HelperUnavailable. */
  function request(cmd, args = {}, { timeoutMs, renew: fresh } = {}) {
    if (!available()) return Promise.reject(new HelperUnavailable(disabled ? `helper disabled after repeated failures (${lastError})` : 'helper not available'));
    if (INPUT_CMDS.has(cmd) && !isTestDouble && process.env.NODE_TEST_CONTEXT && process.env.AKRON_TEST_REAL_INPUT !== '1') {
      return Promise.reject(new Error('Real input is blocked under tests (set AKRON_TEST_REAL_INPUT=1 to allow).'));
    }
    return new Promise((resolve, reject) => {
      queue.push({ cmd, args, kind: kindOf(cmd, args), resolve, reject, renew: !!fresh, timeoutMs: Math.max(500, Number(timeoutMs) || timeoutFor(cmd, args)) });
      pump();
    });
  }

  /** Call and unwrap: returns the result, throws the helper's own error (with .code). */
  async function call(cmd, args = {}, opts = {}) {
    const r = await request(cmd, args, opts);
    if (r && r.ok) return r;
    const e = new Error((r && r.error) || `helper ${cmd} failed`);
    e.code = (r && r.code) || 'error'; e.answer = r;
    throw e;
  }

  /** null when the helper cannot answer (caller falls back to JXA); throws the helper's real errors. */
  async function tryCall(cmd, args = {}, opts = {}) {
    if (!available()) return null;
    try {
      return await call(cmd, args, opts);
    } catch (e) {
      if (!(e && e.transport)) throw e;
      // A click or typed text that died half-way must not be sent again through
      // the fallback (that would double it): say so instead. Reads just fall back.
      if (e.sent && INPUT_CMDS.has(cmd)) {
        const err = new Error(`The input helper stopped during "${cmd}" (${e.message}); the action may have run partly. Take a screenshot to check before retrying.`);
        err.code = 'interrupted';
        throw err;
      }
      return null;
    }
  }

  async function ping() {
    const r = await tryCall('ping', {}, { timeoutMs: 4000 });
    if (r) info = { version: r.version, trusted: r.trusted, layout: r.layout };
    return r;
  }

  function status() {
    return { platform, binPath: bin(), available: available(), running: !!child, disabled, lastError, info };
  }

  function stop() { teardown('stopped'); }

  return { available, request, call, tryCall, shoot, ping, status, stop, letGo, holds, _reset: () => { disabled = false; failures = []; lastError = ''; } };
}

let shared = null;
function getHelper() {
  if (!shared) shared = createHelperClient();
  return shared;
}

/** `leaveAsks()`: the user answers the questions of the computer itself (a setting, off unless they say so). It goes with every request, so a helper that was started anew knows it too. */
function withAsks(h, leaveAsks) { return leaveAsks ? Object.create(h, { call: { value: (cmd, args = {}, o) => h.call(cmd, leaveAsks() === true ? { ...args, leave: true } : args, o) } }) : h; }

module.exports = { createHelperClient, withAsks, getHelper, locateHelper, timeoutFor, HelperUnavailable, INPUT_CMDS, BIN_NAME };
