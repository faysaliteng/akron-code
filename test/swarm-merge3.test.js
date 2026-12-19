'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-merge3 (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Roadmap Phase 6: when two swarm workers changed the same file, their worktrees
// are merged with a real 3-way merge; conflicts left over go to one resolver turn
// (stubbed here: no model), whose result must pass a syntax check before it is kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const swarm = require('../electron/swarm');
const merge3 = require('../electron/swarm-merge3');

// Every temp folder this file makes is removed when it ends (they piled up in the temp folder).
const MADE = [];
const tmp = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); MADE.push(d); return d; };
test.after(() => { for (const d of MADE) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

const LIB = ['function a() {', '  return 1;', '}', '', 'function b() {', '  return 2;', '}', '', 'module.exports = { a, b };', ''].join('\n');

function repo(files) {
  const root = tmp('akron-m3-');
  const git = (args, cwd = root) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(root, f), c);
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  const worker = (branch, edit) => {
    const wt = path.join(tmp('akron-m3wt-'), 'w');
    git(['worktree', 'add', '-q', '-b', branch, wt]);
    edit(wt);
    git(['add', '-A'], wt); git(['commit', '-qm', branch], wt);
    return { branch, path: wt, gitRoot: root };
  };
  return { root, git, worker };
}

const edit = (wt, f, from, to) => {
  const p = path.join(wt, f);
  const s = fs.readFileSync(p, 'utf8');
  assert.ok(s.includes(from), `fixture has ${from}`);
  fs.writeFileSync(p, s.replace(from, to));
};

test('mergeFile3: separate changes merge cleanly; the same line conflicts', async () => {
  const base = Buffer.from('one\ntwo\nthree\nfour\nfive\nsix\n');
  const ours = Buffer.from('ONE\ntwo\nthree\nfour\nfive\nsix\n');
  const theirs = Buffer.from('one\ntwo\nthree\nfour\nfive\nSIX\n');
  const clean = await merge3.mergeFile3({ base, ours, theirs });
  assert.equal(clean.clean, true);
  assert.equal(clean.content.toString(), 'ONE\ntwo\nthree\nfour\nfive\nSIX\n');
  const clash = await merge3.mergeFile3({ base, ours, theirs: Buffer.from('uno\ntwo\nthree\nfour\nfive\nsix\n') });
  assert.equal(clash.clean, false);
  assert.ok(merge3.hasMarkers(clash.content.toString()));
});

test('parseResolverReply reads FILE blocks and JSON; only the asked files', () => {
  const t = 'note\n=== FILE: lib.js ===\nconst x = 1;\n=== END FILE ===\n=== FILE: other.js ===\nx\n=== END FILE ===';
  assert.deepEqual(merge3.parseResolverReply(t, ['lib.js']), { 'lib.js': 'const x = 1;\n' });
  assert.deepEqual(merge3.parseResolverReply('{"files":{"a.py":"print(1)\\n"}}'), { 'a.py': 'print(1)\n' });
});

test('two workers change nearby lines of one file: git apply fails, the 3-way merge keeps both', async () => {
  const { root, worker } = repo({ 'lib.js': LIB });
  const wA = worker('swm-a', (wt) => edit(wt, 'lib.js', '  return 1;', '  return 10;'));
  const wB = worker('swm-b', (wt) => edit(wt, 'lib.js', 'function b() {', 'function b(x = 20) {'));
  const events = [];
  const out = await swarm.reconcileWorkerWorktrees([
    { name: 'alpha', title: 'make a() return 10', result: 'ok', status: 'done', worktree: wA },
    { name: 'beta', title: 'give b() a default argument', result: 'ok', status: 'done', worktree: wB },
  ], root, (e) => events.push(e), { resolver: async () => { throw new Error('resolver must not be needed'); } });
  assert.equal(out.conflicts.length, 0, JSON.stringify(out.conflicts));
  assert.equal(out.merged.length, 2);
  const now = fs.readFileSync(path.join(root, 'lib.js'), 'utf8');
  assert.match(now, /return 10;/);
  assert.match(now, /function b\(x = 20\)/);
  assert.deepEqual(out.resolved.map((r) => r.worker), ['beta']);
  assert.deepEqual(out.resolved[0].threeWay, ['lib.js']);
  assert.ok(!fs.existsSync(wB.path), 'merged worktree removed');
});

test('a real conflict goes to one resolver turn with both intents; its checked result is kept', async () => {
  const { root, worker } = repo({ 'lib.js': LIB });
  const wA = worker('swm-c', (wt) => edit(wt, 'lib.js', '  return 1;', '  return 1 + 100; // alpha'));
  const wB = worker('swm-d', (wt) => edit(wt, 'lib.js', '  return 1;', '  return 1 * 2; // beta'));
  let asked = null;
  const out = await swarm.reconcileWorkerWorktrees([
    { name: 'alpha', title: 'add one hundred in a()', result: 'Added 100.', status: 'done', worktree: wA },
    { name: 'beta', title: 'double the value in a()', result: 'Doubled it.', status: 'done', worktree: wB },
  ], root, () => {}, {
    resolver: async (req) => {
      asked = req;
      return `=== FILE: lib.js ===\n${LIB.replace('  return 1;', '  return (1 + 100) * 2; // alpha + beta').trimEnd()}\n=== END FILE ===`;
    },
  });
  assert.ok(asked, 'the resolver was asked');
  assert.match(asked.prompt, /add one hundred in a\(\)/, 'ours intent in the prompt');
  assert.match(asked.prompt, /double the value in a\(\)/, 'theirs intent in the prompt');
  assert.match(asked.prompt, /<<<<<<< ours/, 'the conflicted file with markers');
  assert.equal(out.conflicts.length, 0);
  assert.deepEqual(out.resolved.find((r) => r.worker === 'beta').resolved, ['lib.js']);
  assert.match(fs.readFileSync(path.join(root, 'lib.js'), 'utf8'), /return \(1 \+ 100\) \* 2;/);
});

test('a resolver result that does not parse is rejected: the file is put back and the conflict reported', async () => {
  const { root, worker } = repo({ 'lib.js': LIB });
  const wA = worker('swm-e', (wt) => edit(wt, 'lib.js', '  return 1;', '  return 111;'));
  const wB = worker('swm-f', (wt) => edit(wt, 'lib.js', '  return 1;', '  return 222;'));
  const out = await swarm.reconcileWorkerWorktrees([
    { name: 'alpha', title: 'a', result: 'ok', status: 'done', worktree: wA },
    { name: 'beta', title: 'b', result: 'ok', status: 'done', worktree: wB },
  ], root, () => {}, { resolver: async () => '=== FILE: lib.js ===\nfunction a( {\n  return 333;\n=== END FILE ===' });
  assert.equal(out.conflicts.length, 1);
  assert.equal(out.conflicts[0].worker, 'beta');
  assert.match(out.conflicts[0].error, /does not pass its check/);
  assert.match(fs.readFileSync(path.join(root, 'lib.js'), 'utf8'), /return 111;/, 'alpha\'s merged version is back on disk');
  assert.ok(fs.existsSync(wB.path), 'the conflicting worktree is kept for manual resolution');
});

test('a resolver that leaves conflict markers is rejected too; no resolver means the manual path', async () => {
  const { root, worker } = repo({ 'notes.txt': 'line\n' });
  const wA = worker('swm-g', (wt) => fs.writeFileSync(path.join(wt, 'notes.txt'), 'alpha line\n'));
  const wB = worker('swm-h', (wt) => fs.writeFileSync(path.join(wt, 'notes.txt'), 'beta line\n'));
  const out = await swarm.reconcileWorkerWorktrees([
    { name: 'alpha', title: 'a', result: 'ok', status: 'done', worktree: wA },
    { name: 'beta', title: 'b', result: 'ok', status: 'done', worktree: wB },
  ], root, () => {}, { resolver: async ({ files }) => `=== FILE: notes.txt ===\n${files[0].merged.trimEnd()}\n=== END FILE ===` });
  assert.equal(out.conflicts.length, 1);
  assert.match(out.conflicts[0].error, /conflict markers/);
  assert.equal(fs.readFileSync(path.join(root, 'notes.txt'), 'utf8'), 'alpha line\n');

  const r2 = repo({ 'notes.txt': 'line\n' });
  const a2 = r2.worker('swm-i', (wt) => fs.writeFileSync(path.join(wt, 'notes.txt'), 'alpha\n'));
  const b2 = r2.worker('swm-j', (wt) => fs.writeFileSync(path.join(wt, 'notes.txt'), 'beta\n'));
  const out2 = await swarm.reconcileWorkerWorktrees([
    { name: 'alpha', result: 'ok', worktree: a2 }, { name: 'beta', result: 'ok', worktree: b2 },
  ], r2.root, () => {});
  assert.equal(out2.conflicts.length, 1);
  assert.match(out2.conflicts[0].error, /no resolver/);
});

test('a paused (unfinished) worker is not merged: its worktree waits for its resume', async () => {
  const { root, worker } = repo({ 'lib.js': LIB });
  const wA = worker('swm-k', (wt) => edit(wt, 'lib.js', '  return 1;', '  return 5;'));
  const out = await swarm.reconcileWorkerWorktrees([{ name: 'alpha', result: 'partial', status: 'paused', worktree: wA }], root, () => {});
  assert.equal(out.merged.length, 0);
  assert.ok(fs.existsSync(wA.path));
  assert.match(fs.readFileSync(path.join(root, 'lib.js'), 'utf8'), /return 1;/);
});

test('swarm: two workers edit the same line; the Supervisor\'s model resolves it once and the result is checked', async () => {
  const { root, git } = repo({ 'lib.js': LIB });
  const prompts = [];
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    if (/Two workers of a team changed the same file/.test(text)) {
      prompts.push({ kind: 'resolver', model: o.provider && o.provider.model, tools: o.toolAllow ? [...o.toolAllow] : null, text });
      return [{ role: 'assistant', content: `=== FILE: lib.js ===\n${LIB.replace('  return 1;', '  return 7 + 8; // both').trimEnd()}\n=== END FILE ===` }];
    }
    const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
    if (!m) return [{ role: 'assistant', content: 'ok' }];
    const p = path.join(o.cwd, 'lib.js');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('  return 1;', m[1].includes('seven') ? '  return 7;' : '  return 8;'));
    return [{ role: 'assistant', content: `done\nREPORT\nFiles: lib.js\nChecks: none\nBlockers: none` }];
  };
  const out = await swarm.swarm('change a()', {
    runAgent, cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, worktreeIsolation: 'worktree',
    provider: { model: 'sup-model', baseURL: 'https://x.example/v1', apiKey: 'k' },
    tasks: [
      { id: 't1', title: 'return seven', prompt: 'make a() return 7', isolation: 'worktree' },
      { id: 't2', title: 'return eight', prompt: 'make a() return 8', isolation: 'worktree' },
    ],
  });
  const resolverCalls = prompts.filter((p) => p.kind === 'resolver');
  assert.equal(resolverCalls.length, 1, 'one resolver turn');
  assert.equal(resolverCalls[0].model, 'sup-model', 'on the Supervisor\'s model');
  assert.deepEqual(resolverCalls[0].tools, ['__none__'], 'no tools in the resolver turn');
  assert.match(fs.readFileSync(path.join(root, 'lib.js'), 'utf8'), /return 7 \+ 8; \/\/ both/);
  assert.equal(out.conflictsResolved.length, 1);
  assert.equal(git(['log', '--oneline']).trim().split('\n').length, 1, 'still uncommitted in the user\'s branch');
  assert.ok(out.results.every((r) => r.status === 'done'));
});
