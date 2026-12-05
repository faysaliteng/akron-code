'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 29 (found in the 3 Dec hand test): Akron's typed sub-agents reach the Claude Code CLI
// through --agents, so Settings → Sub-agent models applies there too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ca = require('../electron/claude-agents');

test('defaults: code-reviewer (opus, read-only) and verifier are offered; Claude Code built-ins are left alone', () => {
  const p = ca.agentsPayload({ features: {} });
  assert.deepEqual(Object.keys(p), ['code-reviewer', 'verifier']);
  assert.equal(p['code-reviewer'].model, 'opus');
  assert.deepEqual(p['code-reviewer'].tools, ['Read', 'Glob', 'Grep'], 'only tools Claude Code has, and no write tools');
  assert.ok(p['code-reviewer'].prompt.length > 100 && p['code-reviewer'].description);
  assert.equal(p.verifier.model, undefined, 'no model: Claude Code inherits the chat\'s');
  assert.ok(p.verifier.tools.includes('Bash'));
});

test('Settings: Off removes an Akron type; Fast / Strong / Inherit override, also for Explore, Plan and Bash', () => {
  const p = ca.agentsPayload({ features: { subagentModels: { 'code-reviewer': 'off', verifier: 'fast', Explore: 'fast', Plan: 'strong', Bash: 'inherit' } } });
  assert.deepEqual(Object.keys(p).sort(), ['Bash', 'Explore', 'Plan', 'verifier']);
  assert.equal(p.verifier.model, 'haiku');
  assert.equal(p.Explore.model, 'haiku');
  assert.equal(p.Plan.model, 'opus');
  assert.equal(p.Bash.model, 'inherit');
  assert.ok(!p.Explore.tools.some((t) => /^(Write|Edit|MultiEdit|Bash)$/.test(t)), 'Explore stays read-only');
  assert.equal(ca.agentsPayload({ features: { subagentModels: { 'code-reviewer': 'off', verifier: 'off', Explore: 'off' } } }), null, 'Off on a Claude built-in sends nothing (it cannot be removed)');
});

test('agentsFile: one private file per distinct payload, nothing written when there is nothing to send', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-agents-'));
  try {
    const a = ca.agentsFile({ features: {}, dir });
    assert.ok(a.startsWith(dir) && fs.existsSync(a));
    assert.equal((fs.statSync(a).mode & 0o777).toString(8), '600');
    assert.equal(ca.agentsFile({ features: {}, dir }), a, 'same payload, same file');
    assert.notEqual(ca.agentsFile({ features: { subagentModels: { verifier: 'fast' } }, dir }), a);
    assert.equal(ca.agentsFile({ features: { subagentModels: { 'code-reviewer': 'off', verifier: 'off' } }, dir }), '');
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(a, 'utf8'))), ['code-reviewer', 'verifier']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('wired into both Claude CLI paths (the warm stream and one-off turns), never on lean, single or fast turns', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.equal((src.match(/require\('\.\/claude-agents'\)\.agentsFile\(\)/g) || []).length, 2);
  assert.match(src, /if \(!leanTurn && !singleTurn && !fastTurn && !noTools && !args\.includes\('--agents'\)\)/);
});
