'use strict';
/**
 * See → act → check, in the runtime (roadmap Phase 3).
 *
 * Until now the check was only prompt text ("take a screenshot after each step"),
 * so a click that missed or text typed into nothing came back as "Clicked." and the
 * model carried on. Now every acting Computer Use call (click, type, key, ax_click,
 * drag) takes a cheap signal before and after:
 *   - accessibility: front app, focused window title, window count, the focused
 *     field's role / value hash / selection (native helper on macOS), and
 *   - a small grey thumbnail of the screen (Electron desktopCapturer; Akron's own
 *     windows are masked out so its streaming chat never counts as a change),
 * waits for the UI to settle, and when nothing changed waits once more (slow UI),
 * then retries the action once. If the screen still did not change, the tool result
 * says "no visible change", so the model looks instead of assuming.
 *
 * Pure reads (screenshot, ax_find, cursor position…) are never checked. On by
 * default; Settings › Features "computerUseVerify" or AKRON_CU_VERIFY=0 turns it off.
 */

const ACTING_KINDS = new Set(['click', 'type', 'key', 'ax_click', 'drag']);
const THUMB_W = 160;

function verifyEnabled({ features, env = process.env } = {}) {
  if (/^(0|off|false|no)$/i.test(String(env.AKRON_CU_VERIFY || ''))) return false;
  let f = features;
  if (!f) { try { f = require('./store').getFeatures(); } catch (_) { f = {}; } }
  return !f || f.computerUseVerify !== false;
}

// ── Pure comparison (tested) ────────────────────────────────────────────────

/** What changed between two accessibility signals, as short reasons. */
function axReasons(a, b) {
  if (!a || !b) return null;
  const out = [];
  const fa = a.front || {};
  const fb = b.front || {};
  if ((fa.bundleId || fa.name || '') !== (fb.bundleId || fb.name || '')) out.push('front app');
  if ((a.window || '') !== (b.window || '')) out.push('window title');
  if (Number(a.windows || 0) !== Number(b.windows || 0)) out.push('window count');
  const ca = a.focused || null;
  const cb = b.focused || null;
  if (!!ca !== !!cb) out.push('focus');
  else if (ca && cb) {
    if ((ca.role || '') !== (cb.role || '') || (ca.title || '') !== (cb.title || '')) out.push('focus');
    if ((ca.valueHash || '') !== (cb.valueHash || '') || Number(ca.valueLen || 0) !== Number(cb.valueLen || 0)) out.push('field value');
  }
  if (JSON.stringify(a.selection || null) !== JSON.stringify(b.selection || null)) out.push('selection');
  return out;
}

function inRects(x, y, rects) {
  return (rects || []).some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
}

/**
 * Compare two grey thumbnails ({ width, height, gray, originX, originY, ptsPerPx }).
 * Returns { regionChanged, globalFraction } — the region is ±regionPts around the
 * action point; pixels under `masks` (screen-point rects) are ignored.
 */
function thumbDiff(a, b, { point = null, masks = [], cell = 4, cellThreshold = 14, regionPts = 220 } = {}) {
  if (!a || !b || a.width !== b.width || a.height !== b.height || !a.gray || !b.gray) return null;
  const { width: w, height: h } = a;
  const ppp = Number(a.ptsPerPx) || 1;
  const ox = Number(a.originX) || 0;
  const oy = Number(a.originY) || 0;
  // Akron's own windows change on their own (streaming chat): ignore them, unless
  // the action itself was aimed inside one.
  const ignoreMasks = !!(point && inRects(point.x, point.y, masks));
  let cells = 0, changed = 0, regionCells = 0, regionChanged = 0, regionMax = 0;
  for (let cy = 0; cy < h; cy += cell) {
    for (let cx = 0; cx < w; cx += cell) {
      const px = ox + (cx + cell / 2) * ppp;
      const py = oy + (cy + cell / 2) * ppp;
      const inRegion = point && Math.abs(px - point.x) <= regionPts && Math.abs(py - point.y) <= regionPts;
      if (!ignoreMasks && inRects(px, py, masks)) continue;
      let sa = 0, sb = 0, n = 0;
      for (let y = cy; y < Math.min(h, cy + cell); y++) {
        for (let x = cx; x < Math.min(w, cx + cell); x++) { sa += a.gray[y * w + x]; sb += b.gray[y * w + x]; n++; }
      }
      const d = Math.abs(sa - sb) / Math.max(1, n);
      cells++;
      if (d > cellThreshold) changed++;
      if (inRegion) { regionCells++; regionMax = Math.max(regionMax, d); if (d > cellThreshold) regionChanged++; }
    }
  }
  return {
    // One cell is a caret blink or a clock tick; two cells or a strong change is real.
    regionChanged: regionCells > 0 && (regionChanged >= 2 || regionMax >= 45),
    globalFraction: cells ? changed / cells : 0,
  };
}

/** { comparable, changed, reasons } for two samples. */
function diffSamples(before, after, { point = null } = {}) {
  const reasons = [];
  let comparable = false;
  const ax = axReasons(before && before.ax, after && after.ax);
  if (ax) { comparable = true; reasons.push(...ax); }
  const masks = (after && after.masks) || (before && before.masks) || [];
  const t = thumbDiff(before && before.thumb, after && after.thumb, { point, masks });
  if (t) {
    comparable = true;
    if (t.regionChanged) reasons.push('screen near the target');
    else if (t.globalFraction >= 0.015) reasons.push('screen');
  }
  return { comparable, changed: reasons.length > 0, reasons };
}

/** May the action be sent a second time? Typing again is only safe when the field provably did not change. */
function canRetry(kind, before, after) {
  if (kind !== 'type') return true;
  const fa = before && before.ax && before.ax.focused;
  const fb = after && after.ax && after.ax.focused;
  return !!(fa && fb && fa.valueHash && fa.valueHash === fb.valueHash && fa.valueLen === fb.valueLen);
}

/** The line added to the tool result ('' when the check could not run). */
function formatCheck(check) {
  if (!check || check.status === 'unknown' || check.status === 'skipped') return '';
  if (check.status === 'changed') {
    return `Check: the screen changed (${(check.reasons || []).slice(0, 3).join(', ') || 'screen'})${check.retried ? ' after one retry' : ''}.`;
  }
  return `Check: NO visible change after this action${check.retried ? ' (retried once)' : ''}. It probably did not land — take a screenshot to see why before the next step.`;
}

// ── Sampling (real) ─────────────────────────────────────────────────────────

function electronOrNull() {
  try {
    const el = require('electron');
    return el && typeof el === 'object' && el.desktopCapturer ? el : null;
  } catch (_) { return null; }
}

/** BGRA bitmap → grey bytes. */
function toGray(bitmap, width, height) {
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = (bitmap[p] * 29 + bitmap[p + 1] * 150 + bitmap[p + 2] * 77) >> 8;
  return out;
}

async function screenThumb(computer, el) {
  if (!el || !el.desktopCapturer) return null;
  try {
    const pts = computer.screenPointsSync();
    const tw = THUMB_W;
    const th = Math.max(1, Math.round((pts.height / Math.max(1, pts.width)) * tw));
    const sources = await el.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: tw, height: th } });
    const src = sources[pts.displayIndex || 0] || sources[0];
    if (!src || !src.thumbnail || src.thumbnail.isEmpty()) return null;
    const size = src.thumbnail.getSize();
    const bmp = src.thumbnail.toBitmap();
    if (!bmp || bmp.length < size.width * size.height * 4) return null;
    return { width: size.width, height: size.height, gray: toGray(bmp, size.width, size.height), originX: pts.originX || 0, originY: pts.originY || 0, ptsPerPx: pts.width / Math.max(1, size.width) };
  } catch (_) { return null; }
}

function akronWindowRects(el) {
  try {
    return el.BrowserWindow.getAllWindows()
      .filter((w) => w && !w.isDestroyed() && w.isVisible() && !w.isMinimized())
      .map((w) => w.getBounds());
  } catch (_) { return []; }
}

/** The real sampler: helper AX signal + screen thumbnail, both best-effort. */
function makeSampler(computer, { app = '' } = {}) {
  const el = electronOrNull();
  return async () => {
    const [ax, thumb] = await Promise.all([
      typeof computer.helperSignal === 'function' ? computer.helperSignal({ app }).catch(() => null) : null,
      screenThumb(computer, el),
    ]);
    return { ax: ax && ax.ok !== false ? ax : null, thumb, masks: el ? akronWindowRects(el) : [], at: Date.now() };
  };
}

// ── The loop ────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `act` with a before/after check. Never throws for the check itself: the
 * action's own error propagates unchanged; a failed sample just means "unknown".
 * @returns {Promise<{ result: any, check: { status: 'changed'|'unchanged'|'unknown'|'skipped', reasons?: string[], retried?: boolean } }>}
 */
async function actAndCheck({ kind, act, sample, point = null, wait = sleep, enabled = true, retry = true, settleMs = 200, slowMs = 450 }) {
  if (!enabled || !ACTING_KINDS.has(kind) || typeof sample !== 'function') {
    return { result: await act(), check: { status: 'skipped' } };
  }
  const safeSample = async () => { try { return await sample(); } catch (_) { return null; } };
  const before = await safeSample();
  const result = await act();
  const pt = typeof point === 'function' ? point(result) : point;
  if (!before) return { result, check: { status: 'unknown' } };
  await wait(settleMs);
  let after = await safeSample();
  let d = diffSamples(before, after, { point: pt });
  if (!d.comparable) return { result, check: { status: 'unknown' } };
  if (d.changed) return { result, check: { status: 'changed', reasons: d.reasons } };
  await wait(slowMs); // a slow app redraws late
  after = await safeSample();
  d = diffSamples(before, after, { point: pt });
  if (d.changed) return { result, check: { status: 'changed', reasons: d.reasons } };
  if (!retry || !canRetry(kind, before, after)) return { result, check: { status: d.comparable ? 'unchanged' : 'unknown', retried: false } };
  const again = await act();
  await wait(settleMs + slowMs);
  const last = await safeSample();
  const d2 = diffSamples(before, last, { point: typeof point === 'function' ? point(again) : pt });
  if (d2.changed) return { result: again, check: { status: 'changed', reasons: d2.reasons, retried: true } };
  return { result: again, check: { status: d2.comparable ? 'unchanged' : 'unknown', retried: true } };
}

/**
 * The executors' entry point: checks only when enabled and outside unit tests
 * (tests never read the real screen); returns the action result and the line to append.
 */
async function checked(computer, kind, act, { app = '', point = null, sample, features } = {}) {
  const live = !process.env.NODE_TEST_CONTEXT || typeof sample === 'function';
  const enabled = live && verifyEnabled({ features });
  const r = await actAndCheck({ kind, act, point, enabled, sample: enabled ? (sample || makeSampler(computer, { app })) : null });
  return { result: r.result, check: r.check, note: formatCheck(r.check) };
}

module.exports = {
  ACTING_KINDS,
  verifyEnabled,
  axReasons,
  thumbDiff,
  diffSamples,
  canRetry,
  formatCheck,
  toGray,
  actAndCheck,
  checked,
  makeSampler,
};
