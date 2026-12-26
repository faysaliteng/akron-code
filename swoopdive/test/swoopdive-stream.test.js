'use strict';
require('./helpers/seal');
/** The live screen as a text that goes on, calls that are carried out while they are written, and reflexes. */
const test = require('node:test');
const assert = require('node:assert');
const { createScreenStream } = require('../src/screen-stream');
const { screenWords, shapesIn } = require('../src/screen-words');
const { createCallReader, createLiveList, lasting } = require('../src/early');
const { colorOf, nameOfColor } = require('../src/colors');
const gate = require('../src/gate');
const { createChatDriver } = require('../src/chat-driver');
const formats = require('../src/formats');

const FRAME = { originX: 0, originY: 0, scale: 1, width: 1000, height: 800 };
const control = (label, kind, x, y, more = {}) => ({ label, kind, value: '', windowIndex: 1, center: { x, y }, frame: { x: x - 20, y: y - 8, w: 40, h: 16 }, ...more });
const view = (elements, o = {}) => screenWords({ snapshot: { app: { name: o.app || 'Notes' }, windowFrame: { x: 0, y: 30, w: 1000, h: 700 }, elements }, lines: (o.lines || []).map(([text, x, y]) => ({ text, x, y, w: 80, h: 14 })), shapes: o.shapes, frame: FRAME });
const many = (n) => Array.from({ length: n }, (_, i) => control(`Item ${i}`, 'button', 100, 60 + i * 20));

test('stream: the whole screen once, then only what is different', () => {
  const s = createScreenStream(); const base = [...many(20), control('Title', 'text field', 500, 60, { value: 'abc' }), control('Cancel', 'button', 600, 700), control('Next', 'button', 700, 700)];
  const one = s.next(view(base)); assert.ok(one.whole); assert.match(one.text, /^Screen 1, all of it:\nIn front: Notes/); assert.match(one.text, /"Title" text field = "abc" 500,60/);
  const same = s.next(view(base)); assert.deepStrictEqual([same.whole, same.text], [false, 'Screen 2: nothing is different from screen 1.']);
  const now = base.filter((e) => e.label !== 'Cancel').map((e) => (e.label === 'Title' ? { ...e, value: 'abcd', focused: true } : e.label === 'Next' ? { ...e, center: { x: 760, y: 700 } } : e)).concat(control('Save', 'button', 410, 220));
  const three = s.next(view(now, { lines: [['Not saved yet', 300, 400]] })); assert.ok(!three.whole); assert.deepStrictEqual(three.text.split('\n').sort(), ['Screen 3, only what is different from screen 2:', '+ "Save" button 410,220', '~ "Title" text field = "abcd" 500,60 has the keyboard', '> "Next" button 760,700, was at 700,700', '- "Cancel" button at 600,700', 'Text:', '+ "Not saved yet" 340,407'].sort());
  assert.ok(three.text.length < one.text.length / 2);
  assert.match(s.next(view(now)).text, /^Screen 4, only .*\n- "Not saved yet" at 340,407$/);
});

test('stream: a tremble of a few pixels is nothing, and the place told last stays the one that counts', () => {
  const s = createScreenStream(); const at = (x) => view([...many(12), control('Go', 'button', x, 500)]); s.next(at(400)); assert.match(s.next(at(404)).text, /nothing is different/); assert.match(s.next(at(408)).text, /> "Go" button 408,500/, 'it drifts in small steps, but not away from what was told');
});

test('stream: another app, a scrolled page, or a great change is told anew; so is everything after twelve rounds', () => {
  const s = createScreenStream(); s.next(view(many(30))); assert.ok(s.next(view(many(30), { app: 'Mail' })).whole);
  assert.ok(s.next(view(many(30).map((e) => ({ ...e, center: { x: 100, y: e.center.y + 40 } })), { app: 'Mail' })).whole, 'scrolled');
  assert.ok(s.next(view([control('Alone', 'button', 5, 40)], { app: 'Mail' })).whole);
  const r = createScreenStream(); r.next(view(many(30))); const told = Array.from({ length: 14 }, () => r.next(view(many(30))).whole); assert.deepStrictEqual(told.indexOf(true), 12); r.reset(); assert.ok(r.next(view(many(3))).whole);
});

test('stream: two of one name are kept apart, and what a long list left out is not said to be gone', () => {
  const s = createScreenStream(); s.next(view([...many(20), control('Delete', 'button', 300, 100), control('Delete', 'button', 300, 200)]));
  assert.match(s.next(view([...many(20), control('Delete', 'button', 300, 100)])).text, /- "Delete" button at 300,200/);
  const t = createScreenStream(); t.next(view(many(90))); const next = t.next(view([control('First', 'button', 900, 40), ...many(90)])); assert.match(next.text, /\+ "First" button 900,40/); assert.ok(!/^- /m.test(next.text), next.text);
});

test('shapes: things without a name are told by color, form and size; what a control or a word already says is not', () => {
  const at = (x, y) => [Math.round(x), Math.round(y)]; const S = (x, y, w, h, fill, color) => ({ x, y, w, h, fill, color });
  const got = shapesIn({ box: { x: 0, y: 0, w: 1000, h: 800 }, at, seen: () => true, elements: [{ kind: 'web area', frame: { x: 0, y: 0, w: 1000, h: 800 } }, { kind: 'button', frame: { x: 500, y: 500, w: 80, h: 30 } }], lines: [{ text: 'Score 12', x: 20, y: 700, w: 100, h: 20 }],
    shapes: [S(300, 400, 46, 46, 0.78, [226, 32, 48]), S(100, 100, 60, 30, 1, [40, 90, 220]), S(500, 500, 80, 30, 1, [200, 200, 200]), S(10, 690, 130, 40, 1, [240, 240, 240]), S(0, 0, 900, 700, 1, [16, 20, 28])] });
  assert.deepStrictEqual(got.map((g) => `${g.line} ${g.p}`), ['red round 46x46 323,423', 'blue box 60x30 130,115']);
  assert.match(view(many(3), { shapes: [S(300, 400, 46, 46, 0.78, [226, 32, 48])] }).text, /Shapes without a name:\nred round 46x46 323,423/);
});

test('colors: words and numbers, both ways', () => {
  assert.deepStrictEqual([colorOf('#e02030'), colorOf('E02030'), colorOf('#fff'), colorOf(' Red '), colorOf('loud')], [[224, 32, 48], [224, 32, 48], [255, 255, 255], [220, 40, 40], null]);
  assert.deepStrictEqual([[226, 32, 48], [40, 170, 70], [40, 90, 220], [245, 215, 40], [250, 250, 250], [5, 5, 5], [128, 128, 128], [245, 140, 30]].map(nameOfColor), ['red', 'green', 'blue', 'yellow', 'white', 'black', 'gray', 'orange']);
});

test('early: finished steps are taken out of an unfinished call, wherever it is cut', () => {
  const steps = [{ action: 'click', name: 'A "quoted" [name] {here}' }, { action: 'drag', x: 1, y: 2, path: [[1, 2], [3, 4]] }, { action: 'type', text: 'back\\slash "x"\n' }]; const args = JSON.stringify({ task: 'say "steps": [1]', app: 'Notes', steps, expect: 'x' });
  for (const size of [1, 3, 7, 1000]) { const r = createCallReader(); const seen = []; for (let i = size; i < args.length + size; i += size) { r.feed(args.slice(0, i)); seen.push(r.steps.length); } assert.deepStrictEqual(r.steps, steps); assert.deepStrictEqual(r.head, { task: 'say "steps": [1]', app: 'Notes' }); assert.ok(r.ended && !r.lost); if (size === 1) assert.ok(seen.includes(1) && seen.includes(2)); }
  assert.ok(createCallReader().feed('{"steps":"[{\\"action\\"').lost, 'steps as text are read at the end'); assert.ok(createCallReader().feed('{"steps":[{"action":}').lost); assert.strictEqual(createCallReader().feed('{"result":"x"}').steps.length, 0); assert.deepStrictEqual(createCallReader().feed('{"steps":[{"action":"open"}').head, {});
});

test('early: what cannot be taken back waits for the end of the answer', () => {
  const wait = [{ action: 'type', text: 'hello\n' }, { action: 'type', password: 'saved' }, { action: 'key', combo: 'return' }, { action: 'key', combo: 'cmd+w' }, { action: 'key', combo: 'delete' }, { action: 'key', combo: 'space' }, { action: 'click', name: 'Send' }, { action: 'click', name: 'Löschen' }, { action: 'click', x: 1, y: 2 }, { action: 'click', x: 1, y: 2, target: 'the Pay button' }, { action: 'drag' }, { action: 'mail' }, { action: 'react' }, {}];
  const go = [{ action: 'open', app: 'Notes' }, { action: 'type', text: 'hello' }, { action: 'key', combo: 'cmd+n' }, { action: 'key', combo: 'Cmd + L' }, { action: 'key', combo: 'tab' }, { action: 'click', name: 'Bold' }, { action: 'click', x: 1, y: 2, target: 'the 4 key' }, { action: 'wait', ms: 1 }, { action: 'scroll' }, { action: 'turn', dx: 1 }];
  for (const s of wait) assert.ok(lasting(s), JSON.stringify(s)); for (const s of go) assert.ok(!lasting(s), JSON.stringify(s));
});

test('early: the list gives a step once it is known, and nothing after it broke off', async () => {
  const l = createLiveList({ app: 'x' }); let got = null; l.at(1).then((s) => { got = s; }); l.push({ action: 'a' }); await null; assert.strictEqual(got, null); l.push({ action: 'b' }); await new Promise(setImmediate); assert.deepStrictEqual(got, { action: 'b' });
  const p = l.upTo((s) => s.action !== 'b'); assert.deepStrictEqual(await p.at(0), { action: 'a' }); assert.strictEqual(await p.at(1), undefined); l.end({ expect: 'y' }); assert.deepStrictEqual([p.cut, (await p.all()).length, (await l.all()).length, await l.at(2), l.args.expect], [1, 1, 2, undefined, 'y']);
  const b = createLiveList(); b.push({ action: 'a' }); b.drop(); assert.strictEqual(await b.at(0), undefined); assert.ok(b.broken && b.upTo(() => true).broken);
});

const SSE = { 'content-type': 'text/event-stream' }; const piece = (delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
/** A service that writes its answers piece by piece, when it is told to. */
function writer(answers) {
  const x = { asked: 0, bodies: [] }; x.fetch = async (url, o) => {
    if (!o.body) return new Response('{}'); const a = answers[x.asked++]; x.bodies.push(JSON.parse(o.body)); if (a.hang) return new Promise((_, no) => o.signal.addEventListener('abort', () => { a.gone = true; no(o.signal.reason); }));
    return new Response(new ReadableStream({ async start(c) { const put = (t) => c.enqueue(Buffer.from(t)); try { if (a.text) put(piece({ content: a.text })); if (a.name) { put(piece({ tool_calls: [{ index: 0, id: 'c1', function: { name: a.name, arguments: '' } }] })); for (const p of a.parts) { if (typeof p === 'function') await p(); else put(piece({ tool_calls: [{ index: 0, function: { arguments: p } }] })); } } if (a.breaks) { c.error(new TypeError('terminated')); return; } if (a.stop) put(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: a.stop }] })}\n\n`); put('data: [DONE]\n\n'); c.close(); } catch (e) { c.error(e); } } }), { headers: SSE });
  }; return x;
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
function desk() {
  const d = { calls: [], begun: [], pushed: [], ends: [] }; const say = (t) => ({ content: [{ type: 'text', text: t }] });
  d.call = async (name, a) => { d.calls.push([name, a]); return say(name === 'swoopdive_finish' ? 'Job ended (done): x [1 actions, 0.1 s]' : 'Done. Picture 1, 8×5 pixels.'); };
  d.begin = (name, head) => { d.begun.push([name, head]); return { t0: Date.now(), push: (s) => d.pushed.push(s), end: async (a) => { d.ends.push(a); return say(`${d.pushed.length} steps done. Picture 2, 8×5 pixels.`); }, drop: async () => { d.ends.push('dropped'); return { isError: true, ...say('The call broke off while it was written.') }; } }; };
  return d;
}
const drive = (svc, d, o = {}) => createChatDriver({ baseUrl: 'https://ai.example/v1', apiKey: 'k', model: 'm', tools: () => d, fetchFn: svc.fetch, retryMs: 1, ...o });
const FINISH = { name: 'swoopdive_finish', parts: ['{"result":"x","say":"It is ready."}'] };

test('early: the driver hands over each step while the answer is still being written', async () => {
  const d = desk(); let during = null; const svc = writer([{ name: 'swoopdive_start', parts: ['{"app":"Notes","expect":"abc","steps":[{"action":"key","combo":"cmd+n"},', '{"action":"type","te', async () => { await tick(); during = { begun: [...d.begun], pushed: [...d.pushed] }; }, 'xt":"abc"}]}'] }, FINISH]);
  const r = await drive(svc, d).run({ task: 'write abc' }); assert.strictEqual(r.status, 'done'); assert.deepStrictEqual(during, { begun: [['swoopdive_start', { app: 'Notes', expect: 'abc', task: 'write abc' }]], pushed: [{ action: 'key', combo: 'cmd+n' }] });
  assert.deepStrictEqual(d.pushed, [{ action: 'key', combo: 'cmd+n' }, { action: 'type', text: 'abc' }]); assert.deepStrictEqual(d.ends, [{ app: 'Notes', expect: 'abc', steps: undefined, task: 'write abc' }]); assert.deepStrictEqual(d.calls.map((c) => c[0]), ['swoopdive_finish']);
});

test('early: a start in the middle of a job opens its app first; unknown apps, showing and switched off wait for the whole answer', async () => {
  const d = desk(); const svc = writer([{ name: 'swoopdive_start', parts: ['{"app":"Notes","steps":[{"action":"wait","ms":1}]}'] }, { name: 'swoopdive_start', parts: ['{"app":"Mail","steps":[{"action":"key","combo":"cmd+n"}]}'] }, FINISH]); d.begin = ((b) => (...a) => { d.pushed.push('|'); return b(...a); })(d.begin);
  await drive(svc, d).run({ task: 't' }); assert.deepStrictEqual(d.begun.map((b) => b[0]), ['swoopdive_start', 'swoopdive_steps']); assert.deepStrictEqual(d.pushed.slice(2), ['|', { action: 'open', app: 'Mail' }, { action: 'key', combo: 'cmd+n' }]); assert.deepStrictEqual(d.begun[1][1], {});
  for (const [args, o] of [['{"steps":[{"action":"key","combo":"cmd+n"}],"app":"Notes"}'], ['{"app":"Notes","show":true,"steps":[{"action":"point","name":"x"}]}'], ['{"app":"Notes","steps":[{"action":"key","combo":"cmd+n"}]}', { early: false }]]) { const e = desk(); await drive(writer([{ name: 'swoopdive_start', parts: [args] }, FINISH]), e, o).run({ task: 't' }); assert.deepStrictEqual([e.begun.length, e.calls[0][0]], [0, 'swoopdive_start'], args); }
});

test('early: an answer that breaks off, is refused or cannot be read ends what was begun', async () => {
  const start = '{"app":"Notes","steps":[{"action":"key","combo":"cmd+n"},'; const a = desk(); const ra = await drive(writer([{ name: 'swoopdive_start', parts: [start, () => tick()], breaks: true }]), a).run({ task: 't' }); assert.strictEqual(ra.status, 'failed'); assert.deepStrictEqual(a.ends, ['dropped']);
  const b = desk(); const rb = await drive(writer([{ name: 'swoopdive_start', parts: [start], stop: 'content_filter' }]), b).run({ task: 't' }); assert.match(rb.message, /declined/); assert.deepStrictEqual(b.ends, ['dropped']);
  const c = desk(); const svc = writer([{ name: 'swoopdive_start', parts: [start] }, { text: 'I stop here.' }]); await drive(svc, c).run({ task: 't' }); assert.deepStrictEqual(c.ends, ['dropped']); assert.match(svc.bodies[1].messages.find((m) => m.role === 'tool').content, /broke off/);
});

test('driver: a question whose first word is much later than usual is asked a second time, and the faster answer counts', async () => {
  const slow = { hang: true }; const quick = { text: 'Yes.' }; const svc = writer([quick, quick, quick, slow, quick, slow]); const d = drive(svc, desk()); for (let i = 0; i < 3; i++) await d.run({ task: 'there?' });
  const t0 = Date.now(); const r = await d.run({ task: 'there?' }); assert.strictEqual(r.message, 'Yes.'); assert.ok(Date.now() - t0 >= 1400 && Date.now() - t0 < 4000); assert.strictEqual(svc.asked, 5); assert.ok(slow.gone, 'the slow one is given up');
  const once = drive(writer([{ hang: true }, quick]), desk(), { again: false, firstMs: 20, silentMs: 20 }); assert.strictEqual((await once.run({ task: 'there?' })).message, 'Yes.', 'a request that hangs is still repeated');
});

test('talk: it only grows until it is long, then everything before the last whole view goes in one stroke', () => {
  const t = formats.openai.talk({ system: 's', text: 'go', limit: 100 }); const put = (n, whole, size) => t.results([{ id: `c${n}`, said: `Done ${n}.`, screen: `view ${n} ${'x'.repeat(size)}`, whole }], null, []);
  put(1, true, 100); put(2, false, 20); const was = JSON.stringify(t.messages); put(3, true, 100); assert.ok(JSON.stringify(t.messages).startsWith(was.slice(0, -1)), 'nothing said before is touched'); put(4, false, 20); put(5, false, 200);
  assert.deepStrictEqual(t.messages.slice(2).map((m) => /left out/.test(m.content)), [true, true, false, false, false]); assert.ok(!t.mend(400, 'maximum context length is 8192 tokens', {}), 'nothing left to cut');
  const w = formats.openai.talk({ system: 's', text: 'go' }); w.results([{ id: 'a', said: 'Done.', screen: 'one', whole: true }], null, []); w.results([{ id: 'b', said: 'Done.', screen: 'two', whole: true }], null, []); assert.ok(w.mend(413, '', {}), 'a service that finds it too long gets less'); assert.match(w.messages[2].content, /left out/); assert.match(w.messages[3].content, /two/);
});

test('reflexes: the words a reflex stays away from are those of the gate, in all its languages', () => {
  const re = new RegExp(gate.neverWords(), 'iu'); for (const w of ['Send', 'Buy now', 'Delete all', 'Löschen', '发送', 'Sign in']) assert.ok(re.test(w), w); for (const w of ['Play', 'Start', 'Target', 'Click me']) assert.ok(!re.test(w), w);
});

test('driver: a first answer that breaks off after its first step ends the job it had begun', async () => {
  const d = desk(); await drive(writer([{ name: 'swoopdive_start', parts: ['{"app":"Notes","steps":[{"action":"key","combo":"cmd+n"},', () => tick()], breaks: true }]), d).run({ task: 't' }); assert.deepStrictEqual(d.calls.map((c) => c[0]), ['swoopdive_stop']);
});

test('driver: a service that answers in one piece is raced as well, and its usual time is learned', async () => {
  let asked = 0; const waits = [1, 1, 1, 1700, 60000]; const fetchFn = (u, o) => (o.body ? new Promise((yes, no) => { const t = setTimeout(() => yes(new Response(JSON.stringify({ choices: [{ message: { content: 'Yes.' } }] }), { headers: { 'content-type': 'application/json' } })), waits[asked++]); o.signal.addEventListener('abort', () => { clearTimeout(t); no(o.signal.reason); }); }) : Promise.resolve(new Response('{}')));
  const d = createChatDriver({ baseUrl: 'https://ai.example/v1', apiKey: 'k', model: 'm', tools: () => desk(), fetchFn }); for (let i = 0; i < 3; i++) await d.run({ task: 'there?' }); assert.strictEqual(asked, 3);
  const t0 = Date.now(); assert.strictEqual((await d.run({ task: 'there?' })).message, 'Yes.'); assert.strictEqual(asked, 5); assert.ok(Date.now() - t0 < 2600, 'the first answer counts although the second one never comes');
});

test('formats: Claude writes its steps as they come; a service that does not know the wish is asked without it; pictures do not pile up', () => {
  const t = formats.anthropic.talk({ text: 'go' }); const bend = {}; const body = () => formats.anthropic.body({ model: 'm', talk: t, tools: [{ name: 'a', description: 'b', inputSchema: {} }], bend }); assert.strictEqual(body().tools[0].eager_input_streaming, true);
  assert.ok(t.mend(400, 'tools.0.eager_input_streaming: Extra inputs are not permitted', bend)); assert.ok(!('eager_input_streaming' in body().tools[0]));
  for (let i = 0; i < 40; i++) { t.answer({ blocks: [{ type: 'tool_use', id: `t${i}`, name: 'a', input: {} }] }); t.results([{ id: `t${i}`, said: 'Done.', screen: '' }], { data: 'AAAA', mimeType: 'image/jpeg' }, []); } assert.ok((JSON.stringify(t.messages).match(/"image"/g) || []).length <= 16);
});

const page = (elements, o = {}) => screenWords({ snapshot: { app: { name: 'Safari' }, windowFrame: { x: 0, y: 30, w: 1000, h: 700 }, elements, away: o.away || [] }, lines: (o.lines || []).map(([text, x, y]) => ({ text, x, y, w: 80, h: 14 })), frame: FRAME, browser: true });
const words = (value, x, y, more = {}) => control('', 'text', x, y, { value, ...more });

test('out of sight: words behind the edge of a list are never said to be on the screen, but they are told once', () => {
  const list = [words('Amber Quarry', 340, 107), words('Blue Falcon', 340, 407), words('Cedar Lake', 340, 557)]; const away = [{ index: 9, kind: 'text', label: 'Dune Harbor', windowIndex: 1, center: { x: 340, y: 1900 }, row: -1 }, { index: 10, kind: 'button', label: 'Top', windowIndex: 1, center: { x: 340, y: -300 }, row: -1 }];
  const v = page(list, { away, lines: [['Amber Quarry', 300, 100], ['Scroll and choose', 40, 40]] }); assert.ok(!/Blue Falcon|Cedar Lake/.test(v.text), v.text);
  const s = createScreenStream(); const one = s.next(v).text; assert.match(one, /Out of sight, further down [^:]*: Blue Falcon; Cedar Lake; Dune Harbor\nOut of sight, further up [^:]*: Top/);
  assert.match(s.next(v).text, /nothing is different/); assert.match(s.next(page(list, { away: [...away, { index: 11, kind: 'text', label: 'Elm Gate', windowIndex: 1, center: { x: 340, y: 2100 }, row: -1 }], lines: [['Amber Quarry', 300, 100], ['Scroll and choose', 40, 40]] })).text, /further down [^:]*: Elm Gate$/);
});

test('out of sight: a very long page is not told whole, and says how much is left', () => {
  const away = Array.from({ length: 500 }, (_, i) => ({ index: i, kind: 'text', label: `Entry number ${i} of the list`, windowIndex: 1, center: { x: 340, y: 900 + i * 20 }, row: -1 })); const t = createScreenStream().next(page([words('Amber Quarry', 340, 107)], { away, lines: [['Amber Quarry', 300, 100], ['More', 40, 40]] })).text;
  assert.ok(t.length < 4200, String(t.length)); assert.match(t, /\((\d+) more out of sight; scroll to read them\)/);
});

test('rows: the cells of one row stand on one line, in their order, also where the row is out of sight', () => {
  const v = page([words('19', 500, 107, { row: 4 }), words('Kim', 340, 107, { row: 4 })], { away: [{ index: 1, kind: 'text', label: '27', windowIndex: 1, center: { x: 500, y: 1200 }, row: 7 }, { index: 2, kind: 'text', label: 'Lee', windowIndex: 1, center: { x: 340, y: 1200 }, row: 7 }], lines: [['Kim', 300, 100], ['19', 460, 100]] });
  assert.match(v.text, /row: Kim \| 19 340,107/); assert.match(createScreenStream().next(v).text, /further down [^:]*: Lee \| 27/);
});

test('colors: a word painted in a color says so, black and gray ones and links do not; a new color is a change', () => {
  const at = (ink, more = {}) => screenWords({ snapshot: { app: { name: 'Safari' }, windowFrame: { x: 0, y: 30, w: 1000, h: 700 }, elements: [words('GREEN', 340, 207), control('Help', 'link', 600, 207)] }, lines: [{ text: 'GREEN', x: 310, y: 200, w: 60, h: 14, ...(ink ? { ink } : {}) }, { text: 'Card refused', x: 40, y: 400, w: 90, h: 14, ink: [214, 40, 40] }, { text: 'Help', x: 580, y: 200, w: 40, h: 14, ink: [30, 80, 220] }], frame: FRAME, ...more });
  assert.match(at([40, 90, 220]).text, /text = "GREEN" in blue letters 340,207/); assert.match(at([40, 90, 220]).text, /"Card refused" in red letters 85,407/); assert.match(at(null).text, /text = "GREEN" 340,207/); assert.match(at([40, 90, 220]).text, /"Help" link 600,207/);
  const s = createScreenStream(); s.next(at([40, 90, 220])); assert.match(s.next(at([220, 40, 40])).text, /~ text = "GREEN" in red letters 340,207/);
  const places = at(null, { lines: null, inks: [{ x: 320, y: 199, w: 40, h: 16, ink: [130, 60, 190] }] }); assert.match(places.text, /"GREEN" in purple letters/, 'by the places of the controls, where no word reader looks along');
});

test('stream: cards that are turned over say another word at the same place; nothing has moved, and a list whose first row went still moves up', () => {
  const s = createScreenStream(); const X = [100, 300, 500, 700]; const cards = (l, more = []) => view([...many(12), ...l.map((w, i) => control(w, 'button', X[i], 600)), ...more]);
  s.next(cards(['winter', 'candle', '?', '?'])); const two = s.next(cards(['?', '?', 'candle', 'meadow'])); assert.ok(!two.whole);
  assert.deepStrictEqual(two.text.split('\n').slice(1).sort(), ['~ "?" button 100,600 (before: "winter")', '~ "?" button 300,600 (before: "candle")', '~ "candle" button 500,600 (before: "?")', '~ "meadow" button 700,600 (before: "?")'].sort());
  const list = (l) => view([...many(12), ...l.map((w, i) => control(w, 'button', 500, 400 + i * 30))]); const r = createScreenStream(); r.next(list(['Milk', 'Bread', 'Eggs', 'Rice'])); const gone = r.next(list(['Bread', 'Eggs', 'Rice'])).text;
  assert.match(gone, /- "Milk" button at 500,400/); assert.match(gone, /> "Bread" button 500,400, was at 500,430/); assert.doesNotMatch(gone, /before/);
  const p = createScreenStream(); p.next(view([...many(12), control('Start', 'button', 500, 600)])); assert.match(p.next(view([...many(12), control('Stop', 'button', 500, 600)])).text, /^~ "Stop" button 500,600 \(before: "Start"\)$/m);
});

test('rows: a card beside this one that was just turned over does not make it another row; a row that moved up does', () => {
  const rows = require('../src/rows'); const card = (label, x, y) => ({ kind: 'button', label, center: { x, y }, frame: { x: x - 65, y: y - 50, w: 130, h: 100 } }); const text = (label, x, y) => ({ kind: 'text', label, center: { x, y }, frame: { x: x - 30, y: y - 8, w: 60, h: 16 } });
  const el = card('?', 300, 200); const was = { words: ['candle', 'meadow'], tol: 18 }; const me = { name: 'button ', y: 200 };
  const after = rows.ofSnapshot({ elements: [card('winter', 100, 200), el, card('?', 500, 200), card('?', 100, 350)] }); assert.equal(rows.otherRow(was, rows.noPeers(after, el), me), '');
  const small = { kind: 'button', label: 'Remove', center: { x: 500, y: 200 }, frame: { x: 480, y: 190, w: 40, h: 20 } }; const list = rows.ofSnapshot({ elements: [text('Eggs', 100, 200), small, text('Rice', 100, 240)] });
  assert.equal(rows.otherRow({ words: ['bread'], tol: 12 }, rows.noPeers(list, small), { name: 'button remove', y: 200 }), 'eggs', 'the protection of lists stays');
});

test('stream: a page on which something always moves stays the same page, however much is different; another control, text, place or keyboard makes it another one', () => {
  const page = [control('Town', 'pop up button', 100, 60), control('hammer', 'checkbox', 200, 60), control('Code', 'text field', 100, 100, { focused: true }), control('Order', 'button', 300, 100)];
  const boxes = (k) => Array.from({ length: 9 }, (_, i) => [`noise ${k * 31 + i} goes by here`, 40 + ((k * 97 + i * 83) % 800), 200 + i * 40]);
  const s = createScreenStream(); s.next(view(page, { lines: boxes(0) })); let whole = 0;
  for (let k = 1; k < 20; k++) { const x = s.next(view(page, { lines: boxes(k) })); if (x.whole) whole++; assert.strictEqual(x.calm, true, `look ${k}`); } assert.ok(whole > 3, 'it is told anew all the same');
  const after = (els, o = {}) => { const s1 = createScreenStream(); s1.next(view(page, { lines: boxes(0) })); return s1.next(view(els, { lines: boxes(1), ...o })).calm; };
  assert.strictEqual(after([...page, control('OK', 'button', 400, 300)]), false, 'a button came');
  const said = (words, x, y) => control('', 'text', x, y, { value: words }); const with1 = (...a) => { const s1 = createScreenStream(); s1.next(view([...page, ...a[0]])); return s1.next(view([...page, ...a[1]])).calm; };
  assert.strictEqual(with1([said('172', 300, 400), said('Task 2 of 5', 500, 90)], [said('184', 360, 400), said('19', 600, 500), said('Task 2 of 5', 500, 90)]), true, 'numbers of the page that count and move');
  assert.strictEqual(with1([said('Sale today', 300, 400)], [said('Sale today', 380, 400)]), true, 'words that wander'); assert.strictEqual(with1([said('Task 2 of 5', 500, 90)], [said('Task 3 of 5', 500, 90)]), false, 'other words'); assert.strictEqual(with1([], [said('Wrong password', 300, 400)]), false, 'words that came');
  assert.strictEqual(after(page.slice(0, 3)), false, 'one left');
  assert.strictEqual(after([{ ...page[0], center: { x: 100, y: 160 }, frame: { x: 80, y: 152, w: 40, h: 16 } }, ...page.slice(1)]), false, 'one is elsewhere');
  assert.strictEqual(after([page[0], page[1], { ...page[2], value: 'abc' }, page[3]]), false, 'a field says something else');
  assert.strictEqual(after([page[0], page[1], { ...page[2], focused: false }, { ...page[3], focused: true }]), false, 'the keyboard went elsewhere');
  assert.strictEqual(after(page, { app: 'Mail' }), false, 'another app'); assert.strictEqual(createScreenStream().next(view(page)).calm, false, 'nothing was told before');
});
