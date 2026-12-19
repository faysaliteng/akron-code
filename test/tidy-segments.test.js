'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 97 (hand test of item 95, 4 Dec 23:02, Accept edits): Claude Code asked a question, then made an Edit. The reply
// showed two single rows, "Asked Which comment should I put at the top of …" and "Edited …/tip-calc/notes.txt +1 −0",
// where one group belongs. The saved reply's parts: tools [question], {"type":"thinking","text":""}, tools [Edit], text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const load = (rel) => {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom'], loader: { '.js': 'jsx' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { tidySegments, describeGroup, foldThoughts } = load('src/utils/toolGroup.js');

const SAVED = [
  { type: 'tools', ids: ['toolu_01PMW17vsnMwaLL36YQ3xYqL'] },
  { type: 'thinking', text: '' },
  { type: 'tools', ids: ['toolu_01DSs7iDP9hgpKzWZfkQZ5xx'] },
  { type: 'text', text: 'I added `# Word list`, the comment you picked, as the new first line of `notes.txt` and changed nothing else.' },
];

test('an empty thinking block between calls does not split them: one group', () => {
  const out = tidySegments(SAVED);
  assert.deepStrictEqual(out.map((s) => s.type), ['tools', 'text']);
  assert.deepStrictEqual(out[0].ids, ['toolu_01PMW17vsnMwaLL36YQ3xYqL', 'toolu_01DSs7iDP9hgpKzWZfkQZ5xx']);
  const rows = [
    { id: 'toolu_01PMW17vsnMwaLL36YQ3xYqL', name: 'AskUserQuestion', status: 'done', args: { questions: [{ question: 'Which comment should I put at the top of notes.txt?' }] } },
    { id: 'toolu_01DSs7iDP9hgpKzWZfkQZ5xx', name: 'Edit', status: 'done', args: { file_path: '/p/tip-calc/notes.txt', old_string: 'alpha\n', new_string: '# Word list\nalpha\n' } },
  ];
  assert.strictEqual(describeGroup(rows).text, 'Edited 1 file, asked 1 question · notes.txt');
  assert.strictEqual(SAVED.length, 4, 'the saved reply is not changed');
});

test('thinking or text with words still stands between runs of calls; blank text and missing parts go', () => {
  const words = [{ type: 'tools', ids: ['a'] }, { type: 'thinking', text: 'Now the edit.' }, { type: 'tools', ids: ['b'] }];
  assert.deepStrictEqual(tidySegments(words).map((s) => s.type), ['tools', 'thinking', 'tools']);
  const said = [{ type: 'tools', ids: ['a'] }, { type: 'text', text: 'Done with that.' }, { type: 'tools', ids: ['b'] }];
  assert.deepStrictEqual(tidySegments(said).map((s) => s.type), ['tools', 'text', 'tools']);
  const blank = [null, { type: 'text', text: '\n\n' }, { type: 'tools', ids: ['a'] }, { text: '  ' }, { type: 'tools', ids: ['b', 'c'] }];
  assert.deepStrictEqual(tidySegments(blank), [{ type: 'tools', ids: ['a', 'b', 'c'] }]);
  assert.deepStrictEqual(tidySegments(undefined), []);
});

test('every reply drawn from its parts goes through the rule', () => {
  const wv = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(wv, /const tidy = tidySegments\(segments\);/);
});

// Owner, 13 Dec 2026 ("clean like opencode"): qwen thought between every step of a finished reply.
const QWEN = [
  { type: 'thinking', text: 'Plan the files.' },
  { type: 'tools', ids: ['w1', 'w2'] },
  { type: 'thinking', text: 'Now run it.' },
  { type: 'tools', ids: ['b1'] },
  { type: 'thinking', text: 'It passed.' },
  { type: 'text', text: 'Done' },
  { type: 'thinking', text: 'Say what it printed.' },
  { type: 'text', text: ' \u2014 node test.js printed ok.' },
];

test('a finished reply folds its thinking into one Thought at the top and joins what it split', () => {
  const out = foldThoughts(QWEN);
  assert.deepStrictEqual(out.map((s) => s.type), ['thinking', 'tools', 'text']);
  assert.strictEqual(out[0].text, 'Plan the files.\n\nNow run it.\n\nIt passed.\n\nSay what it printed.');
  assert.deepStrictEqual(out[1].ids, ['w1', 'w2', 'b1']);
  assert.strictEqual(out[2].text, 'Done \u2014 node test.js printed ok.');
  assert.strictEqual(QWEN.length, 8, 'the saved reply is not changed');
});

test('a reply that already reads Thought first, or has no thinking, is left as it is', () => {
  const one = [{ type: 'thinking', text: 'x' }, { type: 'tools', ids: ['a'] }, { type: 'text', text: 'ok' }];
  assert.deepStrictEqual(foldThoughts(one), one);
  const none = [{ type: 'tools', ids: ['a'] }, { type: 'text', text: 'ok' }];
  assert.deepStrictEqual(foldThoughts(none), none);
  assert.deepStrictEqual(foldThoughts(undefined), []);
});

test('only a finished reply in the normal view is folded; a live one and the detailed view keep the order', () => {
  const wv = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(wv, /const list = streaming \|\| transcriptView\(\) !== 'normal' \? tidy : foldThoughts\(tidy\);/);
});
