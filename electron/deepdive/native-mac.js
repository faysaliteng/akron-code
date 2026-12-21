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

function createMacNative({ helper } = {}) {
  const h = helper || require('../computer-helper').getHelper();
  return {
    platform: 'darwin',
    available: () => h.available(),
    status: () => h.status(),
    ping: () => h.ping(),
    tree: (args) => h.call('ax_tree', compact(args)),
    node: (args) => h.call('ax_node', compact(args)),
    clickAt: ({ x, y, button = 'left', clicks = 1, pid }) => h.call('click', compact({ x, y, button, clicks, pid, noGlide: pid ? true : undefined })),
    type: ({ text, pid, keyDelayMs }) => h.call('type', compact({ text, pid, keyDelayMs })),
    key: ({ combo, pid, holdMs }) => h.call('key', compact({ combo, pid, holdMs })),
    scroll: ({ dx = 0, dy = 0, pid }) => h.call('scroll', compact({ dx, dy, pid })),
    move: ({ x, y }) => h.call('move', { x, y, noGlide: true }),
    // `windowMs`: how far back user input still counts (the loop passes the time since its last check);
    // `rebaseline`: forget where an earlier run or Computer Use left the pointer.
    activity: (args = {}) => h.call('activity', compact({ windowMs: args.windowMs, rebaseline: args.rebaseline ? true : undefined })),
    // Drive mode posts to the HID tap, i.e. into whatever is frontmost: the loop checks it is the granted app.
    front: () => h.call('front', {}),
    activate: (app) => h.call('activate', { app: String(app || '') }),
    signal: () => h.call('signal', {}),
    // Live perception (helper 1.3.0): a ScreenCaptureKit stream with a change clock and masked frames.
    watchStart: (a = {}) => h.call('watch_start', compact({ fps: a.fps, scale: a.scale, pid: a.pid, excludeBundle: a.excludeBundle })),
    watchStop: () => h.call('watch_stop', {}),
    watchStatus: () => h.call('watch_status', {}),
    frame: (a = {}) => h.call('frame', compact({ quality: a.quality, mask: a.mask && a.mask.length ? a.mask : undefined, keep: a.keep && a.keep.length ? a.keep : undefined })),
    // The input monitor is a second process of the same binary (`--monitor`): electron/deepdive/monitor.js.
    monitorBin: () => { try { return require('../computer-helper').locateHelper(); } catch (_) { return null; } },
  };
}

module.exports = { createMacNative };
