'use strict';
// The sidecar's end of the bridge to the Rust shell (src-tauri/src/bridge.rs): one loopback TCP connection,
// authenticated by the token the shell put in AKRON_BRIDGE, one JSON message per line.
const net = require('net');
const { EventEmitter } = require('events');

const bus = new EventEmitter(); // 'invoke', 'send', 'win', 'page', 'nav', 'app', 'menu', 'tray', 'shortcut'
bus.setMaxListeners(0);
let sock = null;
let queue = [];
let nextId = 1;
const pending = new Map(); // host request id -> { resolve, reject }
let helloInfo = null;

function write(obj) {
  const line = JSON.stringify(obj) + '\n';
  if (sock && !sock.destroyed) sock.write(line); else queue.push(line);
}

/** Asks the shell to do something only it can (a window, a dialog, a menu…). Resolves with its answer. */
let filter = null; // test builds only (drive.js): may answer a request instead of the shell
function host(op, a) {
  const own = filter && filter(op, a);
  if (own) return own;
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    write({ t: 'host', id, op, a: a === undefined ? null : a });
  });
}

/** Fire-and-forget host request; failures are logged once per op. */
const loggedOps = new Set();
const logged = (op) => (e) => {
  if (loggedOps.has(op)) return;
  loggedOps.add(op);
  console.warn(`[tauri-bridge] ${op}: ${e && e.message ? e.message : e}`);
};
function hostQuiet(op, a) { host(op, a).catch(logged(op)); }

/**
 * The same for requests that build on each other (one sign beside the clock, the app's menu). The shell works on every
 * request in a thread of its own, so the name and the menu of a sign could come before the sign and were lost (Windows,
 * 1 Jan 2027): the next one with this `key` is sent when the one before is done.
 */
const turns = new Map();
function hostInTurn(key, op, a) {
  const before = turns.get(key);
  const ask = () => Promise.resolve(module.exports.host(op, a));
  const now = (before ? before.then(ask) : ask()).catch(logged(op));
  turns.set(key, now);
  now.then(() => { if (turns.get(key) === now) turns.delete(key); });
}

/**
 * One area of the shell (src-tauri/src/ops/<name>.rs): `call('op', args)` answers with a promise, `quiet` is the same
 * without an answer, `on('event', fn)` listens. The same shape as electron/native, but always asynchronous.
 */
const areas = new Map();
function area(name) {
  if (!areas.has(name)) {
    const a = new EventEmitter();
    a.setMaxListeners(0);
    a.call = (op, args) => host(`${name}.${op}`, args);
    a.quiet = (op, args) => hostQuiet(`${name}.${op}`, args);
    areas.set(name, a);
  }
  return areas.get(name);
}

function onMessage(m) {
  switch (m.t) {
    case 'hello': helloInfo = m; bus.emit('hello', m); break;
    case 'hostResult': {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.v); else p.reject(new Error(String(m.e || 'host request failed')));
      break;
    }
    case 'area': area(m.a).emit(m.n, m.v); break;
    default: bus.emit(m.t, m);
  }
}

function connect() {
  const spec = String(process.env.AKRON_BRIDGE || '');
  delete process.env.AKRON_BRIDGE; // never inherited by a terminal, a CLI or any other child process
  const i = spec.indexOf(':');
  const port = Number(spec.slice(0, i));
  const token = spec.slice(i + 1);
  if (!port || !/^[0-9a-f]{64}$/.test(token)) return Promise.reject(new Error('AKRON_BRIDGE is missing or malformed (start Akron Code through its Tauri shell)'));
  return new Promise((resolve, reject) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => {
      s.setNoDelay(true);
      s.write(token + '\n');
      sock = s;
      for (const l of queue) s.write(l);
      queue = [];
    });
    let buf = '';
    s.setEncoding('utf8');
    s.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let m;
        try { m = JSON.parse(line); } catch (_) { continue; }
        try { onMessage(m); } catch (e) { console.error('[tauri-bridge] handler failed:', e); }
      }
    });
    s.once('error', (e) => { if (!helloInfo) reject(e); });
    s.on('close', () => { bus.emit('closed'); });
    bus.once('hello', resolve);
  });
}

module.exports = { connect, host, hostQuiet, hostInTurn, area, setFilter: (f) => { const old = filter; filter = f; return old; }, write, bus, hello: () => helloInfo };
