'use strict';
/**
 * Akron Doctor: self-diagnosis and auto-heal for macOS, Windows and Linux.
 *
 * A check is `{ id, title, os, auto, check(), fix() }`:
 *   - check() -> { ok, detail, level?, hint?, link?, manual?, action? }
 *   - fix()   -> { ok, detail }
 *   - auto: true  -> safe to repair without asking (startup / after an
 *                    environment error). auto: false -> only when the user
 *                    clicks Fix.
 *
 * Rules every fix follows:
 *   - idempotent, and reversible: a file is copied to `<data dir>/doctor/backups/`
 *     before it is changed or moved;
 *   - never touches projects / repos, chats, memory, secrets or sign-ins
 *     (PROTECTED_RE files are reported, never modified);
 *   - never weakens security (no sandbox / permission changes; the only
 *     permission change is tightening the data dir to 0700);
 *   - never installs system packages: those are hints the user acts on.
 *
 * Everything that needs Electron or another Akron module is injected through
 * `deps`, so the module runs (and is tested) under plain Node.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFile } = require('child_process');

const EXT_BRIDGE_PORT = 8766;
const TOOL_BRIDGE_PORTS = [8767, 8768, 8769, 8770, 8771];
const AUTO_MIN_INTERVAL_MS = 10 * 60 * 1000;   // startup auto-run at most every 10 min
const ERROR_COOLDOWN_MS = 5 * 60 * 1000;       // per check, after a turn error
const LOG_MAX_BYTES = 512 * 1024;
const KEEP_BACKUP_RUNS = 12;
const CHECK_TIMEOUT_MS = 20000;
const FIX_TIMEOUT_MS = 180000;
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const LOW_DISK_BYTES = 1024 * 1024 * 1024;       // warn under 1 GB
const CRITICAL_DISK_BYTES = 200 * 1024 * 1024;   // fail under 200 MB
const RENDERER_STORAGE_WARN = 0.8;
// Files Doctor reports but never modifies, moves or snapshots.
const PROTECTED_RE = /(secret|oauth|token|credential|master\.key|\.pem$|memory|github|account|keychain|akron\.db|session)/i;
const LOCK_STALE_MS = 10 * 60 * 1000;

function defaultHome() {
  return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

// Async (item 70): netstat, tasklist, `reg query` and a PowerShell process list
// used to run synchronously on the main thread — seconds on Windows, during
// which every window froze (the Doctor's startup pass, a failed turn).
// Named runProcess, not run: inside createDoctor `run` is the Doctor's own
// run-the-checks function, and `deps.exec || run` picked that one, so on Windows
// the long-paths check ran every check again, itself included, without end.
function runProcess(file, args, { timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || (err && !stdout ? err.message : '') || ''), code: err ? (typeof err.code === 'number' ? err.code : 1) : 0 });
      });
    } catch (e) {
      resolve({ ok: false, stdout: '', stderr: String((e && e.message) || e), code: -1 });
    }
  });
}

function whichOnPath(bin, platform = process.platform, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = platform === 'win32' ? String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, bin + e.toLowerCase());
      const q = path.join(d, bin + e);
      for (const cand of (p === q ? [p] : [p, q])) {
        try { if (fs.statSync(cand).isFile()) return cand; } catch (_) {}
      }
    }
  }
  return '';
}

function portBusy(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    let done = false;
    const finish = (v) => { if (done) return; done = true; try { srv.close(); } catch (_) {} resolve(v); };
    srv.once('error', (e) => finish(!!(e && (e.code === 'EADDRINUSE' || e.code === 'EACCES'))));
    srv.once('listening', () => finish(false));
    try { srv.listen(port, host); } catch (_) { finish(true); }
    const t = setTimeout(() => finish(false), 1500);
    if (t.unref) t.unref();
  });
}

/** Which process listens on a local TCP port: { pid, name } or null. */
async function portOwner(port, platform = process.platform, exec = runProcess) {
  const p = Number(port);
  if (platform === 'win32') {
    const r = await exec('netstat', ['-ano', '-p', 'tcp']);
    const line = r.stdout.split(/\r?\n/).find((l) => /LISTENING/i.test(l) && new RegExp('[:.]' + p + '\\s').test(l));
    const pid = line ? Number(line.trim().split(/\s+/).pop()) : 0;
    if (!pid) return null;
    const t = await exec('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH']);
    const m = /^"([^"]+)"/.exec(t.stdout.trim());
    return { pid, name: m ? m[1] : '' };
  }
  const l = await exec('lsof', ['-nP', '-iTCP:' + p, '-sTCP:LISTEN', '-Fpc']);
  if (l.stdout) {
    const pid = Number((/^p(\d+)/m.exec(l.stdout) || [])[1] || 0);
    const name = (/^c(.+)$/m.exec(l.stdout) || [])[1] || '';
    if (pid) return { pid, name };
  }
  const s = await exec('ss', ['-ltnpH', 'sport = :' + p]);
  const m = /users:\(\("([^"]+)",pid=(\d+)/.exec(s.stdout || '');
  return m ? { pid: Number(m[2]), name: m[1] } : null;
}

async function listProcesses(platform = process.platform, exec = runProcess) {
  if (platform === 'win32') {
    const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'], { timeout: 15000 });
    try {
      const arr = JSON.parse(r.stdout || '[]');
      return (Array.isArray(arr) ? arr : [arr]).map((x) => ({ pid: Number(x.ProcessId), ppid: Number(x.ParentProcessId), command: String(x.CommandLine || '') }));
    } catch (_) { return []; }
  }
  const r = await exec('ps', ['-axo', 'pid=,ppid=,command=']);
  const out = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] });
  }
  return out;
}

function freeBytes(dir) {
  try {
    let d = dir;
    while (d && !fs.existsSync(d)) d = path.dirname(d);
    const st = fs.statfsSync(d);
    return Number(st.bavail) * Number(st.bsize);
  } catch (_) { return null; }
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 ** 3) return (v / 1024 ** 3).toFixed(1) + ' GB';
  if (v >= 1024 ** 2) return (v / 1024 ** 2).toFixed(0) + ' MB';
  return Math.max(0, Math.round(v / 1024)) + ' KB';
}

const INSTALL_HINTS = {
  git: {
    darwin: 'xcode-select --install   (or: brew install git)',
    win32: 'winget install --id Git.Git -e',
    linux: 'sudo apt install git   (Fedora: sudo dnf install git, Arch: sudo pacman -S git)',
    link: 'https://git-scm.com/downloads',
  },
  node: {
    darwin: 'brew install node',
    win32: 'winget install --id OpenJS.NodeJS.LTS -e',
    linux: 'sudo apt install nodejs npm   (Fedora: sudo dnf install nodejs, Arch: sudo pacman -S nodejs npm)',
    link: 'https://nodejs.org/en/download',
  },
  python: {
    darwin: 'brew install python',
    win32: 'winget install --id Python.Python.3.12 -e',
    linux: 'sudo apt install python3 python3-pip   (Fedora: sudo dnf install python3, Arch: sudo pacman -S python)',
    link: 'https://www.python.org/downloads/',
  },
};

/** Map a turn's error text to the checks worth running for it. */
function classifyEnvError(text) {
  const t = String(text || '');
  const ids = new Set();
  if (/spawn\s+\S*\s*ENOENT|command not found|is not recognized as an internal or external command|No such file or directory.*\b(bin|runtimes)\b|CLI (is )?(missing|not installed|outdated)|EACCES.*runtimes/i.test(t)) { ids.add('runtimes'); ids.add('system-tools'); }
  if (/EADDRINUSE|address already in use|port \d+ (is )?(busy|in use)/i.test(t)) ids.add('ports');
  if (/MCP (server|connector).*(exited|closed|crash|not connected|timed out|disconnected)|MCP server already exited/i.test(t)) ids.add('mcp');
  if (/Unexpected (token|end of JSON)|JSON\.parse|is not valid JSON|corrupt/i.test(t)) ids.add('state-files');
  if (/ENOSPC|no space left|disk (is )?full|QuotaExceeded|storage is full/i.test(t)) { ids.add('disk-space'); ids.add('chat-storage'); }
  if (/computer input lock|computer\.lock|EEXIST.*\.lock|lock file/i.test(t)) ids.add('stale-locks');
  if (/extension (is )?not connected|Browser Bot.*(not connected|offline)|no browser extension/i.test(t)) { ids.add('browser-extension'); ids.add('ports'); }
  if (/screen recording|accessibility permission|not authorized to send Apple events|AXIsProcessTrusted/i.test(t)) ids.add('mac-permissions');
  if (/EACCES|EPERM|permission denied/i.test(t) && /\.autobot|Application Support|AppData/i.test(t)) ids.add('data-dir');
  if (/drive unplugged|Project folder:|(ENOENT|ENOTDIR|EROFS)\b.*(Akron Bot|workspace|plugins-git)/i.test(t)) ids.add('project-folders');
  return [...ids];
}

function createDoctor(opts = {}) {
  const home = path.resolve(opts.home || defaultHome());
  const userData = opts.userData ? path.resolve(opts.userData) : home;
  const platform = opts.platform || process.platform;
  const deps = opts.deps || {};
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const doctorDir = path.join(home, 'doctor');
  const backupsDir = path.join(doctorDir, 'backups');
  const lastGoodDir = path.join(doctorDir, 'last-good');
  const stateFile = path.join(doctorDir, 'state.json');
  const logFile = path.join(doctorDir, 'doctor.log');
  const d = {
    which: deps.which || ((b) => whichOnPath(b, platform)),
    portBusy: deps.portBusy || portBusy,
    portOwner: deps.portOwner || ((p) => portOwner(p, platform, deps.exec || runProcess)),
    listProcesses: deps.listProcesses || (() => listProcesses(platform, deps.exec || runProcess)),
    isPidAlive: deps.isPidAlive || isPidAlive,
    kill: deps.kill || ((pid) => { try { process.kill(pid, 'SIGTERM'); return true; } catch (_) { return false; } }),
    freeBytes: deps.freeBytes || freeBytes,
    exec: deps.exec || runProcess,
    exists: deps.exists || ((p) => fs.existsSync(p)),
  };
  let runStamp = '';

  // ---- small fs helpers -----------------------------------------------------
  function mkdirp(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  function readJSON(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; } }
  function writeJSON(file, data) {
    mkdirp(path.dirname(file));
    const tmp = file + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  function stamp() {
    if (!runStamp) runStamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    return runStamp;
  }
  function relName(file) {
    const base = file.startsWith(home + path.sep) ? path.relative(home, file) : path.join('_userdata', path.relative(userData, file));
    return base.replace(/\.\.[\\/]/g, '').split(path.sep).join('__');
  }
  /** Byte-exact copy into this run's backup folder. Returns the copy's path. */
  function backupFile(file) {
    const dir = path.join(backupsDir, stamp());
    mkdirp(dir);
    const dest = path.join(dir, relName(file));
    fs.copyFileSync(file, dest);
    try { fs.chmodSync(dest, 0o600); } catch (_) {}
    return dest;
  }
  function pruneBackups() {
    let runs = [];
    try { runs = fs.readdirSync(backupsDir).sort(); } catch (_) { return; }
    for (const old of runs.slice(0, Math.max(0, runs.length - KEEP_BACKUP_RUNS))) {
      try { fs.rmSync(path.join(backupsDir, old), { recursive: true, force: true }); } catch (_) {}
    }
  }
  function isProtected(file) { return PROTECTED_RE.test(path.basename(file)); }
  function parseState(file) {
    let st;
    try { st = fs.statSync(file); } catch (_) { return { missing: true }; }
    if (!st.isFile()) return { missing: true };
    if (st.size > MAX_JSON_BYTES) return { ok: true, skipped: true };
    try {
      const raw = fs.readFileSync(file, 'utf8');
      if (!raw.trim()) return (now() - st.mtimeMs < 5000) ? { ok: true, skipped: true } : { ok: false, why: 'empty file' };
      JSON.parse(raw);
      return { ok: true, size: st.size, mtimeMs: st.mtimeMs };
    } catch (e) {
      // Written a moment ago: another process may be mid-save. Look again next run.
      if (now() - st.mtimeMs < 5000) return { ok: true, skipped: true };
      // JSON with comments / trailing commas (hand-edited config) is not damage.
      try {
        const v = require('./ide-extensions').parseJsonc(fs.readFileSync(file, 'utf8'));
        if (v && typeof v === 'object') return { ok: true, skipped: true };
      } catch (_) {}
      return { ok: false, why: String((e && e.message) || e).slice(0, 120) };
    }
  }

  // ---- data dir -------------------------------------------------------------
  const dataDirCheck = {
    id: 'data-dir',
    title: 'Akron data folder',
    os: ['darwin', 'win32', 'linux'],
    auto: true,
    async check() {
      if (!fs.existsSync(home)) return { ok: false, detail: 'The data folder ' + home + ' is missing.' };
      try {
        const probe = path.join(home, '.doctor-write-test-' + process.pid);
        fs.writeFileSync(probe, 'ok');
        fs.unlinkSync(probe);
      } catch (e) {
        return { ok: false, manual: true, detail: 'The data folder is not writable (' + ((e && e.code) || 'error') + '). Check the owner and permissions of ' + home + '.' };
      }
      if (platform !== 'win32') {
        const mode = fs.statSync(home).mode & 0o777;
        if (mode & 0o077) return { ok: false, detail: 'The data folder is readable by other accounts (mode ' + mode.toString(8) + ').' };
      }
      return { ok: true, detail: 'Present, writable and private.' };
    },
    async fix() {
      mkdirp(home);
      if (platform !== 'win32') { try { fs.chmodSync(home, 0o700); } catch (_) {} }
      return { ok: true, detail: 'Data folder created / made private (0700).' };
    },
  };

  // ---- bundled CLI runtimes -------------------------------------------------
  function runtimeCurrentDir(root, id) {
    const base = path.join(root, id);
    try {
      const target = fs.readlinkSync(path.join(base, 'current'));
      const dir = path.isAbsolute(target) ? target : path.join(base, target);
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch (_) {}
    try {
      const ptr = fs.readFileSync(path.join(base, 'current.ptr'), 'utf8').trim();
      if (ptr) {
        const dir = path.isAbsolute(ptr) ? ptr : path.join(base, ptr);
        if (fs.statSync(dir).isDirectory()) return dir;
      }
    } catch (_) {}
    return '';
  }
  function readVersion(dir) { try { return fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim(); } catch (_) { return ''; } }
  function binHealthy(bin) { try { const st = fs.statSync(bin); return st.isFile() && st.size > 0; } catch (_) { return false; } }
  async function inspectRuntimes() {
    const rt = typeof deps.getRuntimes === 'function' ? deps.getRuntimes() : null;
    if (!rt || !rt._paths) return null;
    const { compareVersions } = require('./runtimes');
    const { root, bundledDir } = rt._paths;
    const problems = [];
    let healthy = 0;
    for (const desc of rt.DESCRIPTORS) {
      const bDir = bundledDir ? path.join(bundledDir, desc.id) : '';
      const bBin = bDir ? desc.binPath(bDir, platform) : '';
      const hasBundled = !!(bBin && binHealthy(bBin));
      const curDir = runtimeCurrentDir(root, desc.id);
      const hasFolder = fs.existsSync(path.join(root, desc.id));
      if (curDir) {
        const bin = desc.binPath(curDir, platform);
        if (!binHealthy(bin)) { problems.push({ id: desc.id, label: desc.label, kind: 'corrupt', dir: curDir, hasBundled }); continue; }
        if (hasBundled && compareVersions(readVersion(bDir), readVersion(curDir)) > 0) { problems.push({ id: desc.id, label: desc.label, kind: 'older', dir: curDir, hasBundled, have: readVersion(curDir), want: readVersion(bDir) }); continue; }
        healthy += 1;
      } else if (hasBundled) {
        problems.push({ id: desc.id, label: desc.label, kind: 'missing', hasBundled });
      } else if (hasFolder) {
        // A runtime folder with no usable `current` and nothing bundled to copy from.
        problems.push({ id: desc.id, label: desc.label, kind: 'broken-link', hasBundled: false });
      }
    }
    return { rt, root, problems, healthy };
  }
  const runtimesCheck = {
    id: 'runtimes',
    title: 'Bundled CLI runtimes',
    os: ['darwin', 'win32', 'linux'],
    auto: true,
    async check() {
      const r = await inspectRuntimes();
      if (!r) return { ok: true, skipped: true, detail: 'Runtime manager not available in this process.' };
      if (!r.problems.length) return { ok: true, detail: r.healthy ? r.healthy + ' runtime' + (r.healthy === 1 ? '' : 's') + ' installed and current.' : 'No CLI runtime unpacked yet (they install on demand).' };
      const words = { corrupt: 'is damaged', older: 'is older than the bundled copy', missing: 'is not unpacked yet', 'broken-link': 'has a broken install' };
      return { ok: false, detail: r.problems.map((p) => p.label + ' ' + words[p.kind] + (p.kind === 'older' ? ' (' + p.have + ' → ' + p.want + ')' : '')).join('; ') + '.' };
    },
    async fix(ctx = {}) {
      const r = await inspectRuntimes();
      if (!r) return { ok: false, detail: 'Runtime manager not available.' };
      const moved = [];
      for (const p of r.problems) {
        if ((p.kind === 'corrupt') && p.dir && p.hasBundled) {
          // Move the damaged copy aside (kept, not deleted) so the bundled one can be unpacked again.
          const aside = path.join(r.root, p.id, '.broken-' + path.basename(p.dir) + '-' + stamp());
          try { fs.renameSync(p.dir, aside); moved.push(p.label); } catch (_) {}
        }
      }
      let hydrated = [];
      try { hydrated = ((await r.rt.hydrateBundled()) || {}).hydrated || []; } catch (_) {}
      const after = await inspectRuntimes();
      const left = after ? after.problems : [];
      const reinstalled = [];
      // No bundled copy to restore from: a download, so only when the user asked.
      if (!ctx.auto) {
        for (const p of left.filter((x) => !x.hasBundled)) {
          try { const res = await r.rt.install(p.id, undefined, { force: true }); if (res && res.ok !== false) reinstalled.push(p.label); } catch (_) {}
        }
      }
      const final = reinstalled.length ? await inspectRuntimes() : after;
      const still = final ? final.problems : [];
      const parts = [];
      if (hydrated.length) parts.push('restored ' + hydrated.map((h) => h.id + ' ' + h.version).join(', ') + ' from the bundled copy');
      if (reinstalled.length) parts.push('reinstalled ' + reinstalled.join(', '));
      if (still.length) parts.push(still.map((p) => p.label).join(', ') + ' still needs a reinstall (Settings → Runtimes & Updates)');
      return { ok: !still.length, detail: (parts.join('; ') || 'Nothing to repair') + '.' };
    },
  };

  // ---- JSON state files -----------------------------------------------------
  function stateFileList() {
    const files = [];
    try {
      for (const n of fs.readdirSync(home)) if (/\.json$/i.test(n)) files.push(path.join(home, n));
    } catch (_) {}
    for (const extra of [
      path.join(home, 'ide-extensions', 'registry.json'),
      path.join(userData, 'runtimes', 'state.json'),
      path.join(userData, 'tool-bridge.json'),
      path.join(userData, 'tool-bridge.registered.json'),
    ]) if (!files.includes(extra) && fs.existsSync(extra)) files.push(extra);
    return files;
  }
  function staleTempFiles() {
    const out = [];
    try {
      for (const n of fs.readdirSync(home)) {
        if (!/\.json\.tmp\.|\.tmp$/.test(n)) continue;
        const f = path.join(home, n);
        try { const st = fs.statSync(f); if (st.isFile() && now() - st.mtimeMs > 60 * 60 * 1000 && !isProtected(f)) out.push(f); } catch (_) {}
      }
    } catch (_) {}
    return out;
  }
  function lastGoodPath(file) { return path.join(lastGoodDir, relName(file)); }
  function snapshotGood(file, info) {
    if (isProtected(file) || info.skipped || info.size > 4 * 1024 * 1024) return;
    const dest = lastGoodPath(file);
    try {
      const cur = fs.statSync(dest);
      if (cur.size === info.size && cur.mtimeMs >= info.mtimeMs) return;
    } catch (_) {}
    try { mkdirp(lastGoodDir); fs.copyFileSync(file, dest); fs.chmodSync(dest, 0o600); } catch (_) {}
  }
  function scanStateFiles({ snapshot = true } = {}) {
    const corrupt = [];
    const protectedBad = [];
    let good = 0;
    for (const f of stateFileList()) {
      if (/\.lock\.json$/.test(f)) continue; // locks: see stale-locks
      const info = parseState(f);
      if (info.missing) continue;
      if (info.ok) { good += 1; if (snapshot) snapshotGood(f, info); continue; }
      (isProtected(f) ? protectedBad : corrupt).push({ file: f, why: info.why });
    }
    return { corrupt, protectedBad, good, temps: staleTempFiles() };
  }
  const stateFilesCheck = {
    id: 'state-files',
    title: 'Settings & state files',
    os: ['darwin', 'win32', 'linux'],
    auto: true,
    async check() {
      const s = scanStateFiles();
      const notes = [];
      if (s.protectedBad.length) notes.push(s.protectedBad.map((x) => path.basename(x.file)).join(', ') + ' cannot be read; it holds sign-ins, keys or memory, so Akron Doctor leaves it untouched. Re-enter the key or sign in again, or restore the file from your own backup');
      if (!s.corrupt.length && !s.temps.length) {
        return { ok: !s.protectedBad.length, manual: !!s.protectedBad.length, level: 'warn', detail: s.protectedBad.length ? notes.join('. ') + '.' : s.good + ' state files read cleanly.' };
      }
      const parts = [];
      if (s.corrupt.length) parts.push('Unreadable: ' + s.corrupt.map((x) => path.basename(x.file) + ' (' + x.why + ')').join(', '));
      if (s.temps.length) parts.push(s.temps.length + ' leftover temporary file' + (s.temps.length === 1 ? '' : 's') + ' from an interrupted save');
      return { ok: false, detail: [...parts, ...notes].join('. ') + '.' };
    },
    async fix() {
      const s = scanStateFiles({ snapshot: false });
      const done = [];
      for (const { file } of s.corrupt) {
        const name = path.basename(file);
        try {
          backupFile(file);
          const good = lastGoodPath(file);
          if (fs.existsSync(good) && parseState(good).ok) {
            fs.copyFileSync(good, file);
            try { fs.chmodSync(file, 0o600); } catch (_) {}
            done.push(name + ' restored from the last good copy');
          } else {
            fs.unlinkSync(file);
            done.push(name + ' reset to defaults');
          }
        } catch (e) {
          done.push(name + ' could not be repaired (' + ((e && e.code) || 'error') + ')');
        }
      }
      for (const f of s.temps) {
        try { backupFile(f); fs.unlinkSync(f); done.push('removed leftover ' + path.basename(f)); } catch (_) {}
      }
      const after = scanStateFiles({ snapshot: false });
      return { ok: !after.corrupt.length, detail: (done.join('; ') || 'Nothing to repair') + '. The damaged files were copied to ' + path.join(backupsDir, stamp()) + ' first.' };
    },
  };

  // ---- chat archive (JSONL, one file per conversation) -----------------------
  function scanArchive() {
    const dir = path.join(userData, 'chat-archive');
    const bad = [];
    let files = 0;
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { return { dir, bad, files }; }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      files += 1;
      const f = path.join(dir, n);
      let raw = '';
      try { if (fs.statSync(f).size > 256 * 1024 * 1024) continue; raw = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
      let torn = 0;
      let kept = 0;
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try { JSON.parse(line); kept += 1; } catch (_) { torn += 1; }
      }
      if (torn) bad.push({ file: f, torn, kept });
    }
    return { dir, bad, files };
  }
  // Rewrite one archive without its torn lines. Hunt 58: the app appends to these files while the fix runs, so
  // the file is re-checked right before the rename and the rewrite starts over if anything was appended in
  // between (that append was lost before). An unfinished last line written in the last few seconds is an
  // append in progress, not a torn save, so that file is left for a later run.
  function rewriteArchive(file, tries = 5) {
    for (let attempt = 0; attempt < tries; attempt++) {
      const st0 = fs.statSync(file);
      const buf = fs.readFileSync(file);
      if (buf.length !== st0.size) continue;
      const text = buf.toString('utf8');
      const parts = text.split('\n');
      const tail = parts[parts.length - 1];
      if (tail.trim() && Date.now() - st0.mtimeMs < 5000) { try { JSON.parse(tail); } catch (_) { return false; } }
      const lines = parts.filter((l) => { if (!l.trim()) return false; try { JSON.parse(l); return true; } catch (_) { return false; } });
      const tmp = file + '.tmp.' + process.pid + '.' + attempt;
      fs.writeFileSync(tmp, lines.length ? lines.join('\n') + '\n' : '', { mode: 0o600 });
      let st1 = null;
      try { st1 = fs.statSync(file); } catch (_) {}
      if (!st1 || st1.size !== st0.size || st1.mtimeMs !== st0.mtimeMs) { try { fs.unlinkSync(tmp); } catch (_) {} continue; }
      fs.renameSync(tmp, file);
      return true;
    }
    return false;
  }
  const chatArchiveCheck = {
    id: 'chat-archive',
    title: 'Chat archive files',
    os: ['darwin', 'win32', 'linux'],
    auto: false,
    async check() {
      const s = scanArchive();
      if (!s.bad.length) return { ok: true, detail: s.files ? s.files + ' archive file' + (s.files === 1 ? '' : 's') + ' intact.' : 'No archived chats yet.' };
      const torn = s.bad.reduce((n, b) => n + b.torn, 0);
      return { ok: false, level: 'warn', detail: s.bad.length + ' archive file' + (s.bad.length === 1 ? ' has' : 's have') + ' ' + torn + ' unreadable line' + (torn === 1 ? '' : 's') + ' (a save was interrupted). Every readable message is kept; the fix copies the original aside first.' };
    },
    async fix() {
      const s = scanArchive();
      let fixed = 0;
      for (const b of s.bad) {
        try {
          backupFile(b.file);
          if (rewriteArchive(b.file)) fixed += 1;
        } catch (_) {}
      }
      return { ok: fixed === s.bad.length, detail: 'Cleaned ' + fixed + ' archive file' + (fixed === 1 ? '' : 's') + '; no readable message was removed and the originals are in ' + path.join(backupsDir, stamp()) + '.' };
    },
  };

  // ---- stale lock / pid files ----------------------------------------------
  function scanLocks() {
    const stale = [];
    const consider = (file) => {
      let st;
      try { st = fs.statSync(file); } catch (_) { return; }
      if (!st.isFile() || isProtected(file)) return;
      let raw = '';
      try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return; }
      let pid = 0;
      let ts = st.mtimeMs;
      try {
        const j = JSON.parse(raw);
        pid = typeof j === 'number' ? j : (Number(j && j.pid) || 0); // a bare PID file parses as a number
        ts = Number(j && (j.heartbeatAt || j.updatedAt || j.acquiredAt)) || ts;
      } catch (_) {
        pid = /^\s*\d+\s*$/.test(raw) ? Number(raw.trim()) : 0;
      }
      if (pid && pid === process.pid) return;
      const dead = !pid || !d.isPidAlive(pid);
      const old = now() - ts > LOCK_STALE_MS;
      if (dead && (pid || old)) stale.push({ file, pid, why: pid ? 'owner process ' + pid + ' is gone' : 'unreadable and older than 10 minutes' });
    };
    for (const dir of [...new Set([home, userData])]) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (_) { continue; }
      for (const n of names) {
        if (/^(SingletonLock|SingletonCookie|SingletonSocket|lockfile|LOCK)$/.test(n)) continue; // Chromium / LevelDB own these
        if (/\.(lock|pid)$/i.test(n) || /\.lock\.json$/i.test(n)) consider(path.join(dir, n));
      }
    }
    return stale;
  }
  const staleLocksCheck = {
    id: 'stale-locks',
    title: 'Stale lock files',
    os: ['darwin', 'win32', 'linux'],
    auto: true,
    async check() {
      const stale = scanLocks();
      if (!stale.length) return { ok: true, detail: 'No stale lock or PID files.' };
      return { ok: false, detail: stale.map((s) => path.basename(s.file) + ': ' + s.why).join('; ') + '.' };
    },
    async fix() {
      const stale = scanLocks();
      let n = 0;
      for (const s of stale) {
        try { backupFile(s.file); fs.unlinkSync(s.file); n += 1; } catch (_) {}
      }
      return { ok: n === stale.length, detail: 'Released ' + n + ' stale lock' + (n === 1 ? '' : 's') + ' left by a previous run.' };
    },
  };

  // ---- orphaned child processes ---------------------------------------------
  // At most once every 10 minutes (owner 12 Dec: on Windows this is a PowerShell + WMI list of every
  // process, and the Doctor runs after each failed turn). Leftover processes do not appear by the second.
  let orphansAt = 0;
  let orphansLast = [];
  async function findOrphans() {
    const now = Date.now();
    if (now - orphansAt < 10 * 60 * 1000) return orphansLast;
    orphansAt = now;
    orphansLast = await findOrphansNow();
    return orphansLast;
  }
  async function findOrphansNow() {
    const markers = [path.join(userData, 'runtimes') + path.sep, path.join(home, 'runtimes') + path.sep, path.join(home, 'bin') + path.sep];
    let procs = [];
    try { procs = (await d.listProcesses()) || []; } catch (_) { return []; }
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const mine = new Set([process.pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const p of procs) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; }
    }
    return procs.filter((p) => {
      if (!p.pid || mine.has(p.pid) || !markers.some((m) => String(p.command || '').includes(m))) return false;
      return platform === 'win32' ? !byPid.has(p.ppid) : p.ppid === 1;
    });
  }
  const orphansCheck = {
    id: 'orphan-processes',
    title: 'Processes left by a previous run',
    os: ['darwin', 'win32', 'linux'],
    auto: false,
    async check() {
      const o = await findOrphans();
      if (!o.length) return { ok: true, detail: 'No leftover Akron helper processes.' };
      return { ok: false, level: 'warn', action: 'Stop them', detail: o.length + ' helper process' + (o.length === 1 ? '' : 'es') + ' from an earlier session still running: ' + o.slice(0, 6).map((p) => 'pid ' + p.pid + ' (' + path.basename(String(p.command).split(/\s+/)[0] || '') + ')').join(', ') + '.' };
    },
    async fix() {
      // Always a fresh list: a cached pid could belong to another program by now.
      const o = await findOrphansNow();
      orphansAt = 0;
      let n = 0;
      for (const p of o) if (d.kill(p.pid)) n += 1;
      return { ok: n === o.length, detail: 'Asked ' + n + ' leftover process' + (n === 1 ? '' : 'es') + ' to stop.' };
    },
  };

  // ---- local ports ----------------------------------------------------------
  function ownerText(o) { return o ? (o.name || 'another process') + ' (pid ' + o.pid + ')' : 'another process'; }
  async function inspectPorts() {
    const out = { problems: [], notes: [] };
    if (typeof deps.extBridgeState === 'function') {
      const st = deps.extBridgeState() || {};
      const port = Number(st.port) || EXT_BRIDGE_PORT;
      if (st.locked) out.notes.push('Browser bridge off (part of Pro and Lifetime)');
      else if (st.running) out.notes.push('Browser bridge on ' + port);
      else if (st.shared) out.notes.push('Browser bridge on ' + port + ' shared with another Akron process');
      else if (await d.portBusy(port)) out.problems.push({ service: 'ext', port, busy: true, owner: await d.portOwner(port) });
      else out.problems.push({ service: 'ext', port, busy: false });
    }
    if (typeof deps.toolBridgeState === 'function') {
      const st = deps.toolBridgeState();
      if (st && st.port) {
        if (Number(st.port) !== TOOL_BRIDGE_PORTS[0]) out.notes.push('Tool bridge fell back to ' + st.port + ' (' + TOOL_BRIDGE_PORTS[0] + ' is used by ' + ownerText(await d.portOwner(TOOL_BRIDGE_PORTS[0])) + ')');
        else out.notes.push('Tool bridge on ' + st.port);
      } else {
        const busy = [];
        for (const p of TOOL_BRIDGE_PORTS) if (await d.portBusy(p)) busy.push(p); // eslint-disable-line no-await-in-loop
        out.problems.push({ service: 'tool', busy: busy.length === TOOL_BRIDGE_PORTS.length, ports: busy, owner: busy.length ? await d.portOwner(busy[0]) : null });
      }
    }
    return out;
  }
  const portsCheck = {
    id: 'ports',
    title: 'Local ports (8766 browser bridge, 8767–8771 tool bridge)',
    os: ['darwin', 'win32', 'linux'],
    auto: true,
    async check() {
      const r = await inspectPorts();
      if (!r.problems.length) return { ok: true, detail: (r.notes.join('; ') || 'Bridges not started in this process') + '.' };
      const msg = r.problems.map((p) => {
        if (p.service === 'ext') return p.busy ? 'Port ' + p.port + ' is used by ' + ownerText(p.owner) + ', so the Browser Bot bridge is not running' : 'The Browser Bot bridge on port ' + p.port + ' is not running';
        return p.busy ? 'All tool-bridge ports ' + TOOL_BRIDGE_PORTS[0] + '–' + TOOL_BRIDGE_PORTS[4] + ' are in use (first owner: ' + ownerText(p.owner) + ')' : 'The tool bridge for CLI models is not running';
      });
      return { ok: false, detail: msg.join('; ') + '.' };
    },
    async fix() {
      const before = await inspectPorts();
      for (const p of before.problems) {
        try {
          if (p.service === 'ext' && typeof deps.restartExtBridge === 'function') await deps.restartExtBridge();
          if (p.service === 'tool' && typeof deps.restartToolBridge === 'function') await deps.restartToolBridge();
        } catch (_) {}
      }
      const after = await inspectPorts();
      if (!after.problems.length) return { ok: true, detail: 'Restarted: ' + after.notes.join('; ') + '.' };
      const blockers = after.problems.filter((p) => p.busy).map((p) => ownerText(p.owner));
      return { ok: false, detail: blockers.length ? 'Still blocked by ' + [...new Set(blockers)].join(', ') + '. Quit that app (Akron never stops other apps for you), then run the fix again.' : 'The service did not start; restart Akron Code.' };
    },
  };

  // ---- Browser Bot extension ------------------------------------------------
  const browserExtCheck = {
    id: 'browser-extension',
    title: 'Browser Bot extension',
    os: ['darwin', 'win32', 'linux'],
    auto: false,
    async check() {
      if (typeof deps.extensionStatus !== 'function') return { ok: true, skipped: true, detail: 'Browser bridge not available in this process.' };
      const st = (await deps.extensionStatus()) || {};
      if (st.locked) return { ok: true, skipped: true, detail: 'Part of Pro and Lifetime: the Browser Bot does not run on Free.' };
      if (st.connected) return { ok: true, detail: 'Connected' + (st.version ? ' (extension ' + st.version + ')' : '') + '.' };
      return { ok: false, level: 'warn', action: 'Reconnect', detail: st.running ? 'The bridge is up but no browser has the Akron Browser Bot extension connected.' : 'The browser bridge is not running, so the extension cannot connect.' };
    },
    async fix() {
      if (typeof deps.repairBrowserExtension !== 'function') return { ok: false, detail: 'Repair is not available in this process.' };
      const r = (await deps.repairBrowserExtension()) || {};
      return { ok: r.ok !== false, detail: r.detail || 'Re-registered the extension and reopened the browser with it.' };
    },
  };

  // ---- MCP connectors -------------------------------------------------------
  function inspectMcp() {
    if (typeof deps.mcpServers !== 'function') return null;
    const servers = deps.mcpServers() || [];
    const crashed = servers.filter((s) => s && s.exited);
    const live = new Set(servers.filter((s) => s && !s.exited).map((s) => s.id));
    const installed = typeof deps.installedConnectors === 'function' ? (deps.installedConnectors() || []) : [];
    const missing = installed.filter((c) => c && c.serverId && !live.has(c.serverId) && !crashed.some((s) => s.id === c.serverId));
    return { servers, crashed, missing };
  }
  const mcpCheck = {
    id: 'mcp',
    title: 'MCP connectors',
    os: ['darwin', 'win32', 'linux'],
    auto: true,
    async check() {
      const r = inspectMcp();
      if (!r) return { ok: true, skipped: true, detail: 'MCP client not available in this process.' };
      if (!r.crashed.length && !r.missing.length) return { ok: true, detail: (r.servers.length || 'No') + ' connector' + (r.servers.length === 1 ? '' : 's') + ' running.' };
      const parts = [];
      if (r.crashed.length) parts.push('Crashed: ' + r.crashed.map((s) => s.name || s.id).join(', '));
      if (r.missing.length) parts.push('Never connected: ' + r.missing.map((c) => c.name || c.id).join(', '));
      return { ok: false, detail: parts.join('. ') + '.' };
    },
    async fix() {
      if (typeof deps.reconnectMcp !== 'function') return { ok: false, detail: 'Reconnect is not available in this process.' };
      const before = inspectMcp();
      const res = (await deps.reconnectMcp(before)) || {};
      const after = inspectMcp();
      const left = after ? [...after.crashed, ...after.missing] : [];
      return {
        ok: !left.length,
        detail: left.length
          ? 'Still down: ' + left.map((s) => s.name || s.id).join(', ') + (res.error ? ' (' + res.error + ')' : '') + '. Open Settings → MCP Connectors to check its command or sign-in.'
          : 'Restarted ' + ((before.crashed.length + before.missing.length) || 'the') + ' connector' + (before.crashed.length + before.missing.length === 1 ? '' : 's') + '.',
      };
    },
  };

  // ---- git / node / python --------------------------------------------------
  function findTools() {
    const git = d.which('git');
    // The app ships its own Node (with npm) since 1.7.17: that counts.
    const node = d.which('node') || (deps.which ? '' : (() => { try { return require('./paths').bundledNodeDir(); } catch (_) { return ''; } })());
    const python = d.which('python3') || d.which('python') || (platform === 'win32' ? d.which('py') : '');
    return { git, node, python };
  }
  const systemToolsCheck = {
    id: 'system-tools',
    title: 'git, Node.js and Python on PATH',
    os: ['darwin', 'win32', 'linux'],
    auto: false,
    async check() {
      const t = findTools();
      const missing = Object.keys(t).filter((k) => !t[k]);
      if (!missing.length) return { ok: true, detail: 'git, node and python found.' };
      const first = missing[0];
      return {
        ok: false,
        level: missing.includes('git') ? 'fail' : 'warn',
        manual: true,
        action: 'Install guide',
        detail: 'Not found on PATH: ' + missing.join(', ') + '. Akron does not install system packages for you.',
        hint: missing.map((m) => m + ':  ' + (INSTALL_HINTS[m][platform] || INSTALL_HINTS[m].linux)).join('\n'),
        link: INSTALL_HINTS[first].link,
      };
    },
    async fix() {
      const t = findTools();
      const missing = Object.keys(t).filter((k) => !t[k]);
      if (!missing.length) return { ok: true, detail: 'All three are installed.' };
      const link = INSTALL_HINTS[missing[0]].link;
      if (typeof deps.openExternal === 'function') { try { await deps.openExternal(link); } catch (_) {} }
      return { ok: false, manual: true, detail: 'Opened the install page for ' + missing[0] + '. Install it, restart Akron Code, then run diagnostics again.' };
    },
  };

  // ---- disk space & chat storage -------------------------------------------
  const diskCheck = {
    id: 'disk-space',
    title: 'Free disk space',
    os: ['darwin', 'win32', 'linux'],
    auto: false,
    async check() {
      const free = d.freeBytes(home);
      if (free == null) return { ok: true, skipped: true, detail: 'Could not read free space on this system.' };
      if (free >= LOW_DISK_BYTES) return { ok: true, detail: fmtBytes(free) + ' free on the drive that holds your Akron data.' };
      return {
        ok: false,
        level: free < CRITICAL_DISK_BYTES ? 'fail' : 'warn',
        manual: true,
        action: 'Open data folder',
        detail: 'Only ' + fmtBytes(free) + ' free. Chats, checkpoints and runtime updates can fail to save. Free some space; Akron will not delete your files for you.',
      };
    },
    async fix() {
      if (typeof deps.openPath === 'function') { try { await deps.openPath(home); } catch (_) {} }
      return { ok: false, manual: true, detail: 'Opened ' + home + '. Large folders are usually media-cache, checkpoints and old runtimes.' };
    },
  };
  const chatStorageCheck = {
    id: 'chat-storage',
    title: 'Chat storage',
    os: ['darwin', 'win32', 'linux'],
    auto: false,
    async check(ctx = {}) {
      const s = ctx.storage;
      if (!s || !Number(s.quota)) return { ok: true, skipped: true, detail: 'Measured from the app window when you run diagnostics.' };
      const ratio = Number(s.usage || 0) / Number(s.quota);
      const big = Number(s.archivableChats || 0);
      const base = 'Chats use ' + fmtBytes(s.usage) + ' of ' + fmtBytes(s.quota) + ' (' + Math.round(ratio * 100) + '%)';
      if (ratio < RENDERER_STORAGE_WARN) return { ok: true, detail: base + '.' };
      return {
        ok: false,
        level: ratio >= 0.95 ? 'fail' : 'warn',
        manual: !big,
        action: big ? 'Archive older messages' : undefined,
        rendererFix: big ? 'archive-chats' : undefined,
        detail: base + '. Older messages get trimmed when this fills up.' + (big ? ' ' + big + ' chat' + (big === 1 ? ' keeps' : 's keep') + ' compacted history in app storage that can move to the on-disk archive (nothing is deleted; "Restore full history" still works).' : ' Compact long chats (/compact) or export and delete chats you no longer need.'),
      };
    },
    async fix() {
      return { ok: false, manual: true, detail: 'This one is handled in the app window: use "Archive older messages".' };
    },
  };

  // ---- OS specific ----------------------------------------------------------
  const MAC_PANES = {
    screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  };
  async function macMissing() {
    if (typeof deps.macPermissions !== 'function') return null;
    const p = (await deps.macPermissions()) || {};
    if (!p.screen && p.accessibility === undefined) return null; // status unknown: say so, do not guess
    const missing = [];
    if (p.screen && p.screen !== 'granted') missing.push('screen');
    if (p.accessibility === false) missing.push('accessibility');
    return missing;
  }
  const macPermissionsCheck = {
    id: 'mac-permissions',
    title: 'macOS permissions for Computer Use',
    os: ['darwin'],
    auto: false,
    async check() {
      const feats = typeof deps.features === 'function' ? (deps.features() || {}) : {};
      if (feats.computerUse === false) return { ok: true, detail: 'Computer Use is off, so no permission is needed.' };
      const missing = await macMissing();
      if (!missing) return { ok: true, skipped: true, detail: 'Permission status not available in this process.' };
      if (!missing.length) return { ok: true, detail: 'Screen Recording and Accessibility are granted.' };
      const names = missing.map((m) => (m === 'screen' ? 'Screen Recording' : 'Accessibility'));
      return { ok: false, level: 'warn', manual: true, action: 'Open System Settings', detail: names.join(' and ') + ' not granted. Computer Use cannot ' + (missing.includes('screen') ? 'see the screen' : 'click or type') + ' until you allow Akron Code in System Settings → Privacy & Security.' };
    },
    async fix() {
      const missing = (await macMissing()) || [];
      if (!missing.length) return { ok: true, detail: 'Both permissions are granted.' };
      if (typeof deps.openExternal === 'function') { try { await deps.openExternal(MAC_PANES[missing[0]]); } catch (_) {} }
      return { ok: false, manual: true, detail: 'Opened Privacy & Security → ' + (missing[0] === 'screen' ? 'Screen Recording' : 'Accessibility') + '. Turn on Akron Code there, then restart the app.' + (missing.length > 1 ? ' Run the fix again for the other permission.' : '') };
    },
  };
  const LIBFUSE_DIRS = ['/usr/lib', '/usr/lib64', '/lib', '/lib64', '/usr/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu', '/lib/x86_64-linux-gnu', '/lib/aarch64-linux-gnu', '/usr/lib/arm-linux-gnueabihf'];
  const linuxFuseCheck = {
    id: 'linux-fuse',
    title: 'libfuse2 for the AppImage',
    os: ['linux'],
    auto: false,
    async check() {
      const found = LIBFUSE_DIRS.some((dir) => d.exists(path.join(dir, 'libfuse.so.2')));
      if (found) return { ok: true, detail: 'libfuse2 is installed.' };
      return {
        ok: false,
        level: 'warn',
        manual: true,
        action: 'Install guide',
        detail: 'libfuse2 was not found. The Akron Code AppImage needs it to start (the .deb build does not).',
        hint: 'Debian / Ubuntu / Kali:  sudo apt install libfuse2      (Ubuntu 24.04+: sudo apt install libfuse2t64)\nFedora:  sudo dnf install fuse-libs\nArch:  sudo pacman -S fuse2\nWithout it:  ./Akron-Code.AppImage --appimage-extract-and-run',
        link: 'https://github.com/AppImage/AppImageKit/wiki/FUSE',
      };
    },
    async fix() {
      if (typeof deps.openExternal === 'function') { try { await deps.openExternal('https://github.com/AppImage/AppImageKit/wiki/FUSE'); } catch (_) {} }
      return { ok: false, manual: true, detail: 'Opened the FUSE install notes. Akron does not run sudo for you.' };
    },
  };
  const windowsCheck = {
    id: 'windows-paths',
    title: 'Windows long paths & SmartScreen',
    os: ['win32'],
    auto: false,
    async check() {
      const r = await d.exec('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled']);
      const on = /LongPathsEnabled\s+REG_DWORD\s+0x1\b/i.test(r.stdout || '');
      const smart = 'If SmartScreen blocks the installer or a bundled CLI, choose "More info" → "Run anyway" (the build is signed by AkronLogic); do not turn SmartScreen off.';
      if (on) return { ok: true, detail: 'Long paths are enabled. ' + smart };
      return {
        ok: false,
        level: 'warn',
        manual: true,
        action: 'How to enable',
        detail: 'Long paths (over 260 characters) are off: deep node_modules folders and git checkouts can fail. ' + smart,
        hint: 'In an Administrator PowerShell:\nNew-ItemProperty -Path "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem" -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force\ngit config --global core.longpaths true',
        link: 'https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation',
      };
    },
    async fix() {
      if (typeof deps.openExternal === 'function') { try { await deps.openExternal('https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation'); } catch (_) {} }
      return { ok: false, manual: true, detail: 'Opened the Microsoft guide. Changing this needs an Administrator; Akron does not elevate itself.' };
    },
  };

  // Project folders / plugin repos reachable (catches a drive that was unplugged).
  const foldersCheck = require('./doctor-folders').createFolderCheck({
    folders: deps.folders || (() => require('./doctor-folders').defaultFolders(home)),
  });
  const ALL = [
    dataDirCheck, foldersCheck, stateFilesCheck, staleLocksCheck, runtimesCheck, portsCheck, mcpCheck,
    browserExtCheck, orphansCheck, chatArchiveCheck, systemToolsCheck, diskCheck, chatStorageCheck,
    macPermissionsCheck, linuxFuseCheck, windowsCheck,
  ];
  const checks = ALL.filter((c) => c.os.includes(platform));

  // ---- log & state ----------------------------------------------------------
  function log(entry) {
    try {
      mkdirp(doctorDir);
      try { if (fs.statSync(logFile).size > LOG_MAX_BYTES) fs.renameSync(logFile, logFile + '.1'); } catch (_) {}
      fs.appendFileSync(logFile, JSON.stringify({ ts: new Date(now()).toISOString(), ...entry }) + '\n', { mode: 0o600 });
    } catch (_) {}
  }
  function readLog(limit = 100) {
    try {
      const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
      return lines.slice(-limit).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
    } catch (_) { return []; }
  }
  function loadState() { const s = readJSON(stateFile, {}); return (s && typeof s === 'object') ? s : {}; }
  function saveState(patch) { try { writeJSON(stateFile, { ...loadState(), ...patch }); } catch (_) {} }

  function withTimeout(promise, ms, label) {
    let t;
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + ' timed out')), ms); if (t.unref) t.unref(); }),
    ]).finally(() => clearTimeout(t));
  }
  function shape(c, r) {
    const res = r || {};
    const status = res.ok ? 'ok' : (res.level === 'warn' ? 'warn' : 'fail');
    return {
      id: c.id, title: c.title, auto: !!c.auto, status,
      skipped: !!res.skipped, manual: !!res.manual, action: res.action || '', rendererFix: res.rendererFix || '',
      detail: String(res.detail || ''), hint: res.hint || '', link: res.link || '',
    };
  }
  async function runCheck(c, ctx) {
    try { return shape(c, await withTimeout(c.check(ctx), CHECK_TIMEOUT_MS, c.title)); } catch (e) {
      return shape(c, { ok: false, level: 'warn', manual: true, detail: 'Check could not run: ' + String((e && e.message) || e) });
    }
  }

  /**
   * Run checks. `fix`: 'none' (report), 'auto' (repair auto:true checks only),
   * 'all' (repair everything that does not need a manual step), or a check id.
   */
  async function run({ ids = null, fix = 'none', context = {}, trigger = 'manual' } = {}) {
    runStamp = '';
    const list = checks.filter((c) => !ids || ids.includes(c.id));
    const results = [];
    for (const c of list) {
      let r = await runCheck(c, context); // eslint-disable-line no-await-in-loop
      const wants = r.status !== 'ok' && (fix === c.id || (fix === 'all' && !r.manual && !r.rendererFix) || (fix === 'auto' && c.auto && !r.manual));
      if (wants) {
        let f;
        try { f = await withTimeout(c.fix({ ...context, auto: fix === 'auto' }), FIX_TIMEOUT_MS, c.title + ' fix'); } catch (e) { f = { ok: false, detail: 'Fix failed: ' + String((e && e.message) || e) }; } // eslint-disable-line no-await-in-loop
        const before = r.detail;
        r = await runCheck(c, context); // eslint-disable-line no-await-in-loop
        r.fixTried = true;
        r.fixed = r.status === 'ok';
        r.found = before;
        r.fixDetail = String((f && f.detail) || '');
        log({ trigger, id: c.id, found: before, fixed: r.fixed, fixDetail: r.fixDetail });
      } else if (r.status !== 'ok' && trigger !== 'manual') {
        log({ trigger, id: c.id, found: r.detail, fixed: false });
      }
      results.push(r);
    }
    pruneBackups();
    const fixed = results.filter((r) => r.fixed);
    const summary = {
      ok: results.every((r) => r.status === 'ok'),
      total: results.length,
      problems: results.filter((r) => r.status !== 'ok').length,
      fixed: fixed.length,
      at: now(),
      trigger,
      platform,
    };
    if (fixed.length) saveState({ lastFixed: { at: now(), trigger, items: fixed.map((r) => ({ id: r.id, title: r.title, detail: r.fixDetail })) } });
    return { ...summary, results };
  }

  /** Startup pass: only auto:true checks, rate-limited, never throws. */
  async function autoRun({ trigger = 'startup', force = false } = {}) {
    const st = loadState();
    if (!force && st.lastAuto && now() - Number(st.lastAuto) < AUTO_MIN_INTERVAL_MS) return { ok: true, skipped: true, reason: 'rate-limited', results: [], fixed: 0 };
    saveState({ lastAuto: now() });
    try {
      return await run({ ids: checks.filter((c) => c.auto).map((c) => c.id), fix: 'auto', trigger });
    } catch (e) {
      log({ trigger, error: String((e && e.message) || e) });
      return { ok: false, results: [], fixed: 0, error: String((e && e.message) || e) };
    }
  }

  /** After a turn failed: run only the checks the error points at (auto ones repair). */
  async function onError(text) {
    const wanted = classifyEnvError(text).filter((id) => checks.some((c) => c.id === id));
    if (!wanted.length) return { ok: true, matched: [], results: [], fixed: 0 };
    const st = loadState();
    const seen = (st.errorRuns && typeof st.errorRuns === 'object') ? st.errorRuns : {};
    const due = wanted.filter((id) => !seen[id] || now() - Number(seen[id]) >= ERROR_COOLDOWN_MS);
    if (!due.length) return { ok: true, matched: wanted, skipped: true, reason: 'rate-limited', results: [], fixed: 0 };
    for (const id of due) seen[id] = now();
    saveState({ errorRuns: seen });
    const res = await run({ ids: due, fix: 'auto', trigger: 'turn-error' });
    return { ...res, matched: wanted };
  }

  function status() {
    const st = loadState();
    return { lastAuto: st.lastAuto || 0, lastFixed: st.lastFixed || null, logFile, backupsDir, log: readLog(40) };
  }

  return {
    checks,
    list: () => checks.map((c) => ({ id: c.id, title: c.title, auto: !!c.auto, os: c.os })),
    run, autoRun, onError, status, readLog,
    paths: { home, userData, doctorDir, backupsDir, lastGoodDir, logFile, stateFile },
    _rewriteArchive: rewriteArchive, // tests
  };
}

module.exports = {
  createDoctor, classifyEnvError, whichOnPath, portBusy, portOwner, listProcesses, isPidAlive, freeBytes, runProcess,
  INSTALL_HINTS, PROTECTED_RE, EXT_BRIDGE_PORT, TOOL_BRIDGE_PORTS, AUTO_MIN_INTERVAL_MS, ERROR_COOLDOWN_MS,
};
