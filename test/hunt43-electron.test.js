'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 43, Electron main process: verify_ui credential/permission guards, helio-extension on the extension
// partition, renderer crash recovery, last-window close prompt, About license window, artifact window sandbox +
// CSP + link gate, artifact bridge Drive upload / link confirms, debug-port check for port 0 / pipe / inspect.
// Nothing here reads or writes the real ~/.autobot: credential checks are path-only, temp dirs are private.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ---------------------------------------------------------------- 1. verify_ui
test('verify_ui refuses a credential file and never captures it', async () => {
  const vu = require('../electron/verify-ui');
  const secret = path.join(os.homedir(), '.autobot', 'secrets.json');
  assert.equal(vu.targetUrl(secret), '', 'targetUrl drops a key-store path');
  assert.equal(vu.targetUrl('~/.autobot/secrets.json'), '');
  assert.equal(vu.targetUrl(require('url').pathToFileURL(secret).href), '', 'a file:// URL to it too');
  assert.equal(vu.targetUrl('~/.ssh/id_ed25519'), '');
  assert.match(vu.targetUrl('site/index.html', '/work/proj'), /^file:\/\/\/work\/proj\/site\/index\.html$/, 'ordinary files still load');
  let captured = 0;
  const out = await vu.verifyUi({ url: '~/.autobot/secrets.json' }, { captureFn: async () => { captured += 1; return { shots: [], consoleErrors: [], facts: {}, dir: '' }; }, candidates: [] });
  assert.equal(captured, 0, 'no window was opened');
  assert.match(out, /^Error: .*keeps it private/);
});

test('verify_ui guards its throwaway session (file loads + permissions) before the first load', async () => {
  const vu = require('../electron/verify-ui');
  const order = [];
  const ses = { id: 'verify-ses', webRequest: null, clearStorageData: async () => {}, clearCache: async () => {} };
  const winSec = {
    guardSessionFileLoads: (s, n) => { order.push(['files', s === ses, typeof n.fetch]); return true; },
    guardSessionPermissions: (s) => { order.push(['perms', s === ses]); return true; },
  };
  class BW {
    constructor() { this.webContents = Object.assign(new EventEmitter(), { session: ses, executeJavaScript: async () => ({ title: 't', textChars: 5, elements: 5 }), capturePage: async () => ({ getSize: () => ({ width: 10 }), toJPEG: () => Buffer.from('x') }) }); }
    loadURL() { order.push(['load']); return Promise.resolve(); }
    destroy() {}
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h43-vu-'));
  try {
    await vu.capture({ url: 'https://example.com/', sizes: ['phone'], waitMs: 0, timeoutMs: 10, BrowserWindow: BW, outDir: dir, winSec, net: { fetch: () => {} } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(order.slice(0, 3), [['files', true, 'function'], ['perms', true], ['load']]);
  // and the real guard denies camera/mic/location for that session
  const ws = require('../electron/window-security');
  let handler = null; const real = { setPermissionRequestHandler: (f) => { handler = f; } };
  vu.guardCaptureSession(real, { winSec: ws, net: null });
  let granted = null; handler(null, 'media', (v) => { granted = v; });
  assert.equal(granted, false);
  handler(null, 'geolocation', (v) => { granted = v; });
  assert.equal(granted, false);
});

// ---------------------------------------------------------------- 8. debug-port guard
test('debug-port guard: port 0, the pipe and an open inspector count as exposed', async () => {
  const dpg = require('../electron/debug-port-guard');
  const app = { isPackaged: true };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h43-dpg-'));
  try {
    let exposed = null; const onExposed = (x) => { exposed = x; };
    // port 0, no DevToolsActivePort written in this run: closed
    assert.equal(await dpg.verifyClosed(app, ['/app', '--remote-debugging-port=0'], { userDataDir: dir, recheckMs: 0, onExposed }), true);
    assert.equal(exposed, null);
    // a stale file from an earlier run is not this run's server
    const f = path.join(dir, 'DevToolsActivePort');
    fs.writeFileSync(f, '41234\n/devtools/browser/x');
    const old = (Date.now() - 3600e3) / 1000; fs.utimesSync(f, old, old);
    assert.equal(await dpg.verifyClosed(app, ['/app', '--remote-debugging-port=0'], { userDataDir: dir, recheckMs: 0, processStartMs: Date.now() - 1000, onExposed }), true);
    // written in this run: exposed, with the port Chromium chose
    fs.writeFileSync(f, '41234\n/devtools/browser/x');
    assert.equal(await dpg.verifyClosed(app, ['/app', '--remote-debugging-port=0'], { userDataDir: dir, recheckMs: 0, processStartMs: Date.now() - 1000, onExposed }), false);
    assert.equal(exposed, 41234);
    // no userData folder known: fail closed
    exposed = null;
    assert.equal(await dpg.verifyClosed({ isPackaged: true, getPath: () => { throw new Error('x'); } }, ['/app', '--remote-debugging-port=0'], { onExposed }), false);
    assert.equal(exposed, 'port');
    // the pipe cannot be probed: exposed
    exposed = null;
    assert.equal(await dpg.verifyClosed(app, ['/app', '--remote-debugging-pipe'], { onExposed }), false);
    assert.equal(exposed, 'pipe');
    // --inspect: exposed only when the inspector really listens
    exposed = null;
    assert.equal(await dpg.verifyClosed(app, ['/app', '--inspect=9229'], { inspectorUrl: () => undefined, onExposed }), true);
    assert.equal(await dpg.verifyClosed(app, ['/app', '--inspect'], { inspectorUrl: () => 'ws://127.0.0.1:9229/x', onExposed }), false);
    assert.equal(exposed, 'inspect');
    // development builds are never checked
    assert.equal(await dpg.verifyClosed({ isPackaged: false }, ['/app', '--remote-debugging-pipe']), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 3. renderer recovery
function fakeMainWin() {
  const win = new EventEmitter();
  win.webContents = new EventEmitter();
  win.reloads = 0; win.closed = 0;
  win.webContents.reload = () => { win.reloads += 1; };
  win.isDestroyed = () => false;
  win.close = () => { win.closed += 1; };
  return win;
}
test('a crashed main window reloads up to 3 times a minute, then asks', async () => {
  const rr = require('../electron/renderer-recovery');
  let t = 1000; const boxes = []; let answer = 0;
  const dialog = { showMessageBox: (w, o) => { boxes.push(o); return Promise.resolve({ response: answer }); } };
  const win = fakeMainWin();
  rr.attach(win, { dialog, now: () => t, log: () => {} });
  win.webContents.emit('render-process-gone', {}, { reason: 'clean-exit' });
  win.webContents.emit('render-process-gone', {}, { reason: 'killed' });
  assert.equal(win.reloads, 0, 'a normal or requested exit is left alone');
  for (let i = 0; i < 3; i++) win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(win.reloads, 3);
  win.webContents.emit('render-process-gone', {}, { reason: 'oom' });
  assert.equal(win.reloads, 3, 'the 4th crash within a minute does not reload by itself');
  assert.equal(boxes.length, 1); assert.match(boxes[0].message, /stopped working/);
  await new Promise((r) => setImmediate(r));
  assert.equal(win.reloads, 4, '"Reload" reloads');
  t += 61000; // a minute later the budget is back
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(win.reloads, 5);
  // a hung page: one dialog until answered
  answer = 1;
  win.emit('unresponsive'); win.emit('unresponsive');
  assert.equal(boxes.length, 2);
  await new Promise((r) => setImmediate(r));
  assert.equal(win.reloads, 6);
});

// ---------------------------------------------------------------- 4. last window close
function lwHarness({ platform = 'win32', runs = 1, tray = false, others = [] } = {}) {
  const { createLastWindowGuard } = require('../electron/last-window-guard');
  const app = new EventEmitter();
  const shown = []; let answer = 1;
  const dialog = { showMessageBox: (w, o) => { shown.push(o); return Promise.resolve({ response: answer }); } };
  let confirms = 0; const quitGuard = { confirm: () => { confirms += 1; } };
  const win = fakeMainWin();
  const all = [win, ...others];
  const runMap = new Map(Array.from({ length: runs }, (_, i) => [`r${i}`, {}]));
  const g = createLastWindowGuard({ app, dialog, runs: runMap, quitGuard, getSettings: () => ({ keepInTray: tray }), allWindows: () => all, platform }).install();
  g.attach(win);
  const close = () => { let prevented = false; win.emit('close', { preventDefault() { prevented = true; } }); return prevented; };
  return { app, win, g, shown, close, setAnswer: (a) => { answer = a; }, confirms: () => confirms };
}
test('Windows/Linux: closing the last window while an agent works asks; Cancel keeps it, Quit closes it', async () => {
  const h = lwHarness();
  assert.equal(h.close(), true, 'the close is held');
  assert.equal(h.shown.length, 1); assert.match(h.shown[0].message, /agent is still working in 1 chat/);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.win.closed, 0, 'Cancel keeps the window');
  assert.equal(h.confirms(), 0);
  h.setAnswer(0);
  assert.equal(h.close(), true);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.confirms(), 1, 'Quit marks the quit as answered for quit-guard');
  assert.equal(h.win.closed, 1, 'and closes the window');
  assert.equal(h.close(), false, 'the agreed close goes through');
});
test('no prompt on macOS, with the tray, with another window, with no run, or during a quit', () => {
  assert.equal(lwHarness({ platform: 'darwin' }).close(), false);
  assert.equal(lwHarness({ tray: true }).close(), false);
  assert.equal(lwHarness({ others: [{ isDestroyed: () => false }] }).close(), false);
  assert.equal(lwHarness({ runs: 0 }).close(), false);
  const q = lwHarness();
  q.app.emit('before-quit', { preventDefault() {} }); // quit-guard let it through
  assert.equal(q.close(), false, 'a quit already asked');
  const held = lwHarness();
  const ev = { preventDefault() {} };
  held.app.emit('before-quit', ev); ev.preventDefault(); // quit-guard held the quit (its prompt); later Cancel
  assert.equal(held.close(), true, 'a cancelled quit does not let a later close through unasked');
});

// ---------------------------------------------------------------- 2, 5, 6, 7: ipc-windows-extensions
function loadWindowsExt() {
  const created = []; const handlers = new Map(); const opened = []; const boxes = []; let answer = 1;
  const sessions = new Map();
  const mkSession = (name) => {
    const s = { name, handled: new Map(), permHandler: null,
      protocol: { handle: (scheme, fn) => { s.handled.set(scheme, fn); }, isProtocolHandled: (scheme) => s.handled.has(scheme) },
      setPermissionRequestHandler: (f) => { s.permHandler = f; }, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {},
      extensions: { getAllExtensions: () => [], loadExtension: async () => { throw new Error('not native'); } } };
    return s;
  };
  const defaultSession = mkSession('default');
  class WC extends EventEmitter { constructor(ses) { super(); this.session = ses; this.openHandler = null; } setWindowOpenHandler(f) { this.openHandler = f; } }
  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super(); this.opts = opts; this.id = created.length + 1; this.destroyed = false;
      const part = opts && opts.webPreferences && opts.webPreferences.partition;
      this.webContents = new WC(part ? electron.session.fromPartition(part) : defaultSession);
      created.push(this);
    }
    loadURL(u) { this.url = u; return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    setMenuBarVisibility() {}
    static fromWebContents(wc) { return created.find((w) => w.webContents === wc) || null; }
    static getAllWindows() { return created; }
  }
  const electron = {
    BrowserWindow,
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
    shell: { openExternal: (u) => { opened.push(u); return Promise.resolve(); }, openPath: (p) => { opened.push(p); return Promise.resolve(electron.cannotOpen || ''); } },
    screen: {}, app: { getVersion: () => '0.0.0', name: 'Akron Code', on() {} },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
    session: { fromPartition: (p) => { if (!sessions.has(p)) sessions.set(p, mkSession(p)); return sessions.get(p); }, defaultSession },
    dialog: { showMessageBox: (w, o) => { boxes.push(o || w); return Promise.resolve({ response: answer }); } },
  };
  const origLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return electron; return origLoad.apply(this, arguments); };
  const file = path.join(ROOT, 'electron', 'ipc', 'ipc-windows-extensions.js');
  delete require.cache[file];
  let reg;
  try { reg = require(file); } finally { Module._load = origLoad; }
  const windows = new Set();
  const mcpCalls = [];
  const bound = [];
  const ctx = {
    windows, artifactWindows: new Map(), extensionWindows: new Map(), windowIconProps: () => ({}), winFor: () => null,
    findMainWindow: () => null, focusMainWindow() {}, createWindow() {}, createTray() {}, store: { getSettings: () => ({}) },
    artifactcanvas: { isCanvas: (l) => l === 'slides', canvasHtml: () => '' },
    artifactstore: { keyFor: () => 'canvas-abc', get: () => null },
    artifacttypes: { faviconDataUri: () => '', documentTitle: (l, n) => n || 'Artifact', windowTitle: (l, n) => n || 'Artifact' },
    extHost: { scan() {}, installed: () => ({ ok: true, manifest: {}, name: 'Ext' }), messagesOf: () => ({ hi: { message: 'Hello' } }), extensionDir: () => null, detachSink() {}, attachSink() {}, bindSender(wc, id) { bound.push([wc, id]); }, pageGone() {}, reportAgain() {}, servePage: (u) => ({ ok: true, body: 'page:' + u, mime: 'text/html' }), extensions: new Map() },
    extensionhost: { normalizeExtensionId: (x) => String(x || ''), safeExtensionPath: (p) => p, sanitizeError: (e) => String(e && e.message), registerIpc() {}, backgroundPath: require('../electron/extensionhost').backgroundPath },
    unfurlMod: {}, compliance: {}, computeruse: {}, brandGuard: {}, broadcast() {}, pendingComputerUseRef: { waiters: new Map() },
    mcp: { servers: new Map(), callTool: async (...a) => { mcpCalls.push(a); return {}; } },
    gdrive: { status: () => { mcpCalls.push('status'); return { connected: false }; } },
    computer: {}, oneLine: String, describeConnectError: String,
  };
  const ctrl = reg(ctx);
  return { bound, ctrl, ctx, created, handlers, opened, boxes, electron, setAnswer: (a) => { answer = a; }, sessions, windows, mcpCalls, BrowserWindow };
}

test('helio-extension is served on the extension partition, which also denies camera/mic by default', async () => {
  const h = loadWindowsExt();
  const r = await h.ctrl.createExtensionWindow({ extensionId: 'abc' });
  assert.equal(r.ok, true); assert.match(r.url, /^helio-extension:\/\/abc\//, 'hosted fallback');
  const ses = h.sessions.get('persist:helio-extensions');
  assert.ok(ses, 'the partition session exists');
  assert.equal(typeof ses.handled.get('helio-extension'), 'function', 'the scheme is handled on that session');
  const res = await ses.handled.get('helio-extension')({ url: 'helio-extension://abc/index.html' });
  assert.equal(res.status, 200); assert.equal(await res.text(), 'page:helio-extension://abc/index.html');
  let granted = null; ses.permHandler(null, 'media', (v) => { granted = v; });
  assert.equal(granted, false, 'no camera/microphone unasked');
  const created = h.created[h.created.length - 1];
  assert.equal(created.webContents.session, ses);
  assert.deepEqual(h.bound.map(([wc, id]) => [wc === created.webContents, id]), [[true, 'abc']], 'the page is known as a page of this extension, and of no other');
  const told = created.opts.webPreferences.additionalArguments.find((x) => x.startsWith('--helio-descriptor='));
  assert.deepEqual(JSON.parse(Buffer.from(told.split('=')[1], 'base64').toString()).messages, { hi: { message: 'Hello' } }, 'its words in its own language');
  // main.js uses the same handler for the default session
  assert.match(read('electron/main.js'), /protocol\.handle\('helio-extension', winExtCtrl\.serveHelioExtension\)/);
});

test('About "Open license" opens the in-app text window and returns the real result', () => {
  const h = loadWindowsExt();
  const r = h.ctrl.openLegalDoc('license');
  assert.equal(r.ok, true);
  const w = h.created.find((x) => x.id === r.windowId);
  assert.ok(w, 'a window was made');
  assert.equal(w.opts.webPreferences.javascript, false);
  assert.equal(w.opts.webPreferences.sandbox, true);
  assert.match(decodeURIComponent(w.url), /<pre>/);
  const main = read('electron/main.js');
  const i = main.indexOf("ipcMain.handle('autobot:openLegalDoc'");
  const line = main.slice(i, main.indexOf('\n', i)).replace(/\/\/.*$/, '');
  assert.match(line, /winExtCtrl\.openLegalDoc\(which\)/);
  assert.doesNotMatch(line, /shell\.openPath/);
});

test('About "Open-source licences" opens the folder beside the app, or its index when the system cannot', async (t) => {
  const was = process.resourcesPath; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-about-'));
  t.after(() => { process.resourcesPath = was; fs.rmSync(dir, { recursive: true, force: true }); });
  const h = loadWindowsExt(); process.resourcesPath = dir;
  const none = await h.ctrl.openLegalDoc('licenses');
  assert.equal(none.ok, false); assert.match(none.error, /has no licenses folder/); assert.deepEqual(h.opened, []);
  fs.mkdirSync(path.join(dir, 'licenses')); fs.writeFileSync(path.join(dir, 'licenses', 'README.txt'), 'the index of the licences');
  assert.deepEqual(await h.ctrl.openLegalDoc('licenses'), { ok: true, path: path.join(dir, 'licenses') });
  assert.deepEqual(h.opened, [path.join(dir, 'licenses')]); assert.equal(h.created.length, 0);
  // Nobody may open the folder of a Microsoft Store copy: there a copy of it is shown, new each time.
  const was2 = process.windowsStore; const wasHome = process.env.AUTOBOT_HOME; process.windowsStore = true; process.env.AUTOBOT_HOME = path.join(dir, 'data');
  fs.mkdirSync(path.join(dir, 'data', 'licenses'), { recursive: true }); fs.writeFileSync(path.join(dir, 'data', 'licenses', 'old.txt'), 'of an older version');
  try { assert.deepEqual(await h.ctrl.openLegalDoc('licenses'), { ok: true, path: path.join(dir, 'data', 'licenses') }); } finally { process.windowsStore = was2; if (wasHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = wasHome; }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data', 'licenses')), ['README.txt']);
  h.electron.cannotOpen = 'no program for folders';
  const r = await h.ctrl.openLegalDoc('licenses'); assert.equal(r.ok, true);
  assert.match(decodeURIComponent(h.created.find((w) => w.id === r.windowId).url), /<pre>the index of the licences<\/pre>/);
});

test('artifact window: sandboxed, connect-src none, links only after a real click or a yes', async () => {
  const h = loadWindowsExt();
  const r = h.ctrl.createArtifactWindow({ name: 'Page', language: 'html', content: '<script>fetch("https://x")</script>' });
  const w = h.created.find((x) => x.id === r.windowId);
  assert.equal(w.opts.webPreferences.sandbox, true);
  const doc = decodeURIComponent(w.url.replace(/^data:text\/html;charset=utf-8,/, ''));
  const csp = doc.indexOf(`<meta http-equiv="Content-Security-Policy" content="connect-src 'none'">`);
  assert.ok(csp > 0 && csp < doc.indexOf('<script>'), 'the CSP comes before the model HTML');
  // window.open without a gesture: dialog, Cancel → nothing opened
  assert.deepEqual(w.webContents.openHandler({ url: 'https://evil.example/' }), { action: 'deny' });
  await new Promise((r2) => setImmediate(r2));
  assert.equal(h.boxes.length, 1); assert.deepEqual(h.opened, []);
  // a real click seen by main: opens directly
  w.webContents.emit('input-event', {}, { type: 'mouseDown' });
  w.webContents.openHandler({ url: 'https://docs.example/' });
  await new Promise((r2) => setImmediate(r2));
  assert.deepEqual(h.opened, ['https://docs.example/']); assert.equal(h.boxes.length, 1);
  // file: and custom schemes never
  w.webContents.openHandler({ url: 'file:///etc/passwd' });
  await new Promise((r2) => setImmediate(r2));
  assert.deepEqual(h.opened, ['https://docs.example/']);
  // a canvas document (with preload) is sandboxed too and keeps its key argument
  const c = h.ctrl.createArtifactWindow({ name: 'Deck', language: 'slides', content: 'x' });
  const cw = h.created.find((x) => x.id === c.windowId);
  assert.equal(cw.opts.webPreferences.sandbox, true);
  assert.deepEqual(cw.opts.webPreferences.additionalArguments, ['--helio-artifact-key=canvas-abc']);
});

test('artifact bridge: Drive upload and links need a native yes; the app UI is not asked', async () => {
  const h = loadWindowsExt();
  const r = h.ctrl.createArtifactWindow({ name: 'Deck', language: 'slides', content: 'x' });
  const art = h.created.find((x) => x.id === r.windowId);
  const upload = h.handlers.get('autobot:slidesUpload');
  h.setAnswer(1);
  const no = await upload({ sender: art.webContents }, { name: 'Deck', html: '<p>secret</p>' });
  assert.equal(no.canceled, true);
  assert.deepEqual(h.mcpCalls, [], 'nothing reached Drive');
  assert.match(h.boxes[0].message, /Upload “Deck” to Google Drive\?/);
  h.setAnswer(0);
  const yes = await upload({ sender: art.webContents }, { name: 'Deck', html: '<p>x</p>' });
  assert.equal(yes.needsConnector, true, 'after yes the normal upload runs');
  // the app's own window: no dialog
  const appWin = new h.BrowserWindow({ webPreferences: {} }); h.windows.add(appWin);
  const before = h.boxes.length;
  await upload({ sender: appWin.webContents }, { name: 'D', html: '<p>x</p>' });
  assert.equal(h.boxes.length, before);
  // links from the bridge: always asked, even right after a click
  const openExt = h.handlers.get('autobot:artifactOpenExternal');
  art.webContents.emit('input-event', {}, { type: 'mouseDown' });
  h.setAnswer(1);
  assert.deepEqual(await openExt({ sender: art.webContents }, 'https://a.example/'), { ok: false, canceled: true });
  h.setAnswer(0);
  assert.deepEqual(await openExt({ sender: art.webContents }, 'https://a.example/'), { ok: true });
  assert.deepEqual(h.opened, ['https://a.example/']);
  assert.equal((await openExt({ sender: art.webContents }, 'file:///x')).ok, false);
});

test('artifact preload routes the bridge link call to the confirming channel', () => {
  const invoked = []; let bridge = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (n, b) => { bridge = b; } },
    ipcRenderer: { invoke: (ch, p) => { invoked.push([ch, p]); return Promise.resolve({}); }, on() {} },
  };
  const origLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return electron; return origLoad.apply(this, arguments); };
  const file = path.join(ROOT, 'electron', 'artifact-preload.js');
  delete require.cache[file];
  try { require(file); } finally { Module._load = origLoad; delete require.cache[file]; }
  bridge.invoke('autobot:openExternal', 'https://a.example/');
  bridge.invoke('autobot:slidesUpload', { name: 'x' });
  bridge.invoke('autobot:mcpConnect', {});
  assert.deepEqual(invoked.map((x) => x[0]), ['autobot:artifactOpenExternal', 'autobot:slidesUpload']);
});

// ---------------------------------------------------------------- main.js wiring
test('main.js wires the new guards and stays within its line budget', () => {
  const main = read('electron/main.js');
  assert.ok(main.split('\n').length <= 1598);
  assert.match(main, /require\('\.\/renderer-recovery'\)\.attach\(win, \{ dialog \}\)/);
  assert.match(main, /lastWindowGuard\.attach\(win\)/);
  const inst = main.indexOf("require('./last-window-guard').createLastWindowGuard(");
  assert.ok(inst > 0 && inst < main.indexOf("app.on('before-quit'"), 'its before-quit listener runs before quit-guard\'s');
});
