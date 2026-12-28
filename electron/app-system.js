'use strict';
/**
 * Desktop System Integration helpers:
 *  - powerSaveBlocker (Prevent Mac/PC Sleep while agent runs)
 *  - Keep Running in System Tray preference state
 */

let blockerId = null;
let keepInTray = false;

function getPowerSaveBlocker() {
  try {
    const electron = require('electron');
    if (electron && electron.powerSaveBlocker) return electron.powerSaveBlocker;
  } catch (_) {}
  return null;
}

function setPreventSleep(enabled) {
  const want = !!enabled;
  const psb = getPowerSaveBlocker();
  if (want) {
    if (psb && (blockerId == null || !psb.isStarted(blockerId))) {
      try { blockerId = psb.start('prevent-app-suspension'); } catch (_) {}
    } else if (blockerId == null) {
      blockerId = 1;
    }
  } else {
    if (psb && blockerId != null && psb.isStarted(blockerId)) {
      try { psb.stop(blockerId); } catch (_) {}
    }
    blockerId = null;
  }
  return getPreventSleepStatus();
}

function getPreventSleepStatus() {
  const psb = getPowerSaveBlocker();
  const active = psb && blockerId != null ? psb.isStarted(blockerId) : blockerId != null;
  return { ok: true, enabled: !!active, blockerId, keepInTray };
}

function setKeepInTray(enabled) {
  keepInTray = !!enabled;
  return { ok: true, keepInTray };
}

// Launch at login. Electron's app.setLoginItemSettings only works on macOS and
// Windows; on Linux it does nothing, so the "Launch Akron Code at login" toggle
// never took effect there. Linux uses an XDG autostart entry instead
// ($XDG_CONFIG_HOME/autostart/akron-code.desktop). An AppImage runs from a
// temporary mount (/tmp/.mount_*), so its entry points at the AppImage file
// ($APPIMAGE), not at process.execPath, which is gone after the app quits.
const AUTOSTART_FILE = 'akron-code.desktop';

/** One Exec= argument: quoted per the Desktop Entry spec, then string-escaped, and % doubled (field codes). */
function desktopExecArg(v) {
  const s = String(v);
  if (/[\r\n]/.test(s)) throw new Error('A path with a line break cannot go into a desktop entry.');
  const quoted = '"' + s.replace(/[\\"`$]/g, (c) => '\\' + c) + '"';
  return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%');
}

function linuxAutostartPath({ env = process.env, homeDir = require('os').homedir() } = {}) {
  const path = require('path');
  const cfg = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(homeDir, '.config');
  return path.join(cfg, 'autostart', AUTOSTART_FILE);
}

// AKRON_EXEC_PATH: in the Rust version this process is the back end, and the app is another program (src-tauri/src/bridge.rs).
function linuxAutostartEntry({ env = process.env, execPath = env.AKRON_EXEC_PATH || process.execPath, argv = process.argv, defaultApp = !!process.defaultApp } = {}) {
  const path = require('path');
  const cmd = env.APPIMAGE ? [env.APPIMAGE] : (defaultApp && argv && argv[1] ? [execPath, path.resolve(argv[1])] : [execPath]);
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Akron Code',
    'Comment=Start Akron Code at login',
    'Exec=' + cmd.map(desktopExecArg).join(' '),
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/** A test build of the Rust version: login and links belong to the Akron Code that is installed on the same computer. */
const testBuild = () => process.akronTauri === true && process.akronRelease !== true;

function setLaunchAtLogin(enabled, { platform = process.platform, app = null, fsImpl = require('fs'), env = process.env, homeDir, execPath, argv, defaultApp, windowsStore = Boolean(process.windowsStore) } = {}) {
  const on = !!enabled;
  // A Microsoft Store (MSIX) copy cannot start itself through the Run key setLoginItemSettings writes (the
  // package's registry writes are virtualised and Windows ignores them), so the setting would claim to work
  // and never start the app. Report it as unsupported; Windows' own Startup apps page controls a Store app.
  if (platform === 'win32' && windowsStore) return { ok: !on, enabled: false, reason: 'store' };
  if (platform !== 'linux') {
    const a = app || require('electron').app;
    a.setLoginItemSettings({ openAtLogin: on, openAsHidden: false });
    return { ok: true, enabled: on };
  }
  if (testBuild()) return { ok: !on, enabled: false, reason: 'test build' };
  const file = linuxAutostartPath({ env, homeDir: homeDir || require('os').homedir() });
  if (!on) {
    try { fsImpl.unlinkSync(file); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    return { ok: true, enabled: false, file };
  }
  const content = linuxAutostartEntry({ env, execPath: execPath || env.AKRON_EXEC_PATH || process.execPath, argv: argv || process.argv, defaultApp: defaultApp != null ? defaultApp : !!process.defaultApp });
  fsImpl.mkdirSync(require('path').dirname(file), { recursive: true });
  fsImpl.writeFileSync(file, content, { mode: 0o644 });
  return { ok: true, enabled: true, file };
}

// app.relaunch() starts /proc/self/exe again. In an AppImage that file lives in the AppImage's FUSE mount
// (/tmp/.mount_*), which is unmounted when the app quits, so the relaunch found nothing to start and the app just
// closed (GPU-crash safe-mode relaunch, Help > Restart). Relaunch the AppImage file itself instead; its AppRun
// mounts it again and adds --no-sandbox itself when needed.
function relaunchOptions({ env = process.env, argv = process.argv } = {}) {
  if (!env || !env.APPIMAGE) return {};
  return { execPath: env.APPIMAGE, args: (Array.isArray(argv) ? argv.slice(1) : []).map(String) };
}

// Tray image per platform. macOS: the black template image the menu bar recolours. Windows and Linux show
// the image as drawn, and the black mark was all but invisible on the dark Windows taskbar and dark Linux
// panels, so they get the emerald mark (build/tray-color.svg): .ico with 16-64 px on Windows, 22/44 px on Linux.
function trayImageFiles(platform = process.platform) {
  if (platform === 'darwin') return ['trayTemplate.png'];
  if (platform === 'win32') return ['trayColor.ico', 'trayColor.png', 'trayTemplate.png'];
  return ['trayLinux.png', 'trayColor.png', 'trayTemplate.png'];
}

// Wayland: Chromium's X11 key grab does not exist, so globalShortcut.register (Quick Entry) failed silently.
// The xdg-desktop-portal GlobalShortcuts backend needs a feature switch set before the app is ready; it is
// added to any enable-features value already given, never in its place.
function applyWaylandShortcutPortal(app, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'linux' || !app || !app.commandLine) return false;
  const wayland = String(env.XDG_SESSION_TYPE || '').toLowerCase() === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
  if (!wayland) return false;
  let cur = '';
  try { cur = String(app.commandLine.getSwitchValue('enable-features') || ''); } catch (_) {}
  const list = cur.split(',').map((x) => x.trim()).filter(Boolean);
  if (list.includes('GlobalShortcutsPortal')) return false;
  list.push('GlobalShortcutsPortal');
  app.commandLine.appendSwitch('enable-features', list.join(','));
  return true;
}

// akron:// links for an AppImage copy. setAsDefaultProtocolClient on Linux names an installed .desktop file,
// which only the deb/rpm packages install, so links never reached an AppImage. Write a user-level handler entry
// whose Exec is the AppImage file (not the temporary /tmp/.mount_* path) and make it the scheme's default.
const PROTOCOL_DESKTOP_FILE = 'akron-code.desktop';

function linuxApplicationsDir({ env = process.env, homeDir = require('os').homedir() } = {}) {
  const path = require('path');
  const data = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(homeDir, '.local', 'share');
  return path.join(data, 'applications');
}

function appImageProtocolEntry(appImage, protocols = ['akron', 'helio']) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Akron Code',
    'Comment=Opens akron:// links in Akron Code',
    'Exec=' + desktopExecArg(appImage) + ' %u',
    'Terminal=false',
    'NoDisplay=true',
    'MimeType=' + protocols.map((p) => 'x-scheme-handler/' + p + ';').join(''),
    '',
  ].join('\n');
}

function registerAppImageProtocol({ platform = process.platform, env = process.env, homeDir, fsImpl = require('fs'), execFileImpl = require('child_process').execFile, protocols = ['akron', 'helio'] } = {}) {
  if (platform !== 'linux' || !env || !env.APPIMAGE) return { ok: false, reason: 'not-appimage' };
  if (testBuild()) return { ok: false, reason: 'test build' };
  try {
    const path = require('path');
    const dir = linuxApplicationsDir({ env, homeDir: homeDir || require('os').homedir() });
    const file = path.join(dir, PROTOCOL_DESKTOP_FILE);
    const content = appImageProtocolEntry(env.APPIMAGE, protocols);
    let old = null;
    try { old = fsImpl.readFileSync(file, 'utf8'); } catch (_) {}
    if (old === content) return { ok: true, file, changed: false };
    fsImpl.mkdirSync(dir, { recursive: true });
    fsImpl.writeFileSync(file, content, { mode: 0o644 });
    const quiet = () => {};
    for (const p of protocols) {
      try { execFileImpl('xdg-mime', ['default', PROTOCOL_DESKTOP_FILE, 'x-scheme-handler/' + p], { timeout: 10000 }, quiet); } catch (_) {}
    }
    try { execFileImpl('update-desktop-database', [dir], { timeout: 10000 }, quiet); } catch (_) {}
    return { ok: true, file, changed: true };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'write failed' };
  }
}

module.exports = {
  trayImageFiles,
  applyWaylandShortcutPortal,
  registerAppImageProtocol,
  appImageProtocolEntry,
  linuxApplicationsDir,
  relaunchOptions,
  setPreventSleep,
  getPreventSleepStatus,
  setKeepInTray,
  setLaunchAtLogin,
  linuxAutostartPath,
  linuxAutostartEntry,
  desktopExecArg,
};
