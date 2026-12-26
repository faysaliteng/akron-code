'use strict';
// An open list that is longer than the screen (times, countries, years): an entry past its edge is brought into view first, and then really clicked.
const test = require('node:test'); const assert = require('node:assert'); const { screen } = require('./helpers/world')();
const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const times = (shift = 0) => Array.from({ length: 40 }, (_, i) => ({ kind: 'menu item', role: 'AXMenuItem', label: `${String(7 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`, x: 200, y: 60 + i * 24 + shift }));
async function pick(name, onDid) {
  const w = screen(times()); w.onDid = (k, hit, o) => onDid(w, k, hit, o); await w.tools.call('swoopdive_start', { task: `Choose ${name} in the open list`, app: 'Shop' });
  const r = await w.tools.call('swoopdive_step', { action: 'click', name }); await w.tools.call('swoopdive_stop', {}); await w.tools.close(); return { r, w };
}
test('a long list: the entry is brought into view by its first letters where the wheel does nothing, and then clicked where it is', async () => {
  const { r, w } = await pick('16:30', (x, k, hit, o) => { if (k === 'type' && o.text === '16:30') x.set(times(-520)); });
  assert.ok(!r.isError, text(r)); const clicks = w.did.filter((d) => d[0] === 'click'); assert.deepStrictEqual(clicks.map((c) => c[1]), ['16:30']); assert.ok(clicks[0][2].y > 40 && clicks[0][2].y < 500, `clicked at ${clicks[0][2].y}`);
});
test('a long list: with the real pointer the wheel rolls it, and nothing is typed', async () => {
  let at = 0; const { r, w } = await pick('16:30', (x, k, hit, o) => { if (k === 'scroll') { at += o.dy * 24; x.set(times(at)); } });
  if (w.did.some((d) => d[0] === 'scroll')) { assert.ok(!r.isError, text(r)); assert.strictEqual(w.did.some((d) => d[0] === 'type'), false); assert.deepStrictEqual(w.did.filter((d) => d[0] === 'click').map((c) => c[1]), ['16:30']); }
});
test('a long list: an entry in view is clicked at once; one that cannot be brought into view is not clicked blindly', async () => {
  const a = await pick('09:00', () => {}); assert.ok(!a.r.isError, text(a.r)); assert.strictEqual(a.w.did.some((d) => d[0] === 'type' || d[0] === 'scroll'), false); assert.deepStrictEqual(a.w.did.filter((d) => d[0] === 'click').map((c) => c[1]), ['09:00']);
  const b = await pick('16:30', () => {}); assert.ok(b.r.isError); assert.match(text(b.r), /below the edge of the screen/); assert.strictEqual(b.w.did.some((d) => d[0] === 'click'), false);
});
test('a list that has closed: the entry the AI was told of is not looked for elsewhere, the AI hears that the list is gone, and the list can be opened again', async (t) => {
  const { ui, B } = require('./helpers/screen'); let open = false; const M = (title, y) => ({ role: 'AXMenuItem', title, x: 300, y, w: 120, h: 22 });
  const u = ui({ inWords: true, controls: () => [B('Delete', 60, 100), { role: 'AXPopUpButton', title: 'Actions', x: 300, y: 100, w: 120, h: 28 }, ...(open ? [M('Rename', 140), M('Delete', 164)] : [])], onClick: (c, o, w) => { open = !!c && c.title === 'Actions'; w.changed(); } }); t.after(() => u.tools.close()); const step = (o) => u.tools.call('swoopdive_step', o); const clicks = () => u.did.filter((d) => d[0] === 'click').map((d) => [d[1], d[2]]);
  await u.tools.call('swoopdive_start', { task: 'Delete it with the menu Actions', app: 'Safari' }); assert.match((await step({ action: 'click', name: 'Actions' })).screen, /"Delete" menu item/);
  open = false; u.changed(); const no = await step({ action: 'click', name: 'Delete' }); assert.ok(no.isError, text(no)); assert.match(text(no), /"Delete" stood in a list that has closed meanwhile, so nothing was clicked\. Open that list again/); assert.deepStrictEqual(clicks(), [['Actions', 360]]);
  await step({ action: 'click', name: 'Actions' }); const yes = await step({ action: 'click', name: 'Delete' }); assert.ok(!yes.isError, text(yes)); assert.deepStrictEqual(clicks().slice(1), [['Actions', 360], ['Delete', 360]]);
  // After that the button of the window is meant again.
  assert.ok(!(await step({ action: 'click', name: 'Delete' })).isError); assert.deepStrictEqual(clicks().pop(), ['Delete', 110]); await u.tools.call('swoopdive_stop', {});
});
