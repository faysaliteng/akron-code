'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 98 (hand test of item 95, 4 Dec 23:22, Accept edits): Claude Code asked two questions in one AskUserQuestion
// call ("Which word should I add as a new last line of notes.txt?" and "Should the word be written in capitals?"),
// then made one Edit. The group read "Edited 1 file, asked 1 question · notes.txt +1 −0": it counted calls, not
// questions. It now counts the questions in each call.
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

const TWO = {
  name: 'AskUserQuestion', status: 'done',
  args: { questions: [
    { question: 'Which word should I add as a new last line of notes.txt?', header: 'Word', multiSelect: false,
      options: [{ label: 'pi', description: 'Add pi as the new last line' }, { label: 'rho', description: 'Add rho as the new last line' }] },
    { question: 'Should the word be written in capitals?', header: 'Case', multiSelect: false,
      options: [{ label: 'Capitals', description: 'Write the word in all capital letters' }, { label: 'Lower case', description: 'Write the word in lower case' }] },
  ] },
};
const EDIT = { name: 'Edit', status: 'done', args: { file_path: '/p/tip-calc/notes.txt', old_string: 'omicron\n', new_string: 'omicron\nRHO\n' } };

test('one call with two questions reads "asked 2 questions"', () => {
  const g = describeGroup([TWO, EDIT]);
  assert.strictEqual(g.text, 'Edited 1 file, asked 2 questions · notes.txt');
  assert.strictEqual(g.added, 1);
  assert.strictEqual(g.removed, 0);
});

test('one question, a call still streaming its arguments, and other tools\' question names', () => {
  const ONE = { name: 'AskUserQuestion', status: 'done', args: { questions: [TWO.args.questions[0]] } };
  assert.strictEqual(describeGroup([ONE, EDIT]).text, 'Edited 1 file, asked 1 question · notes.txt');
  const streaming = { name: 'AskUserQuestion', status: 'running', args: {} };
  assert.strictEqual(describeGroup([streaming, EDIT]).text, 'Edited 1 file, asked 1 question · notes.txt');
  const cline = { name: 'ask_followup_question', status: 'done', args: { question: 'Which port?' } };
  assert.strictEqual(describeGroup([cline, TWO]).text, 'Asked 3 questions');
});
