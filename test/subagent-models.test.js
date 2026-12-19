'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('subagent-models (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Plan item 29 (study 02 §9.7): typed sub-agents with default models and per-type overrides.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const agentdefs = require('../electron/agentdefs');

test('built-in types: Explore fast and read-only; the code reviewer strong and read-only by construction', () => {
  const ex = agentdefs.BUILTIN.explore;
  assert.equal(ex.name, 'Explore'); // the Settings key is the name
  assert.equal(ex.model, 'haiku');
  assert.ok(!ex.tools.some((t) => /^(Write|Edit|MultiEdit|Bash)$/.test(t)), 'Explore cannot write or run commands');
  const cr = agentdefs.BUILTIN['code-reviewer'];
  assert.equal(cr.model, 'opus');
  assert.ok(!cr.tools.includes('Bash') && !cr.tools.some((t) => /^(Write|Edit)$/.test(t)), 'the reviewer only reads');
  assert.doesNotMatch(cr.body, /via Bash/, 'its instructions do not ask for a tool it lacks');
});

test('wired: Settings → Sub-agent models overrides a type (fast / strong / inherit) or turns it off', () => {
  const parts = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop-parts.js'), 'utf8');
  assert.match(parts, /\.subagentModels \|\| \{\}\)\[def\.name\]/);
  assert.match(parts, /if \(ov === 'off'\) return `The \$\{def\.name\} sub-agent is turned off in Settings → Sub-agent models\./);
  assert.match(parts, /const aliasFor = \{ fast: 'haiku', strong: 'opus', inherit: 'inherit' \}\[ov\];/);
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'SettingsModalBody.jsx'), 'utf8');
  assert.match(ui, /data-testid="subagent-models"/);
  assert.match(ui, /\['Explore', 'Plan', 'Bash', 'verifier', 'code-reviewer'\]\.map/);
  for (const v of ['fast', 'strong', 'inherit', 'off']) assert.ok(ui.includes(`<option value="${v}">`), v);
});
