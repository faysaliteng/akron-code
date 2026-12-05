'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 5 Dec (1.7.50, round 135): in Settings, Appearance and "Images & Video APIs" drew the
// same palette icon (and three other pairs shared one). Each section in the list gets its own icon,
// and every icon it names exists.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('every settings section has its own icon, and each icon exists', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  const block = src.slice(src.indexOf('const SETTINGS_SECTIONS = ['), src.indexOf('\n];', src.indexOf('const SETTINGS_SECTIONS = [')));
  const icons = [...block.matchAll(/label: '([^']*)', icon: '([^']*)'/g)].map((m) => [m[1], m[2]]);
  assert.ok(icons.length > 10);
  const seen = new Map();
  for (const [label, icon] of icons) {
    assert.ok(!seen.has(icon), `${label} and ${seen.get(icon)} share the icon ${icon}`);
    seen.set(icon, label);
  }
  const known = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'icons.json'), 'utf8'));
  for (const [label, icon] of icons) assert.ok(Object.prototype.hasOwnProperty.call(known, icon), `${label}: no icon named ${icon}`);
});
