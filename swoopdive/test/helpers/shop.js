'use strict';
/** A made-up browser with the page of a shop in it, as the system tells it: clicks and keys change it. The live loop works on it with the real engine. */
const { computer } = require('./computer'); const { createSwoopDive } = require('../../src/grounding');
const APP = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 };
const field = (title, y, o = {}) => ({ role: 'AXTextField', title, x: 120, y, w: 300, h: 30, value: '', ...o });
const press = (title, y, o = {}) => ({ role: 'AXButton', title, x: 120, y, w: 200, h: 30, ...o });
const words = (value, y, o = {}) => ({ role: 'AXStaticText', title: '', value, x: 120, y, w: 300, h: 20, ...o });
const FORM = () => [field('Card number', 250), field('Name on card', 290), field('Expiry date', 330, { placeholder: 'MM / YY' }), field('Security code', 370, { secure: true })];

/** `onSleep(pc, time)`: something happens while the loop waits. `read`: the words that are read in the picture. `form`: what stands in the frame of the payment service (or in the page itself without `frame`); `page`: what stands around it. */
function shop({ form = FORM(), page = [words('Total €24.90', 100), press('Place order', 620)], url = 'https://shop.example/pay', frame = 'https://pay.example/form', deps = {}, loses = 0, also = {}, onSleep = null, read } = {}) {
  const things = [...page.map((t) => ({ ...t })), ...form.map((t) => ({ ...t, inside: true }))]; const w = { things, url, frame, on: null, open: null, all: false, loses };
  const nodes = () => [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Shop', x: 0, y: 0, w: 1000, h: 800 }, { i: 1, p: 0, d: 1, role: 'AXWebArea', title: 'Shop', url: w.url, x: 0, y: 60, w: 1000, h: 740 }, ...(w.frame ? [{ i: 2, p: 1, d: 2, role: 'AXWebArea', title: '', url: w.frame, x: 100, y: 200, w: 500, h: 320 }] : []),
    ...w.things.map((t, k) => ({ i: 10 + k, p: t.inside && w.frame ? 2 : 1, d: 3, role: t.role, ...(t.secure ? { subrole: 'AXSecureTextField', filled: !!t.value, value: '•'.repeat(t.value.length) } : { value: t.value || '' }), title: t.title, ...(t.placeholder ? { placeholder: t.placeholder } : {}), x: t.x, y: t.y, w: t.w, h: t.h, enabled: true, ...(w.on === t ? { focused: true } : {}) }))];
  const at = (x, y) => w.things.find((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h); const entries = () => (w.open ? w.open.list.map((t, k) => ({ title: t, x: w.open.x, y: w.open.y + 30 + k * 20, w: w.open.w, h: 20, enabled: true })) : []);
  let pc = null; 
  const native = {
    tree: async () => ({ snap: 's', app: APP, focusedWindow: 'Shop', nodes: nodes() }), menus: async () => ({ items: entries() }),
    node: async ({ index }) => ({ ok: true, node: nodes().find((n) => n.i === index), ...nodes().find((n) => n.i === index) }), front: async () => APP,
    hit: async ({ x, y }) => { const t = at(x, y); return t ? { ok: true, hit: true, pid: 7, app: APP, node: { ...nodes()[2 + (w.frame ? 1 : 0) + w.things.indexOf(t)] } } : { ok: true, hit: false, app: APP }; },
    clickAt: async (o) => { pc.calls.push(['click', o]); pc.frame++; pc.still = 0; w.all = false; const e = entries().find((m) => o.x >= m.x && o.x < m.x + m.w && o.y >= m.y && o.y < m.y + m.h); if (e) { w.open.value = e.title; w.open = null; return { ok: true }; } const t = at(o.x, o.y); w.open = t && t.list ? t : null; if (t && /Field|Area|Combo/.test(t.role)) w.on = t; else if (t && !t.list) { w.on = null; pc.pressed = [...(pc.pressed || []), t.title]; if (t.after) t.after(w); } return { ok: true }; },
    type: async (o) => { pc.calls.push(['type', o]); pc.frame++; pc.still = 0; let text = String(o.text); if (w.loses > 0) { w.loses--; text = text.slice(0, -2); } if (!w.on) return { ok: true }; if (w.all) w.on.value = ''; w.all = false; for (const c of text) { if (c === '\n') { pc.pressed = [...(pc.pressed || []), 'return']; continue; } if (w.on.most && w.on.value.replace(/\D/g, '').length >= w.on.most) { const next = w.things[w.things.indexOf(w.on) + 1]; if (!w.on.next || !next) continue; w.on = next; } w.on.value += c; } return { ok: true }; },
    key: async (o) => { pc.calls.push(['key', o]); pc.frame++; pc.still = 0; if (/^(cmd|ctrl)\+a$/.test(o.combo)) w.all = true; else if (/^(delete|backspace)$/.test(o.combo) && w.on) { w.on.value = w.all ? '' : w.on.value.slice(0, -1); w.all = false; } else if (/^(return|enter)$/.test(o.combo)) pc.pressed = [...(pc.pressed || []), 'return']; else if (/^escape$/.test(o.combo)) w.open = null; return { ok: true }; },
    ...also,
  };
  const engine = createSwoopDive({ native }); pc = computer({ front: APP, native, deps: { engine, ...deps }, ...(onSleep ? { onSleep } : {}), ...(read ? { words: read } : {}) }); return Object.assign(pc, { shop: w, engine, value: (title) => (w.things.find((t) => t.title === title) || {}).value, box: (title) => w.things.find((t) => t.title === title), typed: () => pc.calls.filter((c) => c[0] === 'type').map((c) => c[1].text) });
}
module.exports = { shop, field, press, words, FORM, SAFARI: APP };
