'use strict';
// The browser pane: pages of other sites inside a window, each a child WebView under the place of its <webview> tag.
// Rust side: src-tauri/src/ops/guest.rs; the tag itself: src-tauri/bridge/webview-tag.js. `parity` overrides ../gaps.js
// for what this file really does.
//
// The back end sees a guest as Electron shows it: a webContents of the type 'webview' with a host, so the checks of
// electron/browser.js and electron/window-security.js hold unchanged. Every rule is asked here before a page loads:
// will-attach-webview, will-navigate, will-redirect, the partition's file: guard and its permission handlers.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { fileURLToPath } = require('url');
const area = require('../../channel').area('guest');
const codec = require('../../../bridge/codec');
const scripts = require('./guest/scripts');
const bw = require('../browser-window');

const app = (f) => require(path.join(__dirname, '../../../..', 'electron', f)); // the app's own back end
const PREVIEW = 'persist:akron-live-preview'; // its pages report failed requests (electron/ide/preview-net.js)
const guests = new Map(); // id -> the guest as the back end holds it
let electron = null;

// ---- partitions: what the app sets on a session has to hold for the guests in it
const kept = new WeakMap(); // session -> { partition, file, request }
function cookieLine(c) {
  const clean = (s) => String(s == null ? '' : s).replace(/[;\r\n\0]/g, '');
  const p = [`${clean(c.name).replace(/=/g, '')}=${clean(c.value)}`, `Path=${clean(c.path) || '/'}`];
  if (c.domain) p.push(`Domain=${clean(c.domain)}`);
  if (c.expirationDate) p.push(`Expires=${new Date(Number(c.expirationDate) * 1000).toUTCString()}`);
  if (c.secure) p.push('Secure');
  if (c.httpOnly) p.push('HttpOnly');
  const site = { no_restriction: 'None', lax: 'Lax', strict: 'Strict' }[c.sameSite];
  if (site) p.push(`SameSite=${site}`);
  return p.join('; ');
}
/** The same for WebView2, which takes a cookie in parts (Network.setCookie). */
function cookieFields(c) {
  const f = { name: String(c.name || ''), value: String(c.value || ''), path: c.path || '/', secure: Boolean(c.secure), httpOnly: Boolean(c.httpOnly) };
  if (c.domain) f.domain = String(c.domain);
  if (c.expirationDate) f.expires = Number(c.expirationDate);
  const site = { no_restriction: 'None', lax: 'Lax', strict: 'Strict' }[c.sameSite];
  if (site) f.sameSite = site;
  return f;
}
/** One cookie of a store as Electron gives it. */
function cookieFound(c) {
  const until = Number(c.expirationDate !== undefined && c.expirationDate !== null ? c.expirationDate : c.session === false ? c.expires : 0);
  const site = { none: 'no_restriction', lax: 'lax', strict: 'strict' }[String(c.sameSite || '').toLowerCase()] || 'unspecified';
  const out = { name: String(c.name || ''), value: String(c.value || ''), domain: String(c.domain || ''), hostOnly: !String(c.domain || '').startsWith('.'), path: String(c.path || '/'), secure: Boolean(c.secure), httpOnly: Boolean(c.httpOnly), session: !(until > 0), sameSite: site };
  if (until > 0) out.expirationDate = until;
  return out;
}
/** Whether a cookie is meant by the words of cookies.get(); without words, every one is. */
function cookieMeant(c, f = {}) {
  const bare = (d) => String(d || '').toLowerCase().replace(/^\./, ''); const below = (host, d) => host === d || host.endsWith(`.${d}`);
  if (f.url) {
    let u; try { u = new URL(String(f.url)); } catch (_) { return false; }
    const host = u.hostname.toLowerCase(); const p = c.path.endsWith('/') ? c.path : `${c.path}/`;
    if (c.hostOnly ? host !== bare(c.domain) : !below(host, bare(c.domain))) return false;
    if (u.pathname !== c.path && !u.pathname.startsWith(p)) return false;
    if (c.secure && !/^(https|wss):$/.test(u.protocol)) return false;
  }
  if (f.domain && !below(bare(c.domain), bare(f.domain))) return false;
  return (!f.name || c.name === f.name) && (!f.path || c.path === f.path) && ['secure', 'session', 'httpOnly'].every((k) => typeof f[k] !== 'boolean' || c[k] === f[k]);
}
let stores = 0;
/** A question to the store of a partition. WebView2 reaches one only through a page in it: without any, an empty one is made for it. */
async function ofStore(op, a) {
  try { return await area.call(op, a); } catch (e) {
    const win = electron.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
    if (!/open the browser pane first/.test(e.message) || !win) throw e;
    const id = 900000000 + (stores += 1); // no guest gets so far
    await area.call('create', { id, label: win._label, partition: a.partition, agent: agent(), page: '', side: '', ready: '' });
    try { return await area.call(op, a); } finally { area.call('destroy', { id }).catch(() => {}); }
  }
}
function adopt(ses, partition) {
  if (!partition || kept.has(ses)) return ses;
  const own = { partition, file: null, request: null };
  kept.set(ses, own);
  const { protocol } = ses; const handle = protocol.handle;
  protocol.handle = (scheme, fn) => { if (scheme === 'file') own.file = fn; return handle(scheme, fn); };
  const unhandle = protocol.unhandle;
  protocol.unhandle = (scheme) => { if (scheme === 'file') own.file = null; return unhandle(scheme); };
  ses.setPermissionRequestHandler = (fn) => { own.request = typeof fn === 'function' ? fn : null; };
  ses.setPermissionCheckHandler = (fn) => { own.check = typeof fn === 'function' ? fn : null; };
  ses.cookies.set = (c) => ofStore('cookie', { partition, url: String(c.url), header: cookieLine(c), cookie: cookieFields(c) }).then(() => undefined);
  ses.cookies.get = (f = {}) => ofStore('cookies', { partition, url: String((f && f.url) || '') }).then((all) => (all || []).map(cookieFound).filter((c) => cookieMeant(c, f || {})));
  ses.cookies.remove = async (url, name) => { for (const c of await ses.cookies.get({ url: String(url), name: String(name) })) await ofStore('uncookie', { partition, url: `http${c.secure ? 's' : ''}://${c.domain.replace(/^\./, '')}${c.path}`, name: c.name, domain: c.domain, path: c.path }); };
  ses.clearStorageData = () => area.call('clear', { partition, what: 'all' }).then(() => undefined);
  ses.clearCache = () => area.call('clear', { partition, what: 'cache' }).then(() => undefined);
  return ses;
}
/** Electron grants what nobody decides; a page of another site gets nothing here unless the app says so. */
function allowed(g, permission, details) {
  const own = kept.get(g.session);
  return new Promise((resolve) => {
    if (!own || !own.request) { resolve(false); return; }
    try { own.request(g._self, permission, (v) => resolve(v === true), { requestingUrl: g._url, isMainFrame: true, ...details }); } catch (_) { resolve(false); }
  });
}

// ---- file: addresses
const MAY_READ = Symbol('may read');
/** Asks the partition's own guard (window-security.js). Whatever is not a plain yes is a no. */
async function fileVerdict(ses, url) {
  const own = kept.get(ses);
  if (!own || !own.file) return { ok: false, text: 'Akron Code cannot open this file here.' };
  try {
    const r = await own.file({ url, method: 'GET', headers: new Headers() });
    if (r && r[MAY_READ] === url) return { ok: true };
    return { ok: false, text: r && r.status >= 400 ? await r.text() : 'Akron Code cannot open this file.' };
  } catch (_) { return { ok: false, text: 'Akron Code could not check this file.' }; }
}
/** What a local page may load beside itself: its project, else its folder. Never the whole home folder or a whole disk. */
function readFolder(file) {
  const dir = path.dirname(file);
  const b = app('browser.js');
  const project = b._nearestProjectRoot(dir);
  if (project) return project;
  const home = path.resolve(require('os').homedir());
  const wide = path.dirname(dir) === dir || !path.relative(dir, home) || !path.relative(dir, home).startsWith('..');
  return wide ? file : dir;
}

// ---- how WebKit's errors are called in Chromium, which is what the app knows
const CODES = {
  'NSURLErrorDomain:-999': [-3, 'ERR_ABORTED'], 'WebKitErrorDomain:102': [-3, 'ERR_ABORTED'], 'WebKitErrorDomain:204': [-3, 'ERR_ABORTED'],
  'NSURLErrorDomain:-1003': [-105, 'ERR_NAME_NOT_RESOLVED'], 'NSURLErrorDomain:-1006': [-105, 'ERR_NAME_NOT_RESOLVED'],
  'NSURLErrorDomain:-1004': [-102, 'ERR_CONNECTION_REFUSED'], 'NSURLErrorDomain:-1001': [-118, 'ERR_CONNECTION_TIMED_OUT'],
  'NSURLErrorDomain:-1009': [-106, 'ERR_INTERNET_DISCONNECTED'], 'NSURLErrorDomain:-1005': [-101, 'ERR_CONNECTION_RESET'],
  'NSURLErrorDomain:-1007': [-310, 'ERR_TOO_MANY_REDIRECTS'], 'NSURLErrorDomain:-1000': [-300, 'ERR_INVALID_URL'],
  'NSURLErrorDomain:-1002': [-302, 'ERR_UNKNOWN_URL_SCHEME'], 'WebKitErrorDomain:101': [-302, 'ERR_UNKNOWN_URL_SCHEME'],
  'NSURLErrorDomain:-1011': [-320, 'ERR_INVALID_RESPONSE'], 'NSURLErrorDomain:-1100': [-6, 'ERR_FILE_NOT_FOUND'], 'NSURLErrorDomain:-1102': [-10, 'ERR_ACCESS_DENIED'],
  'NSURLErrorDomain:-1200': [-107, 'ERR_SSL_PROTOCOL_ERROR'], 'NSURLErrorDomain:-1201': [-201, 'ERR_CERT_DATE_INVALID'], 'NSURLErrorDomain:-1204': [-201, 'ERR_CERT_DATE_INVALID'],
  'NSURLErrorDomain:-1202': [-202, 'ERR_CERT_AUTHORITY_INVALID'], 'NSURLErrorDomain:-1203': [-202, 'ERR_CERT_AUTHORITY_INVALID'],
  'NSURLErrorDomain:-1022': [-20, 'ERR_BLOCKED_BY_CLIENT'], 'WebKitErrorDomain:103': [-20, 'ERR_BLOCKED_BY_CLIENT'], 'WebKitErrorDomain:104': [-20, 'ERR_BLOCKED_BY_CLIENT'],
};
const failure = (domain, code) => CODES[`${domain}:${code}`] || [-2, 'ERR_FAILED'];
function loadError([errno, code], url) {
  return Object.assign(new Error(`${code} (${errno}) loading '${String(url).slice(0, 2048)}'`), { errno, code, url: String(url) });
}
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ownPage = (text) => `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'">${text ? `<pre style="white-space:pre-wrap">${escapeHtml(text)}</pre>` : ''}`;

/** The part of the debugger protocol that electron/ide/preview-net.js uses: failed requests, told by the page's own script. */
class NetWatch extends EventEmitter {
  constructor() { super(); this._on = false; this._net = false; this._no = 0; }
  attach() {
    if (this._on) throw new Error('Debugger is already attached to the target');
    this._on = true;
  }
  isAttached() { return this._on; }
  detach() { if (!this._on) return; this._on = false; this._net = false; this.emit('detach', bw.preventable(), 'target closed'); }
  sendCommand(m) {
    if (!this._on) return Promise.reject(new Error('No target available'));
    if (m === 'Network.enable' || m === 'Network.disable') { this._net = m === 'Network.enable'; return Promise.resolve({}); }
    return Promise.reject(new Error(`'${m}' needs Chromium; the Rust version only watches failed requests`));
  }
  tell(n) {
    if (!this._on || !this._net) return;
    const requestId = `akron-${++this._no}`; const type = n.type || 'Other';
    const say = (m, p) => this.emit('message', bw.preventable(), m, p, '');
    say('Network.requestWillBeSent', { requestId, type, request: { url: n.url, method: n.method || 'GET' } });
    if (n.status) { say('Network.responseReceived', { requestId, type, response: { url: n.url, status: n.status, statusText: n.statusText || '' } }); say('Network.loadingFinished', { requestId }); }
    else say('Network.loadingFailed', { requestId, type, errorText: n.error || 'net::ERR_FAILED', canceled: n.error === 'net::ERR_ABORTED' });
  }
}

class DownloadItem extends EventEmitter {
  constructor(g, v) { super(); this._g = g; this._v = v; this._path = ''; this._state = 'progressing'; this._start = Date.now() / 1000; }
  getURL() { return this._v.url; } getURLChain() { return [this._v.url]; } getFilename() { return this._v.name; } getMimeType() { return this._v.mime || ''; }
  getTotalBytes() { return Math.max(0, this._v.size || 0); }
  getReceivedBytes() { try { return fs.statSync(this._part || this._path).size; } catch (_) { return 0; } }
  setSavePath(p) { this._path = String(p); } getSavePath() { return this._path; }
  setSaveDialogOptions(o) { this._dialog = o; } getSaveDialogOptions() { return this._dialog || {}; }
  getState() { return this._state; } isPaused() { return false; } canResume() { return false; } pause() {} resume() {}
  getStartTime() { return this._start; } hasUserGesture() { return true; } getContentDisposition() { return ''; } getETag() { return ''; } getLastModifiedTime() { return ''; }
  cancel() { if (this._state === 'progressing') { this._state = 'cancelled'; area.quiet('stopSave', { save: this._v.save }); } }
  _end(state) { if (this._state === 'progressing') this._state = state; this.emit('done', bw.preventable(), this._state); }
}
/** A name that a server chose: only the last part, nothing hidden, nothing the system would read as something else. */
function safeName(n) {
  const s = String(n || '').split(/[\\/]/).pop().replace(/[:*?"<>|\0-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 180);
  return s || 'download';
}

class GuestContents extends bw.WebContents {
  constructor(host, partition) {
    super(host._win);
    this.hostWebContents = host;
    this.session = electron.session.fromPartition(partition);
    this._st = { back: false, fwd: false };
    this._title = '';
    this._focused = false;
    this._evals = new Map();
    this._saves = new Map();
    this._seq = 0;
    this._q = Promise.resolve();
    this._coming = null; // the promise of the last loadURL
    this._no = 0; // its number: the end of an older load may still be on its way when the next begins
    this._failed = '';
    this._code = 0;
    if (partition === PREVIEW) this.debugger = new NetWatch();
    this.navigationHistory = {
      canGoBack: () => this.canGoBack(), canGoForward: () => this.canGoForward(), goBack: () => this.goBack(), goForward: () => this.goForward(),
      canGoToOffset: (n) => (n < 0 ? this.canGoBack() : this.canGoForward()), goToOffset: (n) => (n < 0 ? this.goBack() : this.goForward()), clear() {}, getActiveIndex: () => 0, length: () => 1,
    };
  }
  // ---- to the shell, in order
  _do(op, a) {
    const p = this._q.then(() => (this._destroyed ? null : area.call(op, { id: this.id, ...a })));
    this._q = p.catch(() => {});
    return p;
  }
  _quiet(op, a) { this._do(op, a).catch((e) => { if (!this._destroyed) console.warn(`[tauri-bridge] guest.${op}:`, e.message); }); }
  /** Where the tag is. While one place is on its way only the newest of the later ones is kept. */
  _place(m) {
    const waits = this._next !== undefined && this._next !== null;
    this._next = { no: m.no, shown: m.shown === true, box: m.box, clip: m.clip, vw: m.vw, through: m.through === true, holes: Array.isArray(m.holes) ? m.holes.slice(0, 400) : [] };
    if (waits) return;
    const p = this._q.then(() => { const a = this._next; this._next = null; return this._destroyed ? null : area.call('place', { id: this.id, ...a }); });
    this._q = p.catch((e) => { if (!this._destroyed) console.warn('[tauri-bridge] guest.place:', e.message); });
  }
  /** To the tag in the host's page: an event with its fields, and what the tag answers at once from then on. */
  _tag(e, p) {
    if (this._destroyed || this.hostWebContents.isDestroyed()) return;
    this.hostWebContents.send('__akron:guest', { id: this.id, e, p: p || {}, s: this._mirror() });
  }
  _mirror() { return { url: this._url, title: this.getTitle(), back: this._st.back, fwd: this._st.fwd, loading: this._loading, dev: this._devtools }; }

  // ---- what Electron's webContents of a guest is and does
  getType() { return 'webview'; }
  send() {} postMessage() {} sendToFrame() {} // a guest has no bridge: nothing of the app is ever told to it
  getTitle() { return this._title || this._url; }
  isFocused() { return this._focused; }
  isCrashed() { return Boolean(this._crashed); }
  canGoBack() { return this._st.back; }
  canGoForward() { return this._st.fwd; }
  goBack() { if (this._st.back) { this._hop = true; this._quiet('move', { to: 'back' }); } }
  goForward() { if (this._st.fwd) { this._hop = true; this._quiet('move', { to: 'forward' }); } }
  reload() { if (this._failed) this._open(this._failed).catch(() => {}); else this._quiet('move', { to: 'reload' }); }
  reloadIgnoringCache() { if (this._failed) this.reload(); else this._quiet('move', { to: 'fresh' }); }
  stop() { this._quiet('move', { to: 'stop' }); }
  close() { drop(this); }
  destroy() { drop(this); }
  focus() { this._quiet('focus'); }
  getUserAgent() { return agent(); }
  setZoomFactor(f) { this._zoom = Number(f) || 1; this._quiet('zoom', { f: this._zoom }); }
  print() {}
  _edit(what) { this._quiet('edit', { do: what }); }
  delete() { this._run('document.execCommand("delete")').catch(() => {}); }

  loadURL(u) {
    let url;
    try { url = new URL(String(u)).href; } catch (_) { return Promise.reject(loadError([-300, 'ERR_INVALID_URL'], u)); }
    if (!/^(https?|file|about|data|blob):/i.test(url)) return Promise.reject(loadError([-302, 'ERR_UNKNOWN_URL_SCHEME'], url));
    return this._open(url);
  }
  loadFile(f) { return this.loadURL(require('url').pathToFileURL(path.resolve(String(f))).href); }
  _open(url) {
    if (this._destroyed) return Promise.reject(new Error('Object has been destroyed'));
    if (this._coming) { const c = this._coming; this._coming = null; c.reject(loadError([-3, 'ERR_ABORTED'], c.url)); }
    this._failed = ''; this._crashed = false; this._code = 0; this._no += 1;
    this._setUrl(url);
    this._setLoading(true);
    const p = new Promise((resolve, reject) => { this._coming = { resolve, reject, url }; });
    p.catch(() => {}); // who does not wait for it is told by the events
    const gone = (e) => { if (this._coming && this._coming.url === url) this._fail([-300, String(e.message).startsWith('ERR_') ? e.message : 'ERR_FAILED'], url, true); };
    if (/^file:/i.test(url)) this._openFile(url).catch(gone);
    else this._do('load', { url, no: this._no }).catch(gone);
    return p;
  }
  async _openFile(url) {
    const v = await fileVerdict(this.session, url);
    if (this._destroyed || !this._coming || this._coming.url !== url) return;
    if (!v.ok) { this._refuse(url, v.text); return; }
    await this._do('load', { url, no: this._no, read: readFolder(fileURLToPath(url)) });
  }
  /** As in Electron: the guard's words stand on the page, and the load counts as done. */
  _refuse(url, text) {
    this._setUrl(url); this._title = '';
    this._quiet('show', { url, html: ownPage(text) });
    this._code = 403;
    this._navigated(url);
    this._domReady();
    this._finished();
    this._setLoading(false);
  }

  executeJavaScript(code) {
    if (this._destroyed) return Promise.reject(new Error('Object has been destroyed'));
    if (!this._loading) return this._run(code);
    return new Promise((resolve, reject) => { // Electron waits for the page, too
      const go = () => { this.removeListener('did-stop-loading', go); this.removeListener('destroyed', go); this._run(code).then(resolve, reject); };
      this.on('did-stop-loading', go); this.on('destroyed', go);
    });
  }
  async _run(code, world) {
    const s = scripts.shape(code);
    if (s.raw !== undefined) {
      const v = await this._eval(s.raw, { raw: true, world });
      if (s.value === undefined) return v ? JSON.parse(v)[0] : undefined;
    }
    const out = String(await this._eval(s.value, { world }) || '');
    if (!out) return undefined;
    const text = JSON.parse(out)[0]; // WebKit's answer is a text; the page's value is written in it
    const thrown = text.startsWith('!');
    const [v] = codec.decode(thrown ? text.slice(1) : text);
    if (thrown) throw v;
    return v;
  }
  _eval(code, o) {
    if (this._destroyed) return Promise.reject(new Error('Object has been destroyed'));
    const n = ++this._seq;
    return new Promise((resolve, reject) => {
      this._evals.set(n, { resolve, reject });
      this._do('eval', { n, code, raw: Boolean(o.raw), world: o.world || 'page' }).catch((e) => { if (this._evals.delete(n)) reject(e); });
    });
  }

  async capturePage(r) {
    await this._q;
    const rect = r && r.width > 0 && r.height > 0 ? [r.x || 0, r.y || 0, r.width, r.height] : undefined;
    const p = await area.call('picture', { id: this.id, rect });
    return electron.nativeImage.createFromBuffer(Buffer.from(p.data, 'base64'));
  }
  /** Only the size of the page is changed: enough for the picture of a whole page. No phone is played. */
  enableDeviceEmulation(o) { const v = (o && o.viewSize) || {}; if (v.width && v.height) this._quiet('stretch', { w: v.width, h: v.height }); }
  disableDeviceEmulation() { this._quiet('stretch', { w: 0, h: 0 }); }

  findInPage(text, o = {}) {
    const requestId = ++this._seq;
    this._run(scripts.find(text, o.findNext === true || this._sought !== text, o.forward !== false), 'side').then((r) => {
      const result = { requestId, finalUpdate: true, ...r };
      this.emit('found-in-page', bw.preventable(), result);
      this._tag('found-in-page', { result });
    }, () => {});
    this._sought = text;
    return requestId;
  }
  stopFindInPage(action) { this._sought = null; this._run(scripts.findEnd(action === 'keepSelection' || action === 'activateSelection'), 'side').catch(() => {}); }

  openDevTools() {
    this._do('devtools', { open: true }).then(() => {
      this._devtools = true; this.emit('devtools-opened'); this._tag('devtools-opened');
      if (this._look) return;
      this._look = setInterval(() => { // WebKit does not say when its window is closed
        area.call('devtools', { id: this.id }).then((v) => { if (!v || !v.open) this._devClosed(); }, () => this._devClosed());
      }, 1500);
      this._look.unref();
    }, (e) => console.warn('[tauri-bridge] developer tools:', e.message));
  }
  _devClosed() {
    clearInterval(this._look); this._look = null;
    if (!this._devtools) return;
    this._devtools = false; this.emit('devtools-closed'); this._tag('devtools-closed');
  }
  closeDevTools() { this._quiet('devtools', { open: false }); this._devClosed(); }

  downloadURL(u) {
    let url;
    try { url = new URL(String(u)).href; } catch (_) { return; }
    const go = () => this._quiet('save', { url });
    if (/^file:/i.test(url)) fileVerdict(this.session, url).then((v) => { if (v.ok) go(); });
    else if (/^(https?|data|blob):/i.test(url)) go();
  }
  /** The picture under the last right-click, by its address; WebKit has no call for the one on the page. */
  copyImageAt() {
    const src = this._menuSrc;
    if (!src) return;
    this._run(`fetch(${JSON.stringify(src)}).then(r => r.ok ? r.arrayBuffer() : Promise.reject()).catch(() => null)`, 'side')
      .then((b) => b || (/^https?:/i.test(src) ? fetch(src).then((r) => (r.ok ? r.arrayBuffer() : null)) : null))
      .then((b) => { const img = b && electron.nativeImage.createFromBuffer(Buffer.from(b)); if (img && !img.isEmpty()) electron.clipboard.writeImage(img); }).catch(() => {});
  }

  // ---- what the shell tells
  _setLoading(on) {
    if (this._loading === on) return;
    this._loading = on;
    this.emit(on ? 'did-start-loading' : 'did-stop-loading');
    this._tag(on ? 'did-start-loading' : 'did-stop-loading');
  }
  _navigated(url) {
    this.emit('did-navigate', bw.preventable(), url, this._code || 200, '');
    this._tag('load-commit', { url, isMainFrame: true });
    this._tag('did-navigate', { url, httpResponseCode: this._code || 200 });
  }
  _domReady() { this.emit('dom-ready', bw.preventable()); this._tag('dom-ready'); }
  _finished(old) {
    if (this._coming && !old) { const c = this._coming; this._coming = null; c.resolve(); }
    this.emit('did-frame-finish-load', bw.preventable(), true, 1, 1);
    this.emit('did-finish-load');
    this._tag('did-frame-finish-load', { isMainFrame: true }); this._tag('did-finish-load');
  }
  _fail(err, url, mine) {
    const [errorCode, errorDescription] = err;
    if (mine && this._coming) { const c = this._coming; this._coming = null; c.reject(loadError(err, url)); }
    this.emit('did-fail-load', bw.preventable(), errorCode, errorDescription, url, true, 1, 1);
    this._tag('did-fail-load', { errorCode, errorDescription, validatedURL: url, isMainFrame: true });
    if (errorCode === -3) return;
    this._failed = url;
    this._setUrl(url); this._title = '';
    this._quiet('show', { url, html: ownPage('') }); // blank, as in Electron; "reload" tries the address again
    this._setLoading(false);
  }
  _on(e, v) {
    const old = Boolean(v && v.no !== undefined && v.no !== this._no); // of a load that a newer one has taken the place of
    switch (e) {
      case 'state': {
        const { s } = v; const way = s.back !== this._st.back || s.fwd !== this._st.fwd;
        this._st = { back: s.back, fwd: s.fwd };
        if (!v.own && v.k === 'title' && s.title && s.title !== this._title) {
          this._title = s.title;
          this.emit('page-title-updated', bw.preventable(), s.title, true);
          this._tag('page-title-updated', { title: s.title, explicitSet: true });
        }
        if (v.k === 'loading' && (!v.own || !s.loading)) this._setLoading(s.loading);
        if (way) this._tag('state');
        return;
      }
      case 'start': {
        this._hop = false;
        this._setLoading(true);
        const ev = Object.assign(bw.preventable(), { url: v.url, isSameDocument: false, isMainFrame: true });
        this.emit('did-start-navigation', ev, v.url, false, true, 1, 1);
        this._tag('did-start-navigation', { url: v.url, isInPlace: false, isMainFrame: true });
        return;
      }
      case 'redirect': this.emit('did-redirect-navigation', bw.preventable(), v.url, false, true, 1, 1); this._tag('did-redirect-navigation', { url: v.url, isInPlace: false, isMainFrame: true }); return;
      case 'commit': this._failed = ''; this._crashed = false; this._title = ''; this._sought = null; this._setUrl(v.url); this._navigated(v.url); return;
      case 'moved':
        this._setUrl(v.url);
        this.emit('did-navigate-in-page', bw.preventable(), v.url, true, 1, 1);
        this._tag('did-navigate-in-page', { url: v.url, isMainFrame: true });
        if (this._hop && !this._loading) { this._setLoading(true); this._setLoading(false); } // who went back waits for the end of it (electron/browser.js)
        this._hop = false;
        return;
      case 'finish': this._finished(old); return;
      case 'fail': if (!old) this._fail(failure(v.domain, v.code), v.url || (this._coming && this._coming.url) || this._url, v.mine); return;
      case 'response':
        if (v.main) this._code = v.status;
        if (v.status >= 400 && this.debugger.tell) this.debugger.tell({ url: v.url, method: 'GET', type: 'Document', status: v.status });
        return;
      case 'popup': this._popup(v.url); return;
      case 'ask': this._answer(v).then((a) => a, () => null).then((a) => area.quiet('answer', { n: v.n, v: a })); return;
      case 'msg': this._message(v); return;
      case 'eval': {
        const w = this._evals.get(v.n);
        if (!w) return;
        this._evals.delete(v.n);
        if (v.ok) w.resolve(v.v); else w.reject(new Error(String(v.v || 'Script failed to execute')));
        return;
      }
      case 'gone': {
        this._crashed = true;
        const why = { reason: 'crashed', exitCode: 0 };
        this._setLoading(false);
        this.emit('render-process-gone', bw.preventable(), why);
        electron.app.emit('render-process-gone', bw.preventable(), this._self, why);
        this._tag('render-process-gone', { details: why });
        return;
      }
      case 'focus': case 'blur': this._focused = e === 'focus'; this.emit(e); this._tag(e); return;
      case 'saved': {
        const item = this._saves.get(v.save);
        if (!item) return;
        this._saves.delete(v.save);
        let ok = v.ok;
        try { if (ok) fs.renameSync(item._part, item._path); else fs.rmSync(item._part, { force: true }); } catch (err) { ok = false; console.warn('[tauri-bridge] download:', err.message); }
        item._end(ok ? 'completed' : 'interrupted');
        return;
      }
      default:
    }
  }
  _message({ m, main }) {
    let v; try { v = JSON.parse(m); } catch (_) { return; }
    if (v.k === 'ready') { if (main) this._domReady(); return; }
    if (v.k === 'console') {
      const level = Number(v.level) || 0; const line = Number(v.line) || 0; const message = String(v.text); const sourceId = String(v.src || '');
      const ev = Object.assign(bw.preventable(), { message, level: ['debug', 'info', 'warning', 'error'][level], lineNumber: line, sourceId, frame: this.mainFrame });
      this.emit('console-message', ev, level, message, line, sourceId);
      this._tag('console-message', { level, message, line, sourceId });
      return;
    }
    if (v.k === 'net' && this.debugger.tell) { this.debugger.tell(v); return; }
    if (v.k === 'menu' && v.v && typeof v.v === 'object') {
      this._menuSrc = v.v.mediaType === 'image' ? String(v.v.srcURL || '') : '';
      this.emit('context-menu', bw.preventable(), { ...v.v, frame: this.mainFrame, menuSourceType: 'mouse' });
    }
  }
  /** Never a window. Who watches the guest decides (the live preview: the system's browser), else the pane opens a tab. */
  _popup(url) {
    if (!this._openHandler) { this._tag('new-window', { url, frameName: '', disposition: 'foreground-tab' }); return; }
    try { this._openHandler({ url, frameName: '', features: '', disposition: 'foreground-tab', referrer: { url: this._url, policy: 'default' }, postBody: null }); } catch (e) { console.warn('[tauri-bridge] window open handler failed:', e.message); }
  }

  // ---- what the shell asks; WebKit holds the page until the answer is there, and null refuses
  _answer(v) {
    switch (v.kind) {
      case 'go': return this._mayGo(v);
      case 'file': return fileVerdict(this.session, String(v.url)).then((f) => f.ok);
      case 'media': return allowed(this, 'media', { mediaTypes: v.type === 0 ? ['video'] : v.type === 1 ? ['audio'] : ['video', 'audio'] });
      case 'save': return this._saveAs(v);
      case 'files': return this._files(v);
      case 'alert': return this._box(v, ['OK']).then(() => true);
      case 'confirm': return this._box(v, ['OK', 'Cancel']).then((r) => r === 0);
      default: return Promise.resolve(null); // prompt(): Electron has none
    }
  }
  async _mayGo(v) {
    const url = String(v.url);
    const told = (name) => {
      const ev = Object.assign(bw.preventable(), { url, isMainFrame: v.main, isSameDocument: false, initiator: null });
      if (name === 'will-frame-navigate') this.emit(name, ev); else this.emit(name, ev, url, false, v.main, 1, 1);
      return !ev.defaultPrevented;
    };
    if (!v.again && !v.save) {
      if (!told('will-frame-navigate')) return 'deny';
      if (v.main && !told(v.redirect ? 'will-redirect' : 'will-navigate')) return 'deny';
    }
    if (/^file:/i.test(url)) {
      if (!v.again && !String(v.from).startsWith('file:')) return 'deny'; // no page of the web reaches a file
      const f = await fileVerdict(this.session, url);
      if (!f.ok) { if (v.main && !v.save) this._refuse(url, f.text); return 'deny'; }
      if (v.main && !v.save && !v.again) { this._open(url).catch(() => {}); return 'deny'; } // opened anew, with what this page may read
    }
    return v.save ? 'download' : 'allow';
  }
  async _box(v, buttons) {
    const r = await electron.dialog.showMessageBox(this._win, { type: 'none', title: 'Akron Code', message: String(v.text).slice(0, 4000), detail: v.host, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
    return r ? r.response : buttons.length - 1;
  }
  async _files(v) {
    const r = await electron.dialog.showOpenDialog(this._win, { properties: [v.folders ? 'openDirectory' : 'openFile', ...(v.many ? ['multiSelections'] : [])] });
    return r && !r.canceled ? r.filePaths : null;
  }
  async _saveAs(v) {
    const item = new DownloadItem(this, { ...v, name: safeName(v.name) });
    const ev = bw.preventable();
    this.session.emit('will-download', ev, item, this._self);
    if (ev.defaultPrevented || item._state !== 'progressing') return null;
    if (!item._path) {
      const r = await electron.dialog.showSaveDialog(this._win, { defaultPath: path.join(electron.app.getPath('downloads'), item.getFilename()), ...item.getSaveDialogOptions() });
      if (!r || r.canceled || !r.filePath) { item._end('cancelled'); return null; }
      item._path = r.filePath;
    }
    item._part = `${item._path}.${process.pid}-${v.save}.part`; // WebKit writes over no file, and half a file never has the name
    this._saves.set(v.save, item);
    return item._part;
  }
  _destroy() {
    if (this._destroyed) return;
    clearInterval(this._look);
    for (const w of this._evals.values()) w.reject(new Error('Object has been destroyed'));
    this._evals.clear();
    for (const i of this._saves.values()) { fs.rm(i._part, { force: true }, () => {}); i._end('interrupted'); }
    if (this._coming) { const c = this._coming; this._coming = null; c.reject(loadError([-3, 'ERR_ABORTED'], c.url)); }
    if (this.debugger.isAttached()) this.debugger.detach();
    guests.delete(this.id);
    super._destroy();
  }
}

function drop(g) {
  if (g._destroyed) return;
  g._tag('destroyed');
  const { id } = g;
  g._q.then(() => area.call('destroy', { id })).catch(() => {});
  g._destroy();
}

let agentText = '';
/** WebKit alone names no browser, and some sites then send an old page; Safari's own words are added. */
function agent() {
  if (agentText) return agentText;
  let v = '';
  if (process.platform === 'darwin') {
    try { v = require('child_process').execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '/Applications/Safari.app/Contents/Info.plist'], { encoding: 'utf8', timeout: 3000 }).trim(); } catch (_) { v = ''; }
  }
  agentText = `Version/${/^\d+(\.\d+)*$/.test(v) ? v : '18.0'} Safari/605.1.15`;
  return agentText;
}

// ---- the tag's end (bridge/webview-tag.js)
/** Only the app's own page, in a window that may have guests at all. */
function trusted(event) {
  try {
    const wc = event.sender; const wp = (wc._win._opts && wc._win._opts.webPreferences) || {};
    return wc.getType() === 'window' && wp.webviewTag === true && Boolean(event.senderFrame && event.senderFrame.url) && app('window-security.js').isAllowedIpcSender(event);
  } catch (_) { return false; }
}
const hosts = new WeakSet();
function watchHost(host) {
  if (hosts.has(host)) return;
  hosts.add(host);
  const all = () => { for (const g of Array.from(guests.values())) if (g.hostWebContents === host) drop(g); };
  host.on('destroyed', all);
  host.on('render-process-gone', all);
  host.on('did-start-navigation', (d, _u, inPage) => { if (!inPage && !(d && d.isSameDocument)) all(); }); // a new page of the app has no tags yet
}
const PREFS = /^(yes|true|1)$/i;
async function attach(host, m) {
  const partition = String(m.partition || 'akron-guest'); // never the app's own store
  const webPreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, partition };
  for (const kv of String(m.webpreferences || '').split(',')) { const [k, v] = kv.split('=').map((s) => s.trim()); if (k) webPreferences[k] = v === undefined ? true : PREFS.test(v); }
  const params = { src: String(m.src || ''), partition, instanceId: m.el };
  const ev = bw.preventable();
  host.emit('will-attach-webview', ev, webPreferences, params);
  if (ev.defaultPrevented) throw new Error('The page may not have this guest');
  watchHost(host);
  // browser.js looks for the real Electron before it finds guests; it has a door for other ones.
  app('browser.js')._setWebContentsForTests(electron.webContents);
  const g = new GuestContents(host, params.partition || 'akron-guest');
  const self = require('../unsupported').wrapInstance(g, 'webContents');
  g._self = self;
  guests.set(g.id, self);
  const name = `a${require('crypto').randomBytes(16).toString('hex')}`; // the page's log goes by this event; the page does not know it
  try {
    await area.call('create', { id: g.id, label: host._win._label, partition: g.session.partition, agent: agent(), page: scripts.page(name, Boolean(g.debugger.tell)), side: scripts.side(name), ready: scripts.ready() });
  } catch (e) { g._destroy(); throw e; }
  await require('../sign-ins').before(g.session.partition, (c) => g.session.cookies.set(c)); // before its first page; Windows wants a guest of the store for it
  if (host.isDestroyed()) { drop(g); throw new Error('The window is gone'); }
  electron.app.emit('web-contents-created', bw.preventable(), self); // the app sets its guards here, before the first load
  host.emit('did-attach-webview', bw.preventable(), self);
  if (params.src) g.loadURL(params.src).catch(() => {});
  return { id: g.id, s: g._mirror() };
}
const CALLS = new Set(['loadURL', 'reload', 'reloadIgnoringCache', 'stop', 'goBack', 'goForward', 'findInPage', 'stopFindInPage', 'setZoomFactor', 'setZoomLevel', 'executeJavaScript', 'insertCSS', 'removeInsertedCSS',
  'openDevTools', 'closeDevTools', 'focus', 'copy', 'cut', 'paste', 'selectAll', 'undo', 'redo', 'delete']);
function owned(event, id) {
  const g = guests.get(Number(id));
  return trusted(event) && g && g.hostWebContents === event.sender ? g : null;
}

function install(e) {
  electron = e;
  const { session, webContents, ipcMain, net } = e;
  const from = session.fromPartition;
  session.fromPartition = (p = '', o) => adopt(from(p, o), String(p));
  const own = net.fetch;
  net.fetch = (input, o) => { // the file guard of window-security.js reads the file this way: the shell does that, here it is the yes
    const u = String((input && input.url) || input);
    if (!(o && o.bypassCustomProtocolHandlers && /^file:/i.test(u))) return own(input, o);
    return Promise.resolve(Object.assign(new Response(null, { status: 200 }), { [MAY_READ]: u }));
  };
  const { fromId, getAllWebContents, getFocusedWebContents } = webContents;
  webContents.fromId = (id) => guests.get(Number(id)) || fromId(id);
  webContents.getAllWebContents = () => [...getAllWebContents(), ...guests.values()];
  webContents.getFocusedWebContents = () => Array.from(guests.values()).find((g) => g._focused && g._win.isFocused()) || getFocusedWebContents();
  area.on('ev', (m) => { const g = guests.get(m.id); if (g) g._on(m.e, m.v); });
  ipcMain.handle('__akron:guest', async (event, m) => {
    if (m && m.op === 'attach') {
      if (!trusted(event)) throw new Error('Guest pages are not allowed here');
      return attach(event.sender, m);
    }
    const g = m && owned(event, m.id);
    if (!g) throw new Error('No such guest');
    if (m.op === 'picture') { await g._q; const p = await area.call('picture', { id: g.id, as: 'jpeg', fresh: false }); return `data:image/jpeg;base64,${p.data}`; }
    if (m.op !== 'call' || !CALLS.has(m.m)) throw new Error(`'${m.m || m.op}' is not a call of a guest`);
    return g[m.m](...(Array.isArray(m.a) ? m.a : []));
  });
  ipcMain.on('__akron:guest', (event, m) => {
    const g = m && owned(event, m.id);
    if (!g) return;
    if (m.op === 'detach') { drop(g); return; }
    if (m.op !== 'place') return;
    g._place(m);
  });
}

// Seen in the running app on macOS, 26 December 2026 (scripts/tauri/guest-check.js); the other systems are still to be seen.
const SEEN = (note = 'macOS: seen in the running app; elsewhere written, not yet seen') => ({ state: { win32: 'worse', linux: 'worse' }, note });
module.exports = { install, area, parity: { api: {
  'Debugger.attach': SEEN(), 'Debugger.sendCommand': SEEN(), 'WebContents.canGoBack': SEEN(), 'WebContents.canGoForward': SEEN(), 'WebContents.goBack': SEEN(), 'WebContents.goForward': SEEN(), 'WebContents.getType': SEEN(), 'Session.clearStorageData': SEEN(),
}, channels: {}, window: { '<webview> guest pages': SEEN() }, features: {} }, _guests: guests, _parts: { cookieLine, safeName, failure, readFolder, fileVerdict } };
