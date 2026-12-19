'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand tests 5 Dec (1.7.48): Customizations › Installed listed skills, agents, outputs and MCP servers but not the
// Orca plugin installed from a repository (it showed only on Marketplace); and Settings › Shortcuts listed ⌘J twice
// with only the agent-view row saying which view.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('installed Orca plugins show on the Installed tab as well as Marketplace', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'customizations', 'CustomizationsHub.jsx'), 'utf8');
  const uses = src.match(/<OrcaPlugins query=\{qLower\}/g) || [];
  assert.strictEqual(uses.length, 2);
  const installed = src.slice(src.indexOf('<div className="cust-installed">'));
  assert.match(installed, /<OrcaPlugins query=\{qLower\}/);
});

test('both ⌘J rows in Settings › Shortcuts say which view they belong to', () => {
  // Settings › Shortcuts groups the commands by where they work (src/components/settings/ShortcutsEditor.jsx).
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'keybindings.js'), 'utf8');
  assert.match(src, /\{ id: 'jumpTo', label: 'Jump to a chat, branch, PR or port', scope: 'agent', def: 'Mod\+J' \}/);
  assert.match(src, /\{ id: 'toggleTerminal', label: '[^']+', scope: 'ide', def: 'Mod\+J' \}/);
  const ed = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'ShortcutsEditor.jsx'), 'utf8');
  assert.match(ed, /\{ scope: 'agent', label: 'Agent view' \}/);
  assert.match(ed, /\{ scope: 'ide', label: 'IDE' \}/);
});

// 1.7.48 Linux release run: test/v151-env-context-remote.test.js hands ipc-features a stub session store
// ({}) and ran past a minute, when the trash clean-up timer called sessionDb.purgeTrash() and threw.
test('the start-up trash clean-up never throws on a session store without purgeTrash', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.match(src, /typeof sessionDb\.purgeTrash === 'function'\) Promise\.resolve\(sessionDb\.purgeTrash\(\)\)\.catch/);
  assert.doesNotMatch(src, /setTimeout\(\(\) => \{ sessionDb\.purgeTrash\(\)\.catch/);
});

test('Details brings its panel into view (it is drawn after every shelf)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'customizations', 'CustomizationsHub.jsx'), 'utf8');
  assert.match(src, /<div className="cust-detail-drawer" ref=\{detailRef\}>/);
  assert.match(src, /detailRef\.current\.scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/);
  assert.match(src, /\}, \[detailEntry\]\);/);
});
