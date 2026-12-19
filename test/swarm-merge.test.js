'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-merge (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const swarm = require('../electron/swarm');

test('a worker worktree (incl. a large binary-safe patch) is applied to the workspace quickly, uncommitted, and cleaned up', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-merge-'));
  const git = (args, cwd = root) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-wt-')), 'w');
  git(['worktree', 'add', '-q', '-b', 'swm-test', wt]);
  // > 64 KB so a stdin-piped patch would have to stream through a full pipe.
  fs.writeFileSync(path.join(wt, 'big.txt'), 'x'.repeat(300 * 1024) + '\n');
  fs.writeFileSync(path.join(wt, 'a.txt'), 'one\ntwo\n');
  git(['add', '-A'], wt); git(['commit', '-qm', 'worker'], wt);
  const t0 = Date.now();
  const out = await swarm.reconcileWorkerWorktrees([{ name: 'w', result: 'ok', worktree: { branch: 'swm-test', path: wt, gitRoot: root } }], root, () => {});
  assert.ok(Date.now() - t0 < 30000, 'merge must not hang');
  assert.equal(out.merged.length, 1);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'one\ntwo\n');
  assert.equal(fs.statSync(path.join(root, 'big.txt')).size, 300 * 1024 + 1);
  assert.equal(git(['log', '--oneline']).trim().split('\n').length, 1, 'not committed');
  assert.ok(!fs.existsSync(wt), 'worktree removed');
  assert.doesNotMatch(git(['branch']), /swm-test/, 'branch removed');
  assert.equal(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`akron-swarm-${process.pid}-`)).length, 0, 'temp patch removed');
});

test('a verifier in its own worktree sees the hunter\'s finished files; only its own work is merged', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ctx-'));
  const git = (args, cwd = root) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(root, 'app.js'), 'x\n');
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  let verifierSaw = null; let verifierPrompt = '';
  const runAgent = async (o) => {
    const text = String(o.messages[o.messages.length - 1].content || '');
    const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
    if (!m) return [{ role: 'assistant', content: 'ok' }];
    if (m[1].includes('hunt')) {
      fs.mkdirSync(path.join(o.cwd, 'security'), { recursive: true });
      fs.writeFileSync(path.join(o.cwd, 'security', 'findings.md'), 'FINDING-1\n');
    } else {
      const f = path.join(o.cwd, 'security', 'findings.md');
      verifierSaw = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
      verifierPrompt = text;
      fs.writeFileSync(path.join(o.cwd, 'security', 'VERIFIED.md'), 'CONFIRMED FINDING-1\n');
    }
    return [{ role: 'assistant', content: 'done' }];
  };
  const out = await swarm.swarm('audit', {
    runAgent, cwd: root, critique: false, useMemory: false, assignSkills: false, worktreeIsolation: 'worktree',
    provider: { model: 'm', baseURL: 'https://x.example/v1', apiKey: 'k' },
    tasks: [
      { title: 'Security verifier: disprove findings', prompt: 'verify', isolation: 'worktree' },
      { title: 'Security hunt: auth', prompt: 'hunt', isolation: 'worktree' },
    ],
  });
  assert.equal(verifierSaw, 'FINDING-1\n', 'the hunter\'s report was in the verifier\'s folder');
  assert.match(verifierPrompt, /THE FINISHED WORK YOU CHECK[\s\S]*security\/findings\.md/);
  assert.equal(fs.readFileSync(path.join(root, 'security', 'findings.md'), 'utf8'), 'FINDING-1\n');
  assert.equal(fs.readFileSync(path.join(root, 'security', 'VERIFIED.md'), 'utf8'), 'CONFIRMED FINDING-1\n');
  assert.ok(out.results.every((r) => r.status === 'done'));
});
