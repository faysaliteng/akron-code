'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: the Grep tool's grep fallback ran through a shell (a pattern could run
// commands), and a bad regex silently fell back to grep instead of showing ripgrep's error.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('a bad regex returns the ripgrep error; a $(...) pattern runs nothing', async () => {
  const { executors } = require('../electron/tools');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello world\n');
  const flag = path.join(dir, 'PWNED');
  const bad = await executors.grep({ pattern: 'foo(', path: dir, cwd: dir });
  if (!/ripgrep exited|regex|error/i.test(bad)) assert.fail('expected an error, got: ' + bad);
  await executors.grep({ pattern: `x$(touch ${flag})`, path: dir, cwd: dir });
  await executors.grep({ pattern: '`touch ' + flag + '`', path: dir, cwd: dir });
  assert.equal(fs.existsSync(flag), false, 'nothing ran');
  assert.match(await executors.grep({ pattern: 'hello', path: dir, cwd: dir }), /hello world/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.doesNotMatch(src, /exec\('grep ' \+/);
  fs.rmSync(dir, { recursive: true, force: true });
});
