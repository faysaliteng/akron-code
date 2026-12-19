'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 102 (hand test 5 Dec 01:05, Auto): a turn edited notes.txt and tip.js ("2 files changed"), and the
// check's notice read "Verified: no typecheck, lint or syntax problems in the 1 changed file." The checks
// cover code files only (isCodeFile), so the notice now names what it counted: "the 1 changed code file".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vg = require('../electron/verify-gate');

test('item 102: the notice counts changed code files and says so', () => {
  assert.strictEqual(vg.changedCodeFiles(1), '1 changed code file');
  assert.strictEqual(vg.changedCodeFiles(2), '2 changed code files');
  // The hand-test turn: notes.txt is not a code file, tip.js is.
  const changed = ['/p/notes.txt', '/p/tip.js'].filter(vg.isCodeFile);
  assert.deepStrictEqual(changed, ['/p/tip.js']);
  assert.strictEqual(`Verified: no typecheck, lint or syntax problems in the ${vg.changedCodeFiles(changed.length)}.`,
    'Verified: no typecheck, lint or syntax problems in the 1 changed code file.');
});

test('item 102: both of the turn\'s check notices use the phrase', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  // Roadmap Phase 4: the notices also name the related tests when they ran (verify-tests.js).
  assert.ok(src.includes('`Checking the ${vg.changedCodeFiles(changed.length)} (typecheck, lint, syntax'));
  assert.ok(src.includes('`Verified: no typecheck, lint or syntax problems in the ${vg.changedCodeFiles(changed.length)}'));
  assert.ok(!/changed file\$\{changed\.length === 1/.test(src), 'no notice counts code files as "changed file"');
});
