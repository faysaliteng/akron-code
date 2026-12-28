require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// The system around the Rust version: notifications, links from outside, dropped files, the clipboard, login, Dock, idle
// time (docs/RUST-PORT.md, 2c). The back end's side with a fake shell over the real protocol; the clipboard and Windows'
// registry with the real Rust library. On this kind of computer nothing here touches the clipboard everybody uses.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const { fakeShell } = require('./helpers/fake-shell');
const SHIM = '../src-tauri/sidecar/electron-shim';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const GITHUB = Boolean(process.env.GITHUB_ACTIONS);
const LINK = 'akron://chat/alice-1';

/** One app for the whole file, as in the program: started by a link, not allowed to enter itself in the system. */
let made = null;
const clip = { text: '', html: '', png: '' }; // what a Linux shell has on its clipboard
const start = { links: [LINK], argv: ['--flag', 'helio://second'], enter: false, unseen: true, id: 'com.akronbot.tauri' };
const theApp = () => {
  made = made || (async () => {
    const shell = await fakeShell({ answers: {
      'system.start': () => start,
      'system.dropPaths': (a) => (a.n === 7 ? ['/made/up/one.txt'] : []),
      'system.idle': () => ({ seconds: 77 }),
      'system.clipRead': () => clip,
      'system.clipWrite': (a) => { Object.assign(clip, { text: '', html: '', png: '' }, a); return null; },
    } });
    process.env.AKRON_BRIDGE = `${shell.port}:${shell.token}`;
    process.env.AKRON_APP_ROOT = ROOT;
    process.env.AKRON_UNSEEN = '1'; // the clipboard of the stand-in is a named one of its own (macOS)
    const electron = require(SHIM);
    const early = []; // before the back end's own code listens, as at a cold start
    electron.init(await require('../src-tauri/sidecar/channel').connect());
    electron.app.on('open-url', (e, url) => { e.preventDefault(); early.push(url); });
    return { shell, electron, early };
  })();
  return made;
};
test.after(async () => { if (made) (await made).shell.close(); });

// ---------------------------------------------------------------- links

test('a link that starts the app is not lost, and one that comes later arrives too', async () => {
  const { shell, electron, early } = await theApp();
  await tick(60);
  assert.deepEqual(early, [LINK, 'helio://second'], 'macOS names it before the back end runs, Windows and Linux as an argument');
  shell.send({ t: 'area', a: 'system', n: 'link', v: 'akron://later' });
  await tick(60);
  assert.equal(early.at(-1), 'akron://later');
  assert.equal(electron.app.setAsDefaultProtocolClient('akron'), true);
  await tick(60);
  assert.ok(!shell.got.some((m) => m.op === 'system.claimLink'), 'a test build never takes akron:// from the installed app');
});

test('a link waits for the first window when the app is ready without one, or the back end would open a second', async () => {
  const { make, isLink } = require(`${SHIM}/areas/system/links`);
  const app = new EventEmitter(); let ready = false; app.isReady = () => ready;
  const got = []; const hand = make(app, () => false);
  hand('akron://one'); await tick();
  app.on('open-url', (_e, u) => got.push(u)); await tick();
  assert.deepEqual(got, ['akron://one'], 'before "ready" the back end keeps it itself');
  ready = true;
  hand('akron://two'); await tick();
  assert.deepEqual(got, ['akron://one']);
  app.emit('browser-window-created', {}, {}); await tick();
  assert.deepEqual(got, ['akron://one', 'akron://two']);
  hand('akron://three');
  assert.equal(got.length, 3, 'later the window may be closed again: the back end opens one');
  assert.ok(isLink('AKRON://x', ['akron']) && !isLink('--url=akron://x', ['akron']) && !isLink('akron:x', ['akron']));
});

// ---------------------------------------------------------------- notifications

test('a click on a notification opens its chat: from the shell to the page', async () => {
  if (process.platform === 'linux') process.env.DISPLAY = process.env.DISPLAY || ':0'; // without a screen the app shows none
  const { shell, electron } = await theApp();
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { isLoading: () => false, send: (c, m) => sent.push([c, m]) } };
  const service = require('../electron/notifications').createNotificationService({ NotificationClass: electron.Notification, appMod: electron.app, getWindows: () => [win], getMainWindow: () => win, focusMainWindow: () => win, execFileFn: () => { throw new Error('no other way to notify may be used'); } });
  const r = service.notify({ title: 'Answer ready', body: 'bob & you', convId: 'conv-7', force: true, kind: 'agent' });
  assert.equal(r.shown, true, JSON.stringify(r));
  const m = await shell.until((x) => x.op === 'system.notify');
  assert.equal(m.a.title, 'Answer ready'); assert.equal(m.a.body, 'bob & you');
  if (process.platform === 'win32') assert.match(m.a.xml, /<toast[\s\S]*bob &amp; you/);
  assert.ok(Number.isInteger(m.a.id) && m.a.id > 0 && m.a.id < 2 ** 31, 'Linux takes 32 bits');
  shell.send({ t: 'area', a: 'system', n: 'notification', v: { id: m.a.id, what: 'show' } });
  shell.send({ t: 'area', a: 'system', n: 'notification', v: { id: m.a.id, what: 'click' } });
  await tick(60);
  assert.deepEqual(sent.at(-1), ['autobot:event', { type: 'notificationClick', convId: 'conv-7', kind: 'agent' }]);
  const n = sent.length;
  shell.send({ t: 'area', a: 'system', n: 'notification', v: { id: m.a.id, what: 'click' } });
  await tick(60);
  assert.equal(sent.length, n, 'one notification is clicked once');
});

test('a refused notification says so, and closing takes it away', async () => {
  const { shell, electron } = await theApp();
  const say = (id, what, why) => shell.send({ t: 'area', a: 'system', n: 'notification', v: { id, what, why } });
  const one = new electron.Notification({ title: 'one', body: '' }); const seen = [];
  for (const k of ['show', 'click', 'close', 'failed']) one.on(k, (_e, why) => seen.push(why === undefined ? k : `${k}: ${why}`));
  one.show(); say(one.id, 'failed', 'not signed'); await tick(60);
  assert.deepEqual(seen, ['failed: not signed']);
  const two = new electron.Notification({ title: 'two' }); let closed = 0; two.on('close', () => { closed += 1; });
  two.show(); two.close(); two.close();
  await shell.until((m) => m.op === 'system.unnotify' && m.a.id === two.id);
  say(two.id, 'close'); await tick(60);
  assert.equal(closed, 1);
  assert.equal(require(`${SHIM}/areas/system/notifications`)._ours.size, 0, 'nothing is kept');
});

// ---------------------------------------------------------------- dropped files

const drops = require('../src-tauri/bridge/drops');
const file = (name) => ({ name });

test('dropped files get their real paths, and never a wrong one', () => {
  const [a, b, c] = [file('a.txt'), file('Ordner'), file('Ma\u0308rz.pdf')];
  drops.match([a, b, c], ['/x/Ma\u0308rz.pdf', 'C:\\Users\\alice\\a.txt', '/home/bob/Ordner/']);
  assert.deepEqual([a, b, c].map(drops.pathOf), ['C:\\Users\\alice\\a.txt', '/home/bob/Ordner/', '/x/Ma\u0308rz.pdf']);
  const same = [file('a.txt'), file('a.txt')];
  drops.match(same, ['/1/a.txt', '/2/a.txt']);
  assert.deepEqual(same.map(drops.pathOf), ['/1/a.txt', '/2/a.txt'], 'the same order is an answer');
  const unclear = [file('b.txt'), file('b.txt'), file('z')];
  drops.match(unclear, ['/other', '/1/b.txt', '/2/b.txt']);
  assert.deepEqual(unclear.map(drops.pathOf), ['/2/b.txt', '/1/b.txt', ''], 'the second stands where the shell has it, so the first can only be the other');
  const either = [file('c.txt'), file('c.txt'), file('z')];
  drops.match(either, ['/other', '/more', '/1/c.txt', '/2/c.txt']);
  assert.deepEqual(either.map(drops.pathOf), ['', '', ''], 'two of one name and no order: no path rather than a wrong one');
  assert.equal(drops.pathOf(file('a.txt')), ''); assert.equal(drops.pathOf(null), '');
});

test('the page sees a drop once, with the paths, and a drag inside the page untouched', async () => {
  class Ev { constructor(type, o = {}) { Object.assign(this, { type, isTrusted: false, stopped: false, defaultPrevented: false }, o); } preventDefault() { this.defaultPrevented = true; } stopImmediatePropagation() { this.stopped = true; } composedPath() { return [this.target]; } }
  const heard = {}; const page = [];
  const target = { isConnected: true, dispatchEvent: (e) => { heard[e.type](e); if (!e.stopped) page.push(e); } };
  const win = { DragEvent: Ev, ClipboardEvent: Ev, document: { body: target, elementFromPoint: () => target }, addEventListener: (t, f, capture) => { assert.equal(capture, true); heard[t] = f; } };
  const asked = [];
  drops.install(win, (m) => { asked.push(m); return Promise.resolve(['/made/up/one.txt']); });
  const f = file('one.txt');
  const transfer = { files: [f], types: ['Files', 'text/plain'], items: [{ kind: 'file', type: 'text/plain', getAsFile: () => file('one.txt') }, { kind: 'string', type: 'text/plain' }], getData: (t) => (t === 'text/plain' ? 'words' : ''), dropEffect: 'copy' };
  const real = new Ev('drop', { isTrusted: true, target, dataTransfer: transfer, clientX: 5, clientY: 6 });
  target.dispatchEvent(real); transfer.getData = () => { throw new Error('the browser has emptied it'); };
  assert.ok(real.stopped && real.defaultPrevented, 'the WebView must not open the file itself');
  await tick();
  assert.equal(page.length, 1);
  const [again] = page;
  assert.deepEqual([again.type, again.clientX, again.clientY], ['drop', 5, 6]);
  assert.equal(drops.pathOf(again.dataTransfer.files[0]), '/made/up/one.txt');
  assert.equal(drops.pathOf(again.dataTransfer.items[0].getAsFile()), '/made/up/one.txt');
  assert.equal(again.dataTransfer.getData('text'), 'words');
  assert.deepEqual(asked, [{ n: asked[0].n, paste: false }]);
  const inPage = new Ev('drop', { isTrusted: true, target, dataTransfer: { files: [], types: ['text/x-row'], items: [] } });
  target.dispatchEvent(inPage);
  assert.ok(!inPage.stopped && !inPage.defaultPrevented && page.at(-1) === inPage, 'moving a chat in the list');
  const picture = new Ev('paste', { isTrusted: true, target, clipboardData: { files: [file('image.png')], types: ['Files'], items: [], getData: () => '' } });
  target.dispatchEvent(picture);
  assert.ok(!picture.stopped, 'a copied picture has no path and needs no wait');
});

test('Linux: a file that the web view keeps back comes whole from the back end; a pulled link stays what it is', async () => {
  class Ev { constructor(type, o = {}) { Object.assign(this, { type, isTrusted: false, stopped: false, defaultPrevented: false }, o); } preventDefault() { this.defaultPrevented = true; } stopImmediatePropagation() { this.stopped = true; } composedPath() { return [this.target]; } }
  const heard = {}; const page = []; const asked = [];
  const target = { isConnected: true, dispatchEvent: (e) => { heard[e.type](e); if (!e.stopped) page.push(e); } };
  const win = { DragEvent: Ev, ClipboardEvent: Ev, File: globalThis.File || require('buffer').File, document: { body: target, elementFromPoint: () => target }, addEventListener: (t, f) => { heard[t] = f; } };
  let list = [{ path: '/home/alice/a.txt', name: 'a.txt', size: 5, at: 1000, dir: false, data: new Uint8Array(Buffer.from('hello')) }, { path: '/home/alice/film.png', name: 'film.png', size: 3e9, at: 2000, dir: false, data: null }, { path: '/home/alice/Work', name: 'Work', size: 0, at: 3000, dir: true, data: null }];
  drops.install(win, (m) => { asked.push(m); return Promise.resolve(list); });
  const from = (uri) => ({ files: [], types: ['text/uri-list', 'text/html'], items: [{ kind: 'string', type: 'text/uri-list' }], getData: (t) => (t === 'text/uri-list' ? uri : '') });
  const first = new Ev('drop', { isTrusted: true, target, dataTransfer: from('') }); target.dispatchEvent(first);
  assert.ok(first.stopped && first.defaultPrevented, 'or the page would go to the file'); await tick(); await tick();
  const { files, items, types } = page.at(-1).dataTransfer; assert.deepEqual(types, ['Files']); assert.equal(asked[0].whole, true);
  assert.deepEqual(files.map((f) => [f.name, f.size, f.type, f.lastModified, drops.pathOf(f)]), [['a.txt', 5, 'text/plain', 1000, '/home/alice/a.txt'], ['film.png', 3e9, 'image/png', 2000, '/home/alice/film.png'], ['Work', 0, '', 3000, '/home/alice/Work']]);
  assert.equal(await files[0].text(), 'hello'); await assert.rejects(files[1].arrayBuffer(), /too large/);
  assert.deepEqual(items.map((i) => [i.kind, i.webkitGetAsEntry().isDirectory]), [['file', false], ['file', false], ['file', true]]); assert.equal(items[0].getAsFile(), files[0]);
  const link = new Ev('drop', { isTrusted: true, target, dataTransfer: from('https://example.test/') }); target.dispatchEvent(link);
  assert.ok(!link.stopped && !link.defaultPrevented && page.at(-1) === link && asked.length === 1, 'a link from a browser is not a file');
  const copied = new Ev('paste', { isTrusted: true, target, clipboardData: from('') }); target.dispatchEvent(copied); await tick(); await tick();
  assert.ok(copied.stopped); assert.deepEqual([asked[1].paste, asked[1].whole, page.at(-1).clipboardData.files.length], [true, true, 3], 'a file copied in the file manager');
  list = []; target.dispatchEvent(new Ev('drop', { isTrusted: true, target, dataTransfer: from('') })); await tick(); await tick();
  assert.deepEqual(page.at(-1).dataTransfer.types, ['text/uri-list', 'text/html'], 'nobody knows a file: the page gets what there was');
});

test('the back end asks the shell for the paths of the window that got the drop', async () => {
  const { shell, electron } = await theApp();
  const { codec, w } = { codec: require('../src-tauri/bridge/codec'), w: new electron.BrowserWindow({ width: 300, height: 200, webPreferences: { preload: require('path').join(ROOT, 'electron', 'preload.js') } }) }; // the app's own window: no other may ask
  shell.send({ t: 'invoke', id: 501, w: w._label, u: '', c: 'akron-shell:drop-paths', a: codec.encode([{ n: 7, paste: false }]) });
  const r = await shell.until((m) => m.t === 'result' && m.id === 501);
  assert.ok(r.ok, r.e);
  const m = await shell.until((x) => x.op === 'system.dropPaths');
  assert.deepEqual(m.a, { w: w._label, n: 7, paste: false });
  if (process.platform !== 'darwin') { await shell.until((x) => x.op === 'system.heedDrops' && x.a.w === w._label); }
});

// ---------------------------------------------------------------- clipboard

const forms = require('../electron/native/clipboard');
const { PNG } = require('pngjs');
const picture = (w, h) => { const p = new PNG({ width: w, height: h }); for (let i = 0; i < w * h; i++) p.data.set([(i * 40) % 256, (i * 90) % 256, 200 - i, 255], i * 4); return p; };

test('Windows\' forms: pictures and HTML come back as they went in', () => {
  const p = picture(5, 3); // rows are filled up to four bytes
  const back = forms.fromDib(forms.toDib({ width: 5, height: 3, rgba: p.data }));
  assert.deepEqual([back.width, back.height], [5, 3]); assert.deepEqual(back.rgba, p.data);
  const half = forms.fromDib(forms.toDib({ width: 1, height: 1, rgba: Buffer.from([0, 0, 0, 0]) }));
  assert.deepEqual([...half.rgba], [255, 255, 255, 255], 'transparent becomes white');
  // As a screenshot comes: 32 bits, top row first, masks, the fourth byte unused
  const dib = Buffer.alloc(40 + 12 + 8); dib.writeUInt32LE(40, 0); dib.writeInt32LE(1, 4); dib.writeInt32LE(-2, 8); dib.writeUInt16LE(1, 12); dib.writeUInt16LE(32, 14); dib.writeUInt32LE(3, 16);
  [0xff0000, 0xff00, 0xff].forEach((m, i) => dib.writeUInt32LE(m, 40 + i * 4)); dib.writeUInt32LE(0x112233, 52); dib.writeUInt32LE(0x445566, 56);
  assert.deepEqual([...forms.fromDib(dib).rgba], [0x11, 0x22, 0x33, 255, 0x44, 0x55, 0x66, 255]);
  assert.equal(forms.fromDib(dib.subarray(0, 55)), null); assert.equal(forms.fromDib(Buffer.alloc(3)), null);
  const html = '<p>Grüße, বাংলা \u{1F680}</p>';
  const cf = forms.toCfHtml(html);
  assert.equal(forms.fromCfHtml(cf), html);
  const from = Number(cf.toString('latin1').match(/StartFragment:(\d+)/)[1]);
  assert.ok(cf.subarray(from).toString('utf8').startsWith(html), 'positions count bytes, not letters');
});

test('text, HTML and a picture on the system\'s clipboard, beside each other in one copy', async (t) => {
  if (process.platform === 'linux') { t.skip('the shell has the clipboard there: see the next test and `cargo test`'); return; }
  if (process.platform === 'win32' && !GITHUB) { t.skip('Windows has one clipboard only, and it belongs to the person here'); return; }
  const own = forms.open({ board: process.platform === 'darwin' ? `akron-test-${process.pid}` : undefined });
  assert.ok(own, 'the Rust library has the area "clipboard"');
  try {
    const png = PNG.sync.write(picture(6, 4)); const text = 'Zeile 1\n\nবাংলা 🚀 "last"';
    own.write({ text, html: '<b>fett ü</b>', png });
    assert.equal(own.text(), text); assert.equal(own.html(), '<b>fett ü</b>');
    assert.deepEqual(PNG.sync.read(own.png()).data, picture(6, 4).data);
    assert.deepEqual(own.mimes(), ['text/plain', 'text/html', 'image/png']);
    if (process.platform === 'win32') { own.set([['CF_DIB', forms.toDib({ width: 6, height: 4, rgba: picture(6, 4).data })]]); assert.deepEqual(PNG.sync.read(own.png()).data, picture(6, 4).data, 'a picture from a program that knows no PNG'); }
    own.write({ text: '' }); assert.equal(own.text(), ''); assert.equal(own.png(), null);
    own.write({}); assert.deepEqual(own.formats(), [], 'empty');
  } finally { own.release(); }
});

test('the app\'s copy and paste go through it, without the tools of the system, and HTML survives', async (t) => {
  const { electron } = await theApp();
  if (process.platform === 'win32' && !GITHUB) { t.skip('Windows has one clipboard only, and it belongs to the person here'); return; }
  assert.equal(electron.clipboard.exact, true, 'before anything is written: the stand-in must not use the tools of the system, they write to the clipboard of the person here');
  const native = require('../electron/native-clipboard').createNativeClipboard({ clipboardImpl: electron.clipboard, spawnSyncImpl: () => { throw new Error('a tool was started'); } });
  const wrote = native.writeNativeClipboard('you & me', '<i>you</i>', { detailed: true });
  assert.ok(wrote === true || wrote.ok, JSON.stringify(wrote));
  await native.written();
  await native.refresh();
  assert.equal(native.readNativeClipboard(), 'you & me');
  assert.equal(electron.clipboard.readHTML(), '<i>you</i>');
  electron.clipboard.writeImage(electron.nativeImage.createFromBuffer(PNG.sync.write(picture(8, 8))));
  await native.written(); await native.refresh();
  const img = electron.clipboard.readImage();
  assert.deepEqual(img.getSize(), { width: 8, height: 8 });
  assert.ok(native.readClipboardImagePayload(), 'the picture reaches the composer');
});

test('which clipboard a run gets: the one in memory, one of its own, or the real one', () => {
  const { install } = require(`${SHIM}/areas/system/clipboard`);
  const index = require('../electron/native'); const real = index.area; const asked = [];
  index.area = () => ({ callSync: (op, a) => { asked.push([op, a.board]); return op === 'formats' ? { formats: [] } : null; } });
  const memory = () => ({ readText: () => 'memory' });
  try {
    for (const platform of ['win32', 'linux']) assert.equal(install(memory(), null, { platform, test: true, github: false }).readText(), 'memory', `${platform} on a person's computer`);
    install(memory(), null, { platform: 'darwin', test: true, github: false }).readText(); // never the person's
    install(memory(), null, { platform: 'darwin', test: true, github: true }).readText(); // nobody's: the real one can be tried there (calls-proof.js)
    install(memory(), null, { platform: 'darwin', test: false }).readText();
    assert.deepEqual(asked, [['get', `akron-test-${process.pid}`], ['get', undefined], ['get', undefined]]);
    index.area = () => null;
    assert.equal(install(memory(), null, { platform: 'darwin', test: true }).readText(), 'memory', 'no library: nothing else is tried');
  } finally { index.area = real; }
});

test('Linux: the shell has the clipboard, so reading waits for it and a failed copy is said', async () => {
  const { install } = require(`${SHIM}/areas/system/clipboard`);
  let has = { text: 'from another program', html: '', png: PNG.sync.write(picture(3, 2)).toString('base64') }; let broken = false;
  const area = { call: async (op, a) => { if (broken) throw new Error('nobody answers'); if (op === 'clipRead') return has; has = a; return null; } };
  const c = install({}, area, { platform: 'linux', test: false });
  assert.equal(c.readText(), '', 'nothing is known before it was asked');
  await c.refresh();
  assert.equal(c.readText(), 'from another program'); assert.deepEqual(c.readImage().getSize(), { width: 3, height: 2 });
  c.write({ text: 'alice', html: '<b>alice</b>' }); await c.written();
  assert.deepEqual(has, { text: 'alice', html: '<b>alice</b>' }); assert.equal(c.readHTML(), '<b>alice</b>');
  broken = true; c.writeText('bob'); await assert.rejects(c.written(), /nobody answers/); assert.equal(c.readText(), '', 'and it does not count as copied');
});

// ---------------------------------------------------------------- login, name, Dock, idle time

test('the Dock icon jumps and can be stopped', async (t) => {
  if (process.platform !== 'darwin') { t.skip('macOS only'); return; }
  const { shell, electron } = await theApp();
  const id = electron.app.dock.bounce('critical');
  assert.ok(id > 0); electron.app.dock.cancelBounce(id);
  assert.deepEqual((await shell.until((m) => m.op === 'system.bounce' && !m.a.stop && m.a.id === id)).a, { id, critical: true });
  await shell.until((m) => m.op === 'system.bounce' && m.a.stop && m.a.id === id);
});

test('a test build enters nothing: neither login nor the name for toasts', async () => {
  const { shell, electron } = await theApp();
  if (process.platform === 'win32') {
    electron.app.setAppUserModelId('com.akronbot.app');
    assert.deepEqual((await shell.until((m) => m.op === 'system.appId')).a, { id: 'com.akronbot.app' });
    const before = electron.app.getLoginItemSettings().openAtLogin;
    electron.app.setLoginItemSettings({ openAtLogin: true }); await tick(60);
    assert.equal(electron.app.getLoginItemSettings().openAtLogin, before);
  } else assert.equal(typeof electron.app.getLoginItemSettings().openAtLogin, 'boolean');
});

test('Windows: start at login, links and the name above toasts, in the registry', (t) => {
  if (process.platform !== 'win32' || !GITHUB) { t.skip('only on GitHub\'s Windows machines'); return; }
  const e = require('../electron/native/os').entries();
  assert.ok(e, 'the Rust library has them');
  const name = `akron-test-${process.pid}`; const command = '"C:\\made up\\app.exe"';
  try {
    assert.equal(e.login(name).command, null);
    e.setLogin(name, command);
    assert.deepEqual(e.login(name), { command, allowed: true });
    e.setLogin(name, null); assert.equal(e.login(name).command, null); e.setLogin(name, null);
    const how = e.claimLink(name, 'C:\\made up\\app.exe');
    assert.equal(how, '"C:\\made up\\app.exe" "%1"');
    const { execFileSync } = require('node:child_process');
    assert.match(execFileSync('reg', ['query', `HKCU\\Software\\Classes\\${name}`, '/s'], { encoding: 'utf8' }), /URL Protocol[\s\S]*"C:\\made up\\app\.exe" "%1"/);
    assert.equal(e.nameApp(name, 'Made up', ''), 'Made up');
    assert.match(execFileSync('reg', ['query', `HKCU\\Software\\Classes\\AppUserModelId\\${name}`], { encoding: 'utf8' }), /DisplayName\s+REG_SZ\s+Made up/);
  } finally { e.setLogin(name, null); e.forget({ scheme: name }); e.forget({ id: name }); }
});

test('Linux: start at login names the app, not the program of its back end', () => {
  const { linuxAutostartEntry } = require('../electron/app-system');
  const text = linuxAutostartEntry({ env: { AKRON_EXEC_PATH: '/usr/bin/akron-code' }, argv: ['/usr/lib/akron/akron-node'], defaultApp: false });
  assert.match(text, /\nExec="?\/usr\/bin\/akron-code"?\n/);
  assert.match(linuxAutostartEntry({ env: {}, execPath: '/opt/x/akronbot', argv: ['/opt/x/akronbot'], defaultApp: false }), /\/opt\/x\/akronbot/);
});

test('idle time: at once where the system says it, otherwise from the shell with the next call', async () => {
  const { electron } = await theApp();
  const os = require('../electron/native/os'); const own = os.idleSeconds;
  const monitor = {}; require(`${SHIM}/areas/system`)._idle(monitor);
  try {
    os.idleSeconds = () => 12; assert.equal(monitor.getSystemIdleTime(), 12);
    os.idleSeconds = () => null; assert.equal(monitor.getSystemIdleTime(), 0, 'nobody knows yet: "in use"');
    await tick(80); assert.equal(monitor.getSystemIdleTime(), 77);
  } finally { os.idleSeconds = own; }
  assert.equal(typeof electron.powerMonitor.getSystemIdleTime(), 'number');
});
