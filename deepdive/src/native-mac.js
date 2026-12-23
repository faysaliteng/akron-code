'use strict';
/**
 * Deepdive's macOS native adapter: the Swift helper (native/computer-helper) over its
 * JSON-lines client. Looks: `tree` → `ax_tree`, `node` → `ax_node`. Input: `click`, `type`,
 * `key`, `scroll`, each taking an optional `pid` — with a pid the helper posts the event to
 * that process only (Background mode: the user's pointer never moves); without one it goes to
 * the HID tap (Drive mode). `activity` reports the user's own recent input for the interrupt.
 * No Electron import, so scripts/deepdive-probe.js can drive it from a terminal.
 */
function compact(o) { const out = {}; for (const k of Object.keys(o || {})) if (o[k] !== undefined && o[k] !== null && o[k] !== '') out[k] = o[k]; return out; }

function createMacNative({ helper, helperDir = '' } = {}) {
  const hc = require('./helper-client');
  const base = helper || (helperDir ? hc.createHelperClient({ platform: 'darwin', binPath: hc.locateHelper({ helperDir }) }) : hc.getHelper());
  // Beside the person: every request says so, and which app Deepdive works in (a fresh helper has to be told); every answer says which it is now.
  let own = null;
  const h = Object.create(base, { call: { value: (cmd, args = {}, o) => (own == null ? base.call(cmd, args, o) : base.call(cmd, { ...args, beside: own }, o).then((r) => { if (own != null && r && r.own > 0) own = r.own; return r; })) } });
  return {
    platform: 'darwin',
    /** Work with a pointer of its own beside the person (`on`), or with theirs. */
    beside: (on) => { const was = own != null; own = on ? (was ? own : 0) : null; if (was && !on) return base.call('person', {}).catch(() => null); return null; },
    isBeside: () => own != null,
    /** The app the person has in front. */
    person: () => h.call('person', {}),
    available: () => h.available(),
    status: () => h.status(),
    ping: () => h.ping(),
    tree: (args) => h.call('ax_tree', compact(args)),
    node: (args) => h.call('ax_node', compact(args)),
    clickAt: ({ x, y, button = 'left', clicks = 1, pid, menu }) => h.call('click', compact({ x, y, button, clicks, pid, menu: menu || undefined, noGlide: pid ? true : undefined })),
    drag: ({ x, y, x2, y2, button = 'left', pid }) => h.call('drag', compact({ x, y, x2, y2, button, pid })),
    type: ({ text, pid, keyDelayMs, chunks }) => h.call('type', compact({ text, pid, keyDelayMs, chunks: chunks && !pid ? true : undefined })),
    key: ({ combo, pid, holdMs }) => h.call('key', compact({ combo, pid, holdMs })),
    scroll: ({ dx = 0, dy = 0, pid, x, y }) => h.call('scroll', compact({ dx, dy, pid, x, y })),
    /** Where the next letter goes: { x, y, w, h, caret } or nothing. */
    caret: () => h.call('caret', {}),
    move: ({ x, y }) => h.call('move', { x, y, noGlide: true }),
    // `windowMs`: how far back user input still counts (the loop passes the time since its last check);
    // `rebaseline`: forget where an earlier run or Computer Use left the pointer.
    activity: (args = {}) => h.call('activity', compact({ windowMs: args.windowMs, rebaseline: args.rebaseline ? true : undefined })),
    // Drive mode posts to the HID tap, i.e. into whatever is frontmost: the loop checks it is the granted app.
    /** The person's default browser: { name }. */
    browser: () => h.call('browser', {}),
    front: () => h.call('front', {}),
    // Helper 1.4.0: the accessibility element under a screen point (the live mode snaps a pixel to the control there).
    hit: ({ x, y, pid }) => h.call('hit', compact({ x, y, pid })),
    activate: (app, { waitMs } = {}) => h.call('activate', compact({ app: String(app || ''), waitMs })),
    signal: () => h.call('signal', {}),
    // Live perception (helper 1.3.0+): a ScreenCaptureKit stream with a change clock and masked frames; 1.4.0 stamps
    // each frame with its id and capture time.
    // 1.5.0: `crop` {x,y,w,h} in points scopes the capture to one window's rectangle (frames carry originX/originY).
    watchStart: (a = {}) => h.call('watch_start', compact({ fps: a.fps, scale: a.scale, pid: a.pid, excludeBundle: a.excludeBundle, excludePid: a.excludePid || undefined, crop: a.crop, near: a.near, patient: a.patient || undefined, maxSide: a.maxSide })),
    // 1.7.0: how much a spot changed since a picture; the words in the newest picture, read on this Mac.
    patch: (a = {}) => h.call('patch', a),
    ocr: (a = {}) => h.call('ocr', compact({ fresh: a.fresh || undefined, find: a.find || undefined, mask: a.mask && a.mask.length ? a.mask : undefined })),
    // 1.8.0: the menu bar and the open menu; the word reader is loaded ahead, once.
    menus: (a = {}) => h.call('menus', compact({ app: a.app })),
    loadReader: () => h.call('ocr_load', {}),
    watchStop: () => h.call('watch_stop', {}, { renew: true }),
    /** A helper that macOS no longer answers is replaced; the next call starts a new one. */
    restart: () => { if (typeof h.stop === 'function') h.stop(); },
    watchStatus: () => h.call('watch_status', {}),
    frame: (a = {}) => h.call('frame', compact({ quality: a.quality, mask: a.mask && a.mask.length ? a.mask : undefined, keep: a.keep && a.keep.length ? a.keep : undefined, shortSide: a.shortSide, grid: a.grid, gridUnit: a.gridUnit, region: a.region })),
    // The input monitor is a second process of the same binary (`--monitor`): deepdive/src/monitor.js.
    monitorBin: () => { try { return hc.locateHelper({ helperDir }); } catch (_) { return null; } },
  };
}

module.exports = { createMacNative };
