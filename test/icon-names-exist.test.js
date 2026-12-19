'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Every icon the interface names must exist in src/icons.json and have its SVG file,
// or it draws as an empty square of space (found 5 Dec: Guide, Location, Note, Reorder…).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const map = JSON.parse(fs.readFileSync(path.join(root, 'src', 'icons.json'), 'utf8'));
const svgDir = path.join(root, 'src', 'assets', 'icons-svg');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'icons' && e.name !== 'assets') walk(p, out); } else if (/\.(jsx?|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('every <Icon name> and icon: literal in the interface is a known icon', () => {
  const missing = [];
  for (const f of walk(path.join(root, 'src'))) {
    const t = fs.readFileSync(f, 'utf8');
    const names = [...t.matchAll(/<Icon[^>]*?\bname=["']([A-Za-z0-9]+)["']/g), ...t.matchAll(/\bicon:\s*'([A-Z][A-Za-z0-9]+)'/g)].map((m) => m[1]);
    for (const n of names) if (!map[n]) missing.push(`${n} (${path.relative(root, f)})`);
  }
  assert.deepStrictEqual(missing, []);
});

test('every mapped icon has its SVG file', () => {
  const absent = Object.entries(map).filter(([, file]) => !fs.existsSync(path.join(svgDir, `${file}.svg`))).map(([k, f]) => `${k} → ${f}.svg`);
  assert.deepStrictEqual(absent, []);
});

// Hand test 5 Dec: Settings search for "orca" (the plugin format Akron installs) found nothing, and the list
// went blank with no word. "orca" finds Skills & Plugins, and an empty search says so.
test('settings search finds plugins by "orca" and says when nothing matches', () => {
  const app = fs.readFileSync(path.join(root, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /id: 'skills'[^\n]*keys: '[^']*\borca\b/);
  const body = fs.readFileSync(path.join(root, 'src', 'components', 'settings', 'SettingsModalBody.jsx'), 'utf8');
  assert.match(body, /visibleSections\.length === 0 && <div className="settings-nav-empty">No settings match/);
});
