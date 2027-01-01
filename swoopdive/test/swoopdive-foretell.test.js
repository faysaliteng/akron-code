'use strict';
require('./helpers/seal');
const test = require('node:test'); const assert = require('node:assert'); const { createForetell } = require('../src/foretell'); const { createTracks } = require('../src/tracks'); const { createLiveThings } = require('../src/live-things'); const { createPlay } = require('../src/plays');
/** How many of a hundred times the hand would be on it (14 points), `lead` ms after a look, with a look every 33 ms and places that are not quite exact. */
function onIt(way, lead = 80, straight = false) {
  let seed = 7; const shake = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967296 - 0.5) * 1.2; }; const track = createTracks(); const f = createForetell(); let n = 0; let ok = 0;
  for (let t = 0; t < 6000; t += 33) { const p = way(t / 1000); const [a] = track([{ x: p.x + shake(), y: p.y + shake(), w: 28, h: 28, size: 784 }], t); f.saw({ t, x: a.x, y: a.y, w: 28, h: 28, vx: a.vx, vy: a.vy }); const g = f.at(t + lead); const e = straight ? { x: a.x + a.vx * lead / 1000, y: a.y + a.vy * lead / 1000 } : g; if (t < 700) continue; const q = way((t + lead) / 1000); n++; if (Math.hypot(e.x - q.x, e.y - q.y) < 14) ok++; }
  return Math.round(100 * ok / n);
}
const ways = { straight: (t) => ({ x: 50 + 420 * t, y: 200 }), circle: (t) => ({ x: 450 + 150 * Math.cos(3.4 * t), y: 300 + 150 * Math.sin(3.4 * t) }), swing: (t) => ({ x: 450 + 220 * Math.sin(3 * t), y: 200 }), jump: (t) => { const p = (t % 1) / 1; return { x: 50 + 90 * t, y: 560 - 4 * 260 * p * (1 - p) }; } };

test('foretell: what goes straight is met as before, and what swings, circles or falls is met as well, which a straight line misses', () => {
  assert.ok(onIt(ways.straight) >= 99, `straight ${onIt(ways.straight)}`); for (const [k, least, line] of [['circle', 90, 40], ['swing', 90, 50], ['jump', 70, 40]]) { const now = onIt(ways[k]); const old = onIt(ways[k], 80, true); assert.ok(now >= least, `${k}: ${now} of 100`); assert.ok(old < line, `${k}, straight on: ${old}`); }
});

test('foretell: what stands is told where it stands, after a gap nothing of before is believed, and far ahead it does not run away', () => {
  const f = createForetell(); assert.strictEqual(f.at(5), null); for (let t = 0; t <= 990; t += 33) f.saw({ t, x: 100, y: 80, w: 20, h: 20, vx: 0, vy: 0 }); assert.deepStrictEqual(f.at(1200), { x: 100, y: 80 });
  f.saw({ t: 2000, x: 500, y: 90, w: 20, h: 20, vx: 0, vy: 0 }); assert.deepStrictEqual(f.at(2080), { x: 500, y: 90 });
  const g = createForetell(); for (let t = 0; t <= 990; t += 33) { const p = ways.circle(t / 1000); g.saw({ t, ...p, w: 28, h: 28, vx: -510 * Math.sin(3.4 * t / 1000), vy: 510 * Math.cos(3.4 * t / 1000) }); } const p = g.at(1390); assert.ok(Math.hypot(p.x - 450, p.y - 300) < 420, JSON.stringify(p));
});

test('foretell: the live eyes meet a thing on a circle where it is then, and a program does with ahead()', async () => {
  let t = 1000; const now = () => t; const sleep = async (ms) => { t += Math.max(1, ms || 0); await new Promise((r) => setImmediate(r)); }; let over = false; const at = () => ways.circle(t / 1000);
  const eyes = async (q) => { await sleep(q.wait ? 30 : 4); const p = at(); return { ok: true, frame: Math.floor(t / 16), at: t, saw: q.ask.map(() => [[p.x, p.y, p.x - 14, p.y - 14, p.x + 14, p.y + 14, 784]]) }; };
  const live = createLiveThings({ eyes, moving: async () => { const p = at(); return [{ ...p, w: 28, h: 28, vx: 300, vy: 300, color: [220, 40, 40] }]; }, state: () => (over ? 'over' : 'go'), area: () => 1e6, now, sleep }); const run = live.start();
  const p0 = at(); const from = t; let held = null; let n = 0; let ok = 0; while (t < from + 4000) { await sleep(16); if (!held) held = live.take(p0, from); const p = held(60); if (t < from + 1500 || !p || p.gone) continue; const q = ways.circle((t + 60) / 1000); n++; if (Math.hypot(p.x - q.x, p.y - q.y) < 14) ok++; } over = true; await run;
  assert.ok(n > 60, `held ${n} times`); assert.ok(ok / n > 0.7, `on it ${ok} of ${n}`);
  let T = 5000; /* a clock of its own: how exact the timers of a computer are is not what this looks at */ const spot = (ms) => ways.circle((T + ms) / 1000); let frame = 0; const off = []; const play = createPlay({ source: 'let n = 0;\nwhile (n < 45) { n = n + 1; const a = area("red"); if (a) { const p = ahead(a, 70); move(p.x, p.y); } next(); }\nreturn n;', ms: 6000, eyes: async (q) => { T += q.wait ? 33 : 4; await new Promise((r) => setImmediate(r)); const p = spot(0); return { ok: true, frame: ++frame, at: T, saw: (q.ask || []).map(() => [[p.x, p.y, p.x - 14, p.y - 14, p.x + 14, p.y + 14, 784]]) }; }, hand: async (q) => { if (q.do === 'move') { const p = spot(70); off.push(Math.hypot(q.x - p.x, q.y - p.y)); } return { ok: true }; }, toPoint: (x, y) => ({ x, y }), toSeen: (p) => p, now: () => T });
  const e = await play.run; assert.ok(e.ok, e.why); const late = off.slice(20); assert.ok(late.length > 15, `${off.length} moves, ${JSON.stringify(e)}`); assert.ok(late.filter((d) => d < 9).length / late.length > 0.8, late.map(Math.round).join(' '));
});
