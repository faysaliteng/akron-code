'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');

/** A chat of `n` packs, one below the other, the watchers of the web view in the test's hand, and a clock that runs when it is told.
 *  A pack passed over has the height it was given; `late` is what the web view counts only when it lays the pack out again. */
async function chat(n, { late = 0, view = 600, busy = () => false } = {}) {
  const { createFarPacks } = await import('../src/utils/farPacks.js');
  const clock = []; let watch; let size; const listeners = {}; const els = []; let top = 0;
  const heights = () => els.map((e) => e.now()); const total = () => heights().reduce((a, b) => a + b, 0); const cut = (v) => Math.max(0, Math.min(v, total() - view));
  const box = { clientWidth: 600, clientHeight: view, style: {}, get scrollHeight() { return total(); }, get scrollTop() { return (top = cut(top)); }, set scrollTop(v) { top = cut(v); }, getBoundingClientRect: () => ({ top: 0, bottom: view }) };
  class Seen { constructor(f, o) { watch = f; Seen.o = o; } observe() {} unobserve(e) { els.splice(els.indexOf(e), 1); } disconnect() { Seen.ended = true; } }
  class Sized { constructor(f) { size = f; } observe() {} disconnect() {} }
  const doc = { sel: null, addEventListener: (k, f) => { listeners[k] = f; }, removeEventListener: (k) => { delete listeners[k]; }, getSelection: () => doc.sel };
  const care = createFarPacks(box, { Seen, Sized, doc, busy, later: (f, ms) => { const t = { f, ms }; clock.push(t); return t; }, notLater: (t) => { if (t) t.f = null; } });
  const packs = Array.from({ length: n }, (_, i) => {
    const el = { style: {}, h: 1000 + i, imgs: [], laid: 0, was: '', now() { const s = this.style.contentVisibility === 'auto' ? 'auto' : ''; if (s !== this.was) { this.was = s; if (!s) this.laid++; } return s ? parseFloat(this.style.containIntrinsicBlockSize.slice(5)) : this.h && this.h + (this.laid ? late : 0); }, getBoundingClientRect() { const y = heights().slice(0, els.indexOf(this)).reduce((a, b) => a + b, 0) - box.scrollTop; const h = this.now(); return { height: h, top: y, bottom: y + h }; }, querySelectorAll() { return this.imgs; } };
    els.push(el); return { el, ...care.add(el) };
  });
  const run = () => { for (const t of clock.splice(0)) if (t.f) t.f(); };
  return { packs, run, clock, box, doc, care, Seen, scroll: (near) => watch(packs.map((p, i) => ({ target: p.el, isIntersecting: near.includes(i) }))), resize: (w) => { box.clientWidth = w; size(); }, select: (on) => { doc.sel = on ? { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ intersectsNode: (x) => x === box || on.some((i) => packs[i].el === x) }) } : { isCollapsed: true, rangeCount: 0 }; listeners.selectionchange(); }, out: () => packs.map((p, i) => (p.el.style.contentVisibility === 'auto' ? i : -1)).filter((i) => i >= 0), given: (i) => packs[i].el.style.containIntrinsicBlockSize };
}

test('a pack far from the view is passed over at the height it has, and near the view it is an ordinary block', async () => {
  const c = await chat(5); c.scroll([3, 4]); assert.deepStrictEqual(c.out(), [], 'not at once: it settles first'); c.run();
  assert.deepStrictEqual(c.out(), [0, 1, 2]); assert.strictEqual(c.given(1), 'auto 1001px');
  c.scroll([1, 2]); assert.deepStrictEqual(c.out(), [0]); assert.strictEqual(c.packs[1].el.style.contentVisibility, ''); assert.strictEqual(c.given(1), '');
  c.run(); assert.deepStrictEqual(c.out(), [0, 3, 4]);
});
test('what the web view counts only at the second look is in the height, and the reader does not notice', async () => {
  const c = await chat(5, { late: 50 }); c.box.scrollTop = 1e9; c.scroll([3, 4]); c.run(); assert.strictEqual(c.given(1), 'auto 1051px'); assert.strictEqual(c.box.scrollHeight - c.box.scrollTop - 600, 0, 'the end stays the end');
  const d = await chat(5, { late: 50 }); d.scroll([2, 3]); d.box.scrollTop = 2101; const y = () => d.packs[2].el.getBoundingClientRect().top; const was = y(); d.run(); assert.strictEqual(d.given(0), 'auto 1050px'); assert.strictEqual(y(), was, 'and the line in the middle stays where it was');
  assert.strictEqual(d.box.style.overflowAnchor, 'none', 'the web view does not move it a second time'); d.run(); assert.strictEqual(d.box.style.overflowAnchor, '');
});
test('while somebody types nothing is measured', async () => {
  let types = true; const c = await chat(3, { busy: () => types }); c.scroll([2]); c.run(); c.run(); assert.deepStrictEqual(c.out(), []); types = false; c.run(); assert.deepStrictEqual(c.out(), [0, 1]);
});
test('a pack that gets more messages is measured anew', async () => {
  const c = await chat(2); c.scroll([1]); c.run(); assert.deepStrictEqual(c.out(), [0]);
  c.packs[0].el.h = 2500; c.packs[0].changed(); assert.deepStrictEqual(c.out(), [], 'whole again'); c.run(); assert.strictEqual(c.given(0), 'auto 2500px');
});
test('a view that is not shown is not measured, but when it is shown again; a picture that still loads is waited for', async () => {
  const c = await chat(2); c.packs[0].el.h = 0; c.packs[1].el.imgs = [{ complete: false }]; c.scroll([]); c.run(); assert.deepStrictEqual(c.out(), []);
  c.packs[1].el.imgs[0].complete = true; c.run(); assert.deepStrictEqual(c.out(), [1]);
  c.resize(0); c.packs[0].el.h = 900; c.resize(600); c.run(); c.run(); assert.deepStrictEqual(c.out(), [0, 1]);
});
test('another width: all are measured again, one after the other, and the end stays the end', async () => {
  const c = await chat(4); c.box.scrollTop = 1e9; c.scroll([3]); c.run(); assert.deepStrictEqual(c.out(), [0, 1, 2]); for (const p of c.packs) p.el.h += 700;
  c.resize(600); assert.strictEqual(c.clock.filter((t) => t.f).length, 0, 'the same width'); c.resize(400); c.box.scrollTop = 1e9; c.run(); assert.deepStrictEqual(c.out(), [0, 1, 2], 'nothing is laid out all at once');
  assert.deepStrictEqual(c.clock.map((t) => t.ms), [0, 20, 40]); c.run(); assert.strictEqual(c.given(0), 'auto 1700px'); assert.strictEqual(c.given(2), 'auto 1702px'); assert.strictEqual(c.box.scrollHeight - c.box.scrollTop - 600, 0);
});
test('what somebody has picked stays there in full, until it is no longer picked', async () => {
  const c = await chat(4); c.scroll([3]); c.run(); assert.deepStrictEqual(c.out(), [0, 1, 2]);
  c.select([1, 2]); assert.deepStrictEqual(c.out(), [0]); c.scroll([3]); c.run(); assert.deepStrictEqual(c.out(), [0]); c.select(null); c.run(); assert.deepStrictEqual(c.out(), [0, 1, 2]);
});
test('a pack that goes, and a chat that closes, leave nothing behind', async () => {
  const c = await chat(2); c.scroll([]); c.packs[0].gone(); c.run(); assert.deepStrictEqual(c.out(), [1]); c.care.end(); assert.deepStrictEqual(c.out(), []); assert.strictEqual(c.Seen.ended, true);
});
