'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Terminal profiles: installed shells are listed per OS; only listed shells can be started;
// zsh integration hides the "%" partial-line marker.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pty = require('../electron/ide/pty');

test('installed shells are offered as profiles, each with a real path', () => {
  const shells = pty.listShells();
  assert.ok(shells.length >= 1);
  for (const s of shells) { assert.ok(fs.existsSync(s.path), s.path); assert.ok(s.label); assert.ok(Array.isArray(s.args)); }
  if (process.platform !== 'win32') assert.ok(shells[0].label.endsWith('(default)'));
});

test('the backend only starts a listed shell; zsh integration drops the "%" marker; UI has the profile menu', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'pty.js'), 'utf8');
  assert.match(src, /const profile = opts\.shell \? listShells\(\)\.find\(\(x\) => x\.path === opts\.shell\) : null;/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'shell-integration.js'), 'utf8'), /PROMPT_EOL_MARK=''/);
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'TerminalPanel.jsx'), 'utf8');
  assert.match(ui, /idePtyShells/);
  assert.match(ui, /createTab\(false, sh\.path\)/);
});
