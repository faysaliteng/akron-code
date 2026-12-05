'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 5 Dec (1.7.50, round 92): OpenCode deleted oc-note.txt with `rm`; the turn said
// "Deleted oc-note.txt" but showed no "file changed" row. A plain rm / git rm of named files counts.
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
const { shellDeletedPaths, summarizeChangedFiles } = mod.exports;

test('plain rm and git rm of named files are read; anything less plain is left alone', () => {
  assert.deepStrictEqual(shellDeletedPaths('rm /w/ws/oc-note.txt'), ['/w/ws/oc-note.txt']);
  assert.deepStrictEqual(shellDeletedPaths('rm -f a.txt "b c.txt"'), ['a.txt', 'b c.txt']);
  assert.deepStrictEqual(shellDeletedPaths('git rm --cached old.js'), ['old.js']);
  assert.deepStrictEqual(shellDeletedPaths('rm --force x'), ['x']);
  assert.deepStrictEqual(shellDeletedPaths('rm -rf build'), []);
  assert.deepStrictEqual(shellDeletedPaths('rm *.log'), []);
  assert.deepStrictEqual(shellDeletedPaths('rm a && echo done'), []);
  assert.deepStrictEqual(shellDeletedPaths('ls -la'), []);
});

test('a shell deletion shows as one changed file; made and removed in one turn leaves none', () => {
  const del = { name: 'Bash', status: 'done', args: { command: 'rm /w/ws/oc-note.txt' } };
  const s = summarizeChangedFiles([del]);
  assert.strictEqual(s.files.length, 1);
  assert.strictEqual(s.files[0].status, 'deleted');
  const made = { name: 'Write', status: 'done', args: { file_path: '/w/ws/tmp.txt', content: 'x\n' } };
  const gone = { name: 'Bash', status: 'done', args: { command: 'rm /w/ws/tmp.txt' } };
  assert.strictEqual(summarizeChangedFiles([made, gone]).files.length, 0);
  const failed = { name: 'Bash', status: 'error', args: { command: 'rm /w/ws/oc-note.txt' } };
  assert.strictEqual(summarizeChangedFiles([failed]).files.length, 0);
});

test('Review lists a shell deletion for its turn instead of falling back to unrelated git changes', async () => {
  const { pathToFileURL } = require('node:url');
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const del = { name: 'Bash', status: 'done', args: { command: 'rm /w/ws/oc-note.txt' } };
  const d = rh.fallbackDiffsFromTools([del]);
  assert.strictEqual(d.length, 1);
  assert.strictEqual(d[0].status, 'deleted');
  assert.deepStrictEqual(d[0].lines, []);
  const made = { name: 'Write', status: 'done', args: { file_path: '/w/ws/tmp.txt', content: 'x\n' } };
  assert.strictEqual(rh.fallbackDiffsFromTools([made, { name: 'Bash', status: 'done', args: { command: 'rm /w/ws/tmp.txt' } }]).length, 0);
  // Codex runs commands as ["bash", "-lc", "…"].
  assert.strictEqual(rh.shellCommandOf({ command: ['bash', '-lc', 'rm a.txt'] }), 'rm a.txt');
  assert.deepStrictEqual(rh.shellDeletedPaths('rm -- -odd'), ['-odd']);
  // Removed, then written again: the file exists, so the chat row does not call it deleted.
  const again = { name: 'Write', status: 'done', args: { file_path: '/w/ws/oc-note.txt', content: 'y\n' } };
  const s = summarizeChangedFiles([del, again]);
  assert.ok(!s.files.some((f) => f.status === 'deleted'));
});

test('Review says a deleted file has no old lines rather than drawing an empty +0 −0', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'CodeReviewPane.jsx'), 'utf8');
  assert.match(src, /file\.status === 'deleted' && <span className="rv-file-deleted">Deleted<\/span>/);
  assert.match(src, /rv-deleted-note/);
});

test('a deleted file offers no Open or Preview (there is nothing left to open)', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'CodeReviewPane.jsx'), 'utf8');
  assert.match(src, /\{file\.status !== 'deleted' && \(isMarkdownPath\(file\.path\)/);
  assert.match(src, /\{onOpenFile && file\.status !== 'deleted' && \(/);
});

test('the no-lines note does not claim git never tracked the file (it may have been put back since)', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'CodeReviewPane.jsx'), 'utf8');
  assert.match(src, /Git shows no change for it now \(it was not tracked, or it has been put back\)/);
  assert.doesNotMatch(src, /Git was not tracking it/);
});
