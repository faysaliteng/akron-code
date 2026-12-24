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
