'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 54: sidebar controls like the Claude desktop app (group by, sort by,
// show, sections, mark unread, fork, nest under / detach, single-key
// shortcuts) and the menu that is never clipped by the list (fixed to the window).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const esm = () => import(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'sidebarView.js'));
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

const convs = [
  { id: 'a', title: 'Beta', ts: 10, updatedAt: 50, folder: 'Work', messages: [{ role: 'assistant', content: 'ok' }] },
  { id: 'b', title: 'alpha', ts: 30, updatedAt: 40, messages: [{ role: 'assistant', tools: [{ name: 'Edit' }] }] },
  { id: 'c', title: 'Gamma', ts: 20, updatedAt: 60, archived: true, messages: [] },
  { id: 'd', title: 'Delta', ts: 40, updatedAt: 20, parentId: 'a', messages: [{ role: 'assistant', error: 'quota' }] },
  { id: 'e', title: 'Echo', ts: 50, updatedAt: 10, pinned: true, messages: [{ role: 'user', content: 'hi' }] },
];

test('view settings: defaults, cleaning, remembered', async () => {
  const v = await esm();
  assert.deepStrictEqual(v.normalizeView(null), { groupBy: 'project', sortBy: 'updated', showArchived: false, showSubchats: true, hiddenStatus: [] });
  assert.deepStrictEqual(v.normalizeView({ groupBy: 'x', sortBy: 'name', hiddenStatus: ['done', 'bogus'] }).hiddenStatus, ['done']);
  assert.strictEqual(v.normalizeView({ groupBy: 'x' }).groupBy, 'project');
  const mem = new Map(); const store = { getItem: (k) => mem.get(k) || null, setItem: (k, val) => mem.set(k, val) };
  v.saveView({ groupBy: 'status', sortBy: 'name' }, store);
  assert.strictEqual(v.loadView(store).groupBy, 'status');
  assert.strictEqual(v.isDefaultView(v.loadView(store)), false);
  assert.strictEqual(v.isDefaultView(v.DEFAULT_VIEW), true);
});

test('status, order and the Show filter', async () => {
  const v = await esm();
  const ctx = { running: new Set(['e']), waiting: new Set() };
  assert.deepStrictEqual(convs.map((c) => v.statusOf(c, ctx)), ['done', 'review', 'other', 'blocked', 'working']);
  assert.deepStrictEqual(v.sortConvs(convs, 'updated').map((c) => c.id), ['e', 'c', 'a', 'b', 'd'], 'pinned first, then newest activity');
  assert.deepStrictEqual(v.sortConvs(convs, 'created').map((c) => c.id), ['e', 'd', 'b', 'c', 'a']);
  assert.deepStrictEqual(v.sortConvs(convs, 'name').map((c) => c.id), ['e', 'b', 'a', 'd', 'c'], 'case does not matter');
  assert.deepStrictEqual(v.visibleConvs(convs, {}, ctx).map((c) => c.id), ['a', 'b', 'd', 'e'], 'archived hidden by default');
  assert.deepStrictEqual(v.visibleConvs(convs, { showArchived: true, showSubchats: false }, ctx).map((c) => c.id), ['a', 'b', 'c', 'e']);
  assert.deepStrictEqual(v.visibleConvs(convs, { hiddenStatus: ['done', 'review'] }, ctx).map((c) => c.id), ['d', 'e']);
});

test('group by section, status and none', async () => {
  const v = await esm();
  const ctx = { running: new Set(), waiting: new Set(['b']) };
  const shown = v.visibleConvs(convs, {}, ctx);
  const bySection = v.groupFlat(shown, { groupBy: 'section' }, { sections: ['Work', 'Empty'], ...ctx });
  assert.deepStrictEqual(bySection.map((g) => [g.label, g.convs.map((c) => c.id)]), [['Work', ['a']], ['Empty', []], ['No section', ['e', 'b', 'd']]]);
  const byStatus = v.groupFlat(shown, { groupBy: 'status' }, ctx);
  assert.deepStrictEqual(byStatus.map((g) => [g.status, g.convs.map((c) => c.id)]), [['blocked', ['b', 'd']], ['done', ['a']], ['other', ['e']]]);
  assert.deepStrictEqual(v.groupFlat(shown, { groupBy: 'none', sortBy: 'name' }, ctx).map((g) => g.convs.map((c) => c.id)), [['e', 'b', 'a', 'd']]);
});

test('nest under: never itself or its own sub-chats; search by title', async () => {
  const v = await esm();
  const tree = [{ id: 'p' }, { id: 'k', parentId: 'p' }, { id: 'g', parentId: 'k' }, { id: 'x', title: 'Other' }, { id: 'z', title: 'Old', archived: true }];
  assert.deepStrictEqual(v.nestTargets(tree, 'p').map((c) => c.id), ['x'], 'not itself, its child or grandchild, nor archived');
  assert.deepStrictEqual(v.nestTargets(tree, 'g').map((c) => c.id).sort(), ['k', 'p', 'x']);
  assert.deepStrictEqual(v.nestTargets(tree, 'g', 'oth').map((c) => c.id), ['x']);
  assert.deepStrictEqual(v.nestTargets([{ id: 'a', title: 'In the folder', cwd: '/x/astrology-site' }, { id: 'b', title: 'Other' }], 'b', 'astro').map((c) => c.id), ['a'], 'the folder name matches too');
  assert.deepStrictEqual(v.MENU_KEYS, { p: 'pin', u: 'unread', r: 'rename', f: 'fork', a: 'archive', d: 'delete' });
});

test('wired: the menus are fixed to the window and carry every Claude-app item', () => {
  const src = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  assert.match(src, /const style = \{ position: 'fixed'/, 'the row menu is fixed, not clipped by the list');
  assert.match(src, /window\.addEventListener\('scroll', onScroll, true\)/, 'closes when the list scrolls');
  assert.match(src, /Math\.abs\(a\.el\.getBoundingClientRect\(\)\.top - a\.top\) < 8\) return;/, 'a tiny scroll does not close it');
  assert.match(src, /maxHeight: Math\.max\(160, r\.top - 56\)/, 'never over the title bar');
  assert.match(src, /projects follow Sort by/);
  for (const label of ['Open in split view', 'Mark as unread', 'Rename…', '<span>Fork</span>', 'Move to section', 'Nest under', 'Detach to top level', '<span>Select…</span>', "'Archive'", '<span>Delete</span>', 'Group by', 'Sort by', "row('show', 'Show'", 'New section', 'Reset to defaults', 'View all', 'Archived chats', 'Sub-chats']) {
    assert.ok(src.includes(label), `menu has ${label}`);
  }
  assert.match(src, /const act = MENU_KEYS\[String\(e\.key \|\| ''\)\.toLowerCase\(\)\];/);
  assert.match(src, /if \(c\.unread\) patchConv\(c\.id, \{ unread: false \}\);/, 'opening a chat marks it read');
  const app = read('src', 'App.jsx');
  assert.match(app, /onForkConv=\{\(cid\) => \{ const src = convsRef\.current\.find/);
  assert.match(app, /onViewAll=\{\(\) => \{ setPanel\('search'\); \}\}/);
  assert.match(read('src', 'styles', 'workspace-tree.css'), /\.conv-menu-pop\.fixed \{ position: fixed;/);
});

// ---- Item 54, second pass (5 Dec): Group by Branch, Open in new window, Run elsewhere,
// sections moved up and down with their own +, folds remembered.

test('group by branch: one group per repository branch, then folders, then chats with no folder', async () => {
  const v = await esm();
  assert.deepStrictEqual(v.GROUP_BY.map((g) => g.id), ['project', 'branch', 'section', 'status', 'none']);
  assert.strictEqual(v.normalizeView({ groupBy: 'branch' }).groupBy, 'branch');
  const wsMap = {
    '/r/app': { repo: '/r/app', top: '/r/app', name: 'app', branch: 'main', primary: true },
    '/r/app-wt': { repo: '/r/app', top: '/r/app-wt', name: 'app', branch: 'feature/login' },
    '/r/app/src': { repo: '/r/app', top: '/r/app', name: 'app', branch: 'main', primary: true },
    '/r/old': { repo: '/r/old', top: '/r/old', name: 'old', detached: true },
  };
  assert.deepStrictEqual(v.branchOf({ cwd: '/r/app-wt' }, wsMap), { key: 'branch:/r/app#feature/login', label: 'app · feature/login', branch: 'feature/login' });
  assert.strictEqual(v.branchOf({ cwd: '/r/old' }, wsMap).label, 'old · detached HEAD');
  assert.deepStrictEqual(v.branchOf({ cwd: '/home/me/notes/' }, wsMap), { key: 'dir:/home/me/notes/', label: 'notes', branch: '' });
  assert.deepStrictEqual(v.branchOf({}, wsMap), { key: 'nobranch', label: 'No folder', branch: '' });
  const list = [
    { id: 'a', title: 'A', cwd: '/r/app', updatedAt: 50 },
    { id: 'b', title: 'B', cwd: '/r/app/src', updatedAt: 40 },
    { id: 'c', title: 'C', cwd: '/r/app-wt', updatedAt: 60 },
    { id: 'd', title: 'D', updatedAt: 70 },
    { id: 'e', title: 'E', cwd: 'C:\\work\\site', updatedAt: 30 },
  ];
  const g = v.groupFlat(list, { groupBy: 'branch' }, { wsMap });
  assert.deepStrictEqual(g.map((x) => [x.label, x.convs.map((c) => c.id)]), [
    ['app · feature/login', ['c']], ['app · main', ['a', 'b']], ['site', ['e']], ['No folder', ['d']],
  ], 'one branch for the main checkout and its sub-folder; a Windows folder by its name; no folder last');
  assert.deepStrictEqual(v.groupFlat(list, { groupBy: 'branch', sortBy: 'name' }, { wsMap }).map((x) => x.label), ['app · feature/login', 'app · main', 'site', 'No folder']);
  assert.deepStrictEqual(v.groupFlat(list, { groupBy: 'branch' }).map((x) => x.label), ['app-wt', 'app', 'src', 'site', 'No folder'], 'before the map is read: by folder, newest first');
});

test('sections move up and down; folds are remembered (only the folded ones)', async () => {
  const v = await esm();
  assert.deepStrictEqual(v.moveSection(['Work', 'Home', 'Ideas'], 'Home', -1), ['Home', 'Work', 'Ideas']);
  assert.deepStrictEqual(v.moveSection(['Work', 'Home', 'Ideas'], 'Home', 1), ['Work', 'Ideas', 'Home']);
  assert.deepStrictEqual(v.moveSection(['Work', 'Home'], 'Work', -1), ['Work', 'Home'], 'the first cannot go up');
  assert.deepStrictEqual(v.moveSection(['Work', 'Home'], 'Home', 1), ['Work', 'Home'], 'the last cannot go down');
  assert.deepStrictEqual(v.moveSection(['Work'], 'Nope', 1), ['Work']);
  const mem = new Map(); const store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, val) => mem.set(k, val) };
  assert.deepStrictEqual(v.loadFolded(store), {});
  v.saveFolded({ 'folder:Work': true, 'wt:/r/app': true, '/r/old': false }, store);
  assert.deepStrictEqual(JSON.parse(mem.get(v.FOLD_KEY)), { 'folder:Work': true, 'wt:/r/app': true });
  assert.deepStrictEqual(v.loadFolded(store), { 'folder:Work': true, 'wt:/r/app': true });
  mem.set(v.FOLD_KEY, '[1,2]'); assert.deepStrictEqual(v.loadFolded(store), {}, 'a damaged value is ignored');
  mem.set(v.FOLD_KEY, '{bad'); assert.deepStrictEqual(v.loadFolded(store), {});
});

test('run elsewhere: this computer, SSH hosts (saved and from the SSH config, once each) and remote servers', async () => {
  const v = await esm();
  assert.deepStrictEqual(v.envChoices(null).map((e) => [e.kind, e.label, e.on]), [['local', 'This computer', true]]);
  const st = {
    active: { kind: 'ssh', id: 'vm1' },
    sshProfiles: [{ id: 'vm1', name: 'Ubuntu VM', host: '10.211.55.4', username: 'dev', remoteCwd: '/home/dev/app' }],
    sshConfigHosts: [{ id: 'vm1', name: 'dup', host: 'x' }, { id: 'build', name: 'build', host: 'build.lan' }],
    remoteProfiles: [{ id: 'r1', name: 'Office server', url: 'https://office.example:9477' }],
  };
  const list = v.envChoices(st);
  assert.deepStrictEqual(list.map((e) => [e.kind, e.id, e.label, e.sub, e.on]), [
    ['local', null, 'This computer', '', false],
    ['ssh', 'vm1', 'Ubuntu VM', 'dev@10.211.55.4', true],
    ['ssh', 'build', 'build', 'build.lan', false],
    ['remote', 'r1', 'Office server', 'https://office.example:9477', false],
  ]);
  assert.strictEqual(list[1].cwd, '/home/dev/app');
});

test('wired: Open in new window, Run elsewhere, section actions, new chat into a section, folds saved', () => {
  const src = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  for (const label of ['Open in new window', 'Run elsewhere', 'Run this chat on', 'Add an SSH host, VM or server…', 'Move section up', 'Move section down', 'data-testid="section-new-chat"']) {
    assert.ok(src.includes(label), `has ${label}`);
  }
  assert.match(src, /window\.autobot\.openChatWindow\(c\.id\)/);
  assert.match(src, /window\.autobot\.envSetActive\(env\.kind === 'local' \? \{ kind: 'local' \} : \{ kind: env\.kind, id: env\.id, cwd: env\.cwd \|\| '' \}\)/);
  assert.match(src, /new CustomEvent\('akron:open-settings', \{ detail: \{ section: 'environments' \} \}\)/);
  assert.match(src, /useState\(\(\) => loadFolded\(\)\)/);
  assert.match(src, /useEffect\(\(\) => \{ saveFolded\(collapsedGroups\); \}, \[collapsedGroups\]\);/);
  // A new chat from a section's + lands in that section once its first message is sent; opening another chat cancels it.
  assert.match(src, /window\.addEventListener\('akron:draft-chat-created', on\)/);
  assert.match(src, /useEffect\(\(\) => \{ if \(activeId\) sectionDraftRef\.current = ''; \}, \[activeId\]\);/);
  assert.match(src, /moveTo\(\[sectionAssign\.id\], sectionAssign\.name\);/);
  assert.match(src, /groupFlat\(shownConvs, view, \{ sections: folders, running: runningSet, waiting: waitingPermissionConvIds, wsMap \}\)/);
  assert.match(read('src', 'App.jsx'), /window\.dispatchEvent\(new CustomEvent\('akron:draft-chat-created', \{ detail: \{ convId \} \}\)\)/);
  const wm = read('electron', 'window-modes.js');
  assert.match(wm, /ipcMain\.handle\('autobot:openChatWindow', \(e, convId\) => \{/);
  assert.match(wm, /url: 'akron:\/\/chat\/' \+ encodeURIComponent\(id\)/);
  assert.match(read('electron', 'preload.js'), /openChatWindow: \(convId\) => ipcRenderer\.invoke\('autobot:openChatWindow', convId\)/);
});
