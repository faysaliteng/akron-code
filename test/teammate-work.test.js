require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 66: a teammate's items, questions, links, workers and activity (electron/teammate-work.js) and the
// tools a teammate calls (electron/teammate-tools.js). Every test uses a throwaway AUTOBOT_HOME.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function withHome(fn) {
  const saved = process.env.AUTOBOT_HOME;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mates-'));
  process.env.AUTOBOT_HOME = dir;
  try { return fn(dir); } finally {
    if (saved === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const mates = require('../electron/teammates');
const work = require('../electron/teammate-work');
const tools = require('../electron/teammate-tools');

test('items: add, move, wait with a reason, done; numbers keep counting', () => withHome(() => {
  const t = mates.create({ name: 'Mira' }).teammate;
  const a = work.addItem(t.id, { title: 'Fix the Safari pay button', doneMeans: 'pays on Safari 18' });
  assert.ok(a.ok); assert.strictEqual(a.item.n, 1); assert.strictEqual(a.item.status, 'planned');
  const b = work.addItem(t.id, { title: 'Release notes', status: 'in-progress' });
  assert.strictEqual(b.item.n, 2);
  assert.strictEqual(work.moveItem(t.id, 1, 'waiting').ok, false, 'waiting needs a reason');
  assert.strictEqual(work.moveItem(t.id, 1, 'waiting', { reason: 'CI' }).item.waitingOn, 'CI');
  assert.strictEqual(work.moveItem(t.id, 1, 'needs-you').ok, false, 'only a question puts an item under needs you');
  assert.strictEqual(work.moveItem(t.id, 1, 'sideways').ok, false);
  const d = work.moveItem(t.id, 2, 'done');
  assert.ok(d.item.closedAt > 0);
  assert.strictEqual(work.addItem(t.id, { title: 'third' }).item.n, 3);
  const s = work.summary(t.id);
  assert.deepStrictEqual([s.waiting, s.done, s.planned, s.open], [1, 1, 1, 2]);
  assert.strictEqual(work.addItem(t.id, { title: '   ' }).ok, false);
  assert.strictEqual(work.addItem('nobody-here', { title: 'x' }).ok, false);
}));

test('a question holds the item under needs you until answered; the answer goes back as a message', () => withHome(() => {
  const t = mates.create({ name: 'Mira' }).teammate;
  work.addItem(t.id, { title: 'Ship the fix', status: 'in-progress' });
  assert.strictEqual(work.ask(t.id, 1, { question: 'How?', options: ['only one'] }).ok, false, 'one option is not a choice');
  const q = work.ask(t.id, 1, { question: 'Behind a flag or to everyone?', options: ['Behind a flag', 'To everyone', 'To everyone'] });
  assert.ok(q.ok);
  assert.deepStrictEqual(q.item.question.options, ['Behind a flag', 'To everyone'], 'duplicates dropped');
  assert.strictEqual(q.item.status, 'needs-you');
  assert.strictEqual(work.summary(t.id).needsYou, 1);
  assert.strictEqual(work.moveItem(t.id, 1, 'in-progress').ok, false, 'it moves when you answer');
  const a = work.answer(t.id, 1, 'Behind a flag');
  assert.ok(a.ok);
  assert.strictEqual(a.item.status, 'in-progress');
  assert.match(a.message, /About #1 \(Ship the fix\).*Behind a flag or to everyone\?[\s\S]*My answer: Behind a flag/);
  assert.strictEqual(work.answer(t.id, 1, 'again').ok, false, 'answered once');
  const kinds = work.activity(t.id).map((e) => e.kind);
  assert.deepStrictEqual(kinds, ['added', 'asked', 'answered']);
}));

test('links, comments, workers and the activity lines', () => withHome(() => {
  const t = mates.create({ name: 'Mira' }).teammate;
  work.addItem(t.id, { title: 'Flaky test' });
  assert.strictEqual(work.link(t.id, 1, { kind: 'pr', ref: 'javascript:alert(1)' }).ok, false, 'a PR link must be https');
  assert.ok(work.link(t.id, 1, { kind: 'branch', ref: 'mira/flaky-test' }).ok);
  assert.ok(work.link(t.id, 1, { kind: 'pr', ref: 'https://github.com/o/r/pull/7', label: 'PR #7' }).ok);
  assert.strictEqual(work.link(t.id, 1, { kind: 'exe', ref: 'x' }).ok, false);
  assert.ok(work.comment(t.id, 1, { text: 'Seen 3 times this week', who: 'teammate' }).ok);
  const w1 = work.workerUpdate(t.id, 1, { workerId: 'wk-1', state: 'running', branch: 'mira/flaky-test' });
  assert.ok(w1.ok); assert.strictEqual(w1.item.status, 'in-progress', 'a running worker starts the item');
  assert.strictEqual(work.summary(t.id).working, 1);
  assert.ok(work.workerUpdate(t.id, 1, { workerId: 'wk-1', state: 'done', summary: '38 of 38 tests pass', ms: 125000 }).ok);
  assert.strictEqual(work.summary(t.id).working, 0);
  assert.strictEqual(work.workerUpdate(t.id, 1, { workerId: '../../x', state: 'running' }).ok, false);
  assert.ok(work.worked(t.id, { ms: 65000 }).ok);
  const lines = work.activity(t.id).map(work.describe);
  assert.deepStrictEqual(lines, [
    'Added #1: Flaky test',
    'Linked to #1: branch: mira/flaky-test',
    'Linked to #1: pr: PR #7',
    'Commented on #1: Seen 3 times this week',
    'Worker started on #1 (mira/flaky-test)',
    'Worker finished #1 in 2m 5s',
    'Worked for 1m 5s',
  ]);
  assert.strictEqual(work.summary(t.id).lastText, 'Worked for 1m 5s');
}));

test('the teammate\'s instructions carry its id, how to use the tools and its open items', () => withHome(() => {
  const t = mates.create({ name: 'Mira', role: 'Keeps CI green' }).teammate;
  work.addItem(t.id, { title: 'Flaky login test', status: 'in-progress' });
  work.addItem(t.id, { title: 'Ship it' });
  work.ask(t.id, 2, { question: 'Flag or everyone?', options: ['Flag', 'Everyone'] });
  const d = mates.directiveFor(mates.get(t.id));
  assert.match(d, new RegExp(`Your teammate id: ${t.id}`));
  assert.match(d, /teammate_item/); assert.match(d, /teammate_ask/); assert.match(d, /teammate_remember/);
  assert.match(d, /#1 \[In progress\] Flaky login test/);
  assert.match(d, /#2 \[Needs you\] Ship it — asked: "Flag or everyone\?"/);
}));

test('the tools: add, move, list, ask, remember; they refuse secrets and unknown teammates', () => withHome(() => {
  const t = mates.create({ name: 'Mira' }).teammate;
  assert.match(tools.item({ teammate: 'nobody', action: 'list' }), /^Error: No teammate/);
  assert.match(tools.item({ teammate: t.id, action: 'add', title: 'Bump deps', done_means: 'npm audit clean' }), /^Added #1 \[Planned\] Bump deps/);
  assert.match(tools.item({ teammate: 'mira', action: 'move', n: 1, status: 'waiting', reason: 'review' }), /#1 is now Waiting \(waiting on review\)/, 'the name works too');
  assert.match(tools.item({ teammate: t.id, action: 'list' }), /#1 \[Waiting\] Bump deps \(waiting on review\)/);
  assert.match(tools.item({ teammate: t.id, action: 'get', n: 1 }), /Done means: npm audit clean/);
  const asked = tools.ask({ teammate: t.id, title: 'Merge the bump', question: 'Merge now?', options: ['Merge', 'Wait for Monday'] });
  assert.match(asked, /Asked the user about #2\. Answers offered: Merge \/ Wait for Monday/);
  assert.match(tools.remember({ teammate: t.id, line: 'The user wants PRs small.' }), /Saved/);
  assert.match(tools.remember({ teammate: t.id, line: 'api_key: abc123' }), /^Error: that looks like a password/);
  assert.match(tools.remember({ teammate: t.id, line: 'use sk-ant-REDACTEDREDACTEDREDACTED' }), /^Error/);
  assert.match(fs.readFileSync(path.join(mates.root(), t.id, 'MEMORY.md'), 'utf8'), /The user wants PRs small\./);
  assert.match(tools.item({ teammate: t.id, action: 'fly' }), /^Error: action must be/);
}));

test('the tools are registered for API models, the CLI bridge and plan mode', () => {
  const reg = require('../electron/tools');
  for (const n of ['teammate_item', 'teammate_ask', 'teammate_remember']) {
    assert.ok(reg.toolDefinitions.some((d) => d.name === n), n);
    assert.strictEqual(typeof reg.executors[n], 'function', n);
  }
  const bridge = require('../electron/tool-bridge');
  assert.ok(bridge.ALLOW('teammate_ask'));
  assert.deepStrictEqual(bridge.groupsOf('teammate_item'), ['teammate']);
  assert.ok(bridge.bridgeGroupsFor('hi\n[Teammate: chat]').includes('teammate'));
  assert.ok(bridge.promptWantsBridge('fix it\n[Teammate: chat]'));
  assert.ok(!bridge.bridgeGroupsFor('fix the login bug').includes('teammate'), 'an ordinary chat does not get them');
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /'teammate_item', 'teammate_ask', 'teammate_remember',/, 'plan-safe');
  assert.match(loop, /teammateTool\(t\.function && t\.function\.name\)/, 'kept on the core surface');
  const cli = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(cli, /<teammate name="\/\.test\(String\(systemPrompt/);
  assert.strictEqual((cli.match(/prompt: bridgePrompt/g) || []).length, 2);
});

test('the app: answers go to the teammate\'s chat, questions notify, the strip sits above the composer', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /import \{ NeedsYouStrip \} from '\.\/components\/teammates\/TeammateHome\.jsx';/);
  assert.match(app, /import '\.\/styles\/teammates\.css';/);
  assert.match(app, /window\.autobot\.teammatesAnswer\(t\.id, item\.n, String\(text\)\.trim\(\)\)/);
  assert.match(app, /setQueued\(\(q\) => \[\.\.\.q, \{ id: uid\(\), text: r\.message, atts: \[\], convId: id, paused: false \}\]\)/, 'the answer is the next message in its home chat');
  assert.match(app, /evt\.type !== 'teammate-changed'/);
  assert.match(app, /title: `\$\{who\} needs you`/);
  assert.strictEqual((app.match(/<NeedsYouStrip t=\{teammateForConv\(activeId\)\}/g) || []).length, 2, 'above both composers');
  assert.match(app, /onAnswer=\{answerTeammate\}\n\s+tick=\{teammateTick\}\n\s+focusId=\{teammateFocus\}/);
  const pre = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  for (const fn of ['teammatesItems', 'teammatesActivity', 'teammatesItemAdd', 'teammatesItemMove', 'teammatesItemComment', 'teammatesAnswer', 'teammatesWorked']) assert.match(pre, new RegExp(`  ${fn}: `), fn);
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'teammates.css'), 'utf8');
  for (const c of ['.tmp-roster', '.tmh-item.st-needs-you', '.tmh-q-btn', '.tmh-strip']) assert.ok(css.includes(c), c);
});

test('teammate_worker: refuses what it should, makes a worktree branch, records the worker and tells the app', async () => {
  const saved = process.env.AUTOBOT_HOME;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mates-w-'));
  process.env.AUTOBOT_HOME = dir;
  const events = [];
  const ev = require('../electron/teammate-events');
  ev.bind((e) => events.push(e));
  try {
    const repo = path.join(dir, 'shop');
    fs.mkdirSync(repo);
    const { execFileSync } = require('node:child_process');
    const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
    git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', '.'); git('commit', '-q', '-m', 'one');
    const noFolder = mates.create({ name: 'Nofold' }).teammate;
    work.addItem(noFolder.id, { title: 'x' });
    assert.match(await tools.worker({ teammate: noFolder.id, n: 1, task: 'change the thing and run the tests' }), /no home folder/);
    const t = mates.create({ name: 'Mira', folder: repo }).teammate;
    assert.match(await tools.worker({ teammate: t.id, n: 1, task: 'change the thing and run the tests' }), /there is no item #1/);
    work.addItem(t.id, { title: 'Fix the Safari pay button' });
    assert.match(await tools.worker({ teammate: t.id, n: 1, task: 'short' }), /give the worker its task/);
    const out = await tools.worker({ teammate: t.id, n: 1, task: 'Make the pay button work on Safari 18; run npm test.' });
    assert.match(out, /^Started worker wk-[a-z0-9]+ on #1 in branch mira\/1-fix-the-safari-pay-button-[a-z0-9]{4} \(/);
    const it = work.getItem(t.id, 1);
    assert.strictEqual(it.status, 'in-progress', 'a running worker starts the item');
    const w = it.workers[0];
    assert.strictEqual(w.state, 'running');
    assert.ok(fs.existsSync(path.join(w.cwd, 'a.txt')), 'the worktree has the files');
    assert.notStrictEqual(fs.realpathSync(w.cwd), fs.realpathSync(repo), 'not the user\'s checkout');
    assert.ok(it.links.some((l) => l.kind === 'branch' && l.ref === w.branch));
    const start = events.find((e) => e.kind === 'worker-start');
    assert.ok(start && start.teammateId === t.id && start.n === 1 && start.workerId === w.id && /Safari 18/.test(start.task));
    // the worker's end, as the app reports it
    const done = work.workerUpdate(t.id, 1, { workerId: w.id, state: 'done', summary: '12 of 12 tests pass', ms: 61000 });
    assert.ok(done.ok);
    assert.strictEqual(work.summary(t.id).working, 0);
    // limits
    work.addItem(t.id, { title: 'two' }); work.addItem(t.id, { title: 'three' }); work.addItem(t.id, { title: 'four' });
    const fake = { addWorktree: async (f, b) => ({ ok: true, path: f, branch: b }) };
    for (const n of [2, 3, 4]) assert.match(await tools.worker({ teammate: t.id, n, task: 'do the work and run the tests' }, fake), /^Started worker/);
    work.addItem(t.id, { title: 'five' });
    assert.match(await tools.worker({ teammate: t.id, n: 5, task: 'do the work and run the tests' }, fake), /3 workers are already running/);
    work.ask(t.id, 5, { question: 'Which way?', options: ['A', 'B'] });
    work.workerUpdate(t.id, 2, { workerId: work.getItem(t.id, 2).workers[0].id, state: 'failed' });
    assert.match(await tools.worker({ teammate: t.id, n: 5, task: 'do the work and run the tests' }, fake), /waits for the user's answer/);
    mates.setPaused(t.id, true);
    assert.match(await tools.worker({ teammate: t.id, n: 2, task: 'do the work and run the tests' }, fake), /paused/);
    const notGit = mates.create({ name: 'Plain', folder: dir }).teammate;
    work.addItem(notGit.id, { title: 'docs' });
    const r = await tools.worker({ teammate: notGit.id, n: 1, task: 'write the docs page for this' }, { addWorktree: async () => ({ ok: false, error: 'Not inside a git repository.' }) });
    assert.match(r, /not a Git repository, so the worker works in it directly/);
    try { execFileSync('git', ['worktree', 'remove', '--force', w.cwd], { cwd: repo, stdio: 'pipe' }); } catch (_) {}
  } finally {
    ev.bind(null);
    if (saved === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('teammate_worker is registered, asks like a write, and stays out of plan mode', () => {
  const reg = require('../electron/tools');
  assert.ok(reg.toolDefinitions.some((d) => d.name === 'teammate_worker'));
  const bridge = require('../electron/tool-bridge');
  assert.ok(bridge.ALLOW('teammate_worker'));
  assert.ok(bridge.needsApproval('teammate_worker'), 'a CLI asks the user before a worker starts');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(src, /'teammate_worker', \/\/ opens a worker chat that changes code/);
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.ok(!/'teammate_worker',/.test(loop.split('PLAN_SAFE')[1].slice(0, 3000)), 'not plan-safe');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(pre, /  teammatesWorkerDone: /);
});

test('worker chats: the first message, who finished, the report to the home chat', async () => {
  const W = await import(path.join(__dirname, '..', 'src', 'utils', 'teammateWorkers.js'));
  const evt = { teammateId: 'm1', name: 'Mira', workerId: 'wk-abc1', n: 4, title: 'Fix the Safari pay button', task: 'Make it pay on Safari 18.', cwd: '/w/shop-x', branch: 'mira/4-fix' };
  const c = W.workerConv(evt, 'c-w', 1000);
  assert.strictEqual(c.teammateId, undefined, 'a worker does not take the teammate\'s instructions');
  assert.deepStrictEqual([c.workerOf.teammateId, c.workerOf.n, c.workerOf.workerId, c.cwd], ['m1', 4, 'wk-abc1', '/w/shop-x']);
  assert.match(W.workerPrompt(evt), /Mira handed you item #4: Fix the Safari pay button[\s\S]*Safari 18[\s\S]*branch mira\/4-fix; commit your work there \(never push\)/);
  const done = { ...c, messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'Changed pay.js.\nnpm test: 12 of 12 pass.' }] };
  const failed = { ...c, id: 'c-f', messages: [{ role: 'assistant', content: 'tried', error: 'rate limit' }] };
  const stopped = { ...c, id: 'c-s', messages: [{ role: 'assistant', content: 'half', interrupted: true }] };
  const plain = { id: 'c-p', messages: [{ role: 'assistant', content: 'hi' }] };
  const fin = W.finishedWorkers(new Set(['c-w', 'c-f', 'c-s', 'c-p', 'c-run']), new Set(['c-run']), [done, failed, stopped, plain], 126000);
  assert.deepStrictEqual(fin.map((f) => [f.conv.id, f.state]), [['c-w', 'done'], ['c-f', 'failed'], ['c-s', 'stopped']], 'only worker chats that stopped');
  assert.strictEqual(fin[0].ms, 125000);
  const rep = W.workerReport(fin[0]);
  assert.match(rep, /^\[Worker report\] The worker on #4 finished after 2m 5s \(branch mira\/4-fix\)/);
  assert.match(rep, /npm test: 12 of 12 pass\./);
  assert.strictEqual(W.workerSummary(fin[0]), 'npm test: 12 of 12 pass.');
  assert.match(W.workerReport(fin[1]), /failed after[\s\S]*rate limit/);
  assert.match(W.workerReport({ ...fin[0], text: 'x'.repeat(3000) }), /the rest is in the worker chat/);
});

test('the app: worker chats start from the event, report back when they end, and teammates sit in the sidebar', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /evt\.kind === 'worker-start' && teammateFxRef\.current/);
  assert.match(app, /setQueued\(\(q\) => \[\.\.\.q, \{ id: uid\(\), text: workerPrompt\(evt\), atts: \[\], convId: conv\.id, paused: false \}\]\)/);
  assert.match(app, /finishedWorkers\(new Set\(ended\), next, cs, Date\.now\(\)\)/);
  assert.match(app, /window\.autobot\.teammatesWorkerDone\(w\.teammateId, w\.n,/);
  assert.match(app, /text: workerReport\(f\)/);
  assert.match(app, /window\.autobot\.teammatesWorked\(t\.id, Date\.now\(\) - st, id\)/);
  assert.match(app, /<TeammatesSidebar\n/);
  assert.match(app, /convs=\{sidebarCollapsed \? sidebarConvs : recentsConvs\}/);
  const side = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'teammates', 'TeammatesSidebar.jsx'), 'utf8');
  assert.match(side, /data-testid="sidebar-teammates-list"/);
  assert.match(side, /c\.workerOf && c\.workerOf\.teammateId === t\.id/);
});

test('the page layout: the narrow rule comes after the base rules, tabs never scroll up and down, a new teammate is selected', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'teammates.css'), 'utf8');
  // F4 (4 Dec): the one-column rule sat above `.tmp-roster {…}` and lost to it, so the roster stayed a
  // column and `flex: 1 1 180px` made each card 180 px tall.
  const narrow = css.indexOf('@container (max-width: 700px)');
  assert.ok(narrow > 0, 'the one-column container rule exists');
  for (const base of ['.tmp-split {', '.tmp-roster {', '.tmp-mate {']) {
    assert.ok(css.indexOf(base) >= 0 && css.indexOf(base) < narrow, `${base} comes before the narrow rule`);
  }
  // F6: overflow-x: auto alone also turns on vertical scrolling, which showed a scrollbar by the tabs.
  assert.match(css, /\.tmp-tabs \{[^}]*overflow-x: auto; overflow-y: hidden;/);
  // F5: the new teammate is selected after the list has it, not before.
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'teammates', 'TeammatesPage.jsx'), 'utf8');
  const create = page.slice(page.indexOf('const create = async'), page.indexOf('const save = async'));
  assert.ok(create.indexOf('await load()') >= 0 && create.indexOf('await load()') < create.indexOf('setSelId(r.teammate.id)'), 'reload before selecting the new teammate');
});

test('a move to the status an item already has changes nothing and logs nothing (hand test F9)', () => withHome(() => {
  const t = mates.create({ name: 'Rook' }).teammate;
  work.addItem(t.id, { title: 'Round to cents', status: 'in-progress' });
  const lines = () => work.activity(t.id).filter((a) => a.kind === 'moved').length;
  const before = lines();
  const r = work.moveItem(t.id, 1, 'in-progress');
  assert.ok(r.ok); assert.strictEqual(r.unchanged, true);
  assert.strictEqual(lines(), before);
  work.moveItem(t.id, 1, 'waiting', { reason: 'CI' });
  assert.strictEqual(lines(), before + 1);
  assert.strictEqual(work.moveItem(t.id, 1, 'waiting', { reason: 'CI' }).unchanged, true);
  assert.strictEqual(work.moveItem(t.id, 1, 'waiting', { reason: 'a review' }).item.waitingOn, 'a review', 'a new reason is a real change');
  assert.strictEqual(lines(), before + 2);
}));

test('a teammate is told not to repeat the question\'s answers in its reply (hand test F8)', () => withHome(() => {
  const t = mates.create({ name: 'Pell' }).teammate;
  assert.match(mates.directiveFor(mates.get(t.id)), /show as buttons above the user's message box, so do not repeat them in your reply/);
}));

test('the same link twice is kept once and logged once (hand test F10)', () => withHome(() => {
  const t = mates.create({ name: 'Wren' }).teammate;
  work.addItem(t.id, { title: 'Cents' });
  const linked = () => work.activity(t.id).filter((a) => a.kind === 'linked').length;
  work.link(t.id, 1, { kind: 'branch', ref: 'wren/1-cents-ab12' });
  assert.strictEqual(work.link(t.id, 1, { kind: 'branch', ref: 'wren/1-cents-ab12' }).unchanged, true);
  assert.strictEqual(linked(), 1);
  assert.strictEqual(work.getItem(t.id, 1).links.length, 1);
  work.link(t.id, 1, { kind: 'branch', ref: 'wren/1-cents-ab12', label: 'the fix' });
  assert.strictEqual(linked(), 2, 'a new label is a change');
  assert.strictEqual(work.getItem(t.id, 1).links.length, 1);
}));

test('a worker chat keeps its "#n item" title when its first message is sent (hand test F11)', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /c\.messages\.length === 0 && !c\.teammateId && !c\.workerOf \? \{ title: autoTitle \}/);
});

test('a worker runs on the model picked in its teammate\'s chat (hand test F12)', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  const start = app.slice(app.indexOf('const startTeammateWorker'), app.indexOf('teammateFxRef.current ='));
  assert.match(start, /c\.teammateId === evt\.teammateId && !c\.workerOf/);
  assert.match(start, /getSessionBundle\(home\.id\)\.provider/);
  assert.ok(start.indexOf('setSessionProvider(prov, conv.id)') < start.indexOf('setQueued('), 'set before the first message is queued');
});

test('the sidebar badge is not read twice by screen readers (hand test F13)', () => {
  const sb = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'teammates', 'TeammatesSidebar.jsx'), 'utf8');
  assert.match(sb, /className="tmp-needs" aria-hidden="true"/);
  assert.ok(!/need you`/.test(sb));
});

test('a waiting item reads "Waiting: <reason>" and the tool asks for a few words (hand test F14)', () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'teammates', 'TeammateHome.jsx'), 'utf8');
  assert.match(home, /Waiting: \{item\.waitingOn\}/);
  const def = JSON.stringify(tools.definitions ? tools.definitions() : require('../electron/teammate-tools'));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'electron', 'teammate-tools.js'), 'utf8').includes('in a few words (CI, your review, your go-ahead to merge)'), def.length > 0);
});

test('the Instructions & memory form fills when the teammate appears, keeps your edits and saves only them (hand test F15, F16)', async () => {
  const D = await import(path.join(__dirname, '..', 'src', 'utils', 'teammateDraft.js'));
  const t0 = { id: 'a', name: 'Cass', folder: '/p', checkin: 'off', soul: 'Watch CI.', memory: '# What Cass remembers' };
  const base = D.editableFields(t0);
  assert.strictEqual(D.editableFields(null), null);
  // You edit the instructions; meanwhile Cass saves a lesson to its memory.
  const draft = { ...base, soul: 'Watch CI and the flaky tests.' };
  const fresh = D.editableFields({ ...t0, memory: '# What Cass remembers\n- The user wants tabs.' });
  const merged = D.mergeDraft(draft, base, fresh);
  assert.strictEqual(merged.soul, 'Watch CI and the flaky tests.', 'your edit stays');
  assert.match(merged.memory, /wants tabs/, 'the new lesson shows');
  assert.deepStrictEqual(D.draftChanges(merged, fresh), { soul: 'Watch CI and the flaky tests.' }, 'Save sends only the instructions');
  assert.deepStrictEqual(D.draftChanges(fresh, fresh), {});
  assert.deepStrictEqual(D.mergeDraft(null, null, fresh), fresh, 'the list arrived: the form fills');
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'teammates', 'TeammatesPage.jsx'), 'utf8');
  assert.match(page, /\[sel \? sel\.id : '', selSig\]/, 'the form follows the teammate, not only the selection');
  assert.match(page, /api\.teammatesUpdate\(t\.id, changes\)/);
});

test('"remember this" in a teammate chat goes to its own memory, not Akron\'s shared one (hand test F19)', () => withHome(() => {
  const t = mates.create({ name: 'Cass', soul: '# Cass\nWatches the website, the browser tests and the terminal. Keeps notes in MEMORY.md.' }).teammate;
  const d = mates.directiveFor(mates.get(t.id));
  assert.match(d, /when the user asks you to remember something, it goes into your own MEMORY\.md with teammate_remember, never into Akron's shared memory \(memory_add\)/);
  const bridge = require('../electron/tool-bridge');
  const groups = bridge.bridgeGroupsFor(`${d}\n\nRemember this lesson for next time: run npm test on the branch before you report a fix as done.`);
  assert.ok(groups.includes('teammate'), 'the teammate tools come');
  assert.ok(!groups.includes('memory'), 'Akron\'s memory_add does not');
  for (const g of ['browser', 'ui', 'ide']) assert.ok(!groups.includes(g), `the teammate's own instructions do not pull in ${g}`);
  assert.ok(bridge.bridgeGroupsFor(`${d}\n\nAdd this to Akron's long-term memory: I prefer tabs.`).includes('memory'), 'asked for by name, it still comes');
  assert.ok(bridge.bridgeGroupsFor('remember that I prefer tabs').includes('memory'), 'an ordinary chat keeps Akron memory');
  assert.ok(bridge.bridgeGroupsFor(`${d}\n\nopen the website in the browser`).includes('browser'), 'the user\'s own words still choose groups');
  const reg = require('../electron/tools');
  assert.match(reg.toolDefinitions.find((x) => x.name === 'memory_add').description, /In a teammate's own chat, save lessons with teammate_remember instead/);
}));

test('a full turn keeps the teammate block in the CLI\'s system prompt (hand test F19, second cause)', () => withHome(() => {
  const t = mates.create({ name: 'Rhea', soul: '# Rhea\nWrites the tip calculator\'s tests.' }).teammate;
  const d = mates.directiveFor(mates.get(t.id));
  const { formatMessagesPrompt } = require('../electron/cli-runner');
  // A full (not solo) turn: Akron's whole prompt first, the renderer's directives folded in at the end.
  const core = `You are Akron Code, ${'a coding assistant with many rules. '.repeat(700)}`;
  const { systemPrompt, prompt } = formatMessagesPrompt([
    { role: 'system', content: `${core}\n\n${d}\n\n<long_term_memory>\n- likes tabs\n</long_term_memory>` },
    { role: 'user', content: 'Remember this for next time: check that rounded shares add up to the total.' },
  ]);
  assert.ok(systemPrompt.length <= 12000, `still within the cap (${systemPrompt.length})`);
  assert.ok(systemPrompt.includes(d.trim()), 'the whole teammate block survives the cut');
  assert.ok(systemPrompt.startsWith('You are Akron Code,'), 'Akron\'s own rules still come first');
  assert.match(prompt, /^Remember this for next time/);
  // A short prompt is left exactly as it was; a long one without a teammate is cut as before.
  assert.strictEqual(formatMessagesPrompt([{ role: 'system', content: 'short' }, { role: 'user', content: 'hi' }]).systemPrompt, 'short');
  assert.strictEqual(formatMessagesPrompt([{ role: 'system', content: core }, { role: 'user', content: 'hi' }]).systemPrompt, core.slice(0, 12000));
  // The bridge marker reads that system prompt, so the teammate tools come and memory_add does not.
  const runner = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(runner, /const bridgePrompt = \/<teammate name="\/\.test\(String\(systemPrompt \|\| ''\)\)/);
  const bridge = require('../electron/tool-bridge');
  const groups = bridge.bridgeGroupsFor('Remember this for next time: check that rounded shares add up to the total.\n[Teammate: chat]');
  assert.ok(groups.includes('teammate') && !groups.includes('memory'), groups.join(','));
}));
