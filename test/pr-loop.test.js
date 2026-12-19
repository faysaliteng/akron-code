'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46b: the PR loop. PR feedback for "Fix with agent", the fix instructions, the review count on
// the status, and the auto-merge rule. Hosts' APIs are stubbed; nothing goes to the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const flow = require('../electron/git-flow');

function stub(kind, routes) {
  const calls = [];
  return {
    calls,
    d: {
      remoteInfo: async () => ({ ok: true, branch: 'fix-login', origin: { host: kind === 'gitlab' ? 'gitlab.com' : 'github.com', url: 'https://example/acme/shop.git' } }),
      repoPathOf: () => 'acme/shop',
      accountFor: () => ({ kind, host: 'x', token: 't' }),
      api: async (acct, method, p) => {
        calls.push(`${method} ${p}`);
        for (const [re, res] of routes) if (re.test(`${method} ${p}`)) return res;
        return { ok: false, status: 404, data: { message: 'not stubbed: ' + p } };
      },
    },
  };
}

const ghRoutes = [
  [/^GET \/repos\/acme\/shop\/pulls\/12$/, { ok: true, data: { number: 12, title: 'Fix login', html_url: 'pr12', head: { sha: 'abc', ref: 'fix-login' }, review_comments: 2, comments: 1, mergeable: true } }],
  [/check-runs\?/, { ok: true, data: { check_runs: [
    { id: 5, name: 'test', status: 'completed', conclusion: 'failure', html_url: 'run5', output: { title: '1 test failed', summary: 'login.test.js: expected 200', annotations_count: 1 } },
    { id: 6, name: 'lint', status: 'completed', conclusion: 'success', output: {} },
  ] } }],
  [/check-runs\/5\/annotations/, { ok: true, data: [{ path: 'src/login.js', start_line: 14, annotation_level: 'failure', message: 'Expected 200, got 500' }] }],
  [/\/status$/, { ok: true, data: { statuses: [{ context: 'ci/legacy', state: 'error', description: 'boom', target_url: 'leg' }] } }],
  [/pulls\/12\/reviews/, { ok: true, data: [
    { user: { login: 'ann' }, state: 'CHANGES_REQUESTED', body: 'Please handle the empty password.' },
    { user: { login: 'bo' }, state: 'COMMENTED', body: '' },
  ] }],
  [/pulls\/12\/comments/, { ok: true, data: [{ user: { login: 'ann' }, path: 'src/login.js', line: 20, body: 'Use a constant here' }] }],
  [/issues\/12\/comments/, { ok: true, data: [{ user: { login: 'ci-bot' }, body: 'Coverage dropped 2%' }] }],
];

test('GitHub PR feedback: failed checks with annotations, reviews, inline and conversation comments', async () => {
  const { d } = stub('github', ghRoutes);
  const r = await flow.prFeedback('/p', { number: 12 }, d);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.pr, { number: 12, title: 'Fix login', url: 'pr12', branch: 'fix-login' });
  assert.deepStrictEqual(r.failed.map((f) => f.name), ['test', 'ci/legacy']);
  assert.match(r.failed[0].summary, /1 test failed: login\.test\.js/);
  assert.deepStrictEqual(r.failed[0].annotations, [{ path: 'src/login.js', line: 14, level: 'failure', message: 'Expected 200, got 500' }]);
  assert.deepStrictEqual(r.comments.map((c) => c.kind), ['changes requested', 'inline', 'comment']);
  assert.strictEqual(r.comments[1].path, 'src/login.js');
  assert.strictEqual(r.comments[1].line, 20);
});

test('PR feedback refuses a missing number and says so without an account', async () => {
  const { d } = stub('github', ghRoutes);
  assert.strictEqual((await flow.prFeedback('/p', {}, d)).ok, false);
  const none = { ...d, accountFor: () => null };
  assert.match((await flow.prFeedback('/p', { number: 1 }, none)).error, /Sign in to github\.com/);
});

test('GitLab MR feedback: failed jobs and human notes, system notes left out', async () => {
  const { d } = stub('gitlab', [
    [/merge_requests\/4$/, { ok: true, data: { title: 'MR', web_url: 'mr4', source_branch: 'fix-login' } }],
    [/merge_requests\/4\/notes/, { ok: true, data: [{ system: true, body: 'added 1 commit' }, { author: { username: 'cy' }, body: 'Rename this', position: { new_path: 'a.js', new_line: 3 } }] }],
    [/merge_requests\/4\/pipelines/, { ok: true, data: [{ id: 77 }] }],
    [/pipelines\/77\/jobs/, { ok: true, data: [{ id: 9, name: 'rspec', failure_reason: 'script_failure', web_url: 'j9' }] }],
  ]);
  const r = await flow.prFeedback('/p', { number: 4 }, d);
  assert.deepStrictEqual(r.failed.map((f) => f.name), ['rspec']);
  assert.deepStrictEqual(r.comments, [{ kind: 'inline', author: 'cy', path: 'a.js', line: 3, body: 'Rename this' }]);
});

test('PR status carries the review feedback count; a later approval replaces a request for changes', async () => {
  const routes = [
    [/^GET \/repos\/acme\/shop\/pulls\?state=open/, { ok: true, data: [{ number: 12, title: 'Fix login', html_url: 'pr12', head: { sha: 'abc' } }] }],
    ...ghRoutes,
  ];
  const r = await flow.prStatus('/p', stub('github', routes).d);
  assert.deepStrictEqual(r.feedback, { reviewComments: 2, comments: 1, changesRequested: 1, pending: 0 }); // no dates in the stub: nothing counts as new
  assert.deepStrictEqual(flow.latestReviewStates([
    { user: { login: 'ann' }, state: 'CHANGES_REQUESTED' }, { user: { login: 'ann' }, state: 'APPROVED' }, { user: { login: 'bo' }, state: 'COMMENTED' },
  ]), ['APPROVED']);
});

test('fix instructions: checks, annotations, comments, same branch, push, never merge', async () => {
  const { prFixPrompt } = await import(path.join(__dirname, '..', 'src', 'utils', 'issuePrompt.js'));
  const { d } = stub('github', ghRoutes);
  const p = prFixPrompt(await flow.prFeedback('/p', { number: 12 }, d));
  assert.match(p, /^Fix pull request #12: Fix login/);
  assert.match(p, /Failing checks \(2\):\n- test: 1 test failed/);
  assert.match(p, /  - src\/login\.js:14 Expected 200, got 500/);
  assert.match(p, /- ann \(changes requested, new\): Please handle the empty password\./);
  assert.match(p, /- ann \(inline, new\) on src\/login\.js:20: Use a constant here/);
  assert.match(p, /Work on the branch fix-login: .*push to the same branch so CI runs again\. Do not merge/);
  assert.strictEqual(prFixPrompt(null), '');
});

test('auto-merge only when green, not a draft, mergeable and nobody asks for changes', async () => {
  const { autoMergeReady } = await import(path.join(__dirname, '..', 'src', 'utils', 'issuePrompt.js'));
  const ok = { pr: { number: 1, draft: false, mergeable: true }, summary: { overall: 'passed' }, feedback: { changesRequested: 0 } };
  assert.strictEqual(autoMergeReady(ok), true);
  assert.strictEqual(autoMergeReady({ ...ok, summary: { overall: 'running' } }), false);
  assert.strictEqual(autoMergeReady({ ...ok, summary: { overall: 'none' } }), false, 'no checks is not green');
  assert.strictEqual(autoMergeReady({ ...ok, pr: { ...ok.pr, draft: true } }), false);
  assert.strictEqual(autoMergeReady({ ...ok, pr: { ...ok.pr, mergeable: false } }), false);
  assert.strictEqual(autoMergeReady({ ...ok, feedback: { changesRequested: 1 } }), false);
  assert.strictEqual(autoMergeReady(null), false);
});

test('wired: IPC, preload, start-chat can send in this chat', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  assert.match(read('electron', 'git-accounts.js'), /hc\('git:prFeedback'/); // hunt 58: own window only, real folder
  assert.match(read('electron', 'preload.js'), /gitPrFeedback: \(p\) => ipcRenderer\.invoke\('git:prFeedback', p\)/);
  const app = read('src', 'App.jsx');
  assert.match(app, /startChatRef\.current\(text, Boolean\(e\.detail\.here\)\)/);
  assert.match(app, /startChatRef\.current = \(text, here\) => \{ if \(here\) \{ send\(text, \[\], null\); return; \}/);
});

test('the PR card watches while a PR is open, offers Fix with agent and an auto-merge switch', () => {
  const card = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'IssuesPrCard.jsx'), 'utf8');
  assert.match(card, /running \? 30000 : 120000/, 'polls faster while checks run');
  assert.match(card, /document\.hidden/, 'not while the window is hidden');
  assert.match(card, /new CustomEvent\('akron:start-chat', \{ detail: \{ text, here: true \} \}\)/, 'Fix with agent goes to this chat');
  assert.match(card, /api\.gitPrFeedback\(\{ cwd, number: pr\.number \}\)/);
  assert.match(card, /autoMergeReady\(status\)/);
  assert.match(card, /'akron:automerge:' \+ status\.pr\.url/, 'the switch is remembered per pull request');
  // Every hook runs before the card's early return (React needs the same hooks every render).
  const early = card.indexOf('if (!usable) {');
  let last = -1; const re = /\buse(State|Effect|Ref|Callback)\(/g; let m;
  while ((m = re.exec(card))) last = m.index;
  assert.ok(early > 0 && last < early, 'no hook after the early return');
});
