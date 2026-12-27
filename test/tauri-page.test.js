require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Area "page" of the Tauri build (src-tauri/sidecar/electron-shim/areas/page.js) against a fake shell: the right-click
// menu and its items, dialogs, pictures, PDF, and windows with a page that is not the app's own.
// What only a running app can show is in scripts/tauri/page-proof.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
process.env.AKRON_APP_ROOT = ROOT;
const channel = require('../src-tauri/sidecar/channel');

// ---- the shell, faked where the area meets it
const calls = [];
const answers = {};
const bus = new EventEmitter();
let nextState = 0;
const reply = async (op, a) => {
  calls.push({ op, a });
  const v = typeof answers[op] === 'function' ? await answers[op](a) : answers[op];
  if (v instanceof Error) throw v;
  return v === undefined && op.startsWith('window.') ? { no: ++nextState, x: 0, y: 0, width: 900, height: 700, visible: false } : (v === undefined ? null : v);
};
channel.host = reply;
channel.write = () => {};
channel.hello = () => ({});
channel.area = (name) => ({
  call: (n, a) => reply(`${name}.${n}`, a || {}),
  quiet: (n, a) => { reply(`${name}.${n}`, a || {}).catch(() => {}); },
  on: (n, fn) => bus.on(`${name}.${n}`, fn), once: (n, fn) => bus.once(`${name}.${n}`, fn),
});
const electron = require('../src-tauri/sidecar/electron-shim');
const page = require('../src-tauri/sidecar/electron-shim/areas/page');
page.install(electron, {});
const T = page._test;
const said = (op) => calls.filter((c) => c.op === op);
const last = (op) => said(op).pop();
const turn = () => new Promise((r) => setTimeout(r, 20));
const until = async (f) => { for (let i = 0; i < 100; i++) { const v = f(); if (v) return v; await turn(); } throw new Error('did not come'); };
const appWindow = () => { const w = new electron.BrowserWindow({ show: false, webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } }); w.loadFile(path.join(ROOT, 'dist', 'index.html')); return w; };

test('context-menu reaches the page\'s contents with Electron\'s params', async () => {
  const win = appWindow();
  const got = new Promise((r) => win.webContents.once('context-menu', (e, p) => r([e, p])));
  bus.emit('page.menu', { label: win._label, params: { x: 4, y: 5, linkURL: 'https://example.com/', pageURL: 'tauri://localhost/index.html', editFlags: { canCopy: true }, misspelledWord: '', dictionarySuggestions: [] } });
  const [e, p] = await got;
  assert.equal(typeof e.preventDefault, 'function');
  assert.equal(p.linkURL, 'https://example.com/');
  assert.equal(p.frame, win.webContents.mainFrame);
  if (process.platform !== 'win32') assert.equal(p.pageURL, pathToFileURL(path.join(ROOT, 'dist', 'index.html')).href);
});

test('role items of a menu over a page act on that page and keep "enabled"', async () => {
  const win = appWindow();
  const copied = []; win.webContents.copy = () => copied.push('copy');
  const menu = electron.Menu.buildFromTemplate([{ role: 'cut', enabled: false }, { role: 'copy' }, { type: 'separator' }, { label: 'Mine', submenu: [{ role: 'selectAll' }] }]);
  const closed = new Promise((r) => menu.popup({ window: win, callback: r }));
  await closed;
  const { a } = last('menu.popup');
  assert.equal(a.label, win._label);
  assert.deepEqual(a.template.map((i) => i.label), ['Cut', 'Copy', '', 'Mine']);
  assert.equal(a.template[0].enabled, false);
  assert.ok(a.template.every((i) => !i.role), 'the shell gets no ready-made item');
  assert.equal(a.template[3].submenu[0].label, 'Select All');
  require('../src-tauri/sidecar/electron-shim/menu').onMenuClick({ id: a.template[1].id });
  await turn();
  assert.deepEqual(copied, ['copy']);
});

test('edit commands and a corrected word go to the shell', async () => {
  const win = appWindow();
  win.webContents.replaceMisspelling('hello'); win.webContents.undo(); win.webContents.pasteAndMatchStyle();
  await until(() => said('page.edit').length === 3);
  assert.deepEqual(said('page.edit').map((c) => [c.a.label, c.a.cmd, c.a.text]), [[win._label, 'insert', 'hello'], [win._label, 'undo', undefined], [win._label, 'pasteAndMatchStyle', undefined]]);
});

test('names of downloaded files', () => {
  assert.equal(T.fileName({ name: 'a/b:c?.png', type: 'image/png' }), 'a_b_c_.png');
  assert.equal(T.fileName({ name: 'picture', type: 'image/webp' }), 'picture.webp');
  assert.equal(T.fileName({ name: '', type: 'application/pdf' }), 'download.pdf');
  assert.equal(T.fileName({ name: '../../x', type: '' }), '_.._x');
  assert.equal(T.fileName({}), 'download');
});

test('Save Image As: data addresses, private files, cancelled and saved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-'));
  const got = await T.fetchFor(null, 'data:text/plain;charset=utf-8;base64,aGk=');
  assert.deepEqual([got.bytes.toString(), got.type], ['hi', 'text/plain']);
  assert.equal((await T.fetchFor(null, 'data:,a%20b')).bytes.toString(), 'a b');
  await assert.rejects(T.fetchFor(null, 'chrome://settings'), /cannot be downloaded/);
  await assert.rejects(T.fetchFor(null, pathToFileURL(path.join(os.homedir(), '.ssh', 'id_rsa')).href), /private/);
  const win = appWindow();
  answers['dialog.save'] = { canceled: true, filePath: '' };
  assert.equal(await T.download(win.webContents, 'data:image/png;base64,AAAA'), '');
  const to = path.join(dir, 'out.png');
  answers['dialog.save'] = { canceled: false, filePath: to };
  assert.equal(await T.download(win.webContents, 'data:image/png;base64,AAAA'), to);
  assert.deepEqual([...fs.readFileSync(to)], [0, 0, 0]);
  const { a } = last('dialog.save');
  assert.equal(path.basename(a.defaultPath), 'download.png'); assert.equal(a.parent, win._label);
});

test('a file that a page gave is moved where the person says, and its own folder goes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-'));
  const mine = path.join(dir, 'given'); fs.mkdirSync(mine); fs.writeFileSync(path.join(mine, 'notes.txt'), 'x');
  const to = path.join(dir, 'kept.txt');
  answers['dialog.save'] = { canceled: false, filePath: to };
  bus.emit('page.downloaded', { label: appWindow()._label, url: 'blob:x', path: path.join(mine, 'notes.txt'), ok: true });
  await until(() => fs.existsSync(to) && !fs.existsSync(mine));
  assert.equal(path.basename(last('dialog.save').a.defaultPath), 'notes.txt');
});

test('dialogs: buttons, Electron\'s rule for the cancel button, defaults, abort', async () => {
  assert.equal(T.cancelButton({ buttons: ['OK', 'Cancel'] }), 1);
  assert.equal(T.cancelButton({ buttons: ['Yes', 'No'] }), 1);
  assert.equal(T.cancelButton({ buttons: ['A', 'B'], defaultId: 0 }), 1);
  assert.equal(T.cancelButton({ buttons: ['A', 'B'], defaultId: 1 }), 0);
  assert.equal(T.cancelButton({ buttons: ['A', 'B'], cancelId: 0 }), 0);
  assert.equal(T.cancelButton({}), 0);

  const win = appWindow();
  answers['dialog.message'] = { response: 1, checkboxChecked: true };
  assert.deepEqual(await electron.dialog.showMessageBox(win, { message: 'M', buttons: ['&Go', 'Stay && see'], normalizeAccessKeys: true, defaultId: 0 }), { response: 1, checkboxChecked: true });
  const { a } = last('dialog.message');
  assert.deepEqual([a.message, a.buttons, a.defaultId, a.cancelId, a.parent], ['M', ['Go', 'Stay & see'], 0, 1, win._label]);

  answers['dialog.open'] = { canceled: false, filePaths: ['/x'] };
  assert.deepEqual(await electron.dialog.showOpenDialog({ filters: [{ name: 'All', extensions: ['*'] }] }), { canceled: false, filePaths: ['/x'] });
  assert.deepEqual([last('dialog.open').a.properties, last('dialog.open').a.parent], [['openFile'], undefined]);

  const early = AbortSignal.abort(); const n = said('dialog.message').length;
  assert.deepEqual(await electron.dialog.showMessageBox({ message: 'M', buttons: ['OK', 'Cancel'], signal: early }), { response: 1, checkboxChecked: false });
  assert.equal(said('dialog.message').length, n, 'a box that is called off before it opens is never shown');
  let end; answers['dialog.message'] = () => new Promise((r) => { end = r; });
  const c = new AbortController();
  const open = electron.dialog.showMessageBox({ message: 'M', buttons: ['OK', 'Cancel'], signal: c.signal });
  await turn(); c.abort(); await turn();
  assert.equal(last('page.closeDialog').a.id, last('dialog.message').a.id);
  assert.equal(last('dialog.message').a.signal, undefined, 'a signal cannot cross to the shell');
  end({ response: 1, checkboxChecked: false }); await open;
});

test('printToPDF: Electron\'s inches as points', () => {
  assert.deepEqual(T.paper(), { width: 612, height: 792, margins: [28.8, 28.8, 28.8, 28.8], scale: 1, background: false });
  const a4 = T.paper({ pageSize: 'A4', landscape: true, printBackground: true, margins: { top: 0, bottom: 1 } });
  assert.deepEqual([Math.round(a4.width), Math.round(a4.height), a4.background, a4.margins.map(Math.round)], [842, 595, true, [0, 29, 72, 29]]);
  assert.deepEqual(T.paper({ pageSize: { width: 4, height: 6 } }).height, 432);
  assert.throws(() => T.paper({ pageSize: 'B9' }), /pageSize/);
  assert.throws(() => T.paper({ margins: { left: 5, right: 5 } }), /margins/);
});

test('capturePage and printToPDF of a window', async () => {
  const win = appWindow();
  const png = electron.nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
  answers['page.capture'] = { png: png.toPNG().toString('base64') };
  answers['page.pdf'] = { pdf: Buffer.from('%PDF-1.4').toString('base64') };
  assert.deepEqual((await win.webContents.capturePage()).getSize(), { width: 1, height: 1 });
  assert.equal(last('page.capture').a.rect, undefined);
  await win.capturePage({ x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(last('page.capture').a.rect, { x: 1, y: 2, width: 3, height: 4 });
  if (process.platform !== 'linux') assert.equal(String(await win.webContents.printToPDF({ pageSize: 'A5' })), '%PDF-1.4'); // there the sheet is worked on, see the next test
  answers['page.print'] = new Error('cancelled');
  assert.deepEqual(await new Promise((r) => win.webContents.print({}, (ok, why) => r([ok, why]))), [false, 'Print job canceled']);
});

test('Linux: a page is printed on a larger sheet, which is brought to the size that was asked for', async () => {
  const { PDFDocument, rgb } = require('pdf-lib'); const { read } = require('../scripts/tauri/pdf-read'); const asked = [];
  // WebKitGTK: 1.25 pixels to the point, so 96 pixels are 76.8 points; the paper has the margins that it was given.
  const print = async (p) => { asked.push(p); const d = await PDFDocument.create(); const s = d.addPage([p.width, p.height]); s.drawRectangle({ x: p.margins[3], y: 100, width: 76.8, height: 76.8, color: rgb(1, 0, 0) }); s.drawText('alice writes to bob', { x: 50, y: 300 }); return Buffer.from(await d.save()); };
  const [a] = await read(await T.brought(T.paper({ pageSize: 'A4' }), print)); const near = (x, y) => assert.ok(Math.abs(x - y) < 0.1, `${x} is not ${y}`);
  near(a.w, T.paper({ pageSize: 'A4' }).width); near(a.h, T.paper({ pageSize: 'A4' }).height); near(a.red, 72); near(a.first, 28.8); assert.match(a.text, /alice writes to bob/);
  near(asked[0].width, a.w / 0.9375); assert.equal(asked[0].scale, 1);
  const [b] = await read(await T.brought(T.paper({ scale: 0.5 }), print)); near(b.w, 612); near(b.red, 36); near(b.first, 28.8);
});

test('scripts: an expression can be waited for, statements cannot', () => {
  assert.deepEqual(T.asExpression('fetch("/x").then(r => r.ok);\n'), { code: 'fetch("/x").then(r => r.ok)', expr: true });
  assert.equal(T.asExpression('(async () => { await 1; return 2; })()').expr, true);
  assert.equal(T.asExpression('{ a: 1 }').expr, true);
  assert.equal(T.asExpression('const a = 1; a').expr, false);
  assert.equal(T.asExpression('x // note').expr, true);
});

test('which pages are not the app\'s own', () => {
  assert.equal(T.isForeign('data:text/html,x'), true);
  assert.equal(T.isForeign('https://example.com/'), true);
  assert.equal(T.isForeign('http://127.0.0.1:4000/'), true);
  assert.equal(T.isForeign(pathToFileURL(path.join(ROOT, 'dist', 'index.html')).href), false);
  assert.equal(T.isForeign(pathToFileURL(path.join(os.tmpdir(), 'x.html')).href), true);
  assert.equal(T.isForeign('about:blank'), false);
});

test('the folder that a local page may read', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'page-')));
  const at = (...p) => { const f = path.join(base, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
  at('site', 'package.json');
  assert.equal(T.readRoot(at('site', 'pages', 'a.html')), path.join(base, 'site'));
  assert.equal(T.readRoot(at('lone', 'b.html')), path.join(base, 'lone'));
  const home = os.homedir();
  assert.equal(T.readRoot(path.join(home, 'c.html')), path.join(home, 'c.html'), 'a page beside everything the person has reads itself alone');
});

test('a foreign page gets a window without the app\'s connection, a block list, and Electron\'s error when it fails', async () => {
  const win = new electron.BrowserWindow({ show: false, webPreferences: { offscreen: true, partition: 'verify-x' } });
  const url = 'http://127.0.0.1:9/';
  const loaded = win.loadURL(url);
  await until(() => said('page.load').length);
  const { a } = last('page.load');
  assert.deepEqual([a.label, a.url, a.behind, a.free, a.root], [win._label, url, true, true, '']);
  assert.ok(JSON.parse(a.rules).some((r) => new RegExp(r.trigger['url-filter']).test('http://169.254.169.254/latest/meta-data/')));
  assert.ok(!JSON.parse(a.rules).some((r) => new RegExp(r.trigger['url-filter']).test('http://metadatabase.example/')));
  assert.deepEqual(last('page.prepare').a, { label: win._label, js: true, private: true });
  const order = calls.map((c) => c.op);
  assert.ok(order.lastIndexOf('page.prepare') < order.lastIndexOf('window.create') && order.lastIndexOf('window.create') < order.lastIndexOf('page.load'));
  assert.notEqual(last('window.create').a.preload, 'main');
  const heard = []; win.webContents.session.webRequest.onErrorOccurred((d) => heard.push(d)); win.webContents.on('console-message', (_e, level, text) => heard.push([level, text]));
  bus.emit('page.resource', { label: win._label, url: `${url}a.js`, type: 'script', status: 0 });
  bus.emit('page.resource', { label: win._label, url: `${url}b.js`, type: 'script', status: 404 });
  bus.emit('page.resource', { label: win._label, url: `${url}c.js`, type: 'xhr', method: 'POST', status: 0, error: { domain: 'NSURLErrorDomain', code: -999 } });
  bus.emit('page.resource', { label: win._label, url: `${url}d.js`, type: 'script', status: 200 });
  assert.deepEqual([heard[0].error, heard[0].resourceType], ['net::ERR_FAILED', 'script']);
  assert.deepEqual(heard.slice(1, 3), [[3, 'Failed to load resource: net::ERR_FAILED'], [3, 'Failed to load resource: the server responded with a status of 404 (Not Found)']]);
  assert.deepEqual(heard.slice(3).map((d) => [d.method, d.error]), [['POST', 'net::ERR_ABORTED']], 'a request that the page gave up, and one that went well, are no errors');
  bus.emit('page.failed', { label: win._label, domain: 'NSURLErrorDomain', code: -1004, text: 'x', url });
  await assert.rejects(loaded, (e) => e.code === 'ERR_CONNECTION_REFUSED' && e.errno === -102 && e.message === `ERR_CONNECTION_REFUSED (-102) loading '${url}'`);
});

test('the computer\'s own keys: neither metadata addresses nor private files open in a window', async () => {
  const win = new electron.BrowserWindow({ show: false });
  await assert.rejects(win.loadURL('http://169.254.169.254/latest/'), /ERR_BLOCKED_BY_CLIENT/);
  await assert.rejects(new electron.BrowserWindow({ show: false }).loadFile(path.join(os.homedir(), '.ssh', 'id_rsa')), /ERR_BLOCKED_BY_CLIENT/);
  await assert.rejects(new electron.BrowserWindow({ show: false }).loadFile(path.join(os.tmpdir(), 'page-not-there.html')), /ERR_FILE_NOT_FOUND/);
  const n = said('page.load').length;
  appWindow().loadURL('https://example.com/'); await turn();
  assert.equal(said('page.load').length, n, 'the app\'s own window never gets a foreign page through this door');
});

test('a page that wants to go elsewhere: will-navigate decides', async () => {
  const win = new electron.BrowserWindow({ show: false }); win.loadURL('data:text/html,x');
  win.webContents.on('will-navigate', (e, url) => { if (/no/.test(url)) e.preventDefault(); });
  bus.emit('page.navigate', { label: win._label, id: 1, url: 'https://example.com/no' });
  bus.emit('page.navigate', { label: win._label, id: 2, url: 'https://example.com/yes' });
  await turn();
  assert.deepEqual(said('page.decide').map((c) => c.a), [{ id: 1, allow: false }, { id: 2, allow: true }]);
});

test('the microphone of the app\'s own windows opens although nobody sees them, that of a foreign page never by this', () => {
  // WebKit lets getUserMedia wait until the page is visible: in a minimised window the standby and the voice button heard
  // nothing. What really happens there is tried by scripts/tauri/page-proof.js ("voice").
  const src = (f) => fs.readFileSync(path.join(ROOT, 'src-tauri/src/ops', f), 'utf8');
  assert.match(src('page.rs'), /fn own\(label: &str\) -> bool \{\s*!contents\(\)\.contains_key\(label\)/);
  assert.match(src('page/linux.rs'), /if super::own\(&label\) \{\s*without\(&s, &\[c"GetUserMediaRequiresFocus"\]\);/);
  assert.match(src('page/mac.rs'), /if super::own\(&label\) \{\s*hears_unseen\(&view\);/);
  assert.match(src('page/mac.rs'), /respondsToSelector: sel!\(_setGetUserMediaRequiresFocus:\)/);
  for (const f of ['guest/mac.rs', 'guest/linux.rs']) assert.doesNotMatch(src(f), /RequiresFocus|mic-linux/, 'the pages in the browser pane keep the rule');
  assert.match(src('page/linux.rs'), /if super::own\(&label\) \{\s*m\.add_script\(&UserScript::new\(include_str!\("[./]*bridge\/mic-linux\.js"\), UserContentInjectedFrames::TopFrame/);
  // The made-up microphone is for tests only: a published build does not know the word.
  assert.match(src('page.rs'), /#\[cfg\(feature = "drive"\)\]\npub\(super\) fn made_up_microphone/);
  assert.match(src('window.rs'), /#\[cfg\(feature = "drive"\)\]\n[^\n]*made_up_microphone\(\)[^\n]*--use-fake-device-for-media-stream/); assert.equal(src('window.rs').split('use-fake-device').length, 2);
});
test('Linux: every request for the microphone comes from a frame of its own, which goes when its sound has ended', async () => {
  // WebKitGTK lets a frame's second request wait until the window is seen; a frame's first one it answers at once.
  const frames = []; const asked = [];
  const devices = (who, ok = true) => ({ getUserMedia: async (c) => { asked.push(who); if (!ok) throw new Error('no'); const t = { readyState: 'live' }; return { c, t, getTracks: () => [t] }; } });
  let next = () => devices(`frame ${frames.length}`);
  const document = { createElement: () => { const f = { style: {}, there: true, contentWindow: null, remove() { this.there = false; } }; frames.push(f); f.contentWindow = { navigator: { mediaDevices: next() } }; return f; }, documentElement: { append() {} } };
  function MediaDevices() {} MediaDevices.prototype.getUserMedia = devices('page').getUserMedia; const navigator = { mediaDevices: new MediaDevices() }; const window = { MediaDevices };
  require('vm').runInNewContext(fs.readFileSync(path.join(ROOT, 'src-tauri/bridge/mic-linux.js'), 'utf8'), { navigator, document, window });
  navigator.mediaDevices = new MediaDevices(); // WebKit may clear the object away and make a new one
  const a = await navigator.mediaDevices.getUserMedia({ audio: true }); const b = await navigator.mediaDevices.getUserMedia({ audio: true });
  assert.deepEqual(asked, ['frame 1', 'frame 2']); assert.deepEqual(a.c, { audio: true });
  a.t.readyState = 'ended'; await navigator.mediaDevices.getUserMedia({ audio: true });
  assert.deepEqual(frames.map((f) => f.there), [false, true, true], 'a sound that still runs keeps its frame'); assert.equal(b.t.readyState, 'live');
  next = () => devices('refused', false); await assert.rejects(navigator.mediaDevices.getUserMedia({ audio: true }), /no/); assert.equal(frames[3].there, false);
  next = () => null; await navigator.mediaDevices.getUserMedia({ audio: true }); assert.equal(asked.at(-1), 'page', 'without a frame the page asks itself');
});
test('Linux: an open menu does not hold up the app', () => {
  // The menu library waits for the menu's end inside the main thread's loop, where nothing else of the app is done then.
  assert.match(fs.readFileSync(path.join(ROOT, 'src-tauri/src/host.rs'), 'utf8'), /#\[cfg\(target_os = "linux"\)\]\s*"menu\.popup" => crate::ops::page::popup\([^\n]*\n\s*#\[cfg\(not\(target_os = "linux"\)\)\]\s*"menu\.popup" =>/);
});
test('Chromium\'s numbers for WebKit\'s errors', () => {
  assert.equal(T.chromiumCode({ domain: 'NSURLErrorDomain', code: -1003 }), -105);
  assert.equal(T.chromiumCode({ domain: 'WebKitErrorDomain', code: 102 }), -3);
  assert.equal(T.chromiumCode({ domain: 'WebKitErrorDomain', code: 103 }), -312);
  assert.equal(T.chromiumCode({ domain: 'net', code: -106 }), -106);
  assert.equal(T.chromiumCode({ domain: 'x', code: 1 }), -2);
});
