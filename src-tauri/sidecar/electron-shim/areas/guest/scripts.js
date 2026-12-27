'use strict';
// What a guest page carries of the app: three scripts that WebKit puts into it, and the ones that search it. None of them
// gives the page anything. `page` runs in the page's own world, before its scripts; `side` and `ready` in a world of
// their own ("akron"), where alone the way to the app exists (window.webkit.messageHandlers.akron). A page's log goes
// from the first world to the second as an event whose name is made up for this one guest.
// Each function below is sent as text: nothing outside of it exists there.

/* eslint-env browser */

/** In the page's world: what the page logs and where it fails; the clipboard cannot be read; `net`: failed requests too. */
function page(NAME, net) {
  const send = EventTarget.prototype.dispatchEvent; const Ev = CustomEvent; const str = JSON.stringify; const call = Reflect.apply; const E = Error; const S = String;
  const cut = (s) => (s.length > 100000 ? s.slice(0, 100000) : s);
  const tell = (o) => { try { call(send, window, [new Ev(NAME, { detail: str(o) })]); } catch (_) { /* never the page's problem */ } };
  const text = (v) => {
    try {
      if (v instanceof E) return v.stack ? `${v.name}: ${v.message}\n${v.stack}` : S(v);
      return S(v);
    } catch (_) { return Object.prototype.toString.call(v); }
  };
  // Where the page called from: the first line of the stack that belongs to the page. WebKit writes `name@address:line:column`.
  const where = (stack) => {
    for (const l of S(stack || '').split('\n')) {
      const m = /^(?:.*?@)?(.*?):(\d+)(?::\d+)?$/.exec(l);
      if (m && m[1] && !/^user-script:|^\[native/.test(m[1])) return { src: m[1], line: Number(m[2]) };
    }
    return { src: location.href, line: 0 };
  };
  const LEVEL = { debug: 0, log: 1, info: 1, dir: 1, table: 1, trace: 1, warn: 2, error: 3 };
  for (const k of Object.keys(LEVEL)) {
    const own = console[k];
    if (typeof own !== 'function') continue;
    console[k] = { [k](...a) {
      tell({ k: 'console', level: LEVEL[k], text: cut(a.map(text).join(' ')), ...where(new E().stack) });
      return call(own, console, a);
    } }[k];
  }
  const assert = console.assert;
  console.assert = function (ok, ...a) {
    if (!ok) tell({ k: 'console', level: 3, text: cut(`Assertion failed: ${a.map(text).join(' ')}`), ...where(new E().stack) });
    return call(assert, console, [ok, ...a]);
  };
  addEventListener('error', (e) => {
    if (e instanceof ErrorEvent) {
      tell({ k: 'console', level: 3, text: cut(`Uncaught ${e.message}`), src: e.filename || location.href, line: e.lineno || 0 });
      return;
    }
    const t = e.target;
    if (!t || t === window || !t.tagName) return;
    const url = t.currentSrc || t.src || t.href || '';
    tell({ k: 'console', level: 3, text: 'Failed to load resource', src: S(url), line: 0 });
    if (net && !/^(data|blob):/i.test(url)) tell({ k: 'net', url: S(url), method: 'GET', type: { IMG: 'Image', SCRIPT: 'Script', LINK: 'Stylesheet', VIDEO: 'Media', AUDIO: 'Media', SOURCE: 'Media', IFRAME: 'Document' }[t.tagName] || 'Other', error: 'net::ERR_FAILED' });
  }, true);
  addEventListener('unhandledrejection', (e) => {
    tell({ k: 'console', level: 3, text: cut(`Uncaught (in promise) ${text(e.reason)}`), src: location.href, line: 0 });
  });
  addEventListener('securitypolicyviolation', (e) => {
    tell({ k: 'console', level: 3, text: `Refused to load '${e.blockedURI}' because it violates the page's own rule "${e.violatedDirective}"`, src: e.sourceFile || location.href, line: e.lineNumber || 0 });
  }, true);
  // Reading the clipboard is refused, as in Electron (electron/window-security.js); writing it after a click works.
  if (window.Clipboard) {
    const no = () => Promise.reject(new DOMException('Read permission denied.', 'NotAllowedError'));
    for (const k of ['read', 'readText']) {
      try { Object.defineProperty(Clipboard.prototype, k, { value: { [k]() { return no(); } }[k], configurable: false, writable: false }); } catch (_) { /* already so */ }
    }
  }
  if (!net) return;
  // A picture that is not part of the document (new Image().src = …) fails where nobody hears it.
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'); const heard = new WeakSet();
  if (src && src.set) {
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) {
      if (!heard.has(this)) {
        heard.add(this);
        this.addEventListener('error', () => { const url = S(this.src); if (!this.isConnected && !/^(data|blob):/i.test(url)) tell({ k: 'net', url, method: 'GET', type: 'Image', error: 'net::ERR_FAILED' }); });
      }
      call(src.set, this, [v]);
    } });
  }
  const full = (u) => { try { return new URL(S(u), document.baseURI).href; } catch (_) { return S(u); } };
  const own = window.fetch;
  window.fetch = { fetch(input, init) {
    const url = full(input && input.url ? input.url : input); const method = S((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    return call(own, this === undefined ? window : this, [input, init]).then((r) => {
      if (r && r.status >= 400) tell({ k: 'net', url: r.url || url, method, type: 'Fetch', status: r.status, statusText: r.statusText });
      return r;
    }, (err) => {
      tell({ k: 'net', url, method, type: 'Fetch', error: err && err.name === 'AbortError' ? 'net::ERR_ABORTED' : 'net::ERR_FAILED' });
      throw err;
    });
  } }.fetch;
  const X = XMLHttpRequest.prototype; const { open, send: go } = X; const known = new WeakMap();
  X.open = { open(m, u, ...rest) { known.set(this, { method: S(m).toUpperCase(), url: full(u) }); return call(open, this, [m, u, ...rest]); } }.open;
  X.send = { send(...a) {
    const i = known.get(this) || {}; let aborted = false;
    this.addEventListener('abort', () => { aborted = true; });
    this.addEventListener('loadend', () => {
      if (aborted) return;
      if (this.status >= 400) tell({ k: 'net', url: this.responseURL || i.url, method: i.method, type: 'XHR', status: this.status, statusText: this.statusText });
      else if (this.status === 0) tell({ k: 'net', url: i.url, method: i.method, type: 'XHR', error: 'net::ERR_FAILED' });
    });
    return call(go, this, a);
  } }.send;
}

/** In the world of its own: hands the page's log on, and tells what a right-click was on. */
function side(NAME) {
  const post = (o) => { try { window.webkit.messageHandlers.akron.postMessage(typeof o === 'string' ? o : JSON.stringify(o)); } catch (_) { /* the app is going */ } };
  window.addEventListener(NAME, (e) => { e.stopImmediatePropagation(); if (typeof e.detail === 'string' && /^\{"k":"(console|net)"/.test(e.detail)) post(e.detail); }, true);
  window.addEventListener('contextmenu', (e) => {
    const path = e.composedPath(); const el = path.find((n) => n instanceof Element) || document.body;
    setTimeout(() => { // the page's own menu goes first
      if (e.defaultPrevented) return;
      const link = path.find((n) => n instanceof HTMLAnchorElement && n.href);
      const media = path.find((n) => n instanceof HTMLImageElement || n instanceof HTMLVideoElement || n instanceof HTMLAudioElement);
      const field = el.closest && el.closest('input, textarea');
      const typed = field && (field instanceof HTMLTextAreaElement || /^(text|search|url|tel|email|password|number|)$/i.test(field.type));
      const editable = Boolean((typed && !field.readOnly && !field.disabled) || el.isContentEditable);
      let sel = '';
      try { sel = typed ? (field.type === 'password' ? '' : field.value.slice(field.selectionStart, field.selectionEnd)) : String(window.getSelection()); } catch (_) { sel = ''; }
      const some = Boolean(sel) || Boolean(typed && field.selectionStart !== field.selectionEnd);
      post({ k: 'menu', v: {
        x: Math.round(e.clientX), y: Math.round(e.clientY), pageURL: location.href, frameURL: location.href,
        linkURL: link ? link.href : '', linkText: link ? link.innerText.slice(0, 1000) : '',
        srcURL: media ? (media.currentSrc || media.src || '') : '', mediaType: !media ? 'none' : media.tagName === 'IMG' ? 'image' : media.tagName.toLowerCase(),
        hasImageContents: Boolean(media && media.tagName === 'IMG' && media.naturalWidth), selectionText: sel.slice(0, 100000), isEditable: editable, misspelledWord: '', dictionarySuggestions: [],
        editFlags: { canUndo: editable, canRedo: editable, canCut: editable && some, canCopy: some, canPaste: editable, canDelete: editable && some, canSelectAll: true, canEditRichly: el.isContentEditable === true },
      } });
    }, 0);
  }, true);
}

function ready() { window.webkit.messageHandlers.akron.postMessage('{"k":"ready"}'); }

/**
 * Find in page: every place of the text, all of them marked and the current one apart, as far as the CSS Custom Highlight
 * API exists (Safari 17.2); without it the current one is selected. Answers `{ matches, activeMatchOrdinal }`.
 */
function find(text, first, forward) {
  const st = window.__akronFind || (window.__akronFind = { at: -1, list: [], text: null });
  const css = window.CSS && CSS.highlights && typeof Highlight === 'function';
  if (first || st.text !== text) {
    const list = []; const want = text.toLocaleLowerCase();
    const walk = (root) => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, { acceptNode(n) {
        if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME|OBJECT)$/.test(n.tagName)) return NodeFilter.FILTER_REJECT;
        if (n.checkVisibility && !n.checkVisibility({ visibilityProperty: true }) && getComputedStyle(n).display !== 'contents') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      } });
      // Runs of text that belong to one block are searched together, so a word with a bold letter is found.
      let run = []; let block = null;
      const search = () => {
        const all = run.map((n) => n.data).join(''); const low = all.toLocaleLowerCase();
        if (low.length === all.length) {
          for (let i = low.indexOf(want); i >= 0 && list.length < 5000; i = low.indexOf(want, i + want.length)) {
            const r = document.createRange(); let pos = 0; let open = false;
            for (const n of run) {
              const end = pos + n.data.length;
              if (!open && i < end) { r.setStart(n, i - pos); open = true; }
              if (open && i + want.length <= end) { r.setEnd(n, i + want.length - pos); break; }
              pos = end;
            }
            if (r.getClientRects().length) list.push(r);
          }
        }
        run = [];
      };
      const blockOf = (n) => { let e = n.parentElement; while (e && /^(inline|contents)/.test(getComputedStyle(e).display) && e.parentElement) e = e.parentElement; return e; };
      for (let n = w.nextNode(); n; n = w.nextNode()) { const b = blockOf(n); if (b !== block) { search(); block = b; } run.push(n); }
      search();
    };
    if (want && document.body) walk(document.body);
    const top = list.findIndex((r) => { const b = r.getBoundingClientRect(); return b.bottom > 0; });
    Object.assign(st, { text, list, at: list.length ? (forward ? Math.max(0, top) : list.length - 1) : -1 });
  } else if (st.list.length) {
    st.at = (st.at + (forward ? 1 : -1) + st.list.length) % st.list.length;
  }
  const now = st.list[st.at];
  if (css) {
    if (!st.sheet) { st.sheet = new CSSStyleSheet(); st.sheet.replaceSync('::highlight(akron-find){background:#ffe066;color:#000}::highlight(akron-find-now){background:#ff9632;color:#000}'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, st.sheet]; }
    CSS.highlights.set('akron-find', new Highlight(...st.list.filter((r) => r !== now)));
    CSS.highlights.set('akron-find-now', now ? new Highlight(now) : new Highlight());
  } else if (now) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(now); }
  if (now) {
    const b = now.getBoundingClientRect();
    if (b.top < 0 || b.bottom > innerHeight || b.left < 0 || b.right > innerWidth) { const e = now.startContainer.parentElement; if (e) e.scrollIntoView({ block: 'center', inline: 'nearest' }); }
  }
  return { matches: st.list.length, activeMatchOrdinal: st.at + 1 };
}

function findEnd(keep) {
  const st = window.__akronFind;
  if (window.CSS && CSS.highlights) { CSS.highlights.delete('akron-find'); CSS.highlights.delete('akron-find-now'); }
  if (st && keep && st.list[st.at]) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(st.list[st.at]); }
  delete window.__akronFind;
}

/** A script's value as text in the form of bridge/codec.js. What Electron cannot copy either (a node of the page) is refused. */
function wire(top) {
  const T = '\u0000t';
  const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const seen = [];
  const go = (v, deep) => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (v === undefined) return { [T]: 'undef' };
    if (typeof v === 'number') return Number.isFinite(v) ? v : { [T]: 'num', d: String(v) };
    if (typeof v === 'bigint') return { [T]: 'big', d: String(v) };
    if (typeof v === 'function') return deep ? undefined : { [T]: 'undef' };
    if (typeof v === 'symbol' || deep > 200 || (typeof Node === 'function' && v instanceof Node) || v === window) throw new Error('An object could not be cloned.');
    if (ArrayBuffer.isView(v)) { const k = Object.prototype.toString.call(v).slice(8, -1); const d = b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); return k === 'Uint8Array' ? { [T]: 'u8', d } : { [T]: 'view', k, d }; }
    if (v instanceof ArrayBuffer) return { [T]: 'ab', d: b64(new Uint8Array(v)) };
    if (v instanceof Date) return { [T]: 'date', d: v.getTime() };
    if (v instanceof RegExp) return { [T]: 're', d: v.source, f: v.flags };
    if (v instanceof Error) return { [T]: 'err', name: String(v.name), message: String(v.message), stack: String(v.stack || '') };
    if (seen.includes(v)) throw new Error('An object could not be cloned.');
    seen.push(v);
    let out;
    if (v instanceof Map) out = { [T]: 'map', d: Array.from(v, ([k, x]) => [go(k, deep + 1), go(x, deep + 1)]) };
    else if (v instanceof Set) out = { [T]: 'set', d: Array.from(v, (x) => go(x, deep + 1)) };
    else if (Array.isArray(v)) out = Array.from(v, (x) => { const y = go(x, deep + 1); return y === undefined ? null : y; });
    else { out = {}; for (const k of Object.keys(v)) { if (v[k] === undefined) continue; const y = go(v[k], deep + 1); if (y !== undefined) out[k] = y; } }
    seen.pop();
    return out;
  };
  return JSON.stringify([go(top, 0)]);
}

const vm = require('vm');
const compiles = (s) => { try { new vm.Script(s); return true; } catch (_) { return false; } };
const isValue = (c) => compiles(`(async()=>(\n${c}\n))`);
const KEY = '__akronValue';
const await_ = (value) => `const w = ${wire}; try { return w(await (\n${value}\n)); } catch (e) { return '!' + w(e); }`;

/**
 * How WebKit has to be asked for the value of `code`, as Electron's executeJavaScript gives it: the value of the last
 * statement, and what a promise ends with. A single value needs one step. A program needs two: first the program itself,
 * its last value put aside, then that value waited for. `raw`: run as it stands; only a plain value comes back.
 */
function shape(code) {
  const c = String(code).replace(/[\s;]+$/, '');
  if (!c) return { value: await_('undefined') };
  if (!/^(async\s+)?function\b|^class\b/.test(c) && isValue(c)) return { value: await_(c) };
  // The longest end of the program that is one value: a shorter one could be half of it.
  let cut = -1;
  for (let i = c.length - 1, n = 0; i > 0 && n < 400; i--) {
    if (c[i] !== ';' && c[i] !== '\n' && c[i] !== '}') continue;
    n++;
    const end = c.slice(i + 1).trim();
    if (end && !/^(async\s+)?function\b|^class\b/.test(end) && isValue(end) && compiles(c.slice(0, i + 1))) cut = i;
  }
  if (cut < 0) return { raw: c };
  return { raw: `${c.slice(0, cut + 1)}\n;globalThis.${KEY}=(async()=>(\n${c.slice(cut + 1)}\n))();0`, value: await_(`(() => { const v = globalThis.${KEY}; delete globalThis.${KEY}; return v; })()`) };
}

const run = (fn, ...a) => `(${fn})(${a.map((x) => JSON.stringify(x === undefined ? null : x)).join(',')})`;

module.exports = {
  page: (name, net) => run(page, name, Boolean(net)),
  side: (name) => run(side, name),
  ready: () => run(ready),
  find: (text, first, forward) => run(find, String(text), Boolean(first), forward !== false),
  findEnd: (keep) => run(findEnd, Boolean(keep)),
  shape,
};
