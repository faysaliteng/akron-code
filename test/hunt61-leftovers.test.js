'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Three small faults that the hunt of 23 Dec 2026 left for last.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('a command on an SSH host: a timeout in seconds is seconds, and it stays within ten minutes', () => {
  const ms = require('../electron/environments')._remoteTimeoutMs;
  assert.deepEqual([undefined, 0, 'x', 60, 90000, 5e6].map(ms), [120000, 120000, 120000, 60000, 90000, 600000]);
});

test('a webhook review without the pull request\'s commit says so: it never reviews what the folder has checked out', async () => {
  const srv = require('../electron/remote-server');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h61-wh-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q'); fs.writeFileSync(path.join(dir, 'a.txt'), 'x'); git('add', '.'); git('commit', '-qm', 'one');
  const seen = []; const comments = [];
  const go = (sha) => srv.runIsolatedWebhookReview({ event: 'pull_request', rootDir: dir, githubToken: '', payload: { pull_request: { number: 7, head: { sha }, comments_url: 'https://api.github.com/repos/o/r/issues/7/comments' } },
    onWebhookReview: async (o) => { seen.push(o.cwd); return { ok: true, summary: 'fine' }; }, onGitHubComment: async (c) => { comments.push(c); } });
  const no = await go('f'.repeat(40));
  assert.deepEqual([no.ok, no.commentPosted, seen.length, comments.length], [false, false, 0, 0]);
  assert.match(no.summary, /pull request #7 is not in this folder/);
  const yes = await go(git('rev-parse', 'HEAD'));
  assert.deepEqual([yes.ok, seen.length, comments.length], [true, 1, 1]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the schedule tool promises only what happens: a repeating task runs until it is deleted', () => {
  const def = require('../electron/tools').toolDefinitions.find((t) => t.name === 'CronCreate');
  assert.ok(def); assert.doesNotMatch(def.description, /expire/i);
});
