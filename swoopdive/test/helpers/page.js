'use strict';
/** A made-up page for the scripts of the website: just as much of a browser as they use, and a clock of its own, so that a minute of the model takes no time. */
const fs = require('fs'); const path = require('path'); const vm = require('vm'); const SITE = path.join(__dirname, '..', '..', 'site');
function page() {
  let now = 0; let id = 0; let timers = []; const heard = {};
  const on = (o) => { const l = {}; o.addEventListener = (k, f) => { (l[k] = l[k] || []).push(f); }; o.fire = (k, e = {}) => { const ev = { type: k, preventDefault() {}, ...e }; for (const f of l[k] || []) f(ev); if (o[`on${k}`]) o[`on${k}`](ev); }; return o; };
  class El {
    constructor(tag) { this.tag = tag; this.kids = []; this.parentNode = null; this.className = ''; this.style = { setProperty() {} }; this.dataset = {}; this.attrs = {}; this.hidden = false; this.value = ''; this.readOnly = false; on(this);
      const names = () => this.className.split(/\s+/).filter(Boolean); this.classList = { add: (...c) => { this.className = [...new Set([...names(), ...c])].join(' '); }, remove: (...c) => { this.className = names().filter((x) => !c.includes(x)).join(' '); }, contains: (c) => names().includes(c), toggle: (c, want = !names().includes(c)) => { this.classList[want ? 'add' : 'remove'](c); return want; } }; }
    put(l) { const r = l.map((k) => { const e = k instanceof El ? k : Object.assign(new El('#text'), { text: String(k) }); e.remove(); e.parentNode = this; return e; }); return r; }
    append(...l) { const r = this.put(l); this.kids.push(...r); } prepend(...l) { const r = this.put(l); this.kids.unshift(...r); } replaceChildren(...l) { this.kids = []; this.append(...l); } after(...l) { const p = this.parentNode; const r = p.put(l); p.kids.splice(p.kids.indexOf(this) + 1, 0, ...r); }
    remove() { if (this.parentNode) this.parentNode.kids = this.parentNode.kids.filter((k) => k !== this); this.parentNode = null; }
    get children() { return this.kids.filter((k) => k.tag !== '#text'); } get firstChild() { return this.kids[0] || null; }
    get textContent() { return this.tag === '#text' ? this.text : this.kids.map((k) => k.textContent).join(''); } set textContent(t) { this.kids = []; if (t !== '') this.append(t); }
    set innerHTML(h) { this.html = h; this.replaceChildren(new El('svg')); } get innerHTML() { return this.html; }
    setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; } removeAttribute(k) { delete this.attrs[k]; }
    querySelectorAll(q) { const fits = (e) => (q[0] === '.' ? e.classList.contains(q.slice(1)) : q[0] === '[' ? q.slice(6, -1) in e.dataset : e.tag === q); return this.kids.flatMap((k) => [...(k.tag !== '#text' && fits(k) ? [k] : []), ...k.querySelectorAll(q)]); }
    querySelector(q) { return this.querySelectorAll(q)[0] || null; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; } get offsetWidth() { return 100; } animate() {} focus() { document.activeElement = this; } click() { this.fire('click'); }
  }
  const body = new El('body'); const ids = {}; const document = on({ activeElement: body, body, createElement: (t) => new El(t), getElementById: (i) => ids[i] || null, querySelector: (q) => (q === '.brand img' ? Object.assign(new El('img'), { src: 'icon.png' }) : body.querySelector(q)), querySelectorAll: (q) => body.querySelectorAll(q) });
  const w = on({ document, innerWidth: 1200, console, Intl, URL, navigator: { userAgent: 'X', maxTouchPoints: 0 }, matchMedia: () => ({ matches: false }), Date: { now: () => now }, setTimeout: (f, ms = 0) => { timers.push({ at: now + ms, f, id: ++id }); return id; }, clearTimeout: (i) => { timers = timers.filter((t) => t.id !== i); } }); w.window = w; w.scrollY = 0;
  const calm = () => new Promise((f) => { setImmediate(f); });
  return { El, body, w, heard, add: (i, tag = 'div') => { const e = new El(tag); ids[i] = e; body.append(e); return e; }, run: (file) => vm.runInNewContext(fs.readFileSync(path.join(SITE, file), 'utf8'), w, { filename: file }),
    /** Lets so much time go by, or until `till` is true. */
    pass: async (ms, till = () => false) => { const end = now + ms; for (;;) { await calm(); if (till()) return true; const t = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]; if (!t) { now = end; await calm(); return till(); } timers = timers.filter((x) => x !== t); now = t.at; t.f(); } } };
}
module.exports = { page };
