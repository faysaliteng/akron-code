'use strict';
/**
 * GPU safe mode. On machines whose display adapter has no real 3D support —
 * virtual machines (VirtIO "DOD", QXL, VMware SVGA, Hyper-V, VirtualBox,
 * Parallels), Microsoft Basic Display / Render, remote-desktop adapters —
 * Chromium's GPU path draws a blank window. Found in the Windows 11 ARM VM:
 * Akron 1.7.0 opened a black window until it was started with --disable-gpu.
 *
 * Decided before the app is ready (hardware acceleration can only be turned
 * off then):
 *   - AKRON_FORCE_GPU=1    keep the GPU no matter what
 *   - AKRON_DISABLE_GPU=1  software rendering
 *   - a previous GPU-process crash recorded in <userData>/gpu-safe-mode.json
 *   - Windows: a virtual / display-only adapter in the display class registry
 *   - Linux: no /dev/dri render node
 */
const fs = require('fs');
const path = require('path');
const { spawnSync, execFile } = require('child_process');

const VIRTUAL_ADAPTER = /virtio gpu|\bdod\b|basic display|basic render|vmware svga|hyper-v video|virtualbox|vboxsvga|vboxvga|parallels display|\bqxl\b|bochs|cirrus|citrix|remote display|remotefx|rdp(?:dd| display)|indirect display|meta virtual monitor/i;

function isVirtualAdapter(name) { return VIRTUAL_ADAPTER.test(String(name || '')); }

const DISPLAY_CLASS_ARGS = ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}', '/s', '/v', 'DriverDesc'];
function parseAdapters(stdout) {
  return String(stdout || '').split(/\r?\n/).map((l) => (/DriverDesc\s+REG_SZ\s+(.+)$/.exec(l) || [])[1]).filter(Boolean).map((s) => s.trim());
}

/** Display adapter names from the Windows display device class (fast: no WMI). */
function windowsAdapters() {
  try {
    const r = spawnSync('reg', DISPLAY_CLASS_ARGS, { encoding: 'utf8', timeout: 2500, windowsHide: true });
    return parseAdapters(r.stdout);
  } catch (_) { return []; }
}

/** The same list without blocking (used to refresh the cache after start-up). */
function windowsAdaptersAsync() {
  return new Promise((resolve) => {
    try {
      execFile('reg', DISPLAY_CLASS_ARGS, { encoding: 'utf8', timeout: 10000, windowsHide: true }, (err, stdout) => resolve(err && !stdout ? null : parseAdapters(stdout)));
    } catch (_) { resolve(null); }
  });
}

const ADAPTER_CACHE_MAX_AGE = 7 * 24 * 3600 * 1000;

/**
 * Item 70: `reg query /s` blocked every Windows start-up before the window could
 * show (up to 2.5 s). The adapter list is kept in a small file and read from it;
 * only the very first start (or a week-old file) asks the registry, and a
 * background refresh after start-up keeps the file current.
 * Returns { adapters, fromCache }.
 */
function cachedWindowsAdapters({ file, now = Date.now(), read = windowsAdapters, fsImpl = fs, maxAgeMs = ADAPTER_CACHE_MAX_AGE } = {}) {
  try {
    const j = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    if (j && Array.isArray(j.adapters) && now - Number(j.at || 0) < maxAgeMs) return { adapters: j.adapters.map(String), fromCache: true };
  } catch (_) {}
  const adapters = read();
  saveAdapterCache(file, adapters, now, fsImpl);
  return { adapters, fromCache: false };
}

function saveAdapterCache(file, adapters, now = Date.now(), fsImpl = fs) {
  if (!file || !Array.isArray(adapters)) return;
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    fsImpl.writeFileSync(file, JSON.stringify({ at: now, adapters }));
  } catch (_) {}
}

async function refreshAdapterCache(file, { readAsync = windowsAdaptersAsync, now = () => Date.now(), fsImpl = fs } = {}) {
  const adapters = await readAsync();
  if (Array.isArray(adapters)) saveAdapterCache(file, adapters, now(), fsImpl);
  return adapters;
}

/**
 * Pure decision. Windows: safe mode only when EVERY adapter is virtual or
 * display-only (a laptop with a real GPU plus a remote-display adapter keeps the GPU).
 */
function decide({ platform, env = {}, adapters = [], crashedBefore = false, hasDri = true }) {
  if (env.AKRON_FORCE_GPU === '1') return { disable: false, reason: 'AKRON_FORCE_GPU=1' };
  if (env.AKRON_DISABLE_GPU === '1') return { disable: true, reason: 'AKRON_DISABLE_GPU=1' };
  if (crashedBefore) return { disable: true, reason: 'the GPU process crashed on an earlier run' };
  if (platform === 'win32' && adapters.length && adapters.every(isVirtualAdapter)) {
    return { disable: true, reason: `virtual or display-only adapter: ${adapters.join(', ')}` };
  }
  if (platform === 'linux' && !hasDri) return { disable: true, reason: 'no /dev/dri render node' };
  return { disable: false, reason: '' };
}

function flagFile(app) { return path.join(app.getPath('userData'), 'gpu-safe-mode.json'); }
function adapterCacheFile(app) { return path.join(app.getPath('userData'), 'gpu-adapters.json'); }

/** Call once, at the very top of main, before app is ready. */
function apply(app) {
  let crashedBefore = false;
  try { crashedBefore = crashStillCounts(JSON.parse(fs.readFileSync(flagFile(app), 'utf8')), { version: app.getVersion() }); } catch (_) {}
  const platform = process.platform;
  let adapters = [];
  if (platform === 'win32') {
    const cacheFile = adapterCacheFile(app);
    const got = cachedWindowsAdapters({ file: cacheFile });
    adapters = got.adapters;
    if (got.fromCache) {
      try {
        app.whenReady().then(() => {
          const t = setTimeout(() => { refreshAdapterCache(cacheFile).catch(() => {}); }, 60000);
          if (t && t.unref) t.unref();
        }).catch(() => {});
      } catch (_) {}
    }
  }
  const verdict = decide({
    platform,
    env: process.env,
    adapters,
    crashedBefore,
    hasDri: platform === 'linux' ? fs.existsSync('/dev/dri') : true,
  });
  if (verdict.disable) {
    try { app.disableHardwareAcceleration(); } catch (_) {}
    console.log(`[gpu-safe] software rendering: ${verdict.reason}`);
  }
  // A GPU process that dies means a blank or frozen window: remember it, and
  // relaunch once in safe mode (never in a loop).
  app.on('child-process-gone', (_e, details) => {
    if (!details || details.type !== 'GPU' || verdict.disable) return;
    if (!['crashed', 'abnormal-exit', 'launch-failed', 'integrity-failure'].includes(details.reason)) return;
    try {
      fs.mkdirSync(path.dirname(flagFile(app)), { recursive: true });
      fs.writeFileSync(flagFile(app), JSON.stringify({ crashed: true, reason: details.reason, at: new Date().toISOString(), version: app.getVersion() }));
    } catch (_) {}
    if (!process.env.AKRON_GPU_RELAUNCHED) {
      process.env.AKRON_GPU_RELAUNCHED = '1';
      relaunchGently(app);
    }
  });
  // The renderer asks once at start: with no GPU compositing (a VM's display-only adapter, a GPU
  // that crashed, Chromium's own blocklist) every glow, pulse and texture is drawn by the CPU, and
  // src/styles/soft-gfx.css turns those off (owner, 9 Dec: "not smooth on windows 11 at all").
  try {
    require('electron').ipcMain.handle('autobot:softGfx', () => softGfx(verdict, safeFeatureStatus(app)));
  } catch (_) {}
  return verdict;
}

// Hunt 58: a GPU crash used to call app.relaunch() + app.exit(0) at once. exit() skips before-quit, so the quit
// guard never asked and every running agent turn was killed mid-reply (Chromium restarts its GPU process by itself,
// so the window comes back without a relaunch). The relaunch now waits until no agent turn runs (setBusyCheck,
// registered by main with its runs map), then quits the normal way (before-quit / will-quit run, and the quit
// guard still asks if a turn started meanwhile); app.relaunch() is only armed once the quit really goes ahead.
let busyCheck = null;
/** main.js: `setBusyCheck(() => runs.size > 0)` so a GPU-crash relaunch never stops a running turn. */
function setBusyCheck(fn) { busyCheck = typeof fn === 'function' ? fn : null; }
function isBusy() { try { return Boolean(busyCheck && busyCheck()); } catch (_) { return true; } }

const RELAUNCH_POLL_MS = 5000;
const RELAUNCH_GIVE_UP_MS = 10 * 60 * 1000;
function relaunchGently(app, { busy = isBusy, pollMs = RELAUNCH_POLL_MS, giveUpMs = RELAUNCH_GIVE_UP_MS, setTimer = setTimeout } = {}) {
  const started = Date.now();
  const attempt = () => {
    if (busy()) {
      if (Date.now() - started >= giveUpMs) return; // still busy: the next start uses software rendering anyway
      const t = setTimer(attempt, pollMs);
      if (t && t.unref) t.unref();
      return;
    }
    const onWillQuit = () => { try { app.relaunch(require('./app-system').relaunchOptions()); } catch (_) {} }; // AppImage: the file, not its mount
    try { app.once('will-quit', onWillQuit); } catch (_) {}
    // A quit that something cancels (the quit guard, a "Save changes?" box) must not arm a relaunch for later.
    const disarm = setTimer(() => { try { app.removeListener('will-quit', onWillQuit); } catch (_) {} }, 60000);
    if (disarm && disarm.unref) disarm.unref();
    try { app.quit(); } catch (_) {}
  };
  attempt();
}

function safeFeatureStatus(app) { try { return app.getGPUFeatureStatus(); } catch (_) { return null; } }

/** True when the window is drawn without GPU compositing. */
function softGfx(verdict, status) {
  if (verdict && verdict.disable) return true;
  const c = status && status.gpu_compositing;
  return typeof c === 'string' ? !/^enabled/.test(c) : false;
}

/**
 * A GPU crash used to switch to software rendering for good: one driver reset, sleep/resume or
 * display change on Windows left the app slow for ever. It now counts only for the same version
 * and for CRASH_TTL; after that the GPU is tried again (and a new crash sets the flag again).
 */
const CRASH_TTL = 3 * 86_400_000;
function crashStillCounts(flag, { version, now = Date.now() } = {}) {
  if (!flag || !flag.crashed) return false;
  if (!flag.version || flag.version !== version) return false;
  const at = Date.parse(flag.at || '');
  return Number.isFinite(at) && now - at < CRASH_TTL;
}

module.exports = { apply, setBusyCheck, relaunchGently, softGfx, crashStillCounts, CRASH_TTL, decide, isVirtualAdapter, windowsAdapters, windowsAdaptersAsync, parseAdapters, cachedWindowsAdapters, refreshAdapterCache };
