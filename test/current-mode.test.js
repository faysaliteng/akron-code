'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec 19:57: "you are on plan mode or build mode?" got "plan mode" while
// Build was selected; the model only saw the general "## Plan mode" rules. Every
// top-level turn now starts by stating the real mode.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('each top-level turn states Build or Plan first', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /<current_mode>Build mode: plan mode is OFF\. You may edit files and run commands to do the task\.<\/current_mode>/);
  assert.match(src, /<current_mode>Plan mode is ON: read and research only/);
  assert.match(src, /messages\[0\]\.content = `\$\{modeLine\}\\n\\n\$\{messages\[0\]\.content\}`;/, 'first, so no length limit cuts it off');
  assert.match(src, /if \(depth === 0 && !trivialTurn && messages\[0\]/, 'top-level turns only; workers and small talk unchanged');
});
