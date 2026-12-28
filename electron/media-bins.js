'use strict';
// Where ffmpeg and ffprobe are: with the app, the ones fetched before (parts.js), or this computer's own. A program of
// its own so that the start can ask without loading everything media-gen.js needs.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const parts = require('./parts');

/** Akron Code's stand-in (parts.js) answers to the name as well, but it is not the program. */
function isStandIn(file) {
  try { return fs.realpathSync(file).startsWith(fs.realpathSync(path.join(parts.root(), 'bin')) + path.sep); } catch (_) { return false; }
}

function unpackAsarPath(p) {
  if (!p) return '';
  return String(p).replace(/app\.asar([/\\])/g, 'app.asar.unpacked$1');
}

// Item 70: resolveFfmpeg/resolveFfprobe run at start-up and after every runtime
// update; when the installer package has no binary for this platform the PATH
// lookup ran `where`/`which` synchronously with no time limit each time. The
// answer is kept for the session (a miss for 10 minutes) and `where` is capped.
const _binCache = new Map();
const BIN_MISS_TTL_MS = 10 * 60 * 1000;
function resolveBinary(installerPkg, names = [], opts = {}) {
  const key = installerPkg + '|' + names.join(',');
  const now = Date.now();
  const hit = _binCache.get(key);
  if (hit && !opts.fresh) {
    if (hit.path && fs.existsSync(hit.path) && !isStandIn(hit.path)) return hit.path;
    if (!hit.path && now - hit.at < BIN_MISS_TTL_MS) return '';
  }
  const found = resolveBinaryUncached(installerPkg, names, opts);
  _binCache.set(key, { path: found, at: now });
  return found;
}

function resolveBinaryUncached(installerPkg, names = [], opts = {}) {
  const exec = opts.execFileSync || execFileSync;
  try {
    const mod = require(installerPkg);
    const candidate = unpackAsarPath(mod && mod.path);
    if (candidate && fs.existsSync(candidate)) return candidate;
  } catch (_) {}
  const home = os.homedir();
  const candidates = [];
  const part = parts.dirOf('ffmpeg');
  if (part) candidates.push(...names.map((n) => path.join(part, n)));
  for (const n of names) {
    candidates.push(path.join(home, '.autobot', 'runtimes', n));
    candidates.push(path.join(home, '.autobot', 'bin', n));
    if (!require('./paths').isBare()) candidates.push(path.join('/opt/homebrew/bin', n), path.join('/usr/local/bin', n));
    candidates.push(path.join('/usr/bin', n));
  }
  for (const c of candidates) {
    try { if (fs.existsSync(c) && !isStandIn(c)) return c; } catch (_) {}
  }
  // Windows: the folders of PATH are read here. Starting `where` for it held the app's start by 95 ms before there was a window.
  if ((opts.platform || process.platform) === 'win32' && !opts.execFileSync) {
    const dirs = String(opts.path !== undefined ? opts.path : process.env.PATH || '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
    for (const n of names) for (const d of dirs) { try { const f = path.join(d, n); if (path.isAbsolute(d) && fs.statSync(f).isFile() && !isStandIn(f)) return f; } catch (_) {} }
    return '';
  }
  for (const n of names) {
    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which';
      const out = String(exec(cmd, [n], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim().split(/\r?\n/)[0];
      if (out && fs.existsSync(out) && !isStandIn(out)) return out;
    } catch (_) {}
  }
  return '';
}

function resolveFfmpeg() {
  return resolveBinary('@ffmpeg-installer/ffmpeg', [process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg']);
}

function resolveFfprobe() {
  return resolveBinary('@ffprobe-installer/ffprobe', [process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe']);
}

/** The same, fetched when it is not on this computer; the reason in plain words when that is not possible. */
async function needOf(find, { say = false, ...opts } = {}) {
  const here = find();
  if (here) return here;
  const r = await parts.need('ffmpeg', opts);
  _binCache.clear();
  const now = r.ok ? find() : '';
  if (now) return now;
  if (say && !r.ok) throw new Error(r.error);
  return '';
}
const needFfmpeg = (opts) => needOf(resolveFfmpeg, opts);
const needFfprobe = (opts) => needOf(resolveFfprobe, opts);

module.exports = { resolveBinary, resolveFfmpeg, resolveFfprobe, needFfmpeg, needFfprobe, here: () => Boolean(resolveFfmpeg() && resolveFfprobe()) };
