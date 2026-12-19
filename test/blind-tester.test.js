'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core('blind-tester', 'duet-review'); if (why) { require('node:test').test('blind-tester (private part)', { skip: why }, () => {}); return; } } // item 79b: skipped in the public copy
// Blind tester: it gets the goal and a runnable throwaway copy, never the diff,
// and reports what it saw fail with the command that shows it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const blind = require('../electron/blind-tester');
const duet = require('../electron/duet-review');

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-blind-t-')));
  fs.writeFileSync(path.join(root, 'add.js'), 'module.exports = (a, b) => a + b;\n');
  sh(root, 'init', '-q');
  sh(root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'add', '-A');
  sh(root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'start');
  // Uncommitted work: a changed file and a new one.
  fs.writeFileSync(path.join(root, 'add.js'), 'module.exports = (a, b) => a - b; // bug\n');
  fs.writeFileSync(path.join(root, 'mul.js'), 'module.exports = (a, b) => a * b;\n');
  return root;
}

test('the sandbox is a runnable copy with the uncommitted work, and goes away afterwards', async () => {
  const root = project();
  try {
    const box = await blind.makeSandbox(root);
    assert.notEqual(box.dir, root);
    assert.equal(box.kind, 'worktree');
    assert.match(fs.readFileSync(path.join(box.dir, 'add.js'), 'utf8'), /a - b/, 'changed file is the current version');
    assert.ok(fs.existsSync(path.join(box.dir, 'mul.js')), 'new file is there');
    await box.cleanup();
    assert.equal(fs.existsSync(box.dir), false);
    assert.equal(sh(root, 'worktree', 'list').split('\n').length, 1, 'no worktree left behind');
    assert.match(sh(root, 'status', '--porcelain'), /^M add\.js\n\?\? mul\.js$/, 'the real project is untouched');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the tester sees the goal, never the diff, works in the copy, and its failures carry a repro', async () => {
  const root = project();
  try {
    let seen = null;
    const fakeAgent = async (o) => {
      seen = o;
      // It can run the copy: the copy really computes 2 - 3.
      const got = execFileSync(process.execPath, ['-e', 'console.log(require("./add.js")(2,3))'], { cwd: o.cwd, encoding: 'utf8' }).trim();
      const text = `Ran the function.\n{"summary":"add is wrong","checked":["node -e add(2,3)"],"findings":[{"severity":"high","title":"add(2,3) returns ${got}","detail":"expected 5","repro":"node -e \\"console.log(require('./add.js')(2,3))\\""}]}`;
      o.emit({ type: 'delta', text });
      return [{ role: 'assistant', content: text }];
    };
    const r = await blind.runBlindTest({ cwd: root, goal: 'add(a, b) returns the sum of a and b', provider: { model: 'x' }, runAgent: fakeAgent });
    assert.equal(r.ok, true);
    assert.notEqual(seen.cwd, root, 'it works in a throwaway copy');
    assert.match(seen.messages[0].content, /add\(a, b\) returns the sum/);
    assert.doesNotMatch(seen.messages[0].content, /a - b|diff --git|\+\+\+ /, 'no diff in its brief');
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].title, 'add(2,3) returns -1');
    assert.match(r.findings[0].repro, /require\('\.\/add\.js'\)/);
    assert.equal(r.findings[0].category, 'behaviour');
    assert.equal(sh(root, 'worktree', 'list').split('\n').length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Duet Review adds the blind findings, unscored against the diff', async () => {
  const root = project();
  try {
    const chatFn = async () => ({ content: '{"summary":"looks fine","findings":[]}' });
    const blindFn = async (o) => {
      assert.equal(o.goal, 'sum two numbers');
      return { ok: true, summary: 'broken', checked: ['node test'], findings: [{ id: 'blind1', severity: 'high', category: 'behaviour', file: '', line: 0, title: 'returns -1', detail: 'expected 5', repro: 'node t.js', confidence: 80, pass: 'blind' }] };
    };
    const r = await duet.runDuetReview({ cwd: root, primaryProvider: { model: 'claude-x' }, secondProvider: { model: 'gemini-y' }, chatFn, blind: true, goal: 'sum two numbers', blindFn });
    assert.equal(r.ok, true);
    assert.equal(r.blind.ok, true);
    assert.equal(r.blind.count, 1);
    assert.equal(r.findings[0].title, 'returns -1');
    assert.equal(r.findings[0].repro, 'node t.js');
    // Without the switch, no blind pass runs.
    const r2 = await duet.runDuetReview({ cwd: root, primaryProvider: { model: 'claude-x' }, secondProvider: { model: 'gemini-y' }, chatFn, blindFn: () => { throw new Error('must not run'); } });
    assert.equal(r2.blind, null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const ipc = require('./helpers/split-src').readSplit('electron/ipc/ipc-features.js');
  assert.match(ipc, /blind: Boolean\(payload\.blind\),/);
  assert.match(ipc, /runAgentFn: runAgent,/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'DuetReviewPanel.jsx'), 'utf8'), /data-testid="duet-blind"/);
});

test('the blind tester attacks cross-user access and bad amounts (Gemini module 2)', () => {
  const { blindPrompt } = require('../electron/blind-tester');
  const p = blindPrompt('A shop where users place orders', 4100);
  assert.match(p, /as user B, try to read, change and delete what user A created/);
  assert.match(p, /no login and with an expired or forged token/);
  assert.match(p, /zero, negative, huge and non-numeric values/);
});
