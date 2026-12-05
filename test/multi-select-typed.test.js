'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 95 F11 (hand test 4 Dec 22:36, Accept edits): Claude Code asked one multi-select question (Carbon, Glass,
// Aramid). On the phone, Carbon ticked plus "and some flax for the inner ply" typed reached Claude Code as the typed
// words alone ("none of Carbon, Glass or Aramid came through"). The computer's Enter key did the same.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');

test('the phone sends the ticks and the typed text together on a multi-select', () => {
  const src = fs.readFileSync(path.join(ROOT, 'website', 'public', 'remote', 'remote.js'), 'utf8');
  const start = src.indexOf('function askAnswer(');
  const end = src.indexOf('\n}\n', start) + 2;
  const askAnswer = new Function(src.slice(start, end) + '; return askAnswer;')();
  assert.deepStrictEqual(askAnswer(true, ['Carbon'], 'and some flax for the inner ply'), ['Carbon', 'and some flax for the inner ply']);
  assert.deepStrictEqual(askAnswer(true, ['Carbon', 'Aramid'], ''), ['Carbon', 'Aramid']);
  assert.deepStrictEqual(askAnswer(true, undefined, 'flax'), ['flax']);
  assert.strictEqual(askAnswer(true, [], ''), null, 'nothing picked: no answer');
  // One choice: typed text still stands in for the pick.
  assert.strictEqual(askAnswer(false, 'Nylon', 'Polyester'), 'Polyester');
  assert.strictEqual(askAnswer(false, 'Nylon', ''), 'Nylon');
  assert.strictEqual(askAnswer(false, undefined, ''), null);
  assert.match(src, /const got = askAnswer\(q\.multiSelect, picks\[i\], typed\);\n\s+if \(got\) out\[q\.id \|\| 'q' \+ i\] = got;/);
});

test('the computer card sends the ticks with the typed text, from Enter and from "Submit selected"', () => {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src', 'components', 'QuestionDock.jsx')], bundle: true, write: false, format: 'cjs',
    platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom'], loader: { '.js': 'jsx' }, logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const { multiStepAnswer } = mod.exports;
  assert.deepStrictEqual(multiStepAnswer(['Carbon'], ' and some flax '), ['Carbon', 'and some flax']);
  assert.deepStrictEqual(multiStepAnswer(['Carbon', 'Glass'], ''), ['Carbon', 'Glass']);
  assert.deepStrictEqual(multiStepAnswer(undefined, 'flax'), ['flax']);
  const picked = ['Glass'];
  multiStepAnswer(picked, 'x');
  assert.deepStrictEqual(picked, ['Glass'], 'the picks are not changed in place');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'QuestionDock.jsx'), 'utf8');
  assert.match(src, /commitStepAnswer\(isMulti \? multiStepAnswer\(answers\[curId\], customVal\) : customVal\.trim\(\)\);/, 'Enter');
  assert.match(src, /commitStepAnswer\(multiStepAnswer\(answers\[curId\], customVal\)\);/, 'Submit selected');
});
