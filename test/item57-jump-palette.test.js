'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 57f: the Cmd+J jump palette: items from chats, branches, PRs and ports, and their ranking.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'components', 'palette', 'jumpRank.js')).href);
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const wsMap = {
  '/w/shop': { top: '/w/shop', repo: '/w/shop', name: 'shop', branch: 'main', primary: true },
  '/w/shop-fix-login': { top: '/w/shop-fix-login', repo: '/w/shop', name: 'shop', branch: 'fix/login', primary: false },
};
const convs = [
  { id: 'c1', title: 'Fix the login redirect', cwd: '/w/shop-fix-login', updatedAt: 3000 },
  { id: 'c2', title: 'Add checkout tests', cwd: '/w/shop', updatedAt: 2000 },
  { id: 'c3', title: 'Old login notes', cwd: '/w/shop', updatedAt: 9000, archived: true },
];
const prs = [{ top: '/w/shop-fix-login', branch: 'fix/login', pr: { number: 42, title: 'Fix login redirect loop', url: 'https://example.test/pr/42', draft: true }, summary: { overall: 'passed' } }];
const ports = [{ port: 5173, command: 'node', cwd: '/w/shop' }, { port: 0 }];

test('items: every chat, one branch per worktree (with its latest chat), open PRs and ports', async () => {
  const { buildJumpItems } = await load();
  const items = buildJumpItems({ convs, wsMap, prs, ports });
  const kinds = items.reduce((m, i) => ({ ...m, [i.kind]: (m[i.kind] || 0) + 1 }), {});
  assert.deepEqual(kinds, { chat: 3, branch: 2, pr: 1, port: 1 });
  const fix = items.find((i) => i.key === 'branch:/w/shop-fix-login');
  assert.equal(fix.label, 'fix/login');
  assert.equal(fix.convId, 'c1', 'a branch opens its most recent chat');
  const main = items.find((i) => i.key === 'branch:/w/shop');
  assert.equal(main.convId, 'c2', 'archived chats are not where a branch jumps to');
  assert.match(main.sub, /main checkout/);
  const pr = items.find((i) => i.kind === 'pr');
  assert.equal(pr.label, '#42 Fix login redirect loop');
  assert.equal(pr.sub, 'fix/login · draft · checks passed');
  const port = items.find((i) => i.kind === 'port');
  assert.equal(port.url, 'http://localhost:5173');
  assert.equal(port.label, 'localhost:5173');
});

test('match score: whole > start > word start > inside > letters in order > none', async () => {
  const { matchScore } = await load();
  const s = (t, q) => matchScore(t, q);
  assert.ok(s('login', 'login') > s('login page', 'login'));
  assert.ok(s('login page', 'login') > s('fix login', 'login'));
  assert.ok(s('fix login', 'login') > s('relogin', 'login'));
  assert.ok(s('relogin', 'login') > s('l-o-g-i-n', 'login'));
  assert.ok(s('l-o-g-i-n', 'login') > 0);
  assert.equal(s('checkout', 'login'), 0);
  assert.equal(s('', 'x'), 0);
  assert.equal(s('anything', ''), 1);
});

test('ranking: every word must match; the label counts more; ties go chat, branch, PR, port, then recency', async () => {
  const { buildJumpItems, rankJump } = await load();
  const items = buildJumpItems({ convs, wsMap, prs, ports });
  const top = rankJump(items, 'login');
  assert.equal(top[0].key, 'chat:c1', 'equal scores (login at a word start): the chat first');
  assert.ok(top.findIndex((i) => i.kind === 'branch') < top.findIndex((i) => i.kind === 'pr'), 'then the branch, then the PR');
  assert.ok(top.findIndex((i) => i.key === 'chat:c3') > top.findIndex((i) => i.key === 'chat:c1'), 'archived chats go lower');
  assert.deepEqual(rankJump(items, 'login redirect').map((i) => i.key), ['chat:c1', 'pr:https://example.test/pr/42']);
  const empty = rankJump(items, '');
  assert.equal(empty[0].key, 'chat:c1', 'no query: the most recent live chat first');
  assert.equal(empty[empty.length - 1].kind, 'chat', 'the archived chat is last');
  assert.deepEqual(rankJump(items, 'zzz'), []);
});

test('query prefixes narrow to one kind: "pr 42", "#42", ":5173", "branch fix"', async () => {
  const { buildJumpItems, rankJump, parseQuery } = await load();
  const items = buildJumpItems({ convs, wsMap, prs, ports });
  assert.deepEqual(parseQuery('pr 42'), { kind: 'pr', words: ['42'] });
  assert.deepEqual(parseQuery(':5173'), { kind: 'port', words: ['5173'] });
  assert.deepEqual(parseQuery('#42'), { kind: 'pr', words: ['#42'] });
  assert.deepEqual(parseQuery('pr'), { kind: '', words: ['pr'] }, 'a lone word is a search, not a filter');
  assert.deepEqual(rankJump(items, 'pr 42').map((i) => i.kind), ['pr']);
  assert.deepEqual(rankJump(items, '#42').map((i) => i.kind), ['pr']);
  assert.deepEqual(rankJump(items, ':5173').map((i) => i.kind), ['port']);
  assert.deepEqual(rankJump(items, 'branch fix').map((i) => i.label), ['fix/login']);
  // Hand test 5 Dec: a lone "branch" showed nothing. It lists every branch first, and is still a search.
  const lone = rankJump(items, 'branch');
  const branches = items.filter((i) => i.kind === 'branch').length;
  assert.ok(branches > 0);
  assert.deepEqual(lone.slice(0, branches).map((i) => i.kind), Array(branches).fill('branch'));
});

test('the jump palette gets chats with their folders (kept in session settings), so their branches show', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /<AgentHub convs=\{sidebarConvs\}/);
});

test('PR lookups: only worktrees on a branch, most recent first, capped', async () => {
  const { prLookupTops } = await load();
  assert.deepEqual(prLookupTops(wsMap, convs), ['/w/shop', '/w/shop-fix-login']);
  assert.deepEqual(prLookupTops(wsMap, convs, 1), ['/w/shop']);
  assert.deepEqual(prLookupTops({ '/x': { top: '/x', branch: '' } }, [{ id: 'a', cwd: '/x' }]), []);
});

test('ports: only processes inside a project folder, never agent CLIs or Akron itself', () => {
  const { portsForFolders } = require('../electron/jump-targets');
  const rows = [
    { pid: 10, port: 5173, cwd: '/w/shop', command: 'node' },
    { pid: 10, port: 5173, cwd: '/w/shop', command: 'node' },
    { pid: 11, port: 3001, cwd: '/', command: 'FreeLLMAPI' },
    { pid: 12, port: 8000, cwd: '/w/shop/api', command: 'python3' },
    { pid: 13, port: 9229, cwd: '/w/shop', command: 'claude' },
    { pid: 14, port: 7000, cwd: '/w/other', command: 'node' },
    { pid: 99, port: 8766, cwd: '/w/shop', command: 'node' },
  ];
  const out = portsForFolders(rows, ['/w/shop'], { selfPid: 99 });
  assert.deepEqual(out.map((p) => p.port), [5173, 8000]);
  assert.equal(out[1].command, 'python3');
});

test('wired: Cmd+J opens the palette outside the IDE; it searches past sessions and can resume one', () => {
  const hub = read('src', 'components', 'inbox', 'AgentHub.jsx');
  assert.match(hub, /matchesShortcut\(e, 'jumpTo'\)/, 'the chord from Settings › Shortcuts (Mod+J by default)');
  assert.match(hub, /querySelector\('\.ide-workbench'\)/, 'the IDE keeps Cmd+J for its terminal');
  const pal = read('src', 'components', 'palette', 'JumpPalette.jsx');
  assert.match(pal, /sessionSearch\(term/);
  assert.match(pal, /Resume in new chat/);
  assert.match(pal, /jumpPorts\(folders\)/);
  assert.match(pal, /gitPrStatus\(\{ cwd: top \}\)/);
  const pre = read('electron', 'preload.js');
  for (const ch of ['jumpPorts', 'sessionSearch', 'sessionResume']) assert.match(pre, new RegExp(`${ch}: \\(`));
  assert.match(read('electron', 'main.js'), /require\('\.\/ipc\/ipc-agent-hub'\)\(\{ ipcMain \}\)/);
});

test('an empty list says what is missing for a whole kind, and the palette uses it', async () => {
  const { emptyNote } = await load();
  assert.equal(emptyNote(''), 'No chats yet.');
  assert.match(emptyNote('ports'), /No local ports are being served/);
  assert.match(emptyNote('prs'), /No open pull requests/);
  assert.match(emptyNote('branch'), /No branches yet/);
  assert.equal(emptyNote('pr 12'), 'No pull request matches “12”.');
  assert.equal(emptyNote('zzqx'), 'Nothing matches “zzqx”.');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'palette', 'JumpPalette.jsx'), 'utf8');
  assert.match(src, /\{emptyNote\(q\)\}/);
});

test('a resting pointer never steals the selection: rows follow the mouse only when it moves', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'palette', 'JumpPalette.jsx'), 'utf8');
  assert.doesNotMatch(src, /onMouseEnter=\{\(\) => setSel/);
  assert.match(src, /onMouseMove=\{\(e\) => pointerMoved\(e\) && setSel\(i\)\}/);
  assert.match(src, /const pointerMoved = usePointerMoved\(\);/); // what it does: resting-mouse.test.js
});

test('the palette is anchored near the top so later results do not move the rows', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'palette', 'JumpPalette.jsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'agent-hub.css'), 'utf8');
  assert.match(src, /className="modal-overlay jump-overlay"/);
  assert.match(css, /\.jump-overlay \{ align-items: flex-start; padding-top: 14vh; \}/);
});

test('a lone kind word does not pull in chats by scattered letters, only by the word itself', async () => {
  const { rankJump } = await load();
  const items = [
    { kind: 'chat', key: 'c1', label: 'Akron Browser Bot task: open httpbin.org/forms/post', sub: 'video-tip', at: 2 },
    { kind: 'chat', key: 'c2', label: 'Review the prs list for the release', sub: 'video-tip', at: 1 },
  ];
  const out = rankJump(items, 'prs').map((x) => x.key);
  assert.deepEqual(out, ['c2']);
  assert.deepEqual(rankJump(items, 'httpbn').map((x) => x.key), ['c1'], 'letters in order still work for other words');
});

test('asking for a kind with nothing in it says so above past-session matches ("#12" hand test 5 Dec)', async () => {
  const { asksForKind, emptyNote } = await load();
  for (const q of ['#12', ':5173', 'pr 12', 'ports', 'branch fix']) assert.equal(asksForKind(q), true, q);
  for (const q of ['', 'report', '12 times', 'fix the login']) assert.equal(asksForKind(q), false, q);
  assert.equal(emptyNote('#12'), 'No pull request matches “#12”.');
  assert.equal(emptyNote(':5173'), 'No port matches “5173”.');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'palette', 'JumpPalette.jsx'), 'utf8');
  assert.match(src, /!ranked\.length && asksForKind\(q\) && \(sessions\.length > 0 \|\| past\.busy\) && <p className="muted jump-empty">\{emptyNote\(q\)\}<\/p>/);
});
