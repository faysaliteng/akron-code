'use strict';
// Item 46s: minimum system requirements, checked once at startup.
// The numbers come from measuring Akron Code on a real Mac (docs/SYSTEM-REQUIREMENTS.md).
// The check never blocks startup: main.js asks for it after the window has loaded and, when
// something is below the minimum, shows one notice through the app's normal notice channel.
const fs = require('fs');
const os = require('os');
const path = require('path');

const GiB = 1024 * 1024 * 1024;

// Minimums (see docs/SYSTEM-REQUIREMENTS.md for how they were chosen).
// ramGiB is checked against a slightly lower number, because an "8 GB" computer reports a bit
// less than 8 GiB to os.totalmem() once firmware and graphics have taken their share.
const MIN = Object.freeze({
  ramGiB: 8,
  ramSlackGiB: 0.5,
  recommendedRamGiB: 16,
  freeDiskGiB: 2,
  cpus: 4,
  macOS: 13, // 13.3 to be exact: src-tauri/src/older.rs stops the start on anything older and says so
  windowsBuild: 10240, // Windows 10, the oldest Windows that WebView2 is there for
});

// Darwin kernel major -> macOS major, for when process.getSystemVersion() is missing.
function macVersionFromDarwin(release) {
  const d = parseInt(String(release || '').split('.')[0], 10);
  if (!Number.isFinite(d) || d <= 0) return null;
  if (d >= 25) return d + 1; // Darwin 25 = macOS 26 (the version numbers jumped)
  if (d >= 20) return d - 9; // Darwin 20 = macOS 11 … Darwin 24 = macOS 15
  return 10; // 10.x
}

// Free bytes on the volume that holds dir (or its nearest existing parent). null when unknown.
function freeDiskBytes(dir, statfs = fs.statfsSync) {
  if (typeof statfs !== 'function' || !dir) return null;
  let d = path.resolve(String(dir));
  for (let i = 0; i < 64; i++) {
    try {
      const s = statfs(d);
      const n = Number(s.bavail) * Number(s.bsize);
      return Number.isFinite(n) && n >= 0 ? n : null;
    } catch (_) {
      const up = path.dirname(d);
      if (up === d) return null;
      d = up;
    }
  }
  return null;
}

// What this computer has. Every field may be null when it cannot be read.
function readSystem({ dataDir } = {}) {
  let cpuCount = null;
  try { cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length; } catch (_) {}
  let osVersion = null;
  try { if (typeof process.getSystemVersion === 'function') osVersion = String(process.getSystemVersion() || '') || null; } catch (_) {}
  return {
    platform: process.platform,
    release: os.release(),
    osVersion,
    totalMemBytes: os.totalmem(),
    freeDiskBytes: freeDiskBytes(dataDir || os.homedir()),
    cpuCount,
  };
}

const gb = (bytes) => {
  const v = bytes / GiB;
  return v >= 10 ? `${Math.round(v)} GB` : `${Math.round(v * 10) / 10} GB`;
};

// Returns a list of { key, text } for everything below the minimum. Unknown values pass.
function checkSystem(info = {}, min = MIN) {
  const out = [];
  const mem = Number(info.totalMemBytes);
  if (Number.isFinite(mem) && mem > 0 && mem < (min.ramGiB - min.ramSlackGiB) * GiB) {
    out.push({ key: 'ram', text: `${gb(mem)} of memory (${min.ramGiB} GB is the minimum, ${min.recommendedRamGiB} GB recommended)` });
  }
  const disk = info.freeDiskBytes;
  if (disk !== null && disk !== undefined && Number.isFinite(Number(disk)) && Number(disk) < min.freeDiskGiB * GiB) {
    out.push({ key: 'disk', text: `${gb(Number(disk))} free disk space where Akron keeps its data (keep at least ${min.freeDiskGiB} GB free)` });
  }
  const cpus = Number(info.cpuCount);
  if (Number.isFinite(cpus) && cpus > 0 && cpus < min.cpus) {
    out.push({ key: 'cpu', text: `${cpus} processor core${cpus === 1 ? '' : 's'} (${min.cpus} is the minimum)` });
  }
  if (info.platform === 'darwin') {
    const major = parseInt(String(info.osVersion || '').split('.')[0], 10) || macVersionFromDarwin(info.release);
    if (major && major < min.macOS) out.push({ key: 'os', text: `macOS ${major} (macOS ${min.macOS} or later is needed)` });
  } else if (info.platform === 'win32') {
    const parts = String(info.release || '').split('.').map((x) => parseInt(x, 10));
    const build = parts[0] >= 10 ? parts[2] : 0;
    if (parts.length && Number.isFinite(parts[0]) && (parts[0] < 10 || (Number.isFinite(build) && build > 0 && build < min.windowsBuild))) {
      out.push({ key: 'os', text: 'an older Windows (Windows 10 or 11 is needed)' });
    }
  }
  return out;
}

function formatNotice(problems) {
  if (!Array.isArray(problems) || !problems.length) return '';
  return `This computer is below Akron Code's minimum: ${problems.map((p) => p.text).join('; ')}. Akron will still run, but it may be slow or run out of room.`;
}

// Read, check and (when something is below the minimum) call send(text) once. Never throws.
function runStartupCheck({ dataDir, send, read = readSystem, min = MIN } = {}) {
  try {
    const problems = checkSystem(read({ dataDir }), min);
    const text = formatNotice(problems);
    if (text && typeof send === 'function') send(text);
    return problems;
  } catch (_) {
    return [];
  }
}

// Called from main.js createWindow for every window; only the first window of the launch is
// checked, 5 s after it has loaded, and the notice goes to the page over 'akron:notice' (the
// preload hands it to the app's notice toast). Skipped in the cold-boot self-check.
let scheduled = false;
function scheduleOnce(win, { dataDir, delayMs = 5000, env = process.env, read = readSystem } = {}) {
  if (scheduled || !win || !win.webContents || env.AKRON_COLD_BOOT_CHECK === '1') return false;
  scheduled = true;
  win.webContents.once('did-finish-load', () => {
    const t = setTimeout(() => runStartupCheck({
      dataDir,
      read,
      send: (text) => { if (!win.isDestroyed()) win.webContents.send('akron:notice', text); },
    }), delayMs);
    if (t && typeof t.unref === 'function') t.unref();
  });
  return true;
}
function _resetForTests() { scheduled = false; }

module.exports = { scheduleOnce, _resetForTests, MIN, GiB, macVersionFromDarwin, freeDiskBytes, readSystem, checkSystem, formatNotice, runStartupCheck };
