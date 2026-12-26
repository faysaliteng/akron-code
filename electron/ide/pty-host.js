'use strict';
// Persistent terminal host: a small detached Node process that owns the IDE's shells, so
// they keep running when Akron quits and the next start can reattach (scrollback + live).
//
// It runs under plain Node (the bundled runtime, never Electron), started by
// pty-host-client.js with `node pty-host.js --dir <state dir>`, and listens on a private
// socket (a Unix socket in a 0700 folder, or a named pipe on Windows). Every client must
// first send the random token the host wrote to host.json (0600).
//
// Wire format: one JSON object per line. Requests carry `rid` and get `{ rid, ok, ... }`;
// the host also sends `{ ev: 'data' | 'exit', id, ... }` for the client a session is
// attached to. A detached session keeps running and keeps its last output (BUFFER_MAX).
//
// No leaks: a session nobody reattached within its time to live is killed with its whole
// process tree, the host exits once it has no sessions and no clients for IDLE_EXIT_MS,
// and `shutdown` kills everything (used when the user turned persistence off).

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { PY_PTY_HELPER } = require('./pty-python-helper');

const PROTOCOL = 1;
const BUFFER_MAX = 256 * 1024; // characters of output kept per session for a reattach
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // a detached session nobody reattached is ended after 12 h
const IDLE_EXIT_MS = 30 * 1000;
const SWEEP_MS = 60 * 1000;

function socketPathFor(dir, platform = process.platform) {
  const hash = crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 12);
  if (platform === 'win32') return `\\\\.\\pipe\\akron-pty-${hash}`;
  const p = path.join(dir, 'host.sock');
  // Unix socket paths are limited to ~104 bytes (macOS); a long home folder falls back to the temp folder.
  return Buffer.byteLength(p) < 100 ? p : path.join(os.tmpdir(), `akron-pty-${hash}.sock`);
}

function loadNodePty() {
  try { return require('node-pty'); } catch (_) { return null; }
}

/**
 * The Rust terminals (electron/native/pty.js), or null: then Python or node-pty, as before. An installed Electron app
 * keeps electron/native inside its asar, which this plain Node cannot read; it has no Rust library either.
 */
function loadRustPty() {
  try { const m = require('../native/pty'); return m.rust('Python or node-pty') ? m : null; } catch (_) { return null; }
}
const SOCKET_MAX = 1024 * 1024; // output waiting for a client that does not read; its terminals then wait too

/** Kill a process and everything it started (POSIX: TERM then KILL; Windows: taskkill /T). */
function killTree(pid, { graceMs = 300 } = {}) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 5000 }); } catch (_) {}
    return;
  }
  let pids = [pid];
  try {
    const rows = String(execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 3000 })).trim().split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 2);
    const kids = new Map();
    for (const [p, pp] of rows) { if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(p); }
    for (let i = 0; i < pids.length; i++) for (const k of kids.get(pids[i]) || []) if (!pids.includes(k)) pids.push(k);
  } catch (_) {}
  for (const p of pids.slice().reverse()) { try { process.kill(p, 'SIGTERM'); } catch (_) {} }
  const t = setTimeout(() => { for (const p of pids) { try { process.kill(p, 'SIGKILL'); } catch (_) {} } }, graceMs);
  if (t.unref) t.unref();
}

function startHost({ dir, ttlMs = DEFAULT_TTL_MS, idleExitMs = IDLE_EXIT_MS, sweepMs = SWEEP_MS, exit = (code) => process.exit(code), log = () => {} } = {}) {
  if (!dir) throw new Error('pty-host: --dir is required');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch (_) {}
  const token = crypto.randomBytes(24).toString('hex');
  const sock = socketPathFor(dir);
  const rustPty = loadRustPty();
  const nodePty = process.platform === 'win32' && !rustPty ? loadNodePty() : null;
  log(`terminals come from ${rustPty ? 'Rust' : nodePty ? 'node-pty' : 'Python or a pipe'}`);
  const sessions = new Map(); // id -> session
  const clients = new Set();
  let idleTimer = null;
  let closing = false;

  function send(client, msg) {
    if (!client || client.destroyed) return;
    try { client.write(JSON.stringify(msg) + '\n'); } catch (_) {}
  }

  function scheduleIdleExit() {
    const busy = sessions.size || clients.size || closing;
    if (busy) { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } return; }
    if (idleTimer) return; // already counting down; a sweep must not restart the count
    idleTimer = setTimeout(() => { idleTimer = null; if (!sessions.size && !clients.size) stop(0); }, idleExitMs);
  }

  function record(s, data) {
    s.buffer += data;
    if (s.buffer.length > BUFFER_MAX) {
      let cut = s.buffer.length - BUFFER_MAX;
      const nl = s.buffer.indexOf('\n', cut);
      if (nl >= 0 && nl - cut < 4096) cut = nl + 1; // start the kept part on a fresh line
      s.buffer = s.buffer.slice(cut);
    }
    if (!s.client) return;
    send(s.client, { ev: 'data', id: s.id, data });
    if (s.client.writableLength > SOCKET_MAX && !s.waits.has('socket')) {
      const { client } = s;
      wait(s, 'socket', true);
      client.once('drain', () => wait(s, 'socket', false));
    }
  }

  /** A terminal stands still as long as there is a reason to (its client's socket is full, its window is behind). */
  function wait(s, why, on) {
    if (!s.flow) return;
    const before = s.waits.size;
    if (on) s.waits.add(why); else s.waits.delete(why);
    if (!before !== !s.waits.size) s.flow(!s.waits.size);
  }

  function onExit(s, code) {
    if (s.exited) return;
    s.exited = true;
    sessions.delete(s.id);
    if (s.client) send(s.client, { ev: 'exit', id: s.id, exitCode: code == null ? 0 : code });
    scheduleIdleExit();
  }

  function spawnSession(msg) {
    const id = typeof msg.id === 'string' && /^[\w.-]{1,64}$/.test(msg.id) ? msg.id : `ph-${crypto.randomBytes(6).toString('hex')}`;
    if (sessions.has(id)) throw new Error('A session with this id already runs');
    const cols = Math.max(20, Math.min(400, Number(msg.cols) || 100));
    const rows = Math.max(5, Math.min(200, Number(msg.rows) || 28));
    const cwd = msg.cwd && fs.existsSync(msg.cwd) ? msg.cwd : os.homedir();
    const env = msg.env && typeof msg.env === 'object' ? msg.env : process.env;
    const shellBin = String(msg.shellBin || '');
    const args = Array.isArray(msg.shellArgs) ? msg.shellArgs.map(String) : [];
    if (!shellBin) throw new Error('No shell given');
    const s = { id, cwd, shell: path.basename(shellBin), meta: msg.meta && typeof msg.meta === 'object' ? msg.meta : {}, buffer: '', client: null, createdAt: Date.now(), lastDetachAt: 0, ttlMs: Number(msg.ttlMs) > 0 ? Number(msg.ttlMs) : ttlMs, exited: false, waits: new Set() };
    const usePy = process.platform !== 'win32' && msg.pyBin && fs.existsSync(String(msg.pyBin));
    let t = null;
    if (rustPty) {
      try { t = rustPty.spawn(shellBin, args.length || process.platform === 'win32' ? args : ['-i'], { cols, rows, cwd, env: { ...env, TERM: 'xterm-256color' } }); } catch (err) { log(`Rust could not open a terminal, going on without: ${err.message}`); }
    }
    if (t) {
      s.backend = 'rust-pty';
      s.pid = t.pid;
      t.onData((d) => record(s, d));
      t.onExit(({ exitCode, signal }) => onExit(s, signal ? 128 + signal : exitCode));
      s.write = (d) => t.write(d);
      s.resize = (c, r) => t.resize(Math.max(20, Number(c) || cols), Math.max(5, Number(r) || rows));
      s.flow = (on) => (on ? t.resume() : t.pause());
      s.kill = () => t.kill();
    } else if (usePy) {
      const child = spawn(String(msg.pyBin), ['-u', '-c', PY_PTY_HELPER, shellBin, String(cols), String(rows), ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      s.backend = 'python-pty';
      s.pid = child.pid;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => record(s, d));
      child.stderr.on('data', (d) => record(s, d));
      child.on('close', (code) => onExit(s, code));
      child.on('error', (err) => record(s, `\r\n[Terminal error: ${err.message}]\r\n`));
      // Hunt 57: an EPIPE on stdin (the helper closed its input) is reported in the terminal, never thrown.
      child.stdin.on('error', (err) => record(s, `\r\n[Terminal input error: ${err.message}]\r\n`));
      s.write = (d) => { try { if (child.stdin.writable) child.stdin.write(d); } catch (_) {} };
      s.resize = (c, r) => { try { if (child.stdin.writable) child.stdin.write(`\x1b]777;resize;${Math.max(20, Number(c) || cols)},${Math.max(5, Number(r) || rows)}\x07`); } catch (_) {} };
      s.kill = () => killTree(child.pid);
    } else if (nodePty) {
      const p = nodePty.spawn(shellBin, args, { name: 'xterm-256color', cols, rows, cwd, env, useConpty: process.platform === 'win32' });
      s.backend = 'node-pty';
      s.pid = p.pid;
      p.onData((d) => record(s, d));
      p.onExit((e) => onExit(s, e && typeof e.exitCode === 'number' ? e.exitCode : 0));
      s.write = (d) => { try { p.write(d); } catch (_) {} };
      s.resize = (c, r) => { try { p.resize(Math.max(20, Number(c) || cols), Math.max(5, Number(r) || rows)); } catch (_) {} };
      s.kill = () => { killTree(p.pid); try { p.kill(); } catch (_) {} };
    } else {
      const child = spawn(shellBin, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      s.backend = 'pipe';
      s.pid = child.pid;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => record(s, d));
      child.stderr.on('data', (d) => record(s, d));
      child.on('close', (code) => onExit(s, code));
      child.on('error', (err) => record(s, `\r\n[Terminal error: ${err.message}]\r\n`));
      child.stdin.on('error', (err) => record(s, `\r\n[Terminal input error: ${err.message}]\r\n`));
      s.write = (d) => { try { if (child.stdin.writable) child.stdin.write(d); } catch (_) {} };
      s.resize = () => {};
      s.kill = () => killTree(child.pid);
    }
    sessions.set(id, s);
    return s;
  }

  const info = (s) => ({ id: s.id, pid: s.pid, cwd: s.cwd, shell: s.shell, backend: s.backend, meta: s.meta, attached: !!s.client, createdAt: s.createdAt, lastDetachAt: s.lastDetachAt });

  function detach(s) {
    if (!s.client) return;
    s.client = null;
    for (const why of [...s.waits]) wait(s, why, false); // nobody watches: it goes on, and its last output is kept
    s.lastDetachAt = Date.now();
  }

  function handle(client, msg) {
    const reply = (extra) => send(client, { rid: msg.rid, ok: true, ...extra });
    const fail = (error) => send(client, { rid: msg.rid, ok: false, error });
    if (!client.authed) {
      if (msg.type === 'hello' && typeof msg.token === 'string' && msg.token.length === token.length && crypto.timingSafeEqual(Buffer.from(msg.token), Buffer.from(token))) {
        client.authed = true;
        return reply({ protocol: PROTOCOL, pid: process.pid });
      }
      fail('unauthorized');
      client.destroy();
      return undefined;
    }
    const s = msg.id ? sessions.get(msg.id) : null;
    switch (msg.type) {
      case 'create': {
        try {
          const ns = spawnSession(msg);
          ns.client = client;
          return reply(info(ns));
        } catch (err) { return fail(err.message); }
      }
      case 'attach': {
        if (!s) return fail('No such session');
        if (s.client && s.client !== client) send(s.client, { ev: 'exit', id: s.id, exitCode: 0, takenOver: true });
        for (const why of [...s.waits]) wait(s, why, false); // the reasons were the last client's
        s.client = client;
        if (msg.cols && msg.rows) s.resize(msg.cols, msg.rows);
        return reply({ ...info(s), buffer: s.buffer });
      }
      case 'detach': if (s && s.client === client) detach(s); return reply({});
      case 'write': if (s && s.client === client) s.write(String(msg.data == null ? '' : msg.data)); return undefined;
      case 'resize': if (s && s.client === client) s.resize(msg.cols, msg.rows); return undefined;
      case 'flow': if (s && s.client === client) wait(s, 'window', !msg.on); return undefined;
      case 'setMeta': if (s && msg.meta && typeof msg.meta === 'object') s.meta = { ...s.meta, ...msg.meta }; return reply({});
      case 'kill': if (s) { s.kill(); onExit(s, 0); } return reply({});
      case 'killDetached': {
        let n = 0;
        for (const x of [...sessions.values()]) if (!x.client) { x.kill(); onExit(x, 0); n++; }
        return reply({ killed: n });
      }
      case 'list': return reply({ sessions: [...sessions.values()].map(info) });
      case 'shutdown': reply({}); setImmediate(() => stop(0)); return undefined;
      default: return fail('Unknown request');
    }
  }

  function sweep() {
    const now = Date.now();
    for (const s of [...sessions.values()]) {
      if (!s.client && s.lastDetachAt && now - s.lastDetachAt > s.ttlMs) { log(`ending ${s.id}: detached for ${Math.round((now - s.lastDetachAt) / 60000)} min`); s.kill(); onExit(s, 0); }
    }
    scheduleIdleExit();
  }

  const server = net.createServer((client) => {
    client.setEncoding('utf8');
    client.setMaxListeners(0); // every terminal that waits for it listens once
    clients.add(client);
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    let buf = '';
    client.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 8 * 1024 * 1024) { client.destroy(); return; }
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let msg = null;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg && typeof msg === 'object') handle(client, msg);
      }
    });
    const gone = () => {
      if (!clients.delete(client)) return;
      for (const s of sessions.values()) if (s.client === client) detach(s);
      scheduleIdleExit();
    };
    client.on('close', gone);
    client.on('error', gone);
  });

  const sweeper = setInterval(sweep, sweepMs);
  if (sweeper.unref) sweeper.unref();

  function stop(code) {
    if (closing) return;
    closing = true;
    for (const s of [...sessions.values()]) { try { s.kill(); } catch (_) {} sessions.delete(s.id); }
    for (const c of clients) { try { c.destroy(); } catch (_) {} }
    clearInterval(sweeper);
    if (idleTimer) clearTimeout(idleTimer);
    try { server.close(); } catch (_) {}
    try { const j = JSON.parse(fs.readFileSync(path.join(dir, 'host.json'), 'utf8')); if (j.pid === process.pid) fs.unlinkSync(path.join(dir, 'host.json')); } catch (_) {}
    if (process.platform !== 'win32') { try { fs.unlinkSync(sock); } catch (_) {} }
    // Let the TERM -> KILL of the process trees run before leaving.
    setTimeout(() => exit(code), 400);
  }

  const listen = () => server.listen(sock, () => {
    if (process.platform !== 'win32') { try { fs.chmodSync(sock, 0o600); } catch (_) {} }
    const file = path.join(dir, 'host.json');
    const tmp = file + '.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, socket: sock, token, protocol: PROTOCOL, startedAt: Date.now() }), { mode: 0o600 });
    fs.renameSync(tmp, file);
    scheduleIdleExit();
  });
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && process.platform !== 'win32') {
      // A socket file left by a host that died: remove it once nothing answers on it.
      const probe = net.connect(sock);
      probe.once('connect', () => { probe.destroy(); log('another host is running'); exit(0); });
      probe.once('error', () => { try { fs.unlinkSync(sock); } catch (_) {} listen(); });
      return;
    }
    log(`server error: ${err && err.message}`);
    exit(1);
  });
  listen();

  process.on('SIGTERM', () => stop(0));
  process.on('SIGINT', () => stop(0));
  return { server, sessions, stop, socket: sock, token };
}

function parseArgv(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') out.dir = argv[++i];
    else if (argv[i] === '--ttl-ms') out.ttlMs = Number(argv[++i]) || undefined;
    else if (argv[i] === '--idle-exit-ms') out.idleExitMs = Number(argv[++i]) || undefined;
  }
  return out;
}

if (require.main === module) {
  const opts = parseArgv(process.argv.slice(2));
  const logFile = opts.dir ? path.join(opts.dir, 'host.log') : '';
  const log = (m) => { if (!logFile) return; try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); } catch (_) {} };
  process.on('uncaughtException', (err) => log(`uncaught: ${err && err.stack}`));
  startHost({ ...opts, log });
}

module.exports = { startHost, socketPathFor, parseArgv, killTree, PROTOCOL, BUFFER_MAX };
