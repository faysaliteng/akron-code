'use strict';
// The <webview> tag of Electron for the Tauri build. The page of the other site is a WebView of the system, laid by the
// shell over the place of the tag (src-tauri/src/ops/guest.rs); this file is the tag: its methods, its events, and where
// it stands. The back end (sidecar/electron-shim/areas/guest.js) answers only for guests of this very page.
//
// A WebView lies above everything the app draws. So this file also looks for what the app shows over the tag (a menu,
// a dialog, a drag handle) and names those places; there the shell cuts a hole into the guest. If all of it is covered,
// a picture of it takes its place.
const { ipcRenderer } = require('./renderer-electron');

const CH = '__akron:guest';
const NOT_YET = 'The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.';
const SHOTS = 200; // ms a dialog waits at most for the picture under it
const all = new Map(); // element -> state, for tags in the page
const away = new Set(); // WeakRef of tags outside of it
const byId = new Map(); // guest -> state
const early = new Map(); // guest -> events that came before its number was known here
let el = 0;

const create = Document.prototype.createElement;
const later = (f) => setTimeout(f, 0);
const quiet = (p) => { p.catch(() => {}); };

// ---- the tag
const states = new WeakMap();
const st = (tag) => states.get(tag);
function call(tag, m, a) {
  const s = st(tag);
  if (!s || !s.id) throw new Error(NOT_YET);
  return ipcRenderer.invoke(CH, { op: 'call', id: s.id, m, a });
}
class WebViewTag extends HTMLElement {
  getWebContentsId() { const s = st(this); if (!s || !s.id) throw new Error(NOT_YET); return s.id; }
}
const mirror = { getURL: ['url', ''], getTitle: ['title', ''], canGoBack: ['back', false], canGoForward: ['fwd', false], isLoading: ['loading', false], isLoadingMainFrame: ['loading', false], isWaitingForResponse: ['loading', false], isDevToolsOpened: ['dev', false], isCrashed: ['crashed', false] };
for (const [name, [key, none]] of Object.entries(mirror)) {
  Object.defineProperty(WebViewTag.prototype, name, { value() { const s = st(this); if (!s || !s.id) throw new Error(NOT_YET); return s.s[key] === undefined ? none : s.s[key]; } });
}
/** Before its page is there Electron's tag throws, and whoever has just typed an address loses it. Here the page starts with that address. */
Object.defineProperty(WebViewTag.prototype, 'loadURL', { value(url, ...more) {
  const s = st(this); if ((s && s.id) || !this.isConnected) return call(this, 'loadURL', [url, ...more]);
  this.setAttribute('src', String(url)); return Promise.resolve();
} });
for (const name of ['executeJavaScript', 'insertCSS', 'removeInsertedCSS']) Object.defineProperty(WebViewTag.prototype, name, { value(...a) { return call(this, name, a); } });
for (const name of ['reload', 'reloadIgnoringCache', 'stop', 'goBack', 'goForward', 'stopFindInPage', 'setZoomLevel', 'openDevTools', 'closeDevTools', 'copy', 'cut', 'paste', 'selectAll', 'undo', 'redo', 'delete']) {
  Object.defineProperty(WebViewTag.prototype, name, { value(...a) { quiet(call(this, name, a)); } });
}
const more = {
  setZoomFactor(f) { quiet(call(this, 'setZoomFactor', [f])); st(this).zoom = Number(f) || 1; },
  getZoomFactor() { this.getWebContentsId(); return st(this).zoom || 1; },
  findInPage(text, o) { const s = st(this); quiet(call(this, 'findInPage', [text, o || {}])); s.find = (s.find || 0) + 1; return s.find; },
  /** The keyboard goes to the guest only while the person is at work in this very page. */
  focus() {
    const s = st(this); const ua = navigator.userActivation;
    if (!s || !s.id || !document.hasFocus() || (ua && !ua.isActive)) return;
    quiet(call(this, 'focus', []));
  },
};
for (const [name, value] of Object.entries(more)) Object.defineProperty(WebViewTag.prototype, name, { value });
Object.defineProperties(WebViewTag.prototype, {
  src: { get() { return this.getAttribute('src') || ''; }, set(v) { this.setAttribute('src', v); } },
  partition: { get() { return this.getAttribute('partition') || ''; }, set(v) { this.setAttribute('partition', v); } },
});

// ---- coming and going
async function attach(tag, s) {
  if (s.id || s.busy || !tag.getAttribute('src')) return;
  s.busy = true;
  const src = tag.getAttribute('src'); const turn = ++s.turn;
  let r = null;
  try { r = await ipcRenderer.invoke(CH, { op: 'attach', el: s.el, src, partition: tag.getAttribute('partition') || '', webpreferences: tag.getAttribute('webpreferences') || '' }); } catch (e) { console.error(e); }
  s.busy = false;
  if (!r) return;
  if (s.turn !== turn || !tag.isConnected) { ipcRenderer.send(CH, { op: 'detach', id: r.id }); early.delete(r.id); if (tag.isConnected) attach(tag, s); return; }
  s.id = r.id; s.s = r.s || {}; s.sent = '';
  byId.set(r.id, s);
  tell(tag, 'did-attach', {});
  for (const m of early.get(r.id) || []) deliver(m);
  early.clear();
  const now = tag.getAttribute('src');
  if (now && now !== src && !s.own) quiet(call(tag, 'loadURL', [now]));
  soon();
}
function detach(tag, s) {
  s.turn++;
  if (s.id) { ipcRenderer.send(CH, { op: 'detach', id: s.id }); byId.delete(s.id); }
  s.id = 0; s.s = {}; s.sent = ''; s.pic = null;
  uncover(tag, s);
  if (s.size) { s.size.disconnect(); s.size = null; }
  all.delete(tag); away.add(s.ref);
}
function enter(tag, s) {
  if (all.has(tag)) return;
  away.delete(s.ref); all.set(tag, s);
  s.size = new ResizeObserver(soon); s.size.observe(tag);
  attach(tag, s);
  watch();
}
function look() {
  for (const ref of Array.from(away)) { const tag = ref.deref(); if (!tag) away.delete(ref); else if (tag.isConnected) enter(tag, st(tag)); }
  for (const [tag, s] of Array.from(all)) if (!tag.isConnected) later(() => { if (!tag.isConnected && all.has(tag)) detach(tag, s); else soon(); });
}

// ---- what the guest tells
function tell(tag, name, p) {
  const ev = new Event(name, { cancelable: true });
  for (const [k, v] of Object.entries(p)) { try { Object.defineProperty(ev, k, { value: v, enumerable: true, configurable: true }); } catch { /* a name of the event's own */ } }
  tag.dispatchEvent(ev);
}
function deliver(m) {
  const s = byId.get(m.id); const tag = s && s.ref.deref();
  if (!tag) return;
  Object.assign(s.s, m.s || {});
  if (m.e === 'state') return;
  if (m.e === 'render-process-gone') s.s.crashed = true;
  if (m.e === 'load-commit') { s.s.crashed = false; s.pic = null; if (m.p.isMainFrame && tag.getAttribute('src') !== m.p.url) { s.own = m.p.url; tag.setAttribute('src', m.p.url); } }
  if (m.e === 'destroyed') { byId.delete(s.id); s.id = 0; tell(tag, 'destroyed', {}); return; }
  if (m.e === 'focus') {
    // In Electron the tag has the focus then, and the window hears `blur`: open menus close by it.
    if (!tag.hasAttribute('tabindex')) tag.setAttribute('tabindex', '-1');
    HTMLElement.prototype.focus.call(tag, { preventScroll: true });
    window.dispatchEvent(new Event('blur'));
    return;
  }
  if (m.e === 'blur') return;
  tell(tag, m.e, m.p || {});
}
ipcRenderer.on(CH, (_e, m) => {
  if (!m || !m.id) return;
  if (byId.has(m.id)) { deliver(m); return; }
  let waiting = false;
  for (const s of all.values()) if (s.busy) waiting = true;
  if (!waiting) return;
  if (!early.has(m.id)) early.set(m.id, []);
  if (early.get(m.id).length < 500) early.get(m.id).push(m);
});

// ---- where the tag stands
const round = (n) => Math.round(n * 100) / 100;
function rectOf(e) { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom }; }
const cross = (a, b) => ({ x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) });
const none = (a) => a.r - a.x < 1 || a.b - a.y < 1;
const list = (a) => [round(a.x), round(a.y), round(a.r - a.x), round(a.b - a.y)];
const has = (a, x, y) => x >= a.x && x < a.r && y >= a.y && y < a.b;
function visible(tag) {
  if (!tag.checkVisibility) return true;
  return tag.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
}
function standing(tag) {
  const outer = rectOf(tag);
  const box = { x: outer.x + tag.clientLeft, y: outer.y + tag.clientTop, r: outer.x + tag.clientLeft + tag.clientWidth, b: outer.y + tag.clientTop + tag.clientHeight };
  let clip = cross(box, { x: 0, y: 0, r: innerWidth, b: innerHeight });
  for (let p = tag.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    const c = getComputedStyle(p);
    if (/^(hidden|clip|auto|scroll)/.test(c.overflowX) || /^(hidden|clip|auto|scroll)/.test(c.overflowY)) {
      const o = rectOf(p);
      clip = cross(clip, { x: o.x + p.clientLeft, y: o.y + p.clientTop, r: o.x + p.clientLeft + p.clientWidth, b: o.y + p.clientTop + p.clientHeight });
    }
    if (c.position === 'fixed') break;
  }
  return { box, clip };
}
const seen = (c) => c && c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c);
const paints = (e, c) => seen(c.backgroundColor) || c.backgroundImage !== 'none' || (parseFloat(c.borderTopWidth) > 0 && seen(c.borderTopColor)) || c.boxShadow !== 'none' || /^(IMG|svg|CANVAS|VIDEO|INPUT|BUTTON|TEXTAREA)$/.test(e.tagName)
  || Array.from(e.childNodes).some((n) => n.nodeType === 3 && n.data.trim());

/** Everything the app draws over the tag, as places with the roundness of their corners. */
function covers(tag, clip) {
  const out = []; const known = new Set();
  const add = (e) => {
    if (known.has(e)) return;
    known.add(e);
    const r = cross(rectOf(e), clip);
    if (!none(r)) out.push({ ...r, q: Math.min(40, parseFloat(getComputedStyle(e).borderTopLeftRadius) || 0) });
  };
  const inTag = (x, y) => out.some((o) => has(o, x, y));
  const w = clip.r - clip.x; const h = clip.b - clip.y;
  const nx = Math.min(40, Math.max(2, Math.ceil(w / 40))); const ny = Math.min(50, Math.max(2, Math.ceil(h / 24)));
  for (let j = 0; j <= ny; j++) {
    const y = Math.min(clip.b - 1, clip.y + 1 + (j * (h - 2)) / ny);
    for (let i = 0; i <= nx; i++) {
      const x = Math.min(clip.r - 1, clip.x + 1 + (i * (w - 2)) / nx);
      if (inTag(x, y)) continue;
      let e = document.elementFromPoint(x, y);
      if (!e || e === tag || e.contains(tag)) continue;
      // The whole of the menu, not the button in it that was hit; but not a wrapper that lets the mouse through.
      for (let p = e.parentElement; p && !p.contains(tag) && has(rectOf(p), x, y) && getComputedStyle(p).pointerEvents !== 'none'; p = p.parentElement) e = p;
      add(e);
    }
  }
  // What lets the mouse through is not found that way: notes and marks that lie beside the tag, or beside what holds it.
  let left = 300;
  const walk = (e) => {
    if (left-- <= 0 || known.has(e) || e.tagName === 'WEBVIEW') return;
    const c = getComputedStyle(e);
    if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) === 0) return;
    if (c.pointerEvents === 'none' && paints(e, c) && !none(cross(rectOf(e), clip))) { add(e); return; }
    for (const k of e.children) walk(k);
  };
  for (let n = tag; n && n !== document.documentElement; n = n.parentElement) {
    for (let s = n.parentElement && n.parentElement.firstElementChild; s; s = s.nextElementSibling) {
      if (s === n || known.has(s) || /^(SCRIPT|STYLE|LINK)$/.test(s.tagName)) continue;
      const c = getComputedStyle(s);
      if (c.position === 'static' || (Number(c.zIndex) || 0) < 0) continue;
      if (c.pointerEvents === 'none') walk(s);
    }
  }
  return out;
}
/** Places that do not overlap, since the shell counts a place in two holes as none. */
function apart(places) {
  const done = [];
  for (const p of places.sort((a, b) => (b.r - b.x) * (b.b - b.y) - (a.r - a.x) * (a.b - a.y))) {
    let parts = [p];
    for (const d of done) {
      parts = parts.flatMap((a) => {
        const c = cross(a, d);
        if (none(c)) return [a];
        const cut = [{ x: a.x, y: a.y, r: a.r, b: c.y }, { x: a.x, y: c.b, r: a.r, b: a.b }, { x: a.x, y: c.y, r: c.x, b: c.b }, { x: c.r, y: c.y, r: a.r, b: c.b }];
        return cut.filter((q) => !none(q)).map((q) => ({ ...q, q: 0 }));
      });
    }
    done.push(...parts);
  }
  return done;
}

// ---- the picture under a dialog
function uncover(tag, s) {
  if (!s.shown) return;
  s.shown = false;
  for (const [k, v] of Object.entries(s.was)) tag.style[k] = v;
}
function picture(tag, s) {
  if (s.shown || s.taking) return;
  const id = s.id;
  s.taking = Date.now();
  ipcRenderer.invoke(CH, { op: 'picture', id }).then((url) => {
    s.taking = 0;
    if (s.id !== id || !s.covered || s.shown) return;
    s.was = { backgroundImage: tag.style.backgroundImage, backgroundSize: tag.style.backgroundSize, backgroundRepeat: tag.style.backgroundRepeat };
    Object.assign(tag.style, { backgroundImage: `url("${url}")`, backgroundSize: '100% 100%', backgroundRepeat: 'no-repeat' });
    s.shown = true;
    soon();
  }, () => { s.taking = 0; });
}

let no = 0;
function send(s, m) {
  const text = JSON.stringify(m);
  if (text === s.sent) return false;
  s.sent = text;
  ipcRenderer.send(CH, { op: 'place', id: s.id, no: ++no, ...m });
  return true;
}
function place(tag, s, scan) {
  if (!s.id) return false;
  const { box, clip } = standing(tag);
  if (none(clip) || !visible(tag)) {
    s.covered = false; uncover(tag, s); s.holes = [];
    return send(s, { shown: false, box: none(box) ? s.box || [0, 0, 0, 0] : list(box), clip: [0, 0, 0, 0], vw: innerWidth, through: false, holes: [] });
  }
  s.box = list(box);
  if (scan || !s.holes) s.holes = apart(covers(tag, clip));
  const area = (clip.r - clip.x) * (clip.b - clip.y);
  const under = s.holes.reduce((n, h) => n + (h.r - h.x) * (h.b - h.y), 0);
  const full = under >= area * 0.98;
  if (!s.holes.length) { if (s.covered) { s.covered = false; s.since = 0; } } else if (!s.covered) { s.covered = true; s.since = Date.now(); }
  if (s.covered) picture(tag, s);
  const wait = full && !s.shown && Date.now() - s.since < SHOTS;
  if (wait) setTimeout(soon, 30);
  const sent = send(s, { shown: !full || wait, box: s.box, clip: list(clip), vw: innerWidth, through: getComputedStyle(tag).pointerEvents === 'none', holes: wait ? [] : full ? s.holes.length ? [[...s.box, 0]] : [] : s.holes.map((h) => [...list(h), round(h.q)]) });
  if (!s.covered) uncover(tag, s); // after the shell knows that the guest shows again
  return sent;
}

let asked = false; let scanned = 0; let again = 0; let moving = 0;
function run() {
  asked = false;
  if (!all.size) return;
  const now = Date.now(); const scan = now - scanned >= 80;
  if (scan) scanned = now; else if (!again) again = setTimeout(() => { again = 0; soon(); }, 90);
  let moved = false;
  for (const [tag, s] of all) { try { if (place(tag, s, scan)) moved = true; } catch (e) { console.error(e); } }
  if (moved) moving = now;
  if (now - moving < 300) soon(); // while something slides, every frame
}
function soon() {
  if (asked || !all.size) return;
  asked = true;
  let done = false;
  const go = () => { if (!done) { done = true; run(); } };
  requestAnimationFrame(go);
  setTimeout(go, 60); // a window that is covered draws no frames
}

// ---- watching the page, only once there is a tag
let watching = false; let beat = 0;
function watch() {
  soon();
  if (!beat) beat = setInterval(() => { if (all.size) soon(); else { clearInterval(beat); beat = 0; } }, 500);
  if (watching) return;
  watching = true;
  for (const e of ['scroll', 'transitionrun', 'transitionend', 'animationstart', 'animationend']) addEventListener(e, () => { moving = Date.now(); soon(); }, { capture: true, passive: true });
  addEventListener('resize', soon);
  document.addEventListener('visibilitychange', soon);
}
let started = false;
function start() {
  if (started) return;
  started = true;
  const css = new CSSStyleSheet();
  css.replaceSync(':where(webview){display:inline-flex}:where(webview):focus{outline:none}');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
  new MutationObserver((changes) => {
    let nodes = false;
    for (const c of changes) {
      if (c.type === 'childList') { nodes = true; continue; }
      const s = c.attributeName === 'src' && states.get(c.target);
      if (!s) continue;
      const now = c.target.getAttribute('src');
      if (s.own !== undefined && now === s.own) { s.own = undefined; continue; }
      if (s.id && now) quiet(call(c.target, 'loadURL', [now])); else attach(c.target, s);
    }
    if (nodes) look();
    soon();
  }).observe(document, { childList: true, subtree: true, attributes: true });
}

function install() {
  const make = (tag) => {
    start();
    Object.setPrototypeOf(tag, WebViewTag.prototype);
    const s = { el: ++el, ref: new WeakRef(tag), id: 0, turn: 0, s: {}, sent: '', holes: null };
    states.set(tag, s); away.add(s.ref);
    return tag;
  };
  Object.defineProperty(Document.prototype, 'createElement', { configurable: true, writable: true, value: function createElement(name, o) {
    const e = create.call(this, name, o);
    return e.localName === 'webview' && this === document ? make(e) : e;
  } });
}

module.exports = { install, _parts: { apart, cross, none } };
