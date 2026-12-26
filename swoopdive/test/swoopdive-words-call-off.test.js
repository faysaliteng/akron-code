'use strict'; require('./helpers/seal');
/** "Order two", and then "no wait, make that four": what the user says while it works counts at once. Lines that have not begun are called off, the one under way ends cleanly, and the AI gets the words right away. */
const test = require('node:test'); const assert = require('node:assert'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W(); const LATE = 900; // ms that a slow machine may take
const NAMES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta']; const page = () => [T('Cart', 200, 40), ...NAMES.map((n, i) => B(n, 100, 90 + i * 40)), B('Next', 300, 100), B('Four', 300, 200)];
const clicks = (w) => w.did.filter((x) => x[0] === 'click').map((x) => x[1]); const until = async (f, what) => { for (let i = 0; i < 900; i++) { if (f()) return; await sleep(10); } assert.fail(`never: ${what}`); };
/** Says `words` right after `at` was pressed, and tells how long an old step was still done after that. */
function rig({ at = 'Beta', words = 'no wait, make that four', more = {}, items = page(), slow = 60 } = {}) {
  const w = k.screen(items, more); const x = { w, said: 0, d: null, events: [], last: () => { const l = w.did.filter((q) => q[1] !== 'Four' && q[3] > x.said); return l.length ? l[l.length - 1][3] - x.said : 0; } };
  w.onDid = (kind, hit) => { if (kind === 'click' && hit) w.set([...items.slice(1), T(`${hit.label} pressed ${w.did.length}`, 500, 40)]); if (!x.said && hit && hit.label === at) setTimeout(() => { x.said = Date.now(); x.d.steer(words); }, 1); }; x.slow = slow; return x;
}
/** An AI service whose answers are lines or calls. */
function service(answers, { pause = 0 } = {}) {
  const x = { asked: [], at: [] }; const enc = new TextEncoder();
  x.fetch = async (u, q) => { const b = JSON.parse(q.body); x.asked.push(b.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n')); x.at.push(Date.now()); const a = answers[Math.min(x.asked.length, answers.length) - 1]; const deltas = typeof a === 'string' ? (a.match(/[^\n]*\n|[^\n]+$/g) || []).map((content) => ({ content })) : a.calls.flatMap(([name, args], index) => [{ tool_calls: [{ index, id: `c${x.asked.length}${index}`, function: { name, arguments: '' } }] }, ...(JSON.stringify(args).match(/[\s\S]{1,40}/g) || []).map((t) => ({ tool_calls: [{ index, function: { arguments: t } }] }))]);
    return new Response(new ReadableStream({ async start(c) { let off = false; if (q.signal) q.signal.addEventListener('abort', () => { off = true; try { c.error(q.signal.reason); } catch (_) {} }, { once: true }); for (const d of deltas) { if (off) return; c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`)); await sleep(pause || 1); } if (!off) { c.enqueue(enc.encode('data: [DONE]\n\n')); c.close(); } } }), { headers: { 'content-type': 'text/event-stream' } }); };
  return x;
}
const chat = (w, s, o = {}) => k.createChatDriver({ baseUrl: 'https://ai.example/v1', apiKey: 'svc_0123456789', model: 'm', tools: () => w.tools, fetchFn: s.fetch, retryMs: 1, ...o });
const eight = NAMES.map((n) => `click ${n}\n`).join(''); const END = 'click Four\ndone Four pressed | Four it is.';

for (const [who, make] of [['Claude Code', (w, a) => { const f = k.claude(a); return { d: k.claudeDriver(f, w.tools), asked: f.asked }; }], ['a service that writes lines', (w, a) => { const s = service(a); return { d: chat(w, s, { hands: 'lines' }), asked: s.asked }; }]]) test(`${who}: words of the user call off the lines that have not begun, and go to the AI at once`, async () => {
  const x = rig(); const { d, asked } = make(x.w, [eight, END]); x.d = d; const r = await d.run({ task: 'Order two', app: 'Shop' }); const did = clicks(x.w); assert.ok(did.includes('Four'), did.join()); assert.ok(!did.includes('Theta') && !did.includes('Eta'), `old lines after the words: ${did.join()}`); assert.ok(x.last() < LATE, `${x.last()} ms`); assert.strictEqual(r.status, 'done');
  assert.match(asked[1], /make that four/); assert.match(asked[1], /The user has said something/); assert.match(asked[1], /Alpha/);
});
test('what repeats itself and what waits ends for the words of the user as well', async () => {
  const x = rig({ at: 'Next' }); x.d = k.claudeDriver(k.claude(['click Next until "never there" x40\nclick Alpha\n', END]), x.w.tools); await x.d.run({ task: 'Order two', app: 'Shop' }); assert.ok(clicks(x.w).filter((n) => n === 'Next').length < 8, clicks(x.w).join()); assert.ok(!clicks(x.w).includes('Alpha')); assert.ok(clicks(x.w).includes('Four'));
  const y = rig({ at: 'Alpha' }); const f = k.claude(['click Alpha\nwait 20000 "never there"\nclick Beta\n', END]); y.d = k.claudeDriver(f, y.w.tools); const t0 = Date.now(); await y.d.run({ task: 'Order two', app: 'Shop' }); assert.ok(Date.now() - t0 < 12000, `${Date.now() - t0} ms`); assert.ok(!clicks(y.w).includes('Beta')); assert.ok(clicks(y.w).includes('Four'));
});
test('the three seconds before a press that costs something or deletes: a correction in them is no go-ahead', async () => {
  const items = [...page(), B('Pay $20', 300, 300)]; const x = rig({ items, at: 'Alpha' }); x.w.onDid = (kind, hit) => { if (hit) x.w.set([...items.slice(1), T(`${hit.label} pressed`, 500, 40)]); }; x.d = k.claudeDriver(k.claude(['click Pay $20\ndone Pay | Paid.', END]), x.w.tools); const run = x.d.run({ task: 'Order two and pay', app: 'Shop' });
  await until(() => x.w.signs.some((s) => /\$20|pay/i.test(String(s))), 'the stop'); x.said = Date.now(); x.d.steer('no wait, make that four'); const r = await run; assert.ok(!clicks(x.w).includes('Pay $20'), clicks(x.w).join()); assert.ok(clicks(x.w).includes('Four')); assert.strictEqual(r.status, 'done');
});
test('an AI that calls tools: the rest of a list and the calls after it are called off; an answer that was begun before the words is not carried out', async () => {
  const list = (names) => ['swoopdive_steps', { steps: names.map((name) => ({ action: 'click', name })) }]; const start = { calls: [['swoopdive_start', { task: 'Order two', app: 'Shop' }]] }; const end = { calls: [['swoopdive_steps', { steps: [{ action: 'click', name: 'Four' }], expect: 'Four pressed', say: 'Four it is.' }]] };
  const x = rig(); const s = service([start, { calls: [list(NAMES.slice(0, 5)), list(NAMES.slice(5))] }, end]); x.d = chat(x.w, s); await x.d.run({ task: 'Order two' }); const did = clicks(x.w); assert.ok(did.includes('Four') && !did.includes('Epsilon') && !did.includes('Zeta'), did.join()); assert.ok(x.last() < LATE, `${x.last()} ms`); assert.match(s.asked[2], /make that four/);
  const y = rig(); const s2 = service([start, { calls: [list(NAMES)] }, end], { pause: 120 }); y.d = chat(y.w, s2); const run = y.d.run({ task: 'Order two' }); await until(() => s2.asked.length === 2, 'asked'); y.said = Date.now(); y.d.steer('no wait, make that four'); await run; assert.deepStrictEqual(clicks(y.w), ['Four']); assert.match(s2.asked[2], /make that four/);
});
test('a bare yes or a thank you turns nothing round: the hands go on, and the AI hears it with the next answer', async () => {
  const x = rig({ words: 'ok, thanks' }); const f = k.claude([eight, END]); const d = k.claudeDriver(f, x.w.tools); x.d = { steer: (t) => d.steer(t, [], { aside: true }) }; await d.run({ task: 'Order two', app: 'Shop' }); assert.deepStrictEqual(clicks(x.w).slice(0, 8), NAMES); assert.match(f.asked[1], /ok, thanks/); const { fine } = require('../src/sending');
  for (const t of ['ok', 'yes', 'thanks!', 'ja, danke', 'perfect, thank you', 'हाँ, धन्यवाद', '好的，谢谢']) assert.ok(fine(t), t); for (const t of ['yes, but make that four', 'ok wait', 'no', 'thanks, now the blue one', 'four', 'it', '', 'ok?']) assert.ok(!fine(t), t);
});
test('an engine of live video: a list ends between two steps, what was planned before the words is not done, and the stop before a press ends', async () => {
  const { shop, press, words } = require('./helpers/shop'); let on = null; const pc = shop({ frame: '', form: [], page: [words('Garden list', 100), press('Open', 200), press('More', 260), press('Delete', 320)], onSleep: (p, t) => { if (on) on(p, t); } }); await pc.begin('Look through the garden list');
  on = (p) => { if ((p.pressed || []).length === 1) { on = null; p.loop.steer('no wait, the other list'); } }; const r = await pc.do('do', { steps: [{ action: 'click', name: 'Open' }, { action: 'click', name: 'More' }, { action: 'click', name: 'Open' }] }); assert.strictEqual(r.ok, false); assert.match(r.reason, /the user has said something meanwhile/); assert.ok((pc.pressed || []).length < 3, (pc.pressed || []).join());
  const n = pc.pressed.length; on = (p, t) => { p.from = p.from || t; if (t - p.from > 1000) { on = null; p.loop.steer('no, keep it'); } }; const d = await pc.do('click', { x: 160, y: 330, target: 'Delete' }); assert.strictEqual(d.ok, false); assert.match(d.reason, /the user has said something meanwhile/); assert.strictEqual(pc.pressed.length, n); assert.ok(pc.texts.some((x) => /keep it/.test(x)), 'and the AI has the words');
  pc.from = 0; on = (p, t) => { p.from = p.from || t; if (t - p.from > 1000) { on = null; p.loop.steer('ok', { aside: true }); } }; assert.ok((await pc.do('click', { x: 160, y: 330, target: 'Delete' })).ok, 'a bare yes holds nothing up'); await pc.end();
});

test('an engine of live video: what comes after the words is done, also within the same moment; what came before them is not, however long it was looked at', async () => {
  const { computer, button } = require('./helpers/computer'); const pc = computer({ controls: [button('Open', 100, 100), button('Delete', 100, 200)] }); await pc.begin('tidy the desk'); pc.loop.steer('open it'); const a = await pc.do('click', { name: 'Open' }); assert.strictEqual(a.ok, true, JSON.stringify(a)); assert.strictEqual(pc.clicks(), 1);
  // The words come while the step before the three seconds is still being looked at.
  const n = pc.clicks(); const p = pc.do('click', { name: 'Delete' }); pc.loop.steer('no, keep it'); const d = await p; assert.strictEqual(d.ok, false); assert.match(d.reason, /the user has said something meanwhile/); assert.strictEqual(pc.clicks(), n); await pc.end();
});
