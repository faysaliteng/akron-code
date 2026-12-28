'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');

/** A chat of `n` packs, the watchers of the web view in the test's hand, and a clock that runs when it is told. */
async function chat(n) {
  const { createFarPacks } = await import('../src/utils/farPacks.js');
  const clock = []; let watch; let size; const listeners = {}; const box = { clientWidth: 600 };
  class Seen { constructor(f, o) { watch = f; this.o = o; Seen.o = o; } observe() {} unobserve() {} disconnect() { Seen.ended = true; } }
  class Sized { constructor(f) { size = f; } observe() {} disconnect() {} }
  const doc = { sel: null, addEventListener: (k, f) => { listeners[k] = f; }, removeEventListener: (k) => { delete listeners[k]; }, getSelection: () => doc.sel };
  const care = createFarPacks(box, { Seen, Sized, doc, later: (f, ms) => { const t = { f, ms }; clock.push(t); return t; }, notLater: (t) => { if (t) t.f = null; } });
  const packs = Array.from({ length: n }, (_, i) => { const el = { style: {}, h: 1000 + i, imgs: [], measured: 0, getBoundingClientRect() { this.measured++; return { height: this.h }; }, querySelectorAll() { return this.imgs; } }; return { el, ...care.add(el) }; });
  const run = () => { for (const t of clock.splice(0)) if (t.f) t.f(); };
  return { packs, run, clock, box, doc, care, Seen, scroll: (near) => watch(packs.map((p, i) => ({ target: p.el, isIntersecting: near.includes(i) }))), resize: (w) => { box.clientWidth = w; size(); }, select: (on) => { doc.sel = on ? { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ intersectsNode: (x) => x === box || on.some((i) => packs[i].el === x) }) } : { isCollapsed: true, rangeCount: 0 }; listeners.selectionchange(); }, out: () => packs.map((p, i) => (p.el.style.contentVisibility === 'auto' ? i : -1)).filter((i) => i >= 0) };
}

test('a pack far from the view is passed over at the height it has, and near the view it is an ordinary block', async () => {
  const c = await chat(5); c.scroll([3, 4]); assert.deepStrictEqual(c.out(), [], 'not at once: it settles first'); c.run();
  assert.deepStrictEqual(c.out(), [0, 1, 2]); assert.strictEqual(c.packs[1].el.style.containIntrinsicBlockSize, 'auto 1001px');
  c.scroll([1, 2]); assert.deepStrictEqual(c.out(), [0]); assert.strictEqual(c.packs[1].el.style.contentVisibility, ''); assert.strictEqual(c.packs[1].el.style.containIntrinsicBlockSize, '');
  c.run(); assert.deepStrictEqual(c.out(), [0, 3, 4]);
});
test('a pack that gets more messages is measured anew', async () => {
  const c = await chat(2); c.scroll([1]); c.run(); assert.deepStrictEqual(c.out(), [0]);
  c.packs[0].el.h = 2500; c.packs[0].changed(); assert.deepStrictEqual(c.out(), [], 'whole again'); c.run(); assert.strictEqual(c.packs[0].el.style.containIntrinsicBlockSize, 'auto 2500px');
});
test('a view that is not shown is not measured, and a picture that still loads is waited for', async () => {
  const c = await chat(2); c.packs[0].el.h = 0; c.packs[1].el.imgs = [{ complete: false }]; c.scroll([]); c.run(); assert.deepStrictEqual(c.out(), []);
  c.packs[1].el.imgs[0].complete = true; c.run(); assert.deepStrictEqual(c.out(), [1]);
});
test('another width: all are measured again', async () => {
  const c = await chat(3); c.scroll([2]); c.run(); assert.deepStrictEqual(c.out(), [0, 1]); c.packs[0].el.h = 1700;
  c.resize(600); assert.strictEqual(c.clock.length, 0, 'the same width'); c.resize(400); c.run(); assert.deepStrictEqual(c.out(), []); c.run(); assert.deepStrictEqual(c.out(), [0, 1]); assert.strictEqual(c.packs[0].el.style.containIntrinsicBlockSize, 'auto 1700px');
});
test('what somebody has picked stays there in full, until it is no longer picked', async () => {
  const c = await chat(4); c.scroll([3]); c.run(); assert.deepStrictEqual(c.out(), [0, 1, 2]);
  c.select([1, 2]); assert.deepStrictEqual(c.out(), [0]); c.scroll([3]); c.run(); assert.deepStrictEqual(c.out(), [0]); c.select(null); c.run(); assert.deepStrictEqual(c.out(), [0, 1, 2]);
});
test('a pack that goes, and a chat that closes, leave nothing behind', async () => {
  const c = await chat(2); c.scroll([]); c.packs[0].gone(); c.run(); assert.deepStrictEqual(c.out(), [1]); c.care.end(); assert.deepStrictEqual(c.out(), []); assert.strictEqual(c.Seen.ended, true);
});
