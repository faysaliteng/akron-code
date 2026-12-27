require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Area "window" of the Tauri build (src-tauri/sidecar/electron-shim/areas/window.js) against a fake shell: what SwoopDive
// needs of the windows, with SwoopDive's own code on top. What only a running app can show is in scripts/tauri/window-proof.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
process.env.AKRON_APP_ROOT = ROOT;
const SIDE = path.join(ROOT, 'src-tauri', 'sidecar');
const PAGE = path.join(ROOT, 'dist', 'index.html');
const turn = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** The stand-in `electron` for one system, and a shell that writes down what it is asked. */
function load(platform, { shell = {} } = {}) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(SIDE)) delete require.cache[k];
  const channel = require(path.join(SIDE, 'channel'));
  const asked = []; const bounds = new Map(); let no = 0;
  const state = (a, more) => { const b = { ...{ x: 100, y: 80, width: 900, height: 700 }, ...bounds.get(a.label), ...more }; bounds.set(a.label, b); return { no: ++no, visible: true, maximized: false, minimized: false, fullscreen: false, ...b }; };
  channel.host = async (op, a) => {
    asked.push({ op, ...(a || {}) });
    if (op === 'window.start') return { pid: 4711, bundle: 'com.akronbot.tauri', active: true, hidden: false, ...shell };
    if (op === 'window.create') return state(a, { visible: a.opts.show, ...(a.opts.width ? { width: a.opts.width, height: a.opts.height } : {}) });
    if (op === 'window.call') {
      if (a.m === 'destroy') return null;
      if (a.m === 'setBounds') return state(a, a.x);
      if (a.m === 'maximize') return state(a, { maximized: true, x: 0, y: 25, width: 1512, height: 900 });
      if (a.m === 'unmaximize') return state(a, { maximized: false });
      return state(a);
    }
    return null;
  };
  const wrote = []; channel.hostQuiet = (op, a) => { channel.host(op, a); }; channel.write = (m) => { wrote.push(m); };
  const real = channel.area; channel.area = (name) => { const a = real(name); a.call = (op, x) => channel.host(`${name}.${op}`, x); a.quiet = (op, x) => { a.call(op, x); }; return a; };
  const electron = require(path.join(SIDE, 'electron-shim'));
  const reached = []; for (const t of ['invoke', 'send']) channel.bus.on(t, (m) => reached.push(m.c)); // stands for the handlers of index.js
  const area = require(path.join(SIDE, 'electron-shim', 'areas', 'window'));
  area.install(electron, {}, platform);
  const of = (w) => asked.filter((m) => m.label === w._label);
  /** What the shell was told about a window, in order, in short. */
  const told = (w) => of(w).map((m) => (m.op === 'window.call' ? m.m : (m.op === 'window.look' ? Object.keys(m).filter((k) => k !== 'op' && k !== 'label').map((k) => `${k}=${JSON.stringify(m[k])}`).join(' ') : m.op.slice(7))));
  return { electron, asked, of, told, area: area.area, state, channel, wrote, reached };
}
const shown = async (h, o = {}) => { const w = new h.electron.BrowserWindow({ width: 900, height: 700, ...o }); w.loadFile(PAGE); await turn(); return w; };
const under = (h, platform, o = {}) => require('../electron/swoopdive-underneath').createUnderneath({ platform, electron: h.electron, ...o });

test('macOS: SwoopDive\'s way through Akron\'s window: it fades and is solid again; for a pull the mouse goes through', async () => {
  const h = load('darwin', { shell: { active: false } }); const w = await shown(h); const u = under(h, 'darwin');
  await u.begin(); let during = null;
  await u.through('click', { x: 300, y: 300 }, async () => { await turn(); during = h.told(w).slice(); });
  assert.equal(during.at(-1), 'opacity=0.3'); assert.equal(w.getOpacity(), 0.3);
  await u.through('drag', { x: 300, y: 300, x2: 400, y2: 300 }, async () => { await turn(); assert.equal(h.told(w).at(-1), 'setIgnoreMouseEvents'); });
  u.end(); await turn();
  assert.deepEqual(h.told(w).slice(-2), ['opacity=1', 'setIgnoreMouseEvents']); assert.equal(w.getOpacity(), 1);
  assert.equal(h.of(w).at(-1).x, false);
});

test('macOS: the app under Akron comes to the front: Akron is hidden as a whole and shown again without the keyboard', async () => {
  const h = load('darwin'); const w = await shown(h); const { app } = h.electron; const seen = [];
  await turn(); assert.equal(app.isActive(), true); assert.equal(app.isHidden(), false);
  app.on('did-resign-active', () => seen.push('resigned'));
  const gave = under(h, 'darwin').giveFront(); await turn(40);
  assert.ok(h.asked.some((m) => m.op === 'app.hide')); assert.ok(!h.told(w).includes('showInactive'), 'not before macOS says that it is hidden');
  h.area.emit('app', { active: false, hidden: true });
  assert.equal(await gave, true); await turn();
  assert.deepEqual(seen, ['resigned']); assert.equal(h.told(w).at(-1), 'showInactive'); assert.ok(!h.told(w).includes('focus'));
});

test('Windows: the hole for the mouse, the window out of the picture for as long as the job lasts, and as it was after it', async () => {
  const h = load('win32'); const w = await shown(h); const u = under(h, 'win32');
  h.area.emit('scale', { label: w._label, scale: 1.5 }); // 900x700 at 100,80 is 1350x1050 at 150,120 in real pixels
  assert.deepEqual(h.electron.screen.dipToScreenRect(w, w.getBounds()), { x: 150, y: 120, width: 1350, height: 1050 });
  assert.equal(w.isContentProtected(), false);
  await u.begin(); assert.equal(w.isContentProtected(), true);
  let shape = null;
  await u.through('click', { x: 450, y: 420 }, async () => { await turn(); shape = h.of(w).filter((m) => m.shape).at(-1).shape; });
  const has = (x, y) => shape.some(([l, t, wide, high]) => x >= l && x < l + wide && y >= t && y < t + high);
  assert.equal(has(200, 200), false, 'the point itself, in the window\'s own scaled pixels, is open'); assert.equal(has(160, 200), true); assert.equal(has(5, 5), true);
  await u.through('click', { x: 20, y: 20 }, async () => {});
  u.end(); await turn();
  assert.deepEqual(h.of(w).filter((m) => m.shape).at(-1).shape, []); assert.equal(w.isContentProtected(), false); assert.equal(w.getOpacity(), 1);
});

test('Windows: the keyboard goes back by minimizing, unseen, and the window comes up again without taking it', async () => {
  const h = load('win32'); const w = await shown(h); w._onWinEvent({ e: 'focus' });
  await under(h, 'win32').giveFront(); await turn();
  assert.deepEqual(h.told(w).slice(-5), ['opacity=0', 'minimize', 'showInactive', 'state', 'opacity=1']);
});

test('SwoopDive\'s sign: everything said about a window before its page is loaded waits for that page and comes before it is shown', async () => {
  const h = load('darwin'); const { BrowserWindow } = h.electron;
  const w = new BrowserWindow({ width: 340, height: 44, show: false, frame: false, alwaysOnTop: true, focusable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, type: 'panel' });
  w.setAlwaysOnTop(true, 'screen-saver'); w.setFullScreenable(false); w.setContentProtection(true); w.setHiddenInMissionControl(true); w.setIgnoreMouseEvents(true, { forward: true });
  assert.deepEqual([w.isContentProtected(), w.isFullScreenable(), w.isMovable(), w.isAlwaysOnTop(), w.isHiddenInMissionControl()], [true, false, false, true, true]);
  w.loadFile(PAGE); w.showInactive(); await turn();
  const creates = h.of(w).filter((m) => m.op === 'window.create');
  assert.equal(creates.length, 1); assert.match(creates[0].url, /index\.html$/, 'the page itself, not an empty one before it');
  assert.deepEqual(h.told(w), ['plan', 'create', 'panel=true fullScreenable=false movable=false', 'level="screen-saver" relative=0', 'fullScreenable=false', 'setContentProtection', 'hiddenInMissionControl=true', 'setIgnoreMouseEvents', 'showInactive']);
  const plan = h.of(w)[0]; assert.equal(plan.firstMouse, true, 'its Stop button takes the first click'); assert.equal(plan.focusable, false);
  w.setAlwaysOnTop(false); w.moveTop(); await turn(); assert.deepEqual(h.told(w).slice(-2), ['level="normal" relative=0', 'raise=true']);
});

test('an ordinary window costs the shell nothing more than before', async () => {
  for (const p of ['darwin', 'win32', 'linux']) { const h = load(p); const w = await shown(h); assert.deepEqual(h.told(w), ['create'], p); }
});

test('Linux: shown without the keyboard, the sign as a tool window; its windows fade like the others', async () => {
  const h = load('linux'); const w = await shown(h, { show: false, type: 'toolbar' });
  w.showInactive(); w.setOpacity(0.3); await turn();
  assert.deepEqual(h.told(w), ['create', 'type="toolbar"', 'showInactive', 'state', 'opacity=0.3']); assert.equal(w.getOpacity(), 0.3);
});

test('a window with a parent: known both ways, hung on again when shown, and it goes with its parent', async () => {
  const h = load('darwin'); const p = await shown(h); const c = await shown(h, { parent: p, show: false });
  assert.equal(c.getParentWindow(), p); assert.deepEqual(p.getChildWindows(), [c]); assert.equal(p.getParentWindow(), null);
  c.show(); await turn(); assert.deepEqual(h.told(c), ['create', `parent="${p._label}"`, 'show', `parent="${p._label}"`]);
  let closed = 0; c.on('closed', () => { closed += 1; }); p.destroy(); await turn();
  assert.equal(closed, 1); assert.equal(c.isDestroyed(), true); assert.equal(c.getParentWindow(), null);
  const d = await shown(h); const e = await shown(h, { parent: d }); e.setParentWindow(null); d.destroy(); assert.equal(e.isDestroyed(), false);
});

test('a child never comes up before its parent, however long the shell takes for that one', async () => {
  for (const p of ['linux', 'win32', 'darwin']) for (const how of ['show', 'showInactive']) {
    const h = load(p); const channel = require(path.join(SIDE, 'channel')); const real = channel.host; const order = []; let first = null;
    channel.host = async (op, a) => { if (op === 'window.create' && !first) { first = a.label; await turn(40); } const m = op === 'window.call' ? a.m : op.replace('window.', ''); if (m === how) order.push(a.label === first ? 'parent' : 'child'); return real(op, a); };
    const { BrowserWindow } = h.electron || require(path.join(SIDE, 'electron-shim')); const a = new BrowserWindow({ show: false }); a.loadFile(PAGE); a[how](); const b = new BrowserWindow({ show: false, parent: a }); b.loadFile(PAGE); b[how]();
    await turn(120); assert.deepEqual(order, ['parent', 'child'], `${p} ${how}`);
  }
});

test('the size of a window that is not zoomed is still known while it is, also when it is zoomed at once', async () => {
  const h = load('darwin'); const w = await shown(h); w.setBounds({ x: 10, y: 20, width: 800, height: 600 }); w.maximize(); await turn();
  assert.equal(w.isMaximized(), true); assert.equal(w.getBounds().width, 1512);
  assert.deepEqual(w.getNormalBounds(), { x: 10, y: 20, width: 800, height: 600 });
  w.unmaximize(); await turn(); // on its way back it passes through sizes that nobody chose
  w._applyState(h.state({ label: w._label }, { width: 1200, height: 800 })); w._applyState(h.state({ label: w._label }, { maximized: true, width: 1512, height: 900 }));
  assert.deepEqual(w.getNormalBounds(), { x: 10, y: 20, width: 800, height: 600 });
});

test('SwoopDive knows Akron\'s windows by the program that has them, which is not this process', async () => {
  const h = load('darwin'); await turn();
  assert.deepEqual(h.electron.app.shellProcess, { pid: 4711, bundle: 'com.akronbot.tauri' });
});

test('a key that opens developer tools counts only if the back end says so; it is told of it as under Electron', async () => {
  const h = load('darwin'); const w = await shown(h); let developer = false; const heard = [];
  w.webContents.on('before-input-event', (event, input) => { heard.push(input.key); if (input.type === 'keyDown' && (input.key === 'F12' || (input.meta && input.alt && input.key === 'i')) && !developer) event.preventDefault(); }); // as electron/main.js has it
  const press = async (id, input) => { h.area.emit('key', { id, label: w._label, input: { type: 'keyDown', shift: false, control: false, alt: false, meta: false, ...input } }); await turn(); return h.asked.filter((m) => m.op === 'window.key').at(-1); };
  assert.deepEqual(await press(1, { key: 'F12' }), { op: 'window.key', id: 1, pass: false });
  assert.deepEqual(await press(2, { key: 'i', meta: true, alt: true }), { op: 'window.key', id: 2, pass: false });
  developer = true; assert.deepEqual(await press(3, { key: 'F12' }), { op: 'window.key', id: 3, pass: true }); assert.deepEqual(heard, ['F12', 'i', 'F12']);
  h.area.emit('key', { id: 4, label: 'w99', input: {} }); await turn(); assert.equal(h.asked.at(-1).pass, true, 'no key is lost for good');
});

const codec = require('../src-tauri/bridge/codec');
const ask = async (h, w, c, ...args) => { const n = h.reached.length; h.channel.bus.emit('invoke', { t: 'invoke', id: 7, w: w._label, u: '', c, a: codec.encode(args) }); await turn(); return h.reached.length > n; };
const say = async (h, w, c, ...args) => { const n = h.reached.length; h.channel.bus.emit('send', { t: 'send', w: w._label, u: '', c, a: codec.encode(args) }); await turn(); return h.reached.length > n; };

test('an artifact\'s window: its document without an origin, its own script, and requests for its own artifact only', async () => {
  const h = load('darwin'); const html = '<!doctype html><title>Größe</title><script>helioArtifact.get()</script>';
  const w = new h.electron.BrowserWindow({ webPreferences: { preload: path.join(ROOT, 'electron', 'artifact-preload.js'), additionalArguments: ['--helio-artifact-key=canvas-1'] } });
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)); await turn();
  assert.deepEqual(h.told(w), ['plan', 'create']); assert.equal(h.of(w)[1].url, `akronpage://${w._label}/`); const plan = h.of(w)[0]; assert.equal(plan.home, `akronpage://${w._label}/`);
  assert.deepEqual(h.asked.filter((m) => m.op === 'window.serve').map((m) => m.scheme), ['akronpage']); assert.ok(h.asked.findIndex((m) => m.op === 'window.serve') < h.asked.findIndex((m) => m.op === 'window.create'));
  h.area.emit('asked', { id: 3, url: `akronpage://${w._label}/` }); await turn(20);
  const a = h.asked.find((m) => m.op === 'window.answer'); assert.equal(Buffer.from(a.body, 'latin1').toString(), html); assert.equal(a.status, 200); assert.match(a.policy, /^sandbox (?!.*allow-same-origin)/, 'no origin, as a data: address has none');
  w._onPage({ e: 'loaded', u: `akronpage://${w._label}/` }); assert.match(w.webContents.getURL(), /^data:text\/html/, 'the back end sees the address that it gave');
  assert.equal(await ask(h, w, 'autobot:artifactSave', { key: 'canvas-1', edits: {} }), true);
  for (const [c, ...x] of [['autobot:artifactSave', { key: 'canvas-2', edits: {} }], ['autobot:artifactGet', {}], ['autobot:artifactGet'], ['autobot:setSecret', 'a', 'b'], ['autobot:openExternal', 'https://example.com'], ['constructor'], ['__proto__']]) assert.equal(await ask(h, w, c, ...x), false, c);
  assert.match(h.wrote.at(-1).e, /No handler registered/); assert.equal(h.wrote.at(-1).ok, false);
  assert.equal(await say(h, w, 'autobot:abort'), false); assert.equal(await say(h, w, '__akron:inPage', 'x'), true);
});

test('an extension\'s window: its pages come from the back end\'s handler, and it speaks for itself only', async () => {
  const id = 'abcdefghijklmnopabcdefghijklmnop'; const other = 'b'.repeat(32);
  for (const [platform, home, seen] of [['darwin', `helio-extension://${id}/`, `helio-extension://${id}/`], ['win32', `http://helio-extension-${id}.localhost/`, `helio-extension-${id}://localhost/`]]) {
    const h = load(platform); const asked = [];
    h.electron.session.fromPartition('persist:helio-extensions').protocol.handle('helio-extension', (q) => { asked.push(q.url); return new Response(Buffer.from([0, 200, 255]), { headers: { 'content-type': 'image/png' } }); });
    const w = new h.electron.BrowserWindow({ webPreferences: { partition: 'persist:helio-extensions', preload: path.join(ROOT, 'electron', 'extension-preload.js'), additionalArguments: [`--helio-extension-id=${id}`] } });
    w.loadURL(`helio-extension://${id}/popup.html?x=1`); await turn();
    assert.equal(h.of(w).find((m) => m.op === 'window.create').url, `${home}popup.html?x=1`, platform);
    w._onPage({ e: 'loaded', u: `${home}popup.html?x=1` }); assert.equal(w.webContents.getURL(), `helio-extension://${id}/popup.html?x=1`);
    h.area.emit('asked', { id: 9, url: `${seen}icon.png` }); await turn(20);
    assert.deepEqual(asked, [`helio-extension://${id}/icon.png`]); const a = h.asked.find((m) => m.op === 'window.answer'); assert.deepEqual([...Buffer.from(a.body, 'latin1')], [0, 200, 255]); assert.equal(a.type, 'image/png');
    assert.equal(await ask(h, w, 'extension-host:invoke', 'storage.local.get', [], { extensionId: id }), true); assert.equal(await say(h, w, 'extension-host:event-ack', 1, null), true);
    assert.equal(await ask(h, w, 'extension-host:invoke', 'storage.local.get', [], { extensionId: other }), false); assert.equal(await ask(h, w, 'extension-host:installed', other), false); assert.equal(await ask(h, w, 'autobot:artifactGet', { key: id }), false);
    await assert.rejects(w.loadURL(`helio-extension://${other}/popup.html`), /does not show/);
  }
});

test('a window without a connection may ask for nothing, the app\'s own for everything', async () => {
  const h = load('darwin'); const plain = await shown(h); const app = await shown(h, { webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } });
  assert.equal(await ask(h, plain, 'autobot:getVersion'), false); assert.equal(await ask(h, app, 'autobot:getVersion'), true);
  const bad = await shown(h, { webPreferences: { preload: path.join(ROOT, 'electron', 'extension-preload.js'), additionalArguments: ['--helio-extension-id=../x'] } }); assert.equal(await ask(h, bad, 'extension-host:installed', '../x'), false);
});

test('the scripts themselves run in a page: the same functions as under Electron, through this bridge', async () => {
  const { script } = require(path.join(SIDE, 'electron-shim', 'links')); const vm = require('node:vm'); const sent = [];
  const page = (file, argv, answer, at = {}) => { const window = { __TAURI_INTERNALS__: { invoke: async (cmd, a) => { sent.push([a.channel, ...codec.decode(a.args)]); return codec.encode(answer(a.channel)); } } }; const c = vm.createContext({ window, location: at, console, Date, Map, Set, setTimeout }); vm.runInContext(script(path.join(ROOT, 'electron', file), argv, 'darwin'), c); return window; };
  const a = page('artifact-preload.js', ['--helio-artifact-key=canvas-1'], () => ({ ok: true })); assert.equal(a.helioArtifact.key, 'canvas-1');
  assert.deepEqual({ ...await a.helioArtifact.save({ x: 1 }) }, { ok: true }); assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['autobot:artifactSave', { key: 'canvas-1', edits: { x: 1 } }]]);
  const id = 'abcdefghijklmnopabcdefghijklmnop'; const at = { protocol: 'helio-extension:', hostname: id, origin: `helio-extension://${id}` };
  const e = page('extension-preload.js', [`--helio-extension-id=${id}`], (c) => (c === 'extension-host:installed' ? { ok: true, namespaces: [{ namespace: 'runtime', methods: [] }, { namespace: 'tabs', methods: ['query'] }], manifest: { name: 'Alice' } } : { ok: true, value: [4] }), at); await turn(20);
  assert.equal(e.chrome.runtime.getURL('a.png'), `helio-extension://${id}/a.png`); assert.equal(e.chrome.runtime.getManifest().name, 'Alice'); assert.deepEqual([...await e.chrome.tabs.query({})], [4]);
});

const menuKeys = require(path.join(SIDE, 'electron-shim', 'menu-keys'));
const press = (key, code, ...mods) => ({ type: 'keyDown', key, code, shift: mods.includes('shift'), control: mods.includes('control'), alt: mods.includes('alt'), meta: mods.includes('meta') });
/** The menu of electron/ipc/ipc-windows-extensions.js, as far as it matters here. */
const appMenu = (h, did) => h.electron.Menu.buildFromTemplate([
  { label: 'File', submenu: [{ label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => did.push('new') }, { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', role: 'close' }, { label: 'Off', accelerator: 'CmdOrCtrl+J', enabled: false, click: () => did.push('off') }] },
  { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
  { role: 'help', submenu: [{ label: 'Release Notes', click: () => did.push('notes') }] },
]);

test('macOS: the menu closes a window with the key that Akron gives it, never with Command+W, and has the zoom', async () => {
  const h = load('darwin'); const did = []; const w = await shown(h); h.asked.length = 0; h.electron.Menu.setApplicationMenu(appMenu(h, did)); await turn();
  const { template } = h.asked.find((m) => m.op === 'menu.setApplication'); const all = template.flatMap((m) => m.submenu); const by = (label) => all.find((i) => i.label === label);
  assert.equal(template[2].label, 'Help'); assert.equal(by('Close Window').accelerator, 'CmdOrCtrl+Shift+W'); assert.equal(by('Close Window').role, undefined, 'the role of the shell is always Command+W');
  assert.ok(!all.some((i) => i.accelerator === 'CmdOrCtrl+W')); assert.equal(by('Force Reload').accelerator, 'Shift+CmdOrCtrl+R'); assert.equal(by('Zoom In').accelerator, 'CmdOrCtrl+='); assert.equal(all.find((i) => i.role === 'togglefullscreen').role, 'togglefullscreen', 'the system\'s own stays');
  const item = h.electron.Menu.getApplicationMenu().items[1].submenu.items; item[3].click(item[3], w); assert.ok(Math.abs(w.webContents.getZoomLevel() - 0.5) < 1e-9); item[2].click(item[2], w); assert.equal(w.webContents.getZoomLevel(), 0);
});

test('Windows and Linux: no menu bar; a shortcut that the page leaves alone still does what the menu says', async () => {
  for (const platform of ['win32', 'linux']) {
    const h = load(platform); const did = []; const w = await shown(h, { webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } }); h.asked.length = 0; h.electron.Menu.setApplicationMenu(appMenu(h, did)); await turn();
    assert.ok(!h.asked.some((m) => m.op === 'menu.setApplication'), 'the shell gets no menu, so there is no bar'); assert.equal(h.electron.Menu.getApplicationMenu().items.length, 3);
    const key = async (...a) => { h.electron.ipcMain.emit('akron-shell:key', { sender: w.webContents }, press(...a)); await turn(); };
    await key('N', 'KeyN', 'control', 'shift'); assert.deepEqual(did, ['new']); await key('j', 'KeyJ', 'control'); await key('n', 'KeyN', 'control'); await key('N', 'KeyN', 'control', 'shift', 'alt'); assert.deepEqual(did, ['new'], 'only the very same keys, and no item that is off');
    await key('+', 'Equal', 'control', 'shift'); assert.ok(Math.abs(w.webContents.getZoomLevel() - 0.5) < 1e-9); await key('0', 'Digit0', 'control'); assert.equal(w.webContents.getZoomLevel(), 0);
    await key('Ц', 'KeyW', 'control', 'shift'); assert.equal(w.isDestroyed(), true, 'by its place where the keyboard writes no Latin letters');
  }
});

test('keys: on a French keyboard the letter counts, not the place', () => {
  const h = load('win32'); const did = []; const menu = h.electron.Menu.buildFromTemplate([{ label: 'A', accelerator: 'Ctrl+A', click() {} }, { label: 'Q', accelerator: 'Ctrl+Q', click() {} }]); void did;
  assert.equal(menuKeys.find(menu, press('a', 'KeyQ', 'control'), 'win32').label, 'A'); assert.deepEqual(menuKeys.parse('CmdOrCtrl+Shift+Space', 'win32'), { control: true, alt: false, shift: true, meta: false, key: 'SPACE' });
});

test('Windows: no title bar of the system above the app\'s own; its buttons follow the theme and work the window', async () => {
  const h = load('win32'); const o = { titleBarStyle: 'hidden', titleBarOverlay: { color: '#18181c', symbolColor: '#e4e4ea', height: 39 }, webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } };
  const w = await shown(h, o); assert.equal(h.of(w).find((m) => m.op === 'window.plan').frameless, true); const said = []; w.webContents.send = (c, v) => { if (c === 'akron-shell:caption') said.push(v); };
  const say = async (what, from = w) => { h.electron.ipcMain.emit('akron-shell:caption', { sender: from.webContents }, what); await turn(); };
  await say('ready'); assert.deepEqual(said, [{ color: '#18181c', symbolColor: '#e4e4ea', height: 39, maximized: false, hidden: false }]);
  w.setTitleBarOverlay({ color: '#f8f8fa', symbolColor: '#1f1f24', height: 39 }); assert.equal(said.at(-1).color, '#f8f8fa');
  w._applyState({ maximized: true }); assert.equal(said.at(-1).maximized, true); h.asked.length = 0; await say('maximize'); await say('minimize'); assert.deepEqual(h.asked.filter((m) => m.op === 'window.call').map((m) => m.m), ['unmaximize', 'minimize']);
  let asked = 0; w.on('close', (e) => { asked += 1; e.preventDefault(); }); await say('close'); assert.equal(asked, 1); assert.equal(w.isDestroyed(), false, 'the guard of the last window is asked, as with the system\'s own button');
  const plain = await shown(h, { titleBarStyle: 'hidden' }); h.asked.length = 0; await say('minimize', plain); assert.ok(!h.asked.some((m) => m.m === 'minimize'), 'a window without such buttons has none');
  const mac = load('darwin'); const m = await shown(mac, o); assert.ok(!mac.of(m).some((x) => x.op === 'window.plan' && x.frameless));
});

test('Windows: the end of the session is announced to the windows, and the shell hears when they are done', async () => {
  const h = load('win32'); const w = await shown(h); const heard = []; for (const n of ['query-session-end', 'session-end']) w.on(n, () => heard.push(n));
  h.area.emit('session', { label: w._label, end: false }); await turn(); assert.ok(!h.asked.some((m) => m.op === 'window.ended'));
  w.on('session-end', () => { throw new Error('one that fails'); }); assert.throws(() => h.area.emit('session', { label: w._label, end: true })); await turn();
  assert.deepEqual(heard, ['query-session-end', 'session-end']); assert.equal(h.asked.filter((m) => m.op === 'window.ended').length, 1, 'also when a listener fails: Windows does not wait for ever');
});

test('the page\'s side of a shortcut: only what nobody in the page took, and nothing that is typed', async () => {
  const { keys } = require('../src-tauri/bridge/caption'); const sent = []; let on; keys({ send: (c, v) => sent.push([c, v.key]) }, { addEventListener: (_n, fn) => { on = fn; } });
  const e = (o) => ({ isTrusted: true, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, getModifierState: () => false, ...o });
  const taken = e({ key: 's', ctrlKey: true }); on(taken); taken.defaultPrevented = true; // the page takes it after our listener has run
  on(e({ key: 'a' })); on(e({ key: '@', ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' })); on(e({ key: 'w', ctrlKey: true, isTrusted: false })); on(e({ key: 'W', ctrlKey: true, shiftKey: true })); on(e({ key: 'F11' }));
  await new Promise((r) => { setTimeout(r, 10); }); assert.deepEqual(sent, [['akron-shell:key', 'W'], ['akron-shell:key', 'F11']]);
});

test('split view and more windows (electron/window-modes.js): two halves, each window hears only its own, and all is as before when one closes', async () => {
  const h = load('darwin'); const { electron } = h; const wa = { x: 0, y: 25, width: 1512, height: 900 };
  electron.screen.getDisplayMatching = () => ({ workArea: wa });
  const handlers = {}; const preload = { webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } };
  const createWindow = () => { const w = new electron.BrowserWindow({ width: 900, height: 700, minWidth: 360, minHeight: 600, ...preload }); w.loadFile(PAGE); return w; };
  require('../electron/window-modes').register({ ipcMain: { handle: (c, fn) => { handlers[c] = fn; } }, BrowserWindow: electron.BrowserWindow, screen: electron.screen, createWindow, mainWindow: () => null, hud: null, platform: 'darwin' });
  const left = createWindow(); await turn(); left._onPage({ e: 'loaded', u: 'tauri://localhost/index.html' }); left.maximize(); await turn(); assert.equal(left.isMaximized(), true);
  const from = (w) => ({ sender: w.webContents }); h.wrote.length = 0;
  assert.deepEqual(await handlers['autobot:openSplit'](from(left), 'chat 7'), { ok: true }); await turn(20);
  const right = electron.BrowserWindow.getAllWindows().find((w) => w !== left);
  assert.deepEqual(left.getBounds(), { x: 0, y: 25, width: 756, height: 900 }); assert.equal(left.isMaximized(), false); assert.deepEqual(right.getBounds(), { x: 756, y: 25, width: 756, height: 900 });
  const calls = h.told(left); assert.ok(calls.lastIndexOf('unmaximize') < calls.lastIndexOf('setBounds'), calls.join(' '));
  right._onPage({ e: 'loaded', u: 'tauri://localhost/index.html' }); await turn();
  const to = (w) => h.wrote.filter((m) => m.w === w._label).map((m) => JSON.stringify(m)).join('\n');
  assert.match(to(right), /chat%207/); assert.match(to(right), /right/); assert.doesNotMatch(to(left), /chat%207/, 'the other chat opens in the new window only'); assert.match(to(left), /left/);
  for (const w of [left, right]) w.webContents.executeJavaScript = async () => ({ stop: false, last: [] }); // the page is asked first (leaving.js)
  assert.deepEqual(await handlers['autobot:closeSplit'](from(left)), { ok: true }); await turn(20);
  assert.equal(right.isDestroyed(), true); assert.equal(left.isDestroyed(), false); assert.equal(left.isMaximized(), true, 'zoomed again, as it was'); assert.deepEqual(left.getMinimumSize(), [360, 600]);
});

test('developer tools: shut in a finished build until Developer mode is on, and shut again when it goes off', async () => {
  const was = process.env.AKRON_IS_PACKAGED; process.env.AKRON_IS_PACKAGED = '1';
  try {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const h = load(platform); const { app } = h.electron; const w = await shown(h, { webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } }); let mode = false; app.developerToolsAllowed = () => mode; // as electron/main.js has it
      const asked = () => h.asked.filter((m) => m.op === 'window.tools').map((m) => m.on);
      const menu = h.electron.Menu.buildFromTemplate([{ label: 'View', submenu: [{ role: 'toggleDevTools' }] }]); h.electron.Menu.setApplicationMenu(menu); const item = menu.items[0].submenu.items[0];
      const press = async () => { if (platform === 'darwin') item.click(item, w); else h.electron.ipcMain.emit('akron-shell:key', { sender: w.webContents }, { type: 'keyDown', key: 'I', code: 'KeyI', control: true, shift: true, alt: false, meta: false }); await turn(); };
      const grey = () => h.asked.filter((m) => m.op === 'menu.setApplication').at(-1).template[0].submenu[0].enabled === false;
      app.developerToolsChanged(); await press(); w.webContents.openDevTools(); await turn(); assert.deepEqual(asked(), [], `${platform}: nothing opens them`); if (platform === 'darwin') assert.equal(grey(), true);
      mode = true; app.developerToolsChanged(); await turn(); if (platform === 'darwin') assert.equal(grey(), false);
      await press(); assert.deepEqual(asked(), [undefined], `${platform}: the key or the menu turns them over`); w.webContents.openDevTools(); await turn(); w.webContents._devtools = true;
      mode = false; app.developerToolsChanged(); await turn(); assert.deepEqual(asked(), [undefined, true, false], `${platform}: closed with the setting`);
    }
  } finally { if (was === undefined) delete process.env.AKRON_IS_PACKAGED; else process.env.AKRON_IS_PACKAGED = was; }
});

test('Windows: a page that ended is loaded again, a drawing process counts once, and a dead web view starts the app again', async () => {
  const h = load('win32'); const w = await shown(h); const v = await shown(h); const { app } = h.electron; const seen = [];
  w.webContents.on('render-process-gone', (_e, d) => seen.push(['page', d.reason, d.exitCode])); app.on('child-process-gone', (_e, d) => seen.push([d.type, d.reason])); w.on('unresponsive', () => seen.push(['still']));
  const say = (o) => h.area.emit('ended', o);
  say({ label: w._label, what: 'page', reason: 'oom', code: 9 }); say({ label: w._label, what: 'still' });
  for (const x of [w, v]) say({ label: x._label, what: 'GPU', reason: 'crashed', code: 1 }); // every window hears of the same one
  assert.deepEqual(seen, [['page', 'oom', 9], ['still'], ['GPU', 'crashed']]);
  const calls = []; app.relaunch = () => calls.push('again'); app.exit = (c) => calls.push(c); const up = process.uptime;
  try { process.uptime = () => 5; say({ label: w._label, what: 'Browser', reason: 'crashed', code: 1 }); assert.deepEqual(calls, [1], 'soon after the start: never in a loop'); } finally { process.uptime = up; }
});

test('clearing the cache asks the shell and takes away what Chromium left, and nothing else', async () => {
  const fs = require('fs'); const h = load('darwin'); await shown(h); const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ud-')); h.electron.app.getPath = () => dir;
  try {
    for (const n of ['Cache', 'Code Cache', 'Local Storage', 'Partitions']) { fs.mkdirSync(path.join(dir, n)); fs.writeFileSync(path.join(dir, n, 'x'), 'x'); }
    await h.electron.session.defaultSession.clearCache();
    assert.deepEqual(fs.readdirSync(dir).sort(), ['Local Storage', 'Partitions']); assert.equal(h.asked.filter((m) => m.op === 'window.clear').at(-1).what, 'cache');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
