'use strict';
/** The person's hand on the mouse is no stop: SwoopDive waits until they let go, says so, and goes on by itself. Only Esc twice and the Stop button end a job. */
const test = require('node:test'); const assert = require('node:assert');
const { computer, button, until, APP } = require('./helpers/computer'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W();
const { createSign } = require('../src/badge'); const text = (r) => r.content.find((c) => c.type === 'text').text; const picture = (r) => r.content.find((c) => c.type === 'image');
const person = () => { let cb = null; return { monitor: { start() {}, stop() {}, on: (f) => { cb = f; return () => {}; } }, hand: (kind = 'click') => cb({ type: 'input', kind }), stop: () => cb({ type: 'stop' }) }; };
const SHOP = () => [B('Cart', 100, 100), B('Reviews', 100, 200), T('Welcome to the shop', 300, 50)]; const clicks = (w) => w.did.filter((d) => d[0] === 'click').map((d) => d[1]);

test('hand: the time they use the mouse does not count: a job of half a minute outlives two minutes of it', async () => {
  const me = person(); let busy = 0; const pc = computer({ controls: [button('Go', 100, 100)], deps: { monitor: me.monitor }, onSleep: (c, t) => { if (busy > t) me.hand('mouse'); } }); pc.maxMs = 30000; await pc.begin('press go');
  busy = pc.now() + 120000; me.hand('mouse'); await until(() => pc.events.some((e) => e.kind === 'resumed'), 20000); assert.ok(pc.now() - 1000 > 120000, 'they were at it for two minutes'); assert.ok(pc.loop.status().running, `the job is still there: ${JSON.stringify((pc.events.find((e) => e.kind === 'ended') || {}).message)}`);
  const r = await pc.do('click', { name: 'Go' }); assert.strictEqual(r.ok, true, r.reason); assert.strictEqual(pc.clicks(), 1); await pc.end();
});

test('hand: while it lasts the person is told again what SwoopDive waits for', async () => {
  const me = person(); let busy = 0; const pc = computer({ controls: [button('Go', 100, 100)], deps: { monitor: me.monitor }, onSleep: (c, t) => { if (busy > t) me.hand('mouse'); } }); await pc.begin('press go');
  busy = pc.now() + 50000; me.hand('mouse'); await until(() => pc.events.some((e) => e.kind === 'resumed'), 20000); const told = pc.events.filter((e) => e.kind === 'paused'); assert.ok(told.length >= 3 && told.length <= 6, `${told.length} times in 50 s`); assert.ok(told.slice(1).every((e) => e.still === true)); await pc.end();
  const shown = []; const sign = createSign({ show: (t) => shown.push(t), dim() {}, pointer() {} }); sign.emit({ kind: 'paused' }); assert.match(shown[0], /^Paused/); assert.match(shown[0], /let go/i); sign.emit({ kind: 'paused', still: true }); assert.match(shown[1], /let go/i);
});

test('hand: a chat is told that its job waits and goes on; a step cut off is no failure, and its answer comes when they have let go', async () => {
  const w = k.screen(SHOP(), { inWords: false, stepMs: 300 }); w.parts.resumeAfterMs = 250; w.onDid = () => w.touch(); await w.tools.call('swoopdive_start', { task: 'open the reviews' });
  let at = true; const busy = (async () => { while (at) { w.hand('mouse'); await sleep(40); } })(); await sleep(60);
  const r = await w.tools.call('swoopdive_step', { action: 'click', name: 'Cart' }); assert.ok(!r.isError, text(r)); assert.match(text(r), /using the mouse or keyboard/i); assert.match(text(r), /no(?:t a)? stop/i); assert.match(text(r), /let go/i); assert.match(text(r), /look/); assert.deepStrictEqual(clicks(w), [], 'and nothing is clicked meanwhile');
  const s = await w.tools.call('swoopdive_step', { action: 'look' }); assert.ok(!s.isError); assert.match(text(s), /let go/i); at = false; await busy; let q = null; for (let i = 0; i < 8 && !(q && picture(q)); i++) q = await w.tools.call('swoopdive_step', { action: 'look' });
  assert.ok(picture(q), text(q)); assert.ok(!q.isError, text(q)); assert.match(text(q), /not done/i); assert.match(text(q), /let go/i); assert.match(text(q), /go on/i);
  const c = await w.tools.call('swoopdive_step', { action: 'click', name: 'Cart' }); assert.match(text(c), /^Done/); assert.deepStrictEqual(clicks(w), ['Cart']); await w.tools.close();
});

test('hand: in the middle of a list of steps the rest is told as not done, without the word of a failure', async () => {
  const w = k.screen(SHOP(), { inWords: false }); w.parts.resumeAfterMs = 150; w.onDid = (kind, hit) => { w.touch(); if (hit && hit.label === 'Cart') w.hand('click'); }; await w.tools.call('swoopdive_start', { task: 'open the reviews' });
  const r = await w.tools.call('swoopdive_steps', { steps: [{ action: 'click', name: 'Cart' }, { action: 'click', name: 'Reviews' }] }); assert.ok(!r.isError, text(r)); assert.match(text(r), /^Step 2 of 2/); assert.match(text(r), /let go/i); assert.ok(picture(r)); assert.deepStrictEqual(clicks(w), ['Cart']);
  await w.tools.call('swoopdive_step', { action: 'click', name: 'Reviews' }); assert.deepStrictEqual(clicks(w), ['Cart', 'Reviews']); await w.tools.close();
});

for (const hands of ['lines', 'calls']) test(`hand: a job of the app goes on to its end, however often they reach for the mouse (${hands})`, async () => {
  const w = k.screen(SHOP(), { stepMs: 1500 }); w.parts.resumeAfterMs = 120; let n = 0; w.onDid = (kind, hit) => { if (hit && hit.label === 'Reviews') w.set([...SHOP(), T('All reviews are open', 300, 90)]); else w.touch(); };
  const data = (j) => `data: ${JSON.stringify(j)}\n\n`; const asked = [];
  const d = k.createChatDriver({ baseUrl: 'https://ai.example.org/v1', apiKey: 'svc_0123456789', model: 'm', tools: () => w.tools, hands, retryMs: 1, fetchFn: async (u, q) => {
    const said = JSON.stringify(JSON.parse(q.body).messages.slice(-2)); asked.push(said); if (n++ < 14) { w.hand('click'); if (n === 3) { const t = setInterval(() => w.hand('mouse'), 40); setTimeout(() => clearInterval(t), 3500); } } // the third time for longer than a step may take
    const paid = clicks(w).includes('Reviews'); const line = paid ? 'done All reviews are open | They are open.\n' : 'click Reviews\n'; const call = { index: 0, id: `c${n}`, function: paid ? { name: 'swoopdive_finish', arguments: JSON.stringify({ result: 'All reviews are open', expect: 'All reviews are open', say: 'They are open.' }) } : { name: 'swoopdive_steps', arguments: JSON.stringify({ steps: [{ action: 'click', name: 'Reviews' }] }) } };
    const first = hands === 'calls' && asked.length === 1; if (first) call.function = { name: 'swoopdive_start', arguments: JSON.stringify({ task: 'open the reviews' }) };
    return new Response(hands === 'lines' ? data({ choices: [{ delta: { content: line }, finish_reason: 'stop' }] }) : data({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] }), { headers: { 'content-type': 'text/event-stream' } }); } });
  const r = await d.run({ task: 'open the reviews', onEvent() {} }); await w.tools.close(); assert.deepStrictEqual([r.status, clicks(w).filter((c) => c === 'Reviews').length], ['done', 1], r.message); assert.ok(asked.slice(1).some((q) => /let go/i.test(q)), 'the AI hears why'); assert.ok(!asked.some((q) => /Still going/.test(q)), 'it is not asked while they are at it');
  assert.ok(!asked.some((q) => /What you try changes nothing|This line did not work/.test(q)), 'and nobody tells it that its way is wrong');
});

test('hand: a chat that thought the job was over goes on with it by its next step', async () => {
  const w = k.screen(SHOP(), { inWords: false, idleMs: 150 }); w.onDid = () => w.touch(); await w.tools.call('swoopdive_start', { task: 'open the reviews' }); await sleep(500);
  const r = await w.tools.call('swoopdive_step', { action: 'click', name: 'Reviews' }); assert.ok(!r.isError, text(r)); assert.deepStrictEqual(clicks(w), ['Reviews']); await w.tools.close();
  const s = k.screen(SHOP(), { inWords: false }); await s.tools.call('swoopdive_start', { task: 'open the reviews' }); s.esc(); await sleep(100); await s.tools.call('swoopdive_step', { action: 'look' }); const no = await s.tools.call('swoopdive_step', { action: 'click', name: 'Reviews' }); assert.strictEqual(no.isError, true, text(no)); assert.deepStrictEqual(clicks(s), [], 'Esc twice is a stop, and stays one'); await s.tools.close();
});

test('hand: what cannot lie under the pointer is not taken for what lies there', async () => {
  // Safari sometimes answers with an empty web area in the corner of the screen, wherever it is asked.
  const stray = { ok: true, hit: true, pid: 7, app: APP, node: { role: 'AXWebArea', title: '', x: 0, y: 480, w: 21, h: 21 } }; const native = { hit: async () => stray, patch: async (o) => (Math.abs(o.x + o.w / 2 - 300) < 40 ? { known: true, diff: 0 } : { known: true, diff: 0.9 }) };
  const pc = computer({ controls: [button('', 300, 200)], native }); const frame = pc.loop && null; await pc.begin('press the picture'); const r = await pc.do('click', { x: 300, y: 200 }); assert.strictEqual(r.ok, true, r.reason); assert.strictEqual(pc.clicks(), 1); assert.doesNotMatch(String(r.under || ''), /web area/); await pc.end(); void frame;
  const care = computer({ controls: [button('Delete all', 300, 200)], native: { hit: async () => stray } }); await care.begin('look at it'); const c = await care.do('click', { x: 300, y: 200 }); assert.match(String(c.under || c.reason), /Delete all/, 'what does lie there is read from the window instead'); await care.end();
});

test('hand: who has SwoopDive wait is not told that they used the mouse, and the job goes on after it', async () => {
  for (const [steps, after] of [[[{ action: 'wait', ms: 300, full: true }, { action: 'click', name: 'Reviews' }], 100], [[{ action: 'click', name: 'Cart' }, { action: 'click', name: 'Reviews' }], 5]]) {
    const w = k.screen(SHOP(), { inWords: false, stepMs: 4000 }); w.onDid = () => w.touch(); await w.tools.call('swoopdive_start', { task: 'open the reviews' }); let said = ''; let then = '';
    try { const step = w.tools.call('swoopdive_steps', { steps }); await sleep(after); await w.tools.hold(true, 'you paused it'); await sleep(300); await w.tools.hold(false); said = text(await step); then = text(await w.tools.call('swoopdive_step', { action: 'click', name: 'Reviews' })); } finally { await w.tools.close(); }
    assert.doesNotMatch(said, /mouse|acted after/); assert.match(said, /had SwoopDive wait just then/); assert.match(then, /^Done/); assert.strictEqual(clicks(w).pop(), 'Reviews');
  }
});

test('hand: after a pause in the middle of a list the steps that are still open are named, in their order and without what is typed', async () => {
  const run = async (steps) => { const w = k.screen(SHOP(), { inWords: false, stepMs: 4000 }); w.onDid = () => w.touch(); await w.tools.call('swoopdive_start', { task: 'open the reviews' });
    try { const step = w.tools.call('swoopdive_steps', { steps }); await sleep(100); await w.tools.hold(true, 'you paused it'); await sleep(300); await w.tools.hold(false); return text(await step); } finally { await w.tools.close(); } };
  const said = await run([{ action: 'wait', ms: 300, full: true }, { action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'I have a bad shoulder' }, { action: 'click', name: 'Reviews' }]);
  assert.match(said, /had SwoopDive wait just then/); assert.match(said, /Still open of these steps, in this order: .*press cmd\+a; type 21 characters; click Reviews\./); assert.doesNotMatch(said, /shoulder/);
  const many = await run([{ action: 'wait', ms: 300, full: true }, ...Array.from({ length: 20 }, () => ({ action: 'click', name: 'Cart' }))]); const at = Number(/^Step (\d+) of 21 /.exec(many)[1]); assert.ok(many.includes(`; and ${21 - at + 1 - 12} more.`), many);
  const last = await run([{ action: 'wait', ms: 300, full: true }]); assert.doesNotMatch(last, /Still open/, 'where nothing comes after it there is nothing to name');
});
