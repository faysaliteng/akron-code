'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F1 (5 Dec 2026, recording the IDE clip): in Ask first, asked "What error did I just get in
// my terminal?", the Antigravity turn called Akron's IdeState tool and ended with no answer. agy's
// log: "Print mode: soft-denying tool confirmation "McpTool"". `agy -p` cannot ask, so every MCP tool
// it would ask about was refused before it reached Akron. Akron now gives each agy turn a session-only
// allow rule for its own server; the bridge's own gate (Computer Use, approval cards) still decides.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cliRunner = require('../electron/cli-runner');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-allow-'));
const RULE = JSON.stringify({ permissions: { allow: ['mcp(akron/*)'] } });

function settingsOf(args) {
  const i = args.indexOf('--settings');
  return i >= 0 ? args[i + 1] : null;
}

test('every agy -p turn allows the akron tools for that session only, in every permission mode', () => {
  for (const permissions of ['ask', 'plan', 'acceptedits', 'auto', 'bypass']) {
    const args = cliRunner.buildCliInvocation('antigravity', { model: 'gemini-4-neon-high' }, 'What error did I just get in my terminal?', '', { cwd: TMP, bin: '/usr/local/bin/agy', permissions });
    assert.strictEqual(settingsOf(args), RULE, `${permissions}: --settings carries the akron allow rule`);
    assert.strictEqual(args.filter((a) => a === '--settings').length, 1, 'once');
  }
  // Ask first stays Ask first for everything else: no blanket skip.
  const ask = cliRunner.buildCliInvocation('antigravity', {}, 'hi', '', { cwd: TMP, bin: '/usr/local/bin/agy', permissions: 'ask' });
  assert.ok(!ask.includes('--dangerously-skip-permissions'));
});

test('the rule names only Akron\'s own server, never every MCP server', () => {
  const allow = JSON.parse(RULE).permissions.allow;
  assert.deepStrictEqual(allow, ['mcp(akron/*)']);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.ok(!/mcp\(\*\)/.test(src), 'no mcp(*) anywhere');
});

test('the warm agy session gets the same rule, and its prompt flag stays last', () => {
  const spec = cliRunner.warmSpecForKind('antigravity', '/usr/local/bin/agy', { model: 'gemini-4-neon-high' }, { cwd: TMP, permissions: 'ask' });
  assert.ok(spec && spec.protocol === 'agy-stream-json');
  assert.strictEqual(settingsOf(spec.args), RULE);
  assert.strictEqual(spec.args[spec.args.length - 1], '-p=');
});

test('the Akron bridge still gates its own risky tools (Computer Use, approval tools) itself', () => {
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tool-bridge.js'), 'utf8');
  assert.match(bridge, /name\.startsWith\('mcp__computer__'\) && !\(deps\.allowComputer/);
  assert.match(bridge, /if \(needsApproval\(name(, args)?\)\) \{/);
});
