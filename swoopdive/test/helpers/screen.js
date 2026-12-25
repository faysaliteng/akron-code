'use strict';
/** A made-up screen with the real tools and the real live loop on it: pages, forms and lists that change when they are clicked. */
require('./seal');
const dd = require('../..'); const { createSwoopDiveTools } = require('../../src/mcp'); const { buildSnapshot, renderSnapshot } = require('../../src/ax-snapshot'); const { createWatcher } = require('../../src/watch');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** controls(): [{role,title,value,x,y,w,h,focused,secure,enabled}] in screen points */
function ui({ app = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }, controls, onClick = () => {}, onType = () => {}, onKey = () => {}, ocr = null, W = 1200, H = 800, picScale = 1, inWords = false, jpeg = 'QUJD', agentOptions = {}, patch = null, stepMs = 45000, lines = null, title = 'Page' }) {
  let frame = 1; let changedAt = Date.now() - 5000; const u = { did: [], log: [] };
  u.changed = () => { frame++; changedAt = Date.now(); };
  const all = () => (typeof controls === 'function' ? controls() : controls);
  const named = () => (typeof title === 'function' ? title() : title);
  const nodes = () => { const out = [{ i: 0, p: -1, role: 'AXWindow', title: named(), x: 0, y: 0, w: W, h: H }]; for (const c of all()) out.push({ i: out.length, p: 0, enabled: true, actions: /Button|Link|MenuItem|CheckBox/.test(c.role) ? ['Press'] : [], ...c }); return out; };
  const see = () => { const s = buildSnapshot({ snap: 's' + frame, nodes: nodes(), app, focusedWindow: named(), focusKnown: true }, { maxElements: 500 }); return { snapshot: s, text: renderSnapshot(s) }; };
  const at = (x, y) => { const l = all().filter((c) => x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h).sort((a, b) => a.w * a.h - b.w * b.h); return l[0] || null; };
  const native = {
    hit: async ({ x, y }) => { const c = at(x, y); return { ok: true, hit: true, app, pid: app.pid, node: c ? { role: c.role, title: c.title || '', value: c.value || '', x: c.x, y: c.y, w: c.w, h: c.h, subrole: c.subrole } : { role: 'AXWebArea', title: 'Page', x: 0, y: 0, w: W, h: H } }; },
    front: async () => ({ front: app }), activate: async () => ({ ok: true }), move: async () => ({ ok: true }),
    clickAt: async (o) => { const c = at(o.x, o.y); u.did.push(['click', c ? c.title : '', o.x, o.y, Date.now()]); onClick(c, o, u); return { ok: true }; },
    type: async ({ text }) => { u.did.push(['type', text]); onType(text, u); return { ok: true }; },
    key: async ({ combo }) => { u.did.push(['key', combo]); onKey(combo, u); return { ok: true }; },
    scroll: async (o) => { u.did.push(['scroll', o]); return { ok: true }; }, drag: async (o) => { u.did.push(['drag', o]); return { ok: true }; },
    watchStart: async () => ({ ok: true, scope: 'display', pointsWidth: W, pointsHeight: H }), watchStop: async () => ({ ok: true }),
    watchStatus: async () => ({ ok: true, frameId: frame, changeId: frame, stillMs: Date.now() - changedAt }),
    frame: async (o) => { const g = o.region; const w = g ? g.w : W; const h = g ? g.h : H; const k = g ? 768 / Math.min(w, h) : picScale; return { ok: true, jpeg: typeof jpeg === 'function' ? jpeg() : jpeg, width: Math.round(w * k), height: Math.round(h * k), scale: k, pointsWidth: w, pointsHeight: h, originX: g ? g.x : 0, originY: g ? g.y : 0, frameId: frame }; },
    ...(ocr ? { ocr: async (o) => ({ ok: true, lines: ocr(o) }) } : {}), ...(patch ? { patch } : {}), stop() {},
  };
  const engine = { see: async () => see(), last: () => see().snapshot };
  const watcher = createWatcher({ native });
  const badge = { pointer() {}, move() {}, pulse() {}, show(t) { u.log.push(t); }, hide() {}, dim() {}, click() {}, pid: async () => 0 };
  u.tools = createSwoopDiveTools({ createAgent: dd.createAgent, badge, stepMs, hostBundle: 'x.host', inWords, agentOptions: { platform: 'darwin', native, watcher, engine, monitor: { start() {}, stop() {}, on: () => () => {} }, vault: null, openApp: async () => null, openTerminal: async () => null, ...agentOptions } });
  u.native = native; u.see = see; u.at = at; u.watcher = watcher;
  return u;
}
const text = (r) => (r && r.content ? r.content[0].text : String(r));
const B = (title, x, y, w = 100, h = 28) => ({ role: 'AXButton', title, x, y, w, h }); const T = (value, x, y, w = 100, h = 24) => ({ role: 'AXStaticText', value, x, y, w, h });
module.exports = { ui, text, sleep, B, T };
