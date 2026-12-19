require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const git = require('../electron/git');
const fim = require('../electron/ide/fim');
const rd = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('fileAtIndex returns the staged version', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh38-'));
  const g = (...a) => execFileSync('git', a, { cwd: d });
  g('init', '-q'); g('config', 'user.email', 'a@b.c'); g('config', 'user.name', 'x');
  fs.writeFileSync(path.join(d, 'f.txt'), 'a\nb\nc\n'); g('add', '.'); g('commit', '-qm', 'i');
  fs.writeFileSync(path.join(d, 'f.txt'), 'a\nB\nc\nd\n'); g('add', 'f.txt');
  const r = await git.fileAtIndex(d, path.join(d, 'f.txt'));
  assert.strictEqual(r.content, 'a\nB\nc\nd\n');
  const n = await git.fileAtIndex(d, path.join(d, 'nope.txt'));
  assert.strictEqual(n.existsInIndex, false);
});

test('fim rejects empty filePath', async () => {
  const p = fim.getSharedPipeline();
  const r = await p.complete({ prefix: 'const a = 1;\n', suffix: '', language: 'javascript', filePath: '' });
  assert.strictEqual(r.blocked, 'no-file');
});

test('source guards: confirm, no whole-file fallback, model path, inlineSuggest off', () => {
  assert.match(rd('src/ide/GitPanel.jsx'), /Discard changes to \$\{f\.relPath\}/);
  assert.match(rd('src/ide/IdeWorkbench.jsx'), /Discard changes to \$\{activeTab\.name/);
  const mp = rd('src/ide/MonacoPane.jsx');
  assert.ok(!/ideGitStage\(\{ cwd, files: \[rel\] \}\)/.test(mp));
  assert.match(mp, /ideGitFileAtIndex/);
  assert.match(mp, /filePath: modelPath/);
  assert.match(rd('src/ide/scm/MergeEditor.jsx'), /inlineSuggest: \{ enabled: false \}/);
  assert.match(rd('src/ide/scm/ScmDiffView.jsx'), /inlineSuggest: \{ enabled: false \}/);
  assert.match(rd('electron/ide/ipc.js'), /blocked: 'no-file'/);
});
