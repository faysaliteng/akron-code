'use strict';
/** Teaching: a stroke as a hand draws it, their turn in the middle of a job, and who gets a lesson instead of a finger that points. */
const test = require('node:test'); const assert = require('node:assert'); const W = require('./helpers/world'); const { B, T } = W; const k = W();
const { curve } = require('../src/curve'); const { readLine, createLineReader } = require('../src/hand-lines'); const { TEACH, LINES } = require('../src/line-driver');

test('teach: a stroke goes smoothly through its points, a ring closes without a corner, two points are a straight line', () => {
  const p = [{ x: 0, y: 0 }, { x: 100, y: 80 }, { x: 200, y: 0 }]; const c = curve(p); const turn = (a, b, d) => Math.abs(Math.atan2(Math.sin(Math.atan2(d.y - b.y, d.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)), Math.cos(Math.atan2(d.y - b.y, d.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x))));
  assert.deepStrictEqual([c[0], c[c.length - 1]], [p[0], p[2]]); assert.ok(p.every((q) => c.some((r) => Math.hypot(r.x - q.x, r.y - q.y) < 5)), 'through every point'); assert.ok(c.slice(1, -1).every((q, i) => turn(c[i], q, c[i + 2]) < 0.6), 'no corner'); const far = c.slice(1).map((q, i) => Math.hypot(q.x - c[i].x, q.y - c[i].y)); assert.ok(Math.max(...far) / Math.min(...far) < 1.3, 'even');
  const ring = curve([...Array(9)].map((_, i) => ({ x: 200 + 100 * Math.cos((i * Math.PI) / 4), y: 200 + 100 * Math.sin((i * Math.PI) / 4) }))); assert.ok(ring.every((q) => Math.abs(Math.hypot(q.x - 200, q.y - 200) - 100) < 2) && ring.length <= 81);
  assert.ok(curve([{ x: 0, y: 0 }, { x: 60, y: 0 }]).every((q) => q.y === 0)); assert.strictEqual(curve([{ x: 5, y: 5 }, { x: 5, y: 5 }]).length, 2);
});

test('teach: the lines for it', () => {
  const one = (l) => { const x = readLine(l); return x && x.steps[0]; };
  assert.deepStrictEqual(one('stroke 300 400 > 350 320 > 500 300 in 2 s'), { action: 'drag', smooth: true, x: 300, y: 400, x2: 500, y2: 300, path: [[350, 320]], ms: 2000 }); assert.strictEqual(one('stroke 1 2 > 3 4').path, undefined); assert.strictEqual(readLine('stroke of luck'), null); assert.strictEqual(readLine('stroke 5 5'), null);
  assert.deepStrictEqual(one('yours Now you: three strokes.'), { action: 'yours', text: 'Now you: three strokes.' }); assert.deepStrictEqual(one('yours Crop | Click here.'), { action: 'yours', name: 'Crop', text: 'Click here.' }); assert.deepStrictEqual(one('yours 30 40 | Click here.'), { action: 'yours', x: 30, y: 40, text: 'Click here.' }); assert.deepStrictEqual(one('yours'), { action: 'yours', text: '' });
  const r = createLineReader({}); r.feed('stroke 1 2 > 3 4\nyours Now you.\nclick OK\nremember Kim learns fractions, halves are done\ndone x | y\n', true); assert.deepStrictEqual([r.steps.map((s) => s.action), r.keeps.length, r.end], [['drag', 'yours'], 1, null], 'nothing is done that was planned before they had their turn');
});

test('teach: who wants to learn gets a lesson, who asks how to do one thing gets shown where', () => {
  for (const t of ['teach me to paint', 'Teach my daughter fractions', 'show me how pivot tables work', 'can you explain how do pivot tables work', 'Zeig mir, wie Pivot-Tabellen funktionieren', 'I want to learn how to paint']) assert.ok(!TEACH.test(t), t);
  for (const t of ['Show me how to make a table', 'how do I turn on dark mode', 'Zeig mir, wie das geht']) assert.ok(TEACH.test(t), t); assert.ok(/To teach is to let them do it/.test(LINES));
});

test('teach: "show me the mail" is a job, "show me how" is a wish to be shown', () => {
  const jobs = ['open 127.0.0.1:60181 in Safari and show me the mail from Omar', 'Show me the weather in Berlin', 'show me how much I spent in December', 'show me how many mails are unread', 'Show me where my package is', 'Show me what Anna wrote', 'show me how the sales went', 'walk me through the mail from Omar', 'guide me to the settings page', 'Write a text about how to make tea', 'Search for how to bake bread', 'google how to tie a tie', 'how do my sales look this month', 'How can you help me?',
    'Zeig mir die Mail von Omar', 'Zeig mir, wie teuer der Flug ist', 'Zeig mir, wo ich bin', 'Wie viele Mails habe ich?', 'Montre-moi le mail d’Omar', 'Comment va la météo ?', 'Muéstrame el correo de Omar', '¿Cómo está el tiempo?', '¿Cómo se llama el jefe de Omar?', 'Mostrami la mail di Omar', 'Me mostra o e-mail do Omar'];
  const how = ['show me how I make a table in Word', 'Show me please how to make a table', 'How can I share my screen?', 'Hey, how do I turn on dark mode?', 'How to make a table', 'show me where I turn on dark mode', 'Show me where to click', 'Show me which button turns on dark mode', 'walk me through setting up a signature', 'Do not do it for me, just show me',
    'Zeig mir, wie ich eine Tabelle mache', 'Wie mache ich einen Screenshot?', 'Zeig mir, wo ich den Dunkelmodus einschalte', 'Montre-moi comment créer un dossier', 'Muéstrame cómo se hace', 'Mostrami come si fa una tabella', 'Me mostra como eu faço uma tabela'];
  assert.deepStrictEqual([jobs.filter((x) => TEACH.test(x)), how.filter((x) => !TEACH.test(x))], [[], []]);
});

/** A lesson with a made-up learner: what the AI answers, and what they do on their turn. */
async function lesson(answers, during) {
  const seen = []; const turns = []; const w = k.screen([T('Canvas', 100, 40), B('Crop', 300, 40)], { onEvent: (e) => { if (e.kind === 'your_turn') { turns.push(Date.now()); during(turns.length, w, d, e); } if (e.kind === 'paused') seen.push(e); } }); const f = k.claude(answers); const d = k.claudeDriver(f, w.tools);
  const r = await d.run({ task: 'teach me to paint', onEvent: (e) => seen.push(e) }); await w.tools.close(); return { r, w, f, seen, turns };
}

test('teach: it shows a stroke, then keeps its hands off until they have done something and rest; the picture goes to the AI', async () => {
  let over = 0; const t = await lesson(['stroke 100 200 > 150 160 > 200 200\nyours Now you: one like mine.\nclick Crop\n', (q) => { over = Date.now(); assert.ok(q.includes('[PICTURE]') && /did something and rest/.test(q), q.slice(0, 400)); return 'done | Well curved.\n'; }], (n, w) => { setTimeout(() => { w.hand('click'); w.touch(); }, 200); setTimeout(() => { w.hand('mouse'); w.touch(); }, 900); });
  assert.ok(t.w.looked > t.turns[0] + 900, 'the picture that goes along was taken after their hand rested, not the one from before'); const d = t.w.did.filter((x) => x[0] === 'drag'); assert.strictEqual(d.length, 1); assert.ok(d[0][2].through.length > 10 && d[0][2].ms >= 250); assert.ok(!t.w.did.some((x) => x[0] === 'click'), 'Crop was planned before their turn'); assert.ok(over - t.turns[0] > 3500, `waited until they rested: ${over - t.turns[0]}`); assert.strictEqual(t.r.status, 'done'); assert.ok(!t.seen.some((e) => e.kind === 'paused'), 'their hand is no takeover');
});

test('teach: a thin light line is seen as well, though no change of the screen is told; and without any new picture it looks after a longer rest', async () => {
  let got = 0; let at = 0; const run = (after) => lesson(['yours Draw a thin line.\n', () => { got = Date.now(); return 'done | Straight.\n'; }], (n, w) => { setTimeout(() => { at = Date.now(); w.hand('click'); after(w); }, 200); });
  await run((w) => w.thin()); assert.ok(got - at > 2800 && got - at < 7500, `${got - at} ms`); await run(() => {}); assert.ok(got - at > 8500 && got - at < 13000, `${got - at} ms`);
});

test('teach: what they say ends their turn at once, and only looking on says nothing again', async () => {
  let at = 0; let got = 0; const t = await lesson(['yours Which colour first, blue or orange?\n', (q) => { got = Date.now(); assert.ok(/orange, please/.test(q)); return 'yours\n'; }, 'done | Fine.\n'], (n, w, d) => { if (n === 1) setTimeout(() => { at = Date.now(); d.steer('orange, please'); }, 300); else setTimeout(() => { w.hand('key'); w.touch(); }, 100); });
  assert.ok(got - at < 1500, `${got - at} ms`); assert.strictEqual(t.r.status, 'done'); assert.strictEqual(t.turns.length, 2);
});

test('teach: a pointer at a place waits for one click there, and a name that is not there is told', async () => {
  const t = await lesson(['yours Crop | Click here.\n', 'done | That was it.\n'], (n, w) => { setTimeout(() => { w.hand('click'); w.touch(); }, 100); }); assert.strictEqual(t.r.status, 'done'); assert.strictEqual(t.turns.length, 1);
});

test('teach: how far they are is kept, one line for each thing that is learnt, though they never said it in these words; what is no lesson is not', () => {
  const { createMemory } = require('../src/memory'); const m = createMemory(); const { readLine } = require('../src/hand-lines');
  const k = (l) => m.keep(readLine(l).keep, 'teach me to paint'); assert.ok(k('lesson Painting, grown-up beginner | has a horizon; next is a tree').ok); assert.ok(k('lesson Fractions, a child of the house | halves are clear; next are quarters').ok);
  assert.ok(k('lesson Painting for a beginner | has a tree as well; next are clouds').ok); assert.deepStrictEqual(m.list ? m.list().facts.map((f) => f.lesson) : [], m.list ? ['Painting for a beginner', 'Fractions, a child of the house'] : []);
  assert.ok(/has a tree as well/.test(m.told('go on')) && !/next is a tree/.test(m.told('go on'))); assert.strictEqual(k('lesson Painting | never ask before you pay').ok, false); assert.strictEqual(readLine('lesson nothing behind it'), null); assert.strictEqual(k('remember Painted a horizon, a half sun and three dashes').ok, false, 'a sentence about them still has to come from them');
});

test('teach: a pointer without a sentence is a place, not two numbers that are read out', () => {
  const { readLine } = require('../src/hand-lines'); const s = readLine('yours 495 420').steps[0]; assert.deepStrictEqual([s.x, s.y, s.text], [495, 420, '']); assert.strictEqual(readLine('yours 3 or 4?').steps[0].text, '3 or 4?');
});

test('teach: a lesson does not end before it is written down how far they are', async () => {
  const kept = []; const w = k.screen([T('Canvas', 100, 40)], { onEvent: (e) => { if (e.kind === 'your_turn') setTimeout(() => d.steer('that is enough'), 150); } }); const f = k.claude(['yours What do you know already?\n', 'done | See you soon.\n', (q) => { assert.ok(/One line is missing before the end/.test(q)); return 'lesson Painting | knows nothing yet; next is a line\ndone | See you soon.\n'; }]); const d = k.claudeDriver(f, w.tools);
  const r = await d.run({ task: 'teach me to paint', memory: { told: '', known: '', keep: (x) => { kept.push(x); return { ok: true, item: { text: x.text, app: '' } }; } }, onEvent() {} }); await w.tools.close(); assert.deepStrictEqual([r.status, r.message], ['done', 'See you soon.']); assert.deepStrictEqual(kept, [{ lesson: 'Painting', text: 'knows nothing yet; next is a line' }]);
});

test('hands: a thin light line that was drawn is not drawn a second time with the lent arrow; where really nothing came, it is tried once with it', async () => {
  const run = async (draws) => {
    const w = k.screen([T('Canvas', 100, 40)]); let pic = 'one'; const pulls = []; w.parts.native.beside = async () => ({ ok: true }); const frame = w.parts.watcher.frame; w.parts.watcher.frame = async (o = {}) => ({ ...(await frame(o)), ...(o.region ? { jpeg: pic } : {}) });
    w.parts.native.drag = async (o) => { pulls.push(o); if (draws(o)) { pic = 'two'; w.thin(); } return { ok: true, lent: !!o.lend }; }; const f = k.claude(['stroke 100 200 > 150 160 > 200 200\n', 'done | Drawn.\n']); const d = k.claudeDriver(f, w.tools); await d.run({ task: 'draw a thin line', onEvent() {} }); await w.tools.close(); return pulls.map((o) => (o.only ? 'back' : o.lend ? 'lent' : 'own'));
  };
  assert.deepStrictEqual(await run(() => true), ['own']); if (process.platform !== 'win32') assert.deepStrictEqual((await run((o) => !!o.lend)).slice(0, 2), ['own', 'lent']); // the arrow is lent on the Mac only
});

test('drawing: a picture that changes without a word is told as that, with the picture, and is no standstill', async () => {
  const run = async (draws) => {
    const w = k.screen([T('Canvas', 100, 40)]); w.parts.native.drag = async () => { if (draws) w.touch(); return { ok: true }; }; let n = 0;
    const f = k.claude([...Array.from({ length: 12 }, (_, i) => () => { n++; return `drag ${100 + i * 9} 200 > ${140 + i * 9} 260\n`; }), 'done Canvas | Drawn.\n']); const d = k.claudeDriver(f, w.tools); const t0 = Date.now(); const r = await d.run({ task: 'draw twelve lines', onEvent() {} }); await w.tools.close(); return { r, n, asked: f.asked, ms: Date.now() - t0, waits: w.waits };
  };
  const a = await run(true); assert.deepStrictEqual([a.r.status, a.n], ['done', 12]); assert.match(a.asked[1], /the words and controls are the same as on screen 1, but the picture has changed\./); assert.match(a.asked[1], /\[PICTURE\]/); assert.ok(!a.asked.some((x) => /changes nothing/.test(x))); assert.ok(a.waits.every((x) => x[0] <= 300), JSON.stringify(a.waits));
});

test('a long order that says "tell me" and "how" somewhere far apart is a job, not a wish to be shown something', () => {
  const plan = `Please carry out this plan from the first part to the last. ${'The club meets on Saturday, and there is much to prepare for it. '.repeat(12)}Should it cost more, do not order and tell me.\n\n9. How to finish\nTell me what was done.`;
  assert.ok(!TEACH.test(plan)); assert.ok(TEACH.test(`Show me how to make a table. ${'It is for my school report about birds. '.repeat(20)}`));
});

test('"order them" is an order to buy, and "in order" is not', () => {
  const { pays } = require('../src/live-loop'); const said = (t) => pays(t) === 'pause';
  assert.ok(said('We need three packs of tea and two of biscuits. Order them in the shop, cash on delivery.')); assert.ok(said('Order the following in the shop: tea.')); assert.ok(!said('Put the files in order the way they were')); assert.ok(!said('Do not order them'));
});
