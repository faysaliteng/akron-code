'use strict';
require('./helpers/seal');
/** What moves on the screen is told in numbers (moving.js, Movers in the helper for the Mac), so that every AI can work with it. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
const { moving, wayOf } = require('../src/moving'); const HELPER = path.join(__dirname, '..', '..', 'build', 'computer-helper', 'akron-computer-helper'); const built = process.platform === 'darwin' && fs.existsSync(HELPER); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const at = (p) => `${Math.round(p.x)} ${Math.round(p.y)}`;

test('moving: place, speed, way, and where it will be in a second', () => {
  const t = moving([{ x: 640, y: 407, w: 24, h: 28, vx: 31, vy: 0, color: [227, 56, 54] }, { x: 100, y: 50, w: 10, h: 10, vx: 1, vy: 1, color: [0, 0, 0] }], at);
  assert.match(t, /red 24x28 at 640 407, 31 a second to the right, so in 1 s at 671 407\./); assert.ok(!t.includes('100 50'), 'what hardly moves is none'); assert.strictEqual(moving([], at), ''); assert.strictEqual(moving(null, at), '');
  assert.match(moving([{ x: 10, y: 10, w: 20, h: 20, vx: 0, vy: -40, color: [40, 90, 220] }], (p) => at({ x: p.x * 2, y: p.y * 2 }), 2), /blue 40x40 at 20 20, 80 a second up, so in 1 s at 20 -60/); assert.match(moving(Array.from({ length: 11 }, (_, i) => ({ x: i, y: 0, w: 9, h: 9, vx: 9, vy: 9, color: [9, 9, 9] })), at), /; and 3 more\./);
  assert.deepStrictEqual([wayOf(5, 5), wayOf(-9, 1), wayOf(0, 3), wayOf(-4, -4)], ['down and to the right', 'to the left', 'down', 'up and to the left']);
});
test('moving: the eyes measure what goes, each of several of one kind, and leave out what stands', { skip: !built }, async (t) => {
  const { createHelperClient } = require('../src/helper-client'); const h = createHelperClient({ platform: 'darwin', binPath: HELPER, spawnFn: (f, args, o) => spawn(f, ['--play'], o) }); t.after(() => h.stop && h.stop()); const call = (l) => h.call(l.cmd || l.play, l);
  const red = [227, 56, 54]; const blue = [41, 107, 235]; const t0 = Date.now(); let shown = 0; const show = () => { const s = shown = (Date.now() - t0) / 1000; return call({ play: 'look', boxes: [{ x: 0, y: 0, w: 800, h: 400, c: [50, 55, 60] }, { x: 100 + s * 60, y: 100, w: 30, h: 30, c: red }, { x: 220 + s * 60, y: 100, w: 30, h: 30, c: red }, { x: 600, y: 300 - s * 90, w: 24, h: 40, c: blue }, { x: 500, y: 40, w: 30, h: 30, c: red }] }); };
  assert.deepStrictEqual((await call({ cmd: 'moving' })).moves, []); await call({ play: 'look', boxes: [] }); await call({ cmd: 'past', on: true }); while (Date.now() - t0 < 1100) { await show(); await sleep(10); } const s = (Date.now() - t0) / 1000; const l = (await call({ cmd: 'moving' })).moves; assert.strictEqual(l.length, 3, JSON.stringify(l));
  const near = (a, b, d) => Math.abs(a - b) <= d; const [a, b] = l.filter((m) => m.vy === 0 || Math.abs(m.vy) < 6).sort((p, q) => p.x - q.x); const up = l.find((m) => m.vy < -40); assert.ok(near(a.vx, 60, 12) && near(b.vx, 60, 12), JSON.stringify([a, b])); assert.ok(near(b.x - a.x, 120, 3)); assert.ok(a.x > 115 + shown * 60 - 9 && a.x < 115 + s * 60 + 9, `${a.x}, last shown at ${115 + shown * 60}, asked at ${115 + s * 60}`); /* a busy computer may pause between the two */ assert.ok(up && near(up.vy, -90, 16) && near(up.vx, 0, 5), JSON.stringify(up));
});
