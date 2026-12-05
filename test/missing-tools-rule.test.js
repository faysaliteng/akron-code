'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec 2026: "any tool needed it will install or use like the Claude app".
// A missing tool is replaced, installed or built; asking first only when the user
// forbade changes or the install needs a password, a payment or an account.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rule = require('../electron/missing-tools-rule');

test('the rule: equivalent, install, build; databases included; when to ask', () => {
  const b = rule.block();
  assert.match(b, /^<missing_tools>\n/);
  assert.match(b, /do not stop at "not available"/);
  assert.match(b, /1\. Use an equivalent/);
  assert.match(b, /2\. Install what the job needs/);
  assert.match(b, /3\. Build it: a short script, or CreateCustomTool/);
  assert.match(b, /psql, sqlite3, mysql, redis-cli, mongosh/);
  assert.match(b, /Ask first only when the user said not to change anything, or when installing needs a password, a payment or a new account/);
  assert.ok(b.length < 900, 'stays short: it is in every turn');
});

test('every turn gets it, solo CLI workers included', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /require\('\.\/missing-tools-rule'\)\.block\(\)/);
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.doesNotMatch(llm, /missing_tools\)>/, 'not stripped from solo workers');
});
