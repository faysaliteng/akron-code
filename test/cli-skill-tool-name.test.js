'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F7 (5 Dec 2026, round 11, recording the Browser Bot clip): asked to use the Akron Browser Bot,
// a Claude Code turn first called Claude Code's own Skill tool with "akron-browser-bot" and got "Unknown
// skill" (a red row on screen). Akron's instructions said call `Skill`, which inside Claude Code is the
// CLI's built-in tool; Akron's reaches it as mcp__akron__Skill, and only when the turn asks for skills.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { claudeSkillToolNames } = require('../electron/cli-runner');
const { SYSTEM_PROMPT } = require('../electron/llm');

test('a Claude turn reads mcp__akron__Skill wherever the full instructions say `Skill`, plus the note', () => {
  const skills = '<available_skills>\nCall `Skill` {"name": "<skill-name>"} before handling a domain covered below:\n- akron-browser-bot: drive the user\'s browser\n</available_skills>';
  const out = claudeSkillToolNames(`${SYSTEM_PROMPT}\n\n${skills}`);
  assert.ok(!/`Skill[`(]/.test(out), 'no bare `Skill` left');
  assert.ok(out.includes('call `mcp__akron__Skill` {"name": "<skill-name>"}'), 'the general rule');
  assert.ok(out.includes('Call `mcp__akron__Skill` {"name": "<skill-name>"} before handling'), 'the skills list');
  assert.ok(out.includes('`mcp__akron__Skill("reverse-engineer-anything")`'), 'the REA line');
  assert.ok(out.includes('`list_skills`'), 'list_skills keeps its name (no clash in Claude Code)');
  assert.match(out, /load only through `mcp__akron__Skill`; Claude Code's own Skill tool does not know them\. When `mcp__akron__Skill` is not in your tools this turn, go ahead with the tools you have\.$/);
});

test('it runs once, and leaves a prompt without skills alone', () => {
  const once = claudeSkillToolNames('Use `Skill` {"name": "x"}.');
  assert.strictEqual(claudeSkillToolNames(once), once, 'a second pass changes nothing');
  assert.strictEqual(once.match(/load only through/g).length, 1);
  for (const t of ['', 'Fix the failing test in src/app.js.', 'A Skill is a reusable pack.', 'ExtractSkill saves one']) {
    assert.strictEqual(claudeSkillToolNames(t), t);
  }
});

test('only Claude turns are rewritten, and the bridge says its Skill is not a CLI\'s own', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /const systemPrompt = resolved\.kind === 'claude' \? claudeSkillToolNames\(split\.systemPrompt\) : split\.systemPrompt;/);
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tool-bridge.js'), 'utf8');
  assert.ok(bridge.includes("list_skills / Skill (this server\\'s tools, not a CLI\\'s own Skill tool, which does not know Akron\\'s skills) load the user\\'s Akron skills"));
});

test('F7b: naming the Browser Bot offers Akron\'s Skill tool, so its skill loads instead of "the skill did not load"', () => {
  const { bridgeGroupsFor } = require('../electron/tool-bridge');
  for (const ask of ['Use the Akron Browser Bot to open Hacker News and tell me the top three stories.', 'open hn with the browser bot', 'use akron browser to check my tabs']) {
    const g = bridgeGroupsFor(ask);
    assert.ok(g.includes('browser') && g.includes('skills'), ask + ' -> ' + g.join(','));
  }
  assert.ok(!bridgeGroupsFor('open example.com in the browser').includes('skills'), 'a plain browser request stays lean');
});
