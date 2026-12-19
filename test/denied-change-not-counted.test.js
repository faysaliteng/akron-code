'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 4 Dec 07:23 (item 82, round 12): a Write the user denied from the phone still showed "+2 −0" on its row
// and "1 file changed" under the answer, though no file was made. A failed or declined change counts nothing.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const esbuild = require('esbuild');

const out = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src', 'components', 'LiveProgress.jsx')],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform',
  external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { toolDelta, summarizeChangedFiles } = mod.exports;

test('a declined or failed write changes nothing; a done one still counts', () => {
  const denied = { name: 'Write', status: 'error', args: { file_path: '/w/vex/deny-test.txt', content: 'hello\n' }, result: 'The user declined Write in Akron.' };
  const done = { name: 'Write', status: 'done', args: { file_path: '/w/vex/ok.txt', content: 'a\nb\n' } };
  const failedEdit = { name: 'Edit', status: 'error', args: { file_path: '/w/a.js', old_string: 'x', new_string: 'y\nz' } };
  assert.deepStrictEqual(toolDelta(denied), { added: 0, removed: 0 });
  assert.deepStrictEqual(toolDelta(failedEdit), { added: 0, removed: 0 });
  assert.ok(toolDelta(done).added >= 2);
  const s = summarizeChangedFiles([denied, failedEdit, done]);
  assert.deepStrictEqual(s.files.map((f) => f.short), ['vex/ok.txt'], 'only the file really written');
  assert.strictEqual(summarizeChangedFiles([denied]).files.length, 0, 'no "1 file changed" for a denied write');
});
