'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A shortcut that is shown is the one that works: the chord the user set in Settings › Shortcuts, not the default.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');

test('a hint shows the chord in use, and nothing when it was removed', async () => {
  const k = await import('../src/ide/keybindings.js');
  const { keyHint } = await import('../src/ide/shortcuts.js');
  assert.equal(keyHint('toggleWorkbench', 'darwin'), ' (⇧⌘E)');
  assert.equal(keyHint('toggleWorkbench', 'win32'), ' (Ctrl+Shift+E)');
  k.setKeybindingOverrides({ toggleWorkbench: 'Cmd+Alt+I', searchChats: null }, 'darwin');
  try {
    assert.equal(keyHint('toggleWorkbench', 'darwin'), ' (⌥⌘I)');
    assert.equal(keyHint('searchChats', 'darwin'), '');
  } finally { k.setKeybindingOverrides({}, 'darwin'); }
});

test('no default chord is written by hand where it can be changed', () => {
  const app = src('App.jsx');
  assert.match(app, /viewKeys = keyHint\('toggleWorkbench'\)/);
  assert.match(app, /Agent & Mission Control view\$\{viewKeys\}/);
  assert.match(app, /hint: shortcutLabel\('searchChats'\)/);
  const tabs = src('components', 'chat', 'WorkspaceViews.jsx').split('export const PANE_TAB_META = [')[1].split('];')[0];
  assert.doesNotMatch(tabs, /⌘/);
  for (const id of ['paneReview', 'paneSubagents', 'paneBrowser', 'paneRunlog', 'paneSideChat']) assert.ok(tabs.includes(`shortcutLabel('${id}')`), id);
  const slash = src('hooks', 'slashCommands.jsx');
  assert.doesNotMatch(slash, /⌘W\) to quit|not in a JSON file/); // ⌘W does not quit, and the shortcuts are kept in keybindings.json
});

test('the shortcuts list opens on a keyboard where "/" needs Shift (German: Shift+7)', () => {
  const line = src('components', 'sidebar', 'AccountMenu.jsx').split('\n').find((l) => l.includes("e.key === '/'"));
  assert.ok(line && !line.includes('!e.shiftKey'));
});
