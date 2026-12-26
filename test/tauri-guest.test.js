require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Guest pages of the Tauri build (browser pane and live preview): the back-end half, sidecar/electron-shim/areas/guest.js,
// against a fake shell that plays WebKit's part, with the app's own guards (electron/window-security.js, browser.js)
// unchanged; the scripts a guest carries, in a page of their own (jsdom is not needed: node:vm). What only a running
// app can show is tried in scripts/tauri/guest-check.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const codec = require('../src-tauri/bridge/codec');
const PAGE = process.platform === 'win32' ? 'http://tauri.localhost/index.html' : 'tauri://localhost/index.html';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The shell with guests as mac.rs has them: numbers, places, loads that ask first. `site` answers for the network. */
function fakeShell(site) {
  const token = 'cd'.repeat(32); const got = []; const guests = new Map(); const asks = new Map();
  let sock = null; let no = 0; let ask = 0;
  const send = (m) => sock.write(JSON.stringify(m) + '\n');
  const ev = (id, e, v) => send({ t: 'area', a: 'guest', n: 'ev', v: { id, e, v } });
  const question = (id, v) => new Promise((r) => { const n = ++ask; asks.set(n, r); ev(id, 'ask', { ...v, n }); });
  const state = (g, k) => ev(g.id, 'state', { k, own: false, s: { url: g.url, title: g.title || '', loading: Boolean(g.loading), back: g.at > 0, fwd: g.at < g.past.length - 1 } });
  async function go(g, url, mine, move) {
    g.loading = true; state(g, 'loading');
    ev(g.id, 'start', { url });
    const r = await site(url, g);
    if (r.fail) { g.loading = false; ev(g.id, 'fail', { url, code: r.fail, domain: 'NSURLErrorDomain', text: 'x', early: true, mine }); state(g, 'loading'); return; }
    g.url = r.url || url; g.title = r.title || '';
    if (!move) { g.past = [...g.past.slice(0, g.at + 1), g.url]; g.at = g.past.length - 1; }
    ev(g.id, 'response', { url: g.url, status: r.status || 200, main: true });
    ev(g.id, 'commit', { url: g.url }); state(g, 'url'); state(g, 'title');
    ev(g.id, 'msg', { m: '{"k":"ready"}', main: true });
    ev(g.id, 'finish', { url: g.url, mine }); g.loading = false; state(g, 'loading');
  }
  const ops = {
    create: (a) => { guests.set(a.id, { id: a.id, a, past: [], at: -1, url: '' }); return null; },
    destroy: (a) => { guests.delete(a.id); return null; },
    load: (a, g) => { g.read = a.read; setTimeout(() => go(g, a.url, true), 1); return null; },
    show: (a, g) => { g.shown = a.html; g.url = a.url; return null; },
    move: (a, g) => {
      if (a.to === 'stop') return null;
      const to = a.to === 'back' ? g.at - 1 : a.to === 'forward' ? g.at + 1 : g.at;
      if (g.past[to]) { g.at = to; setTimeout(() => go(g, g.past[to], false, true), 1); }
      return null;
    },
    eval: (a, g) => {
      // Runs in a context of its own, as WebKit does it: a program as it stands, or the body of an async function.
      g.ctx = g.ctx || vm.createContext({ btoa, setTimeout, document: { title: 'hello' } });
      if (!g.ctx.window) g.ctx.window = g.ctx;
      Promise.resolve().then(() => (a.raw ? vm.runInContext(a.code, g.ctx) : vm.runInContext(`(async()=>{${a.code}})()`, g.ctx)))
        .then((v) => ev(g.id, 'eval', { n: a.n, ok: true, v: JSON.stringify([v === undefined ? null : v]) }), (e) => ev(g.id, 'eval', { n: a.n, ok: false, v: String(e.message) }));
      return null;
    },
    picture: () => ({ data: Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000308060000009d74661a', 'hex').toString('base64'), width: 2, height: 3 }),
    answer: (a) => { const r = asks.get(a.n); asks.delete(a.n); if (r) r(a.v); return null; },
  };
  const server = net.createServer((s) => {
    let buf = ''; let authed = false; s.setEncoding('utf8');
    s.on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!authed) { authed = line === token; sock = s; s.write(JSON.stringify({ t: 'hello', displays: [], theme: 'dark' }) + '\n'); continue; }
        const m = JSON.parse(line); got.push(m);
        if (m.t !== 'host') continue;
        let v = null; let ok = true; let e;
        if (m.op.startsWith('window.')) v = { no: ++no, x: 0, y: 0, width: 900, height: 700, visible: true, focused: true };
        else if (m.op.startsWith('guest.')) {
          const g = m.a && guests.get(m.a.id); const f = ops[m.op.slice(6)];
          if (m.a && m.a.id && !g && m.op !== 'guest.create') { ok = false; e = 'no such guest'; } else if (f) v = f(m.a, g);
        }
        s.write(JSON.stringify({ t: 'hostResult', id: m.id, ok, v, e }) + '\n');
      }
    });
  });
  const until = async (pred, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(5)) { const hit = got.find(pred); if (hit) return hit; } throw new Error('timed out'); };
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: server.address().port, token, got, send, ev, question, guests, until, go, close: () => { try { sock.destroy(); } catch { /* gone */ } server.close(); } })));
}

let shell; let electron; let win; let n = 100; let project;
const SITES = {
  'http://127.0.0.1:1/': { title: 'One' }, 'http://127.0.0.1:1/two': { title: 'Two' }, 'http://127.0.0.1:1/gone': { status: 404 }, 'http://nowhere.invalid/': { fail: -1003 },
};
/** What the tag in a page sends, from any window and any address. */
async function tag(m, { w = win._label, u = PAGE, c = '__akron:guest' } = {}) {
  const id = ++n;
  shell.send({ t: 'invoke', id, w, u, c, a: codec.encode([m]) });
  const r = await shell.until((x) => x.t === 'result' && x.id === id);
  if (!r.ok) throw new Error(r.e);
  return codec.decode(r.v);
}
const told = (id) => shell.got.filter((m) => m.t === 'emit').map((m) => { const p = JSON.parse(m.p); return p.c === '__akron:guest' ? codec.decode(p.a)[0] : null; }).filter((m) => m && m.id === id);
const saw = async (id, e) => { for (let i = 0; i < 400; i++) { const m = told(id).filter((x) => x.e === e).pop(); if (m) return m; await wait(5); } throw new Error(`the tag never heard ${e}`); };
const open = async (src, partition = 'persist:autobot') => { const r = await tag({ op: 'attach', el: 1, src, partition, webpreferences: 'contextIsolation=yes' }); return electron.webContents.fromId(r.id); };

test.before(async () => {
  shell = await fakeShell((url) => Promise.resolve(SITES[url] || {}));
  process.env.AKRON_BRIDGE = `${shell.port}:${shell.token}`; process.env.AKRON_APP_ROOT = ROOT;
  const hello = await require('../src-tauri/sidecar/channel').connect();
  electron = require('../src-tauri/sidecar/electron-shim');
  electron.init(hello);
  const sec = require('../electron/window-security');
  sec.installWebviewFileGuard(electron.app, { session: electron.session, net: electron.net });
  electron.app.emit('ready');
  win = new electron.BrowserWindow({ width: 900, height: 700, webPreferences: { webviewTag: true, preload: path.join(ROOT, 'electron', 'preload.js') } });
  win.loadFile(path.join(ROOT, 'dist', 'index.html'));
  await shell.until((m) => m.op === 'window.create');
  project = fs.mkdtempSync(path.join(os.homedir(), 'akron-guest-'));
  fs.mkdirSync(path.join(project, '.git')); fs.mkdirSync(path.join(project, 'site'));
  fs.writeFileSync(path.join(project, 'site', 'a.html'), '<title>A</title>');
});
test.after(() => { shell.close(); });

test('a page opens: the guest is a webview of its window, and the tag hears it the way Electron tells it', async () => {
  let made = null;
  electron.app.once('web-contents-created', (_e, wc) => { made = [wc, shell.got.some((m) => m.op === 'guest.load')]; });
  const g = await open('http://127.0.0.1:1/');
  await saw(g.id, 'did-stop-loading');
  assert.equal(made[0], g); assert.equal(made[1], false, 'the app sets its guards before the first load');
  assert.equal(g.getType(), 'webview'); assert.equal(g.hostWebContents, win.webContents); assert.ok(!g.isDestroyed());
  assert.equal(g.getURL(), 'http://127.0.0.1:1/'); assert.equal(g.getTitle(), 'One');
  const names = told(g.id).map((m) => m.e);
  const at = (e) => { const i = names.indexOf(e); assert.ok(i >= 0, `${e} is missing`); return i; };
  assert.ok(at('did-start-loading') < at('did-start-navigation') && at('did-start-navigation') < at('did-navigate') && at('did-navigate') < at('dom-ready') && at('dom-ready') < at('did-finish-load') && at('did-finish-load') < at('did-stop-loading'), names.join(' '));
  assert.equal((await saw(g.id, 'page-title-updated')).p.title, 'One');
  assert.ok(electron.webContents.getAllWebContents().includes(g));
  g.close();
  await shell.until((m) => m.op === 'guest.destroy' && m.a.id === g.id);
  assert.ok(g.isDestroyed()); assert.equal(electron.webContents.fromId(g.id) || null, null);
});

test('address, back, forward, reload, failures and stop', async () => {
  const g = await open('http://127.0.0.1:1/');
  await saw(g.id, 'did-stop-loading');
  await g.loadURL('http://127.0.0.1:1/two');
  await wait(30);
  assert.equal(g.canGoBack(), true); assert.equal(g.canGoForward(), false);
  g.goBack(); for (let i = 0; i < 100 && g.getURL() !== 'http://127.0.0.1:1/'; i++) await wait(5);
  await wait(30);
  assert.equal(g.getTitle(), 'One'); assert.equal(g.canGoForward(), true);
  await assert.rejects(g.loadURL('http://nowhere.invalid/'), (e) => e.code === 'ERR_NAME_NOT_RESOLVED' && e.errno === -105);
  const f = await saw(g.id, 'did-fail-load');
  assert.deepEqual({ ...f.p }, { errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', validatedURL: 'http://nowhere.invalid/', isMainFrame: true });
  SITES['http://nowhere.invalid/'] = { title: 'Back' };
  g.reload(); for (let i = 0; i < 200 && g.getTitle() !== 'Back'; i++) await wait(5);
  assert.equal(g.getTitle(), 'Back', '"reload" after a failure tries the address again');
  const first = g.loadURL('http://127.0.0.1:1/'); const second = g.loadURL('http://127.0.0.1:1/two');
  await assert.rejects(first, /ERR_ABORTED/); await second;
  for (const bad of ['tauri://localhost/index.html', 'akronfile://localhost/etc/passwd', 'javascript:alert(1)', 'mailto:alice@example.test']) await assert.rejects(g.loadURL(bad), /ERR_UNKNOWN_URL_SCHEME/, bad);
  g.close();
});

test('only the app\'s own page has guests, and only its own', async () => {
  const g = await open('http://127.0.0.1:1/');
  const other = new electron.BrowserWindow({ width: 300, height: 200, webPreferences: { webviewTag: true, preload: path.join(ROOT, 'electron', 'preload.js') } }); other.loadFile(path.join(ROOT, 'dist', 'index.html'));
  const plain = new electron.BrowserWindow({ width: 300, height: 200, webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } }); plain.loadFile(path.join(ROOT, 'dist', 'index.html'));
  const attach = { op: 'attach', el: 2, src: 'http://127.0.0.1:1/', partition: 'persist:autobot' };
  await assert.rejects(tag(attach, { u: 'https://evil.example/' }), /not allowed/, 'a page from elsewhere in the same window');
  await assert.rejects(tag(attach, { w: plain._label }), /not allowed/, 'a window without webviewTag');
  await assert.rejects(tag(attach, { w: `guest-${g.id}` }), 'a label that is no window');
  await assert.rejects(tag({ op: 'call', id: g.id, m: 'executeJavaScript', a: ['1'] }, { w: other._label }), /No such guest/, 'another window of the app');
  await assert.rejects(tag({ op: 'call', id: g.id, m: 'capturePage', a: [] }), /not a call/);
  await assert.rejects(tag({ op: 'call', id: win.webContents.id, m: 'executeJavaScript', a: ['1'] }), /No such guest/, 'the window itself is no guest');
  assert.equal(await tag({ op: 'call', id: g.id, m: 'executeJavaScript', a: ['1+1'] }), 2);
  // Nothing of the app is ever sent into a guest, however it is asked for.
  const before = shell.got.length;
  g.send('autobot:event', { secret: 1 }); g.postMessage('x', 1);
  await wait(40);
  assert.equal(shell.got.slice(before).filter((m) => JSON.stringify(m).includes('secret')).length, 0);
  // The back end can refuse a guest before it is made, as in Electron.
  win.webContents.once('will-attach-webview', (ev) => ev.preventDefault());
  await assert.rejects(tag(attach), /may not have/);
  // The window's page is loaded anew: its guests go.
  win.webContents.emit('did-start-navigation', { isSameDocument: false }, PAGE, false, true);
  await shell.until((m) => m.op === 'guest.destroy' && m.a.id === g.id);
  other.destroy(); plain.destroy();
});

test('files: the app\'s own guard decides, a page of the web reaches none, and a local page reads only its project', async () => {
  const a = pathToFileURL(path.join(project, 'site', 'a.html')).href;
  const g = await open(a);
  await saw(g.id, 'did-stop-loading');
  assert.equal(shell.guests.get(g.id).read, fs.realpathSync(project) === project ? project : shell.guests.get(g.id).read);
  assert.equal(path.basename(shell.guests.get(g.id).read), path.basename(project));
  const key = path.join(os.homedir(), '.autobot', 'secrets.json');
  fs.mkdirSync(path.dirname(key), { recursive: true }); fs.writeFileSync(key, '{"k":"never"}');
  const loads = () => shell.got.filter((m) => m.op === 'guest.load' && m.a.url.includes('secrets.json')).length;
  await g.loadURL(pathToFileURL(key).href);
  await shell.until((m) => m.op === 'guest.show' && m.a.url.includes('secrets.json'));
  assert.equal(loads(), 0, 'the shell never hears of the file'); assert.match(shell.guests.get(g.id).shown, /keeps this file private/);
  const go = (url, from, more = {}) => shell.question(g.id, { kind: 'go', url, from, main: true, redirect: false, save: false, method: 'GET', clicked: true, again: false, ...more });
  assert.equal(await go(pathToFileURL(key).href, a), 'deny'); assert.equal(await go(pathToFileURL(key).href, a, { main: false }), 'deny', 'nor in a frame'); assert.equal(await go(pathToFileURL(key).href, a, { save: true }), 'deny', 'nor as a download');
  assert.equal(await go(a, 'http://127.0.0.1:1/'), 'deny', 'a page of the web'); assert.equal(await go(a, 'http://127.0.0.1:1/', { main: false }), 'deny');
  assert.equal(await go('http://127.0.0.1:1/two', 'http://127.0.0.1:1/'), 'allow');
  g.once('will-navigate', (ev, url) => { if (url.endsWith('/two')) ev.preventDefault(); });
  assert.equal(await go('http://127.0.0.1:1/two', 'http://127.0.0.1:1/'), 'deny', 'will-navigate can refuse');
  g.once('will-redirect', (ev) => ev.preventDefault());
  assert.equal(await go('http://127.0.0.1:1/two', 'http://127.0.0.1:1/', { redirect: true }), 'deny', 'will-redirect, too');
  // A partition without the guard opens no file at all.
  const { fileVerdict } = require('../src-tauri/sidecar/electron-shim/areas/guest')._parts;
  assert.equal((await fileVerdict(electron.session.fromPartition('persist:no-guard'), a)).ok, false);
  g.close();
});

test('camera, dialogs, pop-ups and downloads', async () => {
  const g = await open('http://127.0.0.1:1/');
  assert.equal(await shell.question(g.id, { kind: 'media', host: '127.0.0.1', type: 2 }), false, 'the app grants no camera and no microphone');
  assert.equal(await shell.question(g.id, { kind: 'prompt', text: 'x' }), null);
  assert.equal(await shell.question(g.id, { kind: 'never heard of' }), null);
  shell.ev(g.id, 'popup', { url: 'http://127.0.0.1:1/two' });
  assert.equal((await saw(g.id, 'new-window')).p.url, 'http://127.0.0.1:1/two');
  let opened = null; g.setWindowOpenHandler(({ url }) => { opened = url; return { action: 'deny' }; });
  shell.ev(g.id, 'popup', { url: 'http://127.0.0.1:1/three' });
  for (let i = 0; i < 100 && !opened; i++) await wait(5);
  assert.equal(opened, 'http://127.0.0.1:1/three');
  const to = path.join(project, 'got.txt'); let end = null;
  electron.session.fromPartition('persist:autobot').once('will-download', (_e, item, wc) => { assert.equal(wc, g); assert.equal(item.getFilename(), 'passwd'); item.setSavePath(to); item.once('done', (_x, s) => { end = s; }); });
  const part = await shell.question(g.id, { kind: 'save', save: 5, url: 'http://127.0.0.1:1/f', name: '../../etc/passwd', size: 3, mime: 'text/plain' });
  assert.ok(part.startsWith(to) && part.endsWith('.part')); assert.ok(!fs.existsSync(to));
  fs.writeFileSync(part, 'abc'); shell.ev(g.id, 'saved', { save: 5, ok: true });
  for (let i = 0; i < 100 && !end; i++) await wait(5);
  assert.equal(end, 'completed'); assert.equal(fs.readFileSync(to, 'utf8'), 'abc'); assert.ok(!fs.existsSync(part));
  g.close();
});

test('electron/browser.js accepts a guest of the asking window only, and drives it', async () => {
  const b = require('../electron/browser');
  const g = await open('http://127.0.0.1:1/');
  await saw(g.id, 'did-stop-loading');
  const other = new electron.BrowserWindow({ width: 300, height: 200, webPreferences: { webviewTag: true, preload: path.join(ROOT, 'electron', 'preload.js') } });
  assert.equal(b.register(g.id, other.webContents), false, 'a guest of another window'); assert.equal(b.register(win.webContents.id, win.webContents), false, 'the window itself');
  assert.equal(b.register(g.id, win.webContents), true);
  assert.deepEqual(await b.loadURL('http://127.0.0.1:1/two'), { ok: true, url: 'http://127.0.0.1:1/two' });
  assert.deepEqual(await b.goBack(), { ok: true, url: 'http://127.0.0.1:1/' });
  assert.equal(b.getTitle(), 'One');
  SITES['http://off.invalid/'] = { fail: -1004 };
  assert.match((await b.loadURL('http://off.invalid/')).error, /could not be loaded \(ERR_CONNECTION_REFUSED\)/);
  await b.loadURL('http://127.0.0.1:1/');
  assert.deepEqual(await b.executeJS('document.title'), { ok: true, result: 'hello' });
  // Back within one page (its own history): nothing loads, and yet the tool comes back at once.
  shell.guests.get(g.id).past.push('x'); const s = { url: 'http://127.0.0.1:1/#b', title: 'One', loading: false, back: true, fwd: false };
  shell.ev(g.id, 'state', { k: 'back', own: false, s }); await wait(20);
  const back = b.goBack(); shell.ev(g.id, 'moved', { url: 'http://127.0.0.1:1/' });
  assert.equal((await back).ok, true);
  assert.deepEqual((await g.capturePage()).getSize(), { width: 2, height: 3 });
  b.unregister(g.id); g.close(); other.destroy();
});

test('executeJavaScript gives the value of the last statement, waits for promises and hands errors on', async () => {
  const g = await open('http://127.0.0.1:1/');
  await saw(g.id, 'did-stop-loading');
  const js = (c) => g.executeJavaScript(c);
  assert.equal(await js('1 + 1;'), 2);
  assert.equal(await js('const a = 20; const b = 22; a + b'), 42);
  assert.equal(await js('let s = 0; for (const x of [1,2,3]) { s += x; }\ns'), 6);
  assert.equal(await js('(async () => { await null; return "later"; })()'), 'later');
  assert.equal(await js('var p = Promise.resolve([1, undefined, NaN]); p').then((v) => v.length), 3);
  assert.deepEqual(await js('({ a: 1, m: new Map([[1, 2]]) })'), { a: 1, m: new Map([[1, 2]]) });
  assert.equal(await js('undefined'), undefined); assert.equal(await js('void 0'), undefined); assert.equal(await js('""'), '');
  assert.equal(await js('"a;b\\n}c"'), 'a;b\n}c');
  assert.equal(await js('if (true) { 5; }'), 5);
  await assert.rejects(js('nothing.here'), /nothing/); await assert.rejects(js('throw new Error("no")'), /no/); await assert.rejects(js('(() => { throw new TypeError("bad"); })()'), (e) => e.message === 'bad');
  await assert.rejects(js('this is no program'));
  await assert.rejects(js('window'), /could not be cloned/);
  g.close();
});

test('places: only the newest one waits, and a tag that goes takes its guest along', async () => {
  const g = await open('http://127.0.0.1:1/');
  await saw(g.id, 'did-stop-loading');
  for (let i = 1; i <= 50; i++) shell.send({ t: 'send', w: win._label, u: PAGE, c: '__akron:guest', a: codec.encode([{ op: 'place', id: g.id, no: i, shown: true, box: [i, 0, 10, 10], clip: [i, 0, 10, 10], vw: 900, holes: [] }]) });
  const last = await shell.until((m) => m.op === 'guest.place' && m.a.id === g.id && m.a.no === 50);
  assert.deepEqual(last.a.box, [50, 0, 10, 10]);
  const nos = shell.got.filter((m) => m.op === 'guest.place' && m.a.id === g.id).map((m) => m.a.no);
  assert.deepEqual(nos, [...nos].sort((x, y) => x - y)); assert.ok(nos.length < 50);
  shell.send({ t: 'send', w: win._label, u: 'https://evil.example/', c: '__akron:guest', a: codec.encode([{ op: 'detach', id: g.id }]) });
  await wait(30); assert.ok(!g.isDestroyed(), 'a foreign page cannot take it away');
  shell.send({ t: 'send', w: win._label, u: PAGE, c: '__akron:guest', a: codec.encode([{ op: 'detach', id: g.id }]) });
  await shell.until((m) => m.op === 'guest.destroy' && m.a.id === g.id);
});

test('cookies and failed requests', async () => {
  const ses = electron.session.fromPartition('persist:autobot');
  await ses.cookies.set({ url: 'https://shop.example/', name: 'a', value: 'b;c\r\nd', domain: '.shop.example', path: '/', secure: true, httpOnly: true, expirationDate: 2000000000, sameSite: 'lax' });
  const c = (await shell.until((m) => m.op === 'guest.cookie')).a;
  assert.equal(c.partition, 'persist:autobot'); assert.equal(c.header, 'a=bcd; Path=/; Domain=.shop.example; Expires=Wed, 18 May 2033 03:33:20 GMT; Secure; HttpOnly; SameSite=Lax');
  await ses.clearStorageData(); assert.equal((await shell.until((m) => m.op === 'guest.clear')).a.partition, 'persist:autobot');
  const g = await open('http://127.0.0.1:1/', 'persist:akron-live-preview');
  const seen = []; g.debugger.attach('1.3'); assert.throws(() => g.debugger.attach('1.3')); g.debugger.on('message', (_e, m, p) => seen.push([m, p.errorText || (p.response && p.response.status) || '']));
  await g.debugger.sendCommand('Network.enable');
  shell.ev(g.id, 'msg', { m: JSON.stringify({ k: 'net', url: 'http://127.0.0.1:1/api', method: 'POST', type: 'Fetch', status: 500 }), main: true });
  shell.ev(g.id, 'msg', { m: JSON.stringify({ k: 'net', url: 'http://127.0.0.1:1/x.png', type: 'Image', error: 'net::ERR_FAILED' }), main: true });
  for (let i = 0; i < 100 && seen.length < 5; i++) await wait(5);
  assert.deepEqual(seen, [['Network.requestWillBeSent', ''], ['Network.responseReceived', 500], ['Network.loadingFinished', ''], ['Network.requestWillBeSent', ''], ['Network.loadingFailed', 'net::ERR_FAILED']]);
  shell.ev(g.id, 'msg', { m: '{"k":"console","level":3,"text":"boom","src":"http://127.0.0.1:1/a.js","line":7}', main: true });
  assert.deepEqual({ ...(await saw(g.id, 'console-message')).p }, { level: 3, message: 'boom', line: 7, sourceId: 'http://127.0.0.1:1/a.js' });
  const plain = await open('http://127.0.0.1:1/'); assert.throws(() => plain.debugger.attach('1.3'), 'the browser pane has no debugger');
  plain.close(); g.close();
});

test('the page\'s script reports what the page logs and gives the page nothing', () => {
  const scripts = require('../src-tauri/sidecar/electron-shim/areas/guest/scripts');
  for (const s of [scripts.page('n', true), scripts.side('n'), scripts.ready(), scripts.find('a', true), scripts.findEnd(false)]) assert.doesNotThrow(() => new vm.Script(s));
  assert.ok(!/webkit|messageHandlers|autobot|__TAURI/.test(scripts.page('n', true)), 'the page\'s own world never sees the way to the app');
});

test('holes do not overlap', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src-tauri/bridge/webview-tag.js'), 'utf8');
  const box = { module: { exports: {} }, require: () => ({ ipcRenderer: { on() {}, send() {}, invoke() { return Promise.resolve(); } } }), Document: function Document() {}, HTMLElement: class {}, Map, Set, WeakMap, Object, setTimeout };
  box.Document.prototype.createElement = () => ({}); vm.runInNewContext(src, box);
  const { apart, cross, none } = box.module.exports._parts;
  const r = (x, y, w, h) => ({ x, y, r: x + w, b: y + h, q: 4 });
  const out = apart([r(0, 0, 50, 50), r(40, 40, 50, 50), r(10, 10, 5, 5), r(45, 0, 10, 100)]);
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) assert.ok(none(cross(out[i], out[j])), 'two holes share a place');
  const sum = out.reduce((a, p) => a + (p.r - p.x) * (p.b - p.y), 0);
  let want = 0; for (let x = 0; x < 100; x++) for (let y = 0; y < 100; y++) if ((x < 50 && y < 50) || (x >= 40 && x < 90 && y >= 40 && y < 90) || (x >= 45 && x < 55)) want++;
  assert.equal(sum, want);
});
