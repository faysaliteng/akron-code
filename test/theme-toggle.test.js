'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A theme toggle switches to the opposite of the theme on screen, also when "Follow system" is saved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('next theme is the opposite of the shown one', async () => {
  // appHelpers.jsx has JSX; read the helper out of it and evaluate just that function.
  const src = fs.readFileSync(path.join(ROOT, 'src/utils/appHelpers.jsx'), 'utf8');
  const m = src.match(/export function nextShownTheme\([\s\S]*?\n\}\n/);
  assert.ok(m, 'helper exists');
  const fn = new Function(m[0].replace('export function', 'return function'))();
  assert.equal(fn('dark', false), 'light');
  assert.equal(fn('light', false), 'dark');
  assert.equal(fn('auto', false), 'light', 'system dark → light (before: set "dark", nothing changed)');
  assert.equal(fn('auto', true), 'dark', 'system light → dark');
  assert.equal(fn(undefined, false), 'light');
});

test('every toggle uses it', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  assert.match(read('src/hooks/slashCommands.jsx'), /const next = nextShownTheme\(settings\.theme\);/);
  assert.match(read('src/App.jsx'), /theme: nextShownTheme\(s\.theme, systemPrefersLight\)/);
  assert.doesNotMatch(read('src/App.jsx'), /theme: s\.theme === 'dark' \? 'light' : 'dark'/);
  assert.match(read('src/components/settings/SettingsModalBody.jsx'), /settings\.theme === 'auto' \? 'System'/);
});
