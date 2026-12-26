'use strict';
/** "Edit" under an old message: the message comes into the message box, and what was being written there can be brought back. */
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');

const box = (value) => ({ value, said: [], picked: false, focus() {}, select() { this.picked = true; }, dispatchEvent(e) { this.said.push(e.type); } });
const page = (el, can = true) => ({ ears: 0, addEventListener() { this.ears++; }, removeEventListener() { this.ears--; }, execCommand(what, _ui, text) { if (!can) return false; assert.ok(el.picked, 'all of the old text is taken'); el.undo = el.value; el.value = what === 'delete' ? '' : text; return true; } });

test('edit: a text that was being written is replaced the way typing does it, so undo brings it back, and it is said', async () => {
  const { putInBox } = await import('../src/utils/putInBox.js');
  const el = box('half a thought'); const p = page(el); assert.strictEqual(putInBox(el, 'the old message', p), true); assert.strictEqual(p.ears, 0); assert.deepStrictEqual(el.said, ['input'], 'once, also for a long message'); assert.strictEqual(el.value, 'the old message'); assert.strictEqual(el.undo, 'half a thought');
});

test('edit: into an empty box, or with the same text there already, nothing is said', async () => {
  const { putInBox } = await import('../src/utils/putInBox.js');
  const a = box(''); assert.strictEqual(putInBox(a, 'the old message', page(a)), false); assert.strictEqual(a.value, 'the old message');
  const b = box('the old message'); assert.strictEqual(putInBox(b, 'the old message', page(b)), false); assert.strictEqual(b.picked, false);
  assert.strictEqual(putInBox(null, 'x', null), false);
});

test('edit: where the browser cannot type it, the text still gets there and the page hears of it; no undo is promised', async () => {
  const { putInBox } = await import('../src/utils/putInBox.js');
  const el = box('half a thought'); assert.strictEqual(putInBox(el, 'the old message', page(el, false)), false); assert.strictEqual(el.value, 'the old message'); assert.deepStrictEqual(el.said, ['input']);
});
