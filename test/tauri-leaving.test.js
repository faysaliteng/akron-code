require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Before a window of the Tauri build closes its page is asked, a question of the page really waits for its answer, and
// what the page kept last is there at the next start (src-tauri/bridge/leaving.js, questions.js and their other halves in
// src-tauri/sidecar/electron-shim). In the running app: scripts/tauri/first-steps.js, `project` and `chats`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
process.env.AKRON_APP_ROOT = ROOT;
const SIDE = path.join(ROOT, 'src-tauri', 'sidecar');
const PAGE = path.join(ROOT, 'dist', 'index.html');
const turn = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const page = require('../src-tauri/bridge/leaving');
const questions = require('../src-tauri/bridge/questions');

/** A page as far as these scripts know one. `stores` outlive it, as a real one's storage does. */
function madePage({ local = new Map(), session = new Map(), last } = {}) {
  class Storage {
    getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
    setItem(k, v) { this.m.set(String(k), String(v)); }
    removeItem(k) { this.m.delete(k); }
    clear() { this.m.clear(); }
    key(i) { return [...this.m.keys()][i]; }
    get length() { return this.m.size; }
  }
  const store = (m) => Object.assign(new Storage(), { m });
  const on = []; const sent = [];
  const win = {
    Storage, localStorage: store(local), sessionStorage: store(session),
    addEventListener: (n, f) => on.push(f), dispatchEvent: (e) => { for (const f of on) f(e); return !e.defaultPrevented; },
    document: { createEvent: (kind) => ({ kind, defaultPrevented: false, returnValue: '', initEvent(n, b, c) { this.type = n; this.cancelable = c; }, preventDefault() { if (this.cancelable) this.defaultPrevented = true; } }) },
  };
  if (last) win.__AKRON_LAST = last;
  const ipc = { open: new Set(), send: (...a) => sent.push(a) };
  return { win, ipc, sent, local, session };
}

test('the page is asked as Chromium asks it, and tells what it kept last', async () => {
  let now = 1000000; const p = madePage(); page.install(p.win, p.ipc, { now: () => now });
  p.win.localStorage.setItem('old', '1'); now += 130000; p.win.localStorage.setItem('chat', 'question and answer'); p.win.localStorage.removeItem('gone'); p.win.sessionStorage.setItem('other', 'x');
  assert.deepEqual(await p.win.__akronLeaving(), { stop: false, last: [['chat', 'question and answer', now], ['gone', null, now]] });
  let dirty = true; const kinds = [];
  p.win.addEventListener('beforeunload', (e) => { kinds.push(`${e.kind} ${e.type}`); if (dirty) { e.preventDefault(); e.returnValue = ''; } });
  assert.deepEqual(await p.win.__akronLeaving(), { stop: true }); assert.equal(p.win.__akronReloadAt, undefined);
  assert.deepEqual(await p.win.__akronLeaving(true), { stop: true }); assert.equal(p.win.__akronReloadAt, now, 'the editor then says "reloading"');
  dirty = false; assert.equal((await p.win.__akronLeaving()).stop, false); assert.equal(kinds[0], 'BeforeUnloadEvent beforeunload');
  assert.ok(!Object.keys(p.win).includes('__akronLeaving'));
});

test('what the handlers send on the way out has arrived before the window goes', async () => {
  const p = madePage(); page.install(p.win, p.ipc); let done; let arrived = false;
  p.ipc.open.add(new Promise(() => {})); // something that runs for hours is not waited for
  p.win.addEventListener('beforeunload', () => { p.ipc.open.add(new Promise((r) => { done = () => { arrived = true; r(); }; })); });
  const said = p.win.__akronLeaving(); await turn(); setTimeout(() => done(), 20);
  assert.equal((await said).stop, false); assert.ok(arrived);
});

test('the bridge knows what is not answered yet', async () => {
  const before = global.window; let answer;
  global.window = { __TAURI_INTERNALS__: { invoke: () => new Promise((r) => { answer = r; }) } };
  try {
    delete require.cache[require.resolve('../src-tauri/bridge/renderer-electron')]; const { ipcRenderer } = require('../src-tauri/bridge/renderer-electron'); const codec = require('../src-tauri/bridge/codec');
    const p = ipcRenderer.invoke('a:b', 1); assert.equal(ipcRenderer.open.size, 1); answer(codec.encode(7)); assert.equal(await p, 7); await turn(); assert.equal(ipcRenderer.open.size, 0);
    ipcRenderer.send('a:c'); assert.equal(ipcRenderer.open.size, 1); answer(null); await turn(); assert.equal(ipcRenderer.open.size, 0);
  } finally { global.window = before; }
});

test('the next start puts it back once: not again after a reload, and not after everything was deleted', () => {
  const last = { id: 'a-1', items: [['chat', 'new'], ['gone', null]] };
  const p = madePage({ local: new Map([['chat', 'old'], ['gone', 'x'], ['stays', 'y']]), last }); page.install(p.win, p.ipc);
  assert.equal(p.local.get('chat'), 'new'); assert.ok(!p.local.has('gone')); assert.equal(p.local.get('stays'), 'y'); assert.equal(p.win.__AKRON_LAST, undefined);
  assert.deepEqual(p.sent, [['akron-shell:last-taken', { id: 'a-1', set: 2 }]]);
  p.win.localStorage.setItem('chat', 'newer');
  const again = madePage({ local: p.local, session: p.session, last }); page.install(again.win, again.ipc); assert.equal(p.local.get('chat'), 'newer'); assert.equal(again.sent.length, 0);
  again.win.localStorage.clear(); const third = madePage({ local: p.local, last }); page.install(third.win, third.ipc); assert.ok(!p.local.has('chat'), 'what was deleted came back');
  p.local.clear(); const fourth = madePage({ local: p.local, session: p.session, last }); page.install(fourth.win, fourth.ipc); assert.ok(!p.local.has('chat'), 'deleted from outside, it came back');
});

test('window.close() goes to the back end', () => { const p = madePage(); page.install(p.win, p.ipc); p.win.close(); assert.deepEqual(p.sent, [['akron-shell:close-window']]); });

test('confirm and alert wait for the answer, whatever is put in their place later; no answer is a no', () => {
  for (const [platform, base] of [['darwin', 'akronask://localhost/'], ['linux', 'akronask://localhost/'], ['win32', 'http://akronask.localhost/']]) {
    const asked = []; let answer = 'yes'; let status = 200; let breaks = false;
    const win = { XMLHttpRequest: class { open(m, url, later) { asked.push({ m, url, later }); } send() { if (breaks) throw new Error('no way'); this.status = status; this.responseText = answer; } } };
    questions.install(win, platform); const plugin = async () => true; win.confirm = plugin; win.alert = plugin;
    assert.equal(win.confirm('Delete "a & b"?\n\nFor good.'), true); assert.equal(asked[0].later, false, 'the page has to wait');
    const u = new URL(asked[0].url); assert.ok(asked[0].url.startsWith(`${base}confirm?`)); assert.equal(u.searchParams.get('t'), 'Delete "a & b"?\n\nFor good.');
    answer = 'no'; assert.equal(win.confirm('x'), false); answer = ''; assert.equal(win.confirm('x'), false); answer = 'yes'; status = 500; assert.equal(win.confirm('x'), false);
    assert.equal(win.alert('done'), undefined); assert.match(asked.at(-1).url, /\/alert\?/); assert.equal(new Set(asked.map((a) => a.url)).size, asked.length, 'no answer may come out of a cache');
    const warn = console.warn; console.warn = () => {}; try { breaks = true; assert.equal(win.confirm('x'), false); assert.equal(win.alert('x'), undefined); } finally { console.warn = warn; }
  }
});

/** The stand-in `electron` with a shell that writes down what it is asked and pages that answer as `say` tells. */
function load(t, { say = () => ({ stop: false, last: [] }), box = () => ({ response: 0 }) } = {}) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(SIDE)) delete require.cache[k];
  const data = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-last-'))); t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const channel = require(path.join(SIDE, 'channel')); const asked = [];
  channel.host = async (op, a) => {
    asked.push({ op, ...(a || {}) });
    if (op === 'window.create') return { no: 1, visible: true, x: 0, y: 0, width: 900, height: 700 };
    if (op === 'dialog.message') return box(a);
    return null;
  };
  channel.hostQuiet = (op, a) => { channel.host(op, a); }; const wrote = []; channel.write = (m) => { wrote.push(m); };
  const area = channel.area; channel.area = (name) => { const a = area(name); a.call = (op, x) => channel.host(`${name}.${op}`, x); a.quiet = (op, x) => { a.call(op, x); }; return a; };
  const electron = require(path.join(SIDE, 'electron-shim')); const { app, BrowserWindow } = electron;
  app.getPath = () => data; const left = []; app.exit = () => { left.push(1); };
  require(path.join(SIDE, 'electron-shim', 'areas', 'window')).install(electron, {}, process.platform);
  const scripts = [];
  const open = async () => {
    const w = new BrowserWindow({ width: 900, height: 700, webPreferences: { preload: path.join(ROOT, 'electron', 'preload.js') } }); w.loadFile(PAGE); await turn();
    w._onPage({ e: 'started', u: 'tauri://localhost/index.html' }); w._onPage({ e: 'finished', u: 'tauri://localhost/index.html' });
    w.webContents.executeJavaScript = async (code) => { scripts.push(code); return say(w, code); }; return w;
  };
  return { electron, app, BrowserWindow, channel, asked, data, left, open, scripts, file: path.join(data, 'page-last.json'), leaving: require(path.join(SIDE, 'electron-shim', 'leaving')) };
}

test('a page that holds its window back keeps it, and the app with it', async (t) => {
  let dirty = true; const e = load(t, { say: () => (dirty ? { stop: true } : { stop: false, last: [['k', 'v', Date.now()]] }) }); const w = await e.open(); const other = await e.open();
  w.close(); w.close(); await turn(); assert.ok(!w.isDestroyed(), 'the unsaved file went without a question'); assert.equal(e.scripts.length, 1, 'asked once');
  e.app.quit(); e.app.quit(); await turn(); assert.ok(!w.isDestroyed() && !other.isDestroyed()); assert.equal(e.left.length, 0);
  w.webContents.reload(); await turn(); assert.match(e.scripts.at(-1), /__akronLeaving\(true\)/); assert.ok(!e.asked.some((a) => a.m === 'reload'), 'and it is not loaded anew');
  dirty = false; w.webContents.reload(); await turn(); assert.ok(e.asked.some((a) => a.m === 'reload'));
  let ended = 0; e.app.on('will-quit', () => { ended++; }); e.app.quit(); await turn(); assert.ok(w.isDestroyed() && other.isDestroyed()); assert.equal(ended, 1); assert.equal(e.left.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(e.file, 'utf8')).items, [['k', 'v']]);
});

test('will-prevent-unload can let it go all the same, destroy() asks nobody, a page that hangs is let go', async (t) => {
  const e = load(t, { say: () => ({ stop: true }) }); const w = await e.open(); w.webContents.on('will-prevent-unload', (ev) => ev.preventDefault()); w.close(); await turn(); assert.ok(w.isDestroyed());
  const d = await e.open(); d.destroy(); assert.ok(d.isDestroyed()); assert.equal(e.scripts.length, 1);
  const h = await e.open(); h.webContents.executeJavaScript = () => new Promise(() => {}); const warn = console.warn; console.warn = () => {};
  try { assert.equal(await e.leaving.ask(h, { limit: 30 }), true); } finally { console.warn = warn; }
  h._silent = true; assert.equal(e.leaving.ask(h), true, 'known to hang: at once'); h._silent = false; h._onPage({ e: 'gone' }); assert.equal(e.leaving.ask(h), true, 'its process is gone');
});

test('the last writes go to the next start: the newest of all windows, and none is lost when no page took them', async (t) => {
  const now = Date.now(); let says = [];
  const e = load(t, { say: () => ({ stop: false, last: says.shift() }) }); const a = await e.open(); const b = await e.open();
  says = [[['k', 'newest', now - 5], ['old', 'x', now - 130000]], [['k', 'older', now - 50], ['only b', null, now]]];
  a.close(); await turn(); b.close(); await turn(); e.app.quit(); await turn();
  const first = JSON.parse(fs.readFileSync(e.file, 'utf8')); assert.deepEqual(first.items, [['k', 'newest'], ['only b', null]]); if (process.platform !== 'win32') assert.equal(fs.statSync(e.file).mode & 0o777, 0o600);
  // The next start hands it to its first window alone; its page never gets that far, and the start after it still has everything.
  const { app, ipcMain } = e.electron; const fresh = () => { const f = path.join(SIDE, 'electron-shim', 'leaving.js'); delete require.cache[f]; return require(f); };
  let l = fresh(); assert.deepEqual(l.take({ app, ipcMain }), first); assert.equal(l.take({ app, ipcMain }), undefined);
  const w = { _created: true, _preload: 'main', _label: 'w9', webContents: { _url: 'x', executeJavaScript: async () => ({ stop: false, last: [['new', '1', Date.now()]] }) } }; await l.ask(w); l.write(app);
  const second = JSON.parse(fs.readFileSync(e.file, 'utf8')); assert.deepEqual(second.items, [['new', '1'], ['k', 'newest'], ['only b', null]]);
  l = fresh(); assert.equal(l.take({ app, ipcMain }).id, second.id); ipcMain.emit('akron-shell:last-taken', {}, { id: 'another' }); l.write(app); assert.ok(fs.existsSync(e.file)); const third = JSON.parse(fs.readFileSync(e.file, 'utf8')).id;
  l = fresh(); l.take({ app, ipcMain }); ipcMain.emit('akron-shell:last-taken', {}, { id: third }); l.write(app); assert.ok(!fs.existsSync(e.file), 'used up');
});

test('the shell shows a question of the page in the box of the app, and the answer goes back', async (t) => {
  let response = 1; let during; const e = load(t, { box: (a) => { during = e.leaving.ask(w); return { response, a }; } }); const w = await e.open();
  const ask = async (label, url) => { e.channel.area('window').emit('question', { id: 5, label, url }); await turn(); return e.asked.filter((a) => a.op === 'window.answer').at(-1); };
  const url = (kind, text) => `akronask://localhost/${kind}?n=1&t=${encodeURIComponent(text)}`;
  let r = await ask(w._label, url('confirm', 'Delete it?\n\nFor good.')); assert.equal(r.body, 'yes'); assert.equal(r.open, true);
  const box = e.asked.find((a) => a.op === 'dialog.message'); assert.ok(JSON.stringify(box).includes('Delete it?') && JSON.stringify(box).includes('For good.')); assert.equal(await during, false, 'meanwhile its window does not close');
  response = 0; r = await ask(w._label, url('confirm', 'Sure?')); assert.equal(r.body, 'no');
  response = 1; const n = e.asked.filter((a) => a.op === 'dialog.message').length; r = await ask('nobody', url('confirm', 'Sure?')); assert.equal(r.body, ''); r = await ask(w._label, url('other', 'Sure?')); assert.equal(r.body, '');
  assert.equal(e.asked.filter((a) => a.op === 'dialog.message').length, n, 'only the app\'s own windows ask'); assert.ok(!w._questions);
});
