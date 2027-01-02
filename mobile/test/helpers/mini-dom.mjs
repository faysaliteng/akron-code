// As much of a browser's page as the phone screens need to run in Node: elements in a tree, innerHTML, simple selectors,
// events. No layout: a test sets scrollHeight and clientHeight itself. What only a real browser shows is checked by
// mobile/e2e on GitHub's machines.
const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr', 'path', 'circle', 'rect']);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, n) => ENT[n]);
const encode = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class Text { constructor(t) { this.data = String(t); this.parentNode = null; } get textContent() { return this.data; } get html() { return encode(this.data); } remove() { detach(this); } }
function detach(n) { const p = n.parentNode; if (p) p.childNodes.splice(p.childNodes.indexOf(n), 1); n.parentNode = null; }

/** One simple selector (tag, #id, .class, [attr], [attr="x"], in any mix) against an element. */
function fits(el, sel) {
  const parts = sel.match(/^[a-z][\w-]*|#[\w-]+|\.[\w-]+|\[[^\]]+\]/gi) || [];
  return parts.length > 0 && parts.join('') === sel && parts.every((p) => {
    if (p[0] === '#') return el.id === p.slice(1);
    if (p[0] === '.') return el.classList.contains(p.slice(1));
    if (p[0] === '[') { const m = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(p); return el.hasAttribute(m[1]) && (m[2] === undefined || el.getAttribute(m[1]) === m[2]); }
    return el.tagName === p.toUpperCase();
  });
}
function matches(el, selector) {
  return selector.split(',').some((one) => {
    const steps = one.trim().split(/\s+(?![^[]*\])/); let at = el;
    if (!fits(at, steps.pop())) return false;
    while (steps.length) { const want = steps.pop(); if (want === '>') { at = at.parentNode; if (!at || !fits(at, steps.pop())) return false; continue; } do { at = at.parentNode; } while (at && !fits(at, want)); if (!at) return false; }
    return true;
  });
}

export class El extends EventTarget {
  constructor(tag, doc) { super(); this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.childNodes = []; this.parentNode = null; this.attrs = new Map(); this.style = Object.defineProperty({}, 'setProperty', { value(k, v) { this[k] = String(v); } }); this.value = ''; this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; this.clientWidth = 300; this.disabled = false; this.open = false; }
  get children() { return this.childNodes.filter((n) => n instanceof El); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.documentElement; }
  get id() { return this.getAttribute('id') || ''; } set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; } set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); } set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get href() { return this.getAttribute('href') || ''; } set href(v) { this.setAttribute('href', v); }
  get checked() { return this.hasAttribute('checked'); } set checked(v) { if (v) this.setAttribute('checked', ''); else this.removeAttribute('checked'); }
  get classList() {
    const all = () => this.className.split(/\s+/).filter(Boolean); const set = (l) => { this.className = [...new Set(l)].join(' '); };
    return { contains: (c) => all().includes(c), add: (...c) => set([...all(), ...c]), remove: (...c) => set(all().filter((x) => !c.includes(x))), toggle: (c, on = !all().includes(c)) => { set(on ? [...all(), c] : all().filter((x) => x !== c)); return on; } };
  }
  get dataset() { const el = this; return new Proxy({}, { get: (_, k) => { for (const [a, v] of el.attrs) if (a.startsWith('data-') && camel(a.slice(5)) === k) return v; return undefined; }, set: (_, k, v) => { el.setAttribute(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, v); return true; } }); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); } getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; } hasAttribute(k) { return this.attrs.has(k); } removeAttribute(k) { this.attrs.delete(k); }
  appendChild(n) { return this.insertBefore(n, null); }
  append(...ns) { for (const n of ns) this.appendChild(typeof n === 'string' ? new Text(n) : n); }
  prepend(...ns) { const first = this.childNodes[0] || null; for (const n of ns) this.insertBefore(typeof n === 'string' ? new Text(n) : n, first); }
  insertBefore(n, ref) { detach(n); const at = ref ? this.childNodes.indexOf(ref) : this.childNodes.length; if (at < 0) throw new Error('insertBefore: not a child'); this.childNodes.splice(at, 0, n); n.parentNode = this; return n; }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) detach(c); this.append(...ns); }
  remove() { detach(this); }
  contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); } set textContent(t) { this.replaceChildren(...(t ? [String(t)] : [])); }
  get html() { const t = this.tagName.toLowerCase(); const a = [...this.attrs].map(([k, v]) => ` ${k}="${v}"`).join(''); return VOID.has(t) ? `<${t}${a}>` : `<${t}${a}>${this.innerHTML}</${t}>`; }
  get innerHTML() { return this.childNodes.map((n) => n.html).join(''); }
  set innerHTML(h) { for (const c of [...this.childNodes]) detach(c); parseInto(this, String(h)); }
  insertAdjacentHTML(where, h) { const t = new El('template', this.ownerDocument); parseInto(t, h); const first = where === 'afterbegin' ? this.childNodes[0] || null : null; for (const c of [...t.childNodes]) this.insertBefore(c, first); }
  querySelectorAll(s) { const out = []; const walk = (n) => { for (const c of n.children) { if (matches(c, s)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
  click() { if (this.disabled) return undefined; const e = new Event('click', { cancelable: true }); this.dispatchEvent(e); return this.onclick ? this.onclick(e) : undefined; }
  getContext() { return { measureText: (t) => ({ width: t.length * 8 }) }; }
  getBoundingClientRect() { return { x: 0, y: 0, width: 0, height: 0 }; }
}
function parseInto(root, html) {
  let at = root;
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-z][\w-]*)>|<([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
    if (m[1]) { let n = at; while (n && n !== root && n.tagName !== m[1].toUpperCase()) n = n.parentNode; if (n && n !== root) at = n.parentNode; }
    else if (m[2]) {
      const el = new El(m[2], root.ownerDocument); for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) el.attrs.set(a[1], decode(a[2] || ''));
      if (el.hasAttribute('value')) el.value = el.getAttribute('value'); if (el.hasAttribute('open')) el.open = true;
      at.appendChild(el); if (!VOID.has(m[2].toLowerCase()) && !/\/>$/.test(m[0])) at = el;
    } else if (m[4]) at.appendChild(new Text(decode(m[4])));
  }
}
export function makeDocument(html) {
  const doc = new EventTarget(); doc.hidden = false; doc.visibilityState = 'visible'; doc.readyState = 'complete'; doc.activeElement = null;
  doc.createElement = (t) => new El(t, doc); doc.createTextNode = (t) => new Text(t);
  doc.documentElement = new El('html', doc); parseInto(doc.documentElement, html.replace(/<\/?html[^>]*>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, ''));
  doc.head = doc.documentElement.querySelector('head'); doc.body = doc.documentElement.querySelector('body');
  doc.getElementById = (id) => doc.documentElement.querySelectorAll(`#${id}`)[0] || null;
  doc.querySelector = (s) => doc.documentElement.querySelector(s); doc.querySelectorAll = (s) => doc.documentElement.querySelectorAll(s);
  return doc;
}
