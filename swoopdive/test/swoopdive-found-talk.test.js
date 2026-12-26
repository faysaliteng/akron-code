'use strict';
/** Faults in the talk with the AI that were found by reading it part by part, each kept here as the case that showed it. */
const test = require('node:test'); const assert = require('node:assert'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W();
const { openai } = require('../src/formats'); const { readLine } = require('../src/hand-lines'); const { createClaudeLines } = require('../src/claude-lines'); const did = (w) => w.did.filter((d) => d[0] === 'click').map((d) => d[1]);

test('found: an answer of one line without a line end is done, also when something small came up meanwhile', async () => {
  for (const line of ['click Next\n', 'click Next']) {
    const w = k.screen([B('Next', 100, 100), T('Welcome here', 300, 50)]); w.onDid = () => w.touch();
    const f = k.claude([async () => { setTimeout(() => w.set([...w.items, T('Three people look at this', 600, 40)]), 60); await sleep(300); return line; }, 'stop enough']); await k.claudeDriver(f, w.tools).run({ task: 'press Next' }); assert.deepStrictEqual(did(w), ['Next'], JSON.stringify(line)); await w.tools.close();
  }
});

test('found: done on its own is believed only when its words are on the screen', async () => {
  let w = k.screen([B('Pay', 100, 100), T('Payment failed, card declined', 300, 50)]); let f = k.claude(['done Order confirmed | Your order is placed.', 'stop It failed.']); let r = await k.claudeDriver(f, w.tools).run({ task: 'order it' }); assert.strictEqual(r.status, 'failed'); assert.strictEqual(r.message, 'It failed.'); await w.tools.close();
  w = k.screen([B('Pay', 100, 100), T('Order confirmed. Thank you', 300, 50)]); f = k.claude(['done Order confirmed | Your order is placed.']); r = await k.claudeDriver(f, w.tools).run({ task: 'order it' }); assert.strictEqual(`${r.status} ${r.message} ${f.asked.length}`, 'done Your order is placed. 1'); await w.tools.close();
  w = k.screen([B('Save', 100, 100), T('Letter to Kim', 300, 50)]); w.onDid = () => w.touch(); f = k.claude(['click Save\ndone Letter to Kim | It is saved.\n', 'done Letter to Kim | It is saved.\n']); r = await k.claudeDriver(f, w.tools).run({ task: 'save it' }); assert.strictEqual(r.status, 'done', 'words that stood there before: the second time it is believed'); await w.tools.close();
});

test('found: however often the talk is cut back, the newest screen is in the question', () => {
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; const scr = (n, m) => `Screen ${n}, all of it:\n${Array.from({ length: m }, (_, i) => `"Line ${n}.${i} of the long page" text 300,${i}`).join('\n')}`; let longest = 0;
  for (let job = 0; job < 10; job++) { const t = openai.talk({ system: 'S', text: 'the job', limit: 10000 }); let n = 1; const next = () => t.told({ said: 'Done.', screen: scr(++n, 60 + Math.floor(rnd() * 200)), whole: true }, null, []); next(); for (let i = 0; i < 40; i++) { if (rnd() < 0.3) next(); assert.ok(t.messages[t.messages.length - 1].content.includes(`Screen ${n}, all`)); longest = Math.max(longest, JSON.stringify(t.messages).length / 3.5); t.answer({ text: 'click Next', calls: [] }); next(); } }
  assert.ok(longest < 16000, `${Math.round(longest)}`);
});

test('found: paths, times and the many ways to write a click are read as they are meant', () => {
  const typed = (l) => readLine(l).steps.find((s) => s.action === 'type').text; const one = (l) => { const { action, ...s } = readLine(l).steps[0]; return [action, s]; };
  assert.strictEqual(typed('fill File name = C:\\Users\\nina\\reports\\total.txt'), 'C:\\Users\\nina\\reports\\total.txt'); assert.strictEqual(typed('type C:\\temp\\notes.txt'), 'C:\\temp\\notes.txt'); assert.strictEqual(typed('type cd C:\\repos\\new\\n'), 'cd C:\\repos\\new\n'); assert.strictEqual(typed('fill Path = \\\\server\\new\\team'), '\\\\server\\new\\team'); assert.strictEqual(typed('type hello\\nworld\\n'), 'hello\nworld\n'); assert.strictEqual(typed('type if x:\\n    y = 1'), 'if x:\n    y = 1', 'no drive, a line end');
  assert.strictEqual(typed('fill Email = "kim@site.example"'), 'kim@site.example'); assert.strictEqual(typed('fill A = "x" and "y"'), '"x" and "y"');
  assert.strictEqual(one('wait until Your order')[1].text, 'Your order'); assert.strictEqual(one('wait for Your order')[1].text, 'Your order'); assert.strictEqual(one('wait For You')[1].text, 'For You'); assert.strictEqual(one('wait 2s')[1].ms, 2000); assert.strictEqual(one('wait 1.5 seconds')[1].ms, 1500);
  for (const l of ['click at 400 105', 'click (400, 105)', 'click 400 105']) { const [a, s] = one(l); assert.strictEqual(a, 'click'); assert.deepStrictEqual([s.x, s.y], [400, 105], l); } assert.strictEqual(one('right-click 400 105')[1].button, 'right'); assert.strictEqual(one('double-click Name')[1].clicks, 2); assert.strictEqual(one('double_click 5 6')[1].clicks, 2);
});

test('found: the same line that works each time is not called useless', async () => {
  const names = ['one', 'two', 'three', 'four', 'five', 'six', 'seven']; let i = 0; const page = () => [B('Next', 100, 100), T(`Chapter ${names[i]}`, 300, 50), T(`The story of number ${names[i]} goes on`, 300, 90)]; const w = k.screen(page()); w.onDid = (kind) => { if (kind === 'click') { i++; w.set(page()); } };
  const f = k.claude([...Array(5).fill('click Next\n'), 'stop x']); await k.claudeDriver(f, w.tools).run({ task: 'x' }); assert.strictEqual(names[i], 'six'); assert.ok(!f.asked.some((q) => /What you try changes nothing/.test(q))); await w.tools.close();
});

test('found: the page that is on its way is waited for once, not asked about twice', async () => {
  const rest = [T('Chapter one of the book', 300, 50), T('Another line', 300, 90)]; const w = k.screen([B('Next page', 100, 100), ...rest]); w.onDid = (kind) => { if (kind === 'click') { w.set(rest); setTimeout(() => w.set([...rest, T('Thanks for coming', 300, 130)]), 450); } };
  const f = k.claude(['click Next page\n', 'stop x']); await k.claudeDriver(f, w.tools).run({ task: 'x' }); assert.match(f.asked[1], /Thanks for coming/); await w.tools.close();
});

test('found: a word of the user that comes with the last sentence is still heard', async () => {
  const w = k.screen([B('Red', 100, 100), B('Blue', 100, 200), T('Red is sold out', 300, 50)]); w.onDid = () => w.touch(); let d; const f = k.claude([async () => { d.steer('then take the blue one'); await sleep(20); return 'stop Red is sold out.'; }, 'click Blue\n', 'stop y']); d = k.claudeDriver(f, w.tools); await d.run({ task: 'take the red one' }); assert.match(f.asked[1], /then take the blue one/); assert.deepStrictEqual(did(w), ['Blue']); await w.tools.close();
});

test('found: a line to the AI that breaks off in the middle of an answer does not end the job, and nothing is done twice', async () => {
  const enc = new TextEncoder(); const ev = (t) => enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
  const stream = (parts, broken) => new Response(new ReadableStream({ async start(c) { for (const p of parts) { c.enqueue(ev(p)); await sleep(20); } if (broken) c.error(Object.assign(new TypeError('terminated'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) })); else c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
  for (const first of [['cli'], ['click Next\n', 'click Ot']]) {
    const page = [B('Next', 100, 100), B('Other', 100, 200), T('Welcome to the shop', 300, 50)]; const w = k.screen(page); w.onDid = (kind) => { if (kind === 'click') w.set([...page, T('Thank you very much', 300, 90)]); }; let n = 0;
    const d = k.createChatDriver({ baseUrl: 'https://ai.example.org/v1', apiKey: 'svc_0123456789', model: 'm', tools: () => w.tools, hands: 'lines', retryMs: 1, fetchFn: async (u, q) => (++n === 1 ? stream(first, true) : stream([n === 2 && (first.length === 1 || /Nothing of it was done/.test(q.body)) ? 'click Next\n' : 'done Thank you very much | Done.\n'])) });
    const r = await d.run({ task: 'press Next' }); assert.strictEqual(r.status, 'done', r.message); assert.deepStrictEqual(did(w), ['Next']); await w.tools.close();
  }
});

test('found: when the Claude process ends between two questions, the next one is told the whole screen', async () => {
  const w = k.screen([B('Next', 100, 100), T('Welcome to the shop', 300, 50), T('Another line here', 300, 90)]); const f = k.claude(['click Next\n', 'stop x']); // the second question may still go to the process that is ending
  w.onDid = (kind) => { if (kind === 'click') { w.set([...w.items, T('Kim says hello', 600, 90)]); setImmediate(() => f.made[0].kill()); } }; const d = createClaudeLines({ command: '/x/bin/claude', tools: () => w.tools, spawnFn: f.spawnFn, slowMs: 500, silentMs: 8000 }); await d.run({ task: 'order it' });
  const last = f.asked[f.asked.length - 1]; assert.strictEqual(f.made.length, 2); assert.match(last, /Welcome to the shop/); assert.match(last, /Kim says hello/); await w.tools.close();
});

test('used: what a job has cost in tokens is told with its end, in both formats, and nobody is asked twice who does not know the question', async () => {
  const { createUsed, fromClaude, fromOpenAI } = require('../src/used');
  let c = fromClaude(null, { type: 'message_start', message: { usage: { input_tokens: 40, cache_read_input_tokens: 900, cache_creation_input_tokens: 60, output_tokens: 1 } } }); c = fromClaude(c, { type: 'message_delta', usage: { output_tokens: 25 } });
  assert.deepStrictEqual(c, { in: 1000, cached: 900, written: 60, out: 25 });
  let o = fromOpenAI(null, { prompt_tokens: 500, completion_tokens: 3 }); o = fromOpenAI(o, { prompt_tokens: 500, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 384 } }); assert.deepStrictEqual(o, { in: 500, cached: 384, written: 0, out: 12 }, 'told with every piece: the last word counts, not the sum');
  const u = createUsed(); u.add(c); u.add(o); u.add(null); assert.deepStrictEqual(u.sum(), { in: 1500, cached: 1284, written: 60, out: 37, asks: 3 });
  // A service that refuses the question about the numbers is asked again without it, and stays without.
  const bodies = []; const say = (l) => `data: ${JSON.stringify(l)}\n\n`; const { createChatDriver } = require('../src/chat-driver');
  const d = createChatDriver({ baseUrl: 'https://ai.example/v1', apiKey: 'k', model: 'm', hands: 'lines', retryMs: 1, tools: () => T([]), fetchFn: async (url, x) => { const b = JSON.parse(x.body); bodies.push(b); if (b.stream_options) return new Response(JSON.stringify({ error: { message: 'Unknown field' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return new Response(say({ choices: [{ delta: { content: 'done | Four.\n' } }], usage: { prompt_tokens: 70, completion_tokens: 6 } }) + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }); } });
  const r = await d.run({ task: 'What is two and two?' }); assert.strictEqual(r.status, 'done', r.message); assert.deepStrictEqual(r.used, { in: 70, cached: 0, written: 0, out: 6, asks: 1 }); assert.strictEqual(bodies.filter((b) => b.stream_options).length, 1);
});

test('a page that comes between the look and the question is seen all the same: the answer to the old page is not carried out', async () => {
  const run = async (shows) => {
    const w = k.screen([T('Round one', 200, 40), B('Alpha', 100, 100), B('Beta', 300, 100)]); const t = w.tools; let turned = false; const begin = t.begin; const at = {};
    w.onDid = (kind, hit) => { if (shows && hit && hit.label === 'Alpha') w.set([T('Round one', 200, 40), T('One more to go', 200, 200), B('Alpha', 100, 100), B('Beta', 300, 100)]); };
    t.begin = (n, a) => { const b = begin(n, a); return { ...b, end: async (x) => { const r = await b.end(x); if (!turned) { turned = true; at.turned = Date.now(); w.set([T('Round two', 200, 40), B('Delta', 300, 100), B('Gamma', 100, 100)]); } return r; } }; };
    const seen = []; const old = async (q) => { seen.push(q); if (at.told) return 'done Ready.'; if (/Round two/.test(q)) { at.told = Date.now(); return 'click Gamma\ndone Ready.'; } await sleep(600); return 'key enter'; };
    const f = k.claude([(q) => { seen.push(q); return 'click Alpha'; }, old, old, 'done Ready.']);
    const r = await k.claudeDriver(f, t).run({ task: 'Do what each round asks', app: 'Shop' });
    assert.ok(!w.did.some((x) => x[0] === 'key'), 'a key for the old page'); assert.deepStrictEqual(w.did.filter((x) => x[0] === 'click').map((x) => x[1]), ['Alpha', 'Gamma']); assert.strictEqual(r.status, 'done'); assert.ok(at.told - at.turned < 1500, `told after ${at.told - at.turned} ms`);
  };
  await run(true); await run(false);
});

test('found: whoever leads something over the screen key by key hears once that one line does it', async () => {
  const run = async (lines) => { const w = k.screen([B('Start', 100, 100), T('Level 1', 300, 50)]); let n = 0; w.onDid = () => { n++; w.set([B('Start', 100, 100), T('Level 1', 300, 50), T(`Moves so far ${n}`, 300, 90)]); }; const f = k.claude([...lines, 'stop x']); await k.claudeDriver(f, w.tools).run({ task: 'x' }); await w.tools.close(); return f.asked.map((q, i) => (/one line does all of it/.test(q) ? i : -1)).filter((i) => i >= 0); };
  assert.deepStrictEqual(await run(['key right\n', 'key up\n', 'key left\n', 'key up\n', 'key right\n', 'key up\n', 'key left\n', 'key up\n']), [4], 'after the fourth, and never again');
  assert.deepStrictEqual(await run(['key down\n', 'key down\n', 'key down\n', 'key down\n', 'key down\n']), [], 'going down a list');
  assert.deepStrictEqual(await run(['key right\n', 'key up\n', 'click Start\n', 'key left\n', 'key up\n', 'click Start\n']), [], 'something else in between');
});
