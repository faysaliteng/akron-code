'use strict';
/**
 * SwoopDive's frame watcher: the helper's ScreenCaptureKit stream (`watch_start` / `watch_status` /
 * `frame` / `watch_stop`). Perception no longer spawns `screencapture` per look: the helper keeps a
 * few downscaled frames per second, reduces each to a luma grid, and reports how long the screen
 * has been still (`stillMs`) and how many cells moved. The loop's settle waits on that clock, and a
 * frame (JPEG, masked in the helper) is fetched only when the planner is given pixels.
 *
 * Retention: frames live in the helper's memory only; nothing is written to disk here or there.
 *
 * The stream can end by itself: the screen is locked, its display sleeps, the user stops the sharing in the menu bar of macOS or
 * takes the permission away. From then on nothing is given out (`status`, `frame` and `words` are null) and `away()` says why,
 * until there is a new picture. After a lock or a sleep the stream begins anew by itself, after the user's own stop it does not.
 */
function createWatcher({ native, now = Date.now } = {}) {
  if (!native) throw new Error('createWatcher needs the native layer');
  let on = false;
  let info = null;
  let lastError = ''; let restarts = 0; let last = null; let again = null;
  /** The helper was replaced during the job (it crashed, or did not answer in time): the new one has no stream yet. */
  let away = ''; let heard = null; let asked = null; let coming = null; let tryAt = 0; let restAt = 0; // 'locked', 'asleep', 'prompt' (Windows asks for a permission) and 'broken' pass by themselves, 'user' and 'permission' do not
  const tell = (why) => { if (why === away) return; const was = away; away = why; if (heard) { try { heard(why, was); } catch (_) {} } };
  const nap = (ms) => new Promise((next) => setTimeout(next, ms));
  const revive = () => again || (again = Promise.resolve().then(() => (on ? native.watchStart(last) : null)).catch((e) => { lastError = String(e && e.message || e); return null; }).finally(() => { again = null; }));

  /** `pid`: capture that app's windows only; `crop` `{x,y,w,h}` in screen points: the frame is that rectangle (the target's front window). */
  async function start({ fps = 4, scale = 0.25, pid, excludeBundle, excludePid, crop, near, maxSide } = {}) {
    if (typeof native.watchStart !== 'function') { lastError = 'no watcher in this native layer'; return { ok: false, error: lastError }; }
    const wanted = { fps, scale, pid, excludeBundle, excludePid, maxSide, near: near || undefined, crop: crop && crop.w > 0 && crop.h > 0 ? { x: Math.round(crop.x), y: Math.round(crop.y), w: Math.round(crop.w), h: Math.round(crop.h) } : undefined };
    try {
      // Now and then macOS stops answering a process that records the screen, for good. A fresh one gets its answer.
      const begin = async () => { for (let i = 0; ; i++) try { return await native.watchStart(wanted); } catch (e) { if (!(e && e.transport && !e.sent && /disabled after/.test(e.message)) || i >= 16) throw e; await new Promise((next) => setTimeout(next, 500)); } }; // it rests for a moment because it was too slow before: this job waits for it
      const r = await begin().catch(async (e) => { if (!e || e.code !== 'timeout' || typeof native.restart !== 'function') throw e; restarts++; native.restart(); await new Promise((next) => setTimeout(next, 1000)); return native.watchStart({ ...wanted, patient: true }); }); // it needs a moment to see that the old one is gone
      on = !!(r && r.ok); last = wanted; if (on) tell('');
      info = r;
      if (!on) lastError = String((r && r.error) || 'watch_start failed');
      return r;
    } catch (e) {
      lastError = String(e && e.message || e); on = false;
      if (e && e.code === 'locked') { on = true; last = wanted; tryAt = now() + 20000; restAt = 0; tell(/asleep/.test(lastError) ? 'asleep' : /permission/.test(lastError) ? 'prompt' : 'locked'); return { ok: false, waits: true, error: lastError }; } // nothing to see now: it begins as soon as there is
      return { ok: false, error: lastError };
    }
  }
  /** The helper has no picture, or has one again: the status with a new picture, or null as long as there is none. */
  async function back(r, ask) {
    if (away === 'user' || away === 'permission') return null;
    if (r.ended === 'user' && !r.dark) { await nap(700); const q = await ask(); if (q && q.ok) r = q; } // a lock can end the stream a moment before it says that it is one
    if (r.dark) { if (away !== r.dark) tryAt = now() + 20000; tell(r.dark); if (r.dark !== 'asleep' || now() < tryAt) return null; } // asleep is not certain (a Mac without a display says so all day): now and then it is tried
    else if (r.ended === 'user' || r.ended === 'permission') { tell(r.ended); return null; }
    else if (r.ended && !away) tell(['locked', 'asleep'].includes(r.ended) ? r.ended : 'broken'); // it has passed already, but what was seen before then is of before
    if (r.watching === false) {
      if (away && now() < restAt) return null;
      if (r.ended) { try { await native.watchStop(); } catch (_) {} } // a process whose stream has ended is replaced by a fresh one
      const w = await revive();
      if (!(w && w.ok) || !on) { restAt = now() + 1000; tryAt = now() + 20000; if (away && /-3801|declined TCC/i.test(lastError)) tell('permission'); return away ? null : r; }
    }
    for (let k = 0; k < 40; k++) { r = await ask(); if (!r || r.frameId || !on) break; await nap(25); }
    if (away && r && r.ok && r.frameId && !r.ended && (!r.dark || r.dark === 'asleep')) tell('');
    return away ? null : r;
  }
  async function stop() {
    if (!on) return { ok: true, stopped: false };
    on = false;
    try { return await native.watchStop(); } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }
  /** `maxAge`: a picture that old (ms) will do. `{ watching, stillMs, changedCells, frames, frameAgeMs }` or null when the watcher is off or failed. */
  async function status({ maxAge } = {}) {
    if (!on) return null;
    const ask = () => native.watchStatus(maxAge ? { maxAge } : undefined);
    try { let r = await ask(); if (r && r.ok && on && (r.watching === false || r.dark || away)) r = await (coming || (coming = back(r, ask).finally(() => { coming = null; }))); if (r && r.ok && asked) { try { asked(r.asks || null); } catch (_) {} } return r && r.ok ? r : null; } catch (e) { lastError = String(e && e.message || e); return null; }
  }
  /** Latest changed frame as `{ jpeg (base64), width, height, scale, pointsWidth, pointsHeight, originX, originY, frameId, capturedAt }`; `mask` / `keep` rectangles in screen points; `shortSide` resizes, `grid` draws labelled coordinates on it; `region` (screen points) cuts out one part. */
  async function frame({ quality = 0.6, mask = [], keep = [], shortSide, grid, gridUnit, region } = {}) {
    if (!on || away) return null;
    try { const r = await native.frame({ quality, mask, keep, shortSide, grid, gridUnit, region }); return r && r.ok ? r : null; } catch (_) { return null; }
  }
  /**
   * Wait until the screen has been still for `quietMs`, or `budgetMs` is spent. Resolves
   * `{ settled, waitedMs, stillMs, polls }`; `settled: null` when the watcher is not running.
   * `since`: the status from just before an action. Then it is that action's effect that counts: an app gets `firstMs` to
   * begin with something, and stillness is measured from there. `changed: false`: not one pixel is different.
   * `tree`: have the controls read meanwhile where the helper can do that. `status`: the last one, for the picture that follows.
   */
  async function settle({ quietMs = 200, budgetMs = 900, intervalMs = 60, since = null, firstMs = 150, tree = false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    if (since && on) return effect({ quietMs, budgetMs, intervalMs, since, firstMs, tree, sleep });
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
  async function effect({ quietMs, budgetMs, intervalMs, since, firstMs, tree, sleep }) {
    const t0 = now(); let polls = 0; let began = 0;
    // A film or an advert was playing already: there is no stillness to wait for.
    const budget = since.stillMs < 200 ? Math.min(budgetMs, 300) : budgetMs;
    // Windows: the helper waits by itself, without a question and an answer for every picture, and reads the controls meanwhile.
    if (typeof native.settle === 'function') { try { const st = await native.settle({ since: since.frameId, quietMs, firstMs, budgetMs: budget, tree }); if (st && st.dark) { await status(); return { settled: null, changed: null, waitedMs: now() - t0, stillMs: null, polls: st.polls || 0 }; } if (st && st.ok && asked && 'asks' in st) asked(st.asks || null); if (st && st.ok) return { settled: st.settled, changed: st.changed, waitedMs: st.waitedMs, stillMs: st.stillMs, polls: st.polls, status: st }; } catch (e) { lastError = String(e && e.message || e); } }
    for (;;) {
      const st = await status(); polls++; const t = now(); const waitedMs = t - t0;
      if (!st) return { settled: null, changed: null, waitedMs, stillMs: null, polls };
      if (!began && st.frameId !== since.frameId) began = t;
      const out = (settled) => ({ settled, changed: !!began, waitedMs, stillMs: st.stillMs, polls, status: st });
      if (began ? t - began >= quietMs && st.stillMs >= quietMs : waitedMs >= firstMs) return out(true);
      if (waitedMs >= budget) return out(false);
      await sleep(intervalMs);
    }
  }
  /** The words in the newest picture as lines `{ text, x, y, w, h }`, read on this computer (with `find` also where those words stand: mx, my, mw, mh, whole); null when that is not possible or takes longer than `budgetMs`. */
  async function words({ mask = [], find = '', budgetMs = 2500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    if (!on || away || typeof native.ocr !== 'function') return null;
    const t0 = now();
    try {
      for (let first = true; now() - t0 <= budgetMs; first = false) { const r = await native.ocr({ fresh: first, mask, find }); if (r && r.lines) return r.lines; if (!r || !r.pending) return null; await sleep(40); }
    } catch (e) { lastError = String(e && e.message || e); }
    return null;
  }
  return { words, start, stop, status, frame, settle, isOn: () => on, away: () => (on ? away : ''), /** `heard(why, was)`: the picture has gone, or is back ('') */ onAway: (f) => { heard = f || null; }, /** `asked({ id, keys })`: the system itself asks the person something just now (null: it does not); with every status */ onAsks: (f) => { asked = f || null; }, info: () => info, lastError: () => lastError };
}

module.exports = { createWatcher };
