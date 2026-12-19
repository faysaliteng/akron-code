'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: five ways past the approval rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../electron/permissions');
const P = (o) => ({ allow: [], deny: [], ask: [], customRules: [], ...o });
const d = (perms, tool, args, mode = 'auto') => decide(perms, tool, args, { cwd: '/proj', mode }).decision;

test('an auto custom rule does not allow a compound command', () => {
  const perms = P({ customRules: [{ pattern: 'Bash(git status:*)', mode: 'auto' }] });
  assert.equal(d(perms, 'Bash', { command: 'git status' }, 'default'), 'allow');
  assert.notEqual(d(perms, 'Bash', { command: 'git status && rm -rf ~' }, 'default'), 'allow');
});

test("$'...' quoting cannot hide a ; from the rules", () => {
  const perms = P({ allow: ['Bash(echo:*)'], deny: ['Bash(rm:*)'] });
  assert.equal(d(perms, 'Bash', { command: "echo $'\\''; rm -rf ~" }), 'deny');
});

test('deny rules see /bin/rm, FOO=1 rm, then rm, time rm, env rm, "rm" and \\rm', () => {
  const perms = P({ deny: ['Bash(rm:*)'] });
  for (const c of ['/bin/rm -rf x', 'FOO=1 rm -rf x', '"rm" -rf x', '\\rm -rf x', 'env rm -rf x', 'if true; then rm -rf x; fi', 'time rm -rf x', '! rm x']) {
    assert.equal(d(perms, 'Bash', { command: c }, 'bypass'), 'deny', c);
  }
  assert.notEqual(d(perms, 'Bash', { command: 'git rm-cache x' }, 'bypass'), 'deny');
});

test('.. and . are resolved before file rules match', () => {
  assert.notEqual(d(P({ allow: ['Edit(src/**)'] }), 'Edit', { file_path: 'src/../../etc/hosts' }, 'default'), 'allow');
  assert.equal(d(P({ deny: ['Read(src/private/**)'] }), 'Read', { file_path: '/proj/src/./private/key' }), 'deny');
  assert.equal(d(P({ deny: ['Read(src/private/**)'] }), 'Read', { file_path: '/proj/src/x/../private/key' }), 'deny');
  assert.equal(d(P({ allow: ['Edit(src/**)'] }), 'Edit', { file_path: 'src/a.js' }, 'default'), 'allow');
});

test('a file-name rule matches the whole name, not its ending', () => {
  const perms = P({ allow: ['Edit(config.js)'] });
  assert.notEqual(d(perms, 'Edit', { file_path: '/etc/app/webconfig.js' }, 'default'), 'allow');
  assert.equal(d(perms, 'Edit', { file_path: '/proj/config.js' }, 'default'), 'allow');
});
