'use strict';
/**
 * SwoopDive's macOS native adapter: the Swift helper (native/computer-helper) over its
 * JSON-lines client. Looks: `tree` → `ax_tree`, `node` → `ax_node`. Input: `click`, `type`,
 * `key`, `scroll`, each taking an optional `pid` — with a pid the helper posts the event to
 * that process only (Background mode: the user's pointer never moves); without one it goes to
 * the HID tap (Drive mode). `activity` reports the user's own recent input for the interrupt.
 * No Electron import, so scripts/swoopdive-probe.js can drive it from a terminal.
 */
function compact(o) { const out = {}; for (const k of Object.keys(o || {})) if (o[k] !== undefined && o[k] !== null && o[k] !== '') out[k] = o[k]; return out; }

/** The voice of a call has a process of its own: the one that looks and clicks is ended and started anew when a look takes too long, and in the middle of a call nobody would hear SwoopDive any more. */
const lines = new Map(); function lineOf(dir) { const hc = require('./helper-client'); if (!lines.has(dir)) lines.set(dir, hc.createHelperClient({ platform: 'darwin', binPath: hc.locateHelper(dir ? { helperDir: dir } : undefined) })); return lines.get(dir); }

function createMacNative({ helper, helperDir = '', side = null, leaveAsks = null, always = null } = {}) {
  const hc = require('./helper-client');
  const plain = hc.withAsks(helper || (helperDir ? hc.createHelperClient({ platform: 'darwin', binPath: hc.locateHelper({ helperDir }) }) : hc.getHelper()), leaveAsks);
  // `always`: what the settings add to every request (one window only, which screen); nothing while both are off.
  const base = always ? Object.create(plain, { call: { value: (cmd, args = {}, o) => { const more = always(); return plain.call(cmd, more ? { ...args, ...more } : args, o); } } }) : plain;
  // Beside the person: every request says so, and which app SwoopDive works in (a fresh helper has to be told); every answer says which it is now.
  let own = null; let host = 0; // `host`: the program whose floating window lies over everything; no click is meant for that
  const h = Object.create(base, { call: { value: (cmd, args = {}, o) => (own == null ? base.call(cmd, args, o) : base.call(cmd, { ...args, beside: own, ...(host ? { host } : {}) }, o).then((r) => { if (own != null && r && r.own > 0) own = r.own; return r; })) } });
  return {
    platform: 'darwin',
    /** Work with a pointer of its own beside the person (`on`), or with theirs. */
    beside: (on, { host: h0 = 0 } = {}) => { const was = own != null; host = on ? h0 : 0; own = on ? (was ? own : 0) : null; if (was && !on) return base.call('person', {}).catch(() => null); return null; },
    isBeside: () => own != null,
    /** The app the person has in front. While a button is held the helper answers nothing else, so then a second one is asked: their hand has to end a long press at once. */
    person: () => (base.holds && base.holds() ? (side = side || hc.withAsks(hc.createHelperClient({ platform: 'darwin', binPath: hc.locateHelper(helperDir ? { helperDir } : undefined) }), leaveAsks)) : h).call('person', {}),
    available: () => h.available(),
    status: () => h.status(),
    ping: () => h.ping(),
    /** SwoopDive's voice as the microphone of a call (Line.swift): { do: state | open | say | hush | close }. */
    line: (a) => (helper ? h : lineOf(helperDir)).call('line', compact(a), a && a.do === 'fresh' ? { timeoutMs: 70000 } : {}), // a program may take twenty seconds to end
    tree: (args) => h.call('ax_tree', compact(args)),
    node: (args) => h.call('ax_node', compact(args)),
    clickAt: ({ x, y, button = 'left', clicks = 1, pid, menu, pressMs, hold, real }) => h.call('click', compact({ real: real || undefined, x, y, button, clicks, pid, pressMs, hold: hold || undefined, menu: menu || undefined, noGlide: pid ? true : undefined })),
    /** `lend`: this app reads the place of the person's arrow and not that of the event, so it gets it for the pull (false: it does not, after all; with `only` nothing is pulled). */
    drag: ({ x, y, x2, y2, button = 'left', pid, through, restMs, ms, hold, lend, only, real }) => h.call('drag', compact({ real: real || undefined, x, y, x2, y2, button, pid, restMs, ms, lend, only, through: through && through.length ? through : undefined, hold: hold || undefined })),
    letGo: () => (h.letGo ? h.letGo() : false),
    /** `{ into, sent, left, by }` (1.28.0): where the letters went, how many, and why no more: stop, window, field. `into` and `back` bring the rest there again; `secret`: only into a field for passwords; `careful`: looked at before every letter. */
    type: ({ text, pid, keyDelayMs, holdMs, chunks, prose, into, back, secret, careful }) => h.call('type', { ...compact({ pid, keyDelayMs, holdMs, chunks: chunks && !pid ? true : undefined, prose: prose && !pid ? true : undefined, into, back: back || undefined, secret: secret || undefined, careful: careful || undefined }), text }),
    /** A long text at once, over the clipboard, which holds afterwards what it held before: `{ pasted, why }`. Not pasted: nothing was touched, or the program did not take it. */
    paste: ({ text, restMs, waitMs, real }) => h.call('paste', compact({ real: real || undefined, text, restMs, waitMs })),
    key: ({ combo, pid, holdMs, real }) => h.call('key', compact({ real: real || undefined, combo, pid, holdMs })),
    hush: () => h.call('hush', {}),
    scroll: ({ dx = 0, dy = 0, pid, x, y }) => h.call('scroll', compact({ dx, dy, pid, x, y })),
    /** Where the next letter goes: { x, y, w, h, caret } or nothing. */
    caret: () => h.call('caret', {}),
    /** Is a small window of the app open at this field, as Safari's list of accounts is? `{ open }` */
    listAt: (at = {}) => h.call('list_at', { x: at.x, y: at.y, w: at.w, h: at.h, pid: at.pid }),
    move: ({ x, y, real }) => h.call('move', { x, y, noGlide: true, ...(real ? { real: true } : {}) }),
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
    // The eyes and hands of a small program of the AI (plays.js): colors in the newest picture, and one deed at its moment.
    eyes: (a = {}) => h.call('eyes', compact({ after: a.after, wait: a.wait, ask: a.ask && a.ask.length ? a.ask : undefined, mask: a.mask && a.mask.length ? a.mask : undefined })), hand: (a = {}) => h.call('hand', compact(a)),
    moving: (a = {}) => h.call('moving', compact({ mask: a.mask && a.mask.length ? a.mask : undefined })),
    diary: (a = {}) => h.call('diary', compact({ mark: a.mark, ago: a.ago, area: a.area, mask: a.mask && a.mask.length ? a.mask : undefined })),
    watchStart: (a = {}) => h.call('watch_start', compact({ fps: a.fps, scale: a.scale, pid: a.pid, excludeBundle: a.excludeBundle, excludePid: a.excludePid || undefined, crop: a.crop, near: a.near, patient: a.patient || undefined, maxSide: a.maxSide, hide: a.hide && a.hide.length ? a.hide : undefined })), // 1.21.0: `hide`, programs whose windows are black in every picture
    // 1.7.0: how much a spot changed since a picture; the words in the newest picture, read on this Mac.
    patch: (a = {}) => h.call('patch', a),
    // 1.10.0: acts by itself the moment something happens on the screen; the mouse without a place, for a 3D game.
    react: { start: (a = {}) => h.call('react_start', compact(a)), status: () => h.call('react_status', {}), stop: () => h.call('react_stop', {}) },
    // 1.24.0: following and watched places also beside the person, in the window that is worked in.
    // 1.23.0: several places watched at once; what was on the screen a moment ago, kept only while a job listens to the sound.
    spots: { set: ({ id, ...a } = {}) => h.call('spots_set', compact({ ...a, rule: String(id) })), clear: (id) => h.call('spots_clear', id ? { rule: String(id) } : {}), hold: (o = {}) => h.call('spots_hold', compact(o)), status: (after = 0) => h.call('spots_status', { after }) },
    past: (on) => h.call('past', { on: !!on }), moment: (a = {}) => h.call('moment', compact({ ago: a.ago, n: a.n, after: a.after || undefined, since: a.since, stood: a.stood, strip: a.strip || undefined, label: a.label, mask: a.mask && a.mask.length ? a.mask : undefined })),
    turn: ({ dx, dy, ms }) => h.call('turn', compact({ dx, dy, ms })),
    /** What stands on the picture as an area of one color, for a model that cannot see. */
    // 1.13.2: `page` names the page it begins on, `stays` asks whether that one is still there.
    // 1.15.0: `marks`, small drawings that stand alone; `cuts`, small parts of the picture for the recogniser of icons in this process.
    shapes: (a = {}) => h.call('shapes', a.boxes ? { boxes: a.boxes } : a.cuts ? { cuts: a.cuts } : a.all ? { all: true, ...(a.page !== undefined ? { page: a.page || {} } : {}), ...(a.stays ? { stays: true } : {}) } : a.marks ? { marks: true } : {}),
    ocr: (a = {}) => h.call('ocr', compact({ fresh: a.fresh || undefined, live: a.live || undefined, quick: a.quick || undefined, whole: a.whole || undefined, find: a.find || undefined, part: a.part || undefined, aside: (a.part && a.aside) || undefined, mask: a.mask && a.mask.length ? a.mask : undefined })),
    // 1.8.0: the menu bar and the open menu; the word reader is loaded ahead, once.
    menus: (a = {}) => h.call('menus', compact({ app: a.app })),
    loadReader: () => h.call('ocr_load', {}),
    watchStop: () => h.call('watch_stop', {}, { renew: true }),
    /** A helper that macOS no longer answers is replaced; the next call starts a new one. */
    restart: () => { if (typeof h.stop === 'function') h.stop(); },
    watchStatus: () => h.call('watch_status', {}),
    ...(plain.shoot ? { shoot: (a, o) => plain.shoot(a, o), shootCut: () => plain.request('shoot_cut').catch(() => null) } : {}),
    frame: (a = {}) => h.call('frame', compact({ quality: a.quality, mask: a.mask && a.mask.length ? a.mask : undefined, keep: a.keep && a.keep.length ? a.keep : undefined, shortSide: a.shortSide, grid: a.grid, gridUnit: a.gridUnit, region: a.region })),
    // The input monitor is a second process of the same binary (`--monitor`): swoopdive/src/monitor.js.
    /** The windows there are to choose from; the chosen one: there, hidden or gone; the displays; a program's window brought to one of them. */
    windows: (a = {}) => h.call('windows', compact({ hide: a.hide && a.hide.length ? a.hide : undefined, host: a.host, not: a.not && a.not.length ? a.not : undefined, is: a.is })), keptState: ({ show = false } = {}) => h.call(show ? 'kept_show' : 'kept_state', {}),
    screens: () => h.call('screens', {}), toScreen: ({ display, app }) => h.call('to_screen', { display, app }),
    monitorBin: () => { try { return hc.locateHelper({ helperDir }); } catch (_) { return null; } },
  };
}

module.exports = { createMacNative };
