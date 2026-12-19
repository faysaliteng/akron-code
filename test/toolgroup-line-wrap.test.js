'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 101 (hand test 5 Dec 00:26): a turn with a helper, two questions and an Edit read
// "Edited 1 file, delegated 1 task, asked 2 questio…": the group's line was cut at the row's width and could only be
// read by opening the group. The line now wraps to a second line when it does not fit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

// toolGroup.js pulls in .jsx files, so it is bundled first, as in declined-edit-group.test.js.
const load = (rel) => {
  const out = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '..', rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20',
    jsx: 'transform', external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { describeGroup } = load('src/utils/toolGroup.js');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'app-1-base.css'), 'utf8');

function rule(selector) {
  const i = css.indexOf(selector + ' {');
  assert.ok(i >= 0, selector + ' has a rule');
  return css.slice(i, css.indexOf('}', i));
}

test('item 101: the group line wraps instead of being cut', () => {
  const r = rule('.toolgroup-text');
  assert.doesNotMatch(r, /white-space:\s*nowrap/);
  assert.doesNotMatch(r, /text-overflow:\s*ellipsis/);
  assert.doesNotMatch(r, /overflow:\s*hidden/);
  assert.match(r, /min-width:\s*0/);
  assert.match(r, /overflow-wrap:\s*anywhere/);
});

test('item 101: the long line from the hand test is the whole text the row now shows', () => {
  const rows = [
    { name: 'Agent', args: { description: 'Cure log' }, status: 'done' },
    { name: 'AskUserQuestion', args: { questions: [{ question: 'Which word?' }, { question: 'How written?' }] }, status: 'done' },
    { name: 'Edit', args: { file_path: '/p/tip-calc/notes.txt', old_string: 'a\n', new_string: 'a\nb\n' }, status: 'done' },
  ];
  const info = describeGroup(rows);
  assert.strictEqual(info.text, 'Edited 1 file, delegated 1 task, asked 2 questions · notes.txt');
});
