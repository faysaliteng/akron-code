'use strict';
/**
 * Windows: no console window for Akron's child processes.
 *
 * Every console program Akron starts (git, node, PowerShell, the CLI runtimes,
 * ripgrep, MCP servers) opens its own console window on Windows unless
 * `windowsHide: true` is passed. About forty call sites did not pass it, so a
 * black console flashed at launch and on git / Computer Use / MCP activity.
 *
 * `install()` makes `windowsHide: true` the default for every child_process
 * function. It must run before other modules destructure child_process
 * (`const { spawn } = require('child_process')`), i.e. first in main.js.
 * A call that sets `windowsHide` explicitly keeps its value.
 */
const cp = require('child_process');

const FNS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

const isOpts = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Return the argument list with `windowsHide: true` defaulted in its options object. */
function withHide(args) {
  const out = args.slice();
  // The options object follows the command (and the args array, when given).
  let idx = Array.isArray(out[1]) || (out[1] == null && out.length > 2) ? 2 : 1;
  if (isOpts(out[idx])) {
    if (out[idx].windowsHide === undefined) out[idx] = { ...out[idx], windowsHide: true };
  } else if (out[idx] === undefined || typeof out[idx] === 'function') {
    if (idx === 2 && out[1] == null) out[1] = [];
    out.splice(idx, 0, { windowsHide: true });
  }
  return out;
}

// ---- .cmd / .bat ------------------------------------------------------------
// Since CVE-2024-27980, Node refuses to spawn/execFile a .cmd or .bat without
// `shell` (spawn EINVAL). Gemini CLI, Kimi and Codex start through .cmd
// launchers on Windows, so they failed to install and to run. Akron's own
// one-line launchers are run as their real target; any other .cmd goes
// through cmd.exe with cross-spawn's escaping, so prompt text passed as an
// argument cannot break out into a command.

const shimCache = new Map();

/** `@echo off` + `node "<script>" %*` or `"<exe>" %*` → the command it runs. */
function readShim(file, readFile = (f) => require('fs').readFileSync(f, 'utf8')) {
  if (shimCache.has(file)) return shimCache.get(file);
  let out = null;
  try {
    const body = String(readFile(file)).trim();
    const dir = require('path').win32.dirname(file) + '\\';
    const m = /^@echo off\s*[\r\n]+\s*(node\s+)?"([^"]+)"\s+%\*\s*$/i.exec(body);
    if (m) {
      const target = m[2].replace(/%~dp0/gi, dir);
      out = m[1] ? { command: 'node', pre: [target] } : { command: target, pre: [] };
    }
  } catch (_) { out = null; }
  shimCache.set(file, out);
  return out;
}

/** A real node.exe (bundled first), never the Electron exe; null when none. */
let nodeForShims = () => {
  try { return require('./paths').resolveNodeBinary({ standIn: true }); } catch (_) { return null; }
};
let inElectron = () => !!(process.versions && process.versions.electron);
/** Tests only: stand in for the Electron check and the node lookup. */
function _setShimEnv({ electron, node } = {}) {
  if (electron !== undefined) inElectron = () => !!electron;
  if (node !== undefined) nodeForShims = () => node;
}

const META = /([()\][%!^"`<>&|;, *?])/g;
function escapeArg(arg) {
  let a = String(arg);
  // MSVCRT quoting: backslashes before a quote double, the quote is escaped.
  a = a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  a = '"' + a + '"';
  // cmd.exe metacharacters, twice: once for the cmd /c line, once for the
  // %* the .cmd file expands into its own command line.
  return a.replace(META, '^$1').replace(META, '^$1');
}
function escapeCommand(cmd) { return String(cmd).replace(META, '^$1'); }

/** Rewrite a .cmd/.bat call so Node will run it. Returns [file, args, opts]. */
function cmdCompat(file, args, opts, readFile) {
  if (!/\.(cmd|bat)$/i.test(String(file || '')) || (opts && opts.shell)) return null;
  const list = Array.isArray(args) ? args : [];
  const shim = readShim(file, readFile);
  if (shim && shim.command === 'node' && inElectron()) {
    // Inside Akron: run the script on the Node runtime shipped with the app
    // (resources/runtimes/node/node.exe), so bundled Gemini / Kimi work on a PC
    // without Node installed. Never on Akron's own exe: release builds turn the
    // RunAsNode fuse off, so ELECTRON_RUN_AS_NODE is ignored and a whole second
    // app boots, which then focuses the open window (owner's Windows 11 report,
    // 9 Dec 2026: the window jumped up every 10 minutes on the Kimi sign-in check).
    const node = nodeForShims();
    if (/\.cmd$/i.test(node || '')) return cmdCompat(node, [...shim.pre, ...list], opts, readFile);
    return [node || 'node', [...shim.pre, ...list], opts];
  }
  if (shim) return [shim.command, [...shim.pre, ...list], opts];
  const line = [escapeCommand(file), ...list.map(escapeArg)].join(' ');
  return [process.env.comspec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { ...(opts || {}), windowsVerbatimArguments: true }];
}

const CMD_FNS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);

function withCmdCompat(args, readFile) {
  const file = args[0];
  if (!/\.(cmd|bat)$/i.test(String(file || ''))) return args;
  const hasArgs = Array.isArray(args[1]);
  const opts = hasArgs ? args[2] : args[1];
  const rest = args.slice(hasArgs ? 3 : 2);
  const r = cmdCompat(file, hasArgs ? args[1] : [], isOpts(opts) ? opts : undefined, readFile);
  if (!r) return args;
  const tail = isOpts(opts) || opts === undefined ? rest : [opts, ...rest];
  return [r[0], r[1], r[2] || {}, ...tail];
}

function install({ platform = process.platform, target = cp } = {}) {
  if (platform !== 'win32' || target.__akronWindowsHide) return false;
  for (const name of FNS) {
    const orig = target[name];
    if (typeof orig !== 'function') continue;
    const fixCmd = CMD_FNS.has(name);
    target[name] = function akronHidden(...args) {
      return orig.apply(this, withHide(fixCmd ? withCmdCompat(args) : args));
    };
  }
  Object.defineProperty(target, '__akronWindowsHide', { value: true });
  return true;
}

module.exports = { install, withHide, withCmdCompat, cmdCompat, escapeArg, readShim, _setShimEnv };
