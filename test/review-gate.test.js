'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const rg = require('../electron/review-gate');

test('the reviewer is a different model, preferably from another vendor', () => {
  const list = [
    { model: 'claude-sonnet-5-5', oauthProvider: 'claude:me' },
    { model: 'claude-haiku-5-5', oauthProvider: 'claude:me' },
    { model: 'gpt-5.5', oauthProvider: 'chatgpt:me' },
  ];
  assert.strictEqual(rg.pickReviewer(list, 0).model, 'gpt-5.5');
  assert.strictEqual(rg.pickReviewer(list.slice(0, 2), 0).model, 'claude-haiku-5-5', 'same vendor, other model, when nothing else');
  assert.strictEqual(rg.pickReviewer([list[0]], 0), null, 'single model: no review');
});

test('review replies are parsed from fenced or chatty JSON; empty means approved', () => {
  const r = rg.parseReview('Here you go:\n```json\n{"issues":[{"file":"a.js","line":3,"severity":"high","problem":"total is undefined","fix":"declare it"}]}\n```');
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].severity, 'high');
  assert.deepStrictEqual(rg.parseReview('{"issues":[]}'), []);
  assert.strictEqual(rg.parseReview('looks good to me'), null);
  assert.match(rg.formatIssues(r), /1\. \[high\] a\.js:3 — total is undefined Fix: declare it/);
});

test('diffFor shows tracked edits and new files in a git repo', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-'));
  const git = (...a) => execFileSync('git', ['-C', d, ...a], { stdio: 'ignore' });
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(d, 'a.js'), 'const x = 1;\n'); git('add', '.'); git('commit', '-qm', 'i');
  fs.writeFileSync(path.join(d, 'a.js'), 'const x = 2;\n');
  fs.writeFileSync(path.join(d, 'b.js'), 'export const y = 3;\n');
  const diff = rg.diffFor(d, [path.join(d, 'a.js'), path.join(d, 'b.js')]);
  assert.match(diff, /-const x = 1;/);
  assert.match(diff, /\+const x = 2;/);
  assert.match(diff, /b\.js \(new file\)[\s\S]*\+export const y = 3;/);
  fs.rmSync(d, { recursive: true, force: true });
});
