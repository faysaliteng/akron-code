'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46v: navigation and external-link hardening for windows that hold the app's full preload.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const ws = require('../electron/window-security');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

test('only the app\'s own files may load in a full-preload window', () => {
  const opts = { roots: [DIST], devUrl: 'http://localhost:5173' };
  assert.equal(ws.isAllowedAppNavigation(pathToFileURL(path.join(DIST, 'index.html')).href + '#/chat', opts), true);
  assert.equal(ws.isAllowedAppNavigation('http://localhost:5173/src/main.jsx', opts), true);
  // A page the agent wrote, a download, a sibling folder that only shares a prefix, a traversal: all refused.
  assert.equal(ws.isAllowedAppNavigation(pathToFileURL('/tmp/evil.html').href, opts), false);
  assert.equal(ws.isAllowedAppNavigation(pathToFileURL(DIST + '-evil/index.html').href, opts), false);
  assert.equal(ws.isAllowedAppNavigation('file://' + DIST + '/../package.json', opts), false);
  assert.equal(ws.isAllowedAppNavigation('https://example.com/', opts), false);
  assert.equal(ws.isAllowedAppNavigation('javascript:alert(1)', opts), false);
  assert.equal(ws.isAllowedAppNavigation('data:text/html,<p>x</p>', opts), false);
  assert.equal(ws.isAllowedAppNavigation('', opts), false);
  // Exact files for the small windows.
  const quick = path.join(ROOT, 'electron', 'quick.html');
  assert.equal(ws.isAllowedAppNavigation(pathToFileURL(quick).href, { files: [quick] }), true);
  assert.equal(ws.isAllowedAppNavigation(pathToFileURL(path.join(ROOT, 'electron', 'other.html')).href, { files: [quick] }), false);
});

test('untrusted pop-ups reach the OS opener only as web or mail links', () => {
  for (const ok of ['https://akroncode.dev/', 'http://localhost:3000/', 'mailto:support@akronlogic.com']) assert.equal(ws.isSafeExternalUrl(ok), true, ok);
  for (const bad of ['file:///Applications/Calculator.app', 'smb://host/share', 'afp://host/x', 'ftp://x/y', 'vscode://file/etc/passwd',
    'x-apple.systempreferences:com.apple.preference.security', 'javascript:alert(1)', 'ms-msdt:/id', 'search-ms:query=x', '', 'not a url']) {
    assert.equal(ws.isSafeExternalUrl(bad), false, bad);
  }
});

test('the shell.openExternal guard lets the app\'s own schemes through and blocks the rest', async () => {
  const opened = [];
  const shell = { openExternal: async (u) => { opened.push(u); } };
  ws.guardShellOpenExternal(shell);
  ws.guardShellOpenExternal(shell); // idempotent
  await shell.openExternal('https://akroncode.dev/');
  await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  await shell.openExternal('vscode://file/Users/me/project/a.js:3');
  await shell.openExternal('cursor://file/Users/me/project/a.js');
  await assert.rejects(shell.openExternal('file:///Applications/Calculator.app'), /Blocked/);
  await assert.rejects(shell.openExternal('smb://evil/share'), /Blocked/);
  await assert.rejects(shell.openExternal('ms-msdt:/id PCWDiagnostic'), /Blocked/);
  assert.deepEqual(opened, ['https://akroncode.dev/', 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    'vscode://file/Users/me/project/a.js:3', 'cursor://file/Users/me/project/a.js']);
});

test('lockAppWindow refuses navigation and denies pop-ups, sending only web links out', () => {
  const handlers = {}; let openHandler = null; const out = [];
  const win = { webContents: { on: (ev, fn) => { handlers[ev] = fn; }, setWindowOpenHandler: (fn) => { openHandler = fn; } } };
  const quick = path.join(ROOT, 'electron', 'quick.html');
  ws.lockAppWindow(win, { files: [quick] }, { openExternal: (u) => out.push(u) });
  let prevented = 0; const ev = { preventDefault: () => { prevented++; } };
  handlers['will-navigate'](ev, pathToFileURL(quick).href);
  assert.equal(prevented, 0);
  handlers['will-navigate'](ev, 'https://evil.example/');
  handlers['will-redirect'](ev, pathToFileURL('/tmp/x.html').href);
  assert.equal(prevented, 2);
  assert.deepEqual(openHandler({ url: 'https://akroncode.dev/' }), { action: 'deny' });
  assert.deepEqual(openHandler({ url: 'file:///etc/passwd' }), { action: 'deny' });
  assert.deepEqual(out, ['https://akroncode.dev/']);
});

test('every window wiring uses the guards (source check)', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /const winSec = require\('\.\/window-security'\); winSec\.guardShellOpenExternal\(shell\);/);
  assert.match(main, /isAllowedAppNavigation\(targetUrl, appNav\)\) return;/);
  assert.doesNotMatch(main, /if \(targetUrl\.startsWith\('file:\/\/'\)\) return;/, 'the old any-file:// pass is gone');
  assert.match(main, /if \(winSec\.isSafeExternalUrl\(url\)\) shell\.openExternal\(url\);/);
  const wx = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-windows-extensions.js'), 'utf8');
  assert.match(wx, /const quickHtml = path\.join\(__dirname, '\.\.', 'quick\.html'\);/);
  assert.ok(fs.existsSync(path.join(ROOT, 'electron', 'quick.html')), 'the quick-entry page exists where the window loads it');
  assert.match(wx, /lockAppWindow\(quickWin,/);
  assert.match(wx, /lockAppWindow\(computerPanelWin,/);
  assert.equal((wx.match(/setWindowOpenHandler\(\(\{ url(: target)? \}\) => \{ shell\.openExternal/g) || []).length, 0, 'no pop-up handler opens any scheme');
});

test('IPC is refused from subframes and remote pages, before any handler runs', async () => {
  const ev = (url, parent = null) => ({ senderFrame: { url, parent } });
  const appRoot = '/Applications/Akron Code.app/Contents/Resources/app.asar';
  for (const ok of ['file:///Applications/Akron%20Code.app/Contents/Resources/app.asar/dist/index.html', 'file:///Applications/Akron%20Code.app/Contents/Resources/app.asar/electron/quick.html',
    'data:text/html,x', 'helio-extension://abc/popup.html', 'chrome-extension://abcdefghijklmnop/popup.html']) {
    assert.equal(ws.isAllowedIpcSender(ev(ok), { devServer: '', appRoot }), true, ok);
  }
  assert.equal(ws.isAllowedIpcSender({}, { devServer: '' }), true, 'synthetic event made inside the main process');
  // a real event (it has a sender) whose frame is already gone fails closed
  assert.equal(ws.isAllowedIpcSender({ sender: { getURL: () => '' }, senderFrame: null }, { devServer: '' }), false, 'torn-down frame');
  for (const bad of ['https://evil.example/', 'http://localhost:5173/', 'http://127.0.0.1:3000/', 'smb://x/y', 'javascript:alert(1)', 'about:blank', 'about:srcdoc',
    'file:///tmp/agent-wrote-this.html', 'file:///Applications/Akron%20Code.app/Contents/Resources/app.asar-evil/x.html', 'file:///Users/x/Downloads/page.html']) {
    assert.equal(ws.isAllowedIpcSender(ev(bad), { devServer: '', appRoot }), false, bad);
  }
  assert.equal(ws.isAllowedIpcSender(ev('file:///x/index.html', { url: 'file:///x' }), { devServer: '' }), false, 'a subframe is refused');
  assert.equal(ws.isAllowedIpcSender(ev('http://localhost:5173/'), { devServer: 'http://localhost:5173' }), true, 'dev server in development');
  for (const bad of ['https://evil.example/', 'http://localhost:51730/', 'http://localhost:5174/', 'http://127.0.0.1:5173/', 'https://localhost:5173/']) {
    assert.equal(ws.isAllowedIpcSender(ev(bad), { devServer: 'http://localhost:5173' }), false, `dev: ${bad}`);
  }
  // the dev server is matched by origin, never by text prefix
  for (const bad of ['http://localhost:5173@evil.example/', 'http://localhost:5173.evil.example/', 'http://localhost:51730/']) {
    assert.equal(ws.isAllowedAppNavigation(bad, { devUrl: 'http://localhost:5173' }), false, `nav: ${bad}`);
  }

  // Wired into the guard that wraps every handler.
  const guard = require('../electron/license-guard');
  const calls = [];
  const fake = { handle(ch, fn) { this.h = fn; }, on(ch, fn) { this.o = fn; } };
  guard.install(fake);
  fake.handle('autobot:getVersion', () => { calls.push('ran'); return 'v'; });
  await assert.rejects(fake.h(ev('https://evil.example/')), /Untrusted IPC sender/);
  assert.deepEqual(calls, []);
  fake.on('autobot:getVersion', () => calls.push('on'));
  assert.equal(fake.o(ev('https://evil.example/')), undefined);
  assert.deepEqual(calls, []);
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'license-guard.js'), 'utf8');
  assert.match(src, /if \(!senderAllowed\(arguments\[0\]\)\) return Promise\.reject\(new Error\('Untrusted IPC sender'\)\);/);
});

// Audit 4 Dec (Antigravity): content windows, the pop-up backstop and the in-app browser's "open outside".
function fakeWin() {
  const on = {}; let openHandler = null; const prevented = [];
  return {
    on, prevented, get openHandler() { return openHandler; },
    webContents: { on: (n, f) => { on[n] = f; }, setWindowOpenHandler: (f) => { openHandler = f; } },
    fire(n, url) { const ev = { preventDefault: () => prevented.push(url) }; on[n](ev, url); },
  };
}

test('an artifact window keeps to its own document; an extension window keeps to its own pages', () => {
  const opened = []; const shell = { openExternal: (u) => { opened.push(u); return Promise.resolve(); } };
  const art = fakeWin(); ws.lockContentWindow(art, {}, shell);
  for (const u of ['file:///etc/passwd', 'https://evil.example/', 'javascript:alert(1)', 'data:text/html,x']) art.fire('will-navigate', u);
  assert.deepEqual(art.prevented, ['file:///etc/passwd', 'https://evil.example/', 'javascript:alert(1)', 'data:text/html,x']);
  assert.deepEqual(opened, ['https://evil.example/'], 'a web link goes to the browser, nothing else does');
  assert.deepEqual(art.openHandler({ url: 'vscode://file/x' }), { action: 'deny' });
  const ext = fakeWin(); ws.lockContentWindow(ext, { origin: 'chrome-extension://abc' }, shell);
  ext.fire('will-navigate', 'chrome-extension://abc/options.html');
  ext.fire('will-navigate', 'chrome-extension://other/x.html');
  ext.fire('will-redirect', 'file:///tmp/x.html');
  assert.deepEqual(ext.prevented, ['chrome-extension://other/x.html', 'file:///tmp/x.html']);
  const wx = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-windows-extensions.js'), 'utf8');
  // hunt 43: the artifact window's links go through artifactLinkShell (a real click or a yes), still locked before load
  assert.match(wx, /lockContentWindow\(win, \{\}, artifactLinkShell\(win, linkState\)\);\s*win\.loadURL\('data:text\/html/);
  assert.match(wx, /lockContentWindow\(win, \{ origin: /);
  // the preloads these windows name exist (they were pointed at electron/ipc/ by mistake)
  for (const f of ['artifact-preload.js', 'extension-preload.js']) {
    assert.match(wx, new RegExp(`path\\.join\\(__dirname, '\\.\\.', '${f.replace('.', '\\.')}'\\)`));
    assert.ok(fs.existsSync(path.join(ROOT, 'electron', f)), f);
  }
});

test('no pop-up becomes a bare window; the in-app browser cannot hand out other schemes', async () => {
  const opened = []; const shell = { openExternal: (u) => { opened.push(u); return Promise.resolve(); } };
  let hook = null; const app = { on: (n, f) => { if (n === 'web-contents-created') hook = f; } };
  ws.installPopupBackstop(app, shell);
  const mk = (type) => { let h = null; return { getType: () => type, setWindowOpenHandler: (f) => { h = f; }, get h() { return h; } }; };
  const w = mk('window'); hook({}, w);
  assert.deepEqual(w.h({ url: 'https://akroncode.dev/' }), { action: 'deny' });
  assert.deepEqual(w.h({ url: 'file:///Applications/Calculator.app' }), { action: 'deny' });
  assert.deepEqual(opened, ['https://akroncode.dev/']);
  const v = mk('webview'); hook({}, v); assert.equal(v.h, null, 'the in-app browser keeps its own pop-up handling');
  // a refused openExternal is a handled rejection (never an unhandled one in main)
  const sh2 = { openExternal: () => Promise.resolve() }; ws.guardShellOpenExternal(sh2);
  const p = sh2.openExternal('smb://host/share'); await new Promise((r) => setImmediate(r)); await assert.rejects(p, /Blocked/);
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  const h = src.slice(src.indexOf("ipcMain.handle('autobot:browserOpenExternal'"));
  assert.ok(h.indexOf('isSafeExternalUrl(url)') > 0 && h.indexOf('isSafeExternalUrl(url)') < h.indexOf("spawn('/usr/bin/open'"), 'checked before Brave is started');
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /winSec\.installPopupBackstop\(app, shell\);/);
  const ext = fs.readFileSync(path.join(ROOT, 'electron', 'extensionhost.js'), 'utf8');
  assert.match(ext, /only http and https pages can be opened/);
});

test('About: License and Trademarks open in a read-only window of the app (the files live inside app.asar)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'ipc', 'ipc-windows-extensions.js'), 'utf8');
  assert.doesNotMatch(src, /shell\.openPath\(lp\)|shell\.openPath\(tp\)/);
  assert.match(src, /showTextDocWindow\('Akron Code License', path\.join\(__dirname, '\.\.', '\.\.', 'LICENSE\.md'\)\)/);
  assert.match(src, /showTextDocWindow\('Akron Code Trademarks', path\.join\(__dirname, '\.\.', '\.\.', 'TRADEMARKS\.md'\)\)/);
  const fn = src.slice(src.indexOf('function showTextDocWindow'), src.indexOf('// Quick Entry window'));
  assert.match(fn, /javascript: false/);
  assert.match(fn, /sandbox: true/);
  assert.match(fn, /default-src 'none'/);
  assert.match(fn, /lockContentWindow\(w, \{\}, shell\)/);
});
