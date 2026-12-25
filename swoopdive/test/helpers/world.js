'use strict';
/** A made-up screen with the real tools and the real live loop on it, and a made-up Claude that answers what the test says: for the talk between them. */
require('./seal'); const ROOT = require('node:path').join(__dirname, '../..');
module.exports = () => {
  const { EventEmitter } = require('node:events'); 
  const dd = require(ROOT); const { createSwoopDiveTools } = require(ROOT + '/src/mcp'); const { createClaudeDriver } = require(ROOT + '/src/claude-driver'); const { createChatDriver } = require(ROOT + '/src/chat-driver');
  const APP = { name: 'Shop', bundleId: 'com.example.shop', pid: 5 };
  function screen(items, more = {}) {
    const w = { items, id: 1, changed: Date.now() - 5000, did: [], onDid: null };
    w.set = (it) => { w.items = it; w.id++; w.changed = Date.now(); };
    w.touch = () => { w.id++; w.told = null; w.changed = Date.now(); };
    w.thin = () => { if (w.told == null) w.told = w.id; w.id++; }; // a new picture whose change is too small to be told
    const at = (x, y) => w.items.find((q) => q.kind !== 'text' && Math.abs(q.x - x) <= 40 && Math.abs(q.y - y) <= 12) || w.items.find((q) => Math.abs(q.x - x) <= 40 && Math.abs(q.y - y) <= 12);
    const act = (k) => async (o) => { const hit = o.x != null ? at(o.x, o.y) : null; w.did.push([k, hit ? hit.label : '', o, Date.now()]); if (w.onDid) w.onDid(k, hit, o); return { ok: true }; };
    const native = { hit: async ({ x, y }) => { const c = at(x, y); return c ? { ok: true, hit: true, pid: 5, app: APP, node: { role: c.role || (c.kind === 'button' ? 'AXButton' : c.kind === 'field' ? 'AXTextField' : 'AXStaticText'), title: c.label, x: c.x - 40, y: c.y - 12, w: 80, h: 24 } } : { ok: true, hit: false, app: APP }; },
      clickAt: act('click'), type: act('type'), key: act('key'), scroll: act('scroll'), drag: act('drag'), move: async () => ({ ok: true }), front: async () => APP, activate: async () => ({ ok: true }), stop() {}, 
      watchStatus: async () => ({ ok: true, frameId: w.id, changeId: w.told == null ? w.id : w.told, stillMs: Date.now() - w.changed }) };
    const watcher = { start: async () => ({ ok: true, pointsWidth: 800, pointsHeight: 500 }), stop: async () => ({ ok: true }), status: async () => ({ ok: true, frameId: w.id, changeId: w.told == null ? w.id : w.told, stillMs: Date.now() - w.changed }),
      settle: async ({ since, budgetMs = 300, quietMs = 60 } = {}) => { const t = Date.now(); if (since) { while (Date.now() - t < Math.min(budgetMs, 300) && w.id === since.frameId) await new Promise((r) => setTimeout(r, 10)); return { settled: true, changed: w.id !== since.frameId }; } return { settled: true }; }, lastError: () => '',
      frame: async () => (w.looked = Date.now()) && ({ ok: true, jpeg: 'QUJD', width: 800, height: 500, scale: 1, pointsWidth: 800, pointsHeight: 500, originX: 0, originY: 0, frameId: w.id }) };
    const snap = () => ({ snap: 's', app: APP, focusedWindow: 'Shop', windowFrame: { x: 0, y: 0, w: 800, h: 500 }, windows: [{ frame: { x: 0, y: 0, w: 800, h: 500 } }], secureFrames: [], focus: w.focus || null, stats: {}, away: [], elements: w.items.map((c, i) => ({ index: i, id: `e${i}`, enabled: true, windowIndex: 1, value: '', ...c, frame: { x: c.x - 40, y: c.y - 12, w: 80, h: 24 }, center: { x: c.x, y: c.y } })) });
    const engine = { see: async () => { const s = snap(); return { snapshot: s, text: s.elements.map((e) => `${e.kind} "${e.label}" ${e.value}`).join('\n') }; }, last: snap };
    let input = null; const monitor = { start() {}, stop() {}, on: (f) => { input = f; return () => { input = null; }; } }; w.hand = (kind = 'click') => { if (input) input({ type: 'input', kind }); }; w.esc = () => { if (input) input({ type: 'stop' }); }; // what the person does
    w.signs = []; const badge = { pointer() {}, move() {}, pulse() {}, show: (t) => { w.signs.push(t); }, hide() {}, dim() {}, click() {}, pid: async () => 777 };
    w.parts = { platform: 'darwin', native, watcher, engine, monitor, openApp: async () => {} }; // for a host that makes the tools itself
    const tools = createSwoopDiveTools({ createAgent: dd.createAgent, badge, inWords: true, hostBundle: 'com.example.host', confirm: async () => true, vault: null, agentOptions: w.parts, ...more });
    // log of news waits by the driver
    w.waits = []; const news = tools.news; tools.news = (o = {}) => { const t0 = Date.now(); const r = news(o); if (o.ms) r.done.then((x) => w.waits.push([o.ms, Date.now() - t0, !!x])); return r; };
    w.calls = []; const call = tools.call; tools.call = async (n, a) => { const r = await call(n, a); w.calls.push([n, a, r && r.content && r.content[0].text, r && r.screen]); return r; };
    const begin = tools.begin; tools.begin = (n, a) => { const b = begin(n, a); return { ...b, end: async (x) => { const r = await b.end(x); w.calls.push([n, x, r && r.content && r.content[0].text, r && r.screen]); return r; } }; };
    w.tools = tools; return w;
  }
  /** answers: array of string | async fn(questionText, i) → string. parts: how the answer is cut into deltas ('line' or 'one') */
  function claude(answers, { think = 0 } = {}) {
    const made = []; let n = 0; const asked = [];
    const spawnFn = (cmd, args, opt) => {
      const c = new EventEmitter(); c.heard = []; c.args = args; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdout.setEncoding = c.stderr.setEncoding = () => {};
      const gone = () => { if (!c.dead) { c.dead = true; setImmediate(() => c.emit('close', 0)); } }; const say = (m) => { if (!c.dead) c.stdout.emit('data', `${JSON.stringify(m)}\n`); };
      c.sayText = (t) => { for (const x of t.match(/[^\n]*\n|[^\n]+$/g) || []) say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: x } } }); say({ type: 'result', subtype: 'success', result: t }); };
      const write = (l) => { const m = JSON.parse(l); c.heard.push(m); if (m.type !== 'user') { if (c.onControl) c.onControl(m, say); return; } const q = m.message.content.map((x) => (x.type === 'text' ? x.text : '[PICTURE]')).join('\n'); asked.push(q); const a = answers[Math.min(n++, answers.length - 1)];
        (async () => { const t = typeof a === 'function' ? await a(q, c, say, gone, asked.length) : a; if (typeof t !== 'string') return; if (think) await new Promise((r) => setTimeout(r, think)); c.sayText(t); })(); };
      c.stdin = { on() {}, end() { c.ended = true; gone(); }, write }; c.kill = gone; made.push(c); return c;
    };
    return { made, asked, spawnFn };
  }
  const claudeDriver = (f, tools, o = {}) => createClaudeDriver({ entry: { command: '/x/swoopdive' }, bin: '/x/bin/claude', spawnFn: f.spawnFn, tools: () => tools, hands: 'lines', ...o });
  return { screen, claude, claudeDriver, createChatDriver, createClaudeDriver };
};
module.exports.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const B = (label, x, y, o = {}) => ({ kind: 'button', label, x, y, ...o }); const T = (label, x, y, o = {}) => ({ kind: 'text', label, x, y, ...o });
module.exports.B = B; module.exports.T = T;
