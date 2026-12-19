const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { artifactTarget: at } = require('../lib/artifact.js');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-')));
const inArt = (n) => path.join(dir, '.autobot', 'artifacts', n);

test('defaults from the language, trimmed and lower-cased', () => {
  const r = at({ language: ' HTML ' }, dir);
  assert.equal(r.language, 'html');
  assert.equal(r.filePath, path.join(dir, 'index.html'));
  assert.equal(r.storedRelName, 'index.html');
  assert.equal(at({}, dir).storedRelName, 'artifact.txt');
});
test('a name without an extension gets the default one', () => {
  assert.equal(at({ name: 'flow', language: 'mermaid' }, dir).storedRelName, 'flow.mmd');
  assert.equal(at({ name: 'notes.md', language: 'html' }, dir).storedRelName, 'notes.md');
});
test('a name never leaves the project folder', () => {
  assert.equal(at({ name: '../../etc/passwd' }, dir).filePath, inArt('passwd'));
  assert.equal(at({ name: '/etc/hosts' }, dir).filePath, path.join(dir, 'etc', 'hosts'));
  assert.equal(at({ name: '..\\..\\win.ini' }, dir).filePath, inArt('win.ini'));
});
test('an existing file is not overwritten unless asked', () => {
  fs.writeFileSync(path.join(dir, 'page.html'), 'mine');
  assert.equal(at({ name: 'page.html' }, dir).filePath, inArt('page.html'));
  assert.equal(at({ name: 'page.html', overwrite: true }, dir).filePath, path.join(dir, 'page.html'));
});
test('a name under .autobot/artifacts may be replaced', () => {
  fs.mkdirSync(path.join(dir, '.autobot', 'artifacts'), { recursive: true });
  fs.writeFileSync(inArt('x.svg'), '<svg/>');
  assert.equal(at({ name: '.autobot/artifacts/x.svg' }, dir).filePath, inArt('x.svg'));
});
test('plan mode always writes under .autobot/artifacts, with forward slashes', () => {
  const r = at({ name: 'sub/dir/plan.md' }, dir, { plan: true });
  assert.equal(r.filePath, inArt('plan.md'));
  assert.equal(r.storedRelName, '.autobot/artifacts/plan.md');
});
