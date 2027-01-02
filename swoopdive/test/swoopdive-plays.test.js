'use strict';
require('./helpers/seal');
/** Small programs of the AI that act by themselves on every new picture (plays.js), on a made-up screen with a made-up clock. */
const { test } = require('node:test'); const assert = require('node:assert');
const { HOW_RECKONS, createPlay, createTracks, pace, playedBefore, amiss, NAMES } = require('../src/plays'); const { createSlide } = require('../src/slide');

/** A screen of 1000 x 600 points whose things go by a clock of its own; a picture every 16 ms, shown 20 ms before it can be looked at. */
function world({ things = () => [], colors = () => [255, 255, 255], hand = null, step = 16 } = {}) {
  const w = { t: 0, did: [], paused: false, over: '' };
  w.later = []; const passes = async (ms) => { w.t += ms; for (const x of w.later.splice(0)) if (w.t >= x[0]) x[1](); else w.later.push(x); await null; };
  w.eyes = async ({ after = -1, wait = 0, ask = [] }) => {
    const id = () => Math.floor(w.t / step); const end = w.t + wait; while (id() <= after && w.t < end) await passes(Math.min(1, end - w.t)); await passes(0.4); const at = id() * step - 20;
    return { ok: true, frame: id(), at, saw: ask.map((q) => (q.color ? things(at).filter((a) => a.c === q.color.join() && (!q.within || (a.x >= q.within.x && a.x <= q.within.x + q.within.w && a.y >= q.within.y && a.y <= q.within.y + q.within.h))).map((a) => [a.x, a.y, a.x - a.w / 2, a.y - a.h / 2, a.x + a.w / 2, a.y + a.h / 2, a.w * a.h]) : colors(q, at))) };
  };
  w.hand = async (q) => { const no = hand && hand(q); if (no) return no; await passes(q.do === 'move' ? 0.5 : 3); if (q.do !== 'off' || w.off) w.did.push({ ...q, t: w.t }); return { ok: true }; };
  w.play = (source, o = {}) => createPlay({ source, ms: 20000, eyes: w.eyes, hand: w.hand, now: () => w.t, sleep: (ms) => new Promise((r) => { setImmediate(() => { passes(Math.max(ms, 0.2)).then(r); }); }), toPoint: (x, y) => (x >= 0 && y >= 0 && x <= 1000 && y <= 600 ? { x: Math.round(x), y: Math.round(y) } : null), toSeen: (p) => ({ ...p }), over: () => w.over, paused: () => w.paused, ...o });
  return w;
}
const RED = '220,40,40'; const GREEN = '40,170,70'; const box = (c, x, y, w = 30, h = 30) => ({ c, x, y, w, h });

test('program: where a thing is, how fast it goes, and when it is somewhere: the key is pressed in that moment', async () => {
  const w = world({ things: (t) => [box(RED, 100 + t * 0.21, 300)] }); // 210 points a second: at x 700 after 2857 ms
  const p = w.play('let a\ndo { next(); a = area("red") } while (now() < 600)\nwait(msTo(a, 700))\npress("space")\nreturn Math.round(a.vx)');
  const e = await p.run; assert.strictEqual(e.why, 'it gave back 210'); const d = w.did.find((x) => x.do === 'keydown'); assert.strictEqual(d.key, 'space'); assert.ok(Math.abs(d.t - 2857) < 12, `pressed at ${d.t}`); assert.ok(w.did.some((x) => x.do === 'keyup'), 'and let go');
});
test('program: afterwards it can be told what was there from when to when, by the looks and by the words, and when what was pressed', async () => {
  const w = world(); const has = (t) => [...(t >= 1000 && t < 2000 && t !== 1400 ? [1] : []), ...(t >= 1600 && t < 2600 ? [2] : []), ...(t === 3200 ? [2] : [])]; // one look that missed the first thing, and one that saw the second alone
  const shows = () => { const l = []; for (let t = Math.max(0, Math.ceil((w.t - 9000) / 200) * 200); t <= w.t - 800; t += 200) l.push({ at: t, has: has(t), ms: 800 }); return l; };
  const p = w.play('while (now() < 5000) { next(); shows(["a cat jumps", "a pot breaks"]); if (words("Play now")) { press("2", 40); wait(400) } }\nreturn "through"', { shows, words: async () => (w.t >= 2000 && w.t < 2700 ? [{ x: 10, y: 10, w: 50, h: 10 }, ...(w.t >= 2300 ? [{ x: 90, y: 10, w: 50, h: 10 }] : [])] : []) });
  assert.strictEqual((await p.run).why, 'it gave back through'); const f = p.film(); assert.match(f, /"a cat jumps": 1\.00-1\.80; "a pot breaks": 1\.60-2\.40, 3\.20\./); assert.match(f, /Words: "Play now": 2\.0\d-2\.\d\d, 2 at once 2\.\d\d-2\.\d\d\./); assert.match(f, /Done: 2\.0\d press 2, 2\.\d\d press 2\.$/); assert.doesNotMatch(f, /from .* on/);
  const short = p.film(260); assert.ok(short.length <= 330, short); assert.match(short, /, from \d+\.00 on/); const q = w.play('press("a")'); await q.run; assert.strictEqual(q.film(), '', 'nobody looked and nothing was read: there is nothing to compare');
});
test('program: a slow thing too, which goes only a few points a second', async () => {
  const w = world({ things: (t) => [box(RED, 400 + t * 0.0064, 300)] }); const p = w.play('let a\ndo { next(); a = area("red", 300, 200, 600, 400) } while (now() < 2500)\nconst b = ahead(a, 10000)\nreturn [Math.round(a.vx * 10) / 10, Math.round(b.x)]');
  assert.strictEqual((await p.run).why, 'it gave back [6.4, 480]');
});
test('program: several things of one color keep apart, each with its own speed and number', () => {
  const track = createTracks(); let l; for (let t = 0; t <= 600; t += 16) l = track([box(RED, 100 + t * 0.1, 50), box(RED, 400 - t * 0.1, 50), box(RED, 250, 90)].map((a) => ({ ...a, size: a.w * a.h })), t);
  assert.deepStrictEqual(l.map((a) => Math.round(a.vx)), [100, -100, 0]); assert.strictEqual(new Set(l.map((a) => a.id)).size, 3);
  assert.deepStrictEqual(pace([{ t: 0, x: 1, y: 1 }]), { vx: 0, vy: 0 });
});
test('program: the button is held along a way and let go where it says', async () => {
  const w = world(); const e = await w.play('down(100, 100)\nmove(200, 150)\nmove(300, 200, 80)\nup()\nclick(50, 60)').run; assert.ok(e.ok, e.why);
  assert.deepStrictEqual(w.did.map((d) => [d.do, d.x, d.y]), [['down', 100, 100], ['move', 200, 150], ['move', 300, 200], ['up', 300, 200], ['click', 50, 60]]); assert.strictEqual(w.did[2].ms, 80);
});
test('program: what color stands at a place, also as a plain word', async () => {
  const w = world({ colors: (q, t) => (t > 500 ? [60, 200, 90] : [60, 60, 60]) }); const e = await w.play('while (!is(300, 200, "green")) next()\nreturn color(300, 200) + " " + (now() > 480 && now() < 560)').run; assert.strictEqual(e.why, 'it gave back green true');
});
test('program: it ends with its time, with the job, and nothing stays pressed', async () => {
  let w = world(); w.off = true; let e = await w.play('hold("a")\nwhile (true) next()', { ms: 900 }).run; assert.strictEqual(e.why, 'its time was over'); assert.ok(e.ok); assert.strictEqual(w.did[w.did.length - 1].do, 'off');
  w = world(); w.off = true; const p = w.play('try { hold("a"); while (true) next() } catch (x) { while (true) next() }'); w.later.push([500, () => { w.over = 'stopped'; }]); e = await p.run; assert.strictEqual(e.why, 'stopped', 'its own catch does not keep it alive'); assert.strictEqual(w.did[w.did.length - 1].do, 'off');
  w = world(); const q = w.play('let i = 0\nwhile (true) { next(); i++ }'); w.later.push([500, () => q.stop('something else began')]); assert.strictEqual((await q.run).why, 'something else began');
});
test('program: another program in front ends it; something that stands in the way is an error it may take care of', async () => {
  let w = world({ hand: (q) => (q.do === 'click' ? { ok: false, code: 'elsewhere', error: 'another app came to the front' } : null) }); let e = await w.play('while (true) { try { click(1, 1) } catch (x) {} next() }').run; assert.strictEqual(e.why, 'another app came to the front'); assert.ok(!e.ok);
  w = world({ hand: (q) => (q.do === 'click' ? { ok: false, code: 'never', error: 'there is "Delete" at that place' } : null) }); e = await w.play('click(1, 1)').run; assert.match(e.why, /^line 1: click 1 1: there is "Delete" at that place/);
});
test('program: while the person has the mouse nothing is pressed, and then it goes on', async () => {
  const w = world(); w.off = true; const p = w.play('hold("a")\nwhile (now() < 3000) next()\nclick(5, 5)'); w.later.push([400, () => { w.paused = true; }], [900, () => { w.paused = false; }]); const e = await p.run; assert.ok(e.ok, e.why); assert.strictEqual(w.did[1].do, 'off', 'what was held is let go of'); assert.ok(w.did.some((d) => d.do === 'click'));
});
test('program: only plain keys, places in the picture, colors that are some; the line is told', async () => {
  for (const [s, why] of [['press("return")', /^line 1: a program presses only plain keys/], ['hold("cmd+q")', /only plain keys/], ['next()\nclick(5000, 1)', /^line 2: 5000 1 is outside the picture/], ['areas("shiny")', /is no color/], ['click(undefined, 3)', /x is missing/], ['area("red", 1, 2)', /four numbers/], ['fetch("http://x")', /there is no "fetch"/], ['let a = ', /line 1/]]) { const e = await world().play(s).run; assert.ok(!e.ok && e.wrong, s); assert.match(e.why, why); }
});
test('program: when it has done nothing and noted nothing for a while, that is said in so many words; while it is busy, or has never pressed anything, it is not', async () => {
  const at = async (source, ms, also = null) => { const w = world(); const p = w.play(source, { ms: 60000 }); let r; w.later.push([ms, () => { r = p.report(); if (!also) p.stop('enough'); }]); if (also) w.later.push([also, () => { r = [r, p.report()]; p.stop('enough'); }]); await p.run; return r; };
  assert.match(await at('click(5, 5)\nwhile (true) next()', 9000), /For the last 9 s it has done nothing and noted nothing: compare that with the picture\./); assert.doesNotMatch(await at('while (true) { click(5, 5); wait(1000) }', 9000), /done nothing/); assert.doesNotMatch(await at('click(5, 5)\nwhile (true) { note("seen"); wait(1000) }', 9000), /done nothing/); assert.doesNotMatch(await at('while (true) next()', 9000), /For the last/, 'it says already that it has not pressed anything');
  const [x, y] = await at('click(5, 5)\nwhile (true) next()', 3000, 12000); assert.doesNotMatch(x, /For the last/); assert.match(y, /For the last 12 s it has done nothing/, 'counted from the last deed, not from the last report');
});
test('program: it speaks up while it goes on, a value is changed from outside, and what it did is told once', async () => {
  const w = world(); const p = w.play('let goal = 1\nnote("begun")\ntell("which one?")\nwhile (goal === 1) next()\nclick(goal, 7)\nreturn "at " + goal'); await p.news(1000); assert.match(p.report(), /^Your program goes on, .* It says: which one\?\. Its notes: .*begun\. It has not pressed anything\.$/);
  assert.deepStrictEqual(await p.change('goal = 40'), { ok: true }); await p.run; const r = p.report(); assert.match(r, /^Your program ended after .* s: it gave back at 40\. Done by it since you heard last: [\d.]+ s click 40 7\.$/); assert.ok(!/which one/.test(p.report())); assert.strictEqual((await p.change('goal = 2')).ok, false);
});
test('program: a round without next is no way to hold everything up', async () => { const e = await world().play('while (true) {}').run; assert.match(e.why, /put next\(\) or wait/); });

const { computer, button, until } = require('./helpers/computer'); const { createLineReader, readLine } = require('../src/hand-lines');
/** The eyes and hands of the helper, made up: a red thing at 300 200, and what the hands were told. */
function helper() { const x = { did: [], frame: 0 }; x.native = { eyes: async (q) => (await new Promise(setImmediate), { ok: true, frame: ++x.frame, at: Date.now(), saw: (q.ask || []).map((k) => (k.color ? [[300, 200, 290, 190, 310, 210, 400]] : [250, 250, 250])) }), hand: async (q) => { x.did.push(q); return { ok: true }; } }; return x; }
test('program: written between two lines it is one step; what stands in it is no line for the hands, also while it is still being written', () => {
  const all = 'program 90 s\nlet n = 0\n\nwhile (n < 3) {\n  next()\n  click(100, 200)\n  n++\n}\nend program\nclick Next\n'; const r = createLineReader(); for (let i = 1; i <= all.length; i++) r.feed(all.slice(0, i)); r.feed(all, true);
  assert.deepStrictEqual(r.odd, []); assert.deepStrictEqual(r.steps.map((s) => [s.action, s.when, s.ms, s.name]), [['react', 'program', 90000, undefined], ['click', undefined, undefined, 'Next']]); assert.match(r.steps[0].program, /^let n = 0\n\nwhile[^]*\}$/);
  for (const t of ['program\n```js\nnext()\n```\nend program', 'program 2 min:\nnext()\nend', 'program 60 s\nnext()']) { const q = createLineReader(); q.feed(t); q.feed(t, true); assert.deepStrictEqual(q.steps.map((s) => s.program), ['next()'], t); assert.ok(!q.wild); }
  const s = (l) => (readLine(l) || { steps: [] }).steps[0]; assert.ok(s('program stop').off); assert.ok(s('program goes on').goes); assert.strictEqual(s('program goal = "left"').change, 'goal = "left"'); assert.strictEqual(s('program the lights'), undefined);
});
test('program: our own bar makes way for its mouse before each click, and all along a way with the button held', async () => {
  const x = helper(); const all = []; const { hand } = x.native; x.native.hand = (q) => { all.push([q.do, q.x]); return hand(q); }; const pc = computer({ controls: [button('Next', 100, 100)], native: x.native, deps: { platform: 'darwin', hud: { makeWay: async (l) => { await new Promise(setImmediate); all.push(['way', l[0].x, l.length]); } } } }); await pc.begin('Play the game'); all.length = 0;
  const r = await pc.do('react', { when: 'program', ms: 60000, program: 'click(200, 210)\nmove(250, 210)\ndown(300, 200)\nmove(400, 200)\nup()\nmove(500, 200)\npress("a")\nreturn "through"' }); assert.ok(r.ok, r.reason); assert.match(r.note, /it gave back through/);
  assert.deepStrictEqual(all.filter((d) => ['way', 'click', 'move', 'down'].includes(d[0])), [['way', 200, 1], ['click', 200], ['move', 250], ['way', 300, 2], ['down', 300], ['way', 400, 2], ['move', 400], ['move', 500]]);
});
test('program: it runs beside what comes next, by the checks of the loop; a click of another kind ends it, and so does the end of the job', async () => {
  const x = helper(); const pc = computer({ controls: [button('Next', 100, 100)], native: x.native, deps: { platform: 'darwin' } }); await pc.begin('Play the game'); let r = await pc.do('react', { when: 'program', ms: 60000, program: 'const a = area("red")\nclick(a.x, a.y)\nreturn "hit"' }); assert.ok(r.ok, r.reason); assert.match(r.note, /it gave back hit\. Done by it since you heard last: .*click 300 200/); assert.deepStrictEqual([x.did[0].do, x.did[0].x, x.did[0].y], ['click', 300, 200]); assert.ok(x.did[0].never, 'names that are never pressed unasked go with it');
  r = await pc.do('react', { when: 'program', ms: 600000, program: 'let goal = 1\nhold("a")\ntell("begun")\nwhile (true) next()' }); assert.ok(r.ok, r.reason); assert.match(r.note, /^Your program goes on.*It says: begun/); r = await pc.do('react', { when: 'program', change: 'goal = 2; tell("now " + goal)' }); assert.match(r.note, /It says: now 2/); r = await pc.do('react', { when: 'program', change: 'nothing = 2' }); assert.ok(!r.ok); assert.match(r.reason, /there is no "nothing"/);
  assert.ok((await pc.do('click', { name: 'Next' })).ok); assert.strictEqual(x.did[x.did.length - 1].do, 'off'); assert.match(pc.loop.playNews(), /something else needed the mouse/); assert.strictEqual(pc.loop.playNews(), '');
  const n = x.did.length; await pc.do('react', { when: 'program', program: 'tell("x")\nwhile (true) next()' }); await pc.end(); await until(() => x.did.length > n); assert.strictEqual(x.did[x.did.length - 1].do, 'off');
});
test('program: pictures that it takes in its moments reach the AI with the next answer, once, also when it has ended', async () => {
  const x = helper(); const asked = []; const pc = computer({ native: { ...x.native }, deps: { platform: 'darwin' } }); await pc.begin('Play the game'); const w = pc.watcher || pc.loop.watcher; if (w) { const was = w.frame.bind(w); w.frame = async (q) => { asked.push(q); return was(q); }; }
  const r = await pc.do('react', { when: 'program', ms: 60000, program: 'for (let i = 0; i < 11; i++) { picture("moment " + i, 100, 100, 300, 200); wait(70) }\npicture("all of it")\nreturn "seen"' }); assert.ok(r.ok, r.reason);
  const l = await pc.loop.shots(); assert.ok(Array.isArray(l) && l.length === 8, JSON.stringify((l || []).map((k) => k.what))); assert.strictEqual(l[0].what, 'moment 0'); assert.strictEqual(l[7].what, 'all of it'); for (const k of l) assert.ok(k.data && k.at >= 0); assert.deepStrictEqual(await pc.loop.shots(), []);
});
test('program: a new one takes over when the one before has nothing in its hand, and one that is written wrongly does not end it', async () => {
  const x = helper(); const pc = computer({ native: x.native, deps: { platform: 'darwin' } }); await pc.begin('Play the game'); const first = 'hold("a")\ntell("has it")\nwait(900)\nrelease("a")\ntell("put down")\nwhile (true) next()'; let r = await pc.do('react', { when: 'program', ms: 600000, program: first }); assert.match(r.note, /has it/);
  r = await pc.do('react', { when: 'program', ms: 600000, program: 'next(\nclick(1, 1)' }); assert.ok(!r.ok); assert.match(r.reason, /the new program was not begun: line \d+: .*The one before goes on/); assert.ok(pc.loop.playing());
  const t = pc.now(); r = await pc.do('react', { when: 'program', ms: 600000, program: 'press("b")\nreturn "mine"' }); assert.match(r.note, /it gave back mine/); const keys = x.did.filter((d) => d.key).map((d) => `${d.do} ${d.key}`); assert.deepStrictEqual(keys, ['keydown a', 'keyup a', 'keydown b', 'keyup b'], 'it let go by itself before the next one began'); assert.ok(pc.now() - t < 12000);
  await pc.do('react', { when: 'program', ms: 600000, program: 'hold("c")\ntell("never lets go")\nwhile (true) next()' }); const t2 = pc.now(); r = await pc.do('react', { when: 'program', ms: 600000, program: 'return "at last"' }); assert.match(r.note, /at last/); assert.ok(pc.now() - t2 >= 11900 && pc.now() - t2 < 14000, String(pc.now() - t2)); await pc.end();
});
test('program: back is the one before the last, again the last one', () => {
  const asked = []; const l = createLineReader({ played: (back) => { asked.push(!!back); return back ? 'one()' : 'two()'; } }); l.feed('program again 60 s\nprogram back 2 min\nprogram back', true); assert.deepStrictEqual(l.steps.map((s) => [s.program, s.ms, s.back, s.again]), [['two()', 60000, undefined, undefined], ['one()', 120000, undefined, undefined], ['one()', 600000, undefined, undefined]]); assert.deepStrictEqual(asked, [false, true, true]);
});
test('program: words that are not there are nothing, so that a question for them can be asked plainly', async () => {
  const x = helper(); const said = []; const p = createPlay({ source: 'if (words("Wait", 0, 0, 500, 100)) return "wrong"\nconst w = words("Go")\nreturn w.x + " " + w.y + " " + w.all.length', eyes: x.native.eyes, hand: x.native.hand, toPoint: (x, y) => ({ x, y }), toSeen: (q) => q, words: async (q) => { said.push(q.words); return q.words === 'Go' ? [{ x: 10, y: 20, w: 30, h: 10 }, { x: 90, y: 20, w: 30, h: 10 }] : []; } });
  const e = await p.run; assert.strictEqual(e.why, 'it gave back 25 25 2'); assert.deepStrictEqual(said, ['Wait', 'Go']);
});
test('program: how fast a thing goes that was there before is known from the first look on, and from two looks that lie well apart', async () => {
  const things = (t) => [box(RED, 300 + t * 0.006, 300, 8, 8), box(RED, 600, 300, 8, 8)]; const w = world({ things }); const moving = async () => [{ x: 300 + w.t * 0.006, y: 300, w: 9, h: 8, vx: 6.2, vy: 0, color: [220, 40, 40] }];
  const e = await w.play('const a = areas("red")\nreturn a.map((x) => Math.round(x.vx * 10) + " " + x.known).join(",")', { moving }).run; assert.strictEqual(e.why, 'it gave back 62 undefined,0 undefined');
  const n = await w.play('const a = area("red")\nreturn a.color + " " + areas([200, 0, 0]).map((x) => x.color.length)[0]', { moving }).run; assert.match(n.why, /^it gave back red (?:3|undefined)$/);
  const f = await world({ things }).play('area("red", 0, 0, 500, 500)\nwait(500)\nreturn Math.round(area("red", 0, 0, 500, 500).vx)').run; assert.strictEqual(f.why, 'it gave back 6');
});
test('program: until waits for what it asks and gives it back, or null in time; what moves can be asked for in one part, whatever its color', async () => {
  const w = world({ things: (t) => [box(RED, 100 + t * 0.2, 300)] }); const moving = async () => [{ x: 100 + w.t * 0.2, y: 300, w: 30, h: 30, vx: 200, vy: 0, color: [220, 40, 40] }, { x: 700, y: 500, w: 9, h: 9, vx: 0, vy: 40, color: [40, 170, 70] }];
  const e = await w.play('const a = until(() => moves(0, 200, 800, 400).find((m) => m.vx > 5 && m.x > 300), 5000)\nwait(msTo(a, 700))\nconst b = until(() => area("green"), 300)\nreturn a.color + " " + moves(0, 200, 800, 400).length + moves().length + " " + b', { moving }).run; assert.strictEqual(e.why, 'it gave back red 12 null'); assert.ok(e.ms >= 3290 && e.ms < 3360, String(e.ms));
  const f = await world().play('next()\nuntil(() => nothing.x, 50)').run; assert.match(f.why, /^line 2: /); assert.strictEqual((await world().play('function until(a) { return a + 1 }\nreturn until(1)').run).why, 'it gave back 2');
});
test('program: it hears what is said since a moment, also a sentence that is not over yet, and goes by it', async () => {
  const w = world(); const l = []; w.later.push([500, () => l.push({ began: 400, at: 500, text: 'Hang' })], [700, () => { l[0] = { began: 400, at: 700, text: 'Hang on.' }; }], [1500, () => l.push({ began: 1200, at: 1500, text: 'Take the LEFT one' })]);
  const e = await w.play('const t = now()\nwhile (!heard(t).includes("hang on")) next()\nnote(now())\nconst u = now()\nif (heard(u)) return "old words"\nwhile (!heard(u)) next()\nreturn heard(u)', { voices: () => l }).run; assert.strictEqual(e.why, 'it gave back take the left one');
});
test('program: what is said reaches it through the loop, word by word', async () => {
  const x = helper(); const pc = computer({ native: x.native, deps: { platform: 'darwin' } }); await pc.begin('Do as the voice says'); const at = pc.now(); pc.loop.overheard({ began: at - 9000, at: at - 8000, text: 'Right' }); pc.loop.overheard({ began: at, at, text: 'Now' }); pc.loop.overheard({ began: at, at: at + 5000, text: 'Now left' }); const q = await pc.do('react', { when: 'program', ms: 60000, program: 'while (!heard().includes("left")) next()\nreturn heard()' }); assert.match(q.note, /it gave back now left/); await pc.end();
});
test('program: somebody looks along for it: it gets every answer with the moment of its picture, and never waits for one', async () => {
  const w = world(); const asked = []; const film = (t) => (t >= 1000 && t < 1500 ? [2] : t >= 2000 && t < 2600 ? [1, 2] : []); // an answer to every picture, a new one each 250 ms, 900 ms later
  const shows = (things, part) => { asked.push({ things, part, t: w.t }); const l = []; for (let at = 0; at + 900 <= w.t; at += 250) l.push({ at, has: film(at), ms: 900 }); return l; };
  const e = await w.play('const t = 900\nlet s = null\nwhile (!s) { next(); s = shows(["a cat jumps", "a pot breaks"], 100, 50, 900, 500).find((x) => x.at > t && x.what.length) }\nconst late = now()\nconst two = until(() => shows(["a cat jumps", "a pot breaks"], 100, 50, 900, 500).find((x) => x.what.length === 2), 5000)\nreturn [s, late < 2000, two.what]', { shows }).run;
  assert.strictEqual(e.why, 'it gave back [{at: 1000, what: [2], late: 900}, true, [1, 2]]'); assert.deepStrictEqual([asked[0].things, asked[0].part], [['a cat jumps', 'a pot breaks'], { x: 100, y: 50, w: 800, h: 450 }]); assert.ok(asked.length > 50, 'it goes on with every picture meanwhile');
});
test('program: without a quick AI that is said, and one that fails in the middle does not end the program', async () => {
  const w = world(); assert.match((await w.play('shows(["a cat"])').run).why, /line 1: no quick AI can look along/); assert.match((await w.play('shows([])', { shows: () => [] }).run).why, /shows needs a list/);
  let n = 0; const p = w.play('let k = 0\nwhile (now() < 500) { next(); k += shows(["a cat"]).length }\nreturn k > 0', { shows: () => (++n < 4 ? [{ at: 0, has: [1], ms: 5 }] : 'the quick look does not work now: no answer') }); assert.strictEqual((await p.run).why, 'it gave back true'); assert.strictEqual((p.report().match(/does not work now/g) || []).length, 1);
});
test('program: the quick eyes of the job reach it through the loop, and see nothing while something hidden stands there', async () => {
  const x = helper(); const pc = computer({ native: x.native, deps: { platform: 'darwin' } }); await pc.begin('Play the game'); const at = pc.now(); const got = []; pc.loop.looksAlong((things, part) => { got.push([things, part]); return [{ at: at + 5, has: [1], ms: 800 }]; });
  const q = await pc.do('react', { when: 'program', ms: 60000, program: 'return shows(["a cat jumps"], 100, 100, 300, 200).map((s) => s.what)' }); assert.match(q.note, /it gave back \[\[1\]\]/); assert.deepStrictEqual(got[0][0], ['a cat jumps']); assert.ok(got[0][1].w > 0 && got[0][1].h > 0); await pc.end();
});
test('program: a fault in it is told with its line, an empty one is none, and it runs on Linux too', async () => {
  const x = helper(); let pc = computer({ native: x.native, deps: { platform: 'darwin' } }); await pc.begin('Play the game'); let r = await pc.do('react', { when: 'program', program: 'next()\npress("return")' }); assert.ok(!r.ok); assert.match(r.reason, /line 2: a program presses only plain keys/); assert.ok(!(await pc.do('react', { when: 'program', program: ' ' })).ok); await pc.end();
  pc = computer({ native: x.native, deps: { platform: 'linux' } }); await pc.begin('Play the game'); r = await pc.do('react', { when: 'program', program: 'next()' }); assert.ok(r.ok, r.reason); await pc.end();
});
test('program: kept with a note, told at the next job of this kind, and begun again by one short line', async () => {
  const { createMemory } = require('../src/memory'); let kept = null; const m = createMemory({ read: () => kept, write: (x) => { kept = JSON.parse(JSON.stringify(x)); } }); const src = 'let goal = 1\nwhile (true) next()';
  assert.ok(m.keepPlay({ task: 'Play the marble game to the end', source: src, note: 'Good at slow ones' }).ok); assert.ok(!m.keepPlay({ task: 'x y z', source: '' }).ok); assert.ok(!m.keepPlay({ task: 'Play the marble game', source: src, note: 'my password: Tr0ub4dor&3xyz' }).ok);
  const again = createMemory({ read: () => kept }); assert.strictEqual(again.playFor('Play the marble game to the end').source, src); assert.strictEqual(again.playFor('Write a mail to Anna about lunch'), null); assert.deepStrictEqual(again.list().plays.map((p) => [p.lines, p.note, p.source]), [[2, 'Good at slow ones', undefined]]);
  assert.ok(m.keepPlay({ task: 'Play the marble game to the end', source: `${src}\n// better`, note: '' }).ok); assert.strictEqual(kept.plays.length, 1); assert.strictEqual(kept.plays[0].times, 2); assert.ok(m.drop(kept.plays[0].id)); assert.strictEqual(m.playFor('Play the marble game to the end'), null);
  const r = createLineReader({ played: () => src }); r.feed('program again 600 s\nprogram goal = 2\nkeep program | sorts well; the places are of this window', true); assert.deepStrictEqual(r.odd, []); assert.deepStrictEqual(r.steps.map((s) => [s.when, s.program, s.ms, s.again, s.change]), [['program', src, 600000, undefined, undefined], ['program', undefined, 60000, undefined, 'goal = 2']]); assert.deepStrictEqual(r.keeps, [{ program: true, text: 'sorts well; the places are of this window' }]); assert.ok(r.program);
  const k = createLineReader(); k.feed('program keep | waits, then turns\nlet goal = 1\n// watch\nend program\ndone | All is played.', true); assert.deepStrictEqual([k.steps.length, k.odd, k.keeps, k.end.say], [0, [], [{ program: true, source: 'let goal = 1\n// watch', text: 'waits, then turns' }], 'All is played.']);
  const k2 = createLineReader(); k2.feed('keep program | waits\ndone | All is played.', true); assert.deepStrictEqual([k2.steps.length, k2.keeps, k2.end.say], [0, [{ program: true, text: 'waits' }], 'All is played.']);
  for (const [text, on] of [['program 9 s\nif (heard(0)) return 1\nend program', true], ['program 9 s\nnext()\nend program', false], ['program again 9 s', true]]) { const l = createLineReader({ played: () => 'until(() => heard (0).includes("stop"), 900)' }); l.feed(text, true); assert.deepStrictEqual([l.steps.length, !!l.listen, !!l.listens], [1, on, false], text); }
  const q = createLineReader(); q.feed('program again', true); assert.deepStrictEqual([q.steps.length, q.odd.length], [0, 1]); const t = playedBefore({ source: src, note: 'n' }); assert.ok(t.includes(src) && /program again 600 s/.test(t)); assert.strictEqual(readLine('keep clicking Next').keep, undefined);
});
const { execFile } = require('node:child_process'); const path = require('node:path'); const fs = require('node:fs'); const BIN = path.join(__dirname, '..', '..', 'build', 'computer-helper', 'akron-computer-helper'); const built = process.platform === 'darwin' && fs.existsSync(BIN) && fs.readFileSync(BIN).includes('this is no deed of the hand');
test('program: the eyes of the helper find the areas of a color, its middle to a fraction of a point, and leave out what is hidden', { skip: !built }, async () => {
  const ask = (l) => new Promise((ok, no) => { const c = execFile(BIN, ['--play'], (e, out) => (e && e.code ? no(e) : ok(out.trim().split('\n').map((x) => JSON.parse(x))))); c.stdin.write(`${l.map((x, i) => JSON.stringify({ id: i, ...x })).join('\n')}\n`); setTimeout(() => c.stdin.end(), 700); }); // whatever comes in ends a wait
  const look = { play: 'look', w: 900, h: 500, boxes: [{ x: 100, y: 100, w: 41, h: 20, c: [220, 40, 40] }, { x: 300, y: 100, w: 10, h: 10, c: [200, 60, 50] }, { x: 500, y: 300, w: 60, h: 60, c: [40, 170, 70] }] }; const red = { color: [220, 40, 40], wide: 16 };
  const l = await ask([look, { cmd: 'eyes', ask: [red, { ...red, within: { x: 250, y: 50, w: 100, h: 100 } }, { x: 520, y: 320 }, { x: 5, y: 5 }, { x: 5000, y: 5 }] }, { cmd: 'eyes', ask: [red, { x: 105, y: 105 }], mask: [{ x: 90, y: 90, w: 60, h: 40 }] }, { cmd: 'eyes', after: 1e9, wait: 30 }]);
  const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= 1.1, `${a} / ${b}`)); assert.strictEqual(l[1].saw[0].length, 2); near(l[1].saw[0][0].slice(0, 6), [120.5, 110, 100, 100, 141, 120]); near(l[1].saw[1][0].slice(0, 6), [305, 105, 300, 100, 310, 110]); assert.deepStrictEqual(l[1].saw.slice(2), [[40, 170, 70], [255, 255, 255], null]); assert.strictEqual(l[2].saw[0].length, 1); assert.strictEqual(l[2].saw[1], null); assert.ok(l[3].now - l[1].now >= 28 && l[3].now - l[1].now < 90, 'a wait by the clock of the helper');
});
test('program: many points one after the other cost only a few looks, and a line is told as its colors', async () => {
  // a screen of its own: white, with green ground from y 400 on that has a gap from x 300 to 360; it answers for one point and for a whole part, as the helper does
  const at = (x, y) => (y >= 400 && !(x >= 300 && x < 360) ? [40, 170, 70] : [255, 255, 255]); let looks = 0; let old = false; const w = world();
  const eyes = async ({ ask = [] }) => { looks += ask.length ? 1 : 0; w.t += 0.4; return { ok: true, frame: Math.floor(w.t / 16), at: w.t, saw: ask.map((q) => { if (!q.part) return at(q.x, q.y); if (old) return [255, 255, 255]; const b = Buffer.alloc(q.part.w * q.part.h * 3); for (let j = 0; j < q.part.h; j++) for (let i = 0; i < q.part.w; i++) b.set(at(q.part.x + i, q.part.y + j), (j * q.part.w + i) * 3); return { ...q.part, rgb: b.toString('base64') }; }) }; };
  const find = 'let n = 0; const top = (x) => { for (let y = 300; y < 500; y += 4) { n++; if (color(x, y) === "green") return y } return null }\nconst gaps = []\nfor (let x = 200; x < 460; x += 4) if (top(x) === null) gaps.push(x)\nreturn gaps[0] + " " + gaps[gaps.length - 1] + " " + n';
  let e = await w.play(find, { eyes }).run; assert.strictEqual(e.why, 'it gave back 300 356 2050'); assert.ok(looks < 120, `${looks} looks for more than a thousand points`);
  looks = 0; e = await w.play('const r = row(450, 100, 500)\nconst c = column(200, 300, 499)\nreturn r.map((x) => x.color + " " + x.left + "-" + x.right).join(", ") + " | " + c.map((x) => x.color + " " + x.top + "-" + x.bottom + " " + x.h).join(", ")', { eyes }).run; assert.strictEqual(e.why, 'it gave back green 100-300, white 300-360, green 360-501 | white 300-400 100, green 400-500 100'); assert.strictEqual(looks, 2);
  // where every look takes long (Windows takes a picture for each), it is still one picture for many points, and not a new start for each few of them
  looks = 0; const slow = async (q) => { w.t += q.old ? 1 : 30; return eyes(q); }; e = await w.play(find, { eyes: slow }).run; assert.strictEqual(e.why, 'it gave back 300 356 2050'); assert.ok(looks < 200, `${looks} slow looks`);
  // a helper from before knows no parts: it is asked point by point, and the answer is the same
  old = true; e = await w.play('return row(450, 100, 500).map((x) => x.color + " " + x.left + "-" + x.right).join(", ") + " " + color(200, 450) + color(200, 300) + color(204, 450) + color(208, 450) + color(212, 450)', { eyes }).run; assert.strictEqual(e.why, 'it gave back green 100-300, white 300-360, green 360-501 greenwhitegreengreengreen');
  old = false; e = await w.play('row(450)', { eyes }).run; assert.match(e.why, /the left end is missing/);
});

/** A long made-up world: ground with gaps, hills behind it that slide more slowly, and somebody who walks along in front. `cam`: how far the view has gone. */
function land(k) {
  let seed = k * 7919; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; const ground = []; for (let x = 0; x < 4000;) { const w = 180 + rnd() * 260; ground.push([x, x + w]); x += w + 80 + rnd() * 60; } const cracks = Array.from({ length: 90 }, () => rnd() * 4000); const hills = Array.from({ length: 40 }, () => [rnd() * 4000, 40 + rnd() * 90]);
  return (sx, sy, cx, cy = 0, who = 0) => { const x = sx + cx; const y = sy + cy; if (who && Math.abs(sx - who) < 14 && sy > 320 && sy < 372) return [20, 20, 30]; if (y > 360) { if (ground.some(([a, b]) => x >= a && x <= b)) return cracks.some((c) => Math.abs(c - x) < 1.5) ? [230, 245, 255] : [120, 190 - (y - 360) * 0.2, 235]; } const hx = sx + cx * 0.3; const h = hills.find(([c, w]) => Math.abs(hx - c) < w); return h ? [120, 100 + (h[0] % 40), 160] : [60 + y * 0.2, 40, 110]; };
}
const partsOf = (at, w) => async ({ after = -1, wait = 0, ask = [] }) => { const end = w.t + wait; while (Math.floor(w.t / 16) <= after && w.t < end) w.t += Math.min(1, end - w.t); w.t += 0.4; return { ok: true, frame: Math.floor(w.t / 16), at: w.t, saw: ask.map((q) => { if (!q.part) return at(q.x, q.y); const b = Buffer.alloc(q.part.w * q.part.h * 3); for (let j = 0; j < q.part.h; j++) for (let i = 0; i < q.part.w; i++) b.set(at(q.part.x + i, q.part.y + j).map(Math.round), (j * q.part.w + i) * 3); return { ...q.part, rgb: b.toString('base64') }; }) }; };

test('program: how far the picture has slid as a whole, so that the same place stays the same, whoever walks through it', async () => {
  for (const k of [1, 2, 3, 4]) {
    const w = world(); const l = land(k); const eyes = partsOf((x, y) => l(x, y, 50 + w.t * 0.1, 0, 300 + (w.t / 9) % 60), w); // the view goes 100 points a second to the right
    const e = await w.play('let s\nlet worst = 0\nconst t0 = now()\nlet first = null\nwhile (now() < 4000) { next(); s = slid(0, 380, 1000, 599); if (first === null) first = s.t; const off = Math.abs(s.x + (s.t - first) * 0.1); if (off > worst) worst = off }\nreturn [worst < 3, Math.round(s.x / 10), Math.abs(s.y) < 1, s.cuts]', { eyes }).run; assert.match(e.why, /it gave back \[true, -(?:39|40), true, 0\]/, `world ${k}: ${e.why}`);
  }
});
test('program: a page that is scrolled slides up; what stands still has not slid, whoever walks in it; another picture is another picture', () => {
  const line = (n, f) => { const b = Buffer.alloc(n * 3); for (let i = 0; i < n; i++) b.set(f(i).map(Math.round), i * 3); return b; }; const share = [0.1, 0.3, 0.5, 0.7, 0.9];
  const shot = (l, cx, cy, who) => ({ rows: share.map((s) => line(1000, (x) => l(x, 380 + 220 * s, cx, cy, who))), columns: share.map((s) => line(500, (y) => l(1000 * s, 100 + y, cx, cy, who))) });
  const l = land(5); let s = createSlide(); s.feed(shot(l, 500, 0)); for (let y = 6; y <= 120; y += 6) { const r = s.feed(shot(l, 500, y)); assert.ok(Math.abs(r.y + y) < 2 && r.x === 0, `${y}: ${JSON.stringify(r)}`); }
  s = createSlide(); for (const who of [310, 420, 520, 640]) assert.deepStrictEqual(s.feed(shot(l, 100, 0, who)), { x: 0, y: 0, cuts: 0 });
  s = createSlide(); s.feed(shot(l, 100, 0)); s.feed(shot(l, 120, 0)); s.feed(shot(land(9), 2500, 0)); const r = s.feed(shot(land(9), 2500, 0)); assert.strictEqual(r.cuts, 1); assert.strictEqual(r.x, 0);
});
test('program: a name that nobody knows is found before it begins, with its line, and what it could be instead', async () => {
  assert.match(amiss('let a = 1\nwhile (Date.now() < 5) next()'), /^line 2: there is no "Date" here, the time is now\(\)$/); assert.match(amiss('setTimeout(() => foo(), 5)\nnew Thing()'), /line 1: there is no "setTimeout" here, use wait\(ms\), and no "foo" \(line 1\), "new Thing" \(line 2\)/);
  assert.strictEqual(amiss('const { a, b: [c = 2, ...d] } = { a: 1, b: [] }\nfunction f(p, { q }) { return g(p) + q }\nconst g = (x) => x + Math.max(...d, c)\nfor (const [k, v] of Object.entries({})) { try { f(k, { q: v }) } catch (e) { note(e.message, String(a), typeof zebra) } }\nfor (let i = 0; i < 2; i++) label = i\nlet label = new Set([1]).size\nuntil(() => slid(0, 0, 90, 90).x < -5, 100)'), '');
  let l; const w = world(); const p = w.play('return 1', {}); await p.run; const all = require('fs').readFileSync(require.resolve('../src/plays'), 'utf8').split('const gives = {')[1].split('\n  };')[0]; l = NAMES.filter((n) => n !== 'until' && !new RegExp(`(?:^|[\\s,{])${n}[:,]`, 'm').test(all)); assert.deepStrictEqual(l, [], 'every name that is let through is there');
});
test('program: reading words does not hold up a loop; what was read before a click does not count after it; what took long is told', async () => {
  // One reading takes 200 ms of the made-up clock; while the program waits for it, the clock goes on by itself.
  const w = world(); const words = async () => { const at = w.t; for (let was = w.t; w.t < at + 200;) { for (let i = 0; i < 4; i++) await new Promise(setImmediate); if (w.t === was) w.t += 5; was = w.t; } return at >= 700 ? [{ x: 10, y: 10, w: 20, h: 10 }] : []; };
  const p = w.play('let most = 0\nlet last = null\nlet seen = null\nwhile (now() < 1500) { next(); const t = now(); if (last !== null && t - last > most) most = t - last; last = t; if (words("Go", 0, 0, 100, 100) && seen === null) seen = now(); if (t < 60) last = now() }\nconst before = now()\nclick(5, 5)\nconst x = words("Go", 0, 0, 100, 100)\nreturn [most < 60, seen > 880 && seen < 1200, now() - before >= 200, x.x]', { words, eyes: async (q) => { await new Promise(setImmediate); return w.eyes(q); } }); const e = await p.run;
  assert.strictEqual(e.why, 'it gave back [true, true, true, 20]'); assert.match(p.report(), /For \d\d\d ms at \d\.\d s it saw nothing new, since words\(…\) took that long\./);
});

test('program: on Windows the words come from the reader of the system, word by word; what is looked for may go over several, never inside a longer one', async () => {
  const { places } = require('../src/part-words'); const l = (y, ...w) => ({ words: w.map((t, i) => ({ t, x: 100 + i * 50, y, w: 40, h: 12 })) });
  assert.deepStrictEqual(places([l(40, 'Now', 'Play', 'now!'), l(20, 'play', 'nowhere'), l(10, 'Pläy', 'NOW')], 'play now'), [{ x: 100, y: 10, w: 90, h: 12 }, { x: 150, y: 40, w: 90, h: 12 }]);
  assert.deepStrictEqual(places([l(5, 'Level', '12')], 'Level 1'), []); assert.deepStrictEqual(places([l(5, '开', '始', '游', '戏')], '开始'), [{ x: 100, y: 5, w: 90, h: 12 }]); assert.deepStrictEqual(places([], 'x'), []); assert.deepStrictEqual(places([l(5, 'a')], ' '), []);
  const w = world(); const e = await w.play('return words("Go", 0, 0, 90, 90)', {}).run; assert.match(e.why, /words in the picture cannot be read on this computer/); // honest, instead of "not there"
  const none = await world().play('return words("Go", 0, 0, 90, 90)', { words: async () => { throw new Error('Windows has no reader for text in pictures'); } }).run; assert.match(none.why, /cannot be read: Windows has no reader/);
});
test('program: what is told about reckoning runs as it stands there, and once more with a new value', async () => {
  const src = /\nprogram 30 s\n([\s\S]*?)\nend program/.exec(HOW_RECKONS)[1]; const again = /program again 30 s with given = "[^"]*"/.exec(HOW_RECKONS)[0]; assert.ok(src && again);
  const l = createLineReader({ played: () => src }); l.feed(`program 30 s\n${src}\nend program\n${again}\n`, true); assert.deepStrictEqual(l.odd, []); assert.deepStrictEqual(l.steps.map((s) => [s.ms, s.change || '', s.program === src]), [[30000, '', true], [30000, 'given = "the new state"', true]]);
  const p = world().play(src.replace('"the best is …"', 'given'), { first: l.steps[1].change }); await p.run; assert.match(p.report(), /it gave back the new state/);
  const x = helper(); const pc = computer({ native: x.native, deps: { platform: 'darwin' } }); await pc.begin('Work it out'); const r = await pc.do('react', { when: 'program', ms: 9000, program: src.replace('"the best is …"', 'given'), change: 'given = "b2"' }); assert.ok(r.ok, r.reason); assert.match(r.note, /it gave back b2/);
  const bad = await pc.do('react', { when: 'program', ms: 9000, program: src, change: 'other = 1' }); assert.strictEqual(bad.ok, false); assert.match(bad.reason, /write let other = … as a line of its own/); await pc.end();
});

/** What the eyes see of alike squares: those that touch are one area. */
const touching = (l, w) => { const g = l.map((o) => ({ l: o.x - w / 2, r: o.x + w / 2, t: o.y - w / 2, b: o.y + w / 2, who: [o.n] })); for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) { const a = g[i]; const b = g[j]; if (a.l <= b.r + 1 && b.l <= a.r + 1 && a.t <= b.b + 1 && b.t <= a.b + 1) { g[i] = { l: Math.min(a.l, b.l), r: Math.max(a.r, b.r), t: Math.min(a.t, b.t), b: Math.max(a.b, b.b), who: [...a.who, ...b.who] }; g.splice(j, 1); i = -1; break; } } return g.map((o) => ({ x: (o.l + o.r) / 2, y: (o.t + o.b) / 2, w: o.r - o.l, h: o.b - o.t, size: Math.min((o.r - o.l) * (o.b - o.t), o.who.length * w * w), who: o.who })); };
const names = (l) => l.slice().sort((a, b) => a.who[0] - b.who[0]).map((a) => a.id).join(' ');

test('things that look alike keep their names when they change places, also past a third one', () => {
  for (const [from, to] of [[0, 1], [1, 2], [0, 2]]) for (const up of [0, 15, 40]) for (const ms of [300, 700]) {
    const track = createTracks(); let first = ''; let l; let together = 0; const at = (t) => [0, 1, 2].map((n) => { const p = t < 300 ? 0 : t > 300 + ms ? 1 : (1 - Math.cos(Math.PI * (t - 300) / ms)) / 2; const way = n === from ? [from, to, -up] : n === to ? [to, from, up] : [n, n, 0]; return { n, x: 200 + (way[0] + (way[1] - way[0]) * p) * 110, y: 200 + way[2] * Math.sin(Math.PI * p) }; });
    for (let t = 0; t < 700 + ms; t += 1000 / 60) { l = track(touching(at(t), 60), t); first = first || names(l); if (l.some((a) => a.with)) together++; }
    assert.equal(l.length, 3); assert.equal(names(l), first, `${from} and ${to}, ${up} up, in ${ms} ms`); assert.ok(up === 40 || together > 0, 'the area of two names both');
  }
});

test('a thing that goes evenly keeps its name behind what hides it; the next one at the place of one that stood still is a new one', () => {
  const track = createTracks(); let l; const x = (t) => 100 + t * 0.2; for (let t = 0; t < 700; t += 16) l = track([{ x: x(t), y: 50, w: 20, h: 20, size: 400 }], t); const { id } = l[0]; for (let t = 704; t < 2200; t += 16) assert.equal(track([], t).length, 0); l = track([{ x: x(2208), y: 50, w: 20, h: 20, size: 400 }], 2208); assert.equal(l[0].id, id);
  const still = createTracks(); for (let t = 0; t < 700; t += 16) l = still([{ x: 100, y: 50, w: 20, h: 20, size: 400 }], t); const before = l[0].id; l = still([{ x: 100, y: 50, w: 20, h: 20, size: 400 }], 1500); assert.notEqual(l[0].id, before);
});

test('program: stop releases a held drag even if capture never responds, a late result cannot click', async () => {
  const did = []; let finish;
  const p = createPlay({ source: 'down(4,4); next(); click(5,5)', toPoint: (x,y) => ({x,y}),
    eyes: () => new Promise(y => { finish = y; }), hand: async q => { did.push(q.do); return { ok: true }; } });
  await new Promise(y => setImmediate(y));
  assert.deepStrictEqual(did, ['down']);
  const end = p.stop(); p.stop();
  try { assert.deepStrictEqual(did, ['down', 'off']); }
  finally { finish({ ok: true, frame: 2, at: 5, saw: [] }); await end; }
  assert.deepStrictEqual(did, ['down', 'off']);
});
