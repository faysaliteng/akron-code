'use strict';
// Steering in a whole job: the made-up screen, the real tools and loop, and the Mac's own adapter with a helper that knows which page is there.
const test = require('node:test'); const assert = require('node:assert'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W(); const { createMacNative } = require('../src/native-mac');
const words = process.platform === 'win32'; // no helper there that knows its page: the page's words tell, a moment later
const S = (x, y, color, n = 30) => ({ x: x - n / 2, y: y - n / 2, w: n, h: n, fill: 1, color }); const BLUE = [40, 80, 220]; const RED = [217, 32, 32]; const STEP = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
/** A field in which something goes one step for each key. `pages`: how many goals each page wants; after them another page comes, which looks the same. */
function field(pages, { slow = 0 } = {}) {
  const w = k.screen([T('Page one', 100, 20), T('Bring the blue box to the red one', 400, 40), T('It goes one place for each key', 400, 60), B('Next', 700, 460)]); const g = { page: 1, at: [2, 2], goal: [6, 2], got: 0, keys: [], asked: [], known: null, late: slow };
  const things = () => [{ x: 80, y: 80, w: 640, h: 320, fill: 0.8, color: [235, 235, 235] }, S(100 + g.goal[0] * 40, 100 + g.goal[1] * 40, RED), S(100 + g.at[0] * 40, 100 + g.at[1] * 40, BLUE)];
  const helper = { call: async (cmd, a) => { if (cmd !== 'shapes') return { ok: true }; if (a.all) g.asked.push(a); if (a.page) g.known = a.page.pid && !(g.late-- > 0) ? g.page : null; const r = { ok: true, shapes: things(), ...(a.page ? { page: g.known != null } : {}) }; if (a.stays && g.known != null && g.known !== g.page) r.gone = true; return r; } };
  const mac = createMacNative({ helper }); w.parts.native.shapes = mac.shapes; w.parts.native.react = { start: async () => ({ ok: true }), status: async () => ({ ok: true }), stop: async () => ({ ok: true }) };
  w.onDid = (kind, hit, o) => { if (kind !== 'key' || !STEP[o.combo]) return; g.keys.push([g.page, o.combo]); g.at = [g.at[0] + STEP[o.combo][0], g.at[1] + STEP[o.combo][1]]; if (g.at.join() === g.goal.join()) { g.got++; if (g.got === pages[g.page - 1]) { g.page++; g.at = [2, 2]; g.goal = [6, 2]; w.set([T('Page two', 100, 20), T('Now bring it there again', 400, 40), T('This time nine times', 400, 60), B('Next', 700, 460)]); } else { g.goal = [g.at[0] === 6 ? 2 : 6, 4]; w.touch(); } } else w.touch(); };
  return { w, g };
}
const second = (o) => o.g.keys.filter(([p]) => p === 2).length;
const run = async (o, answers) => { const f = k.claude(answers); const d = k.claudeDriver(f, o.w.tools); const r = await d.run({ task: 'bring the blue box to the red one', model: 'opus' }); if (o.w.tools.stop) await o.w.tools.stop(); return { r, f }; };
test('the page the steering began on is gone: no key goes to the next one, and what was planned after it is still done when the goal was reached often enough', async () => {
  const o = field([1, 9]); const { f } = await run(o, ['steer 180 180 > 340 180 x1\nclick Next\n', 'stop | that is all\n', 'stop | that is all\n']); await sleep(50);
  if (!words) assert.ok(o.g.asked.length && o.g.asked[0].page && o.g.asked[0].page.pid === 5 && o.g.asked[1].stays, 'the helper is told the page and asked for it'); assert.equal(second(o), 0, 'no key on the second page'); assert.equal(o.g.keys.length, 4);
  assert.ok(o.w.did.some(([kind, label]) => kind === 'click' && label === 'Next'), 'the click after it was done'); assert.ok(f.asked.length >= 1);
});
test('when another page came before the goal was reached often enough, nothing planned after it is done, and the AI is told', async () => {
  const o = field([1, 9]); const { f } = await run(o, ['steer 180 180 > 340 180 x3\nclick Next\n', 'stop | that is all\n', 'stop | that is all\n']); await sleep(50);
  assert.ok(second(o) === 0, `${second(o)} keys on the second page`); assert.ok(!o.w.did.some(([kind, label]) => kind === 'click' && label === 'Next'), 'the click was meant for the page before'); assert.match(f.asked.slice(1).join('\n'), /another page came up; it got there 1 time before that/);
});
test('a browser that is too busy to say which page it is gets asked again', { skip: words }, async () => {
  const o = field([1, 9], { slow: 1 }); await run(o, ['steer 180 180 > 340 180 x3\n', 'stop | that is all\n', 'stop | that is all\n']); assert.equal(second(o), 0); assert.ok(o.g.asked.filter((a) => a.page).length === 2, 'asked twice');
});
/**
 * Something that goes on by itself, `every` ms a place, on a computer where a picture of the whole screen takes longer than such a step and one of a part of it does not: Windows,
 * and there the tree of the controls takes long too, and pictures and tree come one after the other.
 */
function runner(need, { every = 260, whole = 420, part = 25, tree = 380 } = {}) {
  const w = k.screen([T('Page one', 100, 20), T('Bring the blue box to the red one', 400, 40), T('It goes on by itself', 400, 60), B('Next', 700, 460)]); w.parts.platform = 'win32'; const G = 40; const W = 14; const H = 7; const g = { at: [2, 2], way: null, got: 0, dead: 0, areas: 0, wholes: 0, trees: 0, need };
  const spots = [[9, 2], [9, 5], [3, 5], [3, 1], [11, 1], [11, 5]]; const goal = () => spots[g.got % spots.length]; const field = { x: 80, y: 80, w: W * G, h: H * G, fill: 0.8, color: [235, 235, 235] }; const P = ([x, y]) => [80 + x * G + G / 2, 80 + y * G + G / 2];
  const clock = setInterval(() => { if (!g.way || g.got >= need) return; const q = [g.at[0] + g.way[0], g.at[1] + g.way[1]]; if (q[0] < 0 || q[1] < 0 || q[0] >= W || q[1] >= H) { g.dead++; g.at = [2, 2]; g.way = null; return; } g.at = q; if (q.join() === goal().join()) { g.got++; if (g.got >= need) w.set([T('Well done', 100, 20), T('Everything is where it belongs', 400, 40), T('Thank you', 400, 60)]); } }, every);
  let line = Promise.resolve(); const one = (ms, f) => { const p = line.then(async () => { const v = f(); await sleep(ms); return v; }); line = p.catch(() => {}); return p; }; const see = w.parts.engine.see; w.parts.engine.see = async (o) => { g.trees++; return g.way ? one(tree, () => null).then(() => see(o)) : see(o); };
  w.parts.native.shapes = async (a = {}) => { if (a.all) g[a.area ? 'areas' : 'wholes']++; const all = () => (g.got >= need ? [] : [field, S(...P(goal()), RED), S(...P(g.at), BLUE)]); if (a.area) assert.ok(a.area.x <= field.x && a.area.y <= field.y && a.area.x + a.area.w >= field.x + field.w && a.area.y + a.area.h >= field.y + field.h, 'all of the ground is in it'); return a.all ? one(a.area ? part : whole, () => ({ ok: true, shapes: all() })) : { ok: true, shapes: all() }; };
  w.parts.native.react = { start: async () => ({ ok: true }), status: async () => ({ ok: true }), stop: async () => ({ ok: true }) }; w.onDid = (kind, hit, o) => { if (kind === 'key' && STEP[o.combo]) g.way = STEP[o.combo]; }; return { w, g, over: () => clearInterval(clock) };
}
test('what goes by itself is led although a picture of the whole screen takes longer than one of its steps: only its ground is looked at, and the page is hardly read', async () => {
  const o = runner(5); try { const { f } = await run(o, ['steer 180 180 > 460 180\n', 'stop | that is all\n', 'stop | that is all\n']); const { g } = o; assert.equal(g.got, 5, `${g.got} of 5, put back ${g.dead} times`); assert.ok(g.dead <= 1, `put back ${g.dead} times`); assert.ok(g.areas > 20 && g.wholes <= 8, `${g.areas} small pictures, ${g.wholes} large ones`); assert.match(f.asked.slice(1).join('\n'), /it got there 5 times|Well done/); } finally { o.over(); }
});
