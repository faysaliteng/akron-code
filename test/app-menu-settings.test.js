'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The app menu has Settings… with ⌘, (Ctrl+, on Windows and Linux), and it opens Settings in the window in front.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('the menu has Settings with CmdOrCtrl+, in the app menu on Mac and the File menu elsewhere', () => {
  const src = read('electron/ipc/ipc-windows-extensions.js');
  // The accelerator follows Settings › Shortcuts (electron/keybindings.js); the default is CmdOrCtrl+,.
  assert.match(src, /label: isMac \? 'Settings…' : 'Settings', accelerator: kb\.menuAccelerator\('settings'\), click: \(\) => sendMenuCommand\('settings'\)/);
  assert.equal(require('../electron/keybindings').menuAccelerator('settings', {}), 'CmdOrCtrl+,');
  assert.match(src, /createAboutWindow\(\) \},\s*\{ type: 'separator' \},\s*settingsItem,/, 'under About on Mac');
  assert.match(src, /isMac \? \[\] : \[\{ type: 'separator' \}, settingsItem,/, 'in File on Windows and Linux');
  assert.match(src, /webContents\.send\('autobot:menuCommand', \{ cmd \}\)/);
});

test('the renderer listens and opens Settings', () => {
  assert.match(read('electron/preload.js'), /onMenuCommand: \(cb\) => \{[\s\S]*?ipcRenderer\.on\('autobot:menuCommand', handler\);[\s\S]*?removeListener\('autobot:menuCommand', handler\)/);
  assert.match(read('src/App.jsx'), /window\.autobot\.onMenuCommand\(\(\{ cmd \}\) => \{\s*if \(cmd === 'settings'\) openSettingsAt\('providers'\);/);
});
