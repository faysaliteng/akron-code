require('./helpers/seal-home');
require('./helpers/private-home');
'use strict';
// Round 21: a bare file name under a path key is checked against an allow rule's path, so an in-scope argument
// cannot carry an out-of-scope one through.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../electron/permissions');

test('allow for src/** does not cover a move to a bare out-of-scope name', () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'perm21-')));
  fs.mkdirSync(path.join(cwd, 'src'));
  const perms = { allow: ['mcp__fs__move_file(src/**)'], ask: [], deny: [] };
  const dec = (args) => P.decide(perms, 'mcp__fs__move_file', args, { cwd, mode: 'manual' }).decision;
  assert.strictEqual(dec({ from: 'src/a.js', to: 'src/b.js' }), 'allow');
  assert.notStrictEqual(dec({ from: 'src/a.js', to: 'id_rsa' }), 'allow');
  assert.notStrictEqual(dec({ path: 'src/a.js', file: 'passwd' }), 'allow');
});
