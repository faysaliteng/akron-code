'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 69: the corners are wired: App draws the sidebar foot row and passes the status bar what it
// needs; the new IPC exists end to end; the segment choice, Used/Left and keep-awake mode are saved
// settings (and reset with their Settings section); the terminal panel reports what it shows.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const esm = (...p) => import(path.join(__dirname, '..', ...p));

test('App: the sidebar foot row sits above the account row; the status bar gets settings and projects', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /import \{ StatusBar, SidebarFoot \} from '\.\/components\/StatusBar\.jsx';/);
  assert.match(read('src', 'components', 'StatusBar.jsx'), /export \{ SidebarFoot \} from '\.\/statusbar\/SidebarFoot\.jsx';/);
  assert.ok(app.split('\n').length < 3500, 'App.jsx stays under its line cap');
  assert.match(app, /<div className="sidebar-bottom">\n\s+<SidebarFoot [^\n]*setPanel=\{setPanel\} openSettingsAt=\{openSettingsAt\} openTutorial=\{openTutorial\}[^\n]*\/>\n\s+<AccountMenu/);
  assert.match(app, /<StatusBar\n[\s\S]{0,400}settings=\{settings\} setSettings=\{setSettings\}/);
  assert.match(app, /onOpenAccounts=\{\(\) => openSettingsAt\('providers'\)\} onOpenUpdates=\{\(\) => openSettingsAt\('runtimes'\)\}/);
});

test('sidebar foot: Settings, Help (shortcuts, tour, guide, feedback, changelog, updates, restart), Show current chat, Mission board', () => {
  const src = read('src', 'components', 'statusbar', 'SidebarFoot.jsx');
  for (const label of ['Keyboard shortcuts', 'Take the tour', 'Guide', 'Send feedback', 'Changelog', 'Check for updates', 'Restart Akron']) assert.match(src, new RegExp(`label: '${label}'`), label);
  assert.match(src, /openSettingsAt\('shortcuts'\)/);
  assert.match(src, /openTutorial\('tour'\)/);
  assert.match(src, /openSettingsAt\('runtimes'\)/);
  assert.match(src, /api\.relaunchApp\(\)/);
  assert.match(src, /aria-label="Show current chat" disabled=\{Boolean\(reason\)\}/);
  assert.match(src, /new CustomEvent\('akron:reveal-conv'/);
  assert.match(src, /setPanel\(missionOpen \? 'chats' : 'mission'\)/);
  const side = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  assert.match(side, /window\.addEventListener\('akron:reveal-conv', onReveal\);/);
  assert.match(side, /data-conv-id=\{c\.id\}/);
  assert.match(side, /row\.classList\.add\('sbc-flash'\)/);
});

test('IPC: ports, stop, relaunch and terminal status reach the window', () => {
  const pre = read('electron', 'preload.js');
  assert.match(pre, /statusPorts: \(projects\) => ipcRenderer\.invoke\('autobot:statusPorts', \{ projects \}\)/);
  assert.match(pre, /statusPortStop: \(payload\) => ipcRenderer\.invoke\('autobot:statusPortStop', payload\)/);
  assert.match(pre, /relaunchApp: \(\) => ipcRenderer\.invoke\('autobot:relaunchApp'\)/);
  assert.match(pre, /idePtyStatus: \(\) => ipcRenderer\.invoke\('ide:ptyStatus'\)/);
  const ipc = read('electron', 'ipc', 'ipc-statusbar.js');
  for (const ch of ['autobot:statusPorts', 'autobot:statusPortStop', 'autobot:relaunchApp']) assert.match(ipc, new RegExp(`ipcMain\\.handle\\('${ch}'`), ch);
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /require\('\.\/ipc-statusbar'\)\(\{ ipcMain, app \}\);/);
  assert.match(read('electron', 'ide', 'ipc.js'), /ipcMain\.handle\('ide:ptyStatus', \(e\) => \{/);
  const reg = require('../electron/ipc/ipc-statusbar');
  const handlers = {};
  reg({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, app: { relaunch() {}, quit() {} } });
  assert.deepStrictEqual(Object.keys(handlers).sort(), ['autobot:relaunchApp', 'autobot:statusPortStop', 'autobot:statusPorts']);
});

test('IPC: stop refuses a malformed request without touching any process', async () => {
  const reg = require('../electron/ipc/ipc-statusbar');
  const handlers = {};
  reg({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, app: {} });
  for (const bad of [null, {}, { pid: 0, port: 80 }, { pid: process.pid, port: 'x' }]) {
    const r = await handlers['autobot:statusPortStop']({}, bad);
    assert.strictEqual(r.ok, false);
  }
});

test('settings: segments, Used/Left and keep-awake mode are saved and reset with their section', async () => {
  const P = await esm('src', 'utils', 'settingsPersistence.js');
  const R = await esm('src', 'utils', 'settingsReset.js');
  for (const k of ['statusBarHidden', 'usageDisplay', 'keepAwakeMode']) assert.ok(P.PERSISTED_SETTINGS_KEYS.includes(k), k);
  assert.ok(R.SECTION_RESET_MAP.appearance.settings.includes('statusBarHidden'));
  assert.ok(R.SECTION_RESET_MAP.appearance.settings.includes('usageDisplay'));
  assert.ok(R.SECTION_RESET_MAP.system.settings.includes('keepAwakeMode'));
  const saved = P.extractPersistedSettings({ statusBarHidden: ['ports'], usageDisplay: 'left', keepAwakeMode: 'agents', junk: 1 });
  assert.deepStrictEqual(saved, { keepAwakeMode: 'agents', statusBarHidden: ['ports'], usageDisplay: 'left' });
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /<StatusBarSegmentsCard settings=\{settings\} setSettings=\{setSettings\} \/>/);
});

test('status bar: right-click opens the checklist; segments draw only when visible; "needs you" always', () => {
  const sb = read('src', 'components', 'StatusBar.jsx');
  assert.match(sb, /onContextMenu=\{\(e\) => \{[^\n]*setMenuAt\(\{ x: e\.clientX, y: e\.clientY \}\)/);
  for (const id of ['usage', 'agents', 'keepAwake', 'resources', 'ports', 'updates']) assert.match(sb, new RegExp(`show\\('${id}'\\) && `), id);
  assert.match(sb, /\{waiting > 0 && \(/);
  assert.match(sb, /api\.keepAwakeFor\('statusbar:agents', holding\)/);
  assert.match(sb, /api\.setPreventSleep\(mode === 'always'\)/);
  assert.match(sb, /const cli = netAllowed\(policy, 'runtimeUpdates'\);/);
  assert.match(sb, /const app = netAllowed\(policy, 'updateCheck'\);/);
  // Never a stored token: usage comes only from planUsage (plan-usage.js), nothing reads credentials here.
  for (const f of ['StatusBar.jsx', 'statusbar/UsageSegment.jsx', 'statusbar/corners.js']) {
    assert.doesNotMatch(read('src', 'components', ...f.split('/')), /token|credential|keychain|secretstore/i, f);
  }
});

test('terminal panel reports the sessions it shows; the registry merges panels', async () => {
  const tp = read('src', 'ide', 'TerminalPanel.jsx');
  assert.match(tp, /showPtys\(shownToken\.current, tabs\.map\(\(t\) => t\.id\)\)/);
  assert.match(tp, /hidePtys\(shownToken\.current\)/);
  const reg = await esm('src', 'components', 'statusbar', 'ptyShown.js');
  reg.showPtys('a', ['pty-1', 'pty-2']);
  reg.showPtys('b', ['pty-3', null]);
  assert.deepStrictEqual([...reg.shownPtyIds()].sort(), ['pty-1', 'pty-2', 'pty-3']);
  reg.hidePtys('a');
  assert.deepStrictEqual([...reg.shownPtyIds()], ['pty-3']);
  reg.showPtys('', ['x']);
  assert.deepStrictEqual([...reg.shownPtyIds()], ['pty-3']);
  reg.hidePtys('b');
});

test('design: reuses the carbon tokens; amber and red only for the 80% / 95% marks', () => {
  const css = read('src', 'styles', 'statusbar-corners.css');
  assert.match(css, /--sbc-amber: #f59e0b; --sbc-red: var\(--red, #f87171\);/);
  assert.match(css, /background: var\(--bg-100\)/);
  assert.match(css, /border: 1px solid var\(--border-strong\)/);
  assert.doesNotMatch(css, /\.sb-(?!bar|text|dot)[a-z-]+ \{/, 'no new rules under the status bar\'s own .sb- names');
  assert.match(read('src', 'components', 'StatusBar.jsx'), /import '\.\.\/styles\/statusbar-corners\.css';/);
});
