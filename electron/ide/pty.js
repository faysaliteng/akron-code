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

const PY_PTY_HELPER = `
import os, sys, pty, fcntl, struct, termios, select, signal, time

shell = sys.argv[1]
cols = int(sys.argv[2])
rows = int(sys.argv[3])
shell_args = sys.argv[4:] or ["-i"]

# The window size is set only from this side, on the master. The child used to set its own
# start size too, and when it ran after the app's first resize it put the old size back: the
# shell (and an agent CLI started in it) stayed at 100x28 while the panel showed 50 columns.
pid, master_fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.execv(shell, [shell] + shell_args)

want = [rows, cols]
started = time.monotonic()

def set_size(r, c):
    want[0], want[1] = r, c
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except Exception:
        pass

def keep_size():
    # For the first seconds, put the asked size back if anything changed it.
    try:
        r, c = struct.unpack("HHHH", fcntl.ioctl(master_fd, termios.TIOCGWINSZ, b"\\0" * 8))[:2]
        if (r, c) != (want[0], want[1]):
            set_size(want[0], want[1])
    except Exception:
        pass

set_size(rows, cols)

def on_term(_signum, _frame):
    try:
        os.kill(pid, signal.SIGHUP)
    except Exception:
        pass
    try:
        os.kill(pid, signal.SIGKILL)
    except Exception:
        pass
    try:
        os.close(master_fd)
    except Exception:
        pass
    sys.exit(0)

signal.signal(signal.SIGTERM, on_term)
signal.signal(signal.SIGHUP, on_term)

stdin_fd = 0
MARK = b"\\x1b]777;resize;"
held = b""

def feed(data, more_waiting):
    # Keystrokes go to the shell in order; resize messages are taken out. A message cut at the
    # end of a full read is held until the rest arrives, never typed into the shell.
    global held
    data = held + data
    held = b""
    while data:
        i = data.find(MARK)
        if i < 0:
            k = 0
            if more_waiting:
                for n in range(len(MARK) - 1, 0, -1):
                    if data.endswith(MARK[:n]):
                        k = n
                        break
            if len(data) > k:
                os.write(master_fd, data[:len(data) - k])
            held = data[len(data) - k:]
            return
        if i:
            os.write(master_fd, data[:i])
        j = data.find(b"\\x07", i + len(MARK))
        if j < 0:
            held = data[i:]
            return
        dim = data[i + len(MARK):j].decode("utf8", "ignore").split(",")
        if len(dim) == 2:
            try:
                set_size(int(dim[1]), int(dim[0]))
            except Exception:
                pass
        data = data[j + 1:]

while True:
    watch = [master_fd, stdin_fd]
    try:
        rlist, _, _ = select.select(watch, [], [], 0.05 if time.monotonic() - started < 3 else 0.25)
    except Exception:
        break
    if time.monotonic() - started < 3:
        keep_size()
    if master_fd in rlist:
        try:
            data = os.read(master_fd, 4096)
            if not data:
                break
            os.write(1, data)
        except OSError:
            break
    if stdin_fd in rlist:
        try:
            data = os.read(stdin_fd, 4096)
            if not data:
                break
            feed(data, len(data) == 4096)
        except OSError:
            break
    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            break
    except ChildProcessError:
        break

try:
    os.close(master_fd)
except Exception:
    pass
`;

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
  child.on('close', (code) => {
    if (closed) return;
    closed = true;
    const remOut = outDec.end();
    if (remOut) onData(id, remOut);
    const remErr = errDec.end();
    if (remErr) onData(id, remErr);
    sessions.delete(id);
    onExit(id, code == null ? 0 : code);
  });
  child.on('error', (err) => {
    onData(id, `\r\n[Terminal error: ${err.message}]\r\n`);
  });

  const rec = {
    id,
    backend: usePy ? 'python-pty' : 'pipe',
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
      onData(id, `\r\n[Remote PTY failed: ${err.message}]\r\n`);
    }
    const rec = {
      id,
      backend: 'remote-ws-pty',
      cwd,
      shell: 'remote',
      write: (d) => {
        if (ws && ws.readyState === ws.OPEN) {
          try { ws.send(JSON.stringify({ type: 'write', data: d })); } catch (_) {}
        } else {
          pendingWrites.push(d);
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
      stream.on('data', (chunk) => onData(id, chunk.toString('utf8')));
      stream.stderr.on('data', (chunk) => onData(id, chunk.toString('utf8')));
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

function createPty(opts = {}, handlers = {}) {
  const id = `pty-${seq++}`;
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
  // A terminal profile picks the shell; only shells found on this computer are accepted.
  const profile = opts.shell ? listShells().find((x) => x.path === opts.shell) : null;
  const shellBin = profile ? profile.path : defaultShell();
  // OSC 133 shell integration (zsh/bash/fish/PowerShell): generated scripts in a private temp dir;
  // the user's own rc files are only sourced, never modified. Falls back to plain args otherwise.
  const integration = shellIntegration.prepareShellIntegration({
    shellBin,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    defaultArgs: profile ? profile.args : defaultShellArgs(),
    opts,
  });
  const env = integration.env;
  const shellArgs = integration.args;
  const onData = typeof handlers.onData === 'function' ? handlers.onData : () => {};
  const onExit = typeof handlers.onExit === 'function' ? handlers.onExit : () => {};

  // POSIX with python3: use native kernel pty.fork() directly so pty.node is never loaded in Electron.
  const pyBin = (!opts.forceFallback && !opts.forcePipe && !opts.forceWorker && process.platform !== 'win32') ? findPython3() : null;
  if (pyBin) {
    const rec = startPipeOrPythonSession(id, opts, { cwd, cols, rows, shellBin, shellArgs, env, onData, onExit });
    return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell, shellIntegration: integration.enabled };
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
      return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell, shellIntegration: integration.enabled };
    } catch (_) {
      workerCallbacks.delete(id);
      sessions.delete(id);
    }
  }

  const rec = startPipeOrPythonSession(id, { ...opts, forcePipe: true }, { cwd, cols, rows, shellBin, shellArgs, env, onData, onExit });
  return { ok: true, id, backend: rec.backend, cwd, shell: rec.shell, shellIntegration: integration.enabled };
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

function killPty(id) {
  const s = sessions.get(id);
  if (!s) return { ok: false, error: 'PTY session not found' };
  s.kill();
  return { ok: true };
}

function listPtys() {
  return [...sessions.values()].map(({ id, backend, cwd, shell }) => ({ id, backend, cwd, shell }));
}

function killAll() {
  for (const id of [...sessions.keys()]) killPty(id);
}

function hasActiveSessions() {
  return sessions.size > 0 || !!workerProc;
}

function shutdown() {
  killAll();
  const child = workerProc;
  if (!child) return Promise.resolve();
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

module.exports = { listShells, createPty, writePty, resizePty, killPty, listPtys, killAll, hasActiveSessions, shutdown };
