'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 72 (d): the script tool is the default for the same change in 3+ files.
const test = require('node:test');
const assert = require('node:assert/strict');

test('RunToolScript is in the core tool set (not deferred)', () => {
  const ts = require('../electron/tool-surface');
  const core = ts.CORE_TOOLS || (ts._internal && ts._internal.CORE_TOOLS);
  assert.ok(core, 'CORE_TOOLS exported');
  assert.ok((core.has ? core.has('RunToolScript') : core.includes('RunToolScript')));
});

test('the script sandbox can call multiEdit', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'codemode.js'), 'utf8');
  assert.match(src, /ALLOWED_BRIDGES = new Set\(\[[^\]]*'multiEdit'/);
  assert.match(src, /multiEdit: \(a\) => callBridge\('multiEdit'/);
});

test('the tool description and the system prompt make it the default for 3+ files', () => {
  const tools = require('../electron/tools');
  const defs = tools.toolDefinitions || [];
  const list = typeof defs === 'function' ? defs() : defs;
  const rts = list.find((t) => (t.function || t).name === 'RunToolScript');
  assert.ok(rts, 'RunToolScript defined');
  assert.match((rts.function || rts).description, /3 or more files/);
  assert.match((rts.function || rts).description, /multiEdit/);
  const llm = require('../electron/llm');
  assert.match(String(llm.SYSTEM_PROMPT), /3 or more files[^\n]{0,200}RunToolScript/);
});
