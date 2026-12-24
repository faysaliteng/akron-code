'use strict';
/** The box beside the work: it tells the next moves, and while the user writes in it SwoopDive's hands rest, so that no key of its own lands there. */
const test = require('node:test'); const assert = require('node:assert');
const { computer, button, until } = require('./helpers/computer'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W();
const SHOP = () => [B('Cart', 100, 100), B('Reviews', 100, 200), T('Welcome to the shop', 300, 50)]; const clicks = (w) => w.did.filter((d) => d[0] === 'click').map((d) => d[1]);

test('box: while the user writes to it nothing is clicked or typed, however long that takes; then the job goes on by itself', async () => {
  const pc = computer({ controls: [button('Go', 100, 100)] }); pc.maxMs = 30000; await pc.begin('press go'); assert.strictEqual(await pc.loop.hold(true), true); await until(() => pc.events.some((e) => e.kind === 'paused'), 20000);
  assert.strictEqual(pc.events.find((e) => e.kind === 'paused').writing, true, 'the box can say that it waits for them'); const t0 = pc.now(); await until(() => pc.now() - t0 > 120000, 20000); assert.ok(pc.loop.status().running && pc.loop.status().paused, 'two minutes of writing do not end a job of half a minute');
  assert.ok(!pc.events.some((e) => e.still), 'and nobody asks them to let go of the keyboard'); assert.strictEqual(pc.clicks(), 0);
  assert.strictEqual(await pc.loop.hold(false), true); await until(() => pc.events.some((e) => e.kind === 'resumed'), 20000); const r = await pc.do('click', { name: 'Go' }); assert.strictEqual(r.ok, true, r.reason); assert.strictEqual(pc.clicks(), 1); await pc.end();
  assert.strictEqual(await pc.loop.hold(true), false, 'without a job there is nothing to hold');
});

test('box: a word written during a job reaches the AI, and the step that was cut off is done afterwards', async () => {
  const w = k.screen(SHOP(), { stepMs: 1500 }); w.parts.resumeAfterMs = 80; const told = []; w.onDid = (kind, hit) => { if (hit && hit.label === 'Reviews') w.set([...SHOP(), T('All reviews are open', 300, 90)]); else w.touch(); };
  let n = 0; const asked = []; let d = null; const write = async () => { await w.tools.hold(true); told.push(clicks(w).length); setTimeout(async () => { told.push(clicks(w).length); d.steer('take the reviews, not the cart'); await w.tools.hold(false); }, 400); };
  d = k.createChatDriver({ baseUrl: 'https://ai.example.org/v1', apiKey: 'svc_0123456789', model: 'm', tools: () => w.tools, hands: 'lines', retryMs: 1, fetchFn: async (u, q) => {
    asked.push(JSON.stringify(JSON.parse(q.body).messages.slice(-1))); if (n++ === 0) await write(); const line = clicks(w).includes('Reviews') ? 'done All reviews are open | They are open.\n' : asked.some((x) => /not the cart/.test(x)) ? 'click Reviews\n' : 'click Cart\n';
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: line }, finish_reason: 'stop' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }); } });
  const r = await d.run({ task: 'open what I need', onEvent() {} }); await w.tools.close(); assert.strictEqual(r.status, 'done', r.message); assert.deepStrictEqual(told, [0, 0], 'not a click while they wrote'); assert.ok(asked.some((x) => /not the cart/.test(x))); assert.ok(clicks(w).includes('Reviews'));
});

test('box: what is written already and not begun yet is told as the next moves, never with the text that is typed', async () => {
  const next = []; const w = k.screen(SHOP(), { onEvent: (e) => { if (e.kind === 'next') next.push(e.commands); } }); w.onDid = () => w.touch(); await w.tools.call('swoopdive_start', { task: 'look around' });
  const run = w.tools.begin('swoopdive_steps', {}); run.push({ action: 'click', name: 'Cart' }); run.push({ action: 'click', name: 'Reviews' }); run.push({ action: 'type', text: 'my secret words' }); await sleep(20); await run.end({}); await w.tools.close();
  assert.ok(next.some((l) => l.includes('click Reviews')), JSON.stringify(next)); assert.deepStrictEqual(next[next.length - 1], [], 'at the end nothing is left'); assert.ok(next.some((l) => l.includes('type 15 characters'))); assert.ok(!JSON.stringify(next).includes('secret'));
});
