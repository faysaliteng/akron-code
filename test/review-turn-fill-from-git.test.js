'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 5 Dec 09:37 (1.7.47): a Codex turn wrote heading.txt; "For Turn" showed "+0 −0" with no lines,
// because Codex reports the written file by path only. Such a row now takes git's diff of that file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
const git = [
  { path: '/w/heading.txt', relPath: 'heading.txt', status: 'added', added: 1, removed: 0, lines: [{ type: 'add', oldLine: null, newLine: 1, text: 'Example Domain' }] },
  { path: '/w/other.txt', relPath: 'other.txt', status: 'added', added: 2, removed: 0, lines: [{ type: 'add', newLine: 1, text: 'a' }, { type: 'add', newLine: 2, text: 'b' }] },
];

test('a written file reported by path only is filled from git; other git files stay out of the turn', async () => {
  const { fallbackDiffsFromTools, fillEmptyFromGit } = await load();
  const turn = fallbackDiffsFromTools([{ name: 'Write', args: { file_path: '/w/heading.txt' } }]);
  assert.strictEqual(turn.length, 1);
  assert.strictEqual(turn[0].added, 0);
  const out = fillEmptyFromGit(turn, git);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].added, 1);
  assert.strictEqual(out[0].lines[0].text, 'Example Domain');
});

test('a row that already has lines is left alone, and no git diff changes nothing', async () => {
  const { fallbackDiffsFromTools, fillEmptyFromGit } = await load();
  const turn = fallbackDiffsFromTools([{ name: 'Write', args: { file_path: '/w/heading.txt', content: 'Mine\n' } }]);
  assert.strictEqual(fillEmptyFromGit(turn, git)[0].lines[0].text, 'Mine');
  const empty = fallbackDiffsFromTools([{ name: 'Write', args: { file_path: '/w/x.txt' } }]);
  assert.deepStrictEqual(fillEmptyFromGit(empty, []), empty);
});

test('the Review pane asks git when a turn row is empty', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'CodeReviewPane.jsx'), 'utf8');
  assert.match(src, /fillEmptyFromGit\(merged, unwrapDiffList\(await window\.autobot\.gitDiffFiles\(cwd\)/);
});
