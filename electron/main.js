'use strict'; require('./win-hide-console').install(); try { require('./env-hygiene').stripInheritedClaudeSession(process.env); } catch (_) {} require('./parts').install(); // Windows: no console window per child process; started from a Claude Code session: its private variables stay out of every CLI and terminal
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, Tray, globalShortcut, nativeImage, protocol, session, screen, clipboard, nativeTheme } = require('electron');
const winSec = require('./window-security'); winSec.guardShellOpenExternal(shell); winSec.installPopupBackstop(app, shell); winSec.installWebviewFileGuard(app, { session, net: require('electron').net }); // 46v: one guard on the system opener (file:, smb: and custom schemes can run programs); no pop-up becomes a bare window
require('./license-guard').install(ipcMain, app); // license enforcement for every IPC channel (see license-guard.js)
require('./key-boundary').install(ipcMain); // provider keys reach the window masked only; masked keys sent back are resolved in main
try { require('./light-boot').boot(); } catch (_) {} // item 79: light build only (protected-core hook, downloaded runtimes); the full build skips it
try { require('./stall-monitor').start({ ipcMain }); } catch (_) {} try { require('./crash-report').install(app); } catch (_) {} try { require('./perf-probe').install(app); } catch (_) {} // item 70: stalls over 200 ms → debug log "perf"; Phase 0.2: crashes → opt-in crash reports; Phase 2 perf budgets probe (inert unless AKRON_PERF_PROBE=1)
try { const dpg = require('./debug-port-guard'); dpg.apply(app); app.once('ready', () => { dpg.verifyClosed(app, process.argv).catch(() => {}); }); } catch (_) {} // a release build never runs with a debugging port open
const secretstore = require('./secretstore'); try { require('./gpu-safe').apply(app); } catch (_) {} // VMs / no-3D adapters: software rendering, else a blank window
try { require('./paths').ensureTools(); } catch (_) {} // no usable Git / Python (Windows; a Mac without developer tools): the app's own stand in, or are fetched when something needs them (parts.js)
// Never the real keychain for Chromium (a new build's first start waited on macOS's keychain prompt: black window, 5 Dec); old keychain records move in the background (migrateLegacyFromKeychain).
if (process.env.AKRON_USE_SAFE_STORAGE !== '1') { try { app.commandLine.appendSwitch('use-mock-keychain'); app.commandLine.appendSwitch('password-store', 'basic'); } catch (_) {} }
try { require('./app-system').applyWaylandShortcutPortal(app); } catch (_) {} // Linux Wayland: the global Quick Entry shortcut goes through the desktop portal (no X11 key grab there)
const path = require('path');
const os = require('os');
const fs = require('fs');
// Guard stdout/stderr against benign EPIPE broken pipes when launched as a GUI app on Windows/macOS/Linux
for (const stream of [process.stdout, process.stderr]) {
  if (stream && typeof stream.on === 'function') {
    stream.on('error', (err) => {
      if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED' || err.code === 'EBADF')) return;
      throw err;
    });
  }
}
process.on('uncaughtException', (err) => {
  if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED' || err.code === 'EBADF')) return;
  try {
    require('./lifecycle').appendUncaughtLog(`[${new Date().toISOString()}] ${String(err && (err.stack || err.message || err))}`);
  } catch (_) {} try { require('./crash-report').captureError(err, 'main'); } catch (_) {} // opt-in crash report (off by default): type, stack, version, OS only
});
const { spawn, execFile, spawnSync } = require('child_process');
const net = require('net');
const { runAgent, createPauseController, normalizeProvider, humanizeLLMError } = require('./llm');
const store = require('./store');
const { MCPClient } = require('./mcp');
const { ShellManager } = require('./shell');
const computer = require('./computer');
const chrome = require('./chrome');
const browser = require('./browser');
const git = require('./git');
const pluginsDir = require('./plugins');
const scheduler = require('./scheduler');
const schedulerLock = require('./scheduler-lock');
const providerStatus = require('./providerstatus');
const providerOauth = require('./provider-oauth');
const { normalizeReconnectCode, isRetryableLine } = require('./reconnect-code');
const providertransport = require('./providertransport');
const modelCatalog = require('./model-catalog');
const workspace = require('./workspace');
const paths = require('./paths');
const mindmap = require('./mindmap');
const artifactcanvas = require('./artifactcanvas');
const artifactstore = require('./artifactstore');
const artifacttypes = require('./artifacttypes');
const extensionhost = require('./extensionhost');
const unfurlMod = require('./unfurl');
const compliance = require('./compliance');
const mcpoauth = require('./mcpoauth');
const computeruse = require('./computeruse');
const windowstate = require('./windowstate');
const freellm = require('./freellm');
const { createRuntimes } = require('./runtimes');
const orchPool = require('./orch-pool');
const sessionlog = require('./sessionlog');
const { hydrateOrchestrator, poolDeadNotice, isOrchestratorActiveForTurn, createPoolNoticeDeduper } = require('./orch-hydrate');
const poolNoticeDeduper = createPoolNoticeDeduper();
const rea = require('./rea');
const gdrive = require('./gdrive');
const ideIpc = require('./ide/ipc');
const brandGuard = require('./brand-guard');
const {
  APP_USER_MODEL_ID,
  resolveAppIconPath,
  resolveNotificationIconPath,
  createNotificationService,
} = require('./notifications');
try { rea.enrichProcessPath(); } catch (_) {}

// ---------------------------------------------------------------------------
// Rebrand migration: user data used to live under "Helio Bot".
// ---------------------------------------------------------------------------
// Chromium state (Local Storage, the persisted extension partition, the cache)
// is keyed by the userData folder name, and `productName` is now "Akron Bot", so
// the old tree is moved into place once, before anything reads userData. The OS
// keychain entry is named after the app as well, so secrets encrypted under the
// old name need a one-time re-entry (see VERIFICATION.md §24); nothing here
// touches `~/.autobot`, which is where every piece of app state actually lives.
const startupGuard = require('./startup-guard'); // single-instance decision, safe user-data migration (re-hunt 11)


const windows = new Set(); // all open BrowserWindows (multi-window parity)
// The primary chat window (first created). Desktop's launcher focuses it when a
// second instance is started or a deep link arrives.
let primaryWindow = null;
// artifact key -> Set<BrowserWindow>: artifact windows currently showing that
// canvas document, so an edit made in the chat preview refreshes them too.
const artifactWindows = new Map();
// BrowserWindow.id -> extension id, for the hosting windows created by
// `createExtensionWindow` (Desktop's extension-page surfaces).
const extensionWindows = new Map();

// `chrome-extension://` navigation is owned by Chromium and cannot be
// intercepted (ERR_BLOCKED_BY_CLIENT), so hosted extension pages fall back to
// this scheme. It must be privileged before `app.whenReady()`.
protocol.registerSchemesAsPrivileged([{
  scheme: 'helio-extension',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);
const runs = new Map(); const earlyCancels = new Set(); // runId -> AbortController; Stop pressed before a run registered
try { require('./gpu-safe').setBusyCheck(() => runs.size > 0); } catch (_) {} // a GPU-crash relaunch waits for running turns

// ---------------------------------------------------------------------------
// Single instance + deep links (Desktop's launcher.js parity)
// ---------------------------------------------------------------------------
// Two copies of the app would fight over the same ~/.autobot store (settings,
// conversation index, provider accounts), so a second launch focuses the
// running window instead. A `helio://` link that arrives while we are still
// booting is parked and delivered once the window can receive it.
if (process.platform === 'win32' && !process.windowsStore) { // a Microsoft Store copy keeps its package identity (taskbar, toasts)
  try { app.setAppUserModelId(APP_USER_MODEL_ID); } catch (_) {}
}

if (process.env.AKRON_COLD_BOOT_CHECK === '1') {
  try { app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cb-'))); } catch (_) {}
}

const gotSingleInstance = app.requestSingleInstanceLock(); try { require('./keychain-policy').apply(app); } catch (_) {} // no login-password prompt per build (see keychain-policy.js)
const runStartup = startupGuard.shouldRunStartup({ gotLock: gotSingleInstance, coldBootCheck: process.env.AKRON_COLD_BOOT_CHECK });
if (!runStartup) app.exit(0); // the losing process does nothing else (whenReady body is guarded too)
else if (process.env.AKRON_COLD_BOOT_CHECK !== '1') { try { startupGuard.migrateUserData(app.getPath('appData')); } catch (_) { /* non-fatal: fresh profile */ } } // after the lock, marker written last

const PROTOCOL = 'akron'; // akron://… ; helio:// is the older name, still accepted
const PROTOCOLS = [PROTOCOL, 'helio'];
let pendingDeepLink = '';
const readyWindows = new WeakSet(); // their page subscribed to autobot:event (autobot:rendererReady), or the fallback timer fired. One flag for all lost a link when a second window opened and closed at once (27 Dec 2026)

function isDeepLink(v) {
  return typeof v === 'string' && PROTOCOLS.some((p) => v.toLowerCase().startsWith(p + '://'));
}

function findMainWindow() {
  if (primaryWindow && !primaryWindow.isDestroyed()) return primaryWindow;
  for (const w of windows) if (!w.isDestroyed()) return w;
  return null;
}

function focusMainWindow() {
  const win = findMainWindow();
  if (!win) { if (app.isReady()) createWindow(); return null; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

function windowIconProps() {
  if (process.platform !== 'win32' && process.platform !== 'linux') return {};
  const icon = resolveAppIconPath({ isPackaged: app.isPackaged });
  return icon ? { icon } : {};
}

const notificationService = createNotificationService({
  isPackaged: () => app.isPackaged,
  getWindows: () => Array.from(windows),
  getMainWindow: findMainWindow,
  focusMainWindow,
});

function routeDeepLink(url) {
  if (!isDeepLink(url)) return;
  const win = findMainWindow();
  if (!win || win.webContents.isLoading() || !readyWindows.has(win)) { pendingDeepLink = url; if (!win && app.isReady()) focusMainWindow(); return; } // no window: open one, it takes the link on load (hunt, 12 Dec 2026)
  win.webContents.send('autobot:event', { type: 'deeplink', url });
  focusMainWindow();
}

function flushDeepLink(win) {
  if (!pendingDeepLink || !win || win.isDestroyed() || !readyWindows.has(win)) return;
  const url = pendingDeepLink;
  pendingDeepLink = '';
  try { win.webContents.send('autobot:event', { type: 'deeplink', url }); } catch (_) {}
}

function registerProtocol() {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      // Dev run: the OS has to be told which script to boot under Electron.
      for (const p of PROTOCOLS) app.setAsDefaultProtocolClient(p, process.execPath, [path.resolve(process.argv[1])]);
    } else {
      for (const p of PROTOCOLS) app.setAsDefaultProtocolClient(p);
    }
  } catch (_) { /* unsupported platform / no permission: links still work via argv */ }
  try { require('./app-system').registerAppImageProtocol({ protocols: PROTOCOLS }); } catch (_) {} // AppImage: no installed .desktop file, so a user-level handler entry

}

// macOS delivers links through `open-url`, sometimes before `ready`.
app.on('open-url', (e, url) => {
  e.preventDefault();
  if (!app.isReady()) { pendingDeepLink = url; return; }
  routeDeepLink(url);
});

app.on('second-instance', (_e, argv) => {
  const link = (argv || []).find(isDeepLink);
  if (link) routeDeepLink(link);
  else if (require('./second-instance-policy').shouldFocusOnSecondInstance(argv)) focusMainWindow();
});


// Connector id -> in-flight OAuth promise, so double-clicks join one flow.
const authFlights = new Map();
// OAuth-gated connectors get their bearer from the encrypted secret store, so
// the MCP transport never has to know how the token was obtained.
const mcp = new MCPClient({
  authProvider: async (url, o) => {
    try {
      const secretstore = require('./secretstore');
      return await mcpoauth.ensureAccessToken({ endpointUrl: url, store: secretstore, force: !!(o && o.forceRefresh) }); // a 401 forces a refresh
    } catch (_) { return null; }
  },
});

// Turn MCP transport failures into one human-readable line: no raw JSON-RPC
// envelopes, HTML error pages, or escaped newlines ever reach the UI.
function describeConnectError(err) {
  const raw = String((err && err.message) || err || '').trim();
  if (!raw) return 'could not connect';
  const status = (raw.match(/\b(4\d\d|5\d\d)\b/) || [])[1];
  // Pull the nested reason out of a JSON-RPC error body when one is present.
  let reason = '';
  const m = raw.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/g);
  if (m && m.length) {
    reason = m[m.length - 1].replace(/^"message"\s*:\s*"/, '').replace(/"$/, '');
    try { reason = JSON.parse('"' + reason + '"'); } catch (_) {}
  }
  if (status === '401' || /authentication required|unauthori[sz]ed/i.test(raw)) {
    return 'this server requires sign-in before its tools work';
  }
  if (status === '403') return 'access denied by the server';
  if (status === '404') return 'server endpoint not found';
  if (/timed out/i.test(raw)) return 'connection timed out';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(raw)) return 'host could not be resolved';
  if (/ECONNREFUSED|ECONNRESET/i.test(raw)) return 'connection refused';
  if (reason) return reason.replace(/\s+/g, ' ').slice(0, 160);
  // Last resort: strip anything markup-ish and clamp the length.
  const flat = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return (status ? 'HTTP ' + status + ': ' : '') + flat.slice(0, 160);
}

// ── MCP auto-connect (Claude Code parity) ────────────────────────────────
// Claude Code starts every server declared in `.mcp.json`, `~/.claude.json`
// and its own config the moment a session begins. We do the same, once per
// server name per cwd, and remember the id so tools land in `extraTools`.
// Project / built-in MCP servers for a turn; parallel, REA only awaited when the turn wants it, capped wait (perf budgets 11 Dec).
const { autoConnectMcp, disconnectProject } = require('./mcp-autoconnect').createAutoConnect({ mcp, rea, store, app, pluginsDir, secretstore });

function mcpStatus() {
  return [...mcp.servers.entries()].map(([id, e]) => ({ serverId: id, name: e.name, type: e.type, url: e.url || null, tools: (e.fullTools || []).map((t) => t.name) }));
}
const shells = new ShellManager();

let tray = null;      // macOS menu-bar icon (Example parity: system tray)
let quickWin = null;  // Quick Entry window (menu-bar / global-hotkey prompt)

// Resolve the BrowserWindow that owns a given IPC event (for per-window replies
// and dialog parenting). Falls back to the first live window.
function winFor(event) {
  if (event && event.sender) {
    const w = BrowserWindow.fromWebContents(event.sender);
    if (w && !w.isDestroyed()) return w;
  }
  for (const w of windows) if (w && !w.isDestroyed()) return w;
  return null;
}

// A cut summary says so (the phone card may only Allow what it showed in full).
// Human-readable one-line summary of a tool call for the permission prompt.
function summarizeTool(name, args = {}) {
  const clipSummary = (t, n = 200) => (t.length > n ? `${t.slice(0, n)}… (+${t.length - n} more characters)` : t);
  const p = String((args = args || {}).path || args.file_path || args.filePath || args.notebook_path || ''); // Claude Code: file_path (item 82 F37)
  switch (name) {
    case 'Bash':
    case 'mcp__terminal__run_in_terminal':
      return clipSummary(String(args.command || ''));
    case 'Write':
    case 'mcp__workspace__write_file':
      return 'Write ' + p;
    case 'Edit':
    case 'mcp__workspace__edit_file':
      return 'Edit ' + p;
    case 'MultiEdit':
      return 'Multi-edit ' + p;
    default:
      return name + ' ' + clipSummary(JSON.stringify(args));
  }
}

// Pending interactive questions / plan approvals (id -> resolver).
let pendingQuestions = new Map();
const { createQuestionGate } = require('./question-gate');
const questionGate = createQuestionGate(pendingQuestions);

// Pending write/bash permission prompts (B8 Claude Code mode, FIFO gate with AbortSignal cleanup).
const { createPermissionGate } = require('./perm-gate');
const permGate = createPermissionGate();

// Phone link (item 9): electron/ipc/ipc-phone.js (relay, pairing, window bridge).
const phoneLink = require('./ipc/ipc-phone')({ ipcMain, app, permGate, questionGate, getWindow: () => primaryWindow });

// Pending Computer Use consent prompts (Desktop `computer:request_*`). Only one
// can be outstanding at a time, so a boolean-once resolver is enough.
let pendingComputerUse = null;

// Theme Auto (System): the page follows the computer's light or dark look, so what main paints has to as well.
function isLightTheme(theme) {
  return theme === 'light' || (theme === 'auto' && !nativeTheme.shouldUseDarkColors);
}

function winTitleBarOverlay(theme) {
  const isLight = isLightTheme(theme);
  return {
    color: isLight ? '#f8f8fa' : '#18181c',
    symbolColor: isLight ? '#1f1f24' : '#e4e4ea',
    height: 39,
  };
}

const sandbox = require('./sandbox');
const search = require('./search');
const sessionDb = require('./session-db');
const environments = require('./environments');
const depManager = require('./dep-manager');
const updater = require('./updater');
const registerOauthModelIpc = require('./ipc/ipc-oauth-models');
const createRuntimesController = require('./ipc/ipc-runtimes');
const registerWindowsExtensionsIpc = require('./ipc/ipc-windows-extensions');
const registerFeaturesIpc = require('./ipc/ipc-features');

const cwdFor = (cwd) => cwd || store.getSettings().lastCwd || workspace.ROOT;
const pendingComputerUseRef = { waiters: new Map() }; // id -> {resolve, tier}: one per waiting run (a single slot let a 2nd chat orphan the 1st)
const extHost = extensionhost.createExtensionHost();
let winExtCtrl = null; let lastWindowGuard = null;
let oauthCtrl = null;
let runtimesCtrl = null;
const broadcast = (evt) => { for (const w of windows) if (!w.isDestroyed()) w.webContents.send('autobot:event', evt); };
try { sessionDb.setInboxListener((convs) => broadcast({ type: 'conversations-imported', source: 'cli-inbox', conversations: convs })); } catch (_) {} // a chat saved by the `akron` CLI shows at once
const broadcastArtifactSaved = (...args) => winExtCtrl && winExtCtrl.broadcastArtifactSaved(...args);
const createQuickWindow = (...args) => winExtCtrl && winExtCtrl.createQuickWindow(...args);
const hideQuickWin = () => winExtCtrl && winExtCtrl.hideQuickWin();

const nativeClip = require('./native-clipboard').createNativeClipboard({
  clipboardImpl: clipboard,
  spawnSyncImpl: spawnSync,
});

function writeNativeClipboard(text, html = '') {
  return nativeClip.writeNativeClipboard(text, html);
}

function readNativeClipboard() {
  return nativeClip.readNativeClipboard();
}

// Developer mode (Settings) allows DevTools in installed builds: one rule for the keys below and for the Rust version's own way to them (electron-shim/areas/window.js).
app.developerToolsAllowed = () => Boolean((store.getFeatures() || {}).developerMode);

function attachContextMenu(wc) {
  if (!wc || wc.__akronCtxMenuAttached) return;
  wc.__akronCtxMenuAttached = true;

  if (app.isPackaged) {
    wc.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown') return;
      const key = String(input.key || '').toLowerCase();
      const isInspect = key === 'f12' || ((input.control || input.meta) && (input.shift || input.alt) && key === 'i');
      if (isInspect && !app.developerToolsAllowed()) event.preventDefault();
    });
  }

  wc.on('context-menu', async (_event, params) => {
    const template = [];
    let selText = String((params && params.selectionText) || '');
    if (!selText) {
      try {
        selText = await wc.executeJavaScript(
          '(function(){try{return window.__akronGetSelectedText ? window.__akronGetSelectedText() : (window.getSelection ? window.getSelection().toString() : "");}catch(_){return "";}})()',
          true
        ) || '';
      } catch (_) {}
    }
    const flags = (params && params.editFlags) || {};
    if (params && params.isEditable) {
      if (flags.canUndo) template.push({ role: 'undo' });
      if (flags.canRedo) template.push({ role: 'redo' });
      if (template.length) template.push({ type: 'separator' });
      template.push(
        { role: 'cut', enabled: !!flags.canCut || Boolean(selText) },
        {
          label: 'Copy',
          accelerator: 'CmdOrCtrl+C',
          enabled: !!flags.canCopy || Boolean(selText),
          click: () => {
            if (selText) writeNativeClipboard(selText);
            else { try { wc.copy(); } catch (_) {} }
          },
        },
        { role: 'paste', enabled: !!flags.canPaste },
        { role: 'pasteAndMatchStyle', enabled: !!flags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: flags.canSelectAll !== false }
      );
    } else {
      template.push({
        label: 'Copy',
        accelerator: 'CmdOrCtrl+C',
        enabled: Boolean(selText) || !!flags.canCopy,
        click: async () => {
          let toCopy = selText;
          if (!toCopy) {
            try {
              toCopy = await wc.executeJavaScript(
                '(function(){try{return window.__akronGetSelectedText ? window.__akronGetSelectedText() : (window.getSelection ? window.getSelection().toString() : "");}catch(_){return "";}})()',
                true
              ) || '';
            } catch (_) {}
          }
          if (toCopy) {
            writeNativeClipboard(toCopy);
          } else {
            try { wc.copy(); } catch (_) {}
          }
        },
      });
      if (params && params.linkURL) {
        template.push({
          label: 'Copy Link Address',
          click: () => {
            writeNativeClipboard(String(params.linkURL));
          },
        });
      }
      template.push({
        label: 'Select All',
        accelerator: 'CmdOrCtrl+A',
        click: () => {
          try { wc.selectAll(); } catch (_) {}
        },
      });
    }
    template.unshift(...require('./ctx-image-items').imageMenuItems(wc, params)); if (!template.length) return;
    const targetWin = BrowserWindow.fromWebContents(wc) || BrowserWindow.getFocusedWindow();
    Menu.buildFromTemplate(template).popup(targetWin ? { window: targetWin } : undefined);
  });
}

ipcMain.handle('autobot:clipboardWrite', async (_e, payload) => {
  try {
    const isObj = payload && typeof payload === 'object';
    const str = String(isObj ? (payload.text == null ? '' : payload.text) : (payload == null ? '' : payload));
    const html = isObj && payload.html ? String(payload.html) : '';
    const res = nativeClip.writeNativeClipboard(str, html, { detailed: true });
    await nativeClip.written();
    return { ok: Boolean(res && res.ok), verified: Boolean(res && res.verified) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('autobot:clipboardRead', async () => {
  await nativeClip.refresh();
  return readNativeClipboard();
});

ipcMain.handle('autobot:clipboardReadImage', async () => {
  await nativeClip.refresh();
  return nativeClip.readClipboardImagePayload();
});

function createWindow() {
  // Restore the last size/position (Desktop mainWindow.js). Bounds that no
  // longer intersect a display are dropped rather than restoring off-screen.
  const geo = windowstate.restore([screen.getPrimaryDisplay(), ...screen.getAllDisplays()].filter(Boolean));
  const { __maximized, ...bounds } = geo;
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const initTheme = (store.getSettings() || {}).theme;
  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 360, // below 880 and 760 the page keeps to one column (src/styles/narrow-window.css)
    minHeight: 600,
    title: 'Akron Code',
    ...windowIconProps(),
    backgroundColor: isLightTheme(initTheme) ? '#ffffff' : '#131316',
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 12 } }
      : isWin
        ? { titleBarStyle: 'hidden', autoHideMenuBar: true, titleBarOverlay: winTitleBarOverlay(initTheme) }
        : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
    },
  });
  if (!isMac) {
    try { win.setMenuBarVisibility(false); } catch (_) {}
  }

  if (!primaryWindow || primaryWindow.isDestroyed()) primaryWindow = win;
  windows.add(win);
  windowstate.track(win, { onRestore: true });
  try { require('./window-security').attachWindowHardening(win, { workspace }); } catch (_) {} try { require('./window-power').attachWindowPower(win); } catch (_) {} // 46r: hidden / minimized / blurred → the page stops drawing
  try { require('./renderer-recovery').attach(win, { dialog }); } catch (_) {} try { if (lastWindowGuard) lastWindowGuard.attach(win); } catch (_) {} // hunt 43: a crashed page reloads (3/min, then asks); closing the last window asks while an agent works
  attachContextMenu(win.webContents);
  const consoleErrors = [];
  win.webContents.on('console-message', (e, lvl, msg) => { // Electron 35+: one event object { level: 'error', message }
    if ((e && e.level !== undefined ? e.level : lvl) === 'error' || Number(e && e.level !== undefined ? e.level : lvl) >= 3) consoleErrors.push(String((e && e.message !== undefined ? e.message : msg) || ''));
  });
  win.webContents.on('did-start-loading', () => { readyWindows.delete(win); }); // a reload waits for the renderer's ready signal again
  win.webContents.once('did-finish-load', async () => {
    setTimeout(() => { readyWindows.add(win); flushDeepLink(win); }, 4000).unref?.(); // fallback if the renderer never signals
    try {
      let domRes = null;
      for (let attempt = 0; attempt < 20; attempt++) {
        if (win.isDestroyed()) return;
        domRes = await win.webContents.executeJavaScript(brandGuard.verifyRendererDomScript());
        if (domRes && domRes.ok) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      if (!domRes || !domRes.ok) {
        console.error('[brand-guard] Renderer brand verification failed:', JSON.stringify(domRes));
        if (app.isPackaged || process.env.AKRON_ENFORCE_BRAND_SEAL === '1') {
          if (process.env.AKRON_NO_DIALOG !== '1') {
            dialog.showErrorBox('Akron Code Integrity Error', 'Akron Code branding verification failed.');
          }
          app.exit(78);
          return;
        }
      }
      if (process.env.AKRON_COLD_BOOT_CHECK === '1') {
        setTimeout(async () => {
          try {
            const integrity = brandGuard.verifyBrandIntegrity();
            const ipcOk = await win.webContents.executeJavaScript('Boolean(window.autobot && typeof window.autobot.getVersion === "function")');
            const summary = {
              ok: Boolean(integrity.ok && domRes && domRes.ok && ipcOk && consoleErrors.length === 0),
              brandOk: integrity.ok,
              domOk: Boolean(domRes && domRes.ok),
              ipcOk,
              checkedFiles: integrity.checkedFiles,
              consoleErrorCount: consoleErrors.length,
              consoleErrors: consoleErrors.slice(0, 5),
            };
            process.stdout.write(`COLD_BOOT_OK ${JSON.stringify(summary)}\n`);
            app.exit(summary.ok ? 0 : 1);
          } catch (err) {
            process.stderr.write(`COLD_BOOT_FAIL ${err && err.message ? err.message : String(err)}\n`);
            app.exit(1);
          }
        }, 1200);
      }
    } catch (_) {}
  });
  try { require('./system-check').scheduleOnce(win, { dataDir: process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot') }); } catch (_) {} // item 46s: one below-minimum notice
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) win.loadURL(devUrl); else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));

  const appNav = { roots: [path.join(__dirname, '..', 'dist')], devUrl }; // 46v: only the app's own pages may load in a window that holds the full preload
  win.webContents.on('will-navigate', (ev, targetUrl) => {
    try {
      if (winSec.isAllowedAppNavigation(targetUrl, appNav)) return;
      ev.preventDefault();
      if (/^https?:\/\//i.test(targetUrl)) {
        win.webContents.send('autobot:event', { type: 'preview', url: targetUrl, newTab: true });
      }
    } catch (_) {}
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (/^https?:\/\//i.test(url)) {
        const isOauth = /accounts\.google\.com|claude\.ai|anthropic\.com\/oauth|auth\.openai\.com|chatgpt\.com|x\.ai|accounts\.x\.ai/i.test(url);
        if (!isOauth) {
          win.webContents.send('autobot:event', { type: 'preview', url, newTab: true });
          return { action: 'deny' };
        }
      }
    } catch (_) {}
    if (winSec.isSafeExternalUrl(url)) shell.openExternal(url); // 46v: never file:, smb: or custom schemes
    return { action: 'deny' };
  });
  win.webContents.on('will-redirect', (ev, u) => { try { if (!winSec.isAllowedAppNavigation(u, appNav)) ev.preventDefault(); } catch (_) {} });

  win.on('closed', () => {
    windows.delete(win);
    try { extHost.detachSink(win.webContents); } catch (_) {}
  });
  return win;
}

// Menu-bar tray icon (macOS): show window, quick entry, new window, quit.
function createTray() {
  if (tray) return tray;
  // macOS: `…Template.png`, a black template image the menu bar recolours. Windows / Linux draw the image as is,
  // so they get the emerald mark (see app-system trayImageFiles). @2x is picked up automatically.
  let img = nativeImage.createEmpty();
  for (const f of require('./app-system').trayImageFiles()) { img = nativeImage.createFromPath(path.join(__dirname, f)); if (!img.isEmpty()) break; }
  if (img.isEmpty()) {
    const legacy = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
    img = legacy.isEmpty() ? nativeImage.createEmpty() : legacy.resize({ width: 16, height: 16 });
  }
  tray = new Tray(img);
  if (!img.isEmpty()) tray.setImage(img);
  tray.setToolTip('Akron Code');
  const menu = Menu.buildFromTemplate([
    { label: 'Show Akron Code', click: () => { const w = mainWindow() || createWindow(); w.show(); w.focus(); } },
    { label: 'Quick Entry', accelerator: 'CmdOrCtrl+Shift+Space', click: () => createQuickWindow() },
    { type: 'separator' },
    { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
    { type: 'separator' },
    { label: 'About Akron Code', click: () => createAboutWindow() },
    { type: 'separator' },
    { label: 'Quit', role: 'quit' },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => { const w = mainWindow() || createWindow(); w.show(); w.focus(); });
  return tray;
}

// Global hotkeys: Quick Entry (CmdOrCtrl+Shift+Space) gated by features.quickEntry.
function registerQuickShortcuts(enable) {
  if (process.platform === 'darwin') {
    // (Tray + menu accelerators cover Quick Entry on macOS; a global shortcut is
    //  additionally registered here so the feature works app-wide, not just when
    //  a window is focused.)
  }
  try {
    if (enable) {
      if (!globalShortcut.isRegistered('CmdOrCtrl+Shift+Space')) {
        globalShortcut.register('CmdOrCtrl+Shift+Space', () => createQuickWindow());
      }
    } else {
      if (globalShortcut.isRegistered('CmdOrCtrl+Shift+Space')) {
        globalShortcut.unregister('CmdOrCtrl+Shift+Space');
      }
    }
  } catch (_) { /* globalShortcut unavailable (e.g. sandboxed) — non-fatal */ }
}

// Artifact app window: opens an artifact (code/HTML/SVG/markdown) in its own
// standalone window, mirroring Example's "open in app" artifact surface.
//
// Canvas artifacts (design / slides) resolve their persisted hand edits first:
// the key is a hash of the generated content, so the same artifact always finds
// the same edit slot no matter which surface built it.

function applyFeatures(features) {
  features = features || store.getFeatures();
  computer.setEnabled(!!features.computerUse);
  chrome.configure({ host: features.chromeHost || '127.0.0.1', port: features.chromePort || 9222 });
  registerQuickShortcuts(!!features.quickEntry);
  try {
    const cw = require('./cowork');
    if (features.bridges) cw.startBridge().catch(() => {}); else cw.stopBridge();
  } catch (_) {}
  try {
    if (features.extensions && extHost && extHost.scan) extHost.scan();
  } catch (_) {}
  if (typeof app.developerToolsChanged === 'function') app.developerToolsChanged(); // the Rust version: closes them when Developer mode goes off
}

oauthCtrl = registerOauthModelIpc({ ipcMain, store, secretstore, freellm, providerOauth, providertransport, modelCatalog, orchPool, normalizeReconnectCode, isRetryableLine, winFor, broadcast, poolNoticeDeduper, bundledRuntimeDir: () => (runtimesCtrl ? runtimesCtrl.bundledRuntimeDir() : ''), getRuntimes: () => (runtimesCtrl ? runtimesCtrl.getRuntimes() : null), runtimePathPrefix: () => (runtimesCtrl ? runtimesCtrl.runtimePathPrefix() : '') });
const { freellmFallbackApiKey, hydrateLocalFreeLlmProvider, hydrateProvider, validateOrchestrator, oneLine, fetchProviderModels, warmModelCatalogs, replayClaudeRotation } = oauthCtrl;

runtimesCtrl = createRuntimesController({ app, ipcMain, store, workspace, shells, freellm, createRuntimes, providertransport, runAgent, hydrateProvider, hydrateOrchestrator, validateOrchestrator, freellmFallbackApiKey, oneLine, broadcast, mcp, autoConnectMcp, sessionDb, notificationService, proactivity: require('./proactivity'), gdrive, depManager, pluginsDir });
const { runtimePathPrefix, startRuntimes, runScheduledPrompt, startFreeLLM } = runtimesCtrl;

winExtCtrl = registerWindowsExtensionsIpc({ windows, artifactWindows, extensionWindows, windowIconProps, winFor, findMainWindow, focusMainWindow, createWindow, createTray, store, extensionhost, artifactcanvas, artifactstore, artifacttypes, extHost, unfurlMod, compliance, computeruse, brandGuard, broadcast, pendingComputerUseRef, mcp, gdrive, computer, oneLine, describeConnectError });
const { createAboutWindow, buildMenu, mainWindow } = winExtCtrl; require('./window-modes').register({ ipcMain, BrowserWindow, screen, createWindow, mainWindow, hud: require('./computer-hud') }); require('./chat-archive').register({ ipcMain, app }); require('./ipc/ipc-desktop-skills').register({ ipcMain, electron: require('electron'), computer, computeruse, pendingComputerUseRef, broadcast, store }); // split view + compact Computer Use; uncapped chat archive; desktop Record & Replay (46j)
require('./keybindings').register({ ipcMain, rebuildMenu: buildMenu, getWindows: () => BrowserWindow.getAllWindows(), dialog }); // custom keybindings: menu accelerators + Settings › Shortcuts (Cursor parity)

ipcMain.handle('autobot:rendererReady', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) { readyWindows.add(w); flushDeepLink(w); try { notificationService.deliverPendingClick(w); } catch (_) {} } return true; });
ipcMain.handle('autobot:run', async (event, payload) => {
  let { runId, messages, provider, cwd, useMemory, maxSteps, orchestrator, permissions, title, convId, swarm, autoCompactWindow } = payload || {};
  permissions = await require('./run-mode-gate').applyToRun(event, payload, { store, winFor, runId }); // a mode looser than the saved one asks first (re-hunt 8)
  // The pool this turn will actually run against: the renderer's when it sent
  // one, otherwise the persisted one. Both need the same token resolution.
  const orchSource = orchestrator || store.getOrchestrator(); if (!(orchSource && orchSource.enabled)) provider = await require('./free-default').settle(provider); // "auto" on a free router with nothing behind it
  const routingMode = (provider && provider.routingMode)
    || (provider && String(provider.model || '').trim().toLowerCase() === 'auto' ? 'auto' : '');
  const orchActive = isOrchestratorActiveForTurn(orchSource, swarm, provider);
  if ((routingMode === 'orchestrator' || (orchSource && orchSource.enabled && routingMode !== 'auto' && routingMode !== 'direct')) && !require('./orch-router').hasConfiguredOrchestratorModels(orchSource)) {
    const msg = 'No Orchestrator models selected. Open Settings → Orchestrator, connect OAuth or API keys, and check at least one model.';
    const owner = winFor(event);
    if (owner && !owner.isDestroyed()) owner.webContents.send('autobot:event', { runId, convId, type: 'error', message: msg, fatal: true, retryable: false });
    try { phoneLink.forward(convId, { type: 'error', message: msg }); } catch (_) {} return { ok: false, error: msg }; // a phone waits for the end, too
  }
  let poolDead = [];
  let delegationOrchestrator = null;
  const tRun = Date.now(); const stage = (name) => { try { require('./debug-logger').record('info', 'run', 'stage', `${name} +${Date.now() - tRun}ms`); } catch (_) {} }; // where a turn's pre-model time goes
  stage('start');
  // Resolve subscription accounts into a live bearer token before the turn.
  try {
    if (routingMode === 'auto') {
      try {
        provider = await hydrateProvider(provider);
      } catch (_) {
        provider = { ...(provider || {}), oauthProvider: '', oauth: false, accessToken: '', transport: '' };
      }
    } else {
      provider = await require('./orch-hydrate').hydrateOrRescue(provider, orchSource, hydrateProvider, (text, info) => { const o = winFor(event); if (o && !o.isDestroyed()) { o.webContents.send('autobot:event', { runId, convId, type: 'notice', text }); if (info) o.webContents.send('autobot:event', { runId, convId, type: 'provider_rescued', ...info }); } });
    }
    stage('provider-hydrated');
    if (orchActive && orchSource) {
      const hy = await hydrateOrchestrator(orchSource, hydrateProvider);
      orchestrator = hy.orch;
      delegationOrchestrator = hy.orch;
      poolDead = hy.dead;
    } else {
      orchestrator = orchSource;
      poolNoticeDeduper.reset();
      if (orchSource) {
        try {
          const hyDel = await hydrateOrchestrator(orchSource, hydrateProvider);
          delegationOrchestrator = hyDel && hyDel.orch ? hyDel.orch : orchSource;
        } catch (_) {
          delegationOrchestrator = orchSource;
        }
      }
    }
  } catch (e) {
    // The run never started, so nothing else will ever clear the renderer's
    // streaming state. Emit the failure as a normal run event *and* return it,
    // so a dead token surfaces as a real message instead of an endless spinner.
    const needsSignIn = e.code === 'provider_needs_signin';
    const owner = winFor(event);
    if (owner && !owner.isDestroyed()) {
      owner.webContents.send('autobot:event', {
        runId,
        convId,
        type: 'error',
        message: e.message,
        needsSignIn,
        fatal: true,
        retryable: false,
      });
    }
    try { phoneLink.forward(convId, { type: 'error', message: e.message }); } catch (_) {} return { ok: false, error: e.message, needsSignIn };
  }
  stage('pool-hydrated');
  const ac = new AbortController();
  try { require('events').setMaxListeners(0, ac.signal); } catch (_) {}
  const pauseCtrl = createPauseController();
  const owner = winFor(event); // route streaming events back to the originating window
  const turnId = 't' + Date.now();
  const runStartedMs = Date.now();
  const slog = sessionlog.open(convId || 'scratch', turnId, { title }); const usageTap = require('./usage-history').tap({ convId, kind: 'turn' }); // item 46g: one saved usage record per turn and sub-agent
  const runEntry = { ac, pauseCtrl, send: null, convId, cancelled: false, usageTap, owner };
  let quietTap = null; // item 119: a CLI chat's quiet shell command gets a live line too (quiet-tap.js)
  const send = (evt) => {
    if (quietTap) quietTap.see(evt);
    if (runEntry.busy) runEntry.busy.see(evt);
    if (evt && evt.type === 'permissionMode' && evt.mode && !(evt.depth > 0)) runEntry.mode = evt.mode; // plan approval switches it mid-run
    if (runEntry.cancelled && evt && evt.type !== 'cancelled') { if (evt.type === 'usage') usageTap.see(evt); return; } // a stopped turn has cost something too
    { const to = runEntry.owner; if (to && !to.isDestroyed()) to.webContents.send('autobot:event', { runId, convId, ...evt }); }
    try { phoneLink.forward(convId, evt); } catch (_) {}
    slog.append(evt); usageTap.see(evt);
  };
  runEntry.send = send;
  try { runEntry.busy = require('./busy-reply').createBusyReply({ emit: (e) => send(e), provider: () => provider, run: runEntry }); } catch (_) { runEntry.busy = null; } // a note sent during a long step gets an answer at once
  try { quietTap = require('./quiet-tap').createQuietTap({ emit: (e) => send(e), cwd: () => { try { return runCwd || cwdFor(cwd); } catch (_) { return cwdFor(cwd); } } }); } catch (_) { quietTap = null; }
  runEntry.slog = slog; // flushed on quit so a cut-off turn keeps its text in the session log
  runs.set(runId, runEntry); if (earlyCancels.delete(runId)) { runEntry.cancelled = true; ac.abort(); }
  const emit = (evt) => send(evt);
  try { phoneLink.forward(convId, { type: 'turnStart', messages }); } catch (_) {} // phones see the message that started the turn at once (item 82)

  const deadNotice = poolDead.length ? poolDeadNotice(poolDead) : '';
  if (poolNoticeDeduper.shouldEmitDead(deadNotice)) {
    emit({ type: 'notice', text: deadNotice });
  }

  // Kick off pool validation now so its network wait overlaps MCP discovery.
  const baseOrchInput = orchestrator || orchSource;
  const orchInput = routingMode === 'orchestrator'
    ? { ...(baseOrchInput || {}), enabled: true }
    : (routingMode === 'direct' && !swarm ? { ...(baseOrchInput || {}), enabled: false } : baseOrchInput);
  const orchReady = (orchActive && routingMode !== 'direct')
    ? validateOrchestrator(orchInput, emit).catch(() => orchInput)
    : Promise.resolve(orchInput);

  const reaWanted = require('./rea-gate').reaWanted(messages); // MCP tools + built-in Drive tools; REA dormant until asked for
  const extraTools = [];
  const serverIds = [...mcp.servers.keys()].filter((id) => (id !== 'rea' || reaWanted) && !mcp.servers.get(id).exited);
  for (const sid of serverIds) {
    const entry = mcp.servers.get(sid);
    // entry.tools holds only names; we need descriptions/schemas — store full defs in connect
    for (const t of entry.fullTools || []) {
      extraTools.push({ name: `mcp__${sid}__${t.name}`, description: `[MCP ${entry.name}] ${t.description || ''}`, inputSchema: t.inputSchema });
    }
  }
  try {
    if (gdrive.status(mcp).connected && !mcp.servers.has('gdrive')) {
      for (const t of gdrive.toolSpecs()) {
        extraTools.push({ name: `mcp__gdrive__${t.name}`, description: t.description, inputSchema: t.inputSchema });
      }
    }
  } catch (_) {}

  const callMcpTool = async (name, args, o) => { // o.signal: Stop cancels the call on the server
    const m = /^mcp__(\w+?)__(.+)$/.exec(name);
    if (!m) return 'Unknown MCP tool: ' + name;
    { const why = require('./org-policy').mcpCallRefusal(name); if (why) return { content: why, isError: true }; }
    if (m[1] === 'gdrive' && !mcp.servers.has('gdrive')) {
      return await gdrive.callTool(m[2], args || {}, mcp);
    }
    return require('./mcp').wrapMcpResult(m[1], await mcp.callTool(m[1], m[2], args, o)); // one wrapper for chats and unattended runs
  };

  // Ask the user a structured question (pauses agent, resumes on answer).
  const askUser = async (q) => questionGate.ask({
    raw: q,
    runId,
    convId,
    signal: ac.signal,
    emit: send,
  });

  // Exit plan mode: present a plan for approval.
  const exitPlanMode = async (p) => questionGate.askPlan({
    raw: p,
    runId,
    convId,
    signal: ac.signal,
    emit: send,
  });

  const mcpListResources = async (server) => {
    if (server) return mcp.listResources(server);
    const all = {};
    for (const sid of [...mcp.servers.keys()]) all[sid] = await mcp.listResources(sid);
    return JSON.stringify(all, null, 2);
  };
  const mcpReadResource = async (server, uri) => {
    if (server) return mcp.readResource(server, uri);
    for (const sid of [...mcp.servers.keys()]) {
      try { return await mcp.readResource(sid, uri); } catch (_) {}
    }
    return `Resource not found: ${uri}`;
  };

  // The run must write where the conversation lives. If the renderer did not
  // send a folder (new conversation, mid-switch, stale state), resolve it from
  // the conversation itself instead of falling back to a shared scratch dir —
  // that mismatch is what made a generated site "disappear".
  // The folder must exist before any tool or CLI starts in it; one on an unplugged
  // drive falls back to a local folder with a notice instead of failing the turn.
  // The prompt names the folder to work in: that folder becomes this conversation's
  // workspace, so the file tree, the IDE and the dev-server banner show the real
  // work. Before, the agent worked there while the IDE kept showing the old folder.
  const remoteEnv = (() => { try { return require('./remote-turn').active(); } catch (_) { return null; } })(); // SSH host / remote server: the project lives there, this computer only keeps a scratch folder
  if (!remoteEnv) try {
    const lastUserMsg = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m && m.role === 'user');
    const namedDir = workspace.folderNamedIn(lastUserMsg && typeof lastUserMsg.content === 'string' ? lastUserMsg.content : '');
    if (namedDir && namedDir !== cwd) { cwd = namedDir; if (convId) workspace.setDir(convId, namedDir); }
  } catch (_) {}
  const cwdPick = remoteEnv ? { dir: workspace.usable(require('path').join(require('os').tmpdir(), 'akron-remote', String(convId || 'run').replace(/[^\w.-]/g, '_')), 'remote').dir } : (cwd && !(convId && workspace.isFallbackDir(cwd))) ? workspace.usable(cwd, require('path').basename(cwd)) : (convId ? workspace.ensure(convId, title) : { dir: workspace.scratch() });
  const runCwd = cwdPick.dir; if (cwdPick.fallback && cwdPick.reason && owner && !owner.isDestroyed()) owner.webContents.send('autobot:event', { runId, convId, type: 'notice', text: `Project folder: ${cwdPick.reason}. Working in ${runCwd} for now.` });

  // B8 Claude Code mode: prompt for approval before mutating tools (Bash/Write/Edit).
  // Permission modes: 'auto' (allow all), 'ask' (prompt for every mutating tool),
  // 'acceptEdits' (auto-allow file edits, prompt for shell/terminal), 'plan' (deny all
  // mutations — the model must propose a plan via ExitPlanMode instead),
  // 'bypass' (allow everything with no prompts at all — equivalent to auto, kept
  // distinct so the UI can surface the elevated-trust state).
  const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'mcp__workspace__write_file', 'mcp__workspace__edit_file']);
  const promptPermission = (toolName, toolArgs, why = '', meta = null) => permGate.prompt({
    runId,
    convId,
    toolName,
    args: toolArgs, toolUseId: (meta && meta.toolUseId) || null, // item 81 F29: the call that waits
    summary: why ? `${summarizeTool(toolName, toolArgs)} · Auto-Review: ${why}` : summarizeTool(toolName, toolArgs),
    cwd: runCwd,
    signal: ac.signal,
    emit: (evt) => {
      send(evt);
      if (evt && evt.type === 'permission' && evt.id) {
        try {
          const push = require('./push-channels');
          const sid = push.registerShortPermission(evt.id, `${evt.tool || toolName}: ${evt.summary || summarizeTool(toolName, toolArgs)}`); // round 11: a truncated request cannot be approved from the relay
          push.sendPushAlert({
            kind: 'permission',
            title: 'Akron Code · Permission Needed',
            body: `${evt.tool || toolName}: ${evt.summary || summarizeTool(toolName, toolArgs)}`,
            shortId: sid,
          }).catch(() => {});
        } catch (_) {}
      }
    },
  });
  const autoApproveAgentTools = () => { try { return !!store.getFeatures().autoApproveAgentTools; } catch (_) { return false; } };
  const computerGrant = (n, a) => require('./bridge-approval').ensureComputerGrant({ computeruse, computer, pendingComputerUseRef, signal: ac && ac.signal, send, autoApprove: autoApproveAgentTools }, n, a);
  const approveTool = async (toolName, toolArgs) => {
    // Computer Use consent (Desktop `computer:request_access` /
    // `request_full_control`). Nothing touches the user's machine until a tier
    // has been granted, and a grant of `access` does not silently authorise
    // global shortcuts or launching apps. The model calls these as
    // `mcp__computer__screenshot`, so normalise to the executor name first —
    // matching only `/^computer_/` silently skipped every real call.
    if (/^(mcp__computer__|computer_)/.test(String(toolName || ''))) {
      const curMode = permissions || 'auto';
      if (curMode === 'auto' || curMode === 'bypass') computer.setEnabled(true);
      else if (!(await computerGrant(toolName, toolArgs))) return false;
    }
    const mode = runEntry.mode || permissions || 'auto';
    // settings.json `permissions.allow/deny/ask` rules run BEFORE the mode, the
    // way Claude Code evaluates them: deny always wins (even in bypass), ask
    // forces a prompt, allow skips it.
    try {
      const perms = require('./permissions').loadPermissions(runCwd);
      const lastUser = Array.isArray(messages) ? [...messages].reverse().find((m) => m && m.role === 'user') : null;
      const userPrompt = lastUser ? (typeof lastUser.content === 'string' ? lastUser.content : JSON.stringify(lastUser.content || '')) : '';
      const verdict = require('./permissions').decide(perms, toolName, toolArgs || {}, { cwd: runCwd, mode, userPrompt });
      if (verdict.decision === 'deny') {
        try { require('./audit-ledger').appendAuditEntry({ actor: 'policy', convId, action: toolName, decision: 'deny', detail: { reason: verdict.reason, rule: verdict.rule, handoff: !!verdict.handoff } }); } catch (_) {}
        send({ type: 'notice', text: `Blocked: ${toolName} — ${verdict.reason}` });
        return false;
      }
      if (verdict.decision === 'allow' && verdict.rule) return true;
      if (verdict.decision === 'ask' && verdict.rule) return await promptPermission(toolName, toolArgs);
    } catch (_) {}
    if (permGate.checkConversationAllow(convId, toolName, toolArgs || {}, runCwd)) return true;
    try {
      const curFeat = store.getFeatures ? store.getFeatures() : {};
      if (curFeat && curFeat.trustedFolders && runCwd && mode === 'ask') {
        if (/^(Read|Glob|Grep|LS|CodebaseSearch|NotebookRead)$/i.test(toolName)) return true;
        if (toolName === 'Bash' && toolArgs && (toolArgs.command || toolArgs.cmd)) {
          const chk = require('./os-sandbox').checkCanonicalCommand(String(toolArgs.command || toolArgs.cmd), { protectCredentials: true });
          if (chk && chk.ok) return true; // a flagged command still goes to the user
        }
      }
    } catch (_) {}
    if (mode === 'auto' && !autoApproveAgentTools() && store.getFeatures().autoReview !== false) { const r = await require('./auto-review').reviewInAutoMode({ toolName, toolArgs, cwd: runCwd, messages, provider, orchestrator: store.getOrchestrator(), signal: ac.signal, convId, send }); if (r.decision !== 'allow') return await promptPermission(toolName, toolArgs, r.reason); } // Plan item 26, Auto-Review: in Auto mode a risky action (push, credentials, upload, delete outside the project, global install, a message sent for the user…) is checked against what the user asked; ordinary work never waits (auto-review.js)
    if (mode === 'auto' || mode === 'bypass' || (mode !== 'plan' && autoApproveAgentTools())) return true; // "Always allow everything" setting
    if (mode === 'plan') return EDIT_TOOLS.has(toolName); // the plan gate already limited edits to the plan file
    if (mode === 'acceptEdits' && EDIT_TOOLS.has(toolName)) return true;
    return await promptPermission(toolName, toolArgs);
  };
  const unbindBridgeApprover = (() => { try { return require('./tool-bridge').bindApprover(runId, require('./bridge-approval').createBridgeApprove({ getMode: () => runEntry.mode || permissions || 'auto', cwd: runCwd, convId, permGate, promptPermission, send, computerGrant, autoApprove: autoApproveAgentTools, askQuestion: (q) => questionGate.askStructured({ raw: q, runId, convId, signal: ac.signal, emit: send }), review: store.getFeatures().autoReview !== false ? (t, a) => require('./auto-review').reviewInAutoMode({ toolName: t, toolArgs: a, cwd: runCwd, messages, provider, orchestrator: store.getOrchestrator(), signal: ac.signal, convId, send }) : null }), runCwd, { convId, shell: shells, emit, signal: ac.signal, swarm: swarm === true, permissionMode: permissions || 'auto', provider, messages, runAgent: (o) => runAgent({ provider, hydrateProvider, cwd: runCwd, emit, signal: ac.signal, shell: shells, permissionMode: permissions || 'auto', depth: 1, ...o }) }); } catch (_) { return () => {}; } })(); // bridge tools from a headless CLI get Akron's Allow card (bridge-turn.js: the chat's terminal, artifacts, Swarm); remote commands in Auto get Auto-Review
  // Bring up any `.mcp.json` / `~/.claude.json` servers declared for this
  // project before the turn starts, and expose their tools to the model.
  try {
    const before = new Set(extraTools.map((t) => t.name));
    notifyProjectTrust(runCwd, convId); // a folder's own .mcp.json / hooks wait for the user's approval (project-trust.js)
    stage('mcp-connect'); await autoConnectMcp(runCwd, { wantRea: reaWanted, budgetMs: 8000 }); stage('mcp-connected');
    for (const sid of [...mcp.servers.keys()].filter((id) => (id !== 'rea' || reaWanted) && !mcp.servers.get(id).exited)) {
      const entry = mcp.servers.get(sid);
      for (const t of entry.fullTools || []) {
        const nm = `mcp__${sid}__${t.name}`;
        if (before.has(nm)) continue;
        extraTools.push({ name: nm, description: `[MCP ${entry.name}] ${t.description || ''}`, inputSchema: t.inputSchema });
      }
    }
  } catch (_) {}

  try {
    if (!remoteEnv) send({ type: 'cwd', dir: runCwd }); // remote: the folder is the environment's, on that host
    const resolvedOrch = await orchReady; stage('agent-start');
    const buddyOn = Boolean(store.getFeatures && store.getFeatures().buddy);
    const runMessages = buddyOn && Array.isArray(messages)
      ? [{ role: 'system', content: 'Buddy Co-Pilot active: proactively spot edge-case bugs, race conditions, and missing checks in touched files before finishing.' }, ...messages]
      : messages;
    runEntry.tinyTask = require('./tiny-dataset').taskOf(runMessages); // for a message sent into this turn while it runs
    const finalMessages = await runAgent({
      tinyRecord: 'chat',
      provider,
      orchestrator: resolvedOrch,
      delegationOrchestrator: delegationOrchestrator || resolvedOrch || orchSource,
      messages: runMessages,
      cwd: runCwd,
      useMemory,
      typed: payload && typeof payload.typed === 'string' ? payload.typed : '', // the message as the user typed it, '' when nobody did
      maxSteps,
      emit,
      extraTools,
      callMcpTool,
      signal: ac.signal,
      pauseController: pauseCtrl,
      shell: shells,
      askUser,
      exitPlanMode,
      mcpListResources,
      mcpReadResource,
      approveTool, alwaysAllowAgentTools: autoApproveAgentTools(),
      // The 5-mode permission pill drives plan-mode enforcement inside the run
      // loop (read-only + plan file only), not just the approval prompts.
      permissionMode: permissions || 'auto', planPrevMode: payload && payload.planPrevMode,
      planFile: 'PLAN.md',
      // Checkpoints need the conversation id + a stable turn key so a rewind can
      // restore exactly the files this turn touched.
      convId,
      turnId,
      autoCompactWindow,
      // This is the top-level user turn: it owns the token-budget pool.
      turnStart: true,
      // Built-in MCP client so `rea` shares the persistent REA server session.
      mcpClient: mcp,
      // Swarm is user-opted. Unless the renderer explicitly enabled it, the
      // `Swarm` tool is not offered to the model at all (multi-agent Task/Agent
      // still is). The roster it may use is frontier-only.
      swarm: swarm === true || Boolean(payload && payload.bestOfN), bestOfN: (payload && payload.bestOfN) || null, // `/best-of-n` needs the Swarm tool
      hydrateProvider,
      oauthAccounts: (() => { try { return providerOauth.listAccounts(); } catch (_) { return []; } })(),
      autoRouterConfig: (() => {
        try {
          return require('./task-router').resolveAutoRouterConfig({
            settings: store.getSettings(),
            secretstore,
            orchestrator: delegationOrchestrator || resolvedOrch || orchSource,
            provider,
          });
        } catch (_) {
          return null;
        }
      })(),
    });
    send({ type: 'complete', messages: finalMessages }); runEntry.finished = { ok: true, messages: finalMessages }; // item 46f reads it in finally
    require('./keep-server').afterTurn({ cwd: runCwd, messages: finalMessages, send, mode: runEntry.mode || permissions || 'auto', trusted: (() => { try { return !require('./project-trust').pendingProjectItems(runCwd).length; } catch (_) { return false; } })() }); // a promised localhost URL must answer (Auto/Bypass, trusted project only)
    // Persist the project mindmap so a later model switch continues seamlessly.
    try { mindmap.updateFromRun(runCwd, { title, messages: finalMessages }); } catch (_) {}
    return { ok: true };
  } catch (e) {
    // User-initiated stop surfaces as a variety of abort messages depending on the
    // transport ("aborted", "This operation was aborted", AbortError, …).
    const aborted = require('./cli-errors').wasStopped(e, ac.signal);
    if (aborted) {
      if (!runEntry.cancelled) send({ type: 'cancelled' });
      // Keep a partial mindmap (goal + "stopped mid-stream") so the next model
      // still has the project goal even though this turn was interrupted.
      try { mindmap.updateFromRun(runCwd, { title, messages, lastExchange: '(previous turn was stopped mid-stream by the user)' }); } catch (_) {}
      return { ok: false, cancelled: true };
    }
    // Never surface a raw gateway page ("LLM 502: <html>…") in the chat.
    const message = humanizeLLMError(e);
    send({ type: 'error', message }); runEntry.finished = { ok: false, error: message };
    return { ok: false, error: message };
  } finally {
    // Item 46f: "finished" alert — every run, long runs only (30 s+, the default) or off; a chat's bell asks for every run.
    try { require('./run-finish-alert').afterChatRun({ convId, title, elapsedMs: Date.now() - runStartedMs, outcome: runEntry.finished, cancelled: Boolean(runEntry.cancelled) }); } catch (_) {}
    try { unbindBridgeApprover(); } catch (_) {}
    permGate.clearRun(runId, 'run_ended'); questionGate.clearRun(runId, send);
    const owner = runEntry.owner; // the window that has the run now
    try { const left = pauseCtrl.drainSteering(); if (left.length && owner && !owner.isDestroyed()) owner.webContents.send('autobot:event', { runId, convId, type: 'steer-unread', notes: left, cancelled: Boolean(runEntry.cancelled) }); } catch (_) {} // item 59: never lost
    runs.delete(runId);
    try { if (quietTap) quietTap.stop(); } catch (_) {}
    slog.close(); usageTap.finish({ cwd: runCwd });
  }
});

ipcMain.handle('autobot:pause', async (event, runId) => {
  const entry = runs.get(runId);
  if (!entry || !entry.pauseCtrl) return { ok: false, error: 'run not active' };
  entry.pauseCtrl.pause();
  if (entry.send) entry.send({ type: 'paused', paused: true });
  return { ok: true, paused: true };
});

ipcMain.handle('autobot:resume', async (event, runId, steeringNote, typed) => {
  const entry = runs.get(runId);
  if (!entry || !entry.pauseCtrl) return { ok: false, error: 'run not active' };
  const note = String(steeringNote || '').trim();
  require('./tiny-dataset').noteSteer(entry, note);
  entry.pauseCtrl.resume(note, typed === true);
  if (entry.send) entry.send({ type: 'paused', paused: false, steeringNote: note });
  if (note && entry.busy) { try { entry.busy.reply(note); } catch (_) {} }
  return { ok: true, paused: false };
});

require('./ipc/ipc-steer')({ ipcMain, runs }); require('./ipc/ipc-agent-hub')({ ipcMain }); // item 81: a note for one agent; item 57: Cmd+J ports, old-session search, safe worktree delete/sleep
require('./tiny-dataset').registerIpc(ipcMain, runs);

ipcMain.handle('autobot:cancel', async (event, runId) => {
  const targets = (!runId || runId === '__all__') ? [...runs.entries()] : (runs.has(runId) ? [[runId, runs.get(runId)]] : []);
  for (const [rid, entry] of targets) {
    permGate.clearRun(rid, 'cancelled'); questionGate.clearRun(rid, broadcast);
    if (entry && !entry.cancelled && typeof entry.send === 'function') entry.send({ type: 'cancelled', immediate: true });
    if (entry) { entry.cancelled = true; const ac = entry.ac || entry; if (ac && typeof ac.abort === 'function') ac.abort(); }
  }
  if (!targets.length && runId && runId !== '__all__') { permGate.clearRun(runId, 'cancelled'); questionGate.clearRun(runId, broadcast); earlyCancels.add(runId); }
  return { ok: true, cancelledCount: targets.length };
});

// Model-picker status: one cheap authenticated GET /models per provider endpoint.
ipcMain.handle('autobot:probeProviders', async (event, list) => {
  try {
    return await providerStatus.probeMany(list);
  } catch (e) {
    return { _error: e.message };
  }
});

// Local Ollama discovery: a local server only runs the models that were actually
// pulled, so the picker has to ask which ones exist instead of guessing.
ipcMain.handle('autobot:ollamaModels', async (event, baseURL, apiKey) => {
  try {
    return await providerStatus.ollamaModels(baseURL, { apiKey });
  } catch (e) {
    return { ok: false, base: '', via: '', models: [], detail: e.message };
  }
});
require('./ipc/ipc-primary-models').register({ ipcMain, store }); // the primary provider's own remote /models for the picker (key resolved here, sent only to that base)

// Start/stop a local Ollama server on demand (the app ships no runtime of its own).
ipcMain.handle('autobot:ollamaServe', async (event, action) => {
  const { spawn } = require('child_process');
  try {
    if (action === 'stop') {
      const { execSync } = require('child_process');
      try { execSync('pkill -f "ollama serve"', { stdio: 'ignore' }); } catch (_) {}
      return { ok: true, running: false };
    }
    const probe = await providerStatus.ollamaModels('http://127.0.0.1:11434/v1', { timeout: 1200 });
    if (probe.ok) return { ok: true, running: true, alreadyRunning: true, ...probe };
    // A GUI-launched app often has a PATH without Homebrew or the Ollama bundle,
    // so look for the CLI in the usual places before giving up.
    const fs = require('fs');
    const os = require('os');
    const candidates = [
      process.env.OLLAMA_BIN,
      '/usr/local/bin/ollama',
      '/opt/homebrew/bin/ollama',
      '/Applications/Ollama.app/Contents/Resources/ollama',
      path.join(os.homedir(), 'Applications/Ollama.app/Contents/Resources/ollama'),
      '/usr/bin/ollama',
    ].filter(Boolean);
    let bin = 'ollama';
    for (const c of candidates) {
      try { if (fs.existsSync(c)) { bin = c; break; } } catch (_) {}
    }
    const child = spawn(bin, ['serve'], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    // Give it a moment to bind the port before reporting.
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const p = await providerStatus.ollamaModels('http://127.0.0.1:11434/v1', { timeout: 1200 });
      if (p.ok) return { ok: true, running: true, ...p };
    }
    return { ok: false, running: false, detail: 'Could not reach Ollama on :11434 — is the ollama CLI installed?' };
  } catch (e) {
    return { ok: false, running: false, detail: e.message };
  }
});

ipcMain.handle('autobot:testProvider', async (event, provider) => {
  try {
    // A subscription account is not an OpenAI-compatible gateway — test it
    // through the same wire adapter the agent loop will use.
    let p;
    try {
      p = normalizeProvider(await hydrateProvider(normalizeProvider(provider)));
    } catch (e) {
      return { ok: false, error: e.message, needsSignIn: e.code === 'provider_needs_signin' };
    }
    require('./org-policy').assertProviderAllowed(p); // the plain fetch below would skip the transport's check
    if (p.transport) {
      const msg = await providertransport.chatCompletion(p, [{ role: 'user', content: 'ping' }], [], () => {}, null, 16); try { require('./helper-lane').ledger.record({ feature: 'provider-test', model: p.model, usage: msg && msg.usage }); } catch (_) {} // item 72: metered
      const text = typeof msg.content === 'string'
        ? msg.content
        : (Array.isArray(msg.content) ? msg.content.map((x) => (x && x.text) || '').join('') : '');
      return { ok: true, reply: String(text || '').trim().slice(0, 200), model: p.model };
    }
    const url = require('./local-router-url').routeLocal(p.baseURL + 'chat/completions');
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(p.apiKey ? { authorization: 'Bearer ' + p.apiKey } : {}) },
      body: JSON.stringify({ model: p.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false }),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` };
    const data = await res.json();
    const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    return { ok: true, reply: text.slice(0, 200) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Anchored direct IPCs retained cleanly in main.js
ipcMain.handle('autobot:getMindmap', (e, cwd, mode) => {
  try {
    const dir = cwd ? path.resolve(String(cwd)) : '';
    const mmPath = dir ? path.join(dir, mindmap.FILENAME) : '';
    const exists = !!(mmPath && fs.existsSync(mmPath));
    return {
      ok: true,
      cwd: dir,
      path: mmPath,
      exists,
      markdown: mindmap.buildWorkspaceMarkdown(dir, mode || 'auto'),
    };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err), markdown: '# Mind Map\n- Error reading workspace' };
  }
});
ipcMain.handle('autobot:notify', (_e, payload) => notificationService.notify(payload || {}));
ipcMain.handle('autobot:browserInspectSet', (e, webContentsId, enabled) => browser.setInspectMode(webContentsId, enabled));
ipcMain.handle('autobot:browserCaptureElement', (e, webContentsId, rect) => browser.captureElementRect(webContentsId, rect));
ipcMain.handle('autobot:browserToggleDevTools', (e, webContentsId) => browser.toggleDevTools(webContentsId));
ipcMain.handle('autobot:getLegalDocs', () => {
  const root = path.join(__dirname, '..');
  const readDoc = (name) => {
    try {
      const p = path.join(root, name);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    } catch (_) {
      return '';
    }
  };
  return {
    ok: true,
    license: readDoc('LICENSE.md'),
    trademarks: readDoc('TRADEMARKS.md'),
    copyright: 'Copyright (c) 2026 AkronLogic (https://akronlogic.com). All rights reserved.',
  };
});
ipcMain.handle('autobot:openLegalDoc', (_e, which) => winExtCtrl.openLegalDoc(which)); // in-app text window: shell.openPath cannot open a file inside app.asar

registerFeaturesIpc({ runs, app, ipcMain, shell, dialog, BrowserWindow, session, store, workspace, mcp, mcpStatus, autoConnectMcp, shells, git, pluginsDir, scheduler, sandbox, secretstore, search, sessionDb, environments, depManager, updater, browser, gdrive, runAgent, providertransport, providerOauth, permGate, questionGate, pendingQuestions, windows, winFor, cwdFor, winTitleBarOverlay, applyFeatures, runtimePathPrefix, getRuntimes: () => runtimesCtrl && runtimesCtrl.getRuntimes(), startRuntimes, hydrateProvider, freellmFallbackApiKey, broadcast, mainWindow, oneLine, humanizeLLMError, rea, mcpoauth, freellm, poolNoticeDeduper, sessionlog, paths, describeConnectError });

const notifyProjectTrust = require('./project-trust-ipc').register({ ipcMain, autoConnectMcp, disconnectProject, cwdFor, broadcast });
require('./ipc/ipc-storage')({ app, ipcMain, shell, session });
require('./ipc/ipc-mentions')({ ipcMain, cwdFor }); // @git, @chat, @rule lists and the @docs index (Cursor parity)
require('./ipc/ipc-notepads')({ ipcMain, cwdFor }); // Notepads panel and @notepad (Cursor parity)
require('./ipc/ipc-bugbot')({ ipcMain }); // BugBot through akroncode.dev's relay, no open port (Cursor parity)
require('./ipc/ipc-settings-sync')({ ipcMain, BrowserWindow }); // settings sync between machines (end-to-end encrypted, opt-in)
require('./ipc/ipc-light-setup')({ app, ipcMain, getWindows: () => BrowserWindow.getAllWindows() }); // item 79d: "Setting up Akron" (light build)
require('./ipc/ipc-exec-env')({ ipcMain, BrowserWindow }); // dev containers + WSL environments (Cursor parity)
require('./renderer-errors').register({ ipcMain, BrowserWindow }); // window errors → opt-in crash reports (1.8.1)
app.whenReady().then(() => {
  if (!runStartup) return;
  try { secretstore.migrateLegacySafeStorage(); } catch (_) {}
  // Installers for versions older than this one are never needed again (the current one stays as the delta base).
  require('./user-path').soon(); // the folders where a terminal of the user looks for programs
  setTimeout(() => { try { updater.pruneInstalledUpdates({ currentVersion: app.getVersion() }); } catch (_) {} }, 30000).unref?.();
  if (process.platform === 'darwin') setTimeout(() => { secretstore.migrateLegacyFromKeychain({ service: `${app.getName()} Safe Storage`, account: `${app.getName()} Key` }).catch(() => {}); }, 20000); // never on the main thread
  // Windows: DPAPI-wrap the secrets key (safeStorage is ready now); build the low-integrity sandbox helper.
  if (process.platform === 'win32') { try { secretstore.protectMasterKey(); } catch (_) {} setTimeout(() => { require('./win-sandbox').ensureHelperAsync().catch(() => {}); }, 4000); }
  if (process.platform === 'darwin' && !app.isPackaged && app.dock && typeof app.dock.setIcon === 'function') {
    try {
      const dockIconPath = resolveNotificationIconPath({ isPackaged: false });
      if (dockIconPath) {
        let dockImg = nativeImage.createFromPath(dockIconPath);
        if (dockImg && !dockImg.isEmpty() && dockImg.getSize().width > 512) dockImg = dockImg.resize({ width: 512, height: 512, quality: 'best' }); // the Dock draws at most 512 px; the 1024 px image kept ~30 MB of decoded copies in main
        if (dockImg && !dockImg.isEmpty()) app.dock.setIcon(dockImg);
      }
    } catch (_) {}
  }
  app.on('browser-window-focus', (_e, win) => {
    notificationService.clearAttention(win);
  });
  // Windows switched between light and dark: with theme Auto the strip behind the window buttons follows.
  if (process.platform === 'win32') nativeTheme.on('updated', () => {
    if ((store.getSettings() || {}).theme !== 'auto') return;
    const overlay = winTitleBarOverlay('auto');
    for (const w of windows) { try { if (w && !w.isDestroyed()) w.setTitleBarOverlay(overlay); } catch (_) {} }
  });
  // The background update check lives in ipc/ipc-features-2.js only (hunt 45: two schedulers announced twice).
  // Repair any project folder split left by the old auto-create logic (files in
  // `project/` while the conversation points at a titled-but-empty folder).
  try { workspace.reconcile(); } catch (e) { console.error('workspace reconcile failed:', e.message); }
  // Hosted extension pages that Electron cannot load natively are served from
  // this scheme by the ExtensionHost (traversal + web_accessible rules apply).
  try {
    protocol.handle('helio-extension', winExtCtrl.serveHelioExtension); // default session; the extension partition registers the same handler itself
  } catch (e) {
    console.error('helio-extension scheme unavailable:', e.message);
  }
  // Grant microphone permissions for built-in voice typing (ONNX Whisper).
  try {
    // The app's own pages get what they ask for; any other page (agent-made artifact HTML, web pages) only
    // harmless ones. Everything was granted before, so an artifact could read the clipboard (hunt, 12 Dec 2026).
    // Loopback http counts only for the dev server itself: any other localhost page (a project's own dev server in
    // a preview) is a web page and gets only the harmless ones (hunt 45: it could get the microphone).
    const devOrigin = (() => { try { return process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL).origin : ''; } catch (_) { return ''; } })();
    const isAppUrl = (url) => { const u = String(url || ''); if (/^(file:|devtools:|helio-extension:)/i.test(u)) return true; try { return !!devOrigin && new URL(u).origin === devOrigin; } catch (_) { return false; } };
    const ANY_PAGE = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock']);
    const urlOf = (wc, d, origin) => (d && d.requestingUrl) || origin || (wc && wc.getURL ? wc.getURL() : '');
    session.defaultSession.setPermissionCheckHandler((wc, perm, origin, d) => isAppUrl(urlOf(wc, d, origin)) || ANY_PAGE.has(perm));
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb, d) => cb(isAppUrl(urlOf(wc, d, '')) || ANY_PAGE.has(perm)));
  } catch (_) {}

  // Loopback WebSocket bridge for a real Chrome extension (Desktop parity).
  extHost.startBridge().then((r) => {
    if (!r || !r.ok) console.error('extension bridge unavailable:', (r && r.error) || 'unknown');
  }).catch((e) => console.error('extension bridge failed:', e.message));

  // Akron Browser Bot Desktop Bridge (ws://127.0.0.1:8766 + zero-key /v1 proxy).
  try {
    const extbridge = require('./extbridge');
    const injectFreeLlmKey = (row) => {
      if (!row || typeof row !== 'object') return row;
      if (!row.apiKey && /:(3001|31415)\b/.test(String(row.baseURL || ''))) {
        const fb = freellmFallbackApiKey();
        if (fb) return { ...row, apiKey: fb };
        try {
          const c = freellm.loadConfig ? freellm.loadConfig() : null;
          if (c && c.token) return { ...row, apiKey: c.token };
        } catch (_) {}
      }
      return row;
    };
    const getHydratedProvider = async () => {
      const s = store.getSettings() || {};
      let p = s.provider || {};
      if (p.oauthProvider) {
        try { p = await hydrateProvider(p); } catch (_) {}
      }
      return injectFreeLlmKey(p);
    };
    const getHydratedOrch = async () => {
      const orch = store.getOrchestrator() || {};
      const rows = Array.isArray(orch.providers) ? await Promise.all(orch.providers.map(async (r) => {
        if (r && r.oauthProvider) { try { return await hydrateProvider(r); } catch (_) { return r; } }
        return injectFreeLlmKey(r);
      })) : [];
      return { ...orch, providers: rows };
    };
    const getExtraProviders = async () => {
      const extras = [];
      // 1. All signed-in OAuth accounts + their full static/live catalogs
      try {
        const accts = providerOauth.listAccounts ? providerOauth.listAccounts() : [];
        const liveSnap = modelCatalog.snapshot ? modelCatalog.snapshot() : {};
        for (const a of accts) {
          if (!a || a.needsSignIn || a.expired) continue;
          try {
            const hydrated = await hydrateProvider({ oauthProvider: a.id, id: a.provider, name: a.label });
            const pv = providerOauth.provider ? providerOauth.provider(a.provider) : null;
            const liveList = Array.isArray(liveSnap[a.provider]) ? liveSnap[a.provider].map((m) => m.id) : [];
            const staticList = pv && Array.isArray(pv.models) ? pv.models.map((m) => m.id) : [];
            const catalogModels = [...new Set([...liveList, ...staticList].filter(Boolean))];
            if (!hydrated.model && catalogModels.length) hydrated.model = catalogModels[0];
            hydrated.catalogModels = catalogModels;
            extras.push(hydrated);
          } catch (_) {}
        }
      } catch (_) {}
      // 2. Local FreeLLMAPI gateway (127.0.0.1:3001/v1 or external :31415 Unified Router)
      try {
        const cfg = freellm.loadConfig ? freellm.loadConfig() : null;
        const fbKey = freellmFallbackApiKey();
        const extHealth = typeof freellm.probeExternalHealth === 'function'
          ? await freellm.probeExternalHealth(cfg || {}, {}).catch(() => null)
          : null;
        const routerBase = extHealth || require('./local-router-url').localRouterBase();
        const orchRouter = require('./orch-router'); const paidKey = orchRouter.resolvePaidProviderApiKey
          ? orchRouter.resolvePaidProviderApiKey({ baseURL: routerBase }, { settings: store.getSettings(), secretstore })
          : '';
        const routerKey = fbKey || (cfg && cfg.token) || paidKey || '';
        if (routerKey && ((cfg && cfg.token) || extHealth || paidKey)) {
          const aliasKeys = freellm.ALIASES ? Object.keys(freellm.ALIASES) : [];
          let liveModels = [];
          if (extHealth && typeof freellm.probeExternalModels === 'function') {
            const extRes = await freellm.probeExternalModels(cfg || {}, { authorization: 'Bearer ' + routerKey }, { timeoutMs: 2500 }).catch(() => null);
            if (extRes && extRes.json && Array.isArray(extRes.json.data)) liveModels = extRes.json.data;
          } else if (freellm.listModels && cfg) {
            liveModels = await Promise.resolve(freellm.listModels(cfg)).catch(() => []);
          }
          const cleanLive = liveModels
            .map((m) => (typeof m === 'string' ? m : m && m.id))
            .map((id) => String(id || '').trim())
            .filter((id) => id && !id.startsWith('[') && !/\s/.test(id) && /^(qwen|deepseek|nemotron|mistral|devstral|gpt-oss|kimi|glm|llama|auto|fusion|claude)/i.test(id))
            .slice(0, 40);
          const catalogModels = [...new Set([...aliasKeys, ...cleanLive].filter(Boolean))];
          extras.push({
            id: 'freellmapi',
            name: 'FreeLLMAPI Pool',
            baseURL: routerBase,
            apiKey: routerKey,
            model: catalogModels[0] || 'auto',
            catalogModels,
            supportsTools: true,
          });
        }
      } catch (_) {}
      return extras;
    };
    extbridge.start({ getProvider: getHydratedProvider, getOrchestrator: getHydratedOrch, getExtraProviders }).then((r) => {
      if (!r || !r.ok) console.error('akron-browser-bot bridge unavailable:', (r && r.error) || 'unknown');
    }).catch(() => {});
    if (process.env.AKRON_COLD_BOOT_CHECK !== '1') {
      const tExt = setImmediate(() => {
        try { require('./browser-ext-installer').installExternalExtensionBeside().catch(() => {}); } catch (_) {}
      });
      if (tExt && typeof tExt.unref === 'function') tExt.unref();
    }
  } catch (_) {}
  applyFeatures(store.getFeatures());
  try {
    ideIpc.register({ ipcMain, normalizeProvider, hydrateProvider, hydrateOrchestrator, store, broadcast });
  } catch (e) {
    console.error('ideIpc register failed:', e.message);
  }
  // Re-assert the login item on boot only when explicitly opted in on a packaged
  // build so dev/cold-boot runs never trigger OS permission noise. Linux: the XDG autostart entry is rewritten,
  // so it follows a moved or renamed AppImage (setLoginItemSettings does nothing there).
  try {
    const s = store.getSettings() || {};
    const sysMod = require('./app-system');
    const keepTray = Boolean((s.uiSettings && s.uiSettings.keepInTray !== undefined) ? s.uiSettings.keepInTray : s.keepInTray);
    const keepAwake = Boolean((s.uiSettings && s.uiSettings.preventSleep !== undefined) ? s.uiSettings.preventSleep : s.preventSleep);
    if (keepTray) sysMod.setKeepInTray(true);
    if (keepAwake && process.env.AKRON_COLD_BOOT_CHECK !== '1') sysMod.setPreventSleep(true);
    if (app.isPackaged && process.env.AKRON_COLD_BOOT_CHECK !== '1' && s.launchAtLogin === true) {
      sysMod.setLaunchAtLogin(true, { app });
    }
  } catch (err) { console.error('startup system settings restore failed:', err.message); }
  buildMenu();
  createTray();
  registerProtocol();
  // A `helio://` link passed as an argv on a cold start (Windows/Linux, or a
  // first macOS launch before open-url is registered) becomes the pending link.
  const bootLink = (process.argv || []).find(isDeepLink);
  if (bootLink && !pendingDeepLink) pendingDeepLink = bootLink; // never overwrite a link open-url parked
  const brandRes = brandGuard.verifyBrandIntegrity();
  if (!brandRes.ok) {
    console.error('[brand-guard] Integrity verification failed:', brandRes.problems);
    if (app.isPackaged || process.env.AKRON_ENFORCE_BRAND_SEAL === '1') {
      if (process.env.AKRON_NO_DIALOG !== '1') {
        dialog.showErrorBox('Akron Code Integrity Error', 'Akron Code brand & asset verification failed:\n' + brandRes.problems.join('\n'));
      }
      app.exit(78);
      return;
    }
  }
  createWindow();
  // Start the scheduled-task ticker (fires tasks due on their cadence and
  // notifies every window so the Scheduled panel can refresh).
  // The lease sits beside the tasks file it guards (not in userData): two processes with different userData share one tasks file.
  const userDataDir = scheduler.DATA_DIR;
  let schedHbTimer = null;
  try {
    schedulerLock.acquireSchedulerLease({ dataDir: userDataDir, owner: 'desktop', pid: process.pid });
    schedHbTimer = setInterval(() => {
      try { schedulerLock.refreshSchedulerLease({ dataDir: userDataDir, owner: 'desktop', pid: process.pid }); } catch (_) {}
    }, 10_000);
    if (schedHbTimer.unref) schedHbTimer.unref();
    scheduler.start(runScheduledPrompt, (evt) => { try { require('./teammate-checkins').onSchedulerEvent(evt); } catch (_) {} /* item 66: check-in result to the teammate's chat */ broadcast({ ...evt, type: 'scheduled-task', event: evt && evt.type }); }, {
      resolveFastProvider: runtimesCtrl ? runtimesCtrl.resolveFastProviderForGate : undefined,
      shouldSkipTick: () => !schedulerLock.canOwnerRunScheduler({ dataDir: userDataDir, owner: 'desktop', pid: process.pid }),
    }); try { require('./event-triggers').startDefault({ scheduler, shouldSkip: () => !schedulerLock.canOwnerRunScheduler({ dataDir: userDataDir, owner: 'desktop', pid: process.pid }), log: (...a) => console.warn('[event-triggers]', ...a) }); } catch (e) { console.error('event triggers start failed:', e.message); } // item 46d webhook + repo-event triggers
  } catch (e) {
    console.error('scheduler start failed:', e.message);
  }
  // FreeLLMAPI: aggregate every configured free-tier key behind one
  // OpenAI-compatible endpoint. Non-fatal — a missing config or a busy port must
  // never stop the app from booting.
  startFreeLLM();
  // Bundled agent runtimes: PATH injection first (so the Bash tool works
  // immediately), then a deferred auto-update pass.
  startRuntimes();
  // A Claude rotation interrupted mid-flight leaves the CLI holding a refresh
  // token we already consumed. Finish the write-back before anything can spend
  // it again, so the user does not have to send a turn to repair their sign-in.
  replayClaudeRotation();
  // Warm the per-model context-window catalogs so a prompt sent in the first
  // seconds after launch is compacted against the model's real window instead
  // of a documented default (a live 16K model would otherwise be sent 128K of
  // history). Deferred past first paint and best-effort.
  {
    const warm = () => { if (require('./net-policy').allowed('modelCatalog')) warmModelCatalogs().catch(() => {}); };
    const t = setTimeout(warm, 3000);
    if (t && typeof t.unref === 'function') t.unref();
    // CLIs that are scripts could not answer without Node: their sign-in and models are looked up once it is here (parts.js).
    require('./parts').events.on('part', (ev) => { if (ev.id === 'node' && ev.state === 'ready') warm(); });
  }
  // Built-in REA (263 reverse-engineering tools) is started by the first turn that asks for it
  // (mcp-autoconnect.js), not at launch: it was 200-500 MB of child processes in every session,
  // and its tools only join a turn that names REA. Only its Node runtime is found now, off the main thread.
  {
    const tRea = setTimeout(() => { try { rea.resolveNodeRuntimeAsync().catch(() => {}); } catch (_) {} }, 1200);
    if (tRea && typeof tRea.unref === 'function') tRea.unref();
  }
  app.on('web-contents-created', (_e, contents) => {
    try { attachContextMenu(contents); } catch (_) {}
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

const quitGuard = require('./quit-guard').createQuitGuard({ app, dialog, runs, ideIpc, getWindow: () => winFor(null) });
lastWindowGuard = require('./last-window-guard').createLastWindowGuard({ app, dialog, runs, quitGuard, getSettings: () => store.getSettings(), allWindows: () => BrowserWindow.getAllWindows() }).install(); // before the before-quit below: Windows/Linux closing the last window asks while an agent works
quitGuard.wrapUpdater(updater); // an update install already asked the owner: never prompt again
quitGuard.watchSystemEnd(require('electron')); // shutdown/logout never held by the agent prompt
app.on('before-quit', (e) => {
  try { session.defaultSession.flushStorageData(); } catch (_) {} // open tabs, settings: the last writes reach disk (tabs were lost after a quit)
  quitGuard.beforeQuit(e); // running agent turn: ask first. Terminals are drained in will-quit (after every window agreed to close)
});

app.on('will-quit', (e) => {
  if (quitGuard.drainPtys(e)) return; // terminals die only now, after every window closed; the re-quit runs the rest
  globalShortcut.unregisterAll();
  for (const [, entry] of runs) { try { entry.slog && entry.slog.append({ type: 'notice', text: 'Akron quit while this turn was running.' }); entry.slog && entry.slog.close(); entry.usageTap && entry.usageTap.finish(); } catch (_) {} try { (entry.ac || entry).abort(); } catch (_) {} } try { require('./usage-history').flushSync(); } catch (_) {}
  try { require('./bg').reset(); } catch (_) {} try { require('./worktree-pool').drain(); } catch (_) {} // prepared spare worktrees
  try { shells.killAll(); } catch (_) {} try { require('./event-triggers').stopDefault(); } catch (_) {} // item 46d webhook server
  try { require('./bg-runner').stopAll(); } catch (_) {} // dev servers started through akron-bg
  try { const cr = require('./cli-runner'); cr.disposeAllCliSessions('quit'); cr.clearWarmCliPool(); } catch (_) {}
  try { ideIpc.cleanup(); } catch (_) {}
  try { environments.toggleHostServer(false).catch(() => {}); } catch (_) {}
  try { scheduler.stop(); } catch (_) {}
  try { schedulerLock.releaseSchedulerLease({ dataDir: scheduler.DATA_DIR, owner: 'desktop', pid: process.pid }); } catch (_) {}
  try { extHost.stopBridge(); } catch (_) {}
  try { require('./extbridge').stop(); } catch (_) {}
  try { runtimesCtrl.stopFreeLLM(); } catch (_) {}
});

app.on('window-all-closed', () => {
  const s = (store.getSettings && store.getSettings()) || {};
  const keepTray = Boolean((s.uiSettings && s.uiSettings.keepInTray !== undefined) ? s.uiSettings.keepInTray : s.keepInTray);
  // The app keeps running (macOS, or kept in the tray): background runs, schedules and BugBot still use their MCP
  // servers, so they stay connected; they are closed on quit (hunt 45).
  if (process.platform !== 'darwin' && !keepTray) { mcp.disconnectAll(); quitGuard.confirm(); app.quit(); } // closing the last window was the answer
});
