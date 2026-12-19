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
const { execFileSync, spawn } = require('child_process');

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

/** Distros, synchronously (for environments.getState). Cached 30 s; [] when WSL is not here. */
function listSync({ fresh = false } = {}) {
  if (probe && probe.listSync) return probe.listSync();
  if (!available()) return [];
  if (!fresh && cache.list && Date.now() - cache.at < 30000) return cache.list;
  let list = [];
  try {
    const out = execFileSync(wslExePath(), ['-l', '-v'], { timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    list = parseVerboseList(out);
  } catch (_) {
    try { list = parseQuietList(execFileSync(wslExePath(), ['-l', '-q'], { timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })).map((name, i) => ({ name, state: '', version: 0, isDefault: i === 0 })); } catch (_) { list = []; }
  }
  cache = { at: Date.now(), list };
  return list;
}

function isAvailable() { return probe && probe.available ? probe.available() : available(); }
function exePath() { return probe && probe.exePath ? probe.exePath() : wslExePath(); }

/** Run one command in a distro. Resolves { code, stdout, stderr, error }. */
function runIn(distro, linuxCwd, command, { timeout = 120000, signal } = {}) {
  if (probe && probe.run) return probe.run(distro, linuxCwd, command, { timeout });
  return new Promise((resolve) => {
    let child;
    try { child = spawn(exePath(), commandArgv(distro, linuxCwd, command), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: null, stdout: '', stderr: '', error: e }); return; }
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => { stdout += b.toString('utf8'); if (stdout.length > 2e6) stdout = stdout.slice(-2e6); });
    child.stderr.on('data', (b) => { stderr += b.toString('utf8'); if (stderr.length > 2e6) stderr = stderr.slice(-2e6); });
    const timer = timeout > 0 ? setTimeout(() => { try { child.kill(); } catch (_) {} }, timeout) : null;
    const onAbort = () => { try { child.kill(); } catch (_) {} };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ code: null, stdout, stderr, error: e }); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); resolve({ code, stdout, stderr }); });
  });
}

function _setProbe(p) { probe = p; cache = { at: 0, list: null }; }

module.exports = {
  wslExePath, available, decodeWslOutput, parseQuietList, parseVerboseList, defaultDistro,
  toLinuxPath, toWindowsPath, commandArgv, shellArgv, listSync, isAvailable, exePath, runIn, _setProbe,
};
