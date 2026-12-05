'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Found 3 Dec: `/cwd <path>` in a brand-new chat posted a note that created the chat without the
// folder, and Akron then made "~/Akron Bot/working-directory-set-to-…" for it. Now a new chat keeps
// the folder for its first message and shows a notice instead of a chat note.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('/cwd in a new chat sets the folder without creating the chat', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'slashCommands.jsx'), 'utf8');
  const c = src.slice(src.indexOf("case 'cwd': {"), src.indexOf("case 'init': {"));
  assert.match(c, /setSessionCwd\(dir\);/);
  assert.match(c, /if \(!activeId \|\| !messages\.length\) setNotice\('Working directory set to ' \+ dir \+ ' for this new chat\.'\);/);
  assert.match(c, /else note\('Working directory set to `' \+ dir \+ '`\.'\);/);
});
