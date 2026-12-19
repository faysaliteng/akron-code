require('./helpers/seal-home');
'use strict';
// Review someone else's pull request (electron/pr-review.js, src/components/chat/PrReviewList.jsx,
// CodeReviewPane's pull request mode). The hosts' REST APIs are stubbed; checkout runs real local git
// against a bare "origin" in the temp folder. Nothing goes to the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const pr = require('../electron/pr-review');

const CWD = fs.realpathSync(os.tmpdir());

function stub(kind, routes, extra = {}) {
  const calls = [];
  return {
    calls,
    d: {
      remoteInfo: async () => ({ ok: true, branch: 'main', origin: { name: 'origin', host: kind === 'gitlab' ? 'gitlab.com' : 'github.com', url: 'https://example/acme/shop.git' } }),
      repoPathOf: () => 'acme/shop',
      accountFor: () => ({ kind, host: 'x', token: 't' }),
      api: async (acct, method, p, body) => {
        calls.push({ method, p, body });
        for (const [re, res] of routes) if (re.test(`${method} ${p}`)) return typeof res === 'function' ? res(body, p) : res;
        return { ok: false, status: 404, data: { message: 'not stubbed: ' + p } };
      },
      git: async () => ({ ok: false, out: '', err: 'no git in this stub' }),
      ...extra,
    },
  };
}

const PATCH = '@@ -1,3 +1,4 @@\n line one\n-old two\n+new two\n+added three\n line four';

test('GitHub list: fields are shaped, forks and drafts flagged', async () => {
  const { d, calls } = stub('github', [[/^GET \/repos\/acme\/shop\/pulls\?/, { ok: true, data: [
    { number: 12, title: 'Fix login', user: { login: 'bob' }, html_url: 'u12', draft: false, head: { ref: 'fix', sha: 'abc', repo: { full_name: 'bob/shop' } }, base: { ref: 'main', repo: { full_name: 'acme/shop' } } },
    { number: 13, title: 'WIP', user: { login: 'ann' }, html_url: 'u13', draft: true, head: { ref: 'wip', sha: 'def', repo: { full_name: 'acme/shop' } }, base: { ref: 'main', repo: { full_name: 'acme/shop' } } },
    { number: 14, title: 'Gone fork', user: { login: 'eve' }, head: { ref: 'x', sha: 'f00', repo: null }, base: { ref: 'main', repo: { full_name: 'acme/shop' } } },
  ] }]]);
  const r = await pr.listOpenPrs(CWD, d);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.host, 'github');
  assert.match(calls[0].p, /state=open/);
  assert.deepStrictEqual(r.prs[0], { number: 12, title: 'Fix login', author: 'bob', head: 'fix', base: 'main', sha: 'abc', url: 'u12', draft: false, fork: true, updatedAt: '' });
  assert.strictEqual(r.prs[1].draft, true);
  assert.strictEqual(r.prs[1].fork, false);
  assert.strictEqual(r.prs[2].fork, true, 'a deleted fork (no head repo) counts as a fork');
});

test('GitLab list: merge requests are shaped', async () => {
  const { d, calls } = stub('gitlab', [[/^GET \/projects\/acme%2Fshop\/merge_requests\?/, { ok: true, data: [
    { iid: 5, title: 'Draft: thing', author: { username: 'kim' }, source_branch: 'feat', target_branch: 'main', sha: 's5', web_url: 'w5', draft: true, source_project_id: 2, target_project_id: 1 },
    { iid: 6, title: 'Same repo', author: { username: 'lee' }, source_branch: 'b', target_branch: 'main', sha: 's6', web_url: 'w6', work_in_progress: false, source_project_id: 1, target_project_id: 1 },
  ] }]]);
  const r = await pr.listOpenPrs(CWD, d);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.host, 'gitlab');
  assert.match(calls[0].p, /state=opened/);
  assert.deepStrictEqual(r.prs[0], { number: 5, title: 'Draft: thing', author: 'kim', head: 'feat', base: 'main', sha: 's5', url: 'w5', draft: true, fork: true, updatedAt: '' });
  assert.strictEqual(r.prs[1].fork, false);
});

test('list: a bad folder, no remote or no account give a clear error', async () => {
  const { d } = stub('github', []);
  assert.match((await pr.listOpenPrs('relative/dir', d)).error, /project folder/);
  assert.match((await pr.listOpenPrs(CWD, { ...d, remoteInfo: async () => ({ ok: true, origin: null }) })).error, /no remote/);
  assert.match((await pr.listOpenPrs(CWD, { ...d, accountFor: () => null })).error, /Sign in to github\.com/);
});

test('GitHub files: every page is read and patches become Review lines', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({ filename: `src/f${i}.js`, status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n a\n+b' }));
  const page2 = [
    { filename: 'src/login.js', status: 'modified', additions: 2, deletions: 1, patch: PATCH },
    { filename: 'img/logo.png', status: 'added', additions: 0, deletions: 0 },
    { filename: 'src/new-name.js', previous_filename: 'src/old-name.js', status: 'renamed', additions: 0, deletions: 0, patch: '' },
  ];
  const { d, calls } = stub('github', [
    [/files\?per_page=100&page=1$/, { ok: true, data: page1 }],
    [/files\?per_page=100&page=2$/, { ok: true, data: page2 }],
  ]);
  const r = await pr.prFiles(CWD, 12, d);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(calls.length, 2, 'stops after a short page');
  assert.strictEqual(r.files.length, 103);
  const login = r.files.find((f) => f.relPath === 'src/login.js');
  assert.strictEqual(login.path, 'src/login.js');
  assert.strictEqual(login.added, 2);
  assert.strictEqual(login.removed, 1);
  assert.deepStrictEqual(login.lines, [
    { type: 'ctx', oldLine: 1, newLine: 1, text: 'line one' },
    { type: 'del', oldLine: 2, newLine: null, text: 'old two' },
    { type: 'add', oldLine: null, newLine: 2, text: 'new two' },
    { type: 'add', oldLine: null, newLine: 3, text: 'added three' },
    { type: 'ctx', oldLine: 3, newLine: 4, text: 'line four' },
  ]);
  const png = r.files.find((f) => f.relPath === 'img/logo.png');
  assert.strictEqual(png.status, 'added');
  assert.strictEqual(png.noPatch, true);
  assert.deepStrictEqual(png.lines, []);
  const ren = r.files.find((f) => f.relPath === 'src/new-name.js');
  assert.strictEqual(ren.oldPath, 'src/old-name.js');
  assert.strictEqual(ren.status, 'renamed');
});

test('GitHub files: a bad number is refused before any call', async () => {
  const { d, calls } = stub('github', []);
  for (const bad of [0, -1, 1.5, 'abc', null]) assert.strictEqual((await pr.prFiles(CWD, bad, d)).ok, false);
  assert.strictEqual(calls.length, 0);
});

test('GitLab files: /diffs pages, then /changes on an older GitLab', async () => {
  const diffs = [{ new_path: 'a.js', old_path: 'a.js', diff: PATCH }, { new_path: 'b.js', old_path: 'b.js', new_file: true, diff: '@@ -0,0 +1 @@\n+hi' }, { new_path: 'c.js', old_path: 'c.js', deleted_file: true, diff: '@@ -1 +0,0 @@\n-bye' }];
  const { d } = stub('gitlab', [[/merge_requests\/5\/diffs\?page=1&/, { ok: true, data: diffs }]]);
  const r = await pr.prFiles(CWD, 5, d);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.files.map((f) => [f.relPath, f.status, f.added, f.removed]), [['a.js', 'modified', 2, 1], ['b.js', 'added', 1, 0], ['c.js', 'deleted', 0, 1]]);
  const old = stub('gitlab', [[/merge_requests\/5\/changes$/, { ok: true, data: { changes: diffs.slice(0, 1), overflow: true } }]]);
  const r2 = await pr.prFiles(CWD, 5, old.d);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.files.length, 1);
  assert.strictEqual(r2.truncated, true);
});

// ---- postReview ----------------------------------------------------------
function ghReviewStub(over = {}) {
  return stub('github', [
    [/^GET \/repos\/acme\/shop\/pulls\/12\/files/, { ok: true, data: [{ filename: 'src/login.js', status: 'modified', additions: 2, deletions: 1, patch: PATCH }] }],
    [/^GET \/repos\/acme\/shop\/pulls\/12$/, over.pull || { ok: true, data: { number: 12, head: { sha: 'headsha' } } }],
    [/^POST \/repos\/acme\/shop\/pulls\/12\/reviews$/, { ok: true, data: { html_url: 'review-url' } }],
    [/^POST \/repos\/acme\/shop\/pulls\/12\/comments$/, { ok: true, data: {} }],
  ]);
}

test('GitHub review: payload carries commit_id, event, body and line comments', async () => {
  const { d, calls } = ghReviewStub();
  const r = await pr.postReview(CWD, 12, { event: 'REQUEST_CHANGES', body: '  Please fix  ', comments: [
    { path: 'src/login.js', line: 3, side: 'RIGHT', body: 'typo here' },
    { path: 'src/login.js', line: 2, side: 'LEFT', body: 'why remove?' },
    { path: 'src/login.js', body: 'whole file note' },
  ] }, d);
  assert.strictEqual(r.ok, true, r.error);
  const post = calls.find((c) => c.method === 'POST' && /reviews$/.test(c.p));
  assert.deepStrictEqual(post.body, { commit_id: 'headsha', event: 'REQUEST_CHANGES', body: 'Please fix', comments: [
    { path: 'src/login.js', line: 3, side: 'RIGHT', body: 'typo here' },
    { path: 'src/login.js', line: 2, side: 'LEFT', body: 'why remove?' },
  ] });
  const fileNote = calls.find((c) => c.method === 'POST' && /\/comments$/.test(c.p));
  assert.deepStrictEqual(fileNote.body, { body: 'whole file note', commit_id: 'headsha', path: 'src/login.js', subject_type: 'file' });
  assert.match(r.message, /Requested changes on #12 with 3 comments/);
});

test('GitHub review: an approval with no text sends no body', async () => {
  const { d, calls } = ghReviewStub();
  const r = await pr.postReview(CWD, 12, { event: 'APPROVE' }, d);
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(calls.find((c) => /reviews$/.test(c.p)).body, { commit_id: 'headsha', event: 'APPROVE' });
});

test('review validation: bad event, long body, empty comment, missing text — nothing is sent', async () => {
  const { d, calls } = ghReviewStub();
  assert.match((await pr.postReview(CWD, 12, { event: 'MERGE', body: 'x' }, d)).error, /Unknown review action/);
  assert.match((await pr.postReview(CWD, 12, { event: 'approve' }, d)).error, /Unknown review action/, 'event names are exact');
  assert.match((await pr.postReview(CWD, 12, { event: 'COMMENT', body: 'x'.repeat(pr.MAX_BODY + 1) }, d)).error, /too long/);
  assert.match((await pr.postReview(CWD, 12, { event: 'COMMENT', body: '' }, d)).error, /Write a comment/);
  assert.match((await pr.postReview(CWD, 12, { event: 'REQUEST_CHANGES', body: '   ' }, d)).error, /what should change/);
  assert.match((await pr.postReview(CWD, 12, { event: 'COMMENT', comments: [{ path: 'src/login.js', line: 3, body: '  ' }] }, d)).error, /empty/);
  assert.match((await pr.postReview(CWD, 12, { event: 'COMMENT', comments: [{ path: 'src/login.js', line: -2, body: 'x' }] }, d)).error, /bad line/);
  assert.match((await pr.postReview(CWD, 12, { event: 'COMMENT', comments: [{ path: 'src/login.js', line: 3, side: 'UP', body: 'x' }] }, d)).error, /bad side/);
  assert.match((await pr.postReview(CWD, 12, { event: 'COMMENT', comments: 'nope' }, d)).error, /list/);
  assert.match((await pr.postReview(CWD, 12, { event: 'COMMENT', comments: Array.from({ length: pr.MAX_COMMENTS + 1 }, () => ({ path: 'a', body: 'b' })) }, d)).error, /Too many/);
  assert.match((await pr.postReview(CWD, 0, { event: 'APPROVE' }, d)).error, /number missing/);
  assert.strictEqual(calls.length, 0, 'validation happens before any host call');
});

test('review validation: a comment on a file not in the pull request, or a line outside the diff, is refused', async () => {
  const { d, calls } = ghReviewStub();
  const r = await pr.postReview(CWD, 12, { event: 'COMMENT', body: 'hi', comments: [{ path: '../../etc/passwd', line: 1, body: 'x' }] }, d);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not one of this pull request's files/);
  const r2 = await pr.postReview(CWD, 12, { event: 'COMMENT', comments: [{ path: 'src/login.js', line: 99, body: 'x' }] }, d);
  assert.match(r2.error, /Line 99 of src\/login\.js is not in this pull request's diff/);
  const r3 = await pr.postReview(CWD, 12, { event: 'COMMENT', comments: [{ path: 'src/login.js', line: 4, side: 'LEFT', body: 'x' }] }, d);
  assert.match(r3.error, /not in this pull request's diff/, 'the old file has lines 1-3 here; LEFT 4 is not in the diff');
  assert.ok(!calls.some((c) => c.method === 'POST'), 'nothing posted');
});

test('review: a missing head sha stops the review', async () => {
  const { d, calls } = ghReviewStub({ pull: { ok: true, data: { number: 12, head: {} } } });
  const r = await pr.postReview(CWD, 12, { event: 'APPROVE' }, d);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /missing sha/);
  assert.ok(!calls.some((c) => c.method === 'POST'));
});

test('GitLab review: discussions with positions, a note and the approve call', async () => {
  const { d, calls } = stub('gitlab', [
    [/merge_requests\/5\/diffs\?page=1&/, { ok: true, data: [{ new_path: 'a.js', old_path: 'a.js', diff: PATCH }] }],
    [/^GET \/projects\/acme%2Fshop\/merge_requests\/5$/, { ok: true, data: { iid: 5, diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' } } }],
    [/^POST .*\/discussions$/, { ok: true, data: {} }],
    [/^POST .*\/notes$/, { ok: true, data: {} }],
    [/^POST .*\/approve$/, { ok: true, data: {} }],
  ]);
  const r = await pr.postReview(CWD, 5, { event: 'APPROVE', body: 'LGTM', comments: [{ path: 'a.js', line: 2, body: 'nice' }, { path: 'a.js', line: 4, body: 'ctx' }] }, d);
  assert.strictEqual(r.ok, true, r.error);
  const disc = calls.filter((c) => /discussions$/.test(c.p));
  assert.deepStrictEqual(disc[0].body, { body: 'nice', position: { position_type: 'text', base_sha: 'b', start_sha: 's', head_sha: 'h', old_path: 'a.js', new_path: 'a.js', new_line: 2 } });
  assert.deepStrictEqual(disc[1].body.position.old_line, 3, 'a context line carries both line numbers');
  assert.deepStrictEqual(disc[1].body.position.new_line, 4);
  assert.deepStrictEqual(calls.find((c) => /notes$/.test(c.p)).body, { body: 'LGTM' });
  assert.deepStrictEqual(calls.find((c) => /approve$/.test(c.p)).body, { sha: 'h' });
});

test('GitLab review: no diff_refs means no sha, nothing posted', async () => {
  const { d, calls } = stub('gitlab', [
    [/merge_requests\/5\/diffs\?page=1&/, { ok: true, data: [] }],
    [/^GET \/projects\/acme%2Fshop\/merge_requests\/5$/, { ok: true, data: { iid: 5 } }],
  ]);
  const r = await pr.postReview(CWD, 5, { event: 'APPROVE' }, d);
  assert.match(r.error, /missing sha/);
  assert.ok(!calls.some((c) => c.method === 'POST'));
});

// ---- checkout (real local git) -------------------------------------------
function sh(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim(); }

function makeRepo() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-review-')));
  const origin = path.join(base, 'origin.git');
  const seed = path.join(base, 'seed');
  const work = path.join(base, 'shop');
  sh(base, 'init', '--bare', '-b', 'main', origin);
  fs.mkdirSync(seed);
  sh(seed, 'init', '-b', 'main');
  sh(seed, 'config', 'user.email', 't@example.com');
  sh(seed, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-m', 'first');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', 'origin', 'main');
  // Someone else's pull request: a commit only on refs/pull/1/head.
  sh(seed, 'checkout', '-b', 'contrib');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\ntwo\n');
  sh(seed, 'commit', '-am', 'contribution');
  sh(seed, 'push', 'origin', 'contrib:refs/pull/1/head');
  sh(base, 'clone', origin, work);
  return { base, origin, seed, work };
}

function gitDeps(work) {
  return {
    remoteInfo: async () => ({ ok: true, branch: 'main', origin: { name: 'origin', host: 'github.com', url: 'https://github.com/acme/shop.git' } }),
    accountFor: () => null, // checkout works from the host name even when no account is signed in
    git: (cwd, args, timeout) => pr.runGit(cwd, args, { timeout }),
  };
}

test('checkout: fetches refs/pull/N/head into its own worktree; the current checkout is untouched; reused next time', async () => {
  const { base, seed, work } = makeRepo();
  try {
    const headBefore = sh(work, 'rev-parse', 'HEAD');
    const r = await pr.checkoutPr(work, 1, gitDeps(work));
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.path, path.join(base, 'shop-akron-pr-1'));
    assert.strictEqual(r.reused, false);
    assert.strictEqual(fs.readFileSync(path.join(r.path, 'a.txt'), 'utf8'), 'one\ntwo\n');
    assert.strictEqual(sh(r.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'akron-pr-1');
    assert.strictEqual(sh(work, 'rev-parse', 'HEAD'), headBefore, 'current checkout not moved');
    assert.strictEqual(sh(work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.strictEqual(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'one\n');
    // The author pushes again; the second checkout reuses the worktree and fast-forwards it.
    fs.writeFileSync(path.join(seed, 'a.txt'), 'one\ntwo\nthree\n');
    sh(seed, 'commit', '-am', 'more');
    sh(seed, 'push', '-f', 'origin', 'contrib:refs/pull/1/head');
    const r2 = await pr.checkoutPr(work, 1, gitDeps(work));
    assert.strictEqual(r2.ok, true, r2.error);
    assert.strictEqual(r2.reused, true);
    assert.strictEqual(r2.updated, true);
    assert.strictEqual(r2.path, r.path);
    assert.strictEqual(fs.readFileSync(path.join(r.path, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('checkout: command construction for GitHub and GitLab (fake git); bad input refused', async () => {
  for (const [host, src] of [['github.com', 'refs/pull/7/head'], ['gitlab.example.com', 'refs/merge-requests/7/head']]) {
    const seen = [];
    const d = {
      remoteInfo: async () => ({ ok: true, origin: { name: 'upstream', host, url: 'x' } }),
      accountFor: () => null,
      git: async (cwd, args) => {
        seen.push(args);
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { ok: true, out: path.join(CWD, 'nonexistent-repo-for-test') };
        if (args[0] === 'worktree' && args[1] === 'list') return { ok: true, out: '' };
        if (args[0] === 'rev-parse') return { ok: false, out: '' };
        return { ok: true, out: '' };
      },
    };
    const r = await pr.checkoutPr(CWD, 7, d);
    assert.strictEqual(r.ok, true, r.error);
    assert.deepStrictEqual(seen.find((a) => a[0] === 'fetch'), ['fetch', '--no-tags', 'upstream', `+${src}:refs/akron/pr/7`]);
    assert.deepStrictEqual(seen.find((a) => a[0] === 'worktree' && a[1] === 'add'), ['worktree', 'add', '-b', 'akron-pr-7', path.join(CWD, 'nonexistent-repo-for-test-akron-pr-7'), 'refs/akron/pr/7']);
    assert.ok(!seen.some((a) => a[0] === 'checkout' || a[0] === 'reset'), 'never switches or resets the current checkout');
  }
  const d0 = { remoteInfo: async () => ({ origin: { host: 'bitbucket.org', name: 'origin' } }), accountFor: () => null, git: async () => ({ ok: true, out: '' }) };
  assert.match((await pr.checkoutPr(CWD, 1, d0)).error, /GitHub and GitLab/);
  assert.match((await pr.checkoutPr(CWD, 'x', d0)).error, /number missing/);
  assert.match((await pr.checkoutPr('not/absolute', 1, d0)).error, /project folder/);
});

test('parseWorktrees reads git worktree list --porcelain', () => {
  const out = 'worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /r-akron-pr-1\nHEAD 2\nbranch refs/heads/akron-pr-1\n\nworktree /d\nHEAD 3\ndetached\n';
  assert.deepStrictEqual(pr.parseWorktrees(out), [{ path: '/r', branch: 'refs/heads/main' }, { path: '/r-akron-pr-1', branch: 'refs/heads/akron-pr-1' }, { path: '/d', branch: '' }]);
});

// ---- IPC + UI wiring -------------------------------------------------------
test('IPC handlers check the renderer and are registered next to git accounts; preload exposes them', async () => {
  const handlers = {};
  pr.register({ handle: (c, f) => { handlers[c] = f; } });
  assert.deepStrictEqual(Object.keys(handlers).sort(), ['pr:checkout', 'pr:files', 'pr:list', 'pr:postReview']);
  const evil = { senderFrame: { url: 'https://evil.example/' } };
  for (const c of Object.keys(handlers)) assert.deepStrictEqual(await handlers[c](evil, { cwd: CWD }), { ok: false, error: 'Untrusted renderer origin' });
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  assert.match(read('electron', 'ide', 'ipc.js'), /require\('\.\.\/pr-review'\)\.register\(ipcMain\)/);
  const preload = read('electron', 'preload.js');
  for (const [k, ch] of [['prList', 'pr:list'], ['prFiles', 'pr:files'], ['prCheckout', 'pr:checkout'], ['prPostReview', 'pr:postReview']]) {
    assert.ok(preload.includes(`${k}: (p) => ipcRenderer.invoke('${ch}', p)`), `preload ${k}`);
  }
  assert.match(read('src', 'components', 'chat', 'IssuesPrCard.jsx'), /<PrReviewList cwd=\{cwd\}/);
  const list = read('src', 'components', 'chat', 'PrReviewList.jsx');
  assert.match(list, /<CodeReviewPane/, 'the PR diff reuses the Review pane');
  for (const ev of ['APPROVE', 'REQUEST_CHANGES', 'COMMENT']) assert.ok(read('src', 'components', 'CodeReviewPane.jsx').includes(`submitReview('${ev}')`));
});

test('GitHub (hunt 12 Dec 2026): a comment with only file notes skips the review call; request-changes needs a summary', async () => {
  const { d, calls } = ghReviewStub();
  const r = await pr.postReview(CWD, 12, { event: 'COMMENT', comments: [{ path: 'src/login.js', body: 'whole file note' }] }, d);
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(!calls.some((c) => /reviews$/.test(c.p)), 'no empty review is sent');
  assert.ok(calls.some((c) => c.method === 'POST' && /\/comments$/.test(c.p)));
  const rc = await pr.postReview(CWD, 12, { event: 'REQUEST_CHANGES', comments: [{ path: 'src/login.js', body: 'note' }] }, d);
  assert.match(rc.error, /what should change/);
});
