'use strict';
const test = require('node:test'); const assert = require('node:assert');
const { readLine } = require('../src/hand-lines');

test('flow: something is dragged by its name onto something with a name', () => {
  assert.deepStrictEqual(readLine('drag Report.pdf > Archive').steps, [{ action: 'drag', name: 'Report.pdf', onto: 'Archive' }]);
  assert.deepStrictEqual(readLine('drag "Go to work" -> 300 400').steps, [{ action: 'drag', name: 'Go to work', x2: 300, y2: 400 }]);
  assert.deepStrictEqual(readLine('drag 10 20 > Archive').steps, [{ action: 'drag', x: 10, y: 20, onto: 'Archive' }]);
  assert.deepStrictEqual(readLine('drag 10 20 > 30 40').steps, [{ action: 'drag', x: 10, y: 20, x2: 30, y2: 40 }]);
  assert.deepStrictEqual(readLine('drag 10 20 to 30 40').steps, [{ action: 'drag', x: 10, y: 20, x2: 30, y2: 40 }]);
  assert.deepStrictEqual(readLine('drag Report.pdf > Archive rest 800').steps, [{ action: 'drag', name: 'Report.pdf', onto: 'Archive', rest: 800 }]);
  assert.strictEqual(readLine('drag 10 20'), null);
});

const { computer, button } = require('./helpers/computer');

test('flow: a drag finds both its ends by name, and says so when one is not there', async () => {
  const pc = computer({ controls: [button('Report', 100, 100), button('Archive', 600, 400)] }); await pc.begin('put the report into the archive');
  const r = await pc.do('drag', { name: 'Report', onto: 'Archive' }); assert.strictEqual(r.ok, true, r.reason);
  const d = pc.calls.find((c) => c[0] === 'drag')[1]; assert.deepStrictEqual([d.x, d.y, d.x2, d.y2], [100, 100, 600, 400]);
  assert.ok(pc.events.some((e) => e.kind === 'action' && e.command === 'drag "Report" to "Archive"'));
  const no = await pc.do('drag', { name: 'Report', onto: 'Cellar' }); assert.strictEqual(no.ok, false); assert.match(no.reason, /Cellar/); assert.strictEqual(pc.calls.filter((c) => c[0] === 'drag').length, 1); await pc.end();
});

test('flow: the click comes when the pointer is there, and then the pointer sets out for the next place', async () => {
  const seen = []; let pc; const hud = { cursor: (c) => seen.push([c.ripple ? 'click' : 'move', c.x, pc.now(), c.ms]) };
  pc = computer({ controls: [button('One', 100, 100), button('Two', 700, 400)], deps: { hud } }); await pc.begin('press both');
  await pc.do('click', { x: 100, y: 100, target: 'One', then: [700, 400] }); const at = seen.length; assert.deepStrictEqual(seen[at - 1].slice(0, 2), ['move', 700], 'on its way as soon as the first is done');
  const way = seen[at - 1][3]; assert.ok(way >= 100 && way <= 170, `${way} ms for a long way`);
  await pc.do('click', { x: 700, y: 400, target: 'Two' }); const click = seen.filter((x) => x[0] === 'click').pop(); assert.strictEqual(click[1], 700); assert.ok(click[2] - seen[at - 1][2] >= way - 4, 'not before it has arrived');
  assert.strictEqual(seen.filter((x) => x[0] === 'move' && x[1] === 700).length, 1, 'told once'); await pc.end();
});

test('flow: the user says how fast the pointer goes, also in the middle of a job, and a click still waits until it is there', async () => {
  let pace = 'normal'; const seen = []; let pc; const hud = { cursor: (c) => seen.push([c.ripple ? 'click' : 'move', c.x, pc.now(), c.ms]) };
  pc = computer({ controls: [button('One', 100, 100), button('Two', 700, 400)], deps: { hud, pointerPace: () => pace } }); await pc.begin('press both'); const ways = {};
  for (const p of ['normal', 'calm', 'quick', 'nonsense']) {
    await pc.do('click', { x: 100, y: 100, target: 'One' }); pace = p; const from = seen.length; await pc.do('click', { x: 700, y: 400, target: 'Two' }); const own = seen.slice(from); const move = own.find((c) => c[0] === 'move' && c[1] === 700); const click = own.find((c) => c[0] === 'click' && c[1] === 700);
    ways[p] = move[3]; assert.ok(click[2] - move[2] >= move[3] - 4, `${p}: clicked after ${click[2] - move[2]} of ${move[3]} ms`);
  }
  assert.ok(ways.calm > ways.normal * 2.4 && ways.calm <= 450, JSON.stringify(ways)); assert.ok(ways.quick < ways.normal * 0.4, JSON.stringify(ways)); assert.strictEqual(ways.nonsense, ways.normal); await pc.end();
});

test('flow: a wait before a look ends early when nothing comes; a wait between two steps is as long as it says', async () => {
  const pc = computer({ controls: [button('Save', 100, 100)], changes: false }); await pc.begin('save'); await pc.do('click', { x: 100, y: 100, target: 'Save' });
  const w = await pc.do('wait', { ms: 1500, tail: true }); assert.ok(w.waitedMs <= 850, `${w.waitedMs}`);
  const x = await pc.do('wait', { ms: 1500, full: true }); assert.ok(x.waitedMs >= 1450, `${x.waitedMs}`); await pc.end();
});

test('flow: "wait 1500" after opening something ends when the window is there with the keyboard; what goes by the clock is waited for whole', async () => {
  const field = { kind: 'text field', role: 'AXTextField', frame: { x: 200, y: 200, w: 200, h: 20 } };
  const run = async ({ opens, next = 'type', nextName, moving }) => {
    const pc = computer({ controls: [button('Up', 100, 100), button('Down', 100, 140), button('New', 100, 180)] }); await pc.begin('open the file'); await pc.do('key', { combo: 'cmd+shift+g' });
    if (opens) { pc.popups = [{ n: 2, frame: { x: 150, y: 100, w: 400, h: 300 } }]; pc.focus = field; } if (moving) pc.still = -1e6;
    const w = await pc.do('wait', { ms: 1500, full: true, next, nextName }); await pc.end(); return w.waitedMs; };
  assert.ok(await run({ opens: true }) <= 1100, 'two looks, 0.5 s apart on this pretend clock: the window is there'); assert.ok(await run({ opens: false }) >= 1450, 'nothing has opened');
  assert.ok(await run({ opens: true, next: 'name', nextName: 'Stop' }) >= 1450, 'something that is timed'); assert.ok(await run({ opens: true, next: 'drag' }) >= 1450);
  assert.ok(await run({ opens: true, moving: true }) >= 1450, 'it still moves');
});
