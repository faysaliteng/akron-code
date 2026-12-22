'use strict';
/**
 * Deepdive's frame watcher: the helper's ScreenCaptureKit stream (`watch_start` / `watch_status` /
 * `frame` / `watch_stop`). Perception no longer spawns `screencapture` per look: the helper keeps a
 * few downscaled frames per second, reduces each to a luma grid, and reports how long the screen
 * has been still (`stillMs`) and how many cells moved. The loop's settle waits on that clock, and a
 * frame (JPEG, masked in the helper) is fetched only when the planner is given pixels.
 *
 * Retention: frames live in the helper's memory only; nothing is written to disk here or there.
 */
function createWatcher({ native, now = Date.now } = {}) {
  if (!native) throw new Error('createWatcher needs the native layer');
  let on = false;
  let info = null;
  let lastError = '';

  /** `pid`: capture that app's windows only; `crop` `{x,y,w,h}` in screen points: the frame is that rectangle (the target's front window). */
  async function start({ fps = 4, scale = 0.25, pid, excludeBundle, excludePid, crop, maxSide } = {}) {
    if (typeof native.watchStart !== 'function') { lastError = 'no watcher in this native layer'; return { ok: false, error: lastError }; }
    try {
      const r = await native.watchStart({ fps, scale, pid, excludeBundle, excludePid, maxSide, crop: crop && crop.w > 0 && crop.h > 0 ? { x: Math.round(crop.x), y: Math.round(crop.y), w: Math.round(crop.w), h: Math.round(crop.h) } : undefined });
      on = !!(r && r.ok);
      info = r;
      if (!on) lastError = String((r && r.error) || 'watch_start failed');
      return r;
    } catch (e) { lastError = String(e && e.message || e); on = false; return { ok: false, error: lastError }; }
  }
  async function stop() {
    if (!on) return { ok: true, stopped: false };
    on = false;
    try { return await native.watchStop(); } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }
  /** `{ watching, stillMs, changedCells, frames, frameAgeMs }` or null when the watcher is off or failed. */
  async function status() {
    if (!on) return null;
    try { const r = await native.watchStatus(); return r && r.ok ? r : null; } catch (e) { lastError = String(e && e.message || e); return null; }
  }
  /** Latest changed frame as `{ jpeg (base64), width, height, scale, pointsWidth, pointsHeight, originX, originY, frameId, capturedAt }`; `mask` / `keep` rectangles in screen points; `shortSide` resizes, `grid` draws labelled coordinates on it; `region` (screen points) cuts out one part. */
  async function frame({ quality = 0.6, mask = [], keep = [], shortSide, grid, gridUnit, region } = {}) {
    if (!on) return null;
    try { const r = await native.frame({ quality, mask, keep, shortSide, grid, gridUnit, region }); return r && r.ok ? r : null; } catch (_) { return null; }
  }
  /**
   * Wait until the screen has been still for `quietMs`, or `budgetMs` is spent. Resolves
   * `{ settled, waitedMs, stillMs, polls }`; `settled: null` when the watcher is not running.
   */
  async function settle({ quietMs = 200, budgetMs = 900, intervalMs = 60, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    if (!on) return { settled: null, waitedMs: 0, stillMs: null, polls: 0 };
    const t0 = now();
    let polls = 0;
    let st = null;
    while (true) {
      st = await status();
      polls++;
      if (!st) return { settled: null, waitedMs: now() - t0, stillMs: null, polls };
      if (st.stillMs >= quietMs) return { settled: true, waitedMs: now() - t0, stillMs: st.stillMs, polls };
      if (now() - t0 >= budgetMs) return { settled: false, waitedMs: now() - t0, stillMs: st.stillMs, polls };
      await sleep(intervalMs);
    }
  }
  return { start, stop, status, frame, settle, isOn: () => on, info: () => info, lastError: () => lastError };
}

module.exports = { createWatcher };
