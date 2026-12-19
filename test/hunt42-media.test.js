'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('resolveOutputPath refuses paths outside the project and media folders', () => {
  const { resolveOutputPath } = require('../electron/media-gen');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'h42-cwd-'));
  assert.throws(() => resolveOutputPath(cwd, '../../x.png', 'image', 'png'), /outside/);
  assert.throws(() => resolveOutputPath(cwd, '/etc/zshrc-h42', 'image', 'png'), /outside/);
  const ok = resolveOutputPath(cwd, 'out/a.png', 'image', 'png');
  assert.equal(path.basename(ok), 'a.png');
});

test('resolveOutputPath never overwrites an existing file; replace needs the edited image + explicit flag', () => {
  const { resolveOutputPath } = require('../electron/media-gen');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'h42-cwd-'));
  const f = path.join(cwd, 'a.png');
  fs.writeFileSync(f, 'x');
  assert.equal(resolveOutputPath(cwd, 'a.png', 'image', 'png'), path.join(cwd, 'a-2.png'));
  fs.writeFileSync(path.join(cwd, 'a-2.png'), 'x');
  assert.equal(resolveOutputPath(cwd, 'a.png', 'image', 'png'), path.join(cwd, 'a-3.png'));
  assert.equal(resolveOutputPath(cwd, 'a.png', 'image', 'png', { replacePath: f }), path.join(cwd, 'a-3.png'));
  assert.equal(resolveOutputPath(cwd, 'a.png', 'image', 'png', { replacePath: f, allowReplace: true }), f);
  const other = path.join(cwd, 'b.png'); fs.writeFileSync(other, 'x');
  assert.equal(resolveOutputPath(cwd, 'b.png', 'image', 'png', { replacePath: f, allowReplace: true }), path.join(cwd, 'b-2.png'));
});

test('pathToFileUrl escapes # and ? per segment and handles Windows paths', async () => {
  const { pathToFileUrl } = await import('../src/components/mediaFileUrl.mjs');
  assert.equal(pathToFileUrl('/tmp/shot#2.png'), 'file:///tmp/shot%232.png');
  assert.equal(pathToFileUrl('/tmp/a b/c?d.png'), 'file:///tmp/a%20b/c%3Fd.png');
  assert.equal(pathToFileUrl('C:\\Users\\me\\x#1.png'), 'file:///C:/Users/me/x%231.png');
  assert.equal(pathToFileUrl(''), '');
  assert.ok(!/encodeURI\(/.test(read('src', 'components', 'MediaDocCard.jsx')));
});

test('NotepadsPage saves with the selection cwd, resets on cwd change, re-saves typed-during-save', () => {
  const s = read('src', 'components', 'notepads', 'NotepadsPage.jsx');
  assert.match(s, /cwd: s\.cwd, content: body/);
  assert.match(s, /setSel\(\{ name: r\.name, scope: r\.scope, cwd \}\)/);
  assert.match(s, /\[cwd\]\);/);
  assert.match(s, /cur\.text === body\) setDirty\(false\)/);
  assert.ok(!/setDirty\(false\);\s*\n\s*load\(\);\s*\n\s*return true/.test(s));
});

test('voice recording is capped and dictation handlers ignore stale sessions', async () => {
  const v = read('src', 'voice.js');
  assert.match(v, /MAX_RECORD_SECONDS = 300/);
  assert.match(v, /recordingCapReached\(totalRef\.current/);
  const a = read('src', 'utils', 'appHelpers.jsx');
  assert.match(a, /rec\.onend = \(\) => \{ if \(_rec !== rec\) return;/);
  assert.match(a, /rec\.onerror = \(\) => \{ if \(_rec !== rec\) return;/);
});

test('media output: the chat folder wins over a model-supplied cwd', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'media-gen.js'), 'utf8');
  assert.doesNotMatch(src, /resolveOutputPath\(args\.cwd \|\| ctx\.cwd/);
  assert.match(src, /const cwd = ctx\.cwd \|\| args\.cwd \|\| process\.cwd\(\);/);
});
