'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 99 (hand test of item 98, 4 Dec 23:43, Manual): Claude Code asked two questions, then its Edit of notes.txt
// waited on the Allow card and was declined with words ("Not now: do not edit the file, …"). notes.txt was not
// changed and the row inside the group read "Not edited …/tip-calc/notes.txt", but the group's line read
// "Edited 1 file, asked 2 questions · notes.txt". A file call now counts as done, under way or not done, as its row says.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const load = (rel) => {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20',
    jsx: 'transform', external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { describeGroup } = load('src/utils/toolGroup.js');

const ASK = {
  name: 'AskUserQuestion', status: 'done',
  args: { questions: [
    { question: 'Which word should I add as a new last line of notes.txt?', header: 'Word', options: [{ label: 'sigma2' }, { label: 'tau2' }] },
    { question: 'How should the word be written?', header: 'Case', options: [{ label: 'Capitals' }, { label: 'Lower case' }] },
  ] },
};
const edit = (status, result) => ({
  name: 'Edit', status, result,
  args: { file_path: '/Users/x/tip-calc/notes.txt', old_string: 'RHO2\n', new_string: 'RHO2\ntau2\n' },
});
const DECLINED = 'The user declined Edit with guidance: Not now: do not edit the file, just tell me you did not add it';

test('an Edit declined on the Allow card reads "1 file not edited", with no line count', () => {
  const g = describeGroup([ASK, edit('error', DECLINED)]);
  assert.strictEqual(g.text, '1 file not edited, asked 2 questions · notes.txt');
  assert.strictEqual(g.added, 0);
  assert.strictEqual(g.removed, 0);
});

test('an Edit still waiting reads "editing 1 file"; one that ran reads "edited 1 file"', () => {
  assert.strictEqual(describeGroup([ASK, edit('running')]).text, 'Editing 1 file, asked 2 questions · notes.txt');
  assert.strictEqual(describeGroup([ASK, edit('done')]).text, 'Edited 1 file, asked 2 questions · notes.txt');
});

test('a failed Edit (no match) is not edited, as its row says; each file is counted once', () => {
  const failed = edit('error', 'String to replace not found in file.');
  assert.strictEqual(describeGroup([failed]).text, '1 file not edited · notes.txt');
  const other = { name: 'Edit', status: 'error', result: 'String to replace not found in file.', args: { file_path: '/Users/x/tip-calc/other.txt', old_string: 'a', new_string: 'b' } };
  assert.strictEqual(describeGroup([edit('done'), other]).text, 'Edited 1 file, 1 file not edited · notes.txt, other.txt');
  const write = (status, result, f = 'a.txt') => ({ name: 'Write', status, result, args: { file_path: '/Users/x/tip-calc/' + f, content: 'a\n' } });
  assert.strictEqual(describeGroup([write('done'), write('error', 'The user declined Write in Akron.', 'b.txt')]).text, 'Wrote 1 file, 1 file not written · a.txt, b.txt');
  assert.strictEqual(describeGroup([write('running'), edit('done')]).text, 'Writing 1 file, edited 1 file · a.txt, notes.txt');
});

// Item 99 F1 (hand test 5 Dec 00:35, Accept edits): the model's first Edit of notes.txt looked for "theta6" while the
// file had "THETA6" and failed; its second Edit worked. The group read "Edited 1 file, 1 file not edited" for one file.
test('item 99 F1: a missed Edit and its retry on the same file read as one edited file', () => {
  const missed = edit('error', '<tool_use_error>String to replace not found in file.\nString: theta6\n</tool_use_error>');
  const agent = { name: 'Agent', status: 'done', args: { description: 'Trim list' } };
  assert.strictEqual(describeGroup([agent, ASK, missed, edit('done')]).text, 'Edited 1 file, delegated 1 task, asked 2 questions · notes.txt');
  assert.strictEqual(describeGroup([edit('done'), missed]).text, 'Edited 1 file · notes.txt');
  assert.strictEqual(describeGroup([edit('done'), edit('done')]).text, 'Edited 1 file · notes.txt');
  // While the retry runs the line says so; a declined retry after a done edit still leaves the file edited.
  assert.strictEqual(describeGroup([missed, edit('running')]).text, 'Editing 1 file · notes.txt');
  assert.strictEqual(describeGroup([edit('done'), edit('error', DECLINED)]).text, 'Edited 1 file · notes.txt');
  // Two files stay two.
  const tip = { name: 'Edit', status: 'done', args: { file_path: '/Users/x/tip-calc/tip.js', old_string: 'a\n', new_string: 'b\n' } };
  assert.strictEqual(describeGroup([edit('done'), tip]).text, 'Edited 2 files · notes.txt, tip.js');
});

test('a read keeps "Read" when it ran and failed, as its row does; only a declined read is not read', () => {
  const read = (status, result, f = 'tip.js') => ({ name: 'Read', status, result, args: { file_path: '/Users/x/tip-calc/' + f } });
  assert.strictEqual(describeGroup([read('error', 'File does not exist.')]).text, 'Read 1 file · tip.js');
  assert.strictEqual(describeGroup([read('error', 'File does not exist.'), read('done')]).text, 'Read 1 file · tip.js');
  assert.strictEqual(describeGroup([read('error', 'The user declined Read in Akron.', 'a.js'), read('done')]).text, 'Read 1 file, 1 file not read · a.js, tip.js');
  assert.strictEqual(describeGroup([read('running'), ASK]).text, 'Reading 1 file, asked 2 questions · tip.js');
});
