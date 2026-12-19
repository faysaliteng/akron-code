'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 104 (hand test of item 103, 5 Dec 01:58): opening Settings in 1.7.47 showed "Akron Code v1.6.0" in its
// foot for a moment, a version hard-coded as the placeholder, before the real "v1.7.47" arrived.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/settings/SettingsModalBody.jsx'), 'utf8');

test('item 104: Settings starts with no version and shows one only once it is known', () => {
  assert.match(src, /const \[appVer, setAppVer\] = useState\(''\);/);
  assert.match(src, /<span>Akron Code\{appVer \? ` v\$\{appVer\}` : ''\}<\/span>/);
  assert.match(src, /if \(id === 'about'\) return appVer \? `v\$\{appVer\}` : '';/);
});

test('item 104: no version number is written into the app\'s screens as a placeholder', () => {
  const dir = path.join(__dirname, '..', 'src');
  const hits = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'locales') walk(p); continue; }
      if (!/\.(jsx?|mjs)$/.test(e.name)) continue;
      const t = fs.readFileSync(p, 'utf8');
      if (/useState\(\s*['"]v?\d+\.\d+\.\d+['"]\s*\)/.test(t)) hits.push(path.relative(dir, p));
    }
  };
  walk(dir);
  assert.deepStrictEqual(hits, []);
});
