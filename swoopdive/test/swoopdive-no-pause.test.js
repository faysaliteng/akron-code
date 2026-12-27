'use strict'; require('./helpers/seal');
// What made it stand still between two acts on real pages (27 Dec, four projects on GitHub): a guessed time kept to its end, a button whose name holds its keys, a field and its heading with one name, and a question about the page that was just being left.
const test = require('node:test'); const assert = require('node:assert'); const { computer, button } = require('./helpers/computer');
const WEB = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }; const field = (label, x, y) => ({ kind: 'text field', role: 'AXTextField', label, x, y, page: true });
const page = async (controls, more = {}) => { const pc = computer({ controls, ...more }); pc.front = WEB; pc.titled = 'New issue'; pc.still = 1000; await pc.begin('write to the four projects'); return pc; };

test('no pause: a time that was guessed ends when the page that was called for is there; one that says nothing keeps it', async () => {
  const run = async (comes, args = { next: 'look' }) => { const pc = await page([button('Create', 100, 100)]); await pc.do('click', { name: 'Create' }); if (comes) { pc.titled = comes; pc.frame++; } const w = await pc.do('wait', { ms: 4000, full: true, ...args }); await pc.end(); return w.waitedMs; };
  assert.ok(await run('Invitation · Issue #12') <= 2000, 'the new page rests; the looks that make sure of it take 1.7 seconds on this pretend clock'); assert.ok(await run('') >= 3900, 'the same page: it may still be sending'); assert.ok(await run('(3) New issue - Memory usage - 225 MB') >= 3900, 'what a browser puts behind a title is no new page');
  assert.ok(await run('Invitation · Issue #12', { next: 'name', nextName: 'Stop' }) >= 3900, 'something that is timed'); assert.ok(await run('Invitation · Issue #12', {}) >= 3900, 'a wait by itself is as long as it says');
});

test('no pause: a button is found although its name holds its keys, and the field although its heading is called the same', async () => {
  const pc = await page([button('Create new...', 700, 20), button('Create ( command enter )', 100, 300), { kind: 'heading', role: 'AXHeading', label: 'Add a title', x: 100, y: 80 }, field('Add a title', 100, 120)]);
  assert.strictEqual((await pc.do('click', { name: 'Add a title' })).ok, true); assert.strictEqual((await pc.do('click', { name: 'Create' })).ok, true); assert.deepStrictEqual(pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y]), [[100, 120], [100, 300]]); await pc.end();
  const two = await page([button('Create (Ctrl+Enter)', 100, 300), button('Create (Ctrl+Shift+Enter)', 300, 300)]); const r = await two.do('click', { name: 'Create' }); assert.strictEqual(r.ok, false); assert.match(r.reason, /there 2 times/, 'two that are really called so are two'); await two.end();
  const no = await page([button('Delete (12)', 100, 300)]); assert.strictEqual((await no.do('click', { name: 'Delete' })).ok, false, 'a number is no key'); await no.end();
});

test('no pause: after an address the next step is about the page it leads to', async () => {
  const pc = await page([button('New issue', 100, 100)], { onSleep: (c) => { if (c.due && c.now() >= c.due) { c.titled = 'Issues · windhover'; c.frame++; c.controls.splice(0, 1, button('New issue', 400, 300)); c.due = 0; } } });
  await pc.do('key', { combo: 'cmd+l' }); pc.due = pc.now() + 700; assert.strictEqual((await pc.do('type', { text: 'hub.example/petra/windhover/issues\n', quick: 'settle' })).ok, true); assert.strictEqual((await pc.do('click', { name: 'New issue' })).ok, true);
  const c = pc.calls.filter((x) => x[0] === 'click').pop()[1]; assert.deepStrictEqual([c.x, c.y], [400, 300], 'not the button of the page that was left'); await pc.end();
});

test('no pause: a wait for one of several words ends with whichever is there', async () => {
  const run = async (text) => { const pc = await page([button('Issues', 100, 100)]); const r = await pc.do('wait', { text }); await pc.end(); return r; };
  assert.strictEqual((await run('Discussions OR Issues')).ok, true); assert.strictEqual((await run('"Discussions" | "Issues"')).ok, true); assert.strictEqual((await run('Discussions OR Wiki')).ok, false); assert.strictEqual((await run('Issues or more')).ok, false, 'a small "or" belongs to the words');
});
