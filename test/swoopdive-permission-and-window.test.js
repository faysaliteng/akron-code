'use strict';
require('./helpers/seal-home');
// Found by hand in the installed 1.8.53: without macOS's Screen Recording permission a run ended after 0.1 s with
// macOS's raw error, and the window it had made small stayed small (with that error hidden) for a whole minute.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fakeLive } = require('./helpers/fake-live');

function register({ screen, trusted, platform = 'darwin' }) {
  const handlers = new Map(); const asked = []; const opened = []; const sessions = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-perm-'));
  const ws = require('../electron/window-security');
  const keep = [ws.isTrustedRendererEvent, ws.isAllowedIpcSender];
  ws.isTrustedRendererEvent = () => true; ws.isAllowedIpcSender = () => true;
  const claims = [];
  require('../electron/ipc/ipc-swoopdive').register({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, platform, journalDir: dir, grantsFile: path.join(dir, 'g.json'), warmOnStart: false,
    electron: { systemPreferences: { isTrustedAccessibilityClient: (p) => { asked.push(`ax:${p}`); return false; } }, desktopCapturer: { getSources: async () => { asked.push('screen'); return []; } }, shell: { openExternal: async (u) => { opened.push(u); } } },
    computer: { claimInput: () => { claims.push(1); return { ok: true }; }, releaseInput: () => {}, setEnabled: () => {} },
    computeruse: { status: () => ({ grant: 'full' }), satisfies: () => true, probePermissions: () => ({}), screenRecordingStatus: () => screen, accessibilityTrusted: () => trusted },
    pendingComputerUseRef: { waiters: new Map() }, broadcast: () => {}, store: { getFeatures: () => ({ deepdive: true, autoApproveAgentTools: true }), getSettings: () => ({}) },
    hud: { setSession: (s) => sessions.push(s), onStop: () => () => {} }, live: fakeLive ? fakeLive([]) : undefined, createNative: () => ({ ping: async () => ({ ok: true }) }),
  });
  return { run: () => handlers.get('autobot:swoopdive')({}, 'run', { task: 'open Calculator' }), privacy: (pane) => handlers.get('autobot:swoopdive')({}, 'privacy', { pane }), opened, asked, sessions, claims,
    done: () => { [ws.isTrustedRendererEvent, ws.isAllowedIpcSender] = keep; fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a run without the macOS permissions says what to switch on, and never shrinks the window or claims the mouse', async () => {
  const h = register({ screen: 'denied', trusted: false });
  try {
    const r = await h.run();
    assert.equal(r.ok, false); assert.equal(r.code, 'no_permission');
    assert.match(r.error, /two switches/);
    assert.match(r.error, /Screen & System Audio Recording/);
    assert.match(r.error, /after an update it can look on and still not count/);
    assert.match(r.error, /\*\*SwoopDive\*\* button/);
    assert.deepEqual(h.sessions, [], 'no session, so the window keeps its size');
    assert.deepEqual(h.claims, [], 'the mouse and keyboard were not claimed');
    assert.deepEqual(h.asked.sort(), ['ax:true', 'screen'], 'macOS is made to ask');
    await h.run();
    assert.equal(h.asked.length, 2, 'once per start of the app, not at every try');
  } finally { h.done(); }
});

test('the page with the switch is one click away; only those two pages, and only on macOS', async () => {
  const h = register({ screen: 'granted', trusted: false });
  try {
    assert.equal((await h.run()).pane, 'accessibility');
    assert.equal((await h.privacy('accessibility')).ok, true); assert.equal((await h.privacy('screen')).ok, true);
    for (const bad of ['https://example.com', '__proto__', '', undefined]) assert.equal((await h.privacy(bad)).ok, false);
    assert.deepEqual(h.opened.map((u) => u.split('?')[1]), ['Privacy_Accessibility', 'Privacy_ScreenCapture']);
  } finally { h.done(); }
  const w = register({ screen: 'granted', trusted: true, platform: 'win32' });
  try { assert.equal((await w.privacy('screen')).ok, false); assert.deepEqual(w.opened, []); } finally { w.done(); }
});

test('only what is missing is named, and an unknown answer never blocks', async () => {
  const a = register({ screen: 'granted', trusted: false });
  try { const r = await a.run(); assert.equal(r.code, 'no_permission'); assert.match(r.error, /needs one switch in macOS for Akron Code: \*\*(Accessibility|Device Control and Data Access)\*\*/); assert.doesNotMatch(r.error, /Screen/); assert.deepEqual(a.asked, ['ax:true']); } finally { a.done(); }
  const b = register({ screen: 'unknown', trusted: true });
  try { const r = await b.run(); assert.notEqual(r.code, 'no_permission'); assert.deepEqual(b.asked, []); } finally { b.done(); }
  const c = register({ screen: 'denied', trusted: false, platform: 'win32' });
  try { const r = await c.run(); assert.notEqual(r.code, 'no_permission', 'Windows has no such permissions'); } finally { c.done(); }
});

test('the package turns macOS\'s "declined TCCs" into words, and keeps every other reason', () => {
  const { streamError } = require('../swoopdive/src/live-loop');
  const e = streamError('Error Domain=com.apple.ScreenCaptureKit.SCStreamErrorDomain Code=-3801 "The user declined TCCs for application, window, display capture"');
  assert.equal(e.code, 'no_permission'); assert.match(e.message, /Screen & System Audio Recording/); assert.doesNotMatch(e.message, /TCC|SCStream/);
  const o = streamError('no display found');
  assert.equal(o.code, 'no_stream'); assert.match(o.message, /no display found/);
});

test('the window comes back 4 s after a run ends, not after a minute; between two steps it stays small', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e6 });
  const on = {}; const modes = []; let bounds = { x: 0, y: 0, width: 1200, height: 800 }; const before = { ...bounds };
  const win = { isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => false, isVisible: () => true, isMaximized: () => false, isAlwaysOnTop: () => false, getBounds: () => ({ ...bounds }),
    setBounds: (b) => { bounds = { ...b }; }, setAlwaysOnTop: () => {}, setMinimumSize: () => {}, getMinimumSize: () => [900, 600], webContents: { send: (_c, m) => modes.push(m) } };
  const C = require('../electron/computer'); const keep = C.frontmostBundleId; C.frontmostBundleId = null;
  try {
    require('../electron/window-modes').register({ ipcMain: { handle: () => {} }, BrowserWindow: { getFocusedWindow: () => win, getAllWindows: () => [win] }, mainWindow: () => win, createWindow: () => win,
      screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1400, height: 900 } }) }, hud: { onActivity: (f) => { on.activity = f; }, onStop: (f) => { on.stop = f; }, onSessionEnd: (f) => { on.end = f; } } });
    on.activity(); assert.equal(bounds.width, 440);
    t.mock.timers.tick(30000); assert.equal(bounds.width, 440, 'a pause between two steps changes nothing');
    on.end(); on.activity(); // a last badge update arrives late
    t.mock.timers.tick(3900); assert.equal(bounds.width, 440);
    t.mock.timers.tick(200); assert.deepEqual(bounds, before);
    on.activity(); assert.equal(bounds.width, 440, 'the next run makes it small again');
  } finally { C.frontmostBundleId = keep; }
});

test('the badge tells when a run ends: once per run, and not when none was on', () => {
  const hud = require('../electron/computer-hud'); let n = 0; const off = hud.onSessionEnd(() => { n++; });
  try { hud.setSession({ active: false }); assert.equal(n, 0); hud.setSession({ active: true }); assert.equal(n, 0); hud.setSession({ active: false }); hud.setSession({ active: false }); assert.equal(n, 1); } finally { off(); }
});

test('a SwoopDive that cannot start is a warning, not a green tick', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/swoopdive/SwoopDivePanel.jsx'), 'utf8');
  assert.match(src, /setNotice\(why, \{ kind: 'warning' \}\)/);
});
