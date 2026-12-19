'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 53 (19 Dec 2026): eight findings of a read-only review of swarm.js, swarm-routing.js and
// task-router.js, each with its regression here. Repos live in temp folders; no IP but the
// documentation ranges; nothing reads or writes the owner's home.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');

const swarm = require('../electron/swarm');
const routing = require('../electron/swarm-routing');
const tr = require('../electron/task-router');

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const mkRepo = (tag, files = { 'a.txt': 'one\n' }) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-h53-${tag}-`)));
  git(root, 'init', '-q', '-b', 'main');
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(root, f), body);
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init');
  return root;
};
const cleanRepo = (root) => {
  try {
    for (const wt of git(root, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).slice(1)) {
      try { git(root, 'worktree', 'remove', '--force', wt.slice(9)); } catch (_) {}
    }
  } catch (_) {}
  fs.rmSync(root, { recursive: true, force: true });
};
const meOf = (o) => { const m = /you are @([^\s)"]+)/i.exec(String(o.messages[o.messages.length - 1].content || '')); return m ? m[1] : ''; };
const PROVIDER = { model: 'sup-model', baseURL: 'https://x.example/v1', apiKey: 'k' };
const base = (root, extra = {}) => ({
  cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, verifyWorkers: false,
  worktreeIsolation: 'worktree', concurrency: 2, provider: PROVIDER, ...extra,
});

// 1. An @mention follow-up round continues round 1's worktree: its edits are merged, not dropped.
test('1. a follow-up round that changes nothing keeps and merges round 1 edits', async () => {
  const root = mkRepo('mention');
  const events = [];
  let alphaRounds = 0;
  try {
    const out = await swarm.swarm('alpha edits, beta asks alpha', {
      ...base(root, { monitor: true }),
      emit: (e) => events.push(e),
      tasks: [
        { id: 't1', title: 'alpha', prompt: 'change a.txt', isolation: 'worktree' },
        { id: 't2', title: 'beta', prompt: 'ask alpha', isolation: 'worktree' },
      ],
      runAgent: async (o) => {
        const me = meOf(o);
        const text = String(o.messages[o.messages.length - 1].content || '');
        if (me === 'alpha') {
          alphaRounds++;
          if (/A team member addressed you/.test(text)) return [{ role: 'assistant', content: 'confirmed, nothing more to change' }];
          fs.writeFileSync(path.join(o.cwd, 'a.txt'), 'one\nALPHA WAS HERE\n');
          return [{ role: 'assistant', content: 'edited a.txt' }];
        }
        if (me === 'beta') {
          await o.localTools.swarm_post_message({ channel: 'general', text: '@alpha please confirm your change' });
          return [{ role: 'assistant', content: 'asked' }];
        }
        return [{ role: 'assistant', content: 'ok' }];
      },
    });
    assert.equal(alphaRounds, 2, 'alpha ran a follow-up round');
    assert.match(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), /ALPHA WAS HERE/, 'round 1 edit reached the checkout');
    const alpha = out.results.find((r) => r.name === 'alpha');
    assert.equal(alpha.status, 'done');
    assert.ok(alpha.worktree && alpha.worktree.merged, 'the result carries the merged worktree');
    assert.equal(out.conflicts.length, 0);
    assert.equal(git(root, 'branch', '--list', 'swm-*').trim(), '', 'no worker branch left behind');
  } finally { cleanRepo(root); }
});

// 2. A timed-out worker's kept worktree is on its result and released at the end: folder gone, branch kept and named.
test('2. a killed/timed-out worker kept worktree is recorded, its folder released and its branch named', async () => {
  const root = mkRepo('timeout');
  const events = [];
  try {
    const out = await swarm.swarm('slow worker', {
      ...base(root, { workerTimeoutMs: 1000, concurrency: 1 }),
      emit: (e) => events.push(e),
      tasks: [{ id: 't1', title: 'slow', prompt: 'write then hang', isolation: 'worktree' }],
      runAgent: async (o) => {
        fs.writeFileSync(path.join(o.cwd, 'slow.txt'), 'half done\n');
        // The stall timer is unref'd: a ref'd timer keeps the test process alive until it fires.
        await new Promise((resolve) => {
          const keep = setTimeout(resolve, 10000);
          const done = () => { clearTimeout(keep); resolve(); };
          if (o.signal.aborted) return done();
          o.signal.addEventListener('abort', done, { once: true });
        });
        throw new Error('aborted');
      },
    });
    const r = out.results[0];
    assert.equal(r.status, 'error');
    assert.equal(r.timedOut, true);
    assert.ok(r.keptWorktree && r.keptWorktree.branch, 'the kept worktree is on the result');
    const branch = r.keptWorktree.branch;
    assert.equal(git(root, 'show', `${branch}:slow.txt`), 'half done\n', 'the WIP commit on the branch holds the work');
    assert.ok(!fs.existsSync(r.keptWorktree.path), 'the temp folder is released');
    assert.ok(!git(root, 'worktree', 'list', '--porcelain').includes(r.keptWorktree.path), 'no dangling worktree entry');
    assert.deepEqual(out.keptBranches.map((k) => k.branch), [branch]);
    assert.ok(events.some((e) => e.type === 'notice' && e.text.includes(branch) && /kept on its branch/.test(e.text)), 'the branch is named to the person');
  } finally { cleanRepo(root); }
});

// 3. A required worktree that cannot be made fails the worker instead of running in the user's checkout.
test('3. a worktree that cannot be created fails the worker; inPlace allows the folder itself', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h53-nocommit-')));
  git(root, 'init', '-q', '-b', 'main'); // a repository with no commit: `git worktree add` has no HEAD
  const events = [];
  let ran = 0;
  try {
    const out = await swarm.swarm('edit in a repo without commits', {
      ...base(root),
      emit: (e) => events.push(e),
      tasks: [
        { id: 't1', title: 'isolated', prompt: 'write x', isolation: 'worktree' },
        { id: 't2', title: 'in-place', prompt: 'write y', isolation: 'worktree', inPlace: true },
      ],
      runAgent: async (o) => {
        ran++;
        assert.equal(fs.realpathSync(o.cwd), root, 'the in-place worker runs in the folder itself');
        fs.writeFileSync(path.join(o.cwd, 'y.txt'), 'y\n');
        return [{ role: 'assistant', content: 'done' }];
      },
    });
    const iso = out.results.find((r) => r.name === 'isolated');
    assert.equal(iso.status, 'error');
    assert.match(iso.result, /could not create a worktree/);
    assert.equal(ran, 1, 'only the in-place worker ran');
    assert.ok(!fs.existsSync(path.join(root, 'x.txt')));
    assert.equal(fs.readFileSync(path.join(root, 'y.txt'), 'utf8'), 'y\n');
    assert.ok(events.some((e) => e.type === 'swarm' && e.phase === 'no-worktree' && e.taskId === 't2'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 4. The user's merge in progress is never aborted; nothing is merged into that checkout.
test('4. a merge in progress in the checkout is detected, refused and left intact', async () => {
  const root = mkRepo('busy', { 'a.txt': 'one\n', 'b.txt': 'b\n' });
  try {
    assert.equal(await swarm.inProgressGitOperation(root), '');
    const baseHead = git(root, 'rev-parse', 'HEAD').trim();
    // The worker's branch and worktree: a change to b.txt only.
    const wtDir = path.join(root, '..', path.basename(root) + '-wt');
    git(root, 'worktree', 'add', '-q', '-b', 'swm-w', wtDir, baseHead);
    fs.writeFileSync(path.join(wtDir, 'b.txt'), 'b from worker\n');
    git(wtDir, 'commit', '-qam', 'swarm: w');
    // The user's own merge, stopped on a conflict in a.txt.
    git(root, 'checkout', '-qb', 'feature');
    fs.writeFileSync(path.join(root, 'a.txt'), 'feature\n'); git(root, 'commit', '-qam', 'feature');
    git(root, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(root, 'a.txt'), 'main\n'); git(root, 'commit', '-qam', 'main');
    try { git(root, 'merge', 'feature'); } catch (_) { /* conflict: the merge stays in progress */ }
    assert.ok(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD')), 'precondition: the user has a merge in progress');
    assert.equal(await swarm.inProgressGitOperation(root), 'merge');
    const mainBefore = git(root, 'rev-parse', 'HEAD').trim();
    const events = [];
    const r = { name: 'w', status: 'done', result: 'done', worktree: { branch: 'swm-w', path: wtDir, gitRoot: root, baseHead } };
    const out = await swarm.reconcileWorkerWorktrees([r], root, (e) => events.push(e), { autoCommit: true });
    assert.ok(fs.existsSync(path.join(root, '.git', 'MERGE_HEAD')), 'the USER merge is still in progress (not aborted)');
    assert.equal(git(root, 'rev-parse', 'HEAD').trim(), mainBefore, 'nothing was committed');
    assert.equal(fs.readFileSync(path.join(root, 'b.txt'), 'utf8'), 'b\n', 'nothing was written into the checkout');
    assert.equal(out.merged.length, 0);
    assert.equal(out.conflicts.length, 1);
    assert.match(out.conflicts[0].error, /merge in progress/);
    assert.equal(out.conflicts[0].branch, 'swm-w');
    assert.ok(!r.worktree.merged);
    assert.ok(events.some((e) => e.type === 'notice' && /merge in progress/.test(e.text) && e.text.includes('swm-w')));
    assert.equal(git(root, 'rev-parse', '--verify', 'swm-w').trim().length, 40, 'the worker branch is kept');
    // Source: only a merge this run started may be aborted.
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
    assert.match(src, /if \(autoCommit && ourMerge\) \{ try \{ \(await gitRun\(\['merge', '--abort'\]/);
  } finally {
    try { git(root, 'merge', '--abort'); } catch (_) {}
    cleanRepo(root);
  }
});

// 5. swarm_switch_model pins only a model the connection is known to offer.
test('5. switching to a model the connection does not offer keeps the current model; a roster model switches', async () => {
  const root = mkRepo('switch');
  const replies = [];
  try {
    const out = await swarm.swarm('switch models', {
      ...base(root, { concurrency: 1 }),
      orchestrator: { enabled: true, activeIndex: 0, providers: [
        { model: 'mid-1', baseURL: 'https://x.example/v1', apiKey: 'k', tier: 'heavy', frontier: true },
        { model: 'mid-2', baseURL: 'https://x.example/v1', apiKey: 'k', tier: 'heavy', frontier: true },
      ] },
      provider: { model: 'mid-1', baseURL: 'https://x.example/v1', apiKey: 'k' },
      emit: () => {},
      tasks: [{ id: 't1', title: 'switcher', prompt: 'switch', isolation: 'readonly' }],
      runAgent: async (o) => {
        const lt = o.localTools || {};
        if (lt.swarm_switch_model) {
          replies.push(String(await lt.swarm_switch_model({ model: 'made-up-9000' })));
          replies.push(String(await lt.swarm_switch_model({ model: 'mid-2' })));
        }
        return [{ role: 'assistant', content: 'done' }];
      },
    });
    assert.equal(replies.length, 2, 'the board tools were offered');
    assert.match(replies[0], /not offered/);
    assert.match(replies[0], /stays on/);
    assert.doesNotMatch(replies[0], /Switched/);
    assert.match(replies[1], /Switched @switcher to mid-2/);
    assert.equal(out.results[0].status, 'done');
  } finally { cleanRepo(root); }
});

// 6. nextFallback never returns an unusable row or the model that just failed.
test('6. nextFallback skips dead/cooling rows and the failed model; an unusable or same-as-failed override is not pinned', () => {
  const roster = [{ model: 'a', tier: 'heavy' }, { model: 'b', tier: 'heavy' }, { model: 'c', tier: 'heavy' }];
  const isUsable = (r) => r.model !== 'b';
  assert.equal(routing.nextFallback(roster, 'heavy', 'a', { isUsable }).row.model, 'c', 'the unusable next row is skipped');
  assert.equal(routing.nextFallback(roster, 'heavy', 'c', { isUsable }).row.model, 'a', 'the wrap-around skips the unusable row too');
  assert.equal(routing.nextFallback(roster, 'heavy', 'a', { isUsable: (r) => r.model === 'a' }), null, 'nothing usable but the failed model: null');
  assert.equal(routing.nextFallback(roster, 'heavy', 'a', { isUsable: () => false }), null);
  const ov = routing.nextFallback(roster, 'heavy', 'a', { isUsable, override: 'b' });
  assert.deepEqual([ov.row.model, ov.reason], ['c', 'fallback'], 'an unusable override is not used');
  const same = routing.nextFallback(roster, 'heavy', 'a', { isUsable, override: 'a', base: roster[0] });
  assert.deepEqual([same.row.model, same.reason], ['c', 'fallback'], 'an override equal to the failed model is not rebuilt on it');
  const pinned = routing.nextFallback(roster, 'heavy', 'a', { isUsable: (r) => r.model === 'c', override: 'brand-new', base: roster[0] });
  assert.deepEqual([pinned.row.model, pinned.row.tier, pinned.reason], ['brand-new', 'heavy', 'override']);
  assert.equal(pinned.row.id, 'override:brand-new');
  const okBase = routing.nextFallback(roster, 'heavy', 'a', { isUsable, override: 'brand-new', base: roster[2] });
  assert.equal(okBase.row.model, 'brand-new', 'a usable base still carries the pin');
});

// 7. task-router: nearest tier instead of an arbitrary first id; no hard-coded model; `model@N` parsed.
test('7a. pickTopRosterModel: nearest tier, null when no tier fits, fallbackId only without a roster', () => {
  const norm = (byTier) => ({ byTier: { fast: [], coder: [], planner: [], vision: [], longctx: [], ...byTier }, allIds: [...new Set(Object.values(byTier).flat())] });
  assert.equal(tr.pickTopRosterModel(norm({ planner: ['p1'] }), 'vision', 'x'), 'p1', 'vision falls to coder then planner');
  assert.equal(tr.pickTopRosterModel(norm({ fast: ['f1'] }), 'vision', 'x'), null, 'a vision job never gets a fast model');
  assert.equal(tr.pickTopRosterModel(norm({ fast: ['f1'] }), 'longctx', 'x'), null);
  assert.equal(tr.pickTopRosterModel(norm({ planner: ['p1'], fast: ['f1'] }), 'fast', 'x'), 'f1');
  assert.equal(tr.pickTopRosterModel(norm({ planner: ['p1'] }), 'fast', 'x'), 'p1', 'fast falls to coder then planner');
  assert.equal(tr.pickTopRosterModel({ byTier: { fast: [], coder: [], planner: [], vision: [], longctx: [] }, allIds: [] }, 'coder', 'given'), 'given', 'no roster: the given id');
  assert.equal(tr.pickTopRosterModel({ byTier: { fast: [], coder: [], planner: [], vision: [], longctx: [] }, allIds: ['u1', 'u2'] }, 'vision', 'x'), 'u1', 'an untiered roster: any id');
});

test('7b. fallbackModelFor never names a model the provider is not known to offer', () => {
  assert.equal(tr.fallbackModelFor({ oauthProvider: 'claude', model: 'auto' }, 'llama3.1', ['claude-sonnet-5-5']), 'claude-sonnet-5-5');
  assert.equal(tr.fallbackModelFor({ oauthProvider: 'claude', model: 'auto' }, 'claude-opus-5-5', ['claude-sonnet-5-5']), 'claude-opus-5-5', 'the classifier pick wins when the vendor offers it');
  assert.equal(tr.fallbackModelFor({ catalogModels: ['m1'], model: 'auto' }, 'zzz', ['llama3.1']), '', 'nothing known fits: no model, not a guess');
  assert.equal(tr.fallbackModelFor({ catalogModels: ['m1'], model: 'm1' }, 'zzz', ['llama3.1']), 'm1');
  assert.equal(tr.fallbackModelFor({ baseURL: 'https://x.example/v1', model: 'auto' }, '', ['llama3.1']), '', 'a bare endpoint with no pick: nothing hard-coded');
  assert.equal(tr.fallbackModelFor({ baseURL: 'https://x.example/v1', model: 'auto' }, 'their-model', ['llama3.1']), 'their-model');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'task-router.js'), 'utf8');
  assert.doesNotMatch(src, /\|\| 'llama3\.1'/, 'the hard-coded default is gone');
});

test('7b2. with no usable candidate the configured rows are the known list: a proof names the configured planner row', async () => {
  const roster = [
    { oauthProvider: 'claude', model: 'claude-haiku-5-5', role: 'fast' },
    { oauthProvider: 'claude', model: 'claude-sonnet-5-5', role: 'coder' },
    { oauthProvider: 'claude', model: 'claude-opus-5-5', role: 'planner' },
  ];
  const run = (text, floorRole) => tr.classifyAndSelect({
    messages: [{ role: 'user', content: text }], provider: { routingMode: 'auto' }, orchestrator: { enabled: true, providers: roster },
    oauthAccounts: [], autoRouterConfig: { enabled: false }, floorRole, timeoutMs: 300,
    callClassifier: async () => ({ content: JSON.stringify({ tier: 'small', role: 'fast', model: 'claude-haiku-5-5', complexity: 1 }) }),
  });
  const b = await run('prove that the product of two odd numbers is odd', '');
  assert.equal(b.chosen.model, 'claude-opus-5-5', 'the configured planner row, not a hard-coded name');
  const a = await run('add a reset button to the form', 'coder');
  assert.equal(a.chosen.model, 'claude-sonnet-5-5', 'the configured coder row');
  assert.equal(tr.fallbackModelFor({ routingMode: 'auto' }, '', ['zzz'], { role: 'planner', configured: [{ model: 'only-fast', role: 'fast' }] }), 'only-fast', 'nearest configured tier');
  assert.equal(tr.fallbackModelFor({ routingMode: 'auto' }, '', ['zzz'], { role: 'vision', configured: [{ model: 'only-fast', role: 'fast' }] }), '', 'a vision job never gets the fast row');
});

test('7c. pickFromRolePool matches pool entries written model@N', () => {
  assert.equal(tr.pickFromRolePool('coder', ['gpt-x', 'other'], { coder: ['gpt-x@2'] }), 'gpt-x');
  assert.equal(tr.pickFromRolePool('coder', ['gpt-x', 'other'], { coder: { models: ['nope@1', 'other @ 3'] } }), 'other');
  assert.equal(tr.pickFromRolePool('coder', [{ model: 'gpt-x' }], { coder: ['gpt-x@4'] }), 'gpt-x');
});

// 8. localEndpointAlive: only exactly this machine's hosts are probed, at the URL's real port.
test('8. a remote host whose name starts with localhost or 127.0.0.1 is not probed as local', async () => {
  const calls = [];
  const connect = ({ host, port }) => { calls.push({ host, port }); const s = new EventEmitter(); s.destroy = () => {}; setImmediate(() => s.emit('error', new Error('refused'))); return s; };
  let t = 1000000;
  const now = () => (t += 120000); // past the one-minute cache each call
  assert.equal(await tr.localEndpointAlive({ baseURL: 'http://localhost.corp.example/v1' }, { connect, now }), true);
  assert.equal(await tr.localEndpointAlive({ baseURL: 'http://127.0.0.1.nip.io:9/v1' }, { connect, now }), true);
  assert.equal(await tr.localEndpointAlive({ baseURL: 'https://localhost.example:8443/v1' }, { connect, now }), true);
  assert.equal(await tr.localEndpointAlive({ baseURL: 'http://evil.example/?x=localhost:3001' }, { connect, now }), true);
  assert.equal(calls.length, 0, 'no remote provider was probed at 127.0.0.1');
  assert.equal(await tr.localEndpointAlive({ baseURL: 'http://localhost:45123/v1' }, { connect, now }), false);
  assert.deepEqual(calls.pop(), { host: '127.0.0.1', port: 45123 });
  assert.equal(await tr.localEndpointAlive({ baseURL: 'http://[::1]:45124/v1' }, { connect, now }), false);
  assert.deepEqual(calls.pop(), { host: '::1', port: 45124 });
  assert.equal(await tr.localEndpointAlive({ baseURL: 'https://127.0.0.1/v1' }, { connect, now }), false);
  assert.deepEqual(calls.pop(), { host: '127.0.0.1', port: 443 });
  assert.equal(await tr.localEndpointAlive({ baseURL: 'http://0.0.0.0:45125' }, { connect, now }), false);
  assert.deepEqual(calls.pop(), { host: '127.0.0.1', port: 45125 });
});
