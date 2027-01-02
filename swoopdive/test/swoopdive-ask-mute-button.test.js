'use strict';
require('./helpers/seal');
/** "Ask first": a button that no word names. Where something is written that could go out, it waits for the yes unless its sign is known to be harmless; with "Auto" nothing changes. */
const test = require('node:test'); const assert = require('node:assert');
const { computer, button } = require('./helpers/computer'); const icons = require('../src/icons');
const ask = (on = true) => Object.assign((what) => on && what !== 'pay' && what !== 'delete', { reads: (what) => on && what === 'send' });
const field = (value, o = {}) => ({ kind: 'text field', label: 'Message', value, x: 300, y: 500, ...o }); const mute = (kind = 'button') => ({ ...button('', 600, 500), kind, label: '' });
const pressed = (pc) => pc.calls.some((c) => c[0] === 'click');
async function press({ controls, on = true, args = { x: 600, y: 500 }, task = 'write Omar that we meet at three' }) {
  const pc = computer({ controls, deps: { asksFirst: ask(on) } }); await pc.begin(task); const r = await pc.do('click', args); return { r, pc };
}
test('a button without a name beside a written message waits for the yes', async () => {
  for (const kind of ['button', 'link', 'image']) { const { r, pc } = await press({ controls: [field('We meet at three'), mute(kind)] }); assert.ok(!pressed(pc), kind); assert.match(String(r.reason), /not pressed/, kind); }
});
test('with "Auto" it is pressed as before, and so is it where nothing is written or only a search stands', async () => {
  for (const o of [{ controls: [field('We meet at three'), mute()], on: false }, { controls: [field(''), mute()] }, { controls: [field('tea', { label: 'Search', kind: 'search field' }), mute()] }]) { const { r, pc } = await press(o); assert.ok(pressed(pc), JSON.stringify([o.on, r.reason])); }
});
test('a button with a harmless name goes on, one that says Send waits', async () => {
  const a = await press({ controls: [field('We meet at three'), button('Bold', 600, 500)] }); assert.ok(pressed(a.pc), String(a.r.reason)); const b = await press({ controls: [field('We meet at three'), button('Send to All Customers', 600, 500)] }); assert.ok(!pressed(b.pc));
});
test('which signs may send', async () => {
  const native = {}; const el = { kind: 'button', label: '', value: '', placeholder: '', frame: { x: 590, y: 490, w: 24, h: 24 } }; const at = { x: 600, y: 500 }; assert.ok(await icons.maySend(native, el, at), 'a sign nobody has seen');
  assert.strictEqual(await icons.maySend(native, { ...el, kind: 'text field' }, at), null, 'an empty field'); assert.strictEqual(await icons.maySend(native, { ...el, label: 'Bold' }, at), null); assert.strictEqual(await icons.maySend(native, { ...el, secure: true }, at), null);
  assert.strictEqual(await icons.maySend(native, { ...el, kind: 'canvas', frame: { x: 0, y: 0, w: 900, h: 700 } }, at), null, 'a picture that is painted on'); assert.ok(await icons.maySend(native, { ...el, kind: 'group' }, at), 'a page whose button is only a box');
});
test('a name that is almost there is told, so that a spoken order can find it', async () => {
  const { r, pc } = await press({ controls: [button('Count up', 600, 500), button('Keep it', 600, 600)], args: { name: 'count op' }, task: 'click count op' }); assert.ok(!pressed(pc)); assert.match(String(r.reason), /there is: "Count up"$/);
});
