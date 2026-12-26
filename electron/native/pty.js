'use strict';
// Terminals (Rust side: src-tauri/native/src/areas/pty.rs), with the functions of node-pty, which is used where the
// Rust library is not there:
//
//   const pty = require('../native/pty');
//   const t = pty.spawn(file, args, { cols, rows, cwd, env });
//   t.onData((text) => …); t.onExit(({ exitCode, signal }) => …); t.write(d); t.resize(cols, rows); t.kill();
//   t.pause(); t.resume();   // the program waits when nobody takes its output
//
// kill() ends the whole terminal: the program, what it started and what those started; 300 ms after the polite signals
// the rest is killed. It gives false when the program had already ended by itself. kill('SIGINT') sends one signal.
const os = require('os');

const area = () => require('.').area('pty');
// Used where it has been run and compared with the JavaScript way. AKRON_NATIVE_PTY=1 tries it elsewhere (from source).
const TRIED = new Set(['darwin']);
const allowed = () => TRIED.has(process.platform) || (process.env.AKRON_NATIVE_PTY === '1' && process.env.AKRON_IS_PACKAGED !== '1');

const open = new Map(); // Rust's number -> Terminal, from its start until nothing of it is left
let wired = null;
let hold = null; // Node keeps running while a terminal is open, as with any child process
let told = false;

/** Whether terminals come from Rust here. Says once in the log when they do not. */
function rust(instead = 'node-pty') {
  const there = allowed() && area();
  if (!there && !told) {
    told = true;
    console.log(`[terminal] ${allowed() ? 'the Rust library is not in this build' : `the Rust terminals are not yet used on ${process.platform}`}: ${instead} is used`);
  }
  return !!there;
}

function wire(a) {
  if (wired === a) return;
  wired = a;
  a.on('data', ({ id }, bytes) => { const t = open.get(id); if (t) t._data(bytes); });
  a.on('exit', ({ id, code, signal }) => { const t = open.get(id); if (t) t._exit(code, signal); });
  a.on('gone', ({ id }) => {
    const t = open.get(id);
    open.delete(id);
    if (!open.size) { clearInterval(hold); hold = null; }
    if (t) t._gone();
  });
  // Whatever way Node ends by itself: no terminal outlives it. (When it is killed, the system hangs the terminals up.)
  process.once('exit', () => { if (open.size) { try { a.callSync('end_all', { ids: [...open.keys()], force: true, ms: 800 }); } catch (_) {} } });
}

/** One event as node-pty has it: calling it with a listener gives { dispose }. Nothing comes before the turn after spawn. */
function event() {
  const fns = new Set();
  const on = (fn) => { fns.add(fn); return { dispose: () => { fns.delete(fn); } }; };
  on.fire = (v) => { for (const fn of [...fns]) fn(v); };
  return on;
}

class Terminal {
  constructor(a, file, args, o) {
    const env = {};
    for (const [k, v] of Object.entries(o.env || process.env)) if (v != null) env[k] = String(v);
    if (o.name) env.TERM = o.name;
    this.cols = o.cols || 80; this.rows = o.rows || 24;
    this.area = a; this.process = file; this.exited = false; this.paused = false; this.owed = 0; this.due = false;
    this.onData = event(); this.onExit = event();
    this.gone = new Promise((r) => { this._gone = r; }); // after the exit: nothing that it had started is left either
    const { id, pid } = a.callSync('open', { file: String(file), args: (args || []).map(String), env, cwd: o.cwd || os.homedir(), cols: this.cols, rows: this.rows });
    this.id = id; this.pid = pid;
    open.set(id, this);
    if (!hold) hold = setInterval(() => {}, 1 << 30);
  }

  // Bytes are given back after the turn in which they were dealt with, so that ten terminals in full flow leave the
  // main thread its other work. Rust sends no more than 256 KB ahead and never half a character.
  _data(bytes) {
    this.owed += bytes.length;
    this._give();
    this.onData.fire(bytes.toString('utf8'));
  }
  _give() {
    if (this.paused || this.due || !this.owed) return;
    this.due = true;
    setImmediate(() => {
      this.due = false;
      if (this.paused || this.exited) return;
      const n = this.owed; this.owed = 0;
      this.area.callSync('ack', { id: this.id, n });
    });
  }
  _exit(exitCode, signal) { this.exited = true; this.onExit.fire({ exitCode, signal }); }

  write(d) { if (!this.exited) this.area.callSync('write', { id: this.id }, Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8')); }
  resize(cols, rows) {
    if (this.exited) return;
    if (this.area.callSync('resize', { id: this.id, cols: Math.floor(cols), rows: Math.floor(rows) })) { this.cols = cols; this.rows = rows; }
  }
  pause() { this.paused = true; }
  resume() { this.paused = false; this._give(); }
  kill(signal) {
    const n = typeof signal === 'number' ? signal : os.constants.signals[signal];
    if (signal && !['SIGHUP', 'SIGTERM', 'SIGKILL'].includes(signal)) return !!n && this.area.callSync('signal', { id: this.id, signal: n });
    return this.area.callSync('end', { id: this.id, force: signal === 'SIGKILL' });
  }
}

/** Opens a terminal. Throws when the program cannot be started, or when there is neither Rust nor node-pty. */
function spawn(file, args = [], opts = {}) {
  if (!rust()) return require('node-pty').spawn(file, args, opts);
  const a = area();
  wire(a);
  return new Terminal(a, file, args, opts);
}

/** Ends all terminals opened here and waits, at most `ms`; gives how many are left. */
async function endAll({ ms = 1500 } = {}) {
  if (!open.size) return 0;
  const all = [...open.values()];
  const left = await wired.call('end_all', { ids: all.map((t) => t.id), ms });
  if (!left) await Promise.all(all.map((t) => t.gone)); // told by events that are on their way
  return left;
}

module.exports = { spawn, rust, endAll, count: () => open.size };
