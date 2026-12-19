'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 59 group r0 (round 21): renderer fixes. One test per finding: pure helpers in src/utils/r0-hunt59.js
// run here directly; the wiring in each component is checked on its source text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const src = (...p) => fs.readFileSync(path.join(ROOT, 'src', ...p), 'utf8');

function loadModule(rel) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src', rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}
const H = loadModule('utils/r0-hunt59.js');

test('1. browser: a remounted webview (Keep cookies switch) is bound again; the switch reopens each tab where it is', () => {
  const map = {};
  const a = { n: 'old' }; const b = { n: 'new' };
  assert.equal(H.webviewNeedsBind(map, 't1', a), true);
  map.t1 = a;
  assert.equal(H.webviewNeedsBind(map, 't1', a), false, 'the same element is bound once');
  assert.equal(H.webviewNeedsBind(map, 't1', b), true, 'a new element under the same tab id is bound');
  assert.equal(H.webviewNeedsBind(map, 't1', null), false);
  const v = src('components', 'browser', 'BrowserPaneView.jsx');
  assert.match(v, /if \(!webviewNeedsBind\(webviews\.current, id, el\)\) return;/);
  assert.doesNotMatch(v, /if \(!el \|\| webviews\.current\[id\]\) return;/);
  const toggle = v.slice(v.indexOf('const toggleCookies'), v.indexOf('const importCookies'));
  assert.match(toggle, /delete webviews\.current\[tid\]/);
  assert.match(toggle, /launch: t\.url \|\| t\.launch/);
});

test('2. automations: the suggester gets only user text, read through a ref, and late answers are dropped', () => {
  const convs = [
    { id: 'c1', messages: [
      { role: 'user', content: 'run the nightly test suite and report failures' },
      { role: 'assistant', content: 'x'.repeat(5000) },
      { role: 'tool', content: 'big output' },
      { role: 'user', content: [{ type: 'text', text: 'check open pull requests' }, { type: 'image', data: 'AAAA'.repeat(1000) }] },
    ] },
    { id: 'c2', messages: [{ role: 'assistant', content: 'only an answer' }] },
  ];
  const slim = H.slimConvsForSuggest(convs);
  assert.deepEqual(slim, [{ id: 'c1', messages: [
    { role: 'user', content: 'run the nightly test suite and report failures' },
    { role: 'user', content: 'check open pull requests' },
  ] }]);
  assert.equal(H.slimConvsForSuggest([{ id: 'x', messages: [{ role: 'user', content: 'y'.repeat(9000) }] }])[0].messages[0].content.length, 2000);
  const g = H.createLatestGate();
  const first = g.next(); const second = g.next();
  assert.equal(g.isLatest(first), false);
  assert.equal(g.isLatest(second), true);
  for (const f of ['AutomationsView.jsx', 'ProactiveDashboard.jsx']) {
    const s = src('components', f);
    assert.match(s, /proactiveSuggest\(\{ convs: slimConvsForSuggest\(convsRef\.current\) \}\)/, f);
    assert.doesNotMatch(s, /\}, \[convs\]\);/, f + ': no callback keyed on the chat list');
  }
});

test('3. IME: Enter while composing does not start an AI edit, save a queued edit, jump a match or submit a code', () => {
  assert.equal(H.findKeyAction({ key: 'Enter', nativeEvent: { isComposing: true } }), null);
  assert.equal(H.findKeyAction({ key: 'Enter', keyCode: 229 }), null);
  const checks = [
    ['MediaDocCard.jsx', /e\.key === 'Enter' && !isComposingEvent\(e\) && aiEditPrompt\.trim\(\)/],
    ['MessageQueueTray.jsx', /if \(e\.nativeEvent\?\.isComposing \|\| e\.keyCode === 229\) return;\n\s*if \(e\.key === 'Enter' && !e\.shiftKey\)/],
    ['CodeReviewPane.jsx', /if \(isComposingEvent\(e\)\) return;[^\n]*\n\s*if \(e\.key === 'Enter'\) jumpMatch/],
    ['CliLoginModal.jsx', /e\.key === 'Enter' && !isComposingEvent\(e\)\) \{ e\.preventDefault\(\); submitCode\(\);/],
  ];
  for (const [f, re] of checks) assert.match(src('components', f), re, f);
});

test('4. git accounts: rejected sign-in calls end the spinner; the device poll stops with the form', () => {
  const s = src('components', 'GitAccounts.jsx');
  for (const call of ['gitAccountAdd', 'gitAccountGhCli', 'gitAccountDeviceStart', 'gitAccountDevicePoll']) {
    assert.match(s, new RegExp(`try \\{ [a-z] = await api\\(\\)\\.${call}\\(`), call + ' is inside try');
  }
  assert.match(s, /if \(flow !== flowRef\.current \|\| !mountedRef\.current\) return; \/\/ closed or switched/);
  assert.match(s, /mountedRef\.current = false; stopPoll\(\);/);
  assert.match(s, /stopPoll\(\); setDevice\(null\);/, 'a provider switch drops the device code');
  assert.match(s, /if \(!mountedRef\.current\) return;\n\s*setBusy\(''\);/);
});

test('5. automations: save/toggle/delete catch failures, and delete asks first', () => {
  const s = src('components', 'AutomationsView.jsx');
  const submit = s.slice(s.indexOf('let r = null;'), s.indexOf("setTab('yours');"));
  assert.match(submit, /\} finally \{\n\s*setBusy\(false\);/);
  const remove = s.slice(s.indexOf('const remove = async (t)'), s.indexOf('const loadTaskRuns = async'));
  assert.match(remove, /window\.confirm\(tf\('Delete the automation "\{name\}"\?/);
  assert.match(remove, /catch \(e\) \{\n\s*setRunError/);
  assert.match(s, /onClick=\{\(\) => remove\(t\)\}/);
  const toggle = s.slice(s.indexOf('const toggle = async (t)'), s.indexOf('const remove = async'));
  assert.match(toggle, /try \{[\s\S]*catch \(e\)/);
});

test('6. automations: the backdrop closes only on a press and release on it, and a changed form asks first', () => {
  const bd = { id: 'backdrop' }; const inner = { id: 'textarea' };
  assert.equal(H.isBackdropDismiss(bd, bd, bd), true);
  assert.equal(H.isBackdropDismiss(inner, bd, bd), false, 'a selection released outside the dialog');
  assert.equal(H.isBackdropDismiss(bd, inner, bd), false);
  assert.notEqual(H.automationFormKey({ name: 'a', prompt: 'p' }), H.automationFormKey({ name: 'a', prompt: 'p2' }));
  assert.equal(H.automationFormKey({ name: 'a' }), H.automationFormKey({ name: 'a', description: '', prompt: '', triggers: [] }));
  const s = src('components', 'AutomationsView.jsx');
  assert.match(s, /isBackdropDismiss\(down, e\.target, e\.currentTarget\)\) requestCloseModal\(\)/);
  assert.match(s, /formKeyNow !== formOpenKeyRef\.current && !window\.confirm/);
  assert.doesNotMatch(s, /onClick=\{\(\) => setModalOpen\(false\)\}/);
});

test('7. slack: a failed save keeps the typed token and secret', () => {
  assert.equal(H.slackSaveAccepted({ ok: false, error: 'bad secret' }), false);
  assert.equal(H.slackSaveAccepted(null), false);
  assert.equal(H.slackSaveAccepted({ ok: true, botToken: '••••abcd' }), true);
  const s = src('components', 'EventTriggerFields.jsx');
  const save = s.slice(s.indexOf('const save = async'), s.indexOf('const set = (k)'));
  assert.ok(save.indexOf('slackSaveAccepted(r)') > -1 && save.indexOf('slackSaveAccepted(r)') < save.indexOf('load(r)'), 'error check before load');
});

test('8. browser find bar: X and the toolbar toggle close it (clearing highlights); Enter / Shift+Enter step; Escape closes', () => {
  assert.equal(H.findKeyAction({ key: 'Enter' }), 'next');
  assert.equal(H.findKeyAction({ key: 'Enter', shiftKey: true }), 'prev');
  assert.equal(H.findKeyAction({ key: 'Escape' }), 'close');
  assert.equal(H.findKeyAction({ key: 'a' }), null);
  const v = src('components', 'browser', 'BrowserPaneView.jsx');
  assert.match(v, /aria-label="Close" title="Close" onClick=\{closeFind\}/);
  assert.match(v, /onClick=\{\(\) => \{ if \(findOpen\) closeFind\(\); else setFindOpen\(true\); \}\}/);
  assert.match(v, /onKeyDown=\{onFindKeyDown\}/);
  assert.match(v, /wv\.findInPage\(findText, \{ findNext: false, forward \}\)/, 'stepping continues the session');
});

test('9. project trust: a failed or declined Allow keeps the card with a message', () => {
  assert.equal(H.trustApproveOutcome(null, new Error('ipc down')).action, 'keep');
  assert.match(H.trustApproveOutcome(null, new Error('ipc down')).error, /ipc down/);
  assert.equal(H.trustApproveOutcome({ ok: false, error: 'Untrusted renderer origin' }).action, 'keep');
  assert.equal(H.trustApproveOutcome({ ok: true, declined: true, changed: [], pending: [{}] }).action, 'keep');
  assert.deepEqual(H.trustApproveOutcome({ ok: true, changed: [{ kind: 'mcp' }], pending: [{ kind: 'mcp', name: 'x' }] }), { action: 'again', items: [{ kind: 'mcp', name: 'x' }] });
  assert.equal(H.trustApproveOutcome({ ok: true, approved: [{}], changed: [], pending: [] }).action, 'clear');
  const s = src('components', 'ProjectTrustCard.jsx');
  assert.doesNotMatch(s, /catch \(_\) \{\}/);
  assert.match(s, /if \(out\.action === 'keep'\) \{ setError\(out\.error\); return; \}/);
});

test('10. media card: an older studioInspect answer never overwrites a newer one', () => {
  const s = src('components', 'MediaDocCard.jsx');
  const insp = s.slice(s.indexOf('const inspect = ('), s.indexOf('useEffect(() => {\n    inspect('));
  assert.match(insp, /const n = gate\.next\(\);/);
  assert.match(insp, /if \(!gate\.isLatest\(n\)\) return;/);
});

test('11. media studio: Delete removes the file the card shows and only on a yes from the main process', () => {
  assert.deepEqual(H.mediaDeleteTarget({ id: 'orig', path: '/w/a.png' }, '/w/a-nobg.png'), { id: '', path: '/w/a-nobg.png' });
  assert.deepEqual(H.mediaDeleteTarget({ id: 'orig', path: '/w/a.png' }, '/w/a.png'), { id: 'orig', path: '/w/a.png' });
  assert.deepEqual(H.mediaDeleteTarget({ id: 'orig', path: '/w/a.png' }), { id: 'orig', path: '/w/a.png' });
  const s = src('components', 'MediaStudioView.jsx');
  assert.match(s, /onDelete=\{\(shownPath\) => handleDeleteItem\(item, shownPath\)\}/);
  assert.match(s, /if \(!res \|\| res\.ok === false\) \{ if \(setError\)/);
  assert.match(s, /window\.confirm\(tf\('Remove this file from the media library\?'\)\)/);
});

test('12. rewind asks first and reports a failed rewind', () => {
  assert.equal(H.rewindFailureText({ ok: true, restored: 1 }), '');
  assert.equal(H.rewindFailureText({ ok: false, errors: ['EACCES: a.txt'] }), 'EACCES: a.txt');
  assert.equal(H.rewindFailureText(null), 'Rewind failed');
  const live = src('components', 'LiveProgress.jsx');
  const lr = live.slice(live.indexOf('const handleRewind = async (e)'), live.indexOf('return (\n    <div className="fcb-wrap">'));
  assert.ok(lr.indexOf('window.confirm(') > -1 && lr.indexOf('window.confirm(') < lr.indexOf('window.autobot.rewind('));
  assert.match(lr, /if \(failed\) \{ setRewindMsg\(failed\); return; \}/);
  const crp = src('components', 'CodeReviewPane.jsx');
  const cr = crp.slice(crp.indexOf('const handleRewind = async () =>'), crp.indexOf('const expandFoldStep'));
  assert.ok(cr.indexOf('window.confirm(') > -1 && cr.indexOf('window.confirm(') < cr.indexOf('window.autobot.rewind('));
  assert.match(cr, /catch \(e\) \{\n\s*setRewindWarn/);
});

test('13. browser: iframe navigations and failed iframe loads do not touch the tab; popups open only http(s)', () => {
  assert.equal(H.isSubFrameEvent({ isMainFrame: false }), true);
  assert.equal(H.isSubFrameEvent({ isMainFrame: true }), false);
  assert.equal(H.isSubFrameEvent({}), false, 'events without the flag are the page');
  assert.equal(H.popupUrlAction('https://example.com/x'), 'tab');
  for (const u of ['javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,hi', '']) assert.equal(H.popupUrlAction(u), 'drop', u);
  const v = src('components', 'browser', 'BrowserPaneView.jsx');
  assert.match(v, /'did-navigate-in-page', \(e\) => \{ if \(isSubFrameEvent\(e\)\) return;/);
  assert.match(v, /'did-fail-load', \(e\) => \{ if \(isSubFrameEvent\(e\)\) return;/);
  assert.match(v, /if \(popupUrlAction\(e\.url\) === 'tab'\) openTab\(e\.url\)/);
});

test('14. licence gate: a refresh that answers after a sign-in does not undo it', () => {
  const s = src('components', 'LicenseGate.jsx');
  assert.match(s, /if \(s1 && gate\.isLatest\(n\)\) setSt\(s1\);/);
  assert.match(s, /const signedIn = useCallback\(\(r\) => \{ gateRef\.current\.bump\(\); setSt\(r\); \}, \[\]\);/);
  assert.match(s, /<SignInScreen st=\{st\} onDone=\{signedIn\} \/>/);
  const g = H.createLatestGate();
  const n = g.next(); g.bump();
  assert.equal(g.isLatest(n), false, 'a sign-in makes every pending check stale');
});

test('15. counted labels are translatable (tf() templates or whole text nodes); ages follow the UI language', () => {
  assert.match(src('components', 'MessageQueueTray.jsx'), /\{queuePaused \? 'Queue paused' : 'Queued'\}\{` \(\$\{items\.length\}\)`\}/);
  assert.match(src('components', 'StatusBar.jsx'), /tf\('\{n\} needs you', \{ n: waiting \}\)/);
  assert.match(src('components', 'CodeReviewPane.jsx'), /tf\('\{i\} of \{n\}'/);
  assert.match(src('components', 'AutomationsView.jsx'), /tf\('Runs in \{path\}', \{ path: taskCwd \}\)/);
  assert.match(src('components', 'MissionControlPane.jsx'), /tf\('\{n\} done', \{ n: a\.done \}\)/);
  assert.match(src('components', 'LiveProgress.jsx'), /<>\{'Worked for'\}/);
  const nc = loadNotificationCenterRelTime();
  const realDoc = global.document;
  try {
    global.document = { documentElement: { lang: 'de' } };
    assert.doesNotMatch(nc(Date.now() - 5 * 60000), /m ago/, 'German age is not the English short form');
  } finally { if (realDoc === undefined) delete global.document; else global.document = realDoc; }
  assert.equal(nc(Date.now() - 5 * 60000), '5m ago', 'English keeps its short form');
  // The round's translations file (merged into src/locales by the lead) is checked when its folder is given.
  const stringsFile = process.env.R21_STRINGS_DIR ? path.join(process.env.R21_STRINGS_DIR, 'r21-strings-r0.json') : '';
  if (stringsFile && fs.existsSync(stringsFile)) {
    const d = JSON.parse(fs.readFileSync(stringsFile, 'utf8'));
    for (const [en, tr] of Object.entries(d)) for (const l of ['ar', 'bn', 'de', 'es', 'fr', 'hi', 'zh-CN']) assert.ok(tr[l], `${en} [${l}]`);
  }
});

function loadNotificationCenterRelTime() {
  const s = src('components', 'NotificationCenter.jsx');
  const start = s.indexOf('function uiLangOf()');
  const end = s.indexOf('function loadStoredNotifications');
  const code = esbuild.transformSync(s.slice(start, end).replace('export function formatRelativeTime', 'function formatRelativeTime') + '\nmodule.exports = formatRelativeTime;', { loader: 'js', format: 'cjs' }).code;
  const mod = { exports: {} };
  new Function('module', 'exports', code)(mod, mod.exports);
  return mod.exports;
}

test('16. dates and numbers follow the app language (no bare toLocaleString / toFixed in the touched spots)', () => {
  const a = src('components', 'AutomationsView.jsx');
  assert.doesNotMatch(a, /new Date\(t\.(nextRunAt|lastRunAt)\)\.toLocaleString\(\)/);
  assert.doesNotMatch(a, /new Date\(r\.startedAt\)\.toLocaleString\(\)/);
  assert.doesNotMatch(src('components', 'EventTriggerFields.jsx'), /toLocaleTimeString\(\)/);
  assert.doesNotMatch(src('components', 'MediaDocCard.jsx'), /\.toFixed\(1\)/);
  assert.doesNotMatch(src('components', 'LightSetup.jsx'), /\.toFixed\(1\)/);
  const live = src('components', 'LiveProgress.jsx');
  assert.doesNotMatch(live.slice(0, live.indexOf('const TOOL_VERBS')), /\.toFixed\(1\)/);
});

test('17. copy buttons report success only after the clipboard write worked', () => {
  const about = src('components', 'AboutSection.jsx');
  assert.match(about, /const ok = await copyTextToClipboard\(lines\)/);
  assert.match(about, /setNotice\(ok \? 'System diagnostics copied' : 'Copy failed'\)/);
  assert.doesNotMatch(about, /navigator\.clipboard\?\.writeText/);
  const nc = src('components', 'NotificationCenter.jsx');
  assert.match(nc, /p\.then\(\(\) => \{\n\s*setCopiedId\(it\.id\);/);
});

test('18. status bar: an older ports scan never overwrites a newer one', () => {
  const s = src('components', 'StatusBar.jsx');
  const lp = s.slice(s.indexOf('const loadPorts = useCallback'), s.indexOf('}, [api, projKey]);'));
  assert.ok(lp.indexOf('if (!gate.isLatest(n)) return;') > -1 && lp.indexOf('if (!gate.isLatest(n)) return;') < lp.indexOf('setPorts({ groups: (r && r.groups)'));
});

test('19. notifications: the hover flag is cleared when the toast goes away or the drawer opens', () => {
  const s = src('components', 'NotificationCenter.jsx');
  assert.match(s, /useEffect\(\(\) => \{\n\s*if \(!activeToast \|\| drawerOpen\) setToastHovered\(false\);\n\s*\}, \[activeToast, drawerOpen\]\);/);
});

test('20. smaller: logical CSS, a tutorial Escape that leaves inner dialogs alone, suggestion cadence label', () => {
  assert.match(src('components', 'CliLoginModal.jsx'), /style=\{\{ marginInlineStart: 'auto' \}\}/);
  assert.match(src('components', 'ProjectTrustCard.jsx'), /paddingInlineStart: 18/);
  const tut = src('components', 'InteractiveTutorialModal.jsx');
  assert.match(tut, /if \(e\.key !== 'Escape' \|\| e\.defaultPrevented \|\| e\.isComposing\) return;/);
  assert.match(tut, /if \(modal && !modal\.classList\.contains\('tutorial-overlay'\)\) return;/);
  const pd = src('components', 'ProactiveDashboard.jsx');
  assert.doesNotMatch(pd, /Daily @/);
  assert.match(pd, /cadenceLabel\(s\.cadence\)/);
  assert.match(pd, /catch \(e\) \{\n\s*setError\(\(e && e\.message\) \|\| 'Could not schedule this automation\.'\);/);
});
