'use strict';
// Dev-server discovery for the built-in browser pane.
//
// Example's browser pane shows a "Dev server found … npm run dev  Vite :5173
// [Run]" card. That card is the difference between "the preview is empty" and
// "your server isn't up yet" — so the detection here is deliberately literal:
// read this project's package.json for a dev script, and TCP-probe the handful
// of ports the listed frameworks actually bind. Nothing is guessed: if no port
// answers and no script exists, `found` is false and the UI shows nothing.
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');

const CANDIDATES = [
  { port: 5173, framework: 'Vite' },
  { port: 5174, framework: 'Vite' },
  { port: 4321, framework: 'Astro' },
  { port: 3000, framework: 'Next.js' },
  { port: 3001, framework: 'Next.js' },
  { port: 4173, framework: 'Vite preview' },
  { port: 4200, framework: 'Angular' },
  { port: 8080, framework: 'dev server' },
  { port: 8000, framework: 'dev server' },
  { port: 8888, framework: 'Jupyter' },
];

const SCRIPT_ORDER = ['dev', 'start', 'serve', 'preview', 'watch'];

function probePort(port, host = '127.0.0.1', timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (_) {}
      resolve(v);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    try { sock.connect(port, host); } catch (_) { finish(false); }
  });
}

function readPackage(cwd) {
  if (!cwd) return null;
  try {
    const p = path.join(cwd, 'package.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    return null;
  }
}

function pickScript(pkg) {
  if (!pkg || !pkg.scripts) return null;
  for (const name of SCRIPT_ORDER) {
    if (typeof pkg.scripts[name] === 'string' && pkg.scripts[name].trim()) return name;
  }
  return null;
}

function frameworkFrom(pkg, port) {
  const hit = CANDIDATES.find((c) => c.port === port);
  const deps = Object.assign({}, (pkg && pkg.dependencies) || {}, (pkg && pkg.devDependencies) || {});
  const known = [
    ['next', 'Next.js'], ['vite', 'Vite'], ['astro', 'Astro'], ['@angular/core', 'Angular'],
    ['nuxt', 'Nuxt'], ['svelte', 'Svelte'], ['react-scripts', 'React'], ['gatsby', 'Gatsby'],
    ['vue', 'Vue'], ['webpack', 'Webpack'], ['parcel', 'Parcel'],
  ];
  for (const [dep, name] of known) if (deps[dep]) return name;
  // The port's usual framework is a guess; only use it when there is no
  // package.json to say otherwise (a plain Node server on :3000 is not Next.js).
  return hit && !pkg ? hit.framework : 'dev server';
}

// Who is listening, and where was it started? An open port only counts as
// "this project's dev server" when its process runs inside the project folder.
// Measured: FreeLLMAPI.app (cwd "/") on :3001 was shown as "npm run dev ·
// Next.js :3001", and Start refused to run the real server because a port was
// "already" up. Returns null when ownership cannot be read (Windows, no lsof):
// callers then keep the old port-only behaviour.
// Windows has no lsof and does not expose another process's working folder:
// list listeners with Get-NetTCPConnection and read each owner's command line;
// a dev server started from the project runs a script from inside it
// ("node C:\\proj\\node_modules\\vite\\bin\\vite.js").

function parseWindowsListeners(json) {
  let data;
  try { data = JSON.parse(String(json || '').trim() || '{}'); } catch (_) { return null; }
  const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const procs = new Map(arr(data.p).map((p) => [Number(p.ProcessId), p]));
  const rows = [];
  const seen = new Set();
  for (const c of arr(data.c)) {
    const pid = Number(c.OwningProcess) || 0;
    const port = Number(c.LocalPort) || 0;
    if (!pid || !port || seen.has(pid + ':' + port)) continue;
    seen.add(pid + ':' + port);
    const p = procs.get(pid) || {};
    rows.push({ pid, port, cwd: '', command: String(p.Name || '').replace(/\.exe$/i, ''), cmdline: String(p.CommandLine || '') });
  }
  return rows;
}

// Owner, 12 Dec 2026 ("on windows ... sometimes a powershell script runs ... hurting pc"): the status
// bar asked every minute, and each time PowerShell read EVERY process through WMI (Get-CimInstance
// Win32_Process wakes WmiPrvSE.exe). Now the listeners come from netstat (built in, no PowerShell,
// no WMI), and PowerShell runs only for a listening process Akron has not seen before, asking WMI
// for just those process ids. Its name and command line are remembered until the process stops
// listening, so with no new servers PowerShell never starts again.
const winProcCache = new Map(); // pid -> { command, cmdline }

/** `netstat -ano` -> [{ pid, port }] for TCP listeners. Uses the foreign address ":0", not the
 *  state word, because Windows translates "LISTENING". */
function parseNetstatListen(out) {
  const rows = [];
  const seen = new Set();
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+)\s+(\S+)\s+(?:\S+\s+)?(\d+)\s*$/i.exec(line);
    if (!m || !/:0$/.test(m[2])) continue;
    const port = Number((/:(\d+)$/.exec(m[1]) || [])[1]) || 0;
    const pid = Number(m[3]) || 0;
    if (!port || pid <= 4 || seen.has(pid + ':' + port)) continue;
    seen.add(pid + ':' + port);
    rows.push({ pid, port });
  }
  return rows;
}

/** PowerShell for only these process ids (a WQL filter, so WMI does not list every process). */
function winProcsPs(pids) {
  const filter = pids.map((p) => 'ProcessId=' + Number(p)).join(' OR ');
  return "$ErrorActionPreference='SilentlyContinue'; @(Get-CimInstance Win32_Process -Filter '" + filter + "' | Select-Object ProcessId, Name, CommandLine) | ConvertTo-Json -Compress";
}

function rememberWinProcs(json, asked) {
  // PowerShell failed or timed out (null, or cut-off JSON): remember nothing, so the next minute asks
  // again. Before, one slow start-up marked every listening process "unknown" until it stopped, and
  // the user's dev servers never showed in the status bar (found in review, 12 Dec 2026).
  if (json == null) return;
  let data = [];
  try { data = JSON.parse(String(json).trim() || '[]'); } catch (_) { return; }
  for (const p of Array.isArray(data) ? data : [data]) {
    if (p && p.ProcessId) winProcCache.set(Number(p.ProcessId), { command: String(p.Name || '').replace(/\.exe$/i, ''), cmdline: String(p.CommandLine || '') });
  }
  // Ids WMI did not answer (the process ended, or access denied) are not asked again.
  for (const pid of asked) if (!winProcCache.has(pid)) winProcCache.set(pid, { command: '', cmdline: '' });
}

function winRows(listen) {
  const live = new Set(listen.map((r) => r.pid));
  for (const pid of [...winProcCache.keys()]) if (!live.has(pid)) winProcCache.delete(pid);
  return listen.map((r) => ({ pid: r.pid, port: r.port, cwd: '', ...(winProcCache.get(r.pid) || { command: '', cmdline: '' }) }));
}

/**
 * Windows says nowhere in which folder a program works. `node dev.js` holds no path either, so a server that was started
 * from here was never found (seen on a Windows machine, 28 Dec 2026). Who is whose parent is known, though: what listens
 * below the `npm run` that this app started belongs to that project.
 */
const PARENTS_PS = "$ErrorActionPreference='SilentlyContinue'; @(Get-CimInstance -Query 'SELECT ProcessId, ParentProcessId FROM Win32_Process' | Select-Object ProcessId, ParentProcessId) | ConvertTo-Json -Compress";
function parentsOf(json) {
  let data = [];
  try { data = JSON.parse(String(json || '').trim() || '[]'); } catch (_) { return new Map(); }
  return new Map((Array.isArray(data) ? data : [data]).filter((p) => p && p.ProcessId).map((p) => [Number(p.ProcessId), Number(p.ParentProcessId) || 0]));
}
function isBelow(pid, roots, parents) {
  for (let p = Number(pid), i = 0; p > 4 && i < 32; p = parents.get(p) || 0, i++) if (roots.includes(p)) return true;
  return false;
}
let parentsCache = { at: 0, promise: null };
function parentsWindows(exec) {
  const now = Date.now();
  if (parentsCache.promise && now - parentsCache.at < OWNER_CACHE_MS) return parentsCache.promise;
  parentsCache = { at: now, promise: exec('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PARENTS_PS], 8000).then(parentsOf).catch(() => new Map()) };
  return parentsCache.promise;
}

function unseenPids(listen) {
  return [...new Set(listen.map((r) => r.pid))].filter((pid) => !winProcCache.has(pid)).slice(0, 60);
}

const NETSTAT_ARGS = ['-ano'];
const psArgs = (pids) => ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', winProcsPs(pids)];

/** Async form for the status bar: exec(cmd, args, timeoutMs) -> stdout string, or null on failure. */
async function windowsListeners(exec) {
  const out = await exec('netstat.exe', NETSTAT_ARGS, 5000);
  if (out == null) return null;
  const listen = parseNetstatListen(out);
  const ask = unseenPids(listen);
  if (ask.length) rememberWinProcs(await exec('powershell.exe', psArgs(ask), 8000), ask);
  return withStarted(winRows(listen), exec);
}
/** Rows below an `npm run` that this app started get the folder of that project, for everybody who asks for the ports. */
async function withStarted(rows, exec) {
  const roots = [...started].filter(([, pid]) => pid > 0).map(([key, pid]) => ({ pid, cwd: key.slice(0, key.lastIndexOf('::')) }));
  if (!roots.length || !rows.length) return rows;
  const parents = await parentsWindows(exec);
  return rows.map((r) => { const root = !r.cwd && roots.find((o) => isBelow(r.pid, [o.pid], parents)); return root ? { ...r, cwd: root.cwd } : r; });
}

function listenersByOwnerWindows({ exec = execFileSync } = {}) {
  const run = (cmd, args, timeout) => {
    try { return exec(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { return null; }
  };
  const out = run('netstat.exe', NETSTAT_ARGS, 5000);
  if (out == null) return null;
  const listen = parseNetstatListen(out);
  const ask = unseenPids(listen);
  if (ask.length) rememberWinProcs(run('powershell.exe', psArgs(ask), 8000), ask);
  return winRows(listen);
}

// A Windows command line that runs something from inside the project folder.
function cmdlineInProject(cmdline, projectCwd) {
  if (!cmdline || !projectCwd) return false;
  const P = /^[A-Za-z]:[\\/]/.test(String(projectCwd)) ? path.win32 : path;
  const norm = (s) => String(s).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const abs = P.resolve(projectCwd);
  const proj = norm(abs);
  if (!proj || proj === norm(P.parse(abs).root) || proj === norm(os.homedir())) return false;
  const line = norm(cmdline);
  const at = line.indexOf(proj);
  if (at < 0) return false;
  const next = line.charAt(at + proj.length);
  return next === '' || next === '/' || next === '"' || next === ' ' || next === "'";
}

function listenersByOwner() {
  if (process.platform === 'win32') return listenersByOwnerWindows();
  let out = '';
  try {
    out = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    if (e && typeof e.stdout === 'string' && e.stdout) out = e.stdout; else return null;
  }
  const byPid = parseLsofListen(out);
  if (!byPid.ports.size) return [];
  let cwdOut = '';
  try {
    cwdOut = execFileSync('lsof', ['-a', '-p', [...byPid.ports.keys()].join(','), '-d', 'cwd', '-Fpn'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    if (e && typeof e.stdout === 'string' && e.stdout) cwdOut = e.stdout; else return null;
  }
  return lsofRows(byPid, cwdOut);
}

/** `lsof -Fpcn` listeners -> { ports: Map(pid -> Set(port)), cmdOf: Map(pid -> command) }. */
function parseLsofListen(out) {
  const byPid = new Map(); // pid -> Set(ports)
  const cmdOf = new Map();
  let pid = 0;
  for (const line of out.split('\n')) {
    if (line[0] === 'p') { pid = Number(line.slice(1)) || 0; continue; }
    if (line[0] === 'c' && pid) { cmdOf.set(pid, line.slice(1)); continue; }
    if (line[0] === 'n' && pid) {
      const m = /:(\d+)$/.exec(line);
      if (m) { if (!byPid.has(pid)) byPid.set(pid, new Set()); byPid.get(pid).add(Number(m[1])); }
    }
  }
  return { ports: byPid, cmdOf };
}

/** Listener rows from parseLsofListen plus the `lsof -d cwd -Fpn` answer. */
function lsofRows(parsed, cwdOut) {
  const cwdOf = new Map();
  let pid = 0;
  for (const line of String(cwdOut || '').split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1)) || 0;
    else if (line[0] === 'n' && pid) cwdOf.set(pid, line.slice(1));
  }
  const rows = [];
  for (const [p, ports] of parsed.ports) for (const port of ports) rows.push({ pid: p, port, cwd: cwdOf.get(p) || '', command: parsed.cmdOf.get(p) || '' });
  return rows;
}

/** execFile -> stdout text, or null when it failed with no output (lsof exits 1 with a partial answer). */
function execText(cmd, args, timeout) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        const out = typeof stdout === 'string' ? stdout : '';
        resolve(err ? (out ? out : null) : out);
      });
    } catch (_) { resolve(null); }
  });
}

// Hunt 58 (d7): detect() ran listenersByOwner() (two `lsof` calls of up to 2 s each, netstat + PowerShell on Windows)
// with execFileSync on the main thread, and start() calls detect() every 500 ms for 25 s: each call froze the window.
// detect() now asks asynchronously, and one answer is shared for OWNER_CACHE_MS (parallel callers wait on the same one).
const OWNER_CACHE_MS = 2000;
let ownerCache = { at: 0, promise: null };
async function listenersByOwnerAsync({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && ownerCache.promise && now - ownerCache.at < OWNER_CACHE_MS) return ownerCache.promise;
  const exec = deps.execText;
  const promise = (async () => {
    if (process.platform === 'win32') return windowsListeners(exec);
    const out = await exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], 2000);
    if (out == null) return null;
    const parsed = parseLsofListen(out);
    if (!parsed.ports.size) return [];
    const cwdOut = await exec('lsof', ['-a', '-p', [...parsed.ports.keys()].join(','), '-d', 'cwd', '-Fpn'], 2000);
    if (cwdOut == null) return null;
    return lsofRows(parsed, cwdOut);
  })().catch(() => null);
  ownerCache = { at: now, promise };
  return promise;
}

// Agent CLIs (and Akron itself) also run inside the project folder and may hold
// a local control port; they are never the user's dev server.
const NOT_A_DEV_SERVER = /^(claude|codex|agy|antigravity|gemini|grok|kimi|copilot|cursor-agent|zcode|rea|akron|electron|language_server)/i;

function httpServesPage(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = require('http').get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode > 0 && res.statusCode < 400);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function insideProject(procCwd, projectCwd) {
  if (!procCwd || !projectCwd) return false;
  const a = path.resolve(procCwd);
  const b = path.resolve(projectCwd);
  if (a === path.parse(a).root || a === os.homedir()) return false; // apps launched from Finder run in "/"
  return a === b || a.startsWith(b + path.sep);
}

async function detect(cwd) {
  const pkg = readPackage(cwd);
  const script = pickScript(pkg);
  const owners = cwd ? await listenersByOwnerAsync() : null;
  let port = null;
  if (owners) {
    // 1. A server started from this project, on whatever port it chose.
    const mine = owners.filter((r) => (insideProject(r.cwd, cwd) || cmdlineInProject(r.cmdline, cwd)) && !NOT_A_DEV_SERVER.test(r.command)).map((r) => r.port);
    const known = CANDIDATES.map((c) => c.port).filter((p) => mine.includes(p));
    if (known.length) {
      port = known[0];
    } else {
      // An unusual port must actually serve a page to count.
      for (const p of [...new Set(mine)].sort((x, y) => x - y)) {
        if (await httpServesPage(p)) { port = p; break; }
      }
    }
  } else {
    // Ownership unknown: probe the usual ports, as before.
    const results = await Promise.all(CANDIDATES.map((c) => probePort(c.port)));
    const idx = results.indexOf(true);
    port = idx >= 0 ? CANDIDATES[idx].port : null;
  }
  return {
    ok: true,
    cwd: cwd || null,
    hasScript: !!script,
    script: script ? 'npm run ' + script : null,
    running: port != null,
    port,
    url: port ? 'http://localhost:' + port + '/' : null,
    framework: frameworkFrom(pkg, port),
  };
}

/**
 * Where to preview a page the agent just wrote. A page that belongs to a project
 * with its own server (a package.json with a dev/start script) is not a file to
 * open: over file:// its styles, scripts and API calls do not load, and the user
 * sees a broken page. So: the running server's address if there is one, nothing
 * if the server is not up yet, and the file itself only for a plain static page.
 */
async function previewTarget(absFile) {
  try {
    let dir = path.dirname(String(absFile || ''));
    let root = null;
    for (let i = 0; i < 5 && dir; i++) {
      if (fs.existsSync(path.join(dir, 'package.json'))) { root = dir; break; }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    if (!root || !pickScript(readPackage(root))) return { url: absFile, kind: 'file' };
    const d = await detect(root);
    if (d && d.running && d.url) return { url: d.url, kind: 'server', root };
    return { url: null, kind: 'needs-server', root };
  } catch (_) {
    return { url: absFile, kind: 'file' };
  }
}

// One dev server per folder per app run; a second click reuses the live one.
const started = new Map();

// Test seam: the spawn function, platform and command runner can be replaced.
const deps = { spawn, platform: () => process.platform, execText };

/** How to launch `npm run <script>`: Windows has only npm.cmd, which needs a shell (the script name is validated).
 *  Hunt 58 (d8): on every platform a name that starts with "-" is refused: `npm run --script-shell=…` is an npm option. */
function npmCommand(script, platform) {
  const s = String(script == null ? '' : script);
  if (!s || s.startsWith('-') || /[\0\r\n]/.test(s)) return null;
  if (platform === 'win32') {
    if (!/^[\w:.-]+$/.test(s)) return null;
    return { cmd: 'npm.cmd', args: ['run', s], shell: true };
  }
  return { cmd: 'npm', args: ['run', s], shell: false };
}

async function start(cwd, scriptName) {
  const pkg = readPackage(cwd);
  const script = scriptName || pickScript(pkg);
  if (!cwd || !script) return { ok: false, error: 'No dev script in package.json for this folder.' };
  // Hunt 58 (d8): only a script this folder's package.json really has (a renderer-supplied name ran anything npm accepts).
  if (!pkg || !pkg.scripts || typeof pkg.scripts[script] !== 'string') return { ok: false, error: 'package.json has no script named ' + String(script).slice(0, 60) + '.' };
  const launch = npmCommand(script, deps.platform());
  if (!launch) return { ok: false, error: 'Unsupported script name for npm: ' + String(script).slice(0, 60) };
  const key = cwd + '::' + script;
  // Hunt 58 (d6): the key is taken BEFORE the first await. It used to be set only after detect() and spawn, so a
  // double click passed the check twice and started two `npm run dev` (the second died on the port).
  if (started.has(key)) return { ok: true, already: true, url: null, port: null };
  started.set(key, 0);
  let before;
  try { before = await detect(cwd); } catch (_) { before = { running: false }; }
  if (before.running) { started.delete(key); return { ok: true, already: true, url: before.url, port: before.port }; }
  let child;
  try {
    child = deps.spawn(launch.cmd, launch.args, { cwd, detached: true, stdio: 'ignore', shell: launch.shell, windowsHide: true });
  } catch (e) {
    started.delete(key);
    return { ok: false, error: 'Could not start npm: ' + (e && e.message ? e.message : String(e)) };
  }
  let spawnError = null;
  child.on('error', (e) => { spawnError = e || new Error('spawn failed'); started.delete(key); });
  child.on('exit', () => { if (started.get(key) === child.pid) started.delete(key); }); // a dead server must not block a restart
  child.unref();
  started.set(key, child.pid);
  require('./lifecycle').track(child, 'devserver:' + script); // "per app run": its process group is stopped on quit
  // Wait for a port to answer so the caller can navigate straight to it.
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (spawnError) return { ok: false, error: 'Could not start npm: ' + (spawnError.message || String(spawnError)) };
    const scan = await detect(cwd);
    if (scan.running) return { ok: true, url: scan.url, port: scan.port, framework: scan.framework };
    if (spawnError) return { ok: false, error: 'Could not start npm: ' + (spawnError.message || String(spawnError)) };
    await new Promise((r) => setTimeout(r, spawnError ? 0 : 500));
  }
  if (spawnError) return { ok: false, error: 'Could not start npm: ' + (spawnError.message || String(spawnError)) };
  return { ok: true, url: null, port: null, pending: true };
}

module.exports = { _deps: deps, _started: started, _resetOwnerCache: () => { ownerCache = { at: 0, promise: null }; parentsCache = { at: 0, promise: null }; }, parentsOf, isBelow, listenersByOwnerAsync, parseLsofListen, npmCommand, detect, start, probePort, previewTarget, CANDIDATES, parseWindowsListeners, parseNetstatListen, winProcsPs, windowsListeners, winProcCache, cmdlineInProject, listenersByOwner, insideProject, NOT_A_DEV_SERVER };
