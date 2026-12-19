'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const G = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (r, msg) => G(r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', msg);
function mkRepo() {
  const r = tmp('rh17-repo-');
  G(r, 'init', '-q', '-b', 'main');
  commit(r, 'one');
  return r;
}
const sched = require('../electron/scheduler');
const quiet = (fn) => {
  const w = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = () => true; process.stderr.write = () => true;
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = w; process.stderr.write = e; });
};

// ---- 1. a stop signal during the final save writes no second (partial) file ----
test('SIGINT while the final save is in flight: the chat gets the final reply once, no interrupted partial', async () => {
  const { runAgentCliTurn } = require('../electron/cli');
  const sessionDb = require('../electron/session-db');
  const cwd = tmp('rh17-cli-');
  const dbPath = path.join(cwd, 'db.sqlite');
  const orig = sessionDb.saveInboxChat;
  let fired = false;
  let exitCode; const exited = new Promise((r) => { exitCode = r; });
  sessionDb.saveInboxChat = async (conv, opts) => {
    const last = conv.messages[conv.messages.length - 1];
    if (!fired && last && last.role === 'assistant' && !last.interrupted) {
      fired = true;
      process.emit('SIGINT', 'SIGINT'); // the signal lands while this (final) save is running
      await new Promise((r) => setTimeout(r, 40));
    }
    return orig.call(sessionDb, conv, opts);
  };
  let res;
  try {
    res = await quiet(() => runAgentCliTurn({
      prompt: 'say hi', cwd, json: true, permissionMode: 'bypass', sessionDbPath: dbPath,
      runAgentImpl: async ({ emit }) => { emit({ type: 'delta', text: 'The final reply' }); return []; },
      exitImpl: (c) => exitCode(c),
    }));
    await Promise.race([exited, new Promise((r) => setTimeout(r, 500))]);
  } finally { sessionDb.saveInboxChat = orig; }
  assert.equal(fired, true);
  const msgs = sessionDb.readInboxChats(res.summary.convId, dbPath).flatMap((f) => f.conv.messages);
  const assistants = msgs.filter((m) => m.role === 'assistant');
  assert.equal(assistants.length, 1, JSON.stringify(assistants));
  assert.equal(assistants[0].content, 'The final reply');
  assert.ok(!assistants[0].interrupted);
});

// ---- 2/3. scheduler worktree reuse ----
test('a detached worktree with uncommitted work is not reused', async () => {
  const repo = mkRepo();
  const home = tmp('rh17-home-');
  const a = await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  G(a, 'checkout', '-q', '--detach');
  fs.writeFileSync(path.join(a, 'mine.txt'), 'user work');
  const b = await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.notEqual(b, a);
  assert.equal(fs.readFileSync(path.join(a, 'mine.txt'), 'utf8'), 'user work');
});

test('a clean detached worktree behind the source is moved to it; one with its own commit is kept', async () => {
  const repo = mkRepo();
  const home = tmp('rh17-home-');
  const a = await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  G(a, 'checkout', '-q', '--detach');
  commit(repo, 'two');
  const head = G(repo, 'rev-parse', 'HEAD');
  assert.equal(await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home }), a);
  assert.equal(G(a, 'rev-parse', 'HEAD'), head);
  commit(a, 'own work'); // detached with its own commit
  const b = await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.notEqual(b, a);
  assert.equal(path.basename(b), 'tk.wt2');
});

test('a reused clean worktree is fast-forwarded to the source branch; one with its own commits is not reused', async () => {
  const repo = mkRepo();
  const home = tmp('rh17-home-');
  const a = await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  commit(repo, 'two');
  commit(repo, 'three');
  const head = G(repo, 'rev-parse', 'HEAD');
  assert.equal(await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home }), a);
  assert.equal(G(a, 'rev-parse', 'HEAD'), head, 'moved to the current source');
  assert.equal(G(a, 'rev-parse', '--abbrev-ref', 'HEAD'), 'sched/tk');
  commit(a, 'task commit');
  const own = G(a, 'rev-parse', 'HEAD');
  commit(repo, 'four');
  const b = await sched.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.notEqual(b, a);
  assert.equal(G(a, 'rev-parse', 'HEAD'), own, 'its own commit is untouched');
  assert.equal(G(b, 'rev-parse', 'HEAD'), G(repo, 'rev-parse', 'HEAD'));
});

test('sourceBranch is the fast-forward target on reuse', async () => {
  const repo = mkRepo();
  const home = tmp('rh17-home-');
  G(repo, 'branch', 'release');
  const a = await sched.prepareTaskWorktree({ id: 'tk', cwd: repo, sourceBranch: 'release' }, { homeDir: home });
  G(repo, 'checkout', '-q', 'release'); commit(repo, 'rel2'); G(repo, 'checkout', '-q', 'main');
  assert.equal(await sched.prepareTaskWorktree({ id: 'tk', cwd: repo, sourceBranch: 'release' }, { homeDir: home }), a);
  assert.equal(G(a, 'rev-parse', 'HEAD'), G(repo, 'rev-parse', 'release'));
});
