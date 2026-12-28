// Messages far from the reader cost nothing. The web view goes through every block of the page for each picture it draws: with
// 2,000 messages beside the code editor a letter took 37 ms of its time, with their packs left out 14 ms (28 Dec 2026).
// The messages of a chat lie in packs (components/chat/MessagePack.jsx). A pack that is far outside of the view is passed over
// as one block of the height it has (CSS content-visibility: auto); search, jumps and screen readers still reach what is in it.
// Near the view a pack is an ordinary block: a menu may stand out over its edge there.
import { typing } from './typing.js';

export const PACK = 50; // messages in one
const NEAR = '1500px 0px'; // so much of the chat above and below the view stays as it is
const SETTLE = 400; // ms without a change before a pack is passed over

const can = () => typeof CSS !== 'undefined' && CSS.supports && CSS.supports('content-visibility', 'auto') && typeof IntersectionObserver === 'function' && typeof ResizeObserver === 'function';

const held = new WeakMap(); // box -> timer
/** Our own hand keeps the place in `box` now: the web view's way of doing it rests for a moment, or the text would move twice. */
export function holdPlace(box, { later = setTimeout, notLater = clearTimeout } = {}) {
  box.style.overflowAnchor = 'none'; notLater(held.get(box)); held.set(box, later(() => { box.style.overflowAnchor = ''; }, 500));
}

/** Looks after the packs in one scrolling box. `add(el)` gives { changed(), gone() } for a pack. */
export function createFarPacks(box, { Seen = globalThis.IntersectionObserver, Sized = globalThis.ResizeObserver, later = setTimeout, notLater = clearTimeout, doc = globalThis.document, busy = typing } = {}) {
  const packs = new Map(); let width = box.clientWidth; let turned = null; let picked = null; let away = !width;
  const high = (el) => el.getBoundingClientRect().height;
  const skip = (p, h) => { p.el.style.containIntrinsicBlockSize = `auto ${h}px`; p.el.style.contentVisibility = 'auto'; };
  const whole = (p) => { if (p.out) { p.el.style.contentVisibility = ''; p.el.style.containIntrinsicBlockSize = ''; p.out = false; } };
  const waits = (el) => { for (const i of el.querySelectorAll('img')) if (!i.complete) return true; return false; };
  // Somebody picks text over several packs: what is picked is there in full, or copying would lose it.
  const isPicked = (p) => { try { return Boolean(picked) && picked.intersectsNode(p.el); } catch (_) { return false; } };
  // Whatever `change` does to the heights above, the reader does not notice: the end stays the end, and the pack in view stays in its place.
  const still = (change) => {
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight <= 2; const b = box.getBoundingClientRect(); let at = null; let y = 0;
    if (!atEnd) for (const p of packs.values()) { if (p.far) continue; const r = p.el.getBoundingClientRect(); if (r.bottom > b.top && r.top < b.bottom && (!at || r.top < y)) { at = p.el; y = r.top; } }
    change();
    const d = atEnd ? box.scrollHeight - box.scrollTop - box.clientHeight : at ? at.getBoundingClientRect().top - y : 0;
    if (Math.abs(d) > 0.5) { holdPlace(box, { later, notLater }); box.scrollTop += d; }
  };
  const pass = (p) => {
    if (!p.far || (p.out && p.sure) || isPicked(p)) return;
    const h = high(p.el); if (!h) return; // a view that is not shown has no heights
    if (waits(p.el) || busy()) { settle(p, busy() ? 700 : 2000); return; }
    still(() => {
      // Measured twice: the web view of macOS counts the bar below a wide code block only when it lays the block out again (10 px each).
      skip(p, h); high(p.el); p.el.style.contentVisibility = ''; skip(p, high(p.el)); p.out = true; p.sure = true;
    });
  };
  const settle = (p, ms = SETTLE) => { notLater(p.t); p.t = later(() => pass(p), ms); };
  const seen = new Seen((list) => still(() => { for (const x of list) { const p = packs.get(x.target); if (!p) continue; p.far = !x.isIntersecting; if (p.far) settle(p); else { notLater(p.t); whole(p); } } }), { root: box, rootMargin: NEAR });
  // Another width, other heights: once the box stands still they are measured again, one pack after the other. The same when the view
  // was not shown for a while: what was added meanwhile had no height.
  const sized = new Sized(() => {
    const w = box.clientWidth; if (!w) { away = true; return; } if (w === width && !away) return;
    if (w !== width) for (const p of packs.values()) p.sure = false;
    width = w; away = false; notLater(turned); turned = later(() => { let n = 0; for (const p of packs.values()) if (p.far && !(p.out && p.sure)) settle(p, 20 * n++); }, 250);
  });
  sized.observe(box);
  const pick = () => {
    const s = doc.getSelection && doc.getSelection(); const was = picked; picked = s && !s.isCollapsed && s.rangeCount && s.getRangeAt(0).intersectsNode(box) ? s.getRangeAt(0) : null;
    if (!picked && !was) return; for (const p of packs.values()) { if (isPicked(p)) whole(p); else if (p.far && !p.out) settle(p); }
  };
  if (doc) doc.addEventListener('selectionchange', pick);
  return {
    add(el) {
      const p = { el, far: false, out: false, sure: false, t: null }; packs.set(el, p); seen.observe(el);
      return { changed() { whole(p); p.sure = false; if (p.far) settle(p); }, gone() { notLater(p.t); seen.unobserve(el); packs.delete(el); } };
    },
    end() { notLater(turned); for (const p of packs.values()) { notLater(p.t); whole(p); } packs.clear(); seen.disconnect(); sized.disconnect(); if (doc) doc.removeEventListener('selectionchange', pick); },
  };
}

const boxes = new WeakMap(); // scrolling box -> { all, n }
/** Puts a pack into the care of its box; gives { changed, gone }, or null where the web view does not know how to pass over a block. */
export function careFor(el) {
  const box = el.closest('.chat'); if (!box || !can()) return null;
  let b = boxes.get(box); if (!b) { b = { all: createFarPacks(box), n: 0 }; boxes.set(box, b); } b.n += 1;
  const one = b.all.add(el);
  return { changed: one.changed, gone() { one.gone(); b.n -= 1; if (!b.n) { b.all.end(); boxes.delete(box); } } };
}
