'use strict';
require('./helpers/seal-home');
// Hunt 59 (round 21, group r2): renderer fixes. Pure helpers live in src/utils/r2-guards.js; the
// wiring is checked on the component source.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const guards = () => import('../src/utils/r2-guards.js');

test('1 mind map: file HTML never reaches the view as markup (img onerror, script, raw tags)', async () => {
  const { safeMindmapTransform, stripUnsafeHtml } = await guards();
  const { Transformer } = await import('markmap-lib');
  const md = '# Repo <b>x</b>\n## <img src=x onerror=alert(1)>\n- <script>alert(1)</script>\n- **bold** `src/a.js:3` [l](javascript:alert(1))';
  const { root } = safeMindmapTransform(new Transformer(), md);
  const all = [];
  const walk = (n) => { all.push(n.content); (n.children || []).forEach(walk); };
  walk(root);
  const html = all.join('\n');
  assert.doesNotMatch(html, /<img|<script|<b>/i, html);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, 'shown as text');
  assert.match(html, /<strong>bold<\/strong>/, 'markdown formatting stays');
  assert.match(html, /<code>src\/a\.js:3<\/code>/, 'file links still clickable');
  // The DOM-free fallback keeps only attribute-free inline tags and safe links.
  assert.equal(stripUnsafeHtml('<code onclick="x()">a</code><iframe src=x></iframe>'), '<code>a</code>&lt;iframe src=x&gt;&lt;/iframe&gt;');
  assert.equal(stripUnsafeHtml('<a href="javascript:alert(1)">x</a>'), '<a>x</a>');
  const view = read('src/ide/MindMapView.jsx');
  assert.match(view, /safeMindmapTransform\(transformer, markdown/, 'the view renders through the safe transform');
  assert.match(view, /DOMPurify\.sanitize/, 'and sanitizes every node with DOMPurify');
  assert.match(view, /mine === loadSeqRef\.current/, 'a late load for an older folder is dropped');
});

test('2 migration: the Settings import passes the chats already here, never known: {}', async () => {
  const { claudeImportKnown } = await guards();
  const known = claudeImportKnown(
    [{ id: 'cc-1', importedFrom: { tool: 'claude-code', mtimeMs: 100 } }, { id: 'x', importedFrom: { tool: 'cursor', mtimeMs: 5 } }, null],
    [{ id: 'cc-2', importedFrom: { tool: 'claude-code', mtimeMs: 200 } }, { id: 'cc-1', importedFrom: { tool: 'claude-code', mtimeMs: 50 } }],
  );
  assert.deepEqual(known, { 'cc-1': 100, 'cc-2': 200 });
  // Main skips a session whose file has not changed since that time, so a continued chat is not replaced.
  const ci = require('../electron/claude-import');
  assert.equal(typeof ci.importSessionsAsync, 'function');
  const src = read('src/components/settings/MigrationWizard.jsx');
  assert.doesNotMatch(src, /claudeImportRun\(\{ known: \{\} \}\)/);
  assert.match(src, /claudeImportRun\(\{ known \}\)/);
  assert.match(src, /dbGetConv/, 'without the open list it reads the database copies of the scanned ids');
});

test('3 agent changes: rows keyed by absolute path; tracked discards and Undo All ask; failures surface', async () => {
  const { changeItems, ipcOk, ipcError } = await guards();
  const items = changeItems('/w', { isRepo: true, staged: [], unstaged: [{ relPath: 'a/index.js' }], untracked: [{ relPath: 'n.txt' }] }, [
    { path: '/w/a/index.js', name: 'index.js', relPath: 'a/index.js', dirty: true },
    { path: '/w/b/index.js', name: 'index.js', dirty: true },
  ]);
  assert.equal(items.length, 3, 'two index.js files no longer collide');
  const b = items.find((i) => i.path === '/w/b/index.js');
  assert.equal(b.relPath, 'b/index.js', 'a dirty tab gets its folder-relative path, not its bare name');
  assert.equal(items.find((i) => i.path === '/w/a/index.js').dirty, true);
  assert.throws(() => ipcOk({ ok: false, errors: ['x: no changes'] }), /x: no changes/);
  assert.equal(ipcError({ ok: true }), '');
  const src = read('src/ide/AgentChangesPanel.jsx');
  assert.match(src, /Discard the changes to \{name\}\?/);
  assert.match(src, /Undo all \{count\} changed files\?/);
  assert.match(src, /ideGitStage\(\{ cwd, files: \[it\.path\] \}\)/, 'staging sends the absolute path');
  assert.match(src, /key=\{it\.path\}/);
  assert.equal((src.match(/catch \(e\)/g) || []).length >= 4, true, 'every action catches and reports');
});

test('4 teammates: the board is keyed by teammate and a stale item list is dropped', async () => {
  const { createRequestGate } = await guards();
  const g = createRequestGate();
  const a = g.next();
  const b = g.next();
  assert.equal(a(), false, 'the answer for the teammate shown before is dropped');
  assert.equal(b(), true);
  g.close();
  assert.equal(b(), false, 'nothing lands after unmount');
  const page = read('src/components/teammates/TeammatesPage.jsx');
  assert.match(page, /<TeammateBoard key=\{sel\.id\}/);
  assert.match(page, /<TeammateActivity key=\{sel\.id\}/);
  const home = read('src/components/teammates/TeammateHome.jsx');
  assert.match(home, /if \(mine !== seqRef\.current\) return;/);
  assert.match(home, /<ItemCard key=\{`\$\{t\.id\}:\$\{i\.n\}`\}/);
});

test('5 search: Replace All only for the results of the exact query on screen, after a confirm', async () => {
  const { searchKey, canReplaceAll } = await guards();
  const kFoo = searchKey({ cwd: '/w', query: 'foo' });
  const kFoobar = searchKey({ cwd: '/w', query: 'foobar' });
  const shown = { key: kFoo, matches: [{ relPath: 'a.js' }] };
  assert.equal(canReplaceAll(shown, kFoo), true);
  assert.equal(canReplaceAll(shown, kFoobar), false, 'old results while the box says foobar: refused');
  assert.equal(canReplaceAll({ key: kFoo, matches: [] }, kFoo), false);
  assert.notEqual(searchKey({ cwd: '/w', query: 'foo', isRegex: true }), kFoo, 'options are part of the key');
  const src = read('src/ide/SearchPanel.jsx');
  assert.match(src, /window\.confirm\(ask\)/);
  assert.match(src, /if \(mine !== seqRef\.current\) return;/, 'an older search answer is dropped');
});

test('6 exclude globs: a trailing slash ("dist/", "node_modules/") matches the folder at any depth', async () => {
  const { excludeMatcher, globToRegExp } = await import('../src/editorPrefs.js');
  const m = excludeMatcher(['dist/', 'node_modules/', '/build/', 'src/gen/']);
  assert.equal(m('dist/a.js'), true);
  assert.equal(m('pkg/dist/a.js'), true);
  assert.equal(m('a/node_modules/x/y.js'), true);
  assert.equal(m('build/x'), true);
  assert.equal(m('a/build/x'), false, 'a leading slash still anchors to the root');
  assert.equal(m('src/gen/q.js'), true);
  assert.equal(m('distx/a.js'), false);
  assert.equal(globToRegExp('/'), null);
});

test('7 notebook: unreadable text is reported (never saved over), ids made unique, outside text re-read', async () => {
  // The parser stays in NotebookPane.jsx between safeParseNotebook and the component (as notebook-rehunt36 reads it).
  const src = read('src/ide/NotebookPane.jsx');
  const a = src.indexOf('function safeParseNotebook');
  const b = src.indexOf('export function NotebookPane');
  const { parseNotebook, notebookNeedsReload, notebookKernel } = new Function(src.slice(a, b) + '; return { parseNotebook, notebookNeedsReload, notebookKernel };')();
  assert.equal(parseNotebook('{not json').ok, false);
  assert.equal(parseNotebook('').ok, true, 'a new empty file is fine');
  assert.equal(parseNotebook('{"cells": "x"}').ok, false);
  const r = parseNotebook(JSON.stringify({ cells: [{ id: 'a', cell_type: 'code', source: ['x'] }, { id: 'a', cell_type: 'code', source: 'y' }, { cell_type: 'markdown', source: 'z' }], metadata: { kernelspec: { name: 'javascript' } } }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.nb.cells.map((c) => c.id), ['a', 'a_2', 'cell_2']);
  assert.equal(notebookKernel(r.nb), 'javascript');
  assert.equal(notebookNeedsReload({ path: 'n.ipynb', content: 'B', lastPath: 'n.ipynb', lastText: 'A' }), true, 'the agent rewrote it');
  assert.equal(notebookNeedsReload({ path: 'n.ipynb', content: 'A', lastPath: 'n.ipynb', lastText: 'A' }), false, 'our own edit');
  assert.match(src, /!parseFailedRef\.current/, 'an unreadable file is never written back');
  assert.match(src, /\[tab\?\.path, tab\?\.content, tab\?\.savedContent\]/);
  assert.match(src, /Could not restart the kernel/);
});

test('8 /reset asks first, with the number of chats it would delete', async () => {
  const { resetConfirmText } = await guards();
  assert.match(resetConfirmText([1, 2, 3]), /\{count\} conversations/);
  assert.match(resetConfirmText([1]), /only conversation/);
  const src = read('src/hooks/slashCommands.jsx');
  const at = src.indexOf("case 'reset':");
  const body = src.slice(at, src.indexOf('break;', src.indexOf('clearMemory();', at)));
  assert.ok(body.indexOf('window.confirm') > 0 && body.indexOf('window.confirm') < body.indexOf('clearMemory();'), 'confirm comes before the wipe');
});

test('9 terminal: only the first shell the panel opens replays the saved buffer', () => {
  const src = read('src/ide/TerminalPanel.jsx');
  assert.match(src, /initialBuffer=\{t\.restored \? t\.buffer : \(t\.seedBuffer \? initialBuffer : ''\)\}/);
  assert.match(src, /createTab\(false, '', \{ seed: true \}\)/, 'the initial create seeds');
  assert.equal((src.match(/seed: true/g) || []).length, 1, 'no other path seeds a new shell');
  assert.match(src, /releaseTabRef\.current\(t\.id\)/, 'the unmount cleanup does not rerun on a scope change');
});

test('10 settings sync: adopted values move the sent copy, so they are not echoed back', async () => {
  const { adoptSyncedSettings } = await guards();
  const { changedKeysSince } = await import('../src/utils/settingsPersistence.js');
  const extract = (x) => ({ ...(x || {}) });
  const prev = { theme: 'dark', fontSize: 13, mine: 1 };
  const lastSent = { theme: 'dark', fontSize: 13, mine: 1 };
  const { next, sent } = adoptSyncedSettings(prev, { uiSettings: { fontSize: 15 }, theme: 'light' }, lastSent, { extract });
  assert.equal(next.fontSize, 15);
  assert.equal(next.theme, 'light');
  assert.equal(changedKeysSince(sent, extract(next)), null, 'nothing is sent back to main');
  const pending = adoptSyncedSettings({ ...prev, mine: 2 }, { uiSettings: { fontSize: 15 } }, lastSent, { extract });
  assert.deepEqual(changedKeysSince(pending.sent, extract(pending.next)), { mine: 2 }, 'a local change not yet sent still goes');
  assert.match(read('src/hooks/usePerConvSessionState.js'), /lastSentUiRef\.current = sent;/);
});

test('11 project memory, Drive search and sleeping worktrees drop late answers', () => {
  assert.match(read('src/features/ProjectMemorySection.jsx'), /if \(mine === seqRef\.current\) setData\(next\)/);
  const modals = read('src/features/AppModals.jsx');
  assert.match(modals, /if \(mine !== searchSeqRef\.current\) return;/);
  assert.match(modals, /setFiles\(r\.files \|\| \[\]\); setErr\(''\);/, 'a success clears the old error');
  assert.match(modals, /!isComposingEvent\(e\)\) \{ e\.preventDefault\(\); submit\(text\)/, 'QuestionModal Enter has the IME check');
  assert.match(read('src/components/worktrees/WorktreeActions.jsx'), /if \(mine === seqRef\.current\) setList/);
});

test('12 inline edit: a failed refinement brings the earlier proposal back', () => {
  const src = read('src/ide/InlineEditWidget.jsx');
  assert.match(src, /const before = \{ proposed, hasProposal \};/);
  assert.equal((src.match(/restore\(\);/g) || []).length, 2, 'restored on failure and on a thrown error');
});

test('13 relative times and numbers follow the UI language; English wording unchanged', async () => {
  const intl = await import('../src/utils/intl.js');
  const { localizedAgo, compactAgo, relativeAgoShort } = await guards();
  intl.setAppLocale('de');
  try {
    assert.notEqual(localizedAgo(5 * 60000, '5 min ago'), '5 min ago');
    assert.match(relativeAgoShort(5 * 60000), /5/);
  } finally { intl.setAppLocale(''); }
  intl.setAppLocale('ar');
  try { assert.notEqual(compactAgo(3 * 3600000, '3h'), '3h'); } finally { intl.setAppLocale(''); }
  if (/^en/i.test(intl.appLocale())) assert.equal(localizedAgo(5 * 60000, '5 min ago'), '5 min ago');
  const wp = read('src/features/WorkspacePanels.jsx');
  assert.doesNotMatch(wp, /toLocaleString|toLocaleTimeString/);
  assert.match(wp, /tf\('Last ran \{when\}/);
  assert.doesNotMatch(read('src/components/teammates/TeammateHome.jsx'), /toLocaleString/);
  assert.doesNotMatch(read('src/components/settings/StorageSection.jsx'), /toFixed/);
  assert.match(read('src/components/sidebar/sidebarView.js'), /localeCompare\(String\(b\.title \|\| 'Untitled'\), uiLocale\(\)/);
});

test('14 popover: kept inside the window on both edges, and mirrored in right-to-left', async () => {
  const { popoverPosition } = await guards();
  const rect = { left: 4, right: 60, top: 700, bottom: 724 };
  const p = popoverPosition({ rect, vw: 400, vh: 740, width: 360, height: 200, align: 'right' });
  assert.ok(p.left >= 8 && p.left + 360 <= 400 - 8 + 1, JSON.stringify(p));
  const q = popoverPosition({ rect: { left: 340, right: 396, top: 700, bottom: 724 }, vw: 400, vh: 740, width: 360, height: 200, align: 'left' });
  assert.ok(q.left + 360 <= 392, 'no overflow on the right edge');
  const side = popoverPosition({ rect: { left: 300, right: 390, top: 600, bottom: 620 }, vw: 1000, vh: 740, width: 200, height: 100, place: 'right', rtl: true });
  assert.equal(side.left, 300 - 6 - 200, 'beside the anchor on its start side in RTL');
  const tall = popoverPosition({ rect, vw: 400, vh: 300, width: 100, height: 600 });
  assert.equal(tall.bottom, 8);
  assert.match(read('src/components/statusbar/Popover.jsx'), /addEventListener\('resize', measure\)/);
});

test('15 phone link: a poll in flight does not undo the switch; failures shown', () => {
  const phone = read('src/components/settings/PhoneLinkCard.jsx');
  assert.match(phone, /mine === seqRef\.current\) setSt\(s\)/, 'a poll in flight does not undo the switch');
  assert.match(phone, /setErr\(\(e && e\.message\) \|\| String\(e\)\)/);
});

test('16 Paradev: typed fields are not replaced by the status refresh; a failed save is shown', () => {
  const pd = read('src/components/settings/ParadevIntegrationCard.jsx');
  assert.match(pd, /!touchedRef\.current\.orgId/);
  assert.match(pd, /saved && saved\.ok === false/);
});

test('17 paid providers: a custom name never takes a built-in id', async () => {
  const { uniqueCustomProviderId } = await guards();
  assert.equal(uniqueCustomProviderId('OpenRouter', ['openrouter', 'openai']), 'openrouter-2');
  assert.equal(uniqueCustomProviderId('OpenAI', ['openrouter', 'openai', 'openai-2']), 'openai-3');
  assert.equal(uniqueCustomProviderId('My Gateway', ['openrouter']), 'my-gateway');
  assert.equal(uniqueCustomProviderId('!!!', [], () => 'custom-x'), 'custom-x');
  const src = read('src/components/settings/OrchPaidProvidersPanel.jsx');
  assert.match(src, /uniqueCustomProviderId\(draftName, providers\.map/);
  assert.match(src, /if \(sameSelection\)/, 'a save does not move a selection the user changed meanwhile');
});

test('18 settings cards: failures shown; sync device named for this computer', async () => {
  const { thisDeviceName } = await guards();
  assert.equal(thisDeviceName('MacIntel'), 'Mac');
  assert.equal(thisDeviceName('Win32'), 'Windows PC');
  assert.equal(thisDeviceName('Linux x86_64'), 'Linux computer');
  const ys = read('src/components/settings/YourServerSection.jsx');
  assert.doesNotMatch(ys, /deviceName: 'Mac'|\(this Mac\)/);
  assert.match(read('src/components/settings/InstructionsFileCard.jsx'), /Not saved/);
  assert.match(read('src/components/settings/NetworkPrivacyCard.jsx'), /The change was not saved/);
  assert.match(read('src/components/settings/StorageSection.jsx'), /setTimeout\(\(\) => setConfirm\(''\), 5000\)/);
});

test('19 folders and problems: cleaned folder names match; warning counts agree', async () => {
  const { deleteFolder, renameFolder } = await import('../src/components/sidebar/convFolders.js');
  const convs = [{ id: 1, folder: 'Work  ' }, { id: 2, folder: 'Other' }];
  assert.equal(deleteFolder(['Work'], convs, 'Work').convs[0].folder, undefined);
  assert.equal(renameFolder(['Work'], convs, 'Work', 'Jobs').convs[0].folder, 'Jobs');
  assert.match(read('src/ide/ProblemsPanel.jsx'), /severity !== 'error'/);
  assert.match(read('src/ide/ProblemsPanel.jsx'), /split\(\/\[\\\\\/\]\/\)/);
});

test('20 slash notes: diff fences hold backticks; titles are shown as text', async () => {
  const { fenceFor, mdInlineText } = await guards();
  assert.equal(fenceFor('a ``` b'), '````');
  assert.equal(fenceFor('plain'), '```');
  assert.equal(mdInlineText('**x** [y]'), '\\*\\*x\\*\\* \\[y\\]');
  assert.doesNotMatch(read('src/hooks/useSessionRuns.js'), /setScrolledAway/, 'the end of a turn moves no reader, in any chat (1.8.65)');
});
