'use strict';
require('./helpers/seal-home');
// Hunt 42 (git): trusted-sender + cwd checks on the git IPC handlers, a pull that never auto-merges, the pull
// request head matching the pushed branch, GitLab merge with sha, check-run paging, forced worktree removal.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ga = require('../electron/git-accounts');
const flow = require('../electron/git-flow');

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.test', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.test' });
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, env: ENV, encoding: 'utf8' }).trim();
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `hunt42-${p}-`));
const TRUSTED = { senderFrame: { url: 'file:///app/index.html' } };
const EVIL = { senderFrame: { url: 'https://evil.example/' } };

function handlers() {
  const map = {};
  ga.register({ handle: (n, f) => { map[n] = f; } });
  return map;
}

// ---------------------------------------------------------------- bug 2
test('git IPC handlers that change things refuse an untrusted sender and a missing or relative cwd', async () => {
  const h = handlers();
  const dir = mk('cwd');
  for (const name of ['git:push', 'git:pull', 'git:sync', 'git:init', 'git:publish', 'git:createPr', 'git:fetch']) {
    const bad = await h[name](EVIL, { cwd: dir });
    assert.strictEqual(bad.ok, false, name + ' untrusted');
    assert.match(bad.error, /Untrusted/, name);
    for (const cwd of [undefined, '', '.', 'relative/dir', path.join(dir, 'missing')]) {
      const r = await h[name](TRUSTED, { cwd });
      assert.strictEqual(r.ok, false, `${name} cwd=${cwd}`);
      assert.match(r.error, /project folder/, `${name} cwd=${cwd}`);
    }
  }
  for (const name of ['gitacct:add', 'gitacct:remove', 'git:clone']) {
    const r = await h[name](EVIL, { host: 'github.com', token: 'x'.repeat(20), url: 'https://x.test/a/b.git' });
    assert.strictEqual(r.ok, false, name);
    assert.match(r.error, /Untrusted/, name);
  }
  const c = await h['git:clone'](TRUSTED, { url: 'https://example.invalid/a/b.git', parentDir: 'relative' });
  assert.strictEqual(c.ok, false);
  assert.match(c.error, /full path/);
  // a trusted sender with a real folder still works (init)
  const ok = await h['git:init'](TRUSTED, { cwd: dir });
  assert.strictEqual(ok.ok, true);
  assert.ok(fs.existsSync(path.join(dir, '.git')));
});

// ---------------------------------------------------------------- bug 4
test('pull never auto-merges: diverged branches are reported and the repository is left clean', async () => {
  const root = mk('pull');
  const bare = path.join(root, 'bare.git');
  fs.mkdirSync(bare);
  sh(bare, 'init', '--bare', '-b', 'main');
  const a = path.join(root, 'a'), b = path.join(root, 'b');
  sh(root, 'clone', bare, a);
  sh(a, 'checkout', '-B', 'main');
  fs.writeFileSync(path.join(a, 'f.txt'), 'base\n');
  sh(a, 'add', '.'); sh(a, 'commit', '-m', 'base'); sh(a, 'push', '-u', 'origin', 'main');
  sh(root, 'clone', bare, b);
  fs.writeFileSync(path.join(b, 'f.txt'), 'from b\n');
  sh(b, 'commit', '-am', 'b'); sh(b, 'push');
  fs.writeFileSync(path.join(a, 'f.txt'), 'from a\n');
  sh(a, 'commit', '-am', 'a');
  const r = await ga.pull(a);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.diverged, true);
  assert.match(r.error, /diverged/i);
  assert.ok(!fs.existsSync(path.join(a, '.git', 'MERGE_HEAD')), 'no merge was started');
  assert.strictEqual(fs.readFileSync(path.join(a, 'f.txt'), 'utf8'), 'from a\n', 'no conflict markers');
  assert.strictEqual(sh(a, 'status', '--porcelain'), '');
  // the fast-forward path is unchanged
  fs.writeFileSync(path.join(b, 'g.txt'), 'g\n');
  sh(b, 'add', '.'); sh(b, 'commit', '-m', 'g');
  const c = path.join(root, 'c');
  sh(root, 'clone', bare, c);
  sh(c, 'reset', '--hard', 'origin/main~1');
  const ff = await ga.pull(c);
  assert.strictEqual(ff.ok, true);
});

// ---------------------------------------------------------------- bug 7
test('createPullRequest uses the upstream branch name that push really updated', async () => {
  const root = mk('pr');
  const bare = path.join(root, 'bare.git');
  fs.mkdirSync(bare);
  sh(bare, 'init', '--bare', '-b', 'main');
  const w = path.join(root, 'w');
  fs.mkdirSync(w);
  sh(w, 'init', '-b', 'main');
  fs.writeFileSync(path.join(w, 'f'), '1');
  sh(w, 'add', '.'); sh(w, 'commit', '-m', 'one');
  sh(w, 'remote', 'add', 'origin', 'https://github.example.test/acme/shop.git');
  sh(w, 'config', 'remote.origin.pushurl', bare);
  sh(w, 'checkout', '-b', 'local-name');
  fs.writeFileSync(path.join(w, 'f'), '2');
  sh(w, 'commit', '-am', 'two');
  sh(w, 'update-ref', 'refs/remotes/origin/remote-name', 'HEAD~1');
  sh(w, 'config', 'branch.local-name.remote', 'origin');
  sh(w, 'config', 'branch.local-name.merge', 'refs/heads/remote-name');
  require('../electron/secretstore').set('git.accounts', JSON.stringify([{ host: 'github.example.test', kind: 'github', token: 'tok-1234567890', username: 'x' }]));
  const realFetch = global.fetch;
  const posts = [];
  global.fetch = async (url, o) => {
    if (o && o.method === 'POST') { posts.push(JSON.parse(o.body)); return { ok: true, status: 201, json: async () => ({ html_url: 'u', number: 5 }), headers: { get: () => '' } }; }
    return { ok: true, status: 200, json: async () => ({ default_branch: 'main' }), headers: { get: () => '' } };
  };
  try {
    const r = await ga.createPullRequest(w, { title: 'T' });
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(posts[0].head, 'remote-name');
    assert.match(sh(bare, 'branch', '--list', 'remote-name'), /remote-name/, 'the commit went to the branch the PR points at');
  } finally { global.fetch = realFetch; }
});

// ---------------------------------------------------------------- bugs 5 + 6
function stub(kind, routes) {
  const calls = [];
  return {
    calls,
    d: {
      remoteInfo: async () => ({ ok: true, branch: 'feat', origin: { host: kind === 'gitlab' ? 'gitlab.com' : 'github.com', url: 'https://example/acme/shop.git' } }),
      repoPathOf: () => 'acme/shop',
      accountFor: () => ({ kind, host: 'x', token: 't' }),
      api: async (acct, method, p, body) => {
        calls.push({ method, p, body });
        for (const [re, res] of routes) if (re.test(`${method} ${p}`)) return typeof res === 'function' ? res(p, body) : res;
        return { ok: false, status: 404, data: { message: 'not stubbed: ' + p } };
      },
    },
  };
}

test('GitLab merge sends the checked sha and reads a 409 as "the branch moved"', async () => {
  const { d, calls } = stub('gitlab', [[/^PUT .*\/merge$/, (p, body) => (body.sha === 'abc1234' ? { ok: false, status: 409, data: { message: 'SHA does not match HEAD of source branch' } } : { ok: true, status: 200, data: {} })]]);
  const r = await flow.mergePr('/p', { number: 4, sha: 'abc1234' }, d);
  assert.strictEqual(calls[0].body.sha, 'abc1234');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.moved, true);
});

const run = (name, conclusion = 'success') => ({ name, status: 'completed', conclusion, html_url: '' });

test('GitHub check runs are read across pages: a failure on page 2 makes the pull request red', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => run('ok' + i));
  const page2 = [...Array.from({ length: 49 }, (_, i) => run('ok2-' + i)), run('lint', 'failure')];
  const { d } = stub('github', [
    [/^GET \/repos\/acme\/shop\/pulls\?state=open/, { ok: true, data: [{ number: 12, title: 't', html_url: 'u', head: { sha: 'abc' } }] }],
    [/check-runs(?!.*&page=[2-9])/, { ok: true, data: { total_count: 150, check_runs: page1 } }],
    [/check-runs.*&page=2$/, { ok: true, data: { total_count: 150, check_runs: page2 } }],
    [/\/status$/, { ok: true, data: { statuses: [] } }],
  ]);
  const r = await flow.prStatus('/p', d);
  assert.strictEqual(r.checks.length, 150);
  assert.strictEqual(r.summary.overall, 'failed');
});

test('GitHub check runs that cannot all be loaded never read as passed', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => run('ok' + i));
  const { d } = stub('github', [
    [/^GET \/repos\/acme\/shop\/pulls\?state=open/, { ok: true, data: [{ number: 12, title: 't', html_url: 'u', head: { sha: 'abc' } }] }],
    [/check-runs(?!.*&page=[2-9])/, { ok: true, data: { total_count: 150, check_runs: page1 } }],
    [/check-runs.*&page=2$/, { ok: false, status: 502, data: null }],
    [/\/status$/, { ok: true, data: { statuses: [] } }],
  ]);
  const r = await flow.prStatus('/p', d);
  assert.notStrictEqual(r.summary.overall, 'passed');
});

// ---------------------------------------------------------------- bug 3
test('worktreeSafeRemove / worktreeSleep: trusted sender only, and force needs a native yes', async () => {
  const map = {};
  require('../electron/ipc/ipc-agent-hub')({ ipcMain: { handle: (n, f) => { map[n] = f; } } });
  const safety = require('../electron/worktree-safety');
  const confirmMod = require('../electron/ipc-confirm');
  const origs = { safeRemove: safety.safeRemove, sleepWorktree: safety.sleepWorktree, confirm: confirmMod.confirm };
  const seen = [];
  let answer = false;
  safety.safeRemove = async (d, o) => { seen.push(['remove', d, o.force]); return { ok: true }; };
  safety.sleepWorktree = async (d, o) => { seen.push(['sleep', d, o.force]); return { ok: true }; };
  confirmMod.confirm = async () => answer;
  try {
    for (const [name, kind] of [['autobot:worktreeSafeRemove', 'remove'], ['autobot:worktreeSleep', 'sleep']]) {
      seen.length = 0;
      assert.match((await map[name](EVIL, '/w', { force: true })).error, /Untrusted/);
      assert.deepStrictEqual(seen, [], 'nothing ran for an untrusted sender');
      const no = await map[name](TRUSTED, '/w', { force: true });
      assert.strictEqual(no.ok, false);
      assert.strictEqual(no.declined, true);
      assert.deepStrictEqual(seen, [], 'declined: nothing ran');
      answer = true;
      assert.strictEqual((await map[name](TRUSTED, '/w', { force: true })).ok, true);
      assert.deepStrictEqual(seen, [[kind, '/w', true]]);
      answer = false;
      seen.length = 0;
      assert.strictEqual((await map[name](TRUSTED, '/w', {})).ok, true, 'a non-forced call needs no box');
      assert.deepStrictEqual(seen, [[kind, '/w', false]]);
    }
  } finally { Object.assign(safety, { safeRemove: origs.safeRemove, sleepWorktree: origs.sleepWorktree }); confirmMod.confirm = origs.confirm; }
});
