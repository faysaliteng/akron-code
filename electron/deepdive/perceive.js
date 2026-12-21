'use strict';
/**
 * Deepdive perception: what the planner sees each turn and when the screen has settled.
 *
 * Two sources, cheapest first:
 *   1. the Accessibility snapshot (grounding.see) — ids, labels, frames, focus; a diff of two
 *      snapshots is the primary "did anything change?" signal and costs no pixels;
 *   2. an optional screenshot (computer.screenshot or an injected `capture`), reduced to a
 *      coarse luma grid; two grids differing in more than `changeCells` cells means the
 *      screen is still moving (an animation, a page load) and the loop waits before acting.
 *
 * Secrets never reach the model: when the snapshot has a secure (password) field, its frame
 * is blacked out of the PNG, and if the secure field is the focused one no image is sent at
 * all for that turn ("frame hold"). The text view never carries a secure field's value
 * (ax-snapshot drops it already).
 */
const { PNG } = require('pngjs');

const GRID_W = 32;
const GRID_H = 18;

/** Mean luma per grid cell of an RGBA PNG buffer (or an already decoded PNG) → Uint8Array(GRID_W*GRID_H). */
function lumaGrid(pngBuffer, { gw = GRID_W, gh = GRID_H } = {}) {
  const png = Buffer.isBuffer(pngBuffer) ? PNG.sync.read(pngBuffer) : pngBuffer;
  const { width, height, data } = png;
  const sums = new Float64Array(gw * gh);
  const counts = new Uint32Array(gw * gh);
  const step = Math.max(1, Math.floor(Math.min(width / gw, height / gh) / 8)); // sample, don't sweep
  for (let y = 0; y < height; y += step) {
    const gy = Math.min(gh - 1, Math.floor((y * gh) / height));
    for (let x = 0; x < width; x += step) {
      const gx = Math.min(gw - 1, Math.floor((x * gw) / width));
      const i = (y * width + x) * 4;
      const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const k = gy * gw + gx;
      sums[k] += l; counts[k] += 1;
    }
  }
  const out = new Uint8Array(gw * gh);
  for (let k = 0; k < out.length; k++) out[k] = counts[k] ? Math.round(sums[k] / counts[k]) : 0;
  return out;
}

/** Number of cells whose mean luma moved by more than `tolerance`. */
function gridDelta(a, b, tolerance = 10) {
  if (!a || !b || a.length !== b.length) return a && b ? Math.max(a.length, b.length) : 0;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tolerance) n++;
  return n;
}

/**
 * Black out rectangles given in screen points. The PNG's own px-per-point comes from `pointsWidth` (the
 * display's width in points: computer.screenshot normalizes a Retina capture to 1 px = 1 pt, and a capture
 * whose normalization failed is still 2 px per point), else from `scale`. Round 21: the IPC passed the
 * display's `nativeScale` (2) for a PNG already in points, so every box landed at twice the coordinates and
 * the password field reached the model unmasked.
 * `keep` (optional): rectangles to keep; everything outside them is blacked out too (other apps' windows).
 * Returns a new PNG buffer (or, with `decoded`, mutates and returns that decoded PNG); the input buffer is not modified.
 */
function maskPng(pngBuffer, rects, { scale = 1, pointsWidth = 0, originX = 0, originY = 0, pad = 2, keep = null, decoded = null } = {}) {
  const hasKeep = Array.isArray(keep) && keep.length > 0;
  if ((!rects || !rects.length) && !hasKeep) return decoded || pngBuffer;
  const png = decoded || PNG.sync.read(pngBuffer);
  const { width, height, data } = png;
  if (Number(pointsWidth) > 0) scale = width / Number(pointsWidth);
  if (!(scale > 0)) scale = 1;
  const black = (i) => { data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; data[i + 3] = 255; };
  if (hasKeep) {
    const boxes = keep.filter((r) => r && r.w > 0 && r.h > 0).map((r) => [
      Math.floor((r.x - originX) * scale), Math.floor((r.y - originY) * scale), Math.ceil((r.x - originX + r.w) * scale), Math.ceil((r.y - originY + r.h) * scale)]);
    for (let y = 0; y < height; y++) {
      // The kept spans of this row, merged; everything between them goes black.
      const spans = boxes.filter((b) => y >= b[1] && y < b[3]).map((b) => [Math.max(0, b[0]), Math.min(width, b[2])]).filter((b) => b[1] > b[0]).sort((a, b) => a[0] - b[0]);
      let x = 0;
      for (const [a, b] of spans) { for (; x < a; x++) black((y * width + x) * 4); if (b > x) x = b; }
      for (; x < width; x++) black((y * width + x) * 4);
    }
  }
  for (const r of rects || []) {
    if (!r || !(r.w > 0) || !(r.h > 0)) continue;
    const x0 = Math.max(0, Math.floor((r.x - originX - pad) * scale));
    const y0 = Math.max(0, Math.floor((r.y - originY - pad) * scale));
    const x1 = Math.min(width, Math.ceil((r.x - originX + r.w + pad) * scale));
    const y1 = Math.min(height, Math.ceil((r.y - originY + r.h + pad) * scale));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) black((y * width + x) * 4);
    }
  }
  return decoded ? png : PNG.sync.write(png);
}

/** Every password field of the view: the helper's own list (not capped) plus the listed elements. */
function secureRects(snapshot) {
  const out = (snapshot && Array.isArray(snapshot.secureFrames) ? snapshot.secureFrames : []).slice();
  for (const e of (snapshot && snapshot.elements ? snapshot.elements : [])) {
    if (e.secure && e.frame && !out.some((q) => q.x === e.frame.x && q.y === e.frame.y && q.w === e.frame.w && q.h === e.frame.h)) out.push(e.frame);
  }
  return out;
}
/** A password field has focus, wherever it is (also past the element cap: the helper's `focus`). */
function focusedSecure(snapshot) {
  if (!snapshot) return false;
  if (snapshot.focus && snapshot.focus.secure) return true;
  return !!(snapshot.elements && snapshot.elements.some((e) => e.secure && e.focused));
}
/** The pinned app's own windows: the only part of the screen the model may see. */
function keepRects(snapshot) {
  return (snapshot && Array.isArray(snapshot.windows) ? snapshot.windows : []).map((w) => w.frame).filter((f) => f && f.w > 0 && f.h > 0);
}

/**
 * @param {object} o
 * @param {object} o.engine   grounding engine (`see`)
 * @param {function} [o.capture] async () => `{ png: Buffer, width, height, originX, originY, scale }` (width/height in
 *   screen points; the PNG's px-per-point is derived from its own width); null → text only
 * @param {number} [o.changeCells=6] cells that must differ for the screen to count as "moving"
 * @param {function} [o.now]
 */
/**
 * @param {object} [o.watcher] electron/deepdive/watch.js: when it is on, settle waits on the stream's change clock
 *   and the image is the stream's latest frame (masked in the helper), with no `screencapture` spawn
 * @param {object} [o.web]     electron/deepdive/web.js: the Browser pane as a surface (`see` with `surface: 'web'`)
 */
function createPerceiver({ engine, capture = null, watcher = null, web = null, changeCells = 6, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!engine) throw new Error('createPerceiver needs the grounding engine');
  let lastGrid = null;
  let lastSnap = null;
  const stats = { looks: 0, captures: 0, held: 0, masked: 0, frames: 0, watcherSettles: 0 };

  /**
   * One look. `withImage` asks for a screenshot too (masked; withheld while a password
   * field has focus). Returns `{ snapshot, text, marks, diff, image, imageHeld, changed }`.
   */
  async function look({ withImage = false, see = {}, surface = 'native' } = {}) {
    stats.looks++;
    const t0 = now();
    // The web surface: the page's DOM snapshot, never pixels.
    if (surface === 'web' && web) {
      const w = await web.see(see);
      lastSnap = w.snapshot;
      return { ...w, image: null, imageHeld: false, pixelDelta: null, changed: !!(w.diff && w.diff.any), at: now(), lookMs: now() - t0, surface: 'web' };
    }
    const r = await engine.see(see);
    const snapshot = r.snapshot;
    let image = null;
    let imageHeld = false;
    let pixelDelta = null;
    if (withImage && watcher && watcher.isOn()) {
      // The stream's latest frame, masked in the helper (password fields black, other apps' windows black).
      if (focusedSecure(snapshot) || (snapshot.stats && snapshot.stats.treeIncomplete)) { imageHeld = true; stats.held++; }
      else {
        const fr = await watcher.frame({ mask: secureRects(snapshot), keep: keepRects(snapshot) });
        if (fr && fr.jpeg) { stats.frames++; image = { dataUrl: 'data:image/jpeg;base64,' + fr.jpeg, width: fr.pointsWidth, height: fr.pointsHeight, masked: secureRects(snapshot).length, cropped: keepRects(snapshot).length > 0, stream: true }; }
      }
    } else if (withImage && capture) {
      // Held: a password field has focus, or the tree walk stopped early (a password field may be in the
      // part that was not read, so it could not be masked).
      if (focusedSecure(snapshot) || (snapshot.stats && snapshot.stats.treeIncomplete)) { imageHeld = true; stats.held++; }
      else {
        const shot = await capture();
        stats.captures++;
        if (shot && shot.png) {
          // One decode for both the change grid and the mask, one encode (this runs in the main process).
          const decoded = PNG.sync.read(shot.png);
          const grid = lumaGrid(decoded);
          pixelDelta = lastGrid ? gridDelta(lastGrid, grid) : null;
          lastGrid = grid;
          const rects = secureRects(snapshot);
          const keep = keepRects(snapshot);
          maskPng(null, rects, { decoded, pointsWidth: Number(shot.width) || 0, scale: Number(shot.scale) || 1, originX: shot.originX || 0, originY: shot.originY || 0, keep });
          const png = PNG.sync.write(decoded);
          if (rects.length) stats.masked++;
          image = { dataUrl: 'data:image/png;base64,' + png.toString('base64'), width: shot.width, height: shot.height, masked: rects.length, cropped: keep.length > 0 };
        }
      }
    }
    const diff = r.diff;
    const changed = !!(diff && diff.any) || (pixelDelta != null && pixelDelta > changeCells) || !lastSnap;
    lastSnap = snapshot;
    return { snapshot, text: r.text, marks: r.marks, diff, image, imageHeld, pixelDelta, changed, at: now(), lookMs: now() - t0, surface: 'native' };
  }

  /**
   * After an action: wait for the screen to be still, then look once. With the frame watcher on, the
   * stream's change clock says when the screen stopped moving (`quietMs` of no changed cells), and the
   * AX view is read once at the end; without it, the (cheap) AX view is polled until two consecutive
   * looks agree or the budget is spent. Returns the final look plus `{ settledMs, polls, moved }`.
   */
  async function settle({ budgetMs = 1500, intervalMs = 120, minWaitMs = 80, quietMs = 200, see = {}, surface = 'native' } = {}) {
    const t0 = now();
    if (minWaitMs) await sleep(minWaitMs);
    let polls = 0;
    let moved = false;
    let last = null;
    if (surface === 'web' && web) {
      // A page settles on its own clock: one look after the pause, a second when it still changed.
      last = await look({ see, surface });
      polls = 1;
      if (last.diff && last.diff.any) { await sleep(intervalMs); last = await look({ see, surface }); polls++; moved = true; }
      return { ...last, settledMs: now() - t0, polls, moved };
    }
    if (watcher && watcher.isOn()) {
      const w = await watcher.settle({ quietMs, budgetMs: Math.max(0, budgetMs - (now() - t0)), intervalMs: Math.min(intervalMs, 60), sleep });
      if (w.settled !== null) {
        stats.watcherSettles++;
        last = await look({ withImage: false, see });
        if (last.diff && last.diff.any) moved = true;
        return { ...last, settledMs: now() - t0, polls: w.polls + 1, moved, stillMs: w.stillMs, screenSettled: w.settled };
      }
    }
    while (true) {
      const l = await look({ withImage: false, see });
      polls++;
      if (l.diff && l.diff.any && polls > 1) moved = true;
      const quiet = !(l.diff && l.diff.any);
      last = l;
      if ((quiet && polls > 1) || now() - t0 >= budgetMs) break;
      await sleep(intervalMs);
    }
    return { ...last, settledMs: now() - t0, polls, moved };
  }

  function reset() { lastGrid = null; lastSnap = null; }
  return { look, settle, reset, stats: () => ({ ...stats }) };
}

module.exports = { createPerceiver, lumaGrid, gridDelta, maskPng, secureRects, focusedSecure, keepRects, GRID_W, GRID_H };
