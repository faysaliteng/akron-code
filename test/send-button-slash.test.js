'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Found in the 3 Dec hand test: the Send button sent "/best-of-n …" to the model as plain text,
// while Enter ran the command. Both now route a leading "/" to the slash-command handler.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the Send button routes slash commands like Enter does', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  const btn = src.slice(src.indexOf("className={'send' + (streaming ? ' queued' : '')}"), src.indexOf("title={streaming ? 'Queue for when this turn ends"));
  // hunt 46: the registered command names go along (knownCommands), so /dev or /home commands still run
  assert.match(btn, /if \(isSlashCommandText\(text, [^\n]*slashActions[^\n]*\)\) \{[\s\S]*?runSlashCommand\(text\.slice\(1\)\);\s*return;/);
  assert.ok(btn.indexOf("isSlashCommandText(text, ") < btn.indexOf('send();'), 'checked before the plain send');
  const enter = src.slice(src.indexOf("if (e.key === 'Enter' && !e.shiftKey) {"), src.indexOf("} else if (activeSkillPill && activeSkillPill.id === 'automation') {"));
  assert.match(enter, /runSlashCommand\(text\.slice\(1\)\)/);
});
