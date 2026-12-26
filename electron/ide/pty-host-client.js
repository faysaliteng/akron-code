'use strict';
// The app's side of the persistent terminal host (pty-host.js): starts the host when needed
// (detached, under the bundled Node, so it outlives the app), connects to it with the token
// from host.json, and creates, attaches, detaches and kills sessions.
//
// One connection per app. Closing it (app quit with "keep terminals" on) leaves every session
// running, detached; the next start lists them and reattaches. With the setting off the app
// kills its sessions and tells the host to shut down, so nothing is left behind.

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const { socketPathFor, PROTOCOL } = require('./pty-host');

function defaultDir() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'pty-host');
}

/** pty-host.js on disk: a packaged app runs it from app.asar.unpacked (plain Node cannot read the asar). */
function hostScript() {
  const local = path.join(__dirname, 'pty-host.js');
  const unpacked = local.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  if (unpacked !== local && fs.existsSync(unpacked)) return unpacked;
  return local;
}

function readHostInfo(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'host.json'), 'utf8'));
    return j && j.token && j.socket ? j : null;
  } catch (_) { return null; }
}

class HostConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    this.closed = false;
    this.intentional = false;
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg = null;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (!msg) continue;
        if (msg.rid != null && this.pending.has(msg.rid)) {
          const p = this.pending.get(msg.rid);
          this.pending.delete(msg.rid);
          clearTimeout(p.timer);
          if (msg.ok) p.resolve(msg); else p.reject(new Error(msg.error || 'host error'));
        } else if (msg.ev) {
          this.emit(msg.ev, msg);
        }
      }
    });
    const onClose = () => {
      if (this.closed) return;
      this.closed = true;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('terminal host connection closed')); }
      this.pending.clear();
      this.emit('close', { intentional: this.intentional });
    };
    socket.on('close', onClose);
    socket.on('error', onClose);
  }

  request(type, payload = {}, timeoutMs = 4000) {
    if (this.closed) return Promise.reject(new Error('terminal host connection closed'));
    const rid = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(rid); reject(new Error(`terminal host did not answer "${type}"`)); }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(rid, { resolve, reject, timer });
      try { this.socket.write(JSON.stringify({ ...payload, type, rid }) + '\n'); } catch (err) { clearTimeout(timer); this.pending.delete(rid); reject(err); }
    });
  }

  send(type, payload = {}) {
    if (this.closed) return;
    try { this.socket.write(JSON.stringify({ ...payload, type }) + '\n'); } catch (_) {}
  }

  close() {
    this.intentional = true;
    try { this.socket.end(); } catch (_) {}
    try { this.socket.destroy(); } catch (_) {}
  }
}

function connectTo(info, { timeoutMs = 1500 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(info.socket);
    const t = setTimeout(() => { sock.destroy(); reject(new Error('timeout')); }, timeoutMs);
    sock.once('error', (err) => { clearTimeout(t); reject(err); });
    sock.once('connect', async () => {
      clearTimeout(t);
      const conn = new HostConnection(sock);
      try {
        const hello = await conn.request('hello', { token: info.token }, timeoutMs);
        if (hello.protocol !== PROTOCOL) {
          // Hunt 58: a host from an older (or newer) app cannot be used, and the caller then removes
          // host.json and starts a new host. Without this the old host and every shell it held were
          // left running with no handle to end them. Ask it to shut down (it kills its sessions) and
          // wait for it to drop the connection; if it will not, end its process.
          const gone = new Promise((r) => { if (conn.closed) r(); else conn.once('close', r); });
          let asked = false;
          try { await conn.request('shutdown', {}, timeoutMs); asked = true; } catch (_) {}
          if (asked) await Promise.race([gone, new Promise((r) => { const w = setTimeout(r, timeoutMs); if (w.unref) w.unref(); })]);
          else if (Number.isInteger(hello.pid) && hello.pid > 0 && hello.pid !== process.pid) { try { process.kill(hello.pid, 'SIGTERM'); } catch (_) {} }
          conn.close();
          const err = new Error(`terminal host speaks protocol ${hello.protocol}, this app ${PROTOCOL}`);
          err.code = 'PROTOCOL_MISMATCH';
          reject(err);
          return;
        }
        conn.hostPid = hello.pid;
        resolve(conn);
      } catch (err) { conn.close(); reject(err); }
    });
  });
}

// On Windows the thread that starts a process waits until the virus scanner has read the program, and node.exe is large:
// up to a second in which every window stood still at the first terminal (hunt 65). A short worker thread waits instead.
// The host is detached, so it outlives the worker, and the client finds it through host.json as always.
const START_WORKER = `
const { workerData, parentPort } = require('worker_threads');
const child = require('child_process').spawn(workerData.file, workerData.args, workerData.opts);
child.once('spawn', () => parentPort.postMessage({ pid: child.pid }));
child.once('error', (e) => parentPort.postMessage({ error: String((e && e.message) || e) }));
child.unref();
`;
function spawnInWorker(file, args, opts) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads');
    const w = new Worker(START_WORKER, { eval: true, workerData: { file, args, opts } });
    w.once('message', (m) => (m && m.pid ? resolve(m.pid) : reject(new Error((m && m.error) || 'not started'))));
    w.once('error', reject);
    w.once('exit', () => reject(new Error('not started')));
  });
}

/**
 * A client for one state folder. deps (tests): { dir, nodeBin, spawnImpl, startTimeoutMs, inWorker }.
 */
function createClient(deps = {}) {
  const dir = deps.dir || defaultDir();
  let conn = null;
  let connecting = null;
  const handlers = new Map(); // session id -> { onData, onExit }
  const ev = new EventEmitter();

  function wire(c) {
    c.on('data', (m) => { const h = handlers.get(m.id); if (h && h.onData) h.onData(m.id, m.data); });
    c.on('exit', (m) => { const h = handlers.get(m.id); handlers.delete(m.id); if (h && h.onExit) h.onExit(m.id, m.exitCode == null ? 0 : m.exitCode, { takenOver: !!m.takenOver }); });
    c.on('close', ({ intentional }) => {
      if (conn === c) conn = null;
      if (intentional) return;
      // The host went away (crashed or was killed): its shells went with it.
      for (const [id, h] of [...handlers.entries()]) { handlers.delete(id); try { if (h.onExit) h.onExit(id, 0, { hostLost: true }); } catch (_) {} }
      ev.emit('hostLost');
    });
  }

  async function tryConnect() {
    const info = readHostInfo(dir);
    if (!info) return null;
    try { return await connectTo(info); } catch (_) { return null; }
  }

  async function connect({ start = true } = {}) {
    if (conn && !conn.closed) return conn;
    if (connecting) return connecting;
    connecting = (async () => {
      let c = await tryConnect();
      if (!c && start) {
        const nodeBin = deps.nodeBin || require('../paths').resolveNodeBinary();
        if (!nodeBin) { require('../parts').want('node'); throw new Error('No Node runtime to run the terminal host'); }
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try { fs.unlinkSync(path.join(dir, 'host.json')); } catch (_) {}
        const env = { ...process.env };
        for (const k of Object.keys(env)) if (/^ELECTRON_/.test(k)) delete env[k];
        const args = [hostScript(), '--dir', dir, ...(deps.hostArgs || [])];
        const opts = { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.homedir(), env };
        const inWorker = deps.inWorker !== undefined ? deps.inWorker : (process.platform === 'win32' && !deps.spawnImpl);
        const started = inWorker ? await spawnInWorker(nodeBin, args, opts).catch(() => 0) : 0;
        if (!started) {
          const child = (deps.spawnImpl || spawn)(nodeBin, args, opts);
          try { child.on('error', () => {}); child.unref(); } catch (_) {} // a start that fails shows as "did not start" below
        }
        const until = Date.now() + (deps.startTimeoutMs || 5000);
        while (!c && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 60));
          c = await tryConnect();
        }
        if (!c) throw new Error('The terminal host did not start');
      }
      if (c) { conn = c; wire(c); }
      return c;
    })();
    try { return await connecting; } finally { connecting = null; }
  }

  async function create(opts, h) {
    const c = await connect();
    const r = await c.request('create', opts, 6000);
    handlers.set(r.id, h || {});
    return r;
  }

  async function attach(id, h, size = {}) {
    const c = await connect();
    handlers.set(id, h || {});
    try { return await c.request('attach', { id, ...size }, 6000); } catch (err) { handlers.delete(id); throw err; }
  }

  async function list({ start = false } = {}) {
    const c = await connect({ start });
    if (!c) return [];
    return (await c.request('list')).sessions || [];
  }

  const live = () => (conn && !conn.closed ? conn : null);
  function write(id, data) { const c = live(); if (c) c.send('write', { id, data }); }
  function resize(id, cols, rows) { const c = live(); if (c) c.send('resize', { id, cols, rows }); }
  /** The host stops (starts) reading a terminal whose output the window cannot take. A host from before ignores it. */
  function pause(id) { const c = live(); if (c) c.send('flow', { id, on: false }); }
  function resume(id) { const c = live(); if (c) c.send('flow', { id, on: true }); }
  async function kill(id) { handlers.delete(id); const c = live(); if (c) await c.request('kill', { id }, 2000).catch(() => {}); }
  async function detach(id) { handlers.delete(id); const c = live(); if (c) await c.request('detach', { id }, 2000).catch(() => {}); }
  async function setMeta(id, meta) { const c = live(); if (c) await c.request('setMeta', { id, meta }, 2000).catch(() => {}); }

  /** Kill every session no window is attached to (the user turned persistence off). */
  async function killDetached() {
    const c = await connect({ start: false }).catch(() => null);
    if (!c) return 0;
    try { return (await c.request('killDetached', {}, 3000)).killed || 0; } catch (_) { return 0; }
  }

  /** Leave every session running (detached) and close the connection: app quit with the setting on. */
  function disconnect() {
    handlers.clear();
    const c = conn;
    conn = null;
    if (c) c.close();
  }

  /** End every session and the host itself: app quit with the setting off, or a leftover host. */
  async function shutdown({ timeoutMs = 1500 } = {}) {
    handlers.clear();
    const c = live() || await connect({ start: false }).catch(() => null);
    if (!c) return false;
    try { await c.request('shutdown', {}, timeoutMs); } catch (_) {}
    conn = null;
    c.close();
    return true;
  }

  return { dir, connect, create, attach, list, write, resize, pause, resume, kill, detach, setMeta, killDetached, disconnect, shutdown, isConnected: () => !!live(), events: ev, hostPid: () => (live() ? live().hostPid : null) };
}

let shared = null;
function client() { if (!shared) shared = createClient(); return shared; }

module.exports = { createClient, client, readHostInfo, hostScript, defaultDir, connectTo, spawnInWorker };
