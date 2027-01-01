'use strict';
/** A made-up computer with the live loop on it, for tests that need no screen. */
const { createLiveLoop } = require('../../src/live-loop');
const gate = require('../../src/gate');

const tick = () => new Promise((r) => setImmediate(r));
const until = async (f, n = 4000) => { for (let i = 0; i < n; i++) { if (f()) return true; await tick(); } return false; };
const APP = { name: 'Fake', bundleId: 'com.fake', pid: 7 };
const WINDOW = { x: 0, y: 0, w: 800, h: 500 };

/** A made-up computer: `controls` are what the front window shows; every sleep moves its clock. */
function computer({ controls = [], front = APP, focus = null, deps = {}, native: more = {}, session = {}, onSleep = () => {}, words, changes = true } = {}) {
  let t = 1000; const now = () => t;
  const pc = { controls, front, focus, calls: [], frame: 1, still: 5000, events: [], results: [], frames: [], texts: [] };
  const see = () => ({ snap: 's1', ...(pc.titled ? { focusedWindow: pc.titled } : {}), app: pc.front, ...(pc.page ? { page: pc.page } : {}), windowFrame: pc.window || WINDOW, windows: [{ frame: pc.window || WINDOW, ...(pc.title ? { title: pc.title } : {}) }, ...(pc.popups || [])], focus: pc.focus, sheet: pc.sheet || null, ...(pc.offers ? { offers: pc.offers } : {}), away: pc.away || [], stats: {}, secureFrames: [],
    elements: pc.controls.map((c, i) => ({ index: i, enabled: true, windowIndex: 1, value: '', ...c, frame: c.big ? { x: c.x - 300, y: c.y - 200, w: 600, h: 400 } : c.w ? { x: c.x - c.w / 2, y: c.y - c.h / 2, w: c.w, h: c.h } : { x: c.x - 10, y: c.y - 10, w: 20, h: 20 }, center: { x: c.x, y: c.y } })) });
  const act = (name) => async (o) => { pc.calls.push([name, o]); if (changes) { pc.frame++; pc.still = 0; } pc.after && pc.after(name, o); return { ok: true }; };
  const native = {
    hit: async ({ x, y }) => { const q = pc.asks && pc.asks.box; if (q && x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h) return { ok: true, hit: false, asks: true, app: pc.front }; const c = pc.controls.find((q) => Math.abs(q.x - x) <= 10 && Math.abs(q.y - y) <= 10); return c ? { ok: true, hit: true, pid: 7, app: c.app || APP, node: { role: c.role || 'AXButton', title: c.label, ...(c.w ? { x: c.x - c.w / 2, y: c.y - c.h / 2, w: c.w, h: c.h } : { x: c.x - 10, y: c.y - 10, w: 20, h: 20 }) } } : { ok: true, hit: false, app: APP }; },
    front: async () => pc.front, activate: async (a) => { pc.calls.push(['activate', a]); pc.front = APP; pc.after && pc.after('activate'); return { ok: true }; },
    clickAt: act('click'), type: act('type'), key: act('key'), scroll: act('scroll'), drag: act('drag'), move: async () => ({ ok: true }), ...more,
  };
  let told = null; // `pc.asks`: { id, keys, box }, a question of the system that lies open
  const watcher = { start: async () => ({ ok: true, pointsWidth: 800, pointsHeight: 500 }), stop: async () => ({}), lastError: () => '', words,
    status: async () => { if (told) told(pc.asks ? { id: pc.asks.id, keys: !!pc.asks.keys } : null); return { frameId: pc.frame, stillMs: pc.still }; }, onAsks: (f) => { told = f; }, frame: async (o) => (pc.shot = o, pc.onShot && pc.onShot(o), { jpeg: pc.jpeg ? pc.jpeg(o) : 'QUJD', width: 800, height: 500, scale: 1, pointsWidth: 800, pointsHeight: 500, frameId: pc.frame, capturedAt: t }),
    settle: async (o) => { pc.settled = o; pc.still = 500; return o.since ? { settled: true, changed: pc.frame !== o.since.frameId } : { settled: true }; } };
  let onEvent = null;
  const s = { backend: 'fake', closer: false, looked: true, patient: true, pictureFirst: true, sendFrame: (j, m) => pc.frames.push(m), sendText: (x) => pc.texts.push(x), sendToolResults: (l) => pc.results.push(...l.map((x) => x.result)), sendToolResult: (x) => pc.results.push(x.result), close() {}, ...session };
  const loop = createLiveLoop({ approvals: 'task', native, watcher, gate, grants: { allows: () => true, grant() {} }, confirm: async () => { pc.asked = (pc.asked || 0) + 1; return false; }, platform: 'darwin', now,
    engine: { see: async (o = {}) => { const v = see(); pc.seen = { ...v, at: now() }; if (pc.slow) { v.stats = { elapsedMs: 900, timedOut: !!o.budgetMs }; pc.reads = [...(pc.reads || []), o.budgetMs || 0]; if (o.budgetMs) v.elements = v.elements.filter((e) => !pc.slow.includes(e.label)); } return { snapshot: v, text: v.elements.map((e) => `${e.id ? `[${e.id}] ` : ''}${e.kind} "${e.label}" ${e.value}${pc.listed ? ` (${e.frame.x},${e.frame.y} ${e.frame.w}×${e.frame.h}) w${e.windowIndex}` : ''}`).join('\n') }; }, last: () => (pc.remembers ? pc.seen : see()) },
    emit: (e) => pc.events.push(e), sleep: async (ms) => { t += ms; pc.still += ms; onSleep(pc, t); await tick(); }, ...deps });
  return Object.assign(pc, { loop, now, begin: async (task) => { pc.run = loop.run({ task, ...(pc.runMode ? { mode: pc.runMode } : {}), ...(pc.maxMs ? { maxMs: pc.maxMs } : {}), openSession: async (o) => { onEvent = o.onEvent; return s; } }); await until(() => pc.texts.length); },
    do: async (name, args = {}) => { const n = pc.results.length; onEvent({ kind: 'toolCall', id: `c${n}`, name, args: { frame_id: pc.frames[pc.frames.length - 1].frameId, ...args } }); await until(() => pc.results.length > n || !loop.status().running); return pc.results[pc.results.length - 1]; },
    clicks: () => pc.calls.filter((c) => c[0] === 'click').length, end: async () => { loop.stop(); return pc.run; } });
}
const button = (label, x, y, o = {}) => ({ kind: 'button', label, x, y, ...o });

module.exports = { computer, button, until, tick, APP, WINDOW };
