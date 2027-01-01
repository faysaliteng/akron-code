'use strict';
// `app` for the sidecar: paths, version, lifecycle events and quitting, the way Electron's main process has them.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const channel = require('../channel');
const urls = require('./urls');

const pkg = (() => { try { return JSON.parse(fs.readFileSync(path.join(urls.appRoot(), 'package.json'), 'utf8')); } catch (_) { return {}; } })();

function preventable() {
  const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; } };
  return ev;
}

function appDataDir() {
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  if (process.platform === 'win32') return process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return process.env.XDG_CONFIG_HOME || path.join(home, '.config');
}

class App extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this._name = pkg.productName || 'Akron Code';
    this._paths = new Map();
    this._ready = false;
    this._readyPromise = new Promise((r) => { this._resolveReady = r; });
    this._quitting = false;
    this._relaunch = false;
    this._badge = 0;
    this._menu = null;
    // No Chromium reads them; the app asks for its own again (use-mock-keychain, electron/keychain-policy.js).
    const switches = new Map();
    this.commandLine = { appendSwitch: (n, v = '') => { switches.set(String(n).toLowerCase(), String(v)); }, appendArgument() {}, hasSwitch: (n) => switches.has(String(n).toLowerCase()), getSwitchValue: (n) => switches.get(String(n).toLowerCase()) || '', removeSwitch: (n) => { switches.delete(String(n).toLowerCase()); } };
    this.userAgentFallback = `AkronCode/${this.getVersion()} (Tauri)`;
    this.runningUnderARM64Translation = false;
    this.accessibilitySupportEnabled = false;
    if (process.platform === 'darwin') {
      const self = this;
      this.dock = {
        setBadge(t) { self._dockBadge = String(t || ''); const n = parseInt(self._dockBadge, 10); channel.hostInTurn('badge', 'app.badge', { count: Number.isFinite(n) ? n : (self._dockBadge ? 1 : 0) }); },
        getBadge() { return self._dockBadge || ''; },
        bounce() { return 0; }, cancelBounce() {}, downloadFinished() {},
        show() { return Promise.resolve(); }, hide() {}, isVisible() { return true; },
        setIcon() {}, setMenu() {}, getMenu() { return null; },
      };
    }
  }
  get name() { return this._name; }
  set name(v) { this._name = String(v); }
  get isPackaged() { return process.env.AKRON_IS_PACKAGED === '1'; }
  get applicationMenu() { return this._menu; }
  set applicationMenu(m) { require('./menu').Menu.setApplicationMenu(m); }
  getName() { return this._name; }
  setName(v) { this._name = String(v); }
  getVersion() { return process.env.AKRON_APP_VERSION || pkg.version || '0.0.0'; }
  getAppPath() { return urls.appRoot(); }
  getPath(name) {
    if (this._paths.has(name)) return this._paths.get(name);
    const home = os.homedir();
    switch (name) {
      case 'home': return home;
      case 'appData': return appDataDir();
      case 'userData': return process.env.AKRON_USER_DATA_DIR || path.join(appDataDir(), this._name); // the override keeps test runs away from a real profile
      case 'sessionData': return this.getPath('userData');
      case 'temp': return os.tmpdir();
      case 'exe': return process.env.AKRON_EXEC_PATH || process.execPath;
      case 'module': return process.execPath;
      case 'desktop': return path.join(home, 'Desktop');
      case 'documents': return path.join(home, 'Documents');
      case 'downloads': return path.join(home, 'Downloads');
      case 'music': return path.join(home, 'Music');
      case 'pictures': return path.join(home, 'Pictures');
      case 'videos': return path.join(home, process.platform === 'darwin' ? 'Movies' : 'Videos');
      case 'recent': return path.join(appDataDir(), 'Microsoft', 'Windows', 'Recent');
      case 'logs': return process.platform === 'darwin' ? path.join(home, 'Library', 'Logs', this._name) : path.join(this.getPath('userData'), 'logs');
      case 'crashDumps': return path.join(this.getPath('userData'), 'Crashpad');
      default: throw new Error(`Failed to get '${name}' path`);
    }
  }
  setPath(name, p) { this._paths.set(name, String(p)); }
  setAppLogsPath(p) { this._paths.set('logs', p || this.getPath('logs')); }
  getLocale() { try { return Intl.DateTimeFormat().resolvedOptions().locale || 'en-US'; } catch (_) { return 'en-US'; } }
  getSystemLocale() { return this.getLocale(); }
  getPreferredSystemLanguages() { return [this.getLocale()]; }
  getLocaleCountryCode() { const m = this.getLocale().match(/-([A-Z]{2})\b/); return m ? m[1] : ''; }
  isReady() { return this._ready; }
  whenReady() { return this._readyPromise; }
  _markReady() {
    if (this._ready) return;
    this._ready = true;
    this.emit('will-finish-launching');
    this._resolveReady();
    this.emit('ready', preventable(), {});
  }
  // Single instance: the Rust shell's plugin already refused a second copy of this version, and ../alone.js an Electron version.
  requestSingleInstanceLock() { return true; }
  hasSingleInstanceLock() { return true; }
  releaseSingleInstanceLock() {}
  setAsDefaultProtocolClient() { return true; }
  removeAsDefaultProtocolClient() { return true; }
  isDefaultProtocolClient() { return false; }
  getApplicationNameForProtocol() { return ''; }
  setAppUserModelId() {} setUserTasks() { return true; } setJumpList() {} setActivationPolicy() {}
  setBadgeCount(n) { this._badge = Number(n) || 0; channel.hostInTurn('badge', 'app.badge', { count: this._badge }); return true; }
  getBadgeCount() { return this._badge; }
  setLoginItemSettings() {}
  getLoginItemSettings() { return { openAtLogin: false, openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false, restoreState: false, executableWillLaunchAtLogin: false, launchItems: [] }; }
  getGPUFeatureStatus() { return { gpu_compositing: (channel.hello() || {}).noCard ? 'disabled_software' : 'enabled' }; } // `noCard`: said by the shell at the start (src-tauri/src/host.rs)
  getGPUInfo() { return Promise.resolve({}); }
  disableHardwareAcceleration() { if (process.platform === 'win32') channel.hostQuiet('window.software'); }
  isHardwareAccelerationEnabled() { return true; }
  disableDomainBlockingFor3DAPIs() {}
  getAppMetrics() {
    const m = process.memoryUsage();
    return [{ pid: process.pid, type: 'Browser', name: 'Akron back end (Node)', creationTime: Date.now() - process.uptime() * 1000, memory: { workingSetSize: Math.round(m.rss / 1024), peakWorkingSetSize: Math.round(m.rss / 1024) }, cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 } }];
  }
  getFileIcon() { return Promise.resolve(require('./native-image').nativeImage.createEmpty()); }
  setAboutPanelOptions() {} showAboutPanel() {}
  isAccessibilitySupportEnabled() { return false; } setAccessibilitySupportEnabled() {}
  isEmojiPanelSupported() { return false; } showEmojiPanel() {}
  isInApplicationsFolder() { return String(this.getPath('exe')).startsWith('/Applications/'); }
  moveToApplicationsFolder() { return false; }
  isSecureKeyboardEntryEnabled() { return false; } setSecureKeyboardEntryEnabled() {}
  configureHostResolver() {} enableSandbox() {}
  addRecentDocument() {} clearRecentDocuments() {}
  setProxy() { return Promise.resolve(); } resolveProxy() { return Promise.resolve('DIRECT'); }
  focus() {
    const { BrowserWindow } = require('./browser-window');
    const w = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (w) w.focus();
  }
  hide() { channel.hostInTurn('app.seen', 'app.hide'); }
  show() { channel.hostInTurn('app.seen', 'app.show'); }
  isHidden() { return false; }
  relaunch() { this._relaunch = true; }
  exit(code = 0) {
    this._quitting = true;
    const op = this._relaunch ? 'app.relaunch' : 'app.quit';
    channel.host(op, { code }).catch(() => {});
    setTimeout(() => process.exit(code), 400).unref();
  }
  quit() {
    if (this._quitting || this._asks) return;
    const ev = preventable();
    this.emit('before-quit', ev);
    if (ev.defaultPrevented) return;
    const { BrowserWindow } = require('./browser-window');
    for (const w of BrowserWindow.getAllWindows()) {
      const cev = preventable();
      w.emit('close', cev);
      if (cev.defaultPrevented) return; // a window refused (an agent still working): no quit
    }
    // The pages come after the windows, as in Electron: one that holds its window back (a file that is not saved) ends the quitting.
    const may = BrowserWindow.getAllWindows().map((w) => require('./leaving').ask(w));
    if (may.every((m) => m === true)) { this._leave(); return; }
    this._asks = true;
    Promise.all(may).then((all) => { this._asks = false; if (all.every(Boolean)) this._leave(); });
  }
  _leave() {
    const { BrowserWindow } = require('./browser-window');
    for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch (_) {} }
    const wq = preventable();
    this.emit('will-quit', wq);
    if (wq.defaultPrevented) return;
    this._quitting = true;
    this.emit('quit', preventable(), 0);
    require('./leaving').write(this);
    this.exit(0);
  }
  _onShellEvent(m) {
    switch (m.e) {
      case 'second-instance': this.emit('second-instance', preventable(), Array.isArray(m.argv) ? m.argv : [], String(m.cwd || ''), {}); break;
      case 'open-url': { const ev = preventable(); this.emit('open-url', ev, String(m.url || '')); break; }
      case 'activate': this.emit('activate', preventable(), !!m.hasVisibleWindows); break;
      case 'window-all-closed':
        if (this.listenerCount('window-all-closed') > 0) this.emit('window-all-closed');
        else this.quit();
        break;
      case 'quit-requested': this.quit(); break;
      case 'theme': require('./misc').nativeTheme._setSystem(m.theme); break;
      default: break;
    }
  }
}

module.exports = { App, appDataDir };
