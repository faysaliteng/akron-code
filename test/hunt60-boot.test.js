'use strict';
require('./helpers/seal-home');
require('./helpers/private-home'); // its own home: the settings test writes settings.json
// Hunt round 22 (boot): tray image per platform, akron:// for an AppImage, launch-at-login restore on Linux,
// the Wayland global-shortcut portal, and the Microsoft Store copy (identity, launch at login).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sys = require('../electron/app-system');
const ROOT = path.join(__dirname, '..');
const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');

function pngSize(file) {
  const b = fs.readFileSync(file);
  assert.equal(b.slice(1, 4).toString('latin1'), 'PNG', file + ' is a PNG');
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25] };
}

test('tray: macOS keeps the template image, Windows and Linux get the coloured mark', () => {
  assert.deepEqual(sys.trayImageFiles('darwin'), ['trayTemplate.png']);
  assert.equal(sys.trayImageFiles('win32')[0], 'trayColor.ico');
  assert.equal(sys.trayImageFiles('linux')[0], 'trayLinux.png');
  for (const p of ['win32', 'linux']) {
    assert.ok(!sys.trayImageFiles(p)[0].startsWith('trayTemplate'), p + ' does not start with the black template');
    for (const f of sys.trayImageFiles(p)) assert.ok(fs.existsSync(path.join(ROOT, 'electron', f)), f + ' is shipped');
  }
  assert.deepEqual([pngSize(path.join(ROOT, 'electron', 'trayColor.png')).w, pngSize(path.join(ROOT, 'electron', 'trayColor@2x.png')).w], [16, 32]);
  assert.deepEqual([pngSize(path.join(ROOT, 'electron', 'trayLinux.png')).w, pngSize(path.join(ROOT, 'electron', 'trayLinux@2x.png')).w], [22, 44]);
  // .ico: reserved 0, type 1, entries 16 and 32 px (PNG payloads)
  const ico = fs.readFileSync(path.join(ROOT, 'electron', 'trayColor.ico'));
  assert.equal(ico.readUInt16LE(0), 0); assert.equal(ico.readUInt16LE(2), 1);
  const n = ico.readUInt16LE(4); const sizes = [];
  for (let i = 0; i < n; i++) {
    const e = 6 + i * 16; sizes.push(ico[e] || 256);
    const off = ico.readUInt32LE(e + 12); const len = ico.readUInt32LE(e + 8);
    assert.ok(off + len <= ico.length, 'entry inside the file');
    assert.equal(ico.slice(off + 1, off + 4).toString('latin1'), 'PNG');
  }
  assert.ok(sizes.includes(16) && sizes.includes(32), 'ico has 16 and 32 px');
  // coloured, not black: the source mark is emerald
  const svg = fs.readFileSync(path.join(ROOT, 'build', 'tray-color.svg'), 'utf8');
  assert.match(svg, /fill="#10B981"/); assert.doesNotMatch(svg, /fill="#000000"/);
  // main.js takes the file from trayImageFiles, not a fixed trayTemplate.png
  const fn = mainSrc.slice(mainSrc.indexOf('function createTray('), mainSrc.indexOf('function registerQuickShortcuts('));
  assert.match(fn, /trayImageFiles\(\)/);
  assert.doesNotMatch(fn, /createFromPath\(path\.join\(__dirname, 'trayTemplate\.png'\)\)/);
});

test('AppImage: akron:// handler entry with the AppImage as Exec, then xdg-mime default', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60-data-'));
  const calls = [];
  const execFileImpl = (cmd, args, opts, cb) => { calls.push([cmd, ...args]); assert.equal(typeof cb, 'function'); };
  const env = { XDG_DATA_HOME: data, APPIMAGE: '/home/u/Apps/Akron "Code" 100%.AppImage' };
  const r = sys.registerAppImageProtocol({ platform: 'linux', env, execFileImpl });
  assert.equal(r.ok, true); assert.equal(r.changed, true);
  const file = path.join(data, 'applications', 'akron-code.desktop');
  assert.equal(r.file, file);
  const txt = fs.readFileSync(file, 'utf8');
  assert.match(txt, /^\[Desktop Entry\]\n/);
  assert.match(txt, /\nMimeType=x-scheme-handler\/akron;x-scheme-handler\/helio;\n/);
  // quoted, " escaped, then the string-escape layer doubles the backslash; % doubled; %u is the link
  assert.ok(txt.includes('\nExec="/home/u/Apps/Akron \\\\"Code\\\\" 100%%.AppImage" %u\n'), txt);
  assert.doesNotMatch(txt, /\.mount_/);
  assert.deepEqual(calls.filter((c) => c[0] === 'xdg-mime'), [
    ['xdg-mime', 'default', 'akron-code.desktop', 'x-scheme-handler/akron'],
    ['xdg-mime', 'default', 'akron-code.desktop', 'x-scheme-handler/helio'],
  ]);
  // same AppImage again: nothing rewritten, the user's later choice of handler is left alone
  calls.length = 0;
  assert.equal(sys.registerAppImageProtocol({ platform: 'linux', env, execFileImpl }).changed, false);
  assert.equal(calls.length, 0);
  // moved AppImage: entry follows it
  const moved = { ...env, APPIMAGE: '/home/u/Akron.AppImage' };
  assert.equal(sys.registerAppImageProtocol({ platform: 'linux', env: moved, execFileImpl }).changed, true);
  assert.match(fs.readFileSync(file, 'utf8'), /\nExec="\/home\/u\/Akron\.AppImage" %u\n/);
  // never throws: xdg-mime missing (sync throw) or the folder cannot be written
  const throwing = () => { throw new Error('spawn xdg-mime ENOENT'); };
  assert.doesNotThrow(() => sys.registerAppImageProtocol({ platform: 'linux', env: { ...env, APPIMAGE: '/x/y.AppImage' }, execFileImpl: throwing }));
  const badFs = { readFileSync: () => { throw new Error('no'); }, mkdirSync: () => { throw new Error('EACCES'); }, writeFileSync() {} };
  const bad = sys.registerAppImageProtocol({ platform: 'linux', env, fsImpl: badFs, execFileImpl });
  assert.equal(bad.ok, false);
  // deb/rpm copy, other platforms: not touched
  assert.equal(sys.registerAppImageProtocol({ platform: 'linux', env: { XDG_DATA_HOME: data }, execFileImpl }).reason, 'not-appimage');
  assert.equal(sys.registerAppImageProtocol({ platform: 'win32', env, execFileImpl }).reason, 'not-appimage');
  // main.js registerProtocol calls it with both schemes
  const fn = mainSrc.slice(mainSrc.indexOf('function registerProtocol('), mainSrc.indexOf("app.on('open-url'"));
  assert.match(fn, /registerAppImageProtocol\(\{ protocols: PROTOCOLS \}\)/);
});

test('boot restore of launch at login goes through setLaunchAtLogin (Linux autostart follows a moved AppImage)', () => {
  const i = mainSrc.indexOf('s.launchAtLogin === true');
  assert.ok(i > 0);
  const block = mainSrc.slice(i, i + 200);
  assert.match(block, /sysMod\.setLaunchAtLogin\(true, \{ app \}\)/);
  assert.doesNotMatch(block, /app\.setLoginItemSettings/);
});

test('Wayland: GlobalShortcutsPortal is added to enable-features, merged, before ready', () => {
  const mk = (existing) => {
    const sw = new Map(existing ? [['enable-features', existing]] : []);
    return { sw, commandLine: { getSwitchValue: (k) => sw.get(k) || '', appendSwitch: (k, v) => sw.set(k, v) } };
  };
  let a = mk('WaylandWindowDecorations,UseOzonePlatform');
  assert.equal(sys.applyWaylandShortcutPortal(a, { platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' } }), true);
  assert.equal(a.sw.get('enable-features'), 'WaylandWindowDecorations,UseOzonePlatform,GlobalShortcutsPortal');
  assert.equal(sys.applyWaylandShortcutPortal(a, { platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' } }), false, 'not added twice');
  a = mk('');
  assert.equal(sys.applyWaylandShortcutPortal(a, { platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }), true);
  assert.equal(a.sw.get('enable-features'), 'GlobalShortcutsPortal');
  a = mk('');
  assert.equal(sys.applyWaylandShortcutPortal(a, { platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' } }), false);
  assert.equal(sys.applyWaylandShortcutPortal(a, { platform: 'darwin', env: { WAYLAND_DISPLAY: 'w' } }), false);
  assert.equal(a.sw.size, 0);
  const call = mainSrc.indexOf('applyWaylandShortcutPortal(app)');
  assert.ok(call > 0 && call < mainSrc.indexOf('app.whenReady('), 'switch is set before the app is ready');
});

test('Microsoft Store copy: package identity kept, launch at login reported as unsupported', () => {
  let called = 0;
  const app = { setLoginItemSettings: () => { called++; } };
  assert.deepEqual(sys.setLaunchAtLogin(true, { platform: 'win32', app, windowsStore: true }), { ok: false, enabled: false, reason: 'store' });
  assert.equal(sys.setLaunchAtLogin(false, { platform: 'win32', app, windowsStore: true }).ok, true);
  assert.equal(called, 0, 'no Run key from the Store copy');
  assert.equal(sys.setLaunchAtLogin(true, { platform: 'win32', app, windowsStore: false }).ok, true);
  assert.equal(called, 1, 'the classic installer still sets the login item');
  assert.match(mainSrc, /process\.platform === 'win32' && !process\.windowsStore\) \{[^\n]*\n\s*try \{ app\.setAppUserModelId\(APP_USER_MODEL_ID\)/);
});

test('Microsoft Store copy: settings save turns the switch back off and says why', async () => {
  const store = require('../electron/store');
  const ic = require('../electron/ipc-confirm');
  ic.setDialog(() => true);
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60-boot-')));
  const sent = [];
  const wc = { send: (ch, evt) => sent.push(evt) };
  const BrowserWindow = function () {};
  BrowserWindow.getAllWindows = () => [{ isDestroyed: () => false, webContents: wc }];
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), on() {} };
  let loginCalls = 0;
  require('../electron/ipc/ipc-features')({
    app: { getVersion: () => '1.0.0', getPath: () => tmp, setLoginItemSettings: () => { loginCalls++; } },
    ipcMain, shell: {}, dialog: {}, BrowserWindow, session: {},
    store, workspace: { scratch: () => tmp }, mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [],
    autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: tmp, scheduler: {}, sandbox: require('../electron/sandbox'),
    secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
    updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
    browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
    providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
    winFor: () => null, cwdFor: (d) => d || tmp, winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
    hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
    oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
    poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
  });
  const pDesc = Object.getOwnPropertyDescriptor(process, 'platform');
  const hadStore = Object.prototype.hasOwnProperty.call(process, 'windowsStore');
  const oldStore = process.windowsStore;
  const oldCold = process.env.AKRON_COLD_BOOT_CHECK; delete process.env.AKRON_COLD_BOOT_CHECK;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  process.windowsStore = true;
  let res;
  try {
    res = await handlers.get('autobot:setSettings')({ sender: wc }, { launchAtLogin: true, uiSettings: { launchAtLogin: true, _updatedAt: Date.now() } });
  } finally {
    Object.defineProperty(process, 'platform', pDesc);
    if (hadStore) process.windowsStore = oldStore; else delete process.windowsStore;
    if (oldCold !== undefined) process.env.AKRON_COLD_BOOT_CHECK = oldCold;
  }
  assert.equal(loginCalls, 0);
  assert.equal(res.launchAtLoginUnsupported, 'store');
  assert.match(res.error, /Microsoft Store/);
  assert.equal(res.launchAtLogin, false);
  assert.equal(store.getSettings().launchAtLogin, false, 'stored off');
  assert.equal(store.getSettings().uiSettings.launchAtLogin, false);
  const evt = sent.filter((e) => e && e.type === 'settings-saved').pop();
  assert.ok(evt && evt.settings.uiSettings.launchAtLogin === false, 'the window that asked gets its switch back off');
});

test('Settings: the Store copy shows where Windows controls startup instead of a switch that cannot work', () => {
  const fs = require('fs'); const path = require('path');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(pre, /storeCopy: Boolean\(process\.windowsStore \|\| process\.mas\)/);
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'SettingsModalBody.jsx'), 'utf8');
  assert.match(ui, /window\.autobot\.storeCopy\s*\?\s*<p className="muted">To start Akron Code when you sign in/);
});
