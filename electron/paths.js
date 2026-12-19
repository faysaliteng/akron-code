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

let cachedNodeBinary = null;
/**
 * Locate a real Node.js CLI executable (never the packaged Electron binary,
 * where RunAsNode is disabled by hardened fuses).
 */
function resolveNodeBinary({ force = false } = {}) {
  const fs = require('fs');
  if (!force && cachedNodeBinary && fs.existsSync(cachedNodeBinary)) return cachedNodeBinary;
  const isExecutableFile = (p) => {
    try {
      if (!p || /\.app\/Contents\/MacOS\//i.test(String(p))) return false;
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
  const home = os.homedir();
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(path.join(localApp, 'Volta', 'bin', 'node.exe'), 'C:\\Program Files\\nodejs\\node.exe');
  } else {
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
  for (const cand of candidates) {
    const clean = path.normalize(String(cand || ''));
    if (isExecutableFile(clean)) {
      cachedNodeBinary = clean;
      return clean;
    }
  }
  return null;
}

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
  roots.push(path.join(__dirname, '..', 'vendor', 'runtimes', 'node')); // running from source
  for (const r of roots) {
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
  roots.push(path.join(__dirname, '..', 'vendor', 'runtimes', 'git'));
  for (const r of roots) {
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
  roots.push(path.join(__dirname, '..', 'vendor', 'runtimes', 'python'));
  for (const r of roots) {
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

/** Start-up: the shipped Git and Python stand in where the computer's own cannot run. */
function ensureTools(env = process.env) {
  const out = {};
  try { out.git = ensureGit(env); } catch (_) {}
  try { out.python = ensurePython(env); } catch (_) {}
  return out;
}

module.exports = { expandPath, userHome, resolvePath, ensureDir, defaultPosixShell, resolveNodeBinary, bundledNodeDir, appendBundledNode, bundledGitRoot, bundledGitEnv, systemGitUsable, ensureGit, bundledPythonDir, systemPythonUsable, ensurePython, ensureTools, appleShimRuns, homeDir: () => os.homedir() };
