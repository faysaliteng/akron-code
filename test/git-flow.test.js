'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 36: issue → agent → pull request (electron/git-flow.js,
// src/utils/issuePrompt.js, src/components/chat/IssuesPrCard.jsx). The hosts'
// REST APIs are stubbed; nothing goes to the network.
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
      remoteInfo: async () => ({ ok: true, branch: 'issue-7-fix-login', origin: { host: kind === 'gitlab' ? 'gitlab.com' : 'github.com', url: 'https://example/acme/shop.git' } }),
      repoPathOf: () => 'acme/shop',
      accountFor: () => ({ kind, host: 'x', token: 't' }),
      api: async (acct, method, p, body) => {
        calls.push({ method, p, body });
        for (const [re, res] of routes) if (re.test(`${method} ${p}`)) return typeof res === 'function' ? res(body) : res;
        return { ok: false, status: 404, data: { message: 'not stubbed: ' + p } };
      },
    },
  };
}

test('GitHub issues: pull requests are left out; fields are mapped', async () => {
  const { d, calls } = stub('github', [[/^GET \/repos\/acme\/shop\/issues/, { ok: true, data: [
    { number: 7, title: 'Login fails', body: 'Steps…', html_url: 'u7', labels: [{ name: 'bug' }], user: { login: 'ann' } },
    { number: 8, title: 'A PR', pull_request: {} },
  ] }]]);
  const r = await flow.listIssues('/p', { limit: 99 }, d);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.issues, [{ number: 7, title: 'Login fails', body: 'Steps…', url: 'u7', labels: ['bug'], author: 'ann' }]);
  assert.match(calls[0].p, /per_page=30/, 'limit capped at 30');
});

test('GitLab issues use iid and the opened state', async () => {
  const { d } = stub('gitlab', [[/^GET \/projects\/acme%2Fshop\/issues\?state=opened/, { ok: true, data: [{ iid: 3, title: 'T', description: 'D', web_url: 'w', labels: ['x'], author: { username: 'bo' } }] }]]);
  const r = await flow.listIssues('/p', {}, d);
  assert.deepStrictEqual(r.issues, [{ number: 3, title: 'T', body: 'D', url: 'w', labels: ['x'], author: 'bo' }]);
});

test('GitHub pull request status: check runs and commit statuses summed up', async () => {
  const { d } = stub('github', [
    [/^GET \/repos\/acme\/shop\/pulls\?state=open&head=acme%3Aissue-7-fix-login/, { ok: true, data: [{ number: 12, title: 'Fix login', html_url: 'pr12', draft: false, mergeable: true, head: { sha: 'abc' } }] }],
    [/check-runs/, { ok: true, data: { check_runs: [
      { name: 'test', status: 'completed', conclusion: 'success' },
      { name: 'lint', status: 'completed', conclusion: 'failure' },
      { name: 'e2e', status: 'in_progress', conclusion: null },
    ] } }],
    [/\/status$/, { ok: true, data: { statuses: [{ context: 'ci/legacy', state: 'success' }] } }],
  ]);
  const r = await flow.prStatus('/p', d);
  assert.strictEqual(r.pr.number, 12);
  assert.deepStrictEqual(r.summary, { passed: 2, failed: 1, running: 1, skipped: 0, total: 4, overall: 'failed' });
});

test('no pull request for the branch yet; GitLab pipeline state', async () => {
  const gh = stub('github', [[/pulls\?state=open/, { ok: true, data: [] }]]);
  assert.deepStrictEqual(await flow.prStatus('/p', gh.d), { ok: true, pr: null, branch: 'issue-7-fix-login' });
  const gl = stub('gitlab', [
    [/merge_requests\?state=opened&source_branch=/, { ok: true, data: [{ iid: 5, title: 'MR', web_url: 'mr5', merge_status: 'can_be_merged' }] }],
    [/merge_requests\/5\/pipelines/, { ok: true, data: [{ id: 99, status: 'running', web_url: 'p99' }] }],
  ]);
  const r = await flow.prStatus('/p', gl.d);
  assert.strictEqual(r.pr.kind, 'merge request');
  assert.strictEqual(r.summary.overall, 'running');
});

test('merge: squash by default, the right endpoint per host, refuses a missing number', async () => {
  const gh = stub('github', [[/^PUT \/repos\/acme\/shop\/pulls\/12\/merge$/, (b) => ({ ok: true, data: { merged: true, b } })]]);
  const r = await flow.mergePr('/p', { number: 12 }, gh.d);
  assert.deepStrictEqual(r, { ok: true, message: 'Merged #12 (squash).' });
  assert.deepStrictEqual(gh.calls[0].body, { merge_method: 'squash' });
  const gl = stub('gitlab', [[/^PUT \/projects\/acme%2Fshop\/merge_requests\/5\/merge$/, { ok: true, data: {} }]]);
  assert.strictEqual((await flow.mergePr('/p', { number: 5, method: 'merge' }, gl.d)).ok, true);
  assert.deepStrictEqual(gl.calls[0].body, { squash: false });
  assert.strictEqual((await flow.mergePr('/p', {}, gh.d)).ok, false);
  const refused = stub('github', [[/merge$/, { ok: false, status: 405, data: { message: 'Pull Request is not mergeable' } }]]);
  assert.deepStrictEqual(await flow.mergePr('/p', { number: 1 }, refused.d), { ok: false, error: 'Pull Request is not mergeable' });
});

test('no account: a plain sentence, no request', async () => {
  const { d, calls } = stub('github', []);
  d.accountFor = () => null;
  const r = await flow.listIssues('/p', {}, d);
  assert.match(r.error, /Sign in to github\.com \(Settings → Git accounts\)/);
  assert.strictEqual(calls.length, 0);
});

test('issue prompt: branch, tests, a commit that closes it', async () => {
  const { issuePrompt, issueBranch, checksLine } = await import(path.join(__dirname, '..', 'src', 'utils', 'issuePrompt.js'));
  const issue = { number: 7, title: 'Login fails on Safari!', body: 'Steps to reproduce…', url: 'https://github.com/acme/shop/issues/7', labels: ['bug'] };
  assert.strictEqual(issueBranch(issue), 'issue-7-login-fails-on-safari');
  const p = issuePrompt(issue);
  assert.match(p, /^Work on GitHub issue #7: Login fails on Safari!/);
  assert.match(p, /Labels: bug/);
  assert.match(p, /Steps to reproduce…/);
  assert.match(p, /new branch named issue-7-login-fails-on-safari, run the project's tests, and commit with a message that ends with "Closes #7"/);
  assert.match(issuePrompt({ ...issue, body: 'x'.repeat(7000) }), /the rest is on the issue page/);
  assert.match(issuePrompt(issue, 'gitlab'), /^Work on GitLab issue #7/);
  assert.strictEqual(checksLine({ passed: 2, failed: 1, running: 0, skipped: 0, total: 3 }), '2 passed · 1 failed');
  assert.strictEqual(checksLine({ total: 0 }), 'no checks');
});

test('wired: IPC, preload, the panel card and the start-chat event', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  assert.match(read('electron', 'git-accounts.js'), /hc\('git:mergePr', \(p\) => require\('\.\/git-flow'\)\.mergePr\(p\.cwd, p\)\)/);
  assert.match(read('electron', 'preload.js'), /gitPrStatus: \(p\) => ipcRenderer\.invoke\('git:prStatus', p\)/);
  assert.match(read('src', 'components', 'chat', 'EnvPanelView.jsx'), /<IssuesPrCard cwd=\{cwd\} gitInfo=\{gitInfo\}/);
  const card = read('src', 'components', 'chat', 'IssuesPrCard.jsx');
  assert.match(card, /new CustomEvent\('akron:start-chat', \{ detail: \{ text \} \}\)/);
  assert.match(card, /Merge #\$\{pr\.number\}\?/, 'merge asks once more before it runs');
  assert.match(card, /Sign in to \{host\} to see this branch's pull request/, 'no account: a sign-in line, not nothing');
  assert.match(card, /new CustomEvent\('akron:open-settings', \{ detail: \{ section: 'git' \} \}\)/);
  const app = read('src', 'App.jsx');
  assert.match(app, /window\.addEventListener\('akron:start-chat', onStart\)/);
  // A new chat unless the event says "here" (item 46b's Fix with agent sends in this chat).
  assert.match(app, /startChatRef\.current = \(text, here\) => \{ if \(here\) \{ send\(text, \[\], null\); return; \} newChat\(\); setTimeout\(\(\) => \{ activeIdRef\.current = null; send\(text, \[\], null\); \}, 300\); \};/);
});

test('checkState: every host\'s words map to passed, failed, running or skipped', () => {
  const cases = [['completed', 'success', 'passed'], ['completed', 'failure', 'failed'], ['in_progress', null, 'running'], ['queued', '', 'running'],
    ['success', '', 'passed'], ['failure', '', 'failed'], ['error', '', 'failed'], ['pending', '', 'running'], ['canceled', '', 'failed'], ['skipped', '', 'skipped'], ['completed', 'skipped', 'skipped'], ['manual', '', 'skipped']];
  for (const [st, c, want] of cases) assert.strictEqual(flow.checkState(st, c), want, `${st}/${c}`);
});
