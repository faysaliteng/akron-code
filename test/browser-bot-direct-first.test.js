'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F17 (5 Dec 2026, round 23 on GPT-6-Luna through Codex): asked to read example.org in Brave, Codex first ran
// `cat ~/.agents/skills/akron-browser-bot/SKILL.md` (no such file), then handed the job to sidepanel_send, which sat
// at running: true with no reply for 30 s before it went on with navigate and read_page. The skill now says to drive
// the browser directly and keep the side panel's agent for when the user asks for it, and the MCP instructions say
// Akron's skills come from the Skill tool, not from a file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('F17: the Browser Bot skill puts direct actions first and sidepanel_send only on request', () => {
  const md = fs.readFileSync(path.join(ROOT, 'resources', 'skills', 'akron-browser-bot', 'SKILL.md'), 'utf8');
  const direct = md.indexOf('### Do the work yourself, step by step');
  assert.ok(direct > 0 && direct < md.indexOf('## 2. Complete `ext_browser` Action Reference'), 'before the action list');
  const sec = md.slice(direct, md.indexOf('## 2.'));
  assert.match(sec, /`open_tab` \(or `navigate`\) → `read_page` or `read_text` → `click` \/ `type` \/ `form_input`/);
  assert.match(sec, /Use `sidepanel_send` \*\*only\*\* when the user asks for the side panel's own agent/);
  assert.match(sec, /go on with the direct actions instead of waiting/);
});

test('F17: the MCP instructions say skills load through Skill, not from a file', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'tool-bridge.js'), 'utf8');
  assert.ok(src.includes("they are not files to read from ~/.agents or ~/.codex, so call Skill first"));
});

// Round 24 (Gemini 4 Neon through the Antigravity CLI): a local Antigravity plugin, akron-web-bot, fixed to port 8766,
// took the job, so the tab opened through another Akron's bridge. Akron's own ext_browser is the one to use.
test('F18: the MCP instructions send browser work to Akron\'s own ext_browser, not a separate akron-web-bot', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'tool-bridge.js'), 'utf8');
  assert.ok(src.includes("(use it, not a separate akron-web-bot plugin or server, which may be wired to another Akron)"));
});
