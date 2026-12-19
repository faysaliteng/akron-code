'use strict';
require('./helpers/seal-home');
// Hunt 53: a skill's `allowed-tools` is enforced by the agent loop (it used to be only printed), and the
// memory text handed to the model is the current project's plus user-wide facts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LOOP = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
const TOOLS = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');

test('the loop notes a loaded skill at both tool-run sites and gates later calls through beforeTool', () => {
  assert.equal((LOOP.match(/noteSkillLoad\((p\.)?name, r\)/g) || []).length, 2, 'both runTool sites note the result');
  assert.match(LOOP, /const gate = planGate\(name, args\) \|\| skillGate\(name, args\);/);
  assert.match(LOOP, /\[Skill allowed-tools: \(\[\^\\\]\]\*\)\\\]/, 'the note the store appends is what the loop reads');
  assert.match(LOOP, /SKILL_LOADERS\.has\(name\)\) return null/, 'loading another skill is always allowed');
  assert.match(LOOP, /P\.ruleMatches\(spec, name, args \|\| \{\}, currentCwd, \{ allow: true \}\)/, 'Tool(pattern) specs use the permission matcher');
});

test('the store appends the note the loop parses, and the pieces agree on its shape', () => {
  const store = require('../electron/store');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'store.js'), 'utf8');
  assert.match(src, /\[Skill allowed-tools: \$\{allowedTools\.join\(', '\)\}\]/);
  const text = `SKILL "x":\nbody\n\n[Skill allowed-tools: Read, Grep, Bash(git *)] While this skill is active, use only these tools; other tool calls are refused.`;
  const m = /\[Skill allowed-tools: ([^\]]*)\]/.exec(text);
  assert.deepEqual(m[1].split(',').map((t) => t.trim()), ['Read', 'Grep', 'Bash(git *)']);
  assert.equal(typeof store.loadSkillInfo, 'function');
});

test('memory text is scoped to the current project in the loop and in memory_list', () => {
  assert.match(LOOP, /memoryAsText\(\{ cwd: currentCwd \}\)/);
  assert.match(TOOLS, /async memory_list\(_args, execCtx\)/);
  assert.match(TOOLS, /store\.memoryAsText\(\{ cwd: \(execCtx && execCtx\.workspaceCwd\) \|\| '' \}\)/);
});
