'use strict';
/**
 * A project's Python environment (.venv) names the folder of the Python it was made with. Up to 1.8.71 that could be
 * the one inside Akron Code, which is fetched now and lies elsewhere (parts.js): such an environment had only links to
 * nothing after the update. It is pointed at the fetched Python, which is the same 3.12. Any other one is left alone.
 */
const fs = require('fs');
const path = require('path');

const INSIDE = /[\\/](?:Akron Code\.app[\\/]Contents[\\/]Resources|resources)[\\/]runtimes[\\/]python(?:[\\/]bin)?$/;
const WIN = process.platform === 'win32';
const pythonIn = (dir) => path.join(dir, WIN ? 'python.exe' : 'python3');

/** { dir, file, text, home, minor } of an environment whose Python lay inside the app and is gone, else null. */
function broken(dir) {
  const file = path.join(dir, 'pyvenv.cfg');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
  const home = ((/^home\s*=\s*(.+?)\s*$/m.exec(text) || [])[1] || '').replace(/[\\/]$/, '');
  if (!INSIDE.test(home) || fs.existsSync(pythonIn(home))) return null;
  return { dir, file, text, home, minor: (/^version(?:_info)?\s*=\s*(\d+\.\d+)/m.exec(text) || [])[1] || '' };
}

function mend(v, home) {
  const bin = path.join(v.dir, 'bin');
  if (!WIN) for (const n of fs.readdirSync(bin)) {
    let to = '';
    try { to = fs.readlinkSync(path.join(bin, n)); } catch (_) { continue; }
    if (path.dirname(to) !== v.home) continue;
    fs.unlinkSync(path.join(bin, n));
    fs.symlinkSync(path.join(home, path.basename(to)), path.join(bin, n));
  }
  fs.writeFileSync(v.file, v.text.split(v.home).join(home));
}

/** The environments a command in `cwd` can mean: the usual names there, and every one it names itself. */
function foldersOf(command, cwd) {
  const named = [...String(command || '').matchAll(/(?:^|[\s;&|"'=(])([^\s;&|"'=()]+)[\\/](?:bin|Scripts)[\\/]/g)].map((m) => m[1]);
  return [...new Set(['.venv', 'venv', 'env', ...named].map((n) => path.resolve(cwd || '.', n)))];
}

/** Before a command runs. Fetches Python only when there is such an environment and no Python for it. */
async function heal(command, cwd, opts) {
  const list = foldersOf(command, cwd).map(broken).filter(Boolean);
  if (!list.length) return [];
  const paths = require('./paths');
  if (!paths.bundledPythonDir()) await require('./parts').need('python', opts);
  const home = paths.bundledPythonDir();
  if (!home) return [];
  return list.filter((v) => { try { if (v.minor && !WIN && !fs.existsSync(path.join(home, `python${v.minor}`))) return false; mend(v, home); return true; } catch (_) { return false; } }).map((v) => v.dir);
}

module.exports = { heal, broken, foldersOf };
