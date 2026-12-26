'use strict';
// Path helpers shared by the tool executors. Centralizes `~` / env-var expansion
// so every file tool (Read/Write/Edit/Glob/Grep/Cd/Bash cwd) treats `~/Desktop`
// the same way the shell does — the root cause of "the app can't access local
// folders".

const os = require('os');
const path = require('path');

/**
 * Expand a user-facing path string:
 *   ~            -> home
 *   ~/foo        -> home/foo
 *   ~user/foo    -> that user's home (only when it exists; see userHome)
 *   $HOME, ${VAR}-> env value
 * Returns the original string if it's not a path (e.g. glob pattern).
 */
function expandPath(p) {
  if (p == null) return p;
  let s = String(p).trim();
  if (!s) return s;
  // `~` alone or leading `~/`
  if (s === '~') return os.homedir();
  if (s.startsWith('~/')) return path.join(os.homedir(), s.slice(2));
  if (s.startsWith('~\\') && path.sep === '\\') return path.join(os.homedir(), s.slice(2));
  // `~username/...`
  const tildeUser = /^~([A-Za-z0-9._-]+)([\\/].*)?$/.exec(s); // not `~$doc.docx` (an Office lock file)
  if (tildeUser) {
    const home = userHome(tildeUser[1]);
    // An unknown user stays as written: a relative folder named `~backup` or `~old` is just a folder.
    if (home) return path.join(home, tildeUser[2] ? tildeUser[2].slice(1) : '');
    return s;
  }
  // env vars, both $VAR and ${VAR}
  s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => {
    const v = process.env[a || b];
    // An unset name stays as written: `app/routes/users.$userId.tsx` is a file name, and turning it into
    // `users..tsx` made Write create the wrong file (hunt, 12 Dec 2026).
    return v != null ? v : m;
  });
  return s;
}

/**
 * The home folder of the user named in `~name`, or '' when there is none. The current user is os.homedir(); another
 * user's home sits beside it (/Users/<name> on macOS, /home/<name> on Linux, C:\\Users\\<name> on Windows), and
 * `~root` is /root on Linux. It used to be a hard-coded /Users/<name> on every OS (hunt 58).
 */
function userHome(name, { platform = process.platform, homedir = os.homedir(), username = null, exists = null } = {}) {
  const n = String(name || '');
  if (!/^[A-Za-z0-9._-]+$/.test(n) || n === '.' || n === '..') return '';
  let me = username;
  if (me == null) { try { me = os.userInfo().username; } catch (_) { me = process.env.USER || process.env.USERNAME || ''; } }
  const same = platform === 'win32' || platform === 'darwin' ? String(me).toLowerCase() === n.toLowerCase() : String(me) === n;
  if (me && same) return homedir;
  const P = platform === 'win32' ? path.win32 : path.posix;
  const isDir = exists || ((p) => { try { return require('fs').statSync(p).isDirectory(); } catch (_) { return false; } });
  const candidates = [];
  if (platform !== 'win32' && n === 'root') candidates.push(platform === 'darwin' ? '/var/root' : '/root');
  candidates.push(P.join(P.dirname(homedir), n));
  if (platform === 'darwin') candidates.push(P.join('/Users', n));
  else if (platform === 'win32') candidates.push(P.join(process.env.SystemDrive || 'C:', '\\Users', n));
  else candidates.push(P.join('/home', n));
  for (const c of candidates) if (isDir(c)) return c;
  return '';
}

/** Resolve a (possibly relative / tilde) path against a cwd. */
function resolvePath(p, cwd) {
  if (!p) throw new Error('path required');
  const expanded = expandPath(p);
  if (path.isAbsolute(expanded)) return path.normalize(expanded);
  return path.resolve(expandPath(cwd) || process.cwd(), expanded);
}

/** Ensure a directory exists (mkdir -p), returning its resolved path. */
function ensureDir(p, cwd) {
  const resolved = resolvePath(p, cwd);
  require('fs').mkdirSync(resolved, { recursive: true });
  return resolved;
}

let cachedPosixShell = null;
function defaultPosixShell() {
  if (cachedPosixShell) return cachedPosixShell;
  const fs = require('fs');
  for (const cand of ['/bin/zsh', '/usr/bin/zsh', '/bin/bash', '/usr/bin/bash', '/bin/sh']) {
    try { if (fs.existsSync(cand)) { cachedPosixShell = cand; return cand; } } catch (_) {}
  }
  cachedPosixShell = '/bin/sh';
  return cachedPosixShell;
}

/** The folder of a part that was fetched on this computer (parts.js), or ''. */
function partDir(id) { try { return require('./parts').dirOf(id); } catch (_) { return ''; } }

/**
 * The Rust version (docs/RUST-PORT.md) runs its back end in a Node of its own, akron-node beside the program: a whole
 * Node, but without npm. Its path there; '' in Electron, whose own program is no Node, and when run from source.
 */
function appNode() { const p = String(process.execPath || ''); return !process.versions.electron && /(^|[\\/])akron-node(\.exe)?$/i.test(p) ? p : ''; }

let cachedNodeBinary = null;
/**
 * Locate a real Node.js CLI executable (never the packaged Electron binary,
 * where RunAsNode is disabled by hardened fuses; the Rust version's akron-node is one). standIn: on a computer without
 * one, the stand-in that fetches Node and becomes it (parts.js) instead of null.
 */
function resolveNodeBinary({ force = false, standIn = false } = {}) {
  const fs = require('fs');
  if (!force && cachedNodeBinary && fs.existsSync(cachedNodeBinary)) return cachedNodeBinary;
  const isExecutableFile = (p) => {
    try {
      if (!p || (p !== appNode() && /\.app\/Contents\/MacOS\//i.test(String(p)))) return false;
      const st = fs.statSync(p);
      return st.isFile();
    } catch (_) {
      return false;
    }
  };
  const candidates = [];
  if (process.env.AKRON_NODE_BINARY) candidates.push(process.env.AKRON_NODE_BINARY);
  if (!process.versions.electron && process.execPath) candidates.push(process.execPath);
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  if (process.resourcesPath) {
    candidates.push(
      path.join(process.resourcesPath, 'runtimes', 'node', 'bin', exeName),
      path.join(process.resourcesPath, 'runtimes', 'node', exeName),
    );
  }
  const fetched = partDir('node');
  if (fetched) candidates.push(process.platform === 'win32' ? path.join(fetched, exeName) : path.join(fetched, 'bin', exeName));
  const home = os.homedir();
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(path.join(localApp, 'Volta', 'bin', 'node.exe'), 'C:\\Program Files\\nodejs\\node.exe');
  } else if (!isBare()) {
    candidates.push(
      '/opt/homebrew/bin/node',
      '/usr/local/bin/node',
      path.join(home, '.volta', 'bin', 'node'),
      '/usr/bin/node',
    );
    try {
      const nvmDir = path.join(home, '.nvm', 'versions', 'node');
      if (fs.existsSync(nvmDir)) {
        const vers = fs.readdirSync(nvmDir).sort().reverse();
        for (const v of vers) candidates.push(path.join(nvmDir, v, 'bin', 'node'));
      }
    } catch (_) {}
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, exeName));
  }
  const standInsAt = path.join(require('./parts').root(), 'bin') + path.sep;
  for (const cand of candidates) {
    const clean = path.normalize(String(cand || ''));
    if (!clean.startsWith(standInsAt) && isExecutableFile(clean)) {
      cachedNodeBinary = clean;
      return clean;
    }
  }
  return (standIn && require('./parts').standInFor('node')) || null;
}

/** Running from source: where the vendor scripts put what a full package carries. A test brings a folder of its own (AKRON_VENDOR_DIR). */
const sourceVendor = () => process.env.AKRON_VENDOR_DIR || path.join(__dirname, '..', 'vendor');

/**
 * The folder of the Node runtime shipped inside the app (scripts/vendor-node.js),
 * holding `node` and `npm` (bin/ on macOS and Linux, the top folder on Windows).
 * '' when this build has none.
 */
function bundledNodeDir() {
  const fs = require('fs');
  const isWin = process.platform === 'win32';
  const roots = [];
  if (process.env.AKRON_BUNDLED_NODE_ROOT) roots.push(process.env.AKRON_BUNDLED_NODE_ROOT);
  if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'runtimes', 'node'));
  roots.push(partDir('node'));
  roots.push(path.join(sourceVendor(), 'runtimes', 'node')); // running from source
  for (const r of roots.filter(Boolean)) {
    const dir = isWin ? r : path.join(r, 'bin');
    try { if (fs.statSync(path.join(dir, isWin ? 'node.exe' : 'node')).isFile()) return dir; } catch (_) {}
  }
  return '';
}

/**
 * Append the bundled Node folder to an env's PATH (at the END, so a Node the user
 * installed still wins). A new computer has no Node: without this the bundled
 * Gemini, Kimi and Copilot CLIs, the language servers, npm and an agent's
 * `npm run dev` all failed there. Mutates and returns `env`.
 */
function appendBundledNode(env, extraDirs = []) {
  const e = env || {};
  const isWin = process.platform === 'win32';
  const key = isWin && e.Path && !e.PATH ? 'Path' : 'PATH';
  const sep = isWin ? ';' : path.delimiter;
  const parts = String(e[key] || '').split(sep).filter(Boolean);
  for (const d of [bundledNodeDir(), ...extraDirs]) if (d && !parts.includes(d)) parts.push(d);
  e[key] = parts.join(sep);
  return e;
}

/** The portable Git shipped inside the app (scripts/vendor-git.js), or ''. */
function bundledGitRoot() {
  const fs = require('fs');
  const isWin = process.platform === 'win32';
  const roots = [];
  if (process.env.AKRON_BUNDLED_GIT_ROOT) roots.push(process.env.AKRON_BUNDLED_GIT_ROOT);
  if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'runtimes', 'git'));
  roots.push(partDir('git'));
  roots.push(path.join(sourceVendor(), 'runtimes', 'git'));
  for (const r of roots.filter(Boolean)) {
    try { if (fs.statSync(path.join(r, isWin ? path.join('cmd', 'git.exe') : path.join('bin', 'git'))).isFile()) return r; } catch (_) {}
  }
  return '';
}

/**
 * The environment the portable Git needs (it cannot find its helpers, templates
 * or HTTPS support from its own location). Put FIRST on PATH: it is only used
 * when the computer's own Git cannot run. Mutates and returns `env`.
 */
function bundledGitEnv(root, env) {
  const e = env || {};
  const isWin = process.platform === 'win32';
  const key = isWin && e.Path && !e.PATH ? 'Path' : 'PATH';
  const sep = isWin ? ';' : path.delimiter;
  // Windows: cmd\git.exe is Git for Windows' launcher and finds its own helpers;
  // its usr\bin (sh, cp, find…) stays off PATH so Windows commands keep working.
  const first = isWin ? [path.join(root, 'cmd')] : [path.join(root, 'bin')];
  const rest = String(e[key] || '').split(sep).filter((d) => d && !first.includes(d));
  e[key] = [...first, ...rest].join(sep);
  if (!isWin) {
    e.GIT_EXEC_PATH = path.join(root, 'libexec', 'git-core');
    e.GIT_TEMPLATE_DIR = path.join(root, 'share', 'git-core', 'templates');
    e.GIT_CONFIG_SYSTEM = path.join(root, 'etc', 'gitconfig');
    e.PREFIX = root;
    const ca = path.join(root, 'ssl', 'cacert.pem');
    try { if (require('fs').existsSync(ca)) e.GIT_SSL_CAINFO = ca; } catch (_) {}
  }
  return e;
}

/**
 * Can the computer's own Git run? On a Mac without the developer tools the only
 * git is /usr/bin/git, a stub that opens an install dialog instead of running.
 */
function systemGitUsable({ platform = process.platform, env = process.env, which = null, xcodeSelectOk = null } = {}) {
  const fs = require('fs');
  const isWin = platform === 'win32';
  const finder = which || ((b) => {
    for (const d of String(env.PATH || env.Path || '').split(isWin ? ';' : path.delimiter).filter(Boolean)) {
      for (const ext of isWin ? ['.exe', '.cmd', ''] : ['']) {
        const p = path.join(d, b + ext);
        try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
      }
    }
    return '';
  });
  const found = finder('git');
  if (!found) return false;
  if (platform !== 'darwin' || found !== '/usr/bin/git') return true;
  if (typeof xcodeSelectOk === 'function') return Boolean(xcodeSelectOk());
  return appleShimRuns('git');
}

/**
 * Whether a macOS /usr/bin stub (git, python3) can really run. A developer folder
 * must be selected (without one the stub opens an install dialog), and `xcrun`
 * must find the tool: after Xcode is installed and before its licence is accepted,
 * `xcode-select -p` succeeds but every stub exits 69 ("You have not agreed to the
 * Xcode license agreements"), which left the IDE terminal unable to start (3 Dec).
 */
function appleShimRuns(tool, run = null) {
  const exec = run || ((cmd, args) => require('child_process').spawnSync(cmd, args, { timeout: 5000, stdio: 'ignore' }).status);
  try {
    if (exec('/usr/bin/xcode-select', ['-p']) !== 0) return false;
    return exec('/usr/bin/xcrun', ['--find', tool]) === 0;
  } catch (_) { return false; }
}

/**
 * Called once at start-up: when the computer's own Git cannot run and the app
 * ships one, every git call from then on (team worktrees, checkpoints, review,
 * the IDE) uses the shipped Git. Returns what it did.
 */
function ensureGit(env = process.env, opts = {}) {
  if (systemGitUsable({ env, ...opts })) return { using: 'system' };
  const root = opts.root !== undefined ? opts.root : bundledGitRoot();
  if (!root) return { using: 'none' };
  bundledGitEnv(root, env);
  return { using: 'bundled', root };
}

/** The folder holding the shipped Python (scripts/vendor-python.js), or ''. */
function bundledPythonDir() {
  const fs = require('fs');
  const isWin = process.platform === 'win32';
  const roots = [];
  if (process.env.AKRON_BUNDLED_PYTHON_ROOT) roots.push(process.env.AKRON_BUNDLED_PYTHON_ROOT);
  if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'runtimes', 'python'));
  roots.push(partDir('python'));
  roots.push(path.join(sourceVendor(), 'runtimes', 'python'));
  for (const r of roots.filter(Boolean)) {
    const dir = isWin ? r : path.join(r, 'bin');
    try { if (fs.statSync(path.join(dir, isWin ? 'python.exe' : 'python3')).isFile()) return dir; } catch (_) {}
  }
  return '';
}

/**
 * Can the computer's own Python run? Not on a Mac without developer tools (the
 * /usr/bin/python3 stub opens an install dialog), nor on Windows when the only
 * python.exe is the Microsoft Store alias in WindowsApps (it opens the Store).
 */
function systemPythonUsable({ platform = process.platform, env = process.env, which = null, xcodeSelectOk = null } = {}) {
  const fs = require('fs');
  const isWin = platform === 'win32';
  const finder = which || ((b) => {
    for (const d of String(env.PATH || env.Path || '').split(isWin ? ';' : path.delimiter).filter(Boolean)) {
      if (isWin && /\\WindowsApps\\?$/i.test(d)) continue;
      for (const ext of isWin ? ['.exe', ''] : ['']) {
        const p = path.join(d, b + ext);
        try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
      }
    }
    return '';
  });
  const found = finder('python3') || finder('python') || (isWin ? finder('py') : '');
  if (!found || (isWin && /\\WindowsApps\\/i.test(found))) return false;
  if (platform !== 'darwin' || found !== '/usr/bin/python3') return true;
  if (typeof xcodeSelectOk === 'function') return Boolean(xcodeSelectOk());
  return appleShimRuns('python3');
}

/** Put the shipped Python first on PATH when the computer's own cannot run. */
function ensurePython(env = process.env, opts = {}) {
  if (systemPythonUsable({ env, ...opts })) return { using: 'system' };
  const dir = opts.dir !== undefined ? opts.dir : bundledPythonDir();
  if (!dir) return { using: 'none' };
  const isWin = (opts.platform || process.platform) === 'win32';
  const key = isWin && env.Path && !env.PATH ? 'Path' : 'PATH';
  const sep = isWin ? ';' : path.delimiter;
  env[key] = [dir, ...String(env[key] || '').split(sep).filter((d) => d && d !== dir)].join(sep);
  return { using: 'bundled', dir };
}

/** Folders of PATH with this computer's own programs: Akron Code's stand-ins and the parts it fetched (parts.js) are none, its links to Homebrew's (own/) are. */
function ownPath(env, more = []) {
  const isWin = process.platform === 'win32';
  const root = require('./parts').root() + path.sep;
  return [...String(env.PATH || env.Path || '').split(isWin ? ';' : path.delimiter), ...more].filter((d) => d && (!d.startsWith(root) || d.startsWith(path.join(root, 'own') + path.sep)));
}

/** A command in one of these folders, or ''. */
function findIn(dirs, names, isWin = process.platform === 'win32') {
  for (const d of dirs) for (const n of names) for (const ext of isWin ? ['.exe', '.cmd'] : ['']) {
    const p = path.join(d, n + ext);
    try { if (!(isWin && /\\WindowsApps\\?$/i.test(d)) && require('fs').statSync(p).isFile()) return p; } catch (_) {}
  }
  return '';
}

// An app opened from the Finder has a short PATH: Homebrew's and MacPorts' programs are on the computer all the same.
const MORE_DIRS = process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'];
/** AKRON_PARTS_BARE=1: a try-out of the finished app behaves as on a computer without developer tools. */
const isBare = () => process.env.AKRON_PARTS_BARE === '1';

/** Puts `dir` first (or last) on PATH and takes the other folders in `out` off it. */
function setPath(env, dir, { last = false, out = [] } = {}) {
  const isWin = process.platform === 'win32';
  const key = isWin && env.Path && !env.PATH ? 'Path' : 'PATH';
  const sep = isWin ? ';' : path.delimiter;
  const rest = String(env[key] || '').split(sep).filter((d) => d && d !== dir && !out.includes(d));
  env[key] = (dir ? (last ? [...rest, dir] : [dir, ...rest]) : rest).join(sep);
}

/** A Mac's stub at /usr/bin comes before Homebrew's own on PATH: one link to the good one goes in front of it. */
function linkFirst(env, id, name, good) {
  const dir = path.join(require('./parts').root(), 'own', id);
  const link = path.join(dir, name);
  const fs = require('fs');
  fs.mkdirSync(dir, { recursive: true });
  let now = '';
  try { now = fs.readlinkSync(link); } catch (_) {}
  if (now !== good) { fs.rmSync(link, { force: true }); fs.symlinkSync(good, link); }
  setPath(env, dir);
}

/**
 * Start-up, and again when a part has arrived: who answers when something calls git, python3, node or ffmpeg? The
 * computer's own; else the app's or the fetched one; else a stand-in that fetches it (parts.js). Returns what it did.
 */
function ensureTools(env = process.env, opts = {}) {
  if (isBare()) opts = { moreDirs: [], xcodeSelectOk: () => false, ...opts };
  const parts = require('./parts');
  const out = {};
  const more = opts.moreDirs || MORE_DIRS;
  cachedNodeBinary = null;
  const stand = (id, on, last) => {
    const dir = path.join(parts.root(), 'bin', id);
    const d = parts.standIn(id, on);
    if (d) setPath(env, d, { last }); else setPath(env, '', { out: [dir] });
    return Boolean(d);
  };
  for (const [id, name, ensure, usable] of [['git', 'git', ensureGit, systemGitUsable], ['python', 'python3', ensurePython, systemPythonUsable]]) {
    try {
      const own = { ...opts, env: { ...env, PATH: ownPath(env).join(path.delimiter) } };
      let r = usable(own) ? { using: 'system' } : null;
      const good = !r && process.platform !== 'win32' ? findIn(more, [name]) : '';
      if (good) { linkFirst(env, id, name, good); r = { using: 'system' }; }
      if (!r) r = ensure(env, { ...opts, which: () => '' });
      if (stand(id, r.using === 'none')) r = { using: 'part' };
      out[id] = r;
    } catch (_) {}
  }
  try {
    const own = findIn(ownPath(env, more), ['node']);
    const have = own || bundledNodeDir();
    if (!own && partDir('node')) setPath(env, have, { last: true });
    out.node = { using: have ? 'here' : 'none' };
    if (stand('node', !have, true)) out.node = { using: 'part' };
  } catch (_) {}
  try {
    const have = require('./media-bins').here();
    if (partDir('ffmpeg')) setPath(env, partDir('ffmpeg'), { last: true });
    out.ffmpeg = { using: have ? 'here' : 'none' };
    if (stand('ffmpeg', !have, true)) out.ffmpeg = { using: 'part' };
  } catch (_) {}
  if (env === process.env) {
    if (!following) parts.events.on('part', (ev) => { if (ev.state === 'ready' || ev.state === 'gone') { try { ensureTools(process.env, following); } catch (_) {} } });
    following = opts;
  }
  return out;
}
let following = null;

/**
 * Folders a login shell must see first. On a Mac /etc/zprofile puts /usr/bin in front of everything it inherits, and
 * there the stubs for git and python3 only open an install dialog: a shell command gets these folders put back in front.
 */
function frontDirs(env = process.env) {
  if (process.platform === 'win32') return [];
  const dirs = String(env.PATH || '').split(path.delimiter);
  const mine = [path.join(require('./parts').root(), 'own') + path.sep, path.join(require('./parts').root(), 'bin', 'git'), path.join(require('./parts').root(), 'bin', 'python')];
  const real = [bundledGitRoot() && path.join(bundledGitRoot(), 'bin'), bundledPythonDir()].filter(Boolean);
  return dirs.slice(0, Math.max(0, dirs.indexOf('/usr/bin'))).filter((d) => real.includes(d) || mine.some((m) => d === m || (m.endsWith(path.sep) && d.startsWith(m))));
}

/** The command with those folders in front again; unchanged when the computer has its own Git and Python. */
function shellCommand(command, env = process.env) {
  const front = frontDirs(env);
  return front.length ? `export PATH=${front.map((d) => `'${d.replace(/'/g, `'\\''`)}'`).join(':')}:"$PATH"\n${command}` : command;
}

module.exports = { sourceVendor, isBare, expandPath, userHome, resolvePath, ensureDir, defaultPosixShell, resolveNodeBinary, appNode, bundledNodeDir, appendBundledNode, bundledGitRoot, bundledGitEnv, systemGitUsable, ensureGit, bundledPythonDir, systemPythonUsable, ensurePython, ensureTools, frontDirs, shellCommand, appleShimRuns, homeDir: () => os.homedir() };
