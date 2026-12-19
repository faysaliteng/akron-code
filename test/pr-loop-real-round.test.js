require('./helpers/seal-home');
'use strict';
// Item 46b: regressions from the first real PR-loop rounds against GitHub (11 Dec 2026,
// docs/test-rounds/pr-loop-1.8.3.md). Hosts' APIs are stubbed; nothing goes to the network.
//  1. A check that never ran the code (GitHub Actions blocked by billing) was sent to the agent as a
//     failing test.
//  2. A plain "Comment" review (`gh pr review --comment`) on a green PR was not counted, so the loop
//     and auto-merge would merge past it; and a note that a later commit answered counted forever.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const flow = require('../electron/git-flow');

const ip = () => import(path.join(__dirname, '..', 'src', 'utils', 'issuePrompt.js'));

function stub(routes) {
  return {
    remoteInfo: async () => ({ ok: true, branch: 'round-1', origin: { host: 'github.com', url: 'https://github.com/acme/shop.git' } }),
    repoPathOf: () => 'acme/shop',
    accountFor: () => ({ kind: 'github', host: 'github.com', token: 't' }),
    api: async (acct, method, p) => {
      for (const [re, res] of routes) if (re.test(`${method} ${p}`)) return res;
      return { ok: false, status: 404, data: { message: 'not stubbed: ' + p } };
    },
  };
}

const HEAD_AT = '2026-12-11T14:13:28Z';
const base = (extra = []) => [
  ...extra,
  [/pulls\?state=open/, { ok: true, data: [{ number: 2, title: 'Round 1: add mul', html_url: 'pr2', head: { sha: 'f00d' } }] }],
  [/^GET \/repos\/acme\/shop\/pulls\/2$/, { ok: true, data: { number: 2, title: 'Round 1: add mul', html_url: 'pr2', head: { sha: 'f00d', ref: 'round-1' }, review_comments: 0, comments: 0, mergeable: true } }],
  [/check-runs\?/, { ok: true, data: { check_runs: [] } }],
  [/\/status$/, { ok: true, data: { statuses: [{ context: 'ci/node-test', state: 'success', description: 'npm test passed' }] } }],
  [/^GET \/repos\/acme\/shop\/commits\/f00d$/, { ok: true, data: { commit: { committer: { date: HEAD_AT } } } }],
];
const empty = [[/pulls\/2\/reviews/, { ok: true, data: [] }], [/pulls\/2\/comments/, { ok: true, data: [] }], [/issues\/2\/comments/, { ok: true, data: [] }]];

test('a plain Comment review after the last commit is a pending note: the loop fixes, auto-merge waits', async () => {
  const { prLoopNext, autoMergeReady } = await ip();
  const d = stub(base([
    [/pulls\/2\/reviews/, { ok: true, data: [{ user: { login: 'ann' }, state: 'COMMENTED', body: 'Please add a doc comment above mul.', submitted_at: '2026-12-11T14:13:41Z' }] }],
    [/pulls\/2\/comments/, { ok: true, data: [] }],
    [/issues\/2\/comments/, { ok: true, data: [] }],
  ]));
  const s = await flow.prStatus('/p', d);
  assert.strictEqual(s.summary.overall, 'passed');
  assert.strictEqual(s.feedback.pending, 1);
  assert.strictEqual(s.pr.sha, 'f00d', 'the status says which commit its checks belong to');
  assert.strictEqual(autoMergeReady(s), false, 'never merge past a new note');
  assert.strictEqual(prLoopNext(s), 'fix');
});

test('a note older than the last commit (answered by it) no longer counts: the loop merges', async () => {
  const { prLoopNext } = await ip();
  const d = stub(base([
    [/pulls\/2\/reviews/, { ok: true, data: [{ user: { login: 'ann' }, state: 'COMMENTED', body: 'Please add a doc comment above mul.', submitted_at: '2026-12-11T14:10:00Z' }] }],
    [/pulls\/2\/comments/, { ok: true, data: [{ user: { login: 'ann' }, path: 'math.js', line: 3, body: 'nit', created_at: '2026-12-11T14:09:00Z' }] }],
    [/issues\/2\/comments/, { ok: true, data: [] }],
  ]));
  const s = await flow.prStatus('/p', d);
  assert.strictEqual(s.feedback.pending, 0);
  assert.strictEqual(prLoopNext(s), 'merge');
});

test('pendingNotes: reviews, inline and conversation comments from people after the head; bots and empty bodies left out', () => {
  const after = '2026-12-11T15:00:00Z';
  const before = '2026-12-11T13:00:00Z';
  assert.strictEqual(flow.pendingNotes({
    headAt: HEAD_AT,
    reviews: [
      { user: { login: 'ann' }, state: 'COMMENTED', body: 'doc comment please', submitted_at: after },
      { user: { login: 'ann' }, state: 'APPROVED', body: '', submitted_at: after },
      { user: { login: 'bo' }, state: 'PENDING', body: 'draft', submitted_at: after },
      { user: { login: 'cy' }, state: 'CHANGES_REQUESTED', body: 'old', submitted_at: before },
    ],
    inline: [{ user: { login: 'ann' }, body: 'x', created_at: after }],
    convo: [
      { user: { login: 'ann' }, body: 'also this', created_at: after },
      { user: { login: 'codecov[bot]', type: 'Bot' }, body: 'Coverage 90%', created_at: after },
      { user: { login: 'dependabot[bot]' }, body: 'bump', created_at: after },
    ],
  }), 3);
  assert.strictEqual(flow.pendingNotes({}), 0);
});

test('prLoopNext: failed → fix, running → wait, green → merge, changes requested with nothing new → wait', async () => {
  const { prLoopNext } = await ip();
  const pr = { number: 2, draft: false, mergeable: true };
  assert.strictEqual(prLoopNext(null), 'wait');
  assert.strictEqual(prLoopNext({ pr, summary: { overall: 'failed' }, feedback: { pending: 0 } }), 'fix');
  assert.strictEqual(prLoopNext({ pr, summary: { overall: 'running' }, feedback: { pending: 0 } }), 'wait');
  assert.strictEqual(prLoopNext({ pr, summary: { overall: 'passed' }, feedback: { pending: 0, changesRequested: 0 } }), 'merge');
  assert.strictEqual(prLoopNext({ pr, summary: { overall: 'passed' }, feedback: { pending: 0, changesRequested: 1 } }), 'wait', 'waits for the reviewer to look again');
  assert.strictEqual(prLoopNext({ pr: { ...pr, draft: true }, summary: { overall: 'passed' }, feedback: { pending: 0 } }), 'wait');
});

test('fix instructions put new notes first and mark the ones before the last commit', async () => {
  const { prFixPrompt } = await ip();
  const d = stub(base([
    [/pulls\/2\/reviews/, { ok: true, data: [{ user: { login: 'ann' }, state: 'COMMENTED', body: 'Old note', submitted_at: '2026-12-11T14:00:00Z' }] }],
    [/pulls\/2\/comments/, { ok: true, data: [] }],
    [/issues\/2\/comments/, { ok: true, data: [{ user: { login: 'ann' }, body: 'Please add a doc comment above mul.', created_at: '2026-12-11T14:20:00Z' }] }],
  ]));
  const fb = await flow.prFeedback('/p', { number: 2 }, d);
  assert.deepStrictEqual(fb.comments.map((c) => [c.body, c.fresh]), [['Please add a doc comment above mul.', true], ['Old note', false]]);
  const p = prFixPrompt(fb);
  assert.match(p, /- ann \(comment, new\): Please add a doc comment above mul\.\n- ann \(review, before the last commit\): Old note/);
});

const BILLING = "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";

test('a check that never ran (Actions blocked by billing) is not sent to the agent as a failing test', async () => {
  const { prFixPrompt, prBlockedReason } = await ip();
  const d = stub([
    [/check-runs\?/, { ok: true, data: { check_runs: [{ id: 7, name: 'test', status: 'completed', conclusion: 'failure', html_url: 'job7', output: { title: null, summary: null, annotations_count: 1 } }] } }],
    [/check-runs\/7\/annotations/, { ok: true, data: [{ path: '.github', start_line: 1, annotation_level: 'failure', message: BILLING }] }],
    [/\/status$/, { ok: true, data: { statuses: [] } }],
    ...empty,
    ...base(),
  ]);
  const fb = await flow.prFeedback('/p', { number: 2 }, d);
  assert.strictEqual(fb.failed.length, 1);
  assert.strictEqual(fb.failed[0].notCode, true);
  assert.strictEqual(prFixPrompt(fb), '', 'nothing for the agent to change');
  assert.match(prBlockedReason(fb), /job was not started because recent account payments have failed/);
});

test('mixed: a real failure is still sent, and the blocked check is named as not a code problem', async () => {
  const { prFixPrompt } = await ip();
  const fb = { ok: true, host: 'github', pr: { number: 2, title: 'T', url: 'u', branch: 'b' }, comments: [], failed: [
    { name: 'build (windows)', summary: '', annotations: [{ message: BILLING }], notCode: true },
    { name: 'ci/node-test', summary: '1 failing: mul — Expected values to be strictly equal: 5 !== 6', annotations: [] },
  ] };
  const p = prFixPrompt(fb);
  assert.match(p, /Failing checks \(1\):\n- ci\/node-test: 1 failing: mul/);
  assert.match(p, /Not a code problem \(leave these alone\): build \(windows\) did not run \(The job was not started/);
});

test('notCodeFailure: startup_failure and runner/billing messages; a normal test failure is code', () => {
  assert.strictEqual(flow.notCodeFailure({ conclusion: 'startup_failure', output: {} }, []), true);
  assert.strictEqual(flow.notCodeFailure({ conclusion: 'failure', output: {} }, [{ message: BILLING }]), true);
  assert.strictEqual(flow.notCodeFailure({ conclusion: 'failure', output: {} }, [{ message: 'The job was not started because your account is locked due to a billing issue.' }]), true);
  assert.strictEqual(flow.notCodeFailure({ conclusion: 'failure', output: { title: '1 test failed' } }, [{ message: 'Process completed with exit code 1.' }]), false);
});

test('the PR card uses the shared loop rules and says when the checks did not run', () => {
  const card = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'IssuesPrCard.jsx'), 'utf8');
  assert.match(card, /const feedbackCount = prNoteCount\(fb\);/);
  assert.match(card, /prBlockedReason\(r\)/);
});

test('merge sends the head sha whose checks were green; a moved branch (409) is reported, not merged', async () => {
  const bodies = [];
  const mk = (res) => ({ ...stub([]), api: async (acct, method, p, body) => { bodies.push({ method, p, body }); return res; } });
  const ok = await flow.mergePr('/p', { number: 2, sha: 'f00dbabe' }, mk({ ok: true, status: 200, data: { merged: true } }));
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(bodies[0], { method: 'PUT', p: '/repos/acme/shop/pulls/2/merge', body: { merge_method: 'squash', sha: 'f00dbabe' } });
  const moved = await flow.mergePr('/p', { number: 2, sha: 'f00dbabe' }, mk({ ok: false, status: 409, data: { message: 'Head branch was modified. Review and try the merge again.' } }));
  assert.strictEqual(moved.ok, false);
  assert.strictEqual(moved.moved, true);
  await flow.mergePr('/p', { number: 2, sha: 'not a sha; rm -rf' }, mk({ ok: true, status: 200, data: {} }));
  assert.deepStrictEqual(bodies[2].body, { merge_method: 'squash' }, 'only a hex sha is sent');
  const card = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'IssuesPrCard.jsx'), 'utf8');
  assert.match(card, /sha: auto \? pr\.sha : ''/, 'auto-merge passes the head it saw green');
});
