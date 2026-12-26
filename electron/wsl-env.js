'use strict';
/**
 * WSL as an execution environment (Windows; Cursor parity, 11 Dec 2026). With a WSL distro
 * active (environments.js kind `wsl`), the agent's shell tool and the IDE terminals run inside
 * that distro through wsl.exe; files stay where they are and are reached through /mnt/<drive>
 * (or \\wsl.localhost\<distro>\… for files inside the distro).
 *
 * Pure helpers (decoding, path mapping, argv) plus a small injectable probe, so tests never run
 * wsl.exe.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync, execFile, spawn } = require('child_process');

/** %SystemRoot%\System32\wsl.exe */
function wslExePath(env = process.env) {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'wsl.exe');
}

/** WSL is offered only on Windows when wsl.exe exists. */
function available({ platform = process.platform, env = process.env, exists = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } } } = {}) {
  return platform === 'win32' && exists(wslExePath(env));
}

/**
 * wsl.exe prints its lists in UTF-16LE (with a BOM, and NULs when read as bytes). Accepts a
 * Buffer or a string; returns plain text.
 */
function decodeWslOutput(out) {
  let s;
  if (Buffer.isBuffer(out)) {
    const b = out;
    const bom = b.length >= 2 && b[0] === 0xff && b[1] === 0xfe;
    let zeros = 0;
    for (let i = 1; i < Math.min(b.length, 200); i += 2) if (b[i] === 0) zeros++;
    const utf16 = bom || (b.length >= 4 && zeros >= Math.min(b.length, 200) / 4);
    s = utf16 ? b.toString('utf16le') : b.toString('utf8');
  } else s = String(out == null ? '' : out);
  return s.replace(/^\uFEFF/, '').replace(/\uFEFF/g, '').replace(/\u0000/g, '').replace(/\r/g, '');
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** `wsl.exe -l -q` → distro names. */
function parseQuietList(text) {
  return decodeWslOutput(text).split('\n').map((l) => l.trim()).filter((l) => NAME_RE.test(l));
}

/** `wsl.exe -l -v` → [{ name, state, version, isDefault }]. */
function parseVerboseList(text) {
  const out = [];
  for (const line of decodeWslOutput(text).split('\n')) {
    const m = /^\s*(\*)?\s*(\S+)\s+(\S+)\s+(\d+)\s*$/.exec(line);
    if (!m || m[2] === 'NAME' || !NAME_RE.test(m[2])) continue;
    out.push({ name: m[2], state: m[3], version: Number(m[4]), isDefault: m[1] === '*' });
  }
  return out;
}

function defaultDistro(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const d = list.find((x) => x && x.isDefault);
  return (d || list[0]).name || '';
}

/**
 * A Windows path → the path inside the distro:
 *   C:\Users\me\p → /mnt/c/Users/me/p;  \\wsl$\Ubuntu\home\x and \\wsl.localhost\Ubuntu\home\x → /home/x.
 * A path that is already POSIX is returned as is. '' for a path it cannot map (another distro's share).
 */
function toLinuxPath(winPath, distro = '') {
  const p = String(winPath || '').trim();
  if (!p) return '';
  if (p.startsWith('/')) return p;
  const unc = /^[\\/]{2}(?:wsl\$|wsl\.localhost)[\\/]([^\\/]+)(.*)$/i.exec(p);
  if (unc) {
    if (distro && unc[1].toLowerCase() !== String(distro).toLowerCase()) return '';
    const rest = unc[2].replace(/\\/g, '/').replace(/\/+$/, '');
    return rest || '/';
  }
  const drv = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(p);
  if (drv) {
    const rest = String(drv[2] || '').replace(/\\/g, '/').replace(/\/+$/, '');
    return `/mnt/${drv[1].toLowerCase()}${rest ? '/' + rest : ''}`;
  }
  return '';
}

/** The reverse: /mnt/c/Users/me → C:\Users\me;  /home/x → \\wsl.localhost\<distro>\home\x. */
function toWindowsPath(linuxPath, distro = '') {
  const p = String(linuxPath || '').trim();
  if (!p.startsWith('/')) return p;
  const m = /^\/mnt\/([a-z])(?:\/(.*))?$/i.exec(p);
  if (m) {
    const rest = String(m[2] || '').replace(/\/+$/, '').replace(/\//g, '\\');
    return `${m[1].toUpperCase()}:\\${rest}`;
  }
  if (!distro) return '';
  return `\\\\wsl.localhost\\${distro}${p.replace(/\/+$/, '').replace(/\//g, '\\') || '\\'}`;
}

/**
 * argv (after wsl.exe) to run one shell command in the distro. `--exec` (not `--`): after `--`, wsl.exe
 * hands the rest of its command line to the user's DEFAULT shell, so `sh -lc "cd x && echo $(pwd)"` had
 * $(…) and $VARS expanded by that outer shell first (and broke under fish). `--exec` runs sh directly
 * with the arguments as given.
 */
function commandArgv(distro, linuxCwd, command) {
  const args = [];
  if (distro) args.push('-d', distro);
  if (linuxCwd) args.push('--cd', linuxCwd);
  args.push('--exec', 'sh', '-lc', String(command));
  return args;
}

/** argv (after wsl.exe) for an interactive login shell in the distro. */
function shellArgv(distro, linuxCwd) {
  const args = [];
  if (distro) args.push('-d', distro);
  if (linuxCwd) args.push('--cd', linuxCwd);
  return args;
}

// ---------- probe (replaceable in tests) ----------

let probe = null;
let cache = { at: 0, list: null };
// The process calls, replaceable in tests (they never run wsl.exe).
const deps = { execFileSync, execFile, available: () => available() };
const CACHE_MS = 30000;
const SYNC_TIMEOUT_MS = 4000;
const ASYNC_TIMEOUT_MS = 8000;
const timedOut = (e) => Boolean(e && (e.code === 'ETIMEDOUT' || e.killed || e.signal));
const quietRows = (out) => parseQuietList(out).map((name, i) => ({ name, state: '', version: 0, isDefault: i === 0 }));

/**
 * Distros, synchronously (for environments.resolveProfile: the user picked one). Cached 30 s; [] when WSL is not here.
 * Hunt 58: two blocking wsl.exe calls of up to 8 s each ran on the main thread on every cache miss, so a hung WSL
 * froze the app for up to 16 s. Now a stale list is answered at once and refreshed in the background (list()),
 * and only the very first look (or an explicit fresh one) blocks: one call of at most 4 s, with no second try when
 * the first one hung.
 */
function listSync({ fresh = false } = {}) {
  if (probe && probe.listSync) return probe.listSync();
  if (!deps.available()) return [];
  if (!fresh && cache.list) {
    if (Date.now() - cache.at >= CACHE_MS) list().catch(() => {});
    return cache.list;
  }
  let rows = [];
  try {
    rows = parseVerboseList(deps.execFileSync(wslExePath(), ['-l', '-v'], { timeout: SYNC_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch (e) {
    if (!timedOut(e)) {
      try { rows = quietRows(deps.execFileSync(wslExePath(), ['-l', '-q'], { timeout: SYNC_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })); } catch (_) { rows = []; }
    }
  }
  cache = { at: Date.now(), list: rows };
  return rows;
}

/**
 * What is known now, without waiting (for environments.getState): the last list, or [] before the first one. An old or
 * missing list is read in the background. Hunt 65: the app's first question at start blocked the window for up to 4 s.
 */
function listKnown() {
  if (probe && probe.listSync) return probe.listSync();
  if (!deps.available()) return [];
  if (!cache.list || Date.now() - cache.at >= CACHE_MS) list().catch(() => {});
  return cache.list || [];
}

let inflight = null;
/** Distros without blocking the main thread (one refresh at a time). Resolves the list; [] when WSL is not here. */
function list({ fresh = false } = {}) {
  if (probe && probe.listSync) return Promise.resolve(probe.listSync());
  if (!deps.available()) return Promise.resolve([]);
  if (!fresh && cache.list && Date.now() - cache.at < CACHE_MS) return Promise.resolve(cache.list);
  if (inflight) return inflight;
  const run = (args) => new Promise((resolve, reject) => {
    try {
      deps.execFile(wslExePath(), args, { timeout: ASYNC_TIMEOUT_MS, windowsHide: true, encoding: 'buffer' }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    } catch (e) { reject(e); }
  });
  inflight = run(['-l', '-v']).then(parseVerboseList, (e) => (timedOut(e) ? [] : run(['-l', '-q']).then(quietRows, () => [])))
    .then((rows) => { cache = { at: Date.now(), list: rows }; return rows; })
    .finally(() => { inflight = null; });
  return inflight;
}

function isAvailable() { return probe && probe.available ? probe.available() : available(); }
function exePath() { return probe && probe.exePath ? probe.exePath() : wslExePath(); }

/** Run one command in a distro. Resolves { code, stdout, stderr, error }. */
function runIn(distro, linuxCwd, command, { timeout = 120000, signal } = {}) {
  if (probe && probe.run) return probe.run(distro, linuxCwd, command, { timeout, signal });
  // Hunt 58: a signal that was already aborted never fires 'abort' again, so the command used to run to the end.
  if (signal && signal.aborted) return Promise.resolve({ code: null, stdout: '', stderr: '', error: new Error('aborted') });
  return new Promise((resolve) => {
    let child;
    try { child = spawn(exePath(), commandArgv(distro, linuxCwd, command), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: null, stdout: '', stderr: '', error: e }); return; }
    let stdout = '';
    let stderr = '';
    // Decoded as one stream: a character split over two chunks stays whole.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (b) => { stdout += b; if (stdout.length > 2e6) stdout = stdout.slice(-2e6); });
    child.stderr.on('data', (b) => { stderr += b; if (stderr.length > 2e6) stderr = stderr.slice(-2e6); });
    const timer = timeout > 0 ? setTimeout(() => { try { child.kill(); } catch (_) {} }, timeout) : null;
    const onAbort = () => { try { child.kill(); } catch (_) {} };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => { if (timer) clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); resolve({ code: null, stdout, stderr, error: e }); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); resolve({ code, stdout, stderr }); });
  });
}

function _setProbe(p) { probe = p; cache = { at: 0, list: null }; }
/** Tests: replace execFileSync / execFile / available, or pass null to put the real ones back. */
function _setDeps(d) { if (!d) { Object.assign(deps, { execFileSync, execFile, available: () => available() }); } else Object.assign(deps, d); cache = { at: 0, list: null }; inflight = null; }

module.exports = {
  wslExePath, available, decodeWslOutput, parseQuietList, parseVerboseList, defaultDistro,
  toLinuxPath, toWindowsPath, commandArgv, shellArgv, listSync, listKnown, list, isAvailable, exePath, runIn, _setProbe, _setDeps,
};
