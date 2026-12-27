'use strict';
// Pages: the right-click menu, dialogs, pictures (capturePage), PDF (printToPDF), printing, and the windows that show a
// page which is not the app's own (a made page, an artifact, a document). Rust side: src-tauri/src/ops/page.rs.
// `parity` overrides ../gaps.js for what this file really does.
const path = require('path');
const channel = require('../../channel');
const urls = require('../urls');
const area = channel.area('page');

const mac = process.platform === 'darwin';
let electron = null;
let started = Promise.resolve(); // the shell's page scripts are in place; no window is made before

// ---- the right-click menu
// A menu that opens over a page acts on that page. The shell's own ready-made items cannot be greyed out and go to
// whichever window has the keys, so each role becomes an ordinary item with a click of its own.
const ROLES = {
  undo: ['Undo', 'CmdOrCtrl+Z', 'undo'],
  redo: ['Redo', mac ? 'Shift+CmdOrCtrl+Z' : 'CmdOrCtrl+Y', 'redo'],
  cut: ['Cut', 'CmdOrCtrl+X', 'cut'],
  copy: ['Copy', 'CmdOrCtrl+C', 'copy'],
  paste: ['Paste', 'CmdOrCtrl+V', 'paste'],
  pasteandmatchstyle: ['Paste and Match Style', mac ? 'Alt+Shift+CmdOrCtrl+V' : 'Shift+CmdOrCtrl+V', 'pasteAndMatchStyle'],
  delete: ['Delete', '', 'delete'],
  selectall: ['Select All', 'CmdOrCtrl+A', 'selectAll'],
};

function popupTemplate(menu, win) {
  return menu.items.map((it) => {
    if (it.submenu) return { ...it._wire(), submenu: popupTemplate(it.submenu, win) };
    const r = it.role && ROLES[String(it.role).toLowerCase()];
    if (!r) return it._wire();
    const own = new electron.MenuItem({ label: it.label || r[0], accelerator: it.accelerator || r[1] || undefined, enabled: it.enabled, visible: it.visible, click: () => win.webContents[r[2]]() });
    return own._wire();
  });
}

function popup(o = {}) {
  const { BrowserWindow } = electron;
  const win = (o && o.window) || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (!win || win.isDestroyed()) return;
  this.emit('menu-will-show');
  const closed = () => { this.emit('menu-will-close'); if (typeof o.callback === 'function') o.callback(); };
  channel.host('menu.popup', { label: win._label, template: popupTemplate(this, win) }).then(closed, (e) => { console.warn('[tauri-bridge] menu.popup:', e.message); closed(); });
}

const contentsOf = (label) => {
  const win = require('../browser-window').byLabel.get(String(label));
  if (win) return win.webContents;
  return electron.webContents.getAllWebContents().find((wc) => wc._label === String(label)) || null; // a guest page (areas/guest.js)
};
const event = (more) => { const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, ...more }; return ev; };

/** The picture under a point: its own bytes as PNG, or its address where the page may not read them. Runs in the page. */
const IMAGE_AT = async (x, y) => {
  let el = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) { const in_ = el.shadowRoot.elementFromPoint(x, y); if (!in_ || in_ === el) break; el = in_; }
  if (!el) return null;
  const src = el.currentSrc || el.src || (el.href && el.href.baseVal) || '';
  const w = el.naturalWidth || el.width || 0; const h = el.naturalHeight || el.height || 0;
  if (el.localName === 'canvas' || (el.localName === 'img' && w && h)) {
    try {
      const c = el.localName === 'canvas' ? el : Object.assign(document.createElement('canvas'), { width: w, height: h });
      if (c !== el) c.getContext('2d').drawImage(el, 0, 0, w, h);
      return { png: c.toDataURL('image/png').split(',')[1] };
    } catch (_) { /* another site's picture: the page may show it, not read it */ }
  }
  return src ? { src } : null;
};

/** What an address in a page stands for: { bytes, type, name }. Pages of the app itself come from its folder. */
async function fetchFor(wc, url) {
  const u = String(url);
  if (/^data:/i.test(u)) {
    const m = u.match(/^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/is);
    if (!m) throw new Error('not a data address');
    return { bytes: m[3] ? Buffer.from(m[4], 'base64') : Buffer.from(decodeURIComponent(m[4]), 'utf8'), type: m[1] || 'text/plain', name: '' };
  }
  if (/^blob:/i.test(u)) { // only the page that made it can read it
    const r = await wc.executeJavaScript(`fetch(${JSON.stringify(u)}).then((r) => r.blob()).then((b) => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok({ type: b.type, b64: String(f.result).split(',')[1] || '' }); f.onerror = () => no(f.error); f.readAsDataURL(b); }))`);
    return { bytes: Buffer.from(r.b64, 'base64'), type: r.type, name: '' };
  }
  const real = urls.toElectronUrl(u);
  if (/^file:/i.test(real)) {
    const file = require('url').fileURLToPath(real.split(/[?#]/)[0]);
    if (blockedFile(file)) throw new Error('this file is private');
    return { bytes: await require('fs').promises.readFile(file), type: '', name: path.basename(file) };
  }
  if (!/^https?:/i.test(real)) throw new Error(`cannot be downloaded: ${real.slice(0, 80)}`);
  const res = await fetch(real);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('content-disposition') || '');
  let name = '';
  try { name = decodeURIComponent(named ? named[1] : new URL(res.url || real).pathname.split('/').pop()); } catch (_) { name = ''; }
  return { bytes: Buffer.from(await res.arrayBuffer()), type: String(res.headers.get('content-type') || '').split(';')[0].trim(), name };
}

const ENDINGS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-icon': 'ico', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/html': 'html', 'application/json': 'json', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3' };
function fileName({ name, type }) {
  const clean = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '').slice(0, 120);
  const ending = ENDINGS[String(type).toLowerCase()] || '';
  if (!clean) return ending ? `download.${ending}` : 'download';
  return path.extname(clean) || !ending ? clean : `${clean}.${ending}`;
}

async function download(wc, url) {
  const got = await fetchFor(wc, url);
  const name = fileName(got);
  const win = wc.getOwnerBrowserWindow && wc.getOwnerBrowserWindow();
  const r = await electron.dialog.showSaveDialog(win && !win.isDestroyed() ? win : undefined, { defaultPath: path.join(electron.app.getPath('downloads'), name) });
  if (r.canceled || !r.filePath) return '';
  await require('fs').promises.writeFile(r.filePath, got.bytes);
  return r.filePath;
}

/** A picture in a format that only the WebView reads (WebP, AVIF, SVG …) as PNG, drawn by the app's own window. */
const TO_PNG = (src) => new Promise((ok, no) => {
  const i = new Image();
  i.onerror = () => no(new Error('not a picture that can be shown'));
  i.onload = () => { const c = document.createElement('canvas'); c.width = i.naturalWidth || 300; c.height = i.naturalHeight || 150; c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); ok(c.toDataURL('image/png').split(',')[1]); };
  i.src = src;
});
async function toImage({ bytes, type }) {
  const img = electron.nativeImage.createFromBuffer(bytes);
  if (!img.isEmpty()) return img;
  const own = electron.BrowserWindow.getAllWindows().find((w) => w._preload === 'main');
  if (!own) return img;
  const kind = /^image\//.test(type) ? type : (/^\s*<(\?xml|svg)/.test(bytes.subarray(0, 200).toString()) ? 'image/svg+xml' : 'image/webp');
  return electron.nativeImage.createFromBuffer(Buffer.from(await own.webContents.executeJavaScript(`(${TO_PNG})(${JSON.stringify(`data:${kind};base64,${bytes.toString('base64')}`)})`), 'base64'));
}

async function copyImage(wc, x, y) {
  const got = await wc.executeJavaScript(`(${IMAGE_AT})(${Number(x) || 0}, ${Number(y) || 0})`);
  if (!got) return false;
  const img = await toImage(got.png ? { bytes: Buffer.from(got.png, 'base64'), type: 'image/png' } : await fetchFor(wc, got.src));
  if (img.isEmpty()) return false;
  electron.clipboard.writeImage(img);
  return true;
}

const quietly = (what, p) => { Promise.resolve(p).catch((e) => console.warn(`[tauri-bridge] ${what}: ${e && e.message ? e.message : e}`)); };
const blockedFile = (file) => { try { return require(path.join(urls.appRoot(), 'electron', 'window-security.js')).isBlockedCredentialTarget(file); } catch (_) { return true; } };


// ---- windows with a page that is not the app's own
// Electron shows any address in any window. Here such a page gets a window without the app's connection, and its
// address goes to the shell (page.load) instead of through the app's own schemes, whose pages may call the app.
const isForeign = (url) => {
  const u = String(url);
  if (/^(data|blob):/i.test(u)) return true;
  if (/^https?:/i.test(u)) { const dev = (channel.hello() && channel.hello().devUrl) || ''; return !(dev && u.startsWith(dev)); }
  if (/^file:/i.test(u)) { try { urls.toWebviewUrl(u); return false; } catch (_) { return true; } }
  return false;
};

/** The folder a local page may read from: its project, else its own folder, never one that holds keys or a whole home. */
function readRoot(file) {
  const fs = require('fs');
  const home = require('os').homedir();
  const above = (d) => home === d || home.startsWith(d.endsWith(path.sep) ? d : d + path.sep);
  const secret = (d) => ['secrets.json', 'master.key', 'oauth.json', 'auth.json', 'credentials.json', '.credentials.json', 'id_rsa', 'settings.json'].some((n) => blockedFile(path.join(d, n)));
  const own = path.dirname(file);
  if (above(own) || secret(own)) return file;
  if (path.relative(home, own).startsWith('.') && !path.relative(home, own).startsWith('..')) return own; // ~/.something: no further up
  for (let d = own; !above(d) && !secret(d); d = path.dirname(d)) {
    if (['.git', 'package.json'].some((n) => fs.existsSync(path.join(d, n)))) return d;
    if (path.dirname(d) === d) break;
  }
  return own;
}

// Cloud metadata addresses (electron/docs-index.js, metadataHost): they hold the computer's own keys, and no page that is
// shown or checked here has any business there. WebKit's block lists know no "or".
const METADATA = ['169\\.254\\.', '100\\.100\\.100\\.200[/:]', 'metadata[/:]', 'metadata\\.google\\.internal[/:.]', 'metadata\\.azure\\.internal[/:.]', 'instance-data[/:.]', '\\[fe[89ab]', '\\[fd00:ec2:', '\\[::ffff:a9fe:'];
const BLOCKS = JSON.stringify(METADATA.map((h) => ({ trigger: { 'url-filter': `^[a-z]+://([^/]*@)?${h}` }, action: { type: 'block' } })));

function openForeign(win, url) {
  const wc = win.webContents;
  const wp = win._opts.webPreferences || {};
  let target = String(url); let root = '';
  if (/^file:/i.test(target)) {
    let file;
    try { file = require('url').fileURLToPath(target.split(/[?#]/)[0]); } catch (e) { return Promise.reject(e); }
    if (blockedFile(file)) return Promise.reject(failure(-20, target));
    try { file = require('fs').realpathSync(file); } catch (_) { return Promise.reject(failure(-6, target)); }
    if (blockedFile(file)) return Promise.reject(failure(-20, target));
    root = readRoot(file);
    target = require('url').pathToFileURL(file).href + (target.match(/[?#].*$/s) || [''])[0];
  } else if (/^https?:/i.test(target)) {
    try { if (require(path.join(urls.appRoot(), 'electron', 'docs-index.js')).metadataHost(new URL(target).hostname)) return Promise.reject(failure(-20, target)); } catch (e) { return Promise.reject(e); }
  }
  wc._loading = true;
  if (!win._created) {
    win._foreign = true;
    const label = win._label;
    win._q = win._q.then(() => area.call('prepare', { label, js: wp.javascript !== false, private: Boolean(wp.partition) && !/^persist:/.test(wp.partition) }));
    win.once('closed', () => area.quiet('forget', { label }));
    win._create('about:blank');
  } else if (!win._foreign) return Promise.reject(new Error('this window shows the app\'s own pages'));
  win._target = target;
  const done = win._waitLoad();
  win._enqueue(() => area.call('load', { label: win._label, url: target, root, rules: BLOCKS, behind: Boolean(wp.offscreen) || (process.platform === 'win32' && win._opts.show === false), free: /^https?:/i.test(target) })).catch((e) => wc.emit('did-fail-load', event(), -2, e.message, target, true, 0, 0));
  return done;
}

/** Electron's error of a page that did not load. */
const NET = { '-1': 'ERR_IO_PENDING', '-2': 'ERR_FAILED', '-3': 'ERR_ABORTED', '-6': 'ERR_FILE_NOT_FOUND', '-7': 'ERR_TIMED_OUT', '-20': 'ERR_BLOCKED_BY_CLIENT', '-100': 'ERR_CONNECTION_CLOSED', '-101': 'ERR_CONNECTION_RESET', '-102': 'ERR_CONNECTION_REFUSED', '-105': 'ERR_NAME_NOT_RESOLVED', '-106': 'ERR_INTERNET_DISCONNECTED', '-118': 'ERR_CONNECTION_TIMED_OUT', '-200': 'ERR_CERT_COMMON_NAME_INVALID', '-201': 'ERR_CERT_DATE_INVALID', '-202': 'ERR_CERT_AUTHORITY_INVALID', '-300': 'ERR_INVALID_URL', '-301': 'ERR_DISALLOWED_URL_SCHEME', '-302': 'ERR_UNKNOWN_URL_SCHEME', '-310': 'ERR_TOO_MANY_REDIRECTS', '-312': 'ERR_UNSAFE_PORT', '-324': 'ERR_EMPTY_RESPONSE' };
function failure(code, url) {
  const name = NET[code] || 'ERR_FAILED';
  return Object.assign(new Error(`${name} (${code}) loading '${String(url).slice(0, 2000)}'`), { code: name, errno: code, url });
}
// NSURLError (and WebKit's own) in Chromium's numbers.
const APPLE = { '-999': -3, '-1000': -300, '-1002': -301, '-1001': -118, '-1003': -105, '-1006': -105, '-1004': -102, '-1005': -101, '-1007': -310, '-1009': -106, '-1011': -324, '-1100': -6, '-1102': -6, '-1200': -200, '-1201': -201, '-1202': -202, '-1203': -202, '-1204': -201 };
const WEBKIT = { 101: -302, 102: -3, 103: -312, 104: -20 };
const CODE = new Map(Object.entries(NET).map(([code, name]) => [`net::${name}`, Number(code)]));
const chromiumCode = ({ domain, code, text }) => (domain === 'net' && CODE.has(text) ? CODE.get(text) : domain === 'NSURLErrorDomain' ? APPLE[code] || -2 : domain === 'WebKitErrorDomain' ? WEBKIT[code] || -2 : domain === 'net' ? code : -2);

let requests = 0;
const LEVEL = { info: 1, warning: 2, error: 3 };
const STATUS = require('http').STATUS_CODES;
function log(wc, level, message, line = 0, sourceId = '') {
  wc.emit('console-message', event({ level, message, lineNumber: line, sourceId, frame: wc.mainFrame }), LEVEL[level] || 1, message, line, sourceId);
}

function listen() {
  const on = (name, fn) => area.on(name, (m) => { const wc = contentsOf(m.label); if (wc && !wc.isDestroyed()) fn(wc, m); });
  on('menu', (wc, { params }) => wc.emit('context-menu', event({ frame: wc.mainFrame }), { frame: wc.mainFrame, mediaFlags: {}, ...params, pageURL: urls.toElectronUrl(params.pageURL) }));
  on('console', (wc, { level, text, source, line }) => log(wc, level, text, line || 0, urls.toElectronUrl(source || '')));
  on('input', (wc, { input }) => {
    if (/^key/.test(input.type)) wc.emit('before-input-event', event(), { code: '', isComposing: false, location: 0, modifiers: [], ...input });
    wc.emit('input-event', event(), input);
  });
  on('resource', (wc, { url, type, status, method = 'GET', error, cached = false }) => {
    const code = status ? 0 : chromiumCode(error || {});
    const why = status ? '' : `net::${NET[code] || 'ERR_FAILED'}`;
    const d = { id: ++requests, url: urls.toElectronUrl(url), method, resourceType: type, webContentsId: wc.id, statusCode: status, error: why, fromCache: cached };
    const wr = wc.session && wc.session.webRequest;
    // It is told when it is over; what may not be reached at all is in BLOCKS.
    if (wr && wr._tell) { wr._tell('onBeforeRequest', d); wr._tell(status ? 'onCompleted' : 'onErrorOccurred', d); }
    if (status && status < 400) return;
    if (code === -3 || (type === 'mainFrame' && !status)) return; // given up, or told as did-fail-load
    log(wc, 'error', `Failed to load resource: ${status ? `the server responded with a status of ${status} (${STATUS[status] || ''})` : why}`, 0, d.url);
    if (type === 'subFrame' && !status) wc.emit('did-fail-load', event(), code, NET[code] || 'ERR_FAILED', d.url, false, 0, 0);
  });
  on('failed', (wc, m) => {
    const code = chromiumCode(m); const url = urls.toElectronUrl(m.url || (wc._win && wc._win._target) || '');
    wc._loading = false;
    wc.emit('did-fail-provisional-load', event(), code, NET[code] || m.text, url, true, 0, 0);
    wc.emit('did-fail-load', event(), code, NET[code] || m.text, url, true, 0, 0);
    wc.emit('did-stop-loading');
  });
  on('navigate', (wc, { id, url, redirect }) => {
    const ev = event({ url, isMainFrame: true, isSameDocument: false, frame: wc.mainFrame });
    try {
      if (redirect) wc.emit('will-redirect', ev, url, false, true, 0, 0);
      else { wc.emit('will-navigate', ev, url); wc.emit('will-frame-navigate', ev); }
    } finally { area.quiet('decide', { id, allow: !ev.defaultPrevented }); }
  });
  on('moved', (wc, m) => { if (wc._win._foreign && m.u) wc._win._onInPage(String(m.u)); }); // the app's own pages say it over the bridge (host.rs, IN_PAGE_JS)
  area.on('downloaded', (m) => quietly('download', keepDownload(m)));
}

/** A file that a page gave lies in a folder of its own; the person says where it goes. */
async function keepDownload({ label, path: file, ok }) {
  const fsp = require('fs').promises;
  try {
    if (!ok) throw new Error('the file did not arrive');
    const wc = contentsOf(label); const win = wc && wc.getOwnerBrowserWindow && wc.getOwnerBrowserWindow();
    const r = await electron.dialog.showSaveDialog(win && !win.isDestroyed() ? win : undefined, { defaultPath: path.join(electron.app.getPath('downloads'), path.basename(file)) });
    if (!r.canceled && r.filePath) await fsp.copyFile(file, r.filePath);
  } finally { await fsp.rm(path.dirname(file), { recursive: true, force: true }); }
}

// ---- dialogs
let nextDialog = 1;
/** Which button counts when the box is closed without one: Electron's rule (lib/browser/api/dialog.ts). */
function cancelButton({ buttons = [], defaultId, cancelId }) {
  if (cancelId != null) return cancelId;
  const i = buttons.findIndex((b) => /^(cancel|no)$/i.test(b));
  return i >= 0 ? i : (defaultId === 0 && buttons.length > 1 ? 1 : 0);
}
function ask(op, a, b) {
  const [win, o] = a && typeof a === 'object' && a._label ? [a, b || {}] : [null, a || {}];
  const { signal, icon, ...rest } = o;
  const more = { ...rest, id: nextDialog++, parent: win && !win.isDestroyed() ? win._label : undefined };
  if (op === 'dialog.message') {
    more.buttons = (Array.isArray(o.buttons) ? o.buttons : []).map((x) => (o.normalizeAccessKeys ? String(x).replace(/&(&?)/g, '$1') : String(x)));
    more.cancelId = cancelButton({ ...o, buttons: more.buttons });
    if (icon && typeof icon.toPNG === 'function' && !icon.isEmpty()) more.icon = icon.toPNG().toString('base64');
    if (signal && signal.aborted) return Promise.resolve({ response: more.cancelId, checkboxChecked: Boolean(o.checkboxChecked) });
  } else {
    if (o.defaultPath) more.defaultPath = String(o.defaultPath);
    if (op === 'dialog.open' && !(Array.isArray(o.properties) && o.properties.length)) more.properties = ['openFile'];
  }
  const stop = () => area.quiet('closeDialog', { id: more.id });
  if (signal) signal.addEventListener('abort', stop, { once: true });
  return channel.host(op, more).finally(() => { if (signal) signal.removeEventListener('abort', stop); });
}

// ---- pictures, PDF, scripts
const PAPER = { letter: [8.5, 11], legal: [8.5, 14], tabloid: [11, 17], ledger: [17, 11], a0: [33.1, 46.8], a1: [23.4, 33.1], a2: [16.54, 23.4], a3: [11.7, 16.54], a4: [8.27, 11.7], a5: [5.83, 8.27], a6: [4.13, 5.83] };
/** Electron's options of printToPDF, which are inches, as a sheet in points. */
function paper(o = {}) {
  const size = o.pageSize === undefined ? 'letter' : o.pageSize;
  let [w, h] = typeof size === 'string' ? PAPER[size.toLowerCase()] || [] : [Number(size && size.width), Number(size && size.height)];
  if (!(w > 0 && h > 0)) throw new Error(`Invalid pageSize ${JSON.stringify(size)}`);
  if (o.landscape) [w, h] = [h, w];
  const m = o.margins || {};
  const margins = ['top', 'right', 'bottom', 'left'].map((k) => (m[k] === undefined ? 0.4 : Number(m[k])) * 72);
  if (margins.some((x) => !(x >= 0)) || margins[1] + margins[3] >= w * 72 || margins[0] + margins[2] >= h * 72) throw new Error('margins must be less than or equal to pageSize');
  return { width: w * 72, height: h * 72, margins, scale: o.scale === undefined ? 1 : Number(o.scale), background: Boolean(o.printBackground) };
}

/**
 * WebKitGTK lays a page out at 1.25 pixels to the point, Chromium at 96 pixels to the inch. So the page is printed on a sheet of
 * another size, which is then brought to the size that was asked for. On a Mac the shell does the same (ops/page/mac.rs).
 */
async function brought(p, print) {
  const k = (p.scale * 1.25 * 72) / 96;
  const bytes = await print({ ...p, width: p.width / k, height: p.height / k, margins: p.margins.map((m) => m / k), scale: 1 });
  const { PDFDocument } = require(require.resolve('pdf-lib', { paths: [urls.appRoot(), __dirname] }));
  const doc = await PDFDocument.load(bytes);
  for (const page of doc.getPages()) page.scale(k, k);
  return Buffer.from(await doc.save());
}

/** One expression, or statements? Only of an expression can the shell wait for a promise. */
function asExpression(code) {
  const c = String(code).replace(/[;\s]+$/, '');
  try { new (require('vm').Script)(`(${c}\n)`); return { code: c, expr: true }; } catch (_) { return { code: String(code), expr: false }; }
}
const labelOf = (wc) => (wc._win ? wc._win._label : wc._label);
const gone = () => Promise.reject(new Error('Object has been destroyed'));
/** After everything that was asked of this window before. */
const inOrder = (wc, op, a) => (wc.isDestroyed() ? gone() : Promise.resolve(wc._win && wc._win._q).then(() => area.call(op, { label: labelOf(wc), ...a })));

const METHODS = {
  copyImageAt(x, y) { quietly('copy image', copyImage(this, x, y)); },
  downloadURL(url) { quietly('download', download(this, url)); },
  replaceMisspelling(word) { quietly('spelling', inOrder(this, 'edit', { cmd: 'insert', text: String(word) })); },
  capturePage(rect) { return inOrder(this, 'capture', rect && rect.width ? { rect: { x: Number(rect.x) || 0, y: Number(rect.y) || 0, width: Number(rect.width), height: Number(rect.height) } } : {}).then((r) => electron.nativeImage.createFromBuffer(Buffer.from(r.png, 'base64'))); },
  async printToPDF(o) {
    const print = async (p) => Buffer.from((await inOrder(this, 'pdf', p)).pdf, 'base64');
    return process.platform === 'linux' ? brought(paper(o), print) : print(paper(o));
  },
  print(_o, done) { inOrder(this, 'print', {}).then(() => ['', true], (e) => [/cancel/i.test(e.message) ? 'Print job canceled' : e.message, false]).then(([why, ok]) => { if (typeof done === 'function') done(ok, why); }); },
};
for (const cmd of ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll']) METHODS[cmd] = function () { quietly(cmd, inOrder(this, 'edit', { cmd })); };

/** What a check of a page hears of its requests (electron/verify-ui.js), from what the page's own window reports. */
function requestLog() {
  const heard = {};
  const wr = { _tell(name, d) { const fn = heard[name]; if (fn) try { fn(d, () => {}); } catch (e) { console.warn(`[tauri-bridge] ${name}:`, e.message); } } };
  for (const n of ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']) wr[n] = (filter, fn) => { heard[n] = typeof filter === 'function' ? filter : fn; };
  return wr;
}

// ---- what is put into the stand-ins
function install(el) {
  electron = el;
  const { WebContents } = require('../browser-window');
  started = area.call('start').catch((e) => console.warn('[tauri-bridge] pages:', e.message));
  listen();
  el.Menu.prototype.popup = popup;
  el.dialog.showMessageBox = (a, b) => ask('dialog.message', a, b);
  el.dialog.showOpenDialog = (a, b) => ask('dialog.open', a, b);
  el.dialog.showSaveDialog = (a, b) => ask('dialog.save', a, b);

  const P = WebContents.prototype;
  Object.assign(P, METHODS);
  const run = P.executeJavaScript;
  // A window with the app's connection answers through it, as before; the others through the shell.
  P.executeJavaScript = function (code) { return this._win && this._win._preload === 'main' ? run.call(this, code) : inOrder(this, 'eval', asExpression(code)); };
  // Each partition has a session of its own; a window without one has the app's.
  Object.defineProperty(P, 'session', {
    configurable: true,
    get() {
      const name = this._win && ((this._win._opts || {}).webPreferences || {}).partition;
      if (!name) return this._session;
      const s = el.session.fromPartition(name);
      if (!s.webRequest._tell) s.webRequest = requestLog();
      return s;
    },
    set(s) { this._session = s; },
  });

  const B = el.BrowserWindow.prototype;
  const { _create: create, _onPage: onPage, _onNav: onNav, loadURL, loadFile } = B;
  B._create = function (...a) { if (!this._created) this._q = Promise.all([started, this._q]); return create.apply(this, a); };
  B.loadURL = function (u, o) { return held(this._destroyed || !isForeign(u) || this._preload === 'main' ? loadURL.call(this, u, o) : openForeign(this, u)); };
  B.loadFile = function (f, o = {}) {
    const u = require('url').pathToFileURL(path.resolve(String(f)));
    if (this._destroyed || !isForeign(u.href) || this._preload === 'main') return held(loadFile.call(this, f, o));
    if (o.query) u.search = new URLSearchParams(o.query).toString();
    if (o.hash) u.hash = o.hash;
    return held(openForeign(this, u.href));
  };
  B.capturePage = function (r) { return this.webContents.capturePage(r); };
  // The empty page that a window starts with is not the one that was asked for.
  B._onPage = function (m) { if (this._foreign && m.u === 'about:blank' && this._target !== 'about:blank' && m.e !== 'gone') return; onPage.call(this, m); };
  // Windows and Linux: the shell cannot wait for our word, so it refuses, and what nobody prevents is opened from here.
  B._onNav = function (m) {
    const url = urls.toElectronUrl(m.u);
    if (!this._foreign || m.k === 'new-window') { onNav.call(this, m); return; }
    const ev = event({ url, isMainFrame: true, isSameDocument: false });
    this.webContents.emit('will-navigate', ev, url); this.webContents.emit('will-frame-navigate', ev);
    if (!ev.defaultPrevented && isForeign(url)) held(openForeign(this, url));
  };
  B._waitLoad = function () {
    return new Promise((resolve, reject) => {
      const wc = this.webContents;
      const end = (fn, v) => { wc.removeListener('did-finish-load', good); wc.removeListener('did-fail-load', bad); this.removeListener('closed', good); fn(v); };
      const good = () => end(resolve);
      const bad = (_e, code, _text, url, top) => { if (top !== false) end(reject, failure(code, url)); };
      wc.on('did-finish-load', good); wc.on('did-fail-load', bad); this.once('closed', good);
    });
  };
}
/** Electron only warns when nobody waits for a page that then fails; Node would end the back end. */
function held(p) { p.catch(() => {}); return p; }

// Seen in the running app on macOS, 26 December 2026 (scripts/tauri/page-proof.js); the other systems are still to be seen.
const SEEN = (note = 'macOS: seen in the running app; elsewhere written, not yet seen') => ({ state: { win32: 'worse', linux: 'worse' }, note });
module.exports = {
  install,
  area,
  _test: { ROLES, fileName, fetchFor, download, copyImage, toImage, readRoot, cancelButton, paper, brought, asExpression, chromiumCode, isForeign, METHODS, BLOCKS },
  parity: { api: {
    'WebContents#before-input-event': SEEN(), 'WebContents#console-message': SEEN(), 'WebContents#context-menu': SEEN(), 'WebContents#did-fail-load': SEEN(), 'WebContents.capturePage': SEEN(), 'WebContents.printToPDF': SEEN(), 'WebContents.copyImageAt': SEEN(), 'WebContents.downloadURL': SEEN(), 'WebRequest.onCompleted': SEEN(),
  }, channels: {}, window: {}, features: {} },
};
