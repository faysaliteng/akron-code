'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 45: feature-surface fixes (dropped file paths, BugBot trust, notepads, terminal refs, keybindings,
// IME Enter, notification click, voice).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('1: preload exposes webUtils.getPathForFile; filesToAttachments uses it with a File.path fallback; folders get a notice', () => {
  const pre = read('electron/preload.js');
  assert.match(pre, /webUtils/);
  assert.match(pre, /getPathForFile:\s*\(file\)\s*=>[^\n]*webUtils\.getPathForFile\(file\)/);
  const h = read('src/utils/appHelpers.jsx');
  assert.match(h, /export function pathOfFile\(f\)[\s\S]{0,400}window\.autobot\.getPathForFile\(f\)[\s\S]{0,200}f\.path/);
  assert.doesNotMatch(h.slice(h.indexOf('export async function filesToAttachments'), h.indexOf('export async function filesToAttachments') + 2500), /path: f\.path/);
  assert.match(h, /A folder cannot be attached by dropping/);
  const ib = read('src/components/chat/InputBarView.jsx');
  assert.match(ib, /webkitGetAsEntry[\s\S]{0,200}isDirectory[\s\S]{0,300}filesToAttachments\(files, \{ dirNames \}\)/);
});

const bb = require('../electron/bugbot-relay');
const prPayload = (over = {}) => ({ action: 'opened', number: 7, pull_request: { number: 7, head: { sha: 'a', repo: { full_name: 'ada/demo' } }, base: { sha: 'b', repo: { full_name: 'ada/demo' } } }, repository: { full_name: 'ada/demo' }, ...over });
const commentPayload = (assoc, body = '/review') => ({ action: 'created', issue: { number: 3, pull_request: {} }, comment: { body, author_association: assoc }, repository: { full_name: 'ada/demo' } });

test('2: BugBot comment trigger needs OWNER/MEMBER/COLLABORATOR; fork PRs are not auto-reviewed', () => {
  for (const a of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.ok(bb.triggerOf('issue_comment', commentPayload(a)), a);
  for (const a of ['NONE', 'CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', '', undefined]) {
    assert.equal(bb.triggerOf('issue_comment', commentPayload(a)), null, String(a));
    assert.match(bb.skipReason('issue_comment', commentPayload(a)), /not an owner, member or collaborator/);
  }
  assert.ok(bb.triggerOf('pull_request', prPayload()));
  const fork = prPayload({ pull_request: { number: 7, head: { sha: 'a', repo: { full_name: 'eve/demo' } }, base: { sha: 'b', repo: { full_name: 'ada/demo' } } } });
  assert.equal(bb.triggerOf('pull_request', fork), null);
  assert.match(bb.skipReason('pull_request', fork), /from a fork/);
  const gone = prPayload({ pull_request: { number: 7, head: { sha: 'a', repo: null }, base: { sha: 'b', repo: { full_name: 'ada/demo' } } } });
  assert.equal(bb.triggerOf('pull_request', gone), null);
  assert.equal(bb.skipReason('pull_request', prPayload()), '');
});

test('3: BugBot fetches from the remote whose URL matches the repository, not "origin"', async () => {
  const { execFileSync } = require('node:child_process');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt45-bb-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/eve/fork.git']);
    execFileSync('git', ['-C', dir, 'remote', 'add', 'upstream', 'git@github.com:ada/demo.git']);
    assert.equal(await bb.remoteNameFor(dir, 'ada/demo'), 'upstream');
    assert.equal(await bb.remoteNameFor(dir, 'Eve/Fork'), 'origin');
    assert.equal(await bb.remoteNameFor(dir, 'nobody/else'), 'origin');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const src = read('electron/bugbot-relay.js');
  assert.doesNotMatch(src, /'--no-tags', 'origin'/);
});

test('4: NotepadsPage open() and rename() stop when the save failed', () => {
  const s = read('src/components/notepads/NotepadsPage.jsx');
  // Hunt 59 (r1, item 20): open() first takes its request number (a later click wins), then flushes.
  assert.match(s, /const open = useCallback\(async \(n\) => \{\s*(const req = openSeq\.current\.next\(\);\s*)?if \(!\(await flush\(\)\)\) return;/);
  assert.match(s, /if \(!\(await flush\(\)\)\) return;[^\n]*\n\s*const r = await api\.notepadsRename/);
});

test('5: TerminalPanel unregisters reader/searcher/inserter on cleanup', () => {
  const s = read('src/ide/TerminalPanel.jsx');
  assert.match(s, /registerReader\(ptyId, null\)[\s\S]{0,200}registerSearch\(ptyId, null\)[\s\S]{0,200}registerInserter\(ptyId, null\)/);
  assert.match(s, /if \(fn == null\) delete readersRef\.current\[id\]/);
  assert.match(s, /if \(addon == null\) delete searchersRef\.current\[id\]/);
  assert.match(s, /if \(fn == null\) delete insertersRef\.current\[id\]/);
});

test('6: keybindings reject bare keys (import + main-process sanitize), keep modifier chords and F-keys', async () => {
  const K = await import(pathToFileURL(path.join(ROOT, 'src', 'ide', 'keybindings.js')).href);
  for (const ok of ['Cmd+T', 'Ctrl+Alt+S', 'F5', 'F24', 'Shift+F5', 'Shift+Cmd+T']) assert.equal(K.isSafeChord(ok), true, ok);
  for (const bad of ['T', 'Shift+T', 'Escape', 'Enter', 'Space', 'F25', 'Shift+Enter', '']) assert.equal(K.isSafeChord(bad), false, bad);
  const r = K.importVsCodeKeybindings([
    { key: 'cmd+t', command: 'workbench.action.quickOpen' },
    { key: 'g', command: 'workbench.action.gotoLine' },
    { key: 'shift+g', command: 'workbench.action.files.save' },
  ], 'darwin');
  assert.equal(r.bindings.quickOpen, 'Cmd+T');
  assert.equal(r.bindings.goToLine, undefined);
  assert.equal(r.bindings.save, undefined);
  assert.deepEqual(r.unsupported.map((u) => u.reason), ['needs Ctrl, Alt or Cmd', 'needs Ctrl, Alt or Cmd']);
  const kb = require('../electron/keybindings');
  assert.deepEqual(kb.sanitize({ a1: 'T', b1: 'Shift+T', c1: 'Escape', d1: 'Cmd+T', e1: 'F5', f1: 'Ctrl+Alt+S', g1: null }), { d1: 'Cmd+T', e1: 'F5', f1: 'Ctrl+Alt+S', g1: null });
});

test('7: JumpPalette and AppModals ignore Enter while an IME composes', () => {
  assert.match(read('src/components/palette/JumpPalette.jsx'), /e\.key === 'Enter' && !e\.isComposing && e\.keyCode !== 229/);
  assert.match(read('src/features/AppModals.jsx'), /e\.key === 'Enter' && !\(e\.nativeEvent && e\.nativeEvent\.isComposing\) && e\.keyCode !== 229/);
});

test('8: a notification click with no window is parked and delivered once the new window loads; the Notification stays referenced until close', async () => {
  const { createNotificationService } = require('../electron/notifications');
  const created = [];
  class N { constructor(o) { this.o = o; this.h = {}; created.push(this); } on(e, f) { this.h[e] = f; } show() {} }
  let win = null;
  const sent = [];
  const svc = createNotificationService({
    platform: 'linux', env: { DISPLAY: ':0' }, appRoot: ROOT, NotificationClass: N, appMod: {},
    getWindows: () => (win ? [win] : []), getMainWindow: () => win, focusMainWindow: () => null,
  });
  assert.equal(svc.notify({ title: 't', body: 'b', convId: 'conv_9', kind: 'agent' }).shown, true);
  assert.equal(svc._activeCount(), 1, 'kept while shown (no 60 s timer)');
  created[0].h.click();
  assert.deepEqual(svc._pendingClick(), { type: 'notificationClick', convId: 'conv_9', kind: 'agent' });
  assert.equal(svc._activeCount(), 0);
  win = { isDestroyed: () => false, isVisible: () => true, webContents: { isLoading: () => false, send: (ch, m) => sent.push([ch, m]) } };
  assert.equal(svc.deliverPendingClick(win), true);
  assert.deepEqual(sent, [['autobot:event', { type: 'notificationClick', convId: 'conv_9', kind: 'agent' }]]);
  assert.equal(svc._pendingClick(), null);
  // 'close' releases the reference.
  svc.notify({ title: 't2', body: 'b' });
  assert.equal(svc._activeCount(), 1);
  created[1].h.close();
  assert.equal(svc._activeCount(), 0);
  assert.doesNotMatch(read('electron/notifications.js'), /setTimeout\(\(\) => \{\s*activeNotifications\.delete/);
});

test('9: voice-io decodes whisper output as UTF-8; the gateway key check compares the parsed hostname', () => {
  assert.match(read('electron/voice-io.js'), /child\.stdout\.setEncoding\('utf8'\)/);
  const f = read('electron/ipc/ipc-features.js');
  assert.doesNotMatch(f, /\/openai\\\.com\|groq\\\.com\|127\\\.0\\\.0\\\.1:3001\/i\.test\(String\(p\.baseURL\)\)/);
  assert.match(f, /host === 'openai\.com' \|\| host\.endsWith\('\.openai\.com'\)/);
  assert.match(f, /host === '127\.0\.0\.1' && port === '3001'/);
});

test('10: notepad names reject Windows reserved names and trailing dots/spaces', () => {
  const np = require('../electron/notepads');
  for (const bad of ['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt9', 'con.txt', 'NUL.md.bak', 'aux.x', 'name.', 'name ..', 'a..b']) assert.equal(np.cleanName(bad), '', bad);
  for (const ok of ['console', 'com10', 'COM0', 'lpt', 'notes', 'my.notes', 'conx', 'Release-checklist', 'con-1']) assert.equal(np.cleanName(ok), ok, ok);
  assert.equal(np.cleanName('plan.md'), 'plan');
  assert.equal(np.cleanName('con.md'), '');
});

test('main.js: renderer ready delivers a parked notification click; MCP stays up while the app keeps running; only the dev server origin is an app page', () => {
  const m = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(m, /flushDeepLink\(w\); try \{ notificationService\.deliverPendingClick\(w\); \} catch/);
  assert.match(m, /if \(process\.platform !== 'darwin' && !keepTray\) \{ mcp\.disconnectAll\(\); quitGuard\.confirm\(\); app\.quit\(\); \}/);
  assert.doesNotMatch(m, /\^https\?:\\\/\\\/\(127\\\.0\\\.0\\\.1\|localhost\)/, 'any localhost page is no longer an app page');
  assert.match(m, /new URL\(u\)\.origin === devOrigin/);
});
