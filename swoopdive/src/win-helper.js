'use strict';
/**
 * Starts the Windows helper (native/computer-helper-win): Windows PowerShell compiles AkronWinHelper.cs on the spot and
 * runs it. One process answers requests, others show the sign and pointer (`--badge`), watch for the user's own input
 * (`--monitor`) or put a question to them (`--ask`).
 */
const path = require('path');

const REL = path.join('native', 'computer-helper-win', 'AkronUiaHelper.ps1');
/** Where a script lives: a packaged app's resources, else the package's own `native/` folder. */
function scriptPath(rel = REL, { resourcesPath = process.resourcesPath, exists = require('fs').existsSync } = {}) {
  const cands = [];
  if (resourcesPath) cands.push(path.join(resourcesPath, rel));
  cands.push(path.join(__dirname, '..', rel));
  return cands.find((p) => { try { return exists(p); } catch (_) { return false; } }) || cands[cands.length - 1];
}
/** Windows' own PowerShell by its full path, never one that happens to be first on PATH. */
function powershell(env = process.env) { return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'); }
function spawnWin(script, args = [], opts = {}, spawn = require('child_process').spawn, { env = process.env, resourcesPath = process.resourcesPath } = {}) {
  // The switch of the tests for a program that plays a question of Windows (`SWOOPDIVE_TEST_ASKER`) is not handed on by an installed app.
  const own = env.SWOOPDIVE_TEST_ASKER && resourcesPath && String(script).startsWith(resourcesPath) ? { env: { ...(opts.env || env), SWOOPDIVE_TEST_ASKER: '' } } : {};
  return spawn(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { ...opts, ...own, windowsHide: true });
}
module.exports = { REL, scriptPath, powershell, spawnWin };
