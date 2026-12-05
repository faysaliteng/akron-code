'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Every relative url() in the app's stylesheets points at a file that exists.
// When styles.css was split into src/styles/ (1.7.22), its './assets/fonts/' paths
// stopped resolving: the icon font never loaded and every icon showed as an empty
// square until 1.7.32.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
function cssFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...cssFiles(p));
    else if (e.name.endsWith('.css')) out.push(p);
  }
  return out;
}

test('relative url() targets in src/**/*.css exist', () => {
  const missing = [];
  let checked = 0;
  for (const f of cssFiles(SRC)) {
    const css = fs.readFileSync(f, 'utf8');
    for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      const u = m[1].trim();
      if (/^(data:|https?:|#|\/)/.test(u)) continue;
      checked += 1;
      if (!fs.existsSync(path.resolve(path.dirname(f), u.split(/[?#]/)[0]))) missing.push(`${path.relative(SRC, f)} → ${u}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(checked >= 2, `checked ${checked} url()s`);
});

test('the interface font is declared and icons are SVGs, not a font (item 46w)', () => {
  const base = fs.readFileSync(path.join(SRC, 'styles', 'app-1-base.css'), 'utf8');
  assert.match(base, /font-family: 'Inter';\s*\n\s*src: url\('\.\.\/assets\/fonts\/inter\/InterVariable\.woff2'\)/);
  assert.ok(fs.statSync(path.join(SRC, 'assets', 'fonts', 'inter', 'InterVariable.woff2')).size > 10000);
  const icon = fs.readFileSync(path.join(SRC, 'components', 'Icon.jsx'), 'utf8');
  assert.match(icon, /assets\/icons-svg/);
  assert.doesNotMatch(base, /\.icon \{[^}]*font-family/);
});
