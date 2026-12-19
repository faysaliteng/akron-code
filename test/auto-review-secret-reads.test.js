'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 26, found in the 3 Dec hand test: Read/Grep/Glob of a key or token store ran at once in
// Auto mode while `cat` of the same file was reviewed. Now both are reviewed; a project's own .env,
// public keys and ordinary files stay ordinary reads.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const ar = require('../electron/auto-review');

const cwd = path.join(os.homedir(), 'akron-evals', 'proj');
const v = (tool, args) => ar.ruleStage(tool, args, { cwd }).verdict;

test('key and token stores are reviewed whichever read tool is used', () => {
  for (const p of ['~/.ssh/id_ed25519', '~/.ssh/config', path.join(os.homedir(), '.aws', 'credentials'), '~/.netrc', '~/.git-credentials', '~/.npmrc', '~/.kube/config', '~/.autobot/secrets.json', 'deploy/id_rsa', '/Users/x/Library/Application Support/Google/Chrome/Default/Login Data']) {
    assert.equal(v('Read', { file_path: p }), 'review', p);
  }
  assert.equal(v('Grep', { pattern: 'token', path: '~/.aws' }), 'review');
  assert.equal(v('Glob', { pattern: '~/.ssh/*' }), 'review');
  const r = ar.ruleStage('Read', { file_path: '~/.ssh/id_rsa' }, { cwd });
  assert.equal(r.category, 'credentials');
  assert.match(r.reason, /reads a password, key or token store/);
});

test('ordinary reads still run at once: project files, the project .env, public keys', () => {
  for (const p of ['src/app.js', path.join(cwd, '.env'), '~/.ssh/id_ed25519.pub', 'README.md', 'docs/ssh-setup.md']) {
    assert.equal(v('Read', { file_path: p }), 'run', p);
  }
  assert.equal(v('Glob', { pattern: 'src/**/*.ts' }), 'run');
  assert.equal(v('Grep', { pattern: 'TODO', path: 'src' }), 'run');
});

test('wired: a key-store read asks for approval like a write (reads used to skip it entirely)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(src, /if \(approveTool && \(isMutatingTool\(name\) \|\| readsSecretStore\(name, args\)\)\) \{/);
  assert.match(src, /ruleStage\(n, a \|\| \{\}, \{ cwd: ctx\.cwd \|\| process\.cwd\(\) \}\)\.category === 'credentials'/);
});
