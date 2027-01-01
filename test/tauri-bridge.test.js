require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// The Tauri build's bridge (docs/RUST-PORT.md): the wire codec, URL mapping, the sidecar's stand-in `electron`
// module driven by a fake Rust shell over the real loopback protocol, and the WebView bundle of electron/preload.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const codec = require('../src-tauri/bridge/codec');
const { fakeShell } = require('./helpers/fake-shell');

test('codec keeps what structured clone keeps: bytes, dates, maps, sets, errors, undefined, NaN', () => {
  const v = {
    buf: Buffer.from('héllo'), u8: new Uint8Array([1, 2, 255]), when: new Date(1700000000000),
    m: new Map([['a', 1]]), s: new Set([1, 'x']), err: Object.assign(new Error('boom'), { code: 'E1' }),
    arr: [1, undefined, null, NaN, Infinity], big: 12n, re: /a+b/gi, nested: { deep: [{ x: Buffer.from([7]) }] },
    gone: undefined, fn: () => 1,
  };
  const back = codec.decode(codec.encode(v));
  assert.ok(Buffer.isBuffer(back.buf) && back.buf.toString() === 'héllo');
  assert.deepEqual([...back.u8], [1, 2, 255]);
  assert.equal(back.when.getTime(), 1700000000000);
  assert.equal(back.m.get('a'), 1);
  assert.ok(back.s.has('x'));
  assert.ok(back.err instanceof Error && back.err.message === 'boom' && back.err.code === 'E1');
  assert.equal(back.arr[1], undefined); assert.equal(back.arr[2], null); assert.ok(Number.isNaN(back.arr[3])); assert.equal(back.arr[4], Infinity);
  assert.equal(back.big, 12n);
  assert.equal(String(back.re), '/a+b/gi');
  assert.equal(back.nested.deep[0].x[0], 7);
  assert.ok(!('gone' in back) && !('fn' in back));
  assert.equal(codec.decode(codec.encode(undefined)), undefined, 'a handler that returns nothing gives the page undefined, as in Electron');
  assert.deepEqual(codec.decode(codec.encode([undefined])), [undefined], 'invoke(channel, undefined) keeps its argument');
});

test('the sidecar shim: invoke, send, windows, executeJavaScript, close, sender URL, token', async (t) => {
  const shell = await fakeShell();
  t.after(() => shell.close()); // a failed check must not leave the run hanging
  process.env.AKRON_BRIDGE = `${shell.port}:${shell.token}`;
  process.env.AKRON_APP_ROOT = ROOT;
  const channel = require('../src-tauri/sidecar/channel');
  const hello = await channel.connect();
  assert.equal(process.env.AKRON_BRIDGE, undefined, 'the token never reaches child processes');
  const electron = require('../src-tauri/sidecar/electron-shim');
  electron.init(hello);
  const { ipcMain, BrowserWindow, app, dialog } = electron;

  // invoke: handler runs with the window's webContents as sender and the Electron form of the page URL
  let seen = null;
  ipcMain.handle('t:echo', (e, a, b) => { seen = e; return { a, b, buf: Buffer.from([1, 2]) }; });
  ipcMain.handle('t:fail', () => { throw new Error('nope'); });
  const win = new BrowserWindow({ width: 900, height: 700, title: 'T', webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } });
  win.loadFile(path.join(ROOT, 'dist', 'index.html'));
  const create = await shell.until((m) => m.t === 'host' && m.op === 'window.create');
  assert.equal(create.a.label, win._label);
  assert.equal(create.a.preload, 'main');
  assert.match(create.a.url, process.platform === 'win32' ? /^http:\/\/tauri\.localhost\/index\.html$/ : /^tauri:\/\/localhost\/index\.html$/);
  const pageUrl = process.platform === 'win32' ? 'http://tauri.localhost/index.html' : 'tauri://localhost/index.html';
  shell.send({ t: 'invoke', id: 7, w: win._label, u: pageUrl, c: 't:echo', a: codec.encode(['x', undefined]) });
  const res = await shell.until((m) => m.t === 'result' && m.id === 7);
  assert.equal(res.ok, true);
  const v = codec.decode(res.v);
  assert.equal(v.a, 'x'); assert.equal(v.b, undefined); assert.deepEqual([...v.buf], [1, 2]);
  assert.equal(seen.sender, win.webContents);
  assert.equal(seen.senderFrame, win.webContents.mainFrame);
  assert.equal(seen.senderFrame.url, pathToFileURL(path.join(ROOT, 'dist', 'index.html')).href);
  assert.equal(BrowserWindow.fromWebContents(seen.sender), win);
  assert.ok(require('../electron/window-security').isTrustedRendererEvent(seen), 'the app page passes the 46v sender check');

  shell.send({ t: 'invoke', id: 8, w: win._label, u: pageUrl, c: 't:fail', a: codec.encode([]) });
  assert.deepEqual(await shell.until((m) => m.t === 'result' && m.id === 8), { t: 'result', id: 8, ok: false, e: 'nope' });
  shell.send({ t: 'invoke', id: 9, w: win._label, u: pageUrl, c: 't:none', a: codec.encode([]) });
  assert.match((await shell.until((m) => m.t === 'result' && m.id === 9)).e, /No handler registered for 't:none'/);

  // a page from elsewhere is refused by the same sender check as under Electron
  let other = null;
  ipcMain.handle('t:who', (e) => { other = e; return 1; });
  shell.send({ t: 'invoke', id: 10, w: win._label, u: 'https://evil.example/x', c: 't:who', a: codec.encode([]) });
  await shell.until((m) => m.t === 'result' && m.id === 10);
  assert.equal(require('../electron/window-security').isTrustedRendererEvent(other), false);

  // an area of the shell: a question with its answer, and an event (src-tauri/src/ops, electron-shim/areas)
  const asked = channel.area('system').call('webview', { x: 1 });
  assert.deepEqual((await shell.until((m) => m.op === 'system.webview' && m.a)).a, { x: 1 });
  assert.equal(await asked, null);
  const told = new Promise((r) => channel.area('page').once('test', r));
  shell.send({ t: 'area', a: 'page', n: 'test', v: { n: 4 } });
  assert.deepEqual(await told, { n: 4 });

  // send -> ipcMain listeners
  const sent = new Promise((r) => ipcMain.once('t:ping', (e, x) => r([e.sender, x])));
  shell.send({ t: 'send', w: win._label, u: pageUrl, c: 't:ping', a: codec.encode([{ n: 3 }]) });
  const [sender, payload] = await sent;
  assert.equal(sender, win.webContents); assert.deepEqual(payload, { n: 3 });

  // webContents.send -> emit to that window, args encoded
  win.webContents.send('autobot:event', { type: 'x', data: Buffer.from('ok') });
  const emit = await shell.until((m) => m.t === 'emit' && m.w === win._label);
  const inner = JSON.parse(emit.p);
  assert.equal(inner.c, 'autobot:event');
  assert.equal(codec.decode(inner.a)[0].data.toString(), 'ok');

  // While a page loads nobody is there to run a script: it waits for the page, as in Electron, instead of getting lost.
  const page = (e) => shell.send({ t: 'page', w: win._label, e, u: pageUrl });
  const evalOf = (code) => shell.until((m) => m.t === 'emit' && m.p.includes(JSON.stringify(code)), 300).then((m) => JSON.parse(m.p).id, () => 0);
  const starts = new Promise((r) => win.webContents.once('did-start-loading', r));
  page('started'); await starts;
  const early = win.webContents.executeJavaScript('2+2');
  assert.equal(await evalOf('2+2'), 0, 'not sent to a page that is still loading');
  page('finished');
  const held = await evalOf('2+2');
  assert.ok(held, 'sent once the page is there');
  shell.send({ t: 'send', w: win._label, u: pageUrl, c: '__akron:evalResult', a: codec.encode([{ id: held, ok: true, value: 4 }]) });
  assert.equal(await early, 4);

  // executeJavaScript round trip through the page shim's __akron:evalResult
  const ev = win.webContents.executeJavaScript('1+1');
  const id = await evalOf('1+1');
  shell.send({ t: 'send', w: win._label, u: pageUrl, c: '__akron:evalResult', a: codec.encode([{ id, ok: true, value: 2 }]) });
  assert.equal(await ev, 2);

  // a hash change in the page (the Computer Use HUD's Stop button) reaches did-navigate-in-page
  const inPage = new Promise((r) => win.webContents.once('did-navigate-in-page', (_e, url, isMain) => r({ url, isMain })));
  shell.send({ t: 'send', w: win._label, u: pageUrl, c: '__akron:inPage', a: JSON.stringify([pageUrl + '#stop-1']) });
  const nav = await inPage;
  assert.ok(nav.url.endsWith('#stop-1') && nav.isMain);
  assert.ok(win.webContents.getURL().endsWith('#stop-1'));

  // a page whose process has ended: told to the window and the app, and the back end's own repair loads it again
  require('../electron/renderer-recovery').attach(win, { log: () => {} });
  const crash = new Promise((r) => app.once('render-process-gone', (_e, wc, d) => r([wc, d.reason])));
  shell.send({ t: 'page', w: win._label, e: 'gone', u: '' });
  assert.deepEqual(await crash, [win.webContents, 'crashed']);
  await shell.until((m) => m.op === 'window.call' && m.a.m === 'reload');

  // window state mirror + events
  shell.send({ t: 'win', w: win._label, e: 'focus', s: { x: 5, y: 6, width: 1000, height: 800, focused: true, visible: true } });
  await new Promise((r) => win.once('focus', r));
  assert.deepEqual(win.getBounds(), { x: 5, y: 6, width: 1000, height: 800 });
  assert.equal(BrowserWindow.getFocusedWindow(), win);

  // close is preventable; an unprevented close destroys the window
  const stop = (e) => e.preventDefault();
  win.once('close', stop);
  shell.send({ t: 'win', w: win._label, e: 'close' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(win.isDestroyed(), false);
  const closed = new Promise((r) => win.once('closed', r));
  shell.send({ t: 'win', w: win._label, e: 'close' });
  await closed;
  await shell.until((m) => m.t === 'host' && m.op === 'window.call' && m.a.m === 'destroy');
  assert.equal(BrowserWindow.getAllWindows().length, 0);

  // dialogs go to the shell; unknown window methods are logged no-ops, not crashes
  assert.deepEqual(await dialog.showOpenDialog({ properties: ['openFile'] }), { canceled: false, filePaths: ['/tmp/x'] });
  const w2 = new BrowserWindow({ show: false });
  assert.doesNotThrow(() => w2.setSomethingNew(1));
  assert.equal(w2.someFlag, undefined);
  assert.equal(w2.then, undefined, 'a window is never mistaken for a promise');
  assert.equal(app.getName(), 'Akron Code');
  assert.ok(app.getPath('userData').endsWith('Akron Code'));
  process.akronTauri = true; // what src-tauri/sidecar/boot.js sets
  assert.equal(require('../electron/app-host').inAppMain(), true);
  channel.bus.removeAllListeners('closed'); // in the app, the shell going away ends the sidecar; not in this test
  shell.close();
});

test('the sign beside the clock gets its name and its menu after it is there, and every sign has a turn of its own', async (t) => {
  // The shell does every request in a thread of its own: sent at once, a name that came first belonged to no sign and was lost (Windows, 1 Jan 2027).
  const channel = require('../src-tauri/sidecar/channel'); const { Tray, Menu } = require('../src-tauri/sidecar/electron-shim/menu'); const began = []; const ended = [];
  const before = channel.setFilter((op, a) => { if (!op.startsWith('tray.')) return Promise.resolve(null); /* windows of the tests before still send theirs, on Windows above all */ began.push(`${op} ${a.id || ''}`.trim()); return new Promise((r, no) => setTimeout(() => { ended.push(op); if (op === 'tray.setImage') no(new Error('no picture')); else r(null); }, op === 'tray.create' ? 60 : 5)); });
  t.after(() => channel.setFilter(before)); t.mock.method(console, 'warn', () => {});
  const one = new Tray(null); one.setImage(null); one.setToolTip('Six'); one.setContextMenu(Menu.buildFromTemplate([{ label: 'Quit' }])); const two = new Tray(null); two.setToolTip('Seven');
  assert.deepEqual(began, [`tray.create ${one._id}`, `tray.create ${two._id}`], 'nothing is sent before its sign is there');
  const until = Date.now() + 5000; while (ended.length < 6 && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(began.filter((x) => x.endsWith(one._id)).map((x) => x.split(' ')[0]), ['tray.create', 'tray.setImage', 'tray.setToolTip', 'tray.setMenu'], 'one that is refused does not hold up the rest');
  assert.deepEqual(began.filter((x) => x.endsWith(two._id)).map((x) => x.split(' ')[0]), ['tray.create', 'tray.setToolTip']);
});

test('URLs: WebView forms map to the Electron forms the sender checks expect, and back', () => {
  const urls = require('../src-tauri/sidecar/electron-shim/urls');
  process.env.AKRON_APP_ROOT = ROOT;
  assert.equal(urls.toElectronUrl('tauri://localhost/index.html?a=1#x'), pathToFileURL(path.join(ROOT, 'dist', 'index.html')).href + '?a=1#x');
  assert.equal(urls.toElectronUrl('http://tauri.localhost/'), pathToFileURL(path.join(ROOT, 'dist', 'index.html')).href);
  assert.equal(urls.toElectronUrl('akronfile://localhost/electron/computer-panel.html'), pathToFileURL(path.join(ROOT, 'electron', 'computer-panel.html')).href);
  assert.equal(urls.toElectronUrl('https://example.com/'), 'https://example.com/');
  assert.match(urls.fileToWebview(path.join(ROOT, 'electron', 'a b.html')), /(akronfile:\/\/localhost|http:\/\/akronfile\.localhost)\/electron\/a%20b\.html$/);
  assert.throws(() => urls.fileToWebview(path.join(os.tmpdir(), 'x.html')), /only opens the app's own files/);
});

test('every Electron API the back end imports exists in the sidecar shim', () => {
  const shim = require('../src-tauri/sidecar/electron-shim');
  const names = new Set();
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) { if (f.name !== 'node_modules') walk(p); continue; }
      if (!f.name.endsWith('.js') || /preload\.js$/.test(f.name)) continue;
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/\{([^{}]+)\}\s*=\s*require\(['"]electron['"]\)/g)) {
        for (const part of m[1].split(',')) { const n = part.split(':')[0].trim(); if (n && /^\w+$/.test(n)) names.add(n); }
      }
      for (const m of src.matchAll(/require\(['"]electron['"]\)\.(\w+)/g)) names.add(m[1]);
    }
  };
  walk(path.join(ROOT, 'electron'));
  const renderOnly = new Set(['ipcRenderer', 'contextBridge', 'webUtils', 'webFrame']);
  const missing = [...names].filter((n) => !renderOnly.has(n) && !(n in shim));
  assert.deepEqual(missing, [], `electron APIs used by electron/ but missing from src-tauri/sidecar/electron-shim: ${missing.join(', ')}`);
  assert.ok(names.size >= 20);
});

test('the WebView bundle runs electron/preload.js unchanged and routes window.autobot through the bridge', async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-preload-')), 'preload.js');
  require('../scripts/tauri/page-bundle').bundle(out);
  const vm = require('node:vm');
  const calls = [];
  const win = {
    __AKRON_PROCESS: { env: { HOME: '/h' }, platform: 'darwin' },
    __TAURI_INTERNALS__: { invoke: (cmd, a) => { calls.push([cmd, a]); return Promise.resolve(codec.encode({ ok: true })); } },
    postMessage() {}, addEventListener() {}, dispatchEvent() {},
    document: { documentElement: { classList: { add() {}, toggle() {} }, dataset: {} } },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'), btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    console,
  };
  win.window = win;
  vm.runInNewContext(fs.readFileSync(out, 'utf8'), win);
  const api = win.autobot;
  assert.ok(api && typeof api.run === 'function');
  const fnCount = (o, d = 0) => Object.values(o).reduce((n, x) => n + (typeof x === 'function' ? 1 : (x && typeof x === 'object' && d < 2 ? fnCount(x, d + 1) : 0)), 0);
  assert.ok(fnCount(api) > 500, `window.autobot has ${fnCount(api)} functions`);
  assert.equal(api.homeDir, '/h');
  assert.equal(api.storeCopy, false);
  assert.equal(JSON.stringify(await api.getMemory()), '{"ok":true}'); // objects made in the page's realm
  assert.deepEqual(calls[0][0], 'ipc_invoke');
  assert.equal(calls[0][1].channel, 'autobot:getMemory');
  // events from the back end reach onEvent listeners
  const seen = [];
  api.onEvent((p) => seen.push(p));
  win.__akronDeliver(JSON.stringify({ c: 'autobot:event', a: codec.encode([{ type: 'deeplink', url: 'akron://x' }]) }));
  assert.equal(JSON.stringify(seen), JSON.stringify([{ type: 'deeplink', url: 'akron://x' }]));
  // a failed call carries Electron's prefix, which preload.js strips as before
  win.__TAURI_INTERNALS__.invoke = () => Promise.reject('Akron says no');
  await assert.rejects(api.getMemory(), (e) => e.message === 'Akron says no');
});

test('drag regions: CSS app-region rules decide where a press drags the window (WKWebView ignores them)', () => {
  const saved = global.document;
  global.document = { createDocumentFragment: () => ({ querySelector() {} }) };
  try {
    delete require.cache[require.resolve('../src-tauri/bridge/drag-region.js')];
    const d = require('../src-tauri/bridge/drag-region.js');
    // The real stylesheets: every drag/no-drag rule the UI declares must be understood.
    const cssDir = path.join(ROOT, 'src', 'styles');
    for (const f of fs.readdirSync(cssDir).filter((n) => n.endsWith('.css'))) d.addCss(fs.readFileSync(path.join(cssDir, f), 'utf8'));
    assert.ok(d._sets.drag.has('.titlebar'), 'the title bar is a drag region');
    assert.ok(d._sets.noDrag.has('.titlebar button'), 'its buttons are not');
    // Nearest matching ancestor wins, as Electron's region map does.
    const el = (cls, parent, tag = 'DIV') => ({
      nodeType: 1, tagName: tag, parentElement: parent,
      matches(sel) {
        if (sel === '.titlebar') return cls === 'titlebar';
        if (sel === '.titlebar button') return tag === 'BUTTON' && !!parent && parent.matches('.titlebar');
        return false;
      },
    });
    const bar = el('titlebar', null);
    const span = el('', bar, 'SPAN');
    const btn = el('', bar, 'BUTTON');
    const outside = el('', null);
    assert.equal(d.regionOf(bar), 'drag');
    assert.equal(d.regionOf(span), 'drag');
    assert.equal(d.regionOf(btn), 'no-drag');
    assert.equal(d.regionOf(outside), null);
  } finally {
    global.document = saved;
  }
});

test('a test build never updates itself: a release would put the released app in its place', async () => {
  const updater = require('../electron/updater');
  const saved = process.akronTauri;
  process.akronTauri = true;
  try {
    let fetched = false;
    const r = await updater.checkForUpdates({ currentVersion: '1.0.0', fetchImpl: async () => { fetched = true; throw new Error('no network in tests'); } });
    assert.equal(fetched, false, 'no check goes out');
    assert.equal(r.storeManaged, true);
    assert.equal(r.message, updater.TEST_BUILD_MESSAGE);
    const a = updater.applyUpdate('/tmp/x.zip', {});
    assert.equal(a.ok, false);
    assert.equal(a.error, updater.TEST_BUILD_MESSAGE);
    assert.equal(updater.isStoreInstall({ akronTauri: true }), true);
    assert.equal(updater.isStoreInstall({ akronTauri: true, akronRelease: true }), false);
    assert.equal(updater.isStoreInstall({ akronTauri: true, akronRelease: true, windowsStore: true }), true);
    assert.equal(updater.isStoreInstall({}), false);
  } finally {
    if (saved === undefined) delete process.akronTauri; else process.akronTauri = saved;
  }
});

test('every area of the shell has its file on both sides and stands in the Rust list', () => {
  const names = require('../src-tauri/sidecar/electron-shim/areas');
  const rust = fs.readFileSync(path.join(ROOT, 'src-tauri/src/ops/mod.rs'), 'utf8');
  assert.deepEqual([...rust.matchAll(/^    \("(\w+)", \1::run\)/gm)].map((m) => m[1]), names);
  for (const n of names) {
    assert.ok(fs.existsSync(path.join(ROOT, `src-tauri/src/ops/${n}.rs`)), n);
    assert.equal(typeof require(`../src-tauri/sidecar/electron-shim/areas/${n}`).install, 'function', n);
  }
});

test('the pages lie in the program only: nothing the app does needs the folder dist beside it', () => {
  const at = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-nodist-')); const before = { ...process.env };
  try {
    process.env.AKRON_APP_ROOT = at; process.env.AKRON_IS_PACKAGED = '1';
    const urls = require('../src-tauri/sidecar/electron-shim/urls'); const sec = require('../electron/window-security');
    const page = urls.toElectronUrl('tauri://localhost/index.html');
    assert.equal(urls.toWebviewUrl(page).replace(/^http:\/\/tauri\.localhost/, 'tauri://localhost'), 'tauri://localhost/index.html');
    assert.equal(sec.isAllowedAppNavigation(page, { roots: [path.join(at, 'dist')] }), true, 'the window is still known as the app\'s own');
    const out = require('child_process').execFileSync(process.execPath, ['-e', "process.akronTauri = true; const d = require('./electron/dep-manager').getDependenciesStatus({}); console.log(JSON.stringify(d.bundled.filter((x) => /monaco|xterm/.test(x.id)).map((x) => x.ok)))"], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
    assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), [true, true]);
    assert.equal(require('../src-tauri/tauri.conf.json').build.frontendDist, '../dist', 'that is what puts them there');
  } finally { for (const k of ['AKRON_APP_ROOT', 'AKRON_IS_PACKAGED']) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; fs.rmSync(at, { recursive: true, force: true }); }
});

test('the Tauri package leaves out the parts that are fetched when needed, by the rule of the Electron package', async () => {
  const { withoutParts } = require('../scripts/tauri/stage');
  const root = path.join(__dirname, '..'); const { build } = require('../package.json');
  const inside = (c) => (c.mac.extraResources || []).filter((r) => r.from === 'vendor/runtimes').flatMap((r) => r.filter || []).map((f) => f.split('/')[0]);
  const before = process.env.AKRON_PARTS_INSIDE; const say = console.log; console.log = () => {};
  try {
    delete process.env.AKRON_PARTS_INSIDE;
    const out = await withoutParts(root, build, 'darwin', 'arm64');
    for (const id of ['git', 'node', 'python']) assert.ok(!inside(out).includes(id), `${id} is packed`);
    assert.ok(out.files.includes('!**/node_modules/node-pty/prebuilds/!(darwin-arm64)/**'));
    assert.equal(out.files.at(-1), '!dist/**', 'the pages are in the program, the last word on them');
    process.env.AKRON_PARTS_INSIDE = '1';
    assert.deepStrictEqual(inside(await withoutParts(root, build, 'darwin', 'arm64')), inside(build));
    assert.ok(inside(build).includes('git')); // package.json itself is untouched
  } finally { console.log = say; if (before === undefined) delete process.env.AKRON_PARTS_INSIDE; else process.env.AKRON_PARTS_INSIDE = before; }
});

test('a typed array keeps its kind on the way: sound of the microphone arrives as a Float32Array', () => {
  const C = require('../src-tauri/bridge/codec');
  const sound = Float32Array.from([0, 0.5, -1, 1e-7]); const part = new Float32Array(sound.buffer, 4, 2); // a piece of a larger one
  const back = C.decode(C.encode({ samples: sound, part, i: new Int16Array([-3, 300]), v: new DataView(new Uint8Array([1, 2, 3]).buffer), none: new Float32Array(0) }));
  assert.ok(back.samples instanceof Float32Array); assert.deepEqual([...back.samples], [...sound]);
  assert.ok(back.part instanceof Float32Array); assert.deepEqual([...back.part], [0.5, -1]);
  assert.ok(back.i instanceof Int16Array); assert.deepEqual([...back.i], [-3, 300]);
  assert.ok(back.v instanceof DataView); assert.equal(back.v.getUint8(2), 3); assert.equal(back.none.length, 0);
  assert.ok(Buffer.isBuffer(C.decode(C.encode(new Uint8Array([9]))))); // bytes stay what they were
  assert.ok(Buffer.isBuffer(C.fromWire({ '\u0000t': 'view', k: 'constructor', d: 'AAAA' }))); // an unknown kind is bytes, never something else
});

test('no graphics card: the shell says it, and the page leaves out what the processor would draw at every frame', () => {
  const channel = require('../src-tauri/sidecar/channel'); const { App } = require('../src-tauri/sidecar/electron-shim/app'); const app = { getGPUFeatureStatus: App.prototype.getGPUFeatureStatus }; const { softGfx } = require('../electron/gpu-safe'); const was = channel.hello;
  try {
    channel.hello = () => ({ noCard: true }); assert.equal(softGfx({ disable: false }, app.getGPUFeatureStatus()), true);
    channel.hello = () => ({ noCard: false }); assert.equal(softGfx({ disable: false }, app.getGPUFeatureStatus()), false);
    channel.hello = () => null; assert.equal(softGfx({ disable: false }, app.getGPUFeatureStatus()), false);
  } finally { channel.hello = was; }
});
