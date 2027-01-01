'use strict';
/**
 * SwoopDive's native layer, one per platform, all speaking the macOS helper's JSON-lines protocol:
 *   darwin  native/computer-helper (Swift: AX + CGEvent, ScreenCaptureKit, the input monitor)
 *   win32   swoopdive/native/computer-helper-win (C#: UI Automation, SendInput / PostMessage, the screen stream, the input monitor)
 *   linux   swoopdive/native/computer-helper-linux/helper (Go: X11 with XTEST and the screen stream, AT-SPI2, the input monitor);
 *           without it akron_atspi.py, which only reads controls and clicks
 * The Windows and Linux trees are normalised here to the AX role names the snapshot builder knows
 * (swoopdive/src/ax-snapshot.js), so everything above the native layer is the same on all three.
 */
const path = require('path');

/** UI Automation control types → AX roles. Anything unknown becomes AXGroup (a container, never marked). */
const WIN_ROLES = {
  Button: 'AXButton', CheckBox: 'AXCheckBox', RadioButton: 'AXRadioButton', Edit: 'AXTextField', Document: 'AXTextArea', Text: 'AXStaticText',
  Hyperlink: 'AXLink', ComboBox: 'AXPopUpButton', List: 'AXList', ListItem: 'AXRow', MenuItem: 'AXMenuItem', MenuBar: 'AXMenuBar', Menu: 'AXMenu',
  Tab: 'AXTabGroup', TabItem: 'AXRadioButton', Window: 'AXWindow', Pane: 'AXGroup', Group: 'AXGroup', Custom: 'AXGroup', ToolBar: 'AXToolbar',
  Slider: 'AXSlider', Spinner: 'AXIncrementor', Tree: 'AXOutline', TreeItem: 'AXRow', DataGrid: 'AXTable', Table: 'AXTable', DataItem: 'AXCell',
  Image: 'AXImage', ScrollBar: 'AXScrollBar', ProgressBar: 'AXProgressIndicator', StatusBar: 'AXGroup', Header: 'AXGroup', HeaderItem: 'AXGroup',
  Separator: 'AXSplitter', SplitButton: 'AXMenuButton', TitleBar: 'AXGroup', Thumb: 'AXValueIndicator', ToolTip: 'AXHelpTag', Calendar: 'AXTable',
  SemanticZoom: 'AXGroup', AppBar: 'AXToolbar',
};
/** AT-SPI role names → AX roles. */
const ATSPI_ROLES = {
  'push button': 'AXButton', 'button': 'AXButton', 'toggle button': 'AXCheckBox', 'check box': 'AXCheckBox', 'check menu item': 'AXMenuItem', 'radio button': 'AXRadioButton',
  'radio menu item': 'AXMenuItem', 'text': 'AXTextField', 'entry': 'AXTextField', 'password text': 'AXSecureTextField', 'label': 'AXStaticText', 'static': 'AXStaticText',
  'paragraph': 'AXStaticText', 'heading': 'AXHeading', 'link': 'AXLink', 'combo box': 'AXPopUpButton', 'menu item': 'AXMenuItem', 'menu': 'AXMenu', 'menu bar': 'AXMenuBar',
  'page tab': 'AXRadioButton', 'page tab list': 'AXTabGroup', 'frame': 'AXWindow', 'window': 'AXWindow', 'dialog': 'AXWindow', 'alert': 'AXWindow', 'file chooser': 'AXWindow',
  'panel': 'AXGroup', 'filler': 'AXGroup', 'viewport': 'AXGroup', 'section': 'AXGroup', 'scroll pane': 'AXScrollArea', 'tool bar': 'AXToolbar', 'slider': 'AXSlider',
  'spin button': 'AXIncrementor', 'tree': 'AXOutline', 'tree table': 'AXOutline', 'tree item': 'AXRow', 'table row': 'AXRow', 'list item': 'AXRow', 'list': 'AXList',
  'list box': 'AXList', 'table': 'AXTable', 'table cell': 'AXCell', 'image': 'AXImage', 'icon': 'AXImage', 'scroll bar': 'AXScrollBar', 'progress bar': 'AXProgressIndicator',
  'document text': 'AXTextArea', 'document frame': 'AXTextArea', 'document web': 'AXWebArea', 'separator': 'AXSplitter', 'status bar': 'AXGroup', 'tool tip': 'AXHelpTag',
  'application': 'AXApplication', 'embedded': 'AXGroup', 'canvas': 'AXGroup', 'split pane': 'AXSplitGroup',
  'switch': 'AXCheckBox', 'push button menu': 'AXMenuButton', 'popup menu': 'AXMenu', 'tearoff menu item': 'AXMenuItem', 'autocomplete': 'AXComboBox', 'editbar': 'AXTextField', 'date editor': 'AXTextField',
  'terminal': 'AXTextArea', 'document email': 'AXWebArea', 'document spreadsheet': 'AXTextArea', 'document presentation': 'AXTextArea', 'column header': 'AXButton', 'table column header': 'AXButton', 'row header': 'AXCell', 'table row header': 'AXCell',
  'caption': 'AXStaticText', 'block quote': 'AXStaticText', 'comment': 'AXStaticText', 'footnote': 'AXStaticText', 'description term': 'AXStaticText', 'description value': 'AXStaticText', 'accelerator label': 'AXStaticText',
  'level bar': 'AXLevelIndicator', 'rating': 'AXSlider', 'dial': 'AXSlider', 'calendar': 'AXTable', 'internal frame': 'AXGroup', 'notification': 'AXGroup', 'info bar': 'AXGroup', 'color chooser': 'AXWindow', 'font chooser': 'AXWindow', 'desktop icon': 'AXImage',
};

function winRole(r) { if (!r) return 'AXGroup'; if (/^AX/.test(r)) return r; return Object.hasOwn(WIN_ROLES, r) ? WIN_ROLES[r] : 'AXGroup'; }
function atspiRole(r) { if (!r) return 'AXGroup'; if (/^AX/.test(r)) return r; const k = String(r).toLowerCase(); return Object.hasOwn(ATSPI_ROLES, k) ? ATSPI_ROLES[k] : 'AXGroup'; }

/** GTK and Qt call a field for one line and one for many both "text", and every list that opens a "combo box", also one that can be written into, as the address field of Firefox. */
const nearer = (role, n) => (n.multi && role === 'AXTextField' ? 'AXTextArea' : n.edit && role === 'AXPopUpButton' ? 'AXComboBox' : role);
/** The page of a browser. Windows calls it a document, as it calls the text of an editor; only the page has an address. */
const isPage = (n, was) => was === 'Document' && (!!n.url || /^(?:https?|file|about|edge|chrome|brave|data|blob):\S/i.test(String(n.value || '')));
/** A helper's tree with its roles rewritten to AX names (the node objects are kept, so ids stay stable). */
function normalizeTree(res, mapRole) {
  if (!res || !Array.isArray(res.nodes)) return res;
  for (const n of res.nodes) {
    const was = n.role;
    n.role = isPage(n, was) ? 'AXWebArea' : nearer(mapRole(was), n);
    if (n.subrole === 'AXSecureTextField') n.role = 'AXSecureTextField';
    if (was && n.role !== was && !n.nativeRole) n.nativeRole = was;
  }
  if (res.focus && res.focus.role) { const was = res.focus.role; res.focus.role = res.focus.secure ? 'AXSecureTextField' : isPage(res.focus, was) || (was === 'Document' && res.nodes.some((n) => n.focused === true && n.role === 'AXWebArea')) ? 'AXWebArea' : nearer(mapRole(was), res.focus); }
  return res;
}

function compact(o) { const out = {}; for (const k of Object.keys(o || {})) if (o[k] !== undefined && o[k] !== null && o[k] !== '') out[k] = o[k]; return out; }

/** The common adapter over a protocol client (the Mac adapter adds its own stream and monitor commands). */
function adapter(h, { platform, mapRole, backgroundPosting, rich = platform === 'win32' }) {
  const tree = async (args) => normalizeTree(await h.call('ax_tree', compact(args)), mapRole);
  const node = async (args) => { const r = await h.call('ax_node', compact(args)); if (r && r.node) normalizeTree({ nodes: [r.node] }, mapRole); return r; };
  return {
    platform,
    backgroundPosting, // false: a `pid` on an input command is a target check only (Linux)
    available: () => h.available(),
    status: () => h.status(),
    ping: () => h.ping(),
    tree, node,
    clickAt: ({ x, y, button = 'left', clicks = 1, pid, pressMs, hold }) => h.call('click', compact({ x, y, button, clicks, pid, pressMs, hold: hold || undefined })),
    drag: ({ x, y, x2, y2, button = 'left', pid, through, restMs, ms, hold }) => h.call('drag', compact({ x, y, x2, y2, button, pid, restMs, ms, through: through && through.length ? through : undefined, hold: hold || undefined })),
    letGo: () => (h.letGo ? h.letGo() : false),
    /** `{ into, sent, left, by }`: see native-mac.js. */
    type: ({ text, pid, keyDelayMs, holdMs, chunks, keys, into, back, secret, careful }) => h.call('type', { ...compact({ pid, keyDelayMs, chunks: chunks && !pid && rich ? true : undefined, ...(keys && !pid && rich ? { keys: true, holdMs } : {}), into, back: back || undefined, secret: secret || undefined, careful: careful || undefined }), text }),
    key: ({ combo, pid, holdMs }) => h.call('key', compact({ combo, pid, holdMs })),
    hush: () => h.call('hush', {}),
    scroll: ({ dx = 0, dy = 0, pid, x, y }) => h.call('scroll', compact({ dx, dy, pid, ...(rich ? { x, y } : {}) })),
    move: ({ x, y }) => h.call('move', { x, y }),
    activity: (args = {}) => h.call('activity', compact({ windowMs: args.windowMs, rebaseline: args.rebaseline ? true : undefined })),
    /** The person's default browser: { name }. */
    browser: () => h.call('browser', {}),
    front: () => h.call('front', {}),
    activate: (app) => h.call('activate', { app: String(app || '') }),
    signal: () => h.call('signal', {}),
    stop: () => h.stop(),
  };
}

const { scriptPath, spawnWin, REL: WIN_REL } = require('./win-helper');
const WIN_SCRIPT = path.join(__dirname, '..', WIN_REL);
const LINUX_SCRIPT = path.join(__dirname, '..', 'native', 'computer-helper-linux', 'akron_atspi.py');

/** Everything the helpers of Windows and Linux do beyond the common part: the screen as a stream, the borrowed mouse, long texts, reflexes. */
function withScreen(h, { platform, mapRole, backgroundPosting, always = null }) {
  const base = adapter(h, { platform, mapRole, backgroundPosting, rich: true });
  // The controls that `settle` read along the way answer the next question for them, once, when it is the same question asked right after.
  let last = null; let ahead = null; let own = false;
  return {
    ...base,
    /** The mouse stays the person's: SwoopDive borrows it for the moment of a click and has a pointer of its own. The app it works in is in front, so their keys and clicks do pause it. */
    beside: (on) => { own = !!on; return h.call('beside', { on: own }).catch(() => null); },
    caret: () => h.call('caret', {}),
    /** 2.3.0: a long text at once, over the clipboard, which holds afterwards what it held before: `{ pasted, why }`, as on the Mac. */
    paste: ({ text, restMs, waitMs }) => h.call('paste', compact({ text, restMs, waitMs })),
    /** Does the window in front take keys yet? { ready, soon, app }: an app that still starts can be in front long before. */
    keys: () => h.call('keys', {}),
    tree: async (args) => { const key = JSON.stringify(compact(args)); const a = ahead; ahead = null; last = { key, args: compact(args) }; return a && a.key === key && Date.now() - a.at < 80 ? a.tree : base.tree(args); },
    /** Wait for an action's effect inside the helper, picture by picture; see `createWatcher().settle`. */
    settle: async ({ tree: wanted, ...a } = {}) => { ahead = null; const q = wanted && last; const r = await h.call('settle', compact({ ...a, tree: q ? q.args : undefined })); if (r && r.tree) { ahead = { key: q.key, at: Date.now(), tree: normalizeTree(r.tree, mapRole) }; delete r.tree; } return r; },
    hit: async ({ x, y, pid }) => { const r = await h.call('hit', compact({ x, y, pid })); if (r && r.node) normalizeTree({ nodes: [r.node] }, mapRole); return r; },
    /** Start an app by its Start-menu name, or bring the running one to the front; `fresh`: a window of its own in any case. */
    open: (app, { fresh = false } = {}) => h.call('open', compact({ app: String(app || ''), fresh: fresh || undefined })),
    watchStart: (a = {}) => { if (own) h.call('beside', { on: true }).catch(() => null); return h.call('watch_start', compact({ fps: a.fps, scale: a.scale, pid: a.pid, crop: a.crop, maxSide: a.maxSide, hide: a.hide && a.hide.length ? a.hide : undefined, own: a.own && a.own.length ? a.own : undefined, ...(always ? always() : {}) })); }, // 2.4.0: `hide`, programs whose windows are black in every picture
    /** 2.10.0: its voice as a microphone, for calls; the same words as on the Mac. */
    line: (a) => { const ms = { flip: 45000, mend: 15000 }[a && a.do]; return h.call('line', a, ms ? { timeoutMs: ms } : {}).catch((e) => { if (e.answer && Array.isArray(e.answer.left)) return e.answer; throw e; }); }, // the page of Windows may take long to open; `left`: the switches that it did not turn on
    /** The displays, and a program's window brought to one of them. */
    screens: () => h.call('screens', {}), toScreen: ({ display, app }) => h.call('to_screen', { display, app }),
    patch: (a = {}) => h.call('patch', a),
    /** What came and went on the screen between two looks: lights and colors, how long each stood. As on the Mac, without the words. */
    diary: (a = {}) => h.call('diary', compact({ mark: a.mark, ago: a.ago, area: a.area, mask: a.mask && a.mask.length ? a.mask : undefined })),
    // 2.1.0: acts by itself the moment something happens on the screen; the mouse without a place, for a 3D game.
    react: { start: (a = {}) => h.call('react_start', compact(a)), status: () => h.call('react_status', {}), stop: () => h.call('react_stop', {}) },
    turn: ({ dx, dy, ms }) => h.call('turn', compact({ dx, dy, ms })),
    /** What stands on the picture as an area of one color, for a model that cannot see. */
    // `area`: only that part of the screen is looked at, in a small part of the time; for something that is followed picture by picture.
    // 2.2.0: `marks`, small drawings that stand alone; `cuts`, small parts of the picture for the recogniser of icons in this process.
    shapes: (a = {}) => h.call('shapes', a.boxes ? { boxes: a.boxes } : a.cuts ? { cuts: a.cuts } : a.all ? { all: true, ...(a.area ? { area: a.area } : {}) } : a.marks ? { marks: true } : {}),
    watchStop: () => h.call('watch_stop', {}),
    watchStatus: ({ maxAge } = {}) => h.call('watch_status', compact({ maxAge })),
    frame: (a = {}) => h.call('frame', compact({ quality: a.quality, mask: a.mask && a.mask.length ? a.mask : undefined, keep: a.keep && a.keep.length ? a.keep : undefined, shortSide: a.shortSide, grid: a.grid, gridUnit: a.gridUnit, region: a.region })),
  };
}

function createWinNative({ helper, spawnFn, scriptPath: sp, leaveAsks = null, always = null } = {}) {
  const { createHelperClient, withAsks } = require('./helper-client');
  const script = sp || scriptPath(WIN_REL);
  const start = spawnFn || spawnWin;
  // Windows compiles the helper when it starts: the first request may take that much longer.
  const h = withAsks(helper || createHelperClient({ platform: 'win32', platforms: ['win32'], binPath: script, startMs: 20000, spawnFn: start }), leaveAsks);
  return {
    ...withScreen(h, { platform: 'win32', mapRole: winRole, backgroundPosting: true, always }),
    // The eyes and hands of a small program of the AI (plays.js), and what moves: as on the Mac (native-mac.js).
    eyes: (q = {}) => h.call('eyes', compact({ after: q.after, wait: q.wait, old: q.old, ask: q.ask && q.ask.length ? q.ask : undefined, mask: q.mask && q.mask.length ? q.mask : undefined })), hand: (q = {}) => h.call('hand', compact(q)),
    moving: (q = {}) => h.call('moving', compact({ mask: q.mask && q.mask.length ? q.mask : undefined })),
    // The input monitor is a second process of the same helper: createMonitor({ binPath: monitorBin(), spawnFn: monitorSpawn }).
    monitorBin: () => script, monitorSpawn: start,
  };
}

function createLinuxNative({ helper, spawnFn, bin, scriptPath: sp, leaveAsks = null, always = null } = {}) {
  const { createHelperClient, withAsks } = require('./helper-client'); const linux = require('./linux-helper');
  const program = sp ? null : bin === undefined ? linux.locate() : bin; const script = program || sp || scriptPath(linux.SCRIPT);
  const start = spawnFn || linux.spawnLinux;
  const h = withAsks(helper || createHelperClient({ platform: 'linux', platforms: ['linux'], binPath: script, spawnFn: start }), leaveAsks);
  // Without the program there is no picture of the screen: only the controls, and clicks through AT-SPI.
  if (!program) return adapter(h, { platform: 'linux', mapRole: atspiRole, backgroundPosting: false });
  return { ...withScreen(h, { platform: 'linux', mapRole: atspiRole, backgroundPosting: false, always }),
    /** Open a file of the person's: in the app of this name, or in the usual one; `usualApp` says which that is ('' for none). */
    openFile: ({ file, app = '' }) => h.call('open', compact({ file, app: app || undefined })), usualApp: async (file) => (await h.call('usual_app', { file })).name,
    // The live eyes (live-things.js), as on the Mac and on Windows.
    eyes: (q = {}) => h.call('eyes', compact({ after: q.after, old: q.old, ask: q.ask && q.ask.length ? q.ask : undefined, mask: q.mask && q.mask.length ? q.mask : undefined })), moving: (q = {}) => h.call('moving', compact({ mask: q.mask && q.mask.length ? q.mask : undefined })), hand: (q = {}) => h.call('hand', compact(q)),
    ...require('./linux-line').createLinuxLine(), // its voice as a microphone, for calls
    monitorBin: () => program, monitorSpawn: start };
}

/** The native layer for this platform, or null where SwoopDive has none. */
function createNativeFor({ platform = process.platform, helperDir = '', leaveAsks = null, always = null } = {}) {
  if (platform === 'darwin') return require('./native-mac').createMacNative({ helperDir, leaveAsks, always });
  if (platform === 'win32') return createWinNative({ leaveAsks, always });
  if (platform === 'linux') return createLinuxNative({ leaveAsks, always });
  return null;
}

const SUPPORTED = ['darwin', 'win32', 'linux'];

module.exports = { createNativeFor, createWinNative, createLinuxNative, normalizeTree, winRole, atspiRole, WIN_ROLES, ATSPI_ROLES, SUPPORTED, WIN_SCRIPT, LINUX_SCRIPT, scriptPath, _adapter: adapter };
