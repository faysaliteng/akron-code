'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 50: Orca-style sidebar (project -> branch card -> agents), status bar
// with plan meters, and agent notification cards.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const esm = (...p) => import(path.join(__dirname, '..', ...p));

test('workspace map: main checkout and a worktree of one repository, with branches', async () => {
  const wm = require('../electron/workspace-map');
  wm._clear();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-wsmap-'));
  const repo = path.join(base, 'shop');
  const wt = path.join(base, 'shop-checkout');
  const plain = path.join(base, 'notes');
  fs.mkdirSync(repo); fs.mkdirSync(plain);
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  try {
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'one');
    git(repo, 'worktree', 'add', '-q', '-b', 'feature/checkout-v2', wt);
    fs.mkdirSync(path.join(repo, 'src'));
    const m = await wm.map([repo, wt, path.join(repo, 'src'), plain, 'relative/path', '']);
    const r = m[repo]; const w = m[wt];
    assert.ok(r && w, 'both are git');
    assert.strictEqual(r.primary, true);
    assert.strictEqual(w.primary, false);
    assert.strictEqual(r.repo, w.repo, 'same repository');
    assert.strictEqual(r.name, 'shop');
    assert.strictEqual(r.branch, 'main');
    assert.strictEqual(w.branch, 'feature/checkout-v2');
    assert.strictEqual(m[path.join(repo, 'src')].top, r.top, 'a subfolder belongs to its checkout');
    assert.strictEqual(m[plain], null, 'not a repository');
    assert.ok(!('relative/path' in m) || m['relative/path'] === null);
    // Unborn branch (no commit yet) still names the branch.
    const fresh = path.join(base, 'fresh'); fs.mkdirSync(fresh); git(fresh, 'init', '-q', '-b', 'trunk');
    assert.strictEqual((await wm.infoFor(fresh)).branch, 'trunk');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    wm._clear();
  }
});

test('tree helpers: short model names, branch cards, main checkout first', async () => {
  const t = await esm('src', 'components', 'sidebar', 'workspaceTree.js');
  assert.strictEqual(t.shortModel('claude-opus-5-5'), 'opus-5.5');
  assert.strictEqual(t.shortModel('claude-haiku-5-5-20261101'), 'haiku-5.5');
  assert.strictEqual(t.shortModel('anthropic/claude-sonnet-5-5'), 'sonnet-5.5');
  assert.strictEqual(t.shortModel('gpt-6-astra'), 'gpt-6-astra');
  assert.strictEqual(t.shortModel('grok-4.7-build-fast'), 'grok-4.7-build-fast');
  assert.strictEqual(t.shortModel(''), '');
  assert.strictEqual(t.convModel({ messages: [{ role: 'assistant', model: 'claude-opus-5-5' }, { role: 'user' }] }), 'claude-opus-5-5');
  assert.strictEqual(t.convModel({ model: 'gpt-6-astra', messages: [{ role: 'assistant', model: 'x' }] }), 'gpt-6-astra');
  const map = {
    '/r/shop': { top: '/r/shop', repo: '/r/shop', name: 'shop', branch: 'main', primary: true },
    '/r/shop/src': { top: '/r/shop', repo: '/r/shop', name: 'shop', branch: 'main', primary: true },
    '/w/shop-v2': { top: '/w/shop-v2', repo: '/r/shop', name: 'shop', branch: 'feature/v2', primary: false },
  };
  assert.strictEqual(t.projectKeyOf('/w/shop-v2', map), '/r/shop', 'a worktree groups under its repository');
  assert.strictEqual(t.projectKeyOf('/plain', map), '/plain');
  assert.strictEqual(t.projectLabelOf('/w/shop-v2', map, 'x'), 'shop');
  const convs = [
    { id: 'a', cwd: '/w/shop-v2', updatedAt: 30 },
    { id: 'b', cwd: '/r/shop', updatedAt: 10 },
    { id: 'c', cwd: '/r/shop/src', updatedAt: 20 },
  ];
  const cards = t.worktreesOf(convs, map);
  assert.deepStrictEqual(cards.map((k) => [k.branch, k.primary, k.convs.map((c) => c.id)]), [['main', true, ['b', 'c']], ['feature/v2', false, ['a']]]);
  assert.strictEqual(t.worktreesOf([{ id: 'x', cwd: '/plain' }], map), null, 'no git: plain rows');
  assert.strictEqual(t.cwdsKey([{ cwd: '/b' }, { cwd: '/a' }, { cwd: '/b' }], [{ cwd: '/c' }]), '/a\n/b\n/c');
});

test('status bar: plan meters as Orca shows them, memory', async () => {
  const sb = await esm('src', 'utils', 'statusBar.js');
  const now = Date.UTC(2026, 11, 2, 18, 0);
  assert.strictEqual(sb.untilText(now + 12 * 60000, now), '12m');
  assert.strictEqual(sb.untilText(now + (2 * 60 + 48) * 60000, now), '2h 48m');
  assert.strictEqual(sb.untilText(now + (4 * 24 + 6) * 3600000, now), '4d 6h');
  assert.strictEqual(sb.untilText(now - 1, now), '');
  const row = { windows: [
    { name: 'weekly', used: 0.59, resetAtMs: now + (4 * 24 + 6) * 3600000, status: 'allowed' },
    { name: '5-hour', used: 0.42, resetAtMs: now + (2 * 60 + 48) * 60000, status: 'allowed' },
  ] };
  const m = sb.accountMeter(row, now);
  assert.strictEqual(m.text, '42% 2h 48m · 59% 4d 6h', '5-hour first, then weekly');
  assert.strictEqual(m.used, 0.59);
  assert.strictEqual(m.hot, false);
  assert.strictEqual(sb.accountMeter({ windows: [{ name: '5-hour', used: 1, resetAtMs: now + 600000, status: 'rejected' }] }, now).text, 'at limit 10m');
  assert.strictEqual(sb.accountMeter({ windows: [{ name: '5-hour', used: 0.85, resetAtMs: 0 }] }, now).hot, true);
  assert.strictEqual(sb.memoryText(1.2 * 1024 ** 3), '1.2 GB');
  assert.strictEqual(sb.memoryText(840 * 1024 ** 2), '840 MB');
  assert.strictEqual(sb.memoryText(0), '');
});

test('agent cards: finished, failed and needs-you for chats not on screen; one per chat; they expire', async () => {
  const ac = await esm('src', 'utils', 'agentCards.js');
  const convs = [
    { id: 'a', title: 'Fix checkout', messages: [{ role: 'assistant', model: 'claude-opus-5-5', content: 'done' }] },
    { id: 'b', title: 'Tax rules', messages: [{ role: 'assistant', model: 'gpt-6-astra', error: 'Rate limited' }] },
    { id: 'c', title: 'On screen', messages: [{ role: 'assistant' }] },
    { id: 'd', title: 'Stopped', messages: [{ role: 'assistant', interrupted: true }] },
    { id: 'e', title: 'Deploy', messages: [] },
  ];
  const prev = { running: new Set(['a', 'b', 'c', 'd']), waiting: new Set() };
  const next = { running: new Set(), waiting: new Set(['e']) };
  const cards = ac.newCards(prev, next, convs, 'c', 1000);
  assert.deepStrictEqual(cards.map((k) => [k.convId, k.kind]), [['a', 'done'], ['b', 'failed'], ['e', 'needs-you']]);
  assert.strictEqual(cards[0].model, 'claude-opus-5-5');
  assert.strictEqual(cards[1].detail, 'Rate limited');
  let list = ac.mergeCards([], cards, 1000, next.waiting);
  assert.strictEqual(list.length, 3);
  list = ac.mergeCards(list, [{ ...cards[0], id: 'new', at: 5000 }], 5000, next.waiting);
  assert.strictEqual(list.filter((k) => k.convId === 'a').length, 1, 'one card per chat');
  list = ac.mergeCards(list, [], 1000 + ac.CARD_TTL_MS + 1, next.waiting);
  assert.deepStrictEqual(list.map((k) => k.convId).sort(), ['a', 'e'], 'b expired; a was renewed; needs-you stays while waiting');
  assert.deepStrictEqual(ac.mergeCards(list, [], 5000 + ac.CARD_TTL_MS + 1, new Set()).map((k) => k.convId), [], 'approval given: gone');
  assert.ok(ac.mergeCards([], Array.from({ length: 9 }, (_, i) => ({ id: String(i), convId: String(i), kind: 'done', at: 1 })), 2).length <= ac.MAX_CARDS);
});

test('plan usage is kept on disk so the status bar shows it at start', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pu-'));
  const prevHome = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  const pu = require('../electron/plan-usage');
  try {
    pu._reset();
    pu.record('claude:me', { unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1796220000 } } }, { now: 1796000000000 });
    assert.ok(fs.existsSync(path.join(home, 'plan-usage.json')));
    pu._reload();
    const rows = pu.list(1796000000001);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].windows[0].used, 0.42);
  } finally {
    pu._reset();
    if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('wired: sidebar asks for the map, App draws the status bar and the cards', () => {
  const side = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  assert.match(side, /api\.gitWorkspaceMap\(\{ cwds: folderKey\.split\('\\n'\) \}\)/);
  assert.match(side, /worktreesOf\(grp\.convs, wsMap\)/);
  assert.match(side, /className="conv-model"/);
  assert.match(read('electron', 'preload.js'), /gitWorkspaceMap: \(p\) => ipcRenderer\.invoke\('git:workspaceMap', p\)/);
  assert.match(read('electron', 'preload.js'), /appMemory: \(\) => ipcRenderer\.invoke\('autobot:appMemory'\)/);
  assert.match(read('electron', 'git-accounts.js'), /ht\('git:workspaceMap', \(p\) => require\('\.\/workspace-map'\)\.map\(p\.cwds\)\)/);
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /ipcMain\.handle\('autobot:appMemory'/);
  const app = read('src', 'App.jsx');
  assert.match(app, /<StatusBar\n/);
  assert.match(app, /<AgentCardStack\n/);
  assert.match(app, /import '\.\/styles\/workspace-tree\.css';/);
  assert.match(read('src', 'styles', 'workspace-tree.css'), /\.statusbar \{/);
});

test('plan usage: one subscription recorded under two names shows once (hand test 19:52)', () => {
  const pu = require('../electron/plan-usage');
  pu._reset();
  const now = 1796000000000;
  const win = (u5, uw) => ({ unifiedWindows: { five_hour: { utilization: u5, resetsAt: 1796220000 }, seven_day: { utilization: uw, resetsAt: 1796317200 }, seven_day_overage_included: { utilization: 0.51, resetsAt: 1796317200 } } });
  pu.record('claude:you_example.com', win(0.49, 0.54), { now: now + 10 });
  pu.record('claude:claude-cli', win(0.48, 0.54), { now });
  const rows = pu.list(now + 20);
  assert.strictEqual(rows.length, 1, 'the same reset times: the same subscription');
  assert.strictEqual(rows[0].account, 'claude:you_example.com', 'the newest reading wins');
  assert.ok(rows[0].windows.some((w) => w.name === 'weekly (with extra usage)'));
  // A new 5-hour window on one name (its reset moved) is still the same subscription.
  pu.record('claude:claude-cli', { unifiedWindows: { five_hour: { utilization: 0.02, resetsAt: 1796240000 }, seven_day: { utilization: 0.55, resetsAt: 1796317200 } } }, { now: now + 15 });
  assert.strictEqual(pu.list(now + 20).length, 1, 'same weekly reset: one row');
  assert.strictEqual(pu.list(now + 20)[0].windows.find((w) => w.key === 'five_hour').used, 0.02, 'the newest reading is shown');
  // A second Claude account resets at other times: two rows.
  pu.record('claude:work_example.com', { unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1796230000 } } }, { now: now + 30 });
  assert.strictEqual(pu.list(now + 40).length, 2);
  pu._reset();
});

test('a chat that used several models shows every vendor in the sidebar (owner, 3 Dec 11:04)', async () => {
  const { convModels } = await esm('src', 'components', 'sidebar', 'workspaceTree.js');
  const chat = { model: '', messages: [
    { role: 'user', content: '/best-of-n 2 …' },
    { role: 'assistant', model: 'grok-4.7', subAgents: [{ model: 'claude-opus-5-5' }, { model: 'gemini-4-neon-high' }, { model: 'grok-4.7' }] },
    { role: 'user', content: '/best-of-n apply winner' },
    { role: 'assistant', model: 'claude-haiku-5-5' },
  ] };
  assert.deepStrictEqual(convModels(chat), ['claude-haiku-5-5', 'grok-4.7', 'claude-opus-5-5', 'gemini-4-neon-high']);
  assert.deepStrictEqual(convModels({ model: 'gpt-6-luna', messages: [] }), ['gpt-6-luna']);
  const ui = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  assert.match(ui, /function ConvModelLogos\(\{ models \}\)/);
  assert.match(ui, /\{convModels\(c\)\.length > 0 && <ConvModelLogos models=\{convModels\(c\)\} \/>\}/);
  assert.match(ui, /Models in this chat: \$\{models\.join\(', '\)\}/);
});
