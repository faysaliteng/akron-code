'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-unmerged-conflict-reported (needs the protected core)', { skip: why }, () => {}); return; } }
// 11 Dec (1.8.0 coding/swarm/IDE test round): when the resolver's result for a same-file conflict
// failed its syntax check, the file was rightly put back and the worker's branch kept, but the person
// was never told: no notice, the worker showed as "done", and a run without the Supervisor review
// (critique off, or a review that failed) answered with only "[Worktree preserved: …]".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const swarm = require('../electron/swarm');

const LIB = 'function b() {\n  return 2;\n}\nmodule.exports = { b };\n';

test('a conflict the resolver could not fix is a notice, a line in the answer and summary.conflicts', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-unm-')));
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(root, 'lib.js'), LIB);
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  const events = [];
  try {
    const out = await swarm.swarm('two edits of b', {
      cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, verifyWorkers: false,
      worktreeIsolation: 'worktree', concurrency: 2, provider: { model: 'sup-model', baseURL: 'https://x.example/v1', apiKey: 'k' },
      emit: (e) => events.push(e),
      tasks: [
        { id: 't1', title: 'b twenty', prompt: 'b returns 20', isolation: 'worktree' },
        { id: 't2', title: 'b twenty-two', prompt: 'b returns 22', isolation: 'worktree' },
      ],
      runAgent: async (o) => {
        const text = String(o.messages[o.messages.length - 1].content || '');
        if (/Two workers of a team changed the same file/.test(text)) return [{ role: 'assistant', content: '=== FILE: lib.js ===\nfunction b( {\n=== END FILE ===' }];
        const m = /YOUR SUBTASK \([^)]*\): (.+)/.exec(text);
        if (!m) return [{ role: 'assistant', content: 'ok' }];
        const p = path.join(o.cwd, 'lib.js');
        fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('return 2;', m[1] === 'b twenty' ? 'return 20;' : 'return 22;'));
        return [{ role: 'assistant', content: 'done' }];
      },
    });
    const merged = fs.readFileSync(path.join(root, 'lib.js'), 'utf8');
    assert.ok(/return 2[02];/.test(merged) && !/function b\( \{/.test(merged), 'the broken resolution was not kept');
    assert.equal(out.conflicts.length, 1, 'summary lists the unmerged change');
    const c = out.conflicts[0];
    assert.deepEqual(c.files, ['lib.js']);
    assert.match(out.answer, new RegExp(`NOT MERGED, needs manual resolution: .*lib\\.js.*${c.branch}`));
    assert.ok(events.some((e) => e.type === 'notice' && /was NOT merged/.test(e.text) && e.text.includes(c.branch)), 'the person gets a notice');
  } finally {
    // The kept worker worktree lives in the temp folder: remove it with the repo.
    try {
      for (const wt of git(['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).slice(1)) {
        try { git(['worktree', 'remove', '--force', wt.slice(9)]); } catch (_) {}
      }
    } catch (_) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
