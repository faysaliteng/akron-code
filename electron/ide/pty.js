'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { StringDecoder } = require('string_decoder');
const shellIntegration = require('./shell-integration');

const sessions = new Map(); // id -> { id, backend, write, resize, kill, cwd, shell }
let seq = 1;
let cachedPython3 = undefined;
let workerProc = null;
let workerDead = false;

// The Python that opens the terminal's pty: Akron's own first (it always runs), then
// Homebrew's, then the macOS stub only when it can really run (before the Xcode
// licence is accepted it exits at once and the terminal never started, 3 Dec).
function findPython3() {
  if (cachedPython3 !== undefined) return cachedPython3;
  const paths = require('../paths');
  let bundled = '';
  try { const dir = paths.bundledPythonDir(); if (dir && process.platform !== 'win32') bundled = path.join(dir, 'python3'); } catch (_) {}
  const candidates = [bundled, '/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'].filter(Boolean);
  for (const bin of candidates) {
    try {
      if (!fs.existsSync(bin)) continue;
      if (bin === '/usr/bin/python3' && process.platform === 'darwin' && !paths.appleShimRuns('python3')) continue;
      cachedPython3 = bin;
      return cachedPython3;
    } catch (_) {}
  }
  cachedPython3 = null;
  return null;
}

function resolveWorkerScript() {
  const local = path.join(__dirname, 'pty-worker.js');
  const unpacked = local.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  if (unpacked !== local && fs.existsSync(unpacked)) return unpacked;
  return local;
}

const { PY_PTY_HELPER } = require('./pty-python-helper');

const OUTPUT_FLUSH_MS = 16;
const OUTPUT_MAX_CHUNK = 64 * 1024;
const OUTPUT_MAX_PENDING = 2 * 1024 * 1024;
const OUTPUT_TRUNCATED_MARK = '\r\n[output truncated]\r\n';

/**
 * Coalesces a terminal's output before it is sent to the window (hunt 43): every pty chunk used to be its own
 * webContents.send, so `yes` flooded main and the renderer with thousands of tiny messages. Output per terminal is
 * held for ~16 ms, or sent at once when it reaches 64 KB. A single burst past 2 MB keeps the first 2 MB and adds
 * an "[output truncated]" marker. When the window is gone (isGone() true) output is dropped, never sent elsewhere.
 * send(id, data); returns { push, flush, flushAll, drop }.
 */
function createOutputBatcher({ send, isGone = () => false, intervalMs = OUTPUT_FLUSH_MS, maxChunk = OUTPUT_MAX_CHUNK, maxPending = OUTPUT_MAX_PENDING } = {}) {
  const st = new Map(); // id -> { buf, timer, truncated }
  const get = (id) => { let s = st.get(id); if (!s) { s = { buf: '', timer: null, truncated: false }; st.set(id, s); } return s; };
  const clear = (s) => { if (s.timer) { clearTimeout(s.timer); s.timer = null; } };
  function flush(id) {
    const s = st.get(id);
    if (!s) return;
    clear(s);
    let data = s.buf;
    const trunc = s.truncated;
    s.buf = ''; s.truncated = false;
    st.delete(id);
    if (trunc) data += OUTPUT_TRUNCATED_MARK;
    if (!data) return;
    try { if (isGone()) return; send(id, data); } catch (_) {}
  }
  function push(id, data) {
    if (!data) return;
    if (isGone()) { drop(id); return; }
    const s = get(id);
    if (s.buf.length + data.length > maxPending) {
      const room = Math.max(0, maxPending - s.buf.length);
      if (room) s.buf += data.slice(0, room);
      s.truncated = true;
      flush(id);
      return;
    }
    s.buf += data;
    if (s.buf.length >= maxChunk) { flush(id); return; }
    if (!s.timer) {
      s.timer = setTimeout(() => flush(id), intervalMs);
      if (s.timer.unref) s.timer.unref();
    }
  }
  function drop(id) { const s = st.get(id); if (s) { clear(s); st.delete(id); } }
  function flushAll() { for (const id of [...st.keys()]) flush(id); }
  return { push, flush, flushAll, drop };
}

const FLOW_HIGH = 512 * 1024;
const FLOW_LOW = 256 * 1024;
const FLOW_STALL_MS = 250;
const FLOW_PART_MAX = 8 * 1024 * 1024;

/**
 * Keeps a window from drowning in output: the window tells what it has drawn (ide:ptyAck), and a terminal that is more
 * than FLOW_HIGH characters ahead of that waits until FLOW_LOW are left. set(id, on) lets a terminal wait or go on.
 * No program waits for ever: a window that says nothing for FLOW_STALL_MS (it is hidden and its timers sleep, or its
 * page was exchanged) gets the next part all the same, and each part is twice the one before, so that a long build
 * behind a hidden window is not held up. A page that never reports is sent everything, as before.
 */
function createOutputFlow({ set, high = FLOW_HIGH, low = FLOW_LOW, stallMs = FLOW_STALL_MS } = {}) {
  const st = new Map(); // id -> { ahead, limit, part, reports, timer }; with a timer it waits
  const go = (id, s) => { if (s.timer) { clearTimeout(s.timer); s.timer = null; set(id, true); } };
  const wait = (id, s) => {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { s.limit = s.ahead + s.part; s.part = Math.min(s.part * 2, FLOW_PART_MAX); go(id, s); }, stallMs);
    if (s.timer.unref) s.timer.unref();
  };
  return {
    sent(id, n) {
      let s = st.get(id);
      if (!s) { s = { ahead: 0, limit: high, part: high - low, reports: false, timer: null }; st.set(id, s); }
      s.ahead += n;
      if (s.reports && !s.timer && s.ahead > s.limit) { set(id, false); wait(id, s); }
    },
    drawn(id, n) {
      const s = st.get(id);
      if (!s || !(n > 0)) return;
      s.reports = true;
      s.ahead = Math.max(0, s.ahead - n);
      if (s.ahead <= low) { s.limit = high; s.part = high - low; go(id, s); } else if (s.timer) wait(id, s);
    },
    drop(id) { const s = st.get(id); if (s) { st.delete(id); go(id, s); } },
  };
}

function defaultShell() {
  if (process.platform === 'win32') return process.env.COMSPEC ? 'powershell.exe' : 'powershell.exe';
  return process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : require('../paths').defaultPosixShell();
}

/** Shells installed on this computer, offered as terminal profiles (macOS, Linux, Windows). */
function listShells() {
  const out = [];
  const add = (id, label, bin, args) => { if (bin && fs.existsSync(bin) && !out.some((x) => x.path === bin)) out.push({ id, label, path: bin, args }); };
  if (process.platform === 'win32') {
    const sys = process.env.SystemRoot || 'C:\\Windows';
    add('powershell', 'Windows PowerShell', path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo']);
    for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
      add('pwsh', 'PowerShell 7', path.join(pf, 'PowerShell', '7', 'pwsh.exe'), ['-NoLogo']);
      add('gitbash', 'Git Bash', path.join(pf, 'Git', 'bin', 'bash.exe'), ['--login', '-i']);
    }
    add('cmd', 'Command Prompt', process.env.COMSPEC || path.join(sys, 'System32', 'cmd.exe'), []);
    add('wsl', 'WSL', path.join(sys, 'System32', 'wsl.exe'), []);
  } else {
    const def = defaultShell();
    const name = (b) => path.basename(b);
    add(name(def), name(def) + ' (default)', def, ['-i']);
    for (const b of ['/bin/zsh', '/usr/bin/zsh', '/bin/bash', '/usr/bin/bash', '/opt/homebrew/bin/bash', '/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/usr/bin/fish', '/opt/homebrew/bin/nu', '/bin/sh']) add(name(b), name(b), b, name(b) === 'sh' ? [] : ['-i']);
    for (const b of ['/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh', '/usr/bin/pwsh', '/snap/bin/pwsh']) add('pwsh', 'PowerShell', b, ['-NoLogo']);
  }
  return out;
}

function defaultShellArgs() {
  return process.platform === 'win32' ? ['-NoLogo'] : ['-i'];
}

function startPipeOrPythonSession(id, opts, { cwd, cols, rows, shellBin, shellArgs, env, onData, onExit, pendingWrites, pendingResize }) {
  const pyBin = (!opts.forcePipe && process.platform !== 'win32') ? findPython3() : null;
  const usePy = !!pyBin;
  const args = Array.isArray(shellArgs) && shellArgs.length ? shellArgs : defaultShellArgs();
  const child = usePy
    ? spawn(pyBin, ['-u', '-c', PY_PTY_HELPER, shellBin, String(cols), String(rows), ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(shellBin, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  require('../lifecycle').track(child, 'pty:' + id); // quit sweep SIGKILLs it if the tab's kill did not finish

  const outDec = new StringDecoder('utf8');
  const errDec = new StringDecoder('utf8');
  child.stdout.on('data', (chunk) => {
    const s = outDec.write(chunk);
    if (s) onData(id, s);
  });
  child.stderr.on('data', (chunk) => {
    const s = errDec.write(chunk);
    if (s) onData(id, s);
  });

  let closed = false;
  let killedByApp = false;
  child.on('close', (code) => {
    if (closed) return;
    closed = true;
    const remOut = outDec.end();
    if (remOut) onData(id, remOut);
    const remErr = errDec.end();
    if (remErr) onData(id, remErr);
    sessions.delete(id);
    // The python helper reports the shell's real exit code (128 + n for a signal). A terminal the
    // app itself closed reports 0, like the node-pty and persistent-host kill paths, so a signal
    // from our own kill (143 when the shell dies before the helper's SIGTERM handler runs) never
    // shows the agent terminal as "Failed" or sends a "stopped with an error" notification.
    onExit(id, killedByApp ? 0 : (code == null ? 0 : code));
  });
  child.on('error', (err) => {
    onData(id, `\r\n[Terminal error: ${err.message}]\r\n`);
  });

  const rec = {
    id,
    backend: usePy ? 'python-pty' : 'pipe',
    pid: child.pid || 0, // the python helper (or the shell): the root of what this terminal runs (IdeProcesses)
    cwd,
    shell: path.basename(shellBin),
    write: (d) => {
      try { if (child.stdin.writable) child.stdin.write(d); } catch (_) {}
    },
    resize: (c, r) => {
      if (usePy && child.stdin.writable) {
        try {
          const colsSafe = Math.max(20, Number(c) || cols);
          const rowsSafe = Math.max(5, Number(r) || rows);
          child.stdin.write(`\x1b]777;resize;${colsSafe},${rowsSafe}\x07`);
        } catch (_) {}
      }
    },
    kill: () => {
      // Only a shell the app ends itself reports 0 (see the close handler). One that already
      // exited by itself (its `close` has not fired yet) keeps its real exit code (hunt 53: a
      // failing command's exit 1 was reported as 0 when the tab closed right after it).
      if (child.exitCode == null && child.signalCode == null) killedByApp = true;
      sessions.delete(id);
      // Whole tree: a pipe shell's jobs (`npm run dev`) and the python helper's
      // shell would otherwise outlive the tab. SIGKILL follows after 300ms.
      require('../lifecycle').killTree(child, { graceMs: 300 });
    },
  };
  sessions.set(id, rec);

  if (pendingResize) rec.resize(pendingResize[0], pendingResize[1]);
  if (Array.isArray(pendingWrites) && pendingWrites.length) {
    for (const chunk of pendingWrites) rec.write(chunk);
  }
  return rec;
}

/**
 * A terminal from Rust (electron/native/pty.js): the shell is a child of this process, without a Python helper or a
 * worker between them. Null where the library is not there (the ways below are then used, as before).
 */
function startRustSession(id, { cwd, cols, rows, shellBin, shellArgs, env, onData, onExit }) {
  const nativePty = require('../native/pty');
  if (!nativePty.rust(process.platform === 'win32' ? 'the node-pty worker' : 'the Python helper')) return null;
  let t;
  try {
    t = nativePty.spawn(shellBin, Array.isArray(shellArgs) && shellArgs.length ? shellArgs : defaultShellArgs(), { cwd, cols, rows, env });
  } catch (err) {
    console.warn(`[terminal] Rust could not open it, going on without: ${err.message}`);
    return null;
  }
  let killedByApp = false;
  t.onData((s) => onData(id, s));
  t.onExit(({ exitCode, signal }) => {
    sessions.delete(id);
    onExit(id, killedByApp ? 0 : (signal ? 128 + signal : exitCode)); // as the Python helper reports it
  });
  const rec = {
    id,
    backend: 'rust-pty',
    pid: t.pid,
    cwd,
    shell: path.basename(shellBin),
    write: (d) => t.write(d),
    resize: (c, r) => t.resize(Math.max(20, Number(c) || cols), Math.max(5, Number(r) || rows)),
    pause: () => t.pause(),
    resume: () => t.resume(),
    // The whole terminal with everything in it. False (its own exit code counts) when the shell had already ended.
    kill: () => { if (t.kill()) killedByApp = true; sessions.delete(id); },
  };
  sessions.set(id, rec);
  return rec;
}

const workerCallbacks = new Map(); // id -> { opts, cwd, cols, rows, shellBin, env, onData, onExit, ready, pendingWrites, pendingResize }

function ensureWorker() {
  if (workerProc && !workerProc.killed && workerProc.connected && !workerDead) return workerProc;
  workerDead = false;
  const scriptPath = resolveWorkerScript();

  // Inside Electron (with RunAsNode=false fuse hardened), fork via Electron's utilityProcess.
  // In plain Node tests, spawn Node IPC directly.
  let utilityProcess = null;
  try {
    if (process.versions && process.versions.electron) {
      utilityProcess = require('electron').utilityProcess;
    }
  } catch (_) {}

  let raw = null;
  let wrapper = null;
  if (utilityProcess && typeof utilityProcess.fork === 'function') {
    raw = utilityProcess.fork(scriptPath, [], {
      cwd: os.homedir(),
      serviceName: 'Akron PTY Host',
    });
    wrapper = {
      connected: true,
      killed: false,
      send: (m) => { try { raw.postMessage(m); } catch (_) {} },
      kill: () => { wrapper.killed = true; wrapper.connected = false; try { raw.kill(); } catch (_) {} },
      on: (ev, fn) => raw.on(ev, fn),
      once: (ev, fn) => raw.once(ev, fn),
    };
  } else {
    raw = spawn(process.execPath, [scriptPath], {
      cwd: os.homedir(),
      env: process.env,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    });
    wrapper = raw;
  }

  const child = wrapper;
  workerProc = child;

  child.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const cb = workerCallbacks.get(msg.id);
    if (!cb) return;

    if (msg.type === 'created') {
      if (msg.ok) {
        cb.ready = true;
        const live = sessions.get(msg.id);
        if (live && msg.pid) live.pid = msg.pid;
        if (cb.pendingResize) {
          try { child.send({ type: 'resize', id: msg.id, cols: cb.pendingResize[0], rows: cb.pendingResize[1] }); } catch (_) {}
          cb.pendingResize = null;
        }
        if (cb.pendingWrites.length) {
          for (const data of cb.pendingWrites) {
            try { child.send({ type: 'write', id: msg.id, data }); } catch (_) {}
          }
          cb.pendingWrites.length = 0;
        }
      } else {
        workerCallbacks.delete(msg.id);
        if (sessions.has(msg.id)) {
          startPipeOrPythonSession(msg.id, cb.opts, cb);
        }
      }
      return;
    }

    if (msg.type === 'data') {
      cb.onData(msg.id, msg.data);
      return;
    }

    if (msg.type === 'exit') {
      workerCallbacks.delete(msg.id);
      sessions.delete(msg.id);
      cb.onExit(msg.id, msg.exitCode == null ? 0 : msg.exitCode);
    }
  });

  child.on('exit', () => {
    if (workerProc === child) workerProc = null;
    child.connected = false;
    child.killed = true;
    workerDead = true;
    for (const [id, cb] of [...workerCallbacks.entries()]) {
      workerCallbacks.delete(id);
      if (sessions.has(id) && !cb.ready) {
        startPipeOrPythonSession(id, cb.opts, cb);
      } else if (sessions.has(id)) {
        sessions.delete(id);
        cb.onExit(id, 0);
      }
    }
  });

  if (typeof raw.on === 'function' && utilityProcess === null) {
    raw.on('error', () => {
      if (workerProc === child) workerProc = null;
      workerDead = true;
    });
  }

  try { child.send({ type: 'init' }); } catch (_) {}
  return child;
}

function createRemotePty(id, opts, handlers) {
  const environments = require('../environments');
  const active = environments.getActive();
  const cols = Math.max(20, Math.min(400, Number(opts.cols) || 100));
  const rows = Math.max(5, Math.min(200, Number(opts.rows) || 28));
  const cwd = opts.cwd || active.cwd || '';
  const onData = typeof handlers.onData === 'function' ? handlers.onData : () => {};
  const onExit = typeof handlers.onExit === 'function' ? handlers.onExit : () => {};
  const pendingWrites = [];
  let pendingResize = null;
  let closed = false;

  if (active.kind === 'remote') {
    const WebSocket = require('ws');
    let ws = null;
    try {
      const { wsUrl, token } = environments.getRemoteWsUrl(active.id, { cwd, cols, rows });
      ws = new WebSocket(wsUrl, { headers: { Authorization: 'Bearer ' + token } });
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw || '{}'));
          if (msg.type === 'data' && msg.data) onData(id, msg.data);
          else if (msg.type === 'exit') {
            sessions.delete(id);
            if (!closed) { closed = true; onExit(id, msg.exitCode || 0); }
          }
        } catch (_) {}
      });
      ws.on('open', () => {
        if (pendingResize) {
          try { ws.send(JSON.stringify({ type: 'resize', cols: pendingResize[0], rows: pendingResize[1] })); } catch (_) {}
          pendingResize = null;
        }
        while (pendingWrites.length) {
          try { ws.send(JSON.stringify({ type: 'write', data: pendingWrites.shift() })); } catch (_) {}
        }
      });
      ws.on('error', (err) => {
        onData(id, `\r\n[Remote PTY error: ${err.message}]\r\n`);
      });
      ws.on('close', () => {
        sessions.delete(id);
        if (!closed) { closed = true; onExit(id, 0); }
      });
    } catch (err) {
      // No socket at all (no server URL, a URL without ws://): say so to the caller. The message sent with
      // onData went nowhere (the tab is not listening yet) and the tab stayed open forever (hunt, 12 Dec 2026).
      return { ok: false, error: `Remote terminal failed: ${(err && err.message) || err}` };
    }
    const rec = {
      id,
      backend: 'remote-ws-pty',
      cwd,
      shell: 'remote',
      write: (d) => {
        if (ws && ws.readyState === ws.OPEN) {
          try { ws.send(JSON.stringify({ type: 'write', data: d })); } catch (_) {}
        } else if (ws && pendingWrites.length < 4096) {
          pendingWrites.push(d); // until it connects; bounded, and nothing once the socket is gone
        }
      },
      resize: (c, r) => {
        const cc = Math.max(20, Number(c) || cols);
        const rr = Math.max(5, Number(r) || rows);
        if (ws && ws.readyState === ws.OPEN) {
          try { ws.send(JSON.stringify({ type: 'resize', cols: cc, rows: rr })); } catch (_) {}
        } else {
          pendingResize = [cc, rr];
        }
      },
      kill: () => {
        closed = true;
        sessions.delete(id);
        try { if (ws) ws.close(); } catch (_) {}
      },
    };
    sessions.set(id, rec);
    return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell };
  }

  // SSH Host PTY
  let sshConn = null;
  let sshStream = null;
  environments.openSshShell(active.id, { cwd, cols, rows })
    .then(({ conn, stream }) => {
      if (closed) { try { conn.end(); } catch (_) {} return; }
      sshConn = conn;
      sshStream = stream;
      // A character can be split over two chunks.
      const outDec = new StringDecoder('utf8');
      const errDec = new StringDecoder('utf8');
      stream.on('data', (chunk) => onData(id, outDec.write(chunk)));
      stream.stderr.on('data', (chunk) => onData(id, errDec.write(chunk)));
      stream.on('close', () => {
        sessions.delete(id);
        try { conn.end(); } catch (_) {}
        if (!closed) { closed = true; onExit(id, 0); }
      });
      if (pendingResize) {
        try { stream.setWindow(pendingResize[1], pendingResize[0], 0, 0); } catch (_) {}
        pendingResize = null;
      }
      while (pendingWrites.length) {
        try { stream.write(pendingWrites.shift()); } catch (_) {}
      }
    })
    .catch((err) => {
      onData(id, `\r\n[SSH PTY error: ${err && err.message ? err.message : String(err)}]\r\n`);
      sessions.delete(id);
      if (!closed) { closed = true; onExit(id, 1); }
    });

  const rec = {
    id,
    backend: 'ssh-pty',
    cwd,
    shell: 'ssh',
    write: (d) => {
      if (sshStream) { try { sshStream.write(d); } catch (_) {} }
      else pendingWrites.push(d);
    },
    resize: (c, r) => {
      const cc = Math.max(20, Number(c) || cols);
      const rr = Math.max(5, Number(r) || rows);
      if (sshStream) { try { sshStream.setWindow(rr, cc, 0, 0); } catch (_) {} }
      else pendingResize = [cc, rr];
    },
    kill: () => {
      closed = true;
      sessions.delete(id);
      try { if (sshStream) sshStream.end(); } catch (_) {}
      try { if (sshConn) sshConn.end(); } catch (_) {}
    },
  };
  sessions.set(id, rec);
  return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell };
}

/** { bin, args } for a terminal in the active dev container or WSL distro, else null. */
function execEnvTerminal(opts = {}) {
  if (opts.localOnly || opts.forceFallback) return null;
  try {
    const ex = require('../exec-env').active();
    return ex ? ex.terminalArgv(opts.cwd || '') : null;
  } catch (_) { return null; }
}

function createPty(opts = {}, handlers = {}) {
  // Unguessable: sequential ids let any window poke another window's terminal (ipc.js now also checks ownership).
  const id = `pty-${seq++}-${require('crypto').randomBytes(6).toString('hex')}`;
  if (!opts.localOnly && !opts.forceFallback) {
    try {
      const environments = require('../environments');
      if (environments.isRemoteActive()) {
        return createRemotePty(id, opts, handlers);
      }
    } catch (_) {}
  }
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir();
  const cols = Math.max(20, Math.min(400, Number(opts.cols) || 100));
  const rows = Math.max(5, Math.min(200, Number(opts.rows) || 28));
  // Dev container / WSL active (exec-env.js): the terminal is `docker exec -it …` or `wsl.exe -d …`.
  const wrapped = execEnvTerminal(opts);
  // A terminal profile picks the shell; only shells found on this computer are accepted.
  const profile = !wrapped && opts.shell ? listShells().find((x) => x.path === opts.shell) : null;
  const shellBin = wrapped ? wrapped.bin : (profile ? profile.path : defaultShell());
  // OSC 133 shell integration (zsh/bash/fish/PowerShell): generated scripts in a private temp dir;
  // the user's own rc files are only sourced, never modified. Falls back to plain args otherwise.
  const integration = wrapped
    ? { enabled: false, env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }, args: wrapped.args }
    : shellIntegration.prepareShellIntegration({
      shellBin,
      env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      defaultArgs: profile ? profile.args : defaultShellArgs(),
      opts,
    });
  const env = integration.env;
  const shellArgs = integration.args;
  const onData = typeof handlers.onData === 'function' ? handlers.onData : () => {};
  const onExit = typeof handlers.onExit === 'function' ? handlers.onExit : () => {};

  if (!opts.forceFallback && !opts.forcePipe && !opts.forceWorker) {
    const rec = startRustSession(id, { cwd, cols, rows, shellBin, shellArgs, env, onData, onExit });
    if (rec) return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell, shellIntegration: integration.enabled, siNonce: integration.nonce || '' };
  }

  // POSIX with python3: use native kernel pty.fork() directly so pty.node is never loaded in Electron.
  const pyBin = (!opts.forceFallback && !opts.forcePipe && !opts.forceWorker && process.platform !== 'win32') ? findPython3() : null;
  if (pyBin) {
    const rec = startPipeOrPythonSession(id, opts, { cwd, cols, rows, shellBin, shellArgs, env, onData, onExit });
    return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell, shellIntegration: integration.enabled, siNonce: integration.nonce || '' };
  }

  // Windows ConPTY or POSIX without python3: isolate node-pty in a dedicated child worker process
  // so pty.node's ThreadSafeFunction never runs inside Electron's CrBrowserMain.
  if (!opts.forceFallback && !opts.forcePipe) {
    try {
      const child = ensureWorker();
      const cb = {
        opts,
        cwd,
        cols,
        rows,
        shellBin,
        shellArgs,
        env,
        onData,
        onExit,
        ready: false,
        pendingWrites: [],
        pendingResize: null,
      };
      workerCallbacks.set(id, cb);

      const rec = {
        id,
        backend: 'node-pty-worker',
        cwd,
        shell: path.basename(shellBin),
        write: (d) => {
          const text = String(d == null ? '' : d);
          if (!cb.ready) {
            cb.pendingWrites.push(text);
            return;
          }
          try { if (child.connected) child.send({ type: 'write', id, data: text }); } catch (_) {}
        },
        resize: (c, r) => {
          const colsSafe = Math.max(20, Number(c) || cols);
          const rowsSafe = Math.max(5, Number(r) || rows);
          if (!cb.ready) {
            cb.pendingResize = [colsSafe, rowsSafe];
            return;
          }
          try { if (child.connected) child.send({ type: 'resize', id, cols: colsSafe, rows: rowsSafe }); } catch (_) {}
        },
        kill: () => {
          sessions.delete(id);
          workerCallbacks.delete(id);
          try { if (child.connected) child.send({ type: 'kill', id }); } catch (_) {}
        },
      };
      sessions.set(id, rec);

      child.send({
        type: 'create',
        id,
        shellBin,
        shellArgs,
        cols,
        rows,
        cwd,
        env,
        useConpty: process.platform === 'win32',
      });
      return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell, shellIntegration: integration.enabled, siNonce: integration.nonce || '' };
    } catch (_) {
      workerCallbacks.delete(id);
      sessions.delete(id);
    }
  }

  const rec = startPipeOrPythonSession(id, { ...opts, forcePipe: true }, { cwd, cols, rows, shellBin, shellArgs, env, onData, onExit });
  return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell, shellIntegration: integration.enabled, siNonce: integration.nonce || '' };
}

// ---- Persistent sessions (pty-host.js): shells that survive an app restart ----
// ipc.js sets `enabled` from the "Keep terminals running after quit" setting. Off (or no Node to
// run the host, or a remote environment): terminals are the ordinary in-app ones above.
let persistCfg = { enabled: () => false, client: null };
function configurePersistence(cfg = {}) { persistCfg = { ...persistCfg, ...cfg }; }
function persistenceEnabled() { try { return !!persistCfg.enabled(); } catch (_) { return false; } }
function hostClient() { return persistCfg.client || require('./pty-host-client').client(); }

function persistentRec(r, onData, onExit) {
  const hc = hostClient();
  const rec = {
    id: r.id,
    backend: 'persistent:' + (r.backend || 'pty'),
    persistent: true,
    pid: r.pid || 0,
    cwd: r.cwd,
    shell: r.shell,
    meta: r.meta || {},
    write: (d) => hc.write(r.id, d),
    resize: (c, rr) => hc.resize(r.id, Math.max(20, Number(c) || 100), Math.max(5, Number(rr) || 28)),
    pause: () => { if (hc.pause) hc.pause(r.id); },
    resume: () => { if (hc.resume) hc.resume(r.id); },
    kill: () => { sessions.delete(r.id); hc.kill(r.id).catch(() => {}); },
    detach: () => { sessions.delete(r.id); hc.detach(r.id).catch(() => {}); },
  };
  sessions.set(r.id, rec);
  return rec;
}

function wrapHandlers(handlers) {
  const onData = typeof handlers.onData === 'function' ? handlers.onData : () => {};
  const onExitRaw = typeof handlers.onExit === 'function' ? handlers.onExit : () => {};
  return { onData, onExit: (id, code) => { sessions.delete(id); onExitRaw(id, code); } };
}

async function createPersistentPty(opts, handlers) {
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir();
  const cols = Math.max(20, Math.min(400, Number(opts.cols) || 100));
  const rows = Math.max(5, Math.min(200, Number(opts.rows) || 28));
  const profile = opts.shell ? listShells().find((x) => x.path === opts.shell) : null;
  const shellBin = profile ? profile.path : defaultShell();
  const integration = shellIntegration.prepareShellIntegration({
    shellBin,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    defaultArgs: profile ? profile.args : defaultShellArgs(),
    opts,
  });
  const h = wrapHandlers(handlers);
  const meta = { ...(opts.meta && typeof opts.meta === 'object' ? opts.meta : {}), cwd: opts.cwd || cwd, ...(integration.nonce ? { siNonce: integration.nonce } : {}) };
  const r = await hostClient().create({
    shellBin, shellArgs: integration.args, cwd, env: integration.env, cols, rows, meta,
    pyBin: process.platform !== 'win32' ? findPython3() : null,
  }, h);
  const rec = persistentRec({ ...r, cwd }, h.onData, h.onExit);
  return { ok: true, id: rec.id, backend: rec.backend, cwd, shell: rec.shell, persistent: true, shellIntegration: integration.enabled, siNonce: integration.nonce || '' };
}

/** createPty, but a terminal that asked for it (opts.persist) runs in the persistent host when that is on. */
async function createPtyAsync(opts = {}, handlers = {}) {
  if (opts.persist && persistenceEnabled() && !opts.localOnly) {
    let remote = false;
    try { remote = require('../environments').isRemoteActive() || Boolean(execEnvTerminal(opts)); } catch (_) {}
    if (!remote) {
      try { return await createPersistentPty(opts, handlers); } catch (_) { /* no host: an ordinary terminal */ }
    }
  }
  return createPty(opts, handlers);
}

/**
 * Reattach the detached persistent sessions of a workspace (scope = which panel owns them, e.g. 'ide').
 * handlersFor(id) -> { onData, onExit }. Returns [{ id, shell, title, color, buffer, ... }].
 */
async function restorePersistent({ cwd, scope, cols, rows } = {}, handlersFor = () => ({})) {
  if (!persistenceEnabled() || !scope) return [];
  const hc = hostClient();
  let list = [];
  try { list = await hc.list({ start: false }); } catch (_) { return []; }
  const mine = list.filter((s) => !s.attached && s.meta && s.meta.scope === scope && (s.meta.cwd || s.cwd) === cwd && !sessions.has(s.id))
    .sort((a, b) => (Number(a.meta.order) || 0) - (Number(b.meta.order) || 0) || a.createdAt - b.createdAt);
  const out = [];
  for (const s of mine) {
    const h = wrapHandlers(handlersFor(s.id));
    try {
      const r = await hc.attach(s.id, h, cols && rows ? { cols, rows } : {});
      const rec = persistentRec(r, h.onData, h.onExit);
      out.push({ id: rec.id, shell: rec.shell, backend: rec.backend, cwd: r.cwd, title: (r.meta && r.meta.title) || '', color: (r.meta && r.meta.color) || '', buffer: r.buffer || '', persistent: true, siNonce: (r.meta && r.meta.siNonce) || '' });
    } catch (_) {}
  }
  return out;
}

function setPtyMeta(id, meta) {
  const s = sessions.get(id);
  if (!s || !s.persistent) return { ok: false, error: 'Not a persistent terminal' };
  const clean = { ...(meta && typeof meta === 'object' ? meta : {}) };
  delete clean.siNonce; // main owns it
  s.meta = { ...(s.meta || {}), ...clean };
  hostClient().setMeta(id, clean).catch(() => {});
  return { ok: true };
}

/** The window that showed it went away: a persistent terminal stays running (detached), any other ends. */
function releasePty(id) {
  const s = sessions.get(id);
  if (!s) return { ok: false, error: 'PTY session not found' };
  if (s.persistent && persistenceEnabled()) s.detach();
  else s.kill();
  return { ok: true };
}

function writePty(id, data) {
  const s = sessions.get(id);
  if (!s) return { ok: false, error: 'PTY session not found' };
  s.write(String(data == null ? '' : data));
  return { ok: true };
}

function resizePty(id, cols, rows) {
  const s = sessions.get(id);
  if (!s) return { ok: false, error: 'PTY session not found' };
  s.resize(cols, rows);
  return { ok: true };
}

/** The program in the terminal waits (on: false) while nobody can take its output. Terminals that cannot wait go on. */
function flowPty(id, on) {
  const s = sessions.get(id);
  if (!s) return { ok: false, error: 'PTY session not found' };
  const fn = on ? s.resume : s.pause;
  if (fn) fn();
  return { ok: true, waits: !!fn };
}

function killPty(id) {
  const s = sessions.get(id);
  if (!s) return { ok: false, error: 'PTY session not found' };
  s.kill();
  return { ok: true };
}

function listPtys() {
  return [...sessions.values()].map(({ id, backend, cwd, shell, pid, persistent }) => ({ id, backend, cwd, shell, pid: pid || 0, persistent: !!persistent }));
}

function killAll() {
  for (const id of [...sessions.keys()]) killPty(id);
}

function hasActiveSessions() {
  return sessions.size > 0 || !!workerProc || require('../native/pty').count() > 0;
}

function shutdown() {
  // Persistent terminals: left running for the next start when the setting is on, otherwise
  // ended together with the host (which also ends any session left detached earlier).
  const persistent = [...sessions.values()].filter((x) => x.persistent);
  let hostDone = Promise.resolve();
  if (persistent.length || persistCfg.client || require('./pty-host-client').readHostInfo(require('./pty-host-client').defaultDir())) {
    for (const x of persistent) sessions.delete(x.id);
    try {
      const hc = hostClient();
      if (persistenceEnabled()) hc.disconnect();
      else hostDone = hc.shutdown({ timeoutMs: 600 }).catch(() => {});
    } catch (_) {}
  }
  killAll();
  // Rust: done when nothing is left of any terminal (300 ms at most for what ignores the polite signals).
  hostDone = Promise.all([hostDone, require('../native/pty').endAll().catch(() => {})]).then(() => {});
  const child = workerProc;
  if (!child) return hostDone;
  return Promise.all([hostDone, shutdownWorker(child)]).then(() => {});
}

function shutdownWorker(child) {
  workerProc = null;
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const t = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) {}
      finish();
    }, 180);
    if (t && typeof t.unref === 'function') t.unref();

    child.once('exit', () => {
      clearTimeout(t);
      finish();
    });
    child.on('message', (m) => {
      if (m && m.type === 'shutdown-ack') {
        clearTimeout(t);
        finish();
      }
    });
    try {
      if (child.connected) child.send({ type: 'shutdown' });
      else child.kill('SIGTERM');
    } catch (_) {
      clearTimeout(t);
      finish();
    }
  });
}

module.exports = { _internal: { startPipeOrPythonSession, startRustSession }, createOutputBatcher, createOutputFlow, FLOW_HIGH, FLOW_LOW, OUTPUT_FLUSH_MS, OUTPUT_MAX_CHUNK, OUTPUT_MAX_PENDING, OUTPUT_TRUNCATED_MARK, listShells, createPty, createPtyAsync, restorePersistent, releasePty, setPtyMeta, configurePersistence, persistenceEnabled, writePty, resizePty, flowPty, killPty, listPtys, killAll, hasActiveSessions, shutdown };
