require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// The Tauri build's bridge (docs/RUST-PORT.md): the wire codec, URL mapping, the sidecar's stand-in `electron`
// module driven by a fake Rust shell over the real loopback protocol, and the WebView bundle of electron/preload.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const codec = require('../src-tauri/bridge/codec');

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

// ---- a fake Rust shell speaking the real protocol
function fakeShell() {
  const token = 'ab'.repeat(32);
  const got = [];
  const waiters = [];
  let sock = null; let stateNo = 0;
  const server = net.createServer((s) => {
    let buf = ''; let authed = false;
    s.setEncoding('utf8');
    s.on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!authed) { authed = line === token; if (authed) { sock = s; s.write(JSON.stringify({ t: 'hello', displays: [], theme: 'dark' }) + '\n'); } else s.destroy(); continue; }
        const m = JSON.parse(line);
        if (m.t === 'host') {
          // Answer like the shell: window ops return a state snapshot.
          const v = m.op.startsWith('window.') ? { no: ++stateNo, x: 10, y: 20, width: 900, height: 700, visible: true, focused: false, maximized: false, minimized: false, fullscreen: false } : (m.op === 'dialog.open' ? { canceled: false, filePaths: ['/tmp/x'] } : null);
          s.write(JSON.stringify({ t: 'hostResult', id: m.id, ok: true, v }) + '\n');
        }
        got.push(m);
        for (const w of waiters.splice(0)) w();
      }
    });
  });
  const send = (m) => { if (m.s) m.s = { no: ++stateNo, ...m.s }; sock.write(JSON.stringify(m) + '\n'); }; // every state has a number, as in host.rs
  const until = async (pred, ms = 3000) => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = got.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error('timed out waiting for a message from the sidecar');
      await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
    }
  };
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: server.address().port, token, got, send, until, close: () => { try { sock && sock.destroy(); } catch (_) {} server.close(); } })));
}

test('the sidecar shim: invoke, send, windows, executeJavaScript, close, sender URL, token', async () => {
  const shell = await fakeShell();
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

  // executeJavaScript round trip through the page shim's __akron:evalResult
  const ev = win.webContents.executeJavaScript('1+1');
  const evalMsg = await shell.until((m) => m.t === 'emit' && /"k":"eval"/.test(m.p));
  const { id } = JSON.parse(evalMsg.p);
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

test('the in-app updater stays off in the Tauri build (its assets are Electron apps and would replace it)', async () => {
  const updater = require('../electron/updater');
  const saved = process.akronTauri;
  process.akronTauri = true;
  try {
    let fetched = false;
    const r = await updater.checkForUpdates({ currentVersion: '1.0.0', fetchImpl: async () => { fetched = true; throw new Error('no network in tests'); } });
    assert.equal(fetched, false, 'no check goes out');
    assert.equal(r.storeManaged, true);
    assert.equal(r.message, updater.TAURI_MANAGED_MESSAGE);
    const a = updater.applyUpdate('/tmp/x.zip', {});
    assert.equal(a.ok, false);
    assert.equal(a.error, updater.TAURI_MANAGED_MESSAGE);
    assert.equal(updater.isStoreInstall({ akronTauri: true }), true);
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
    process.env.AKRON_PARTS_INSIDE = '1';
    assert.deepStrictEqual(inside(await withoutParts(root, build, 'darwin', 'arm64')), inside(build));
    assert.ok(inside(build).includes('git')); // package.json itself is untouched
  } finally { console.log = say; if (before === undefined) delete process.env.AKRON_PARTS_INSIDE; else process.env.AKRON_PARTS_INSIDE = before; }
});
