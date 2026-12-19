require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The Orca install notice says where to find what the plugin added (hand test 5 Dec: a terminal
// colour pack said "Pick its look in Settings → Appearance" although it adds no look).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'src', 'components', 'customizations', 'ClaudeMarketplaces.jsx');

function load() {
  const out = esbuild.buildSync({ entryPoints: [FILE], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}

test('orcaWhereHint points each kind to its own place', () => {
  const { orcaWhereHint } = load();
  assert.equal(orcaWhereHint({ terminalThemes: [{}] }), 'Choose its terminal colours in Settings → Appearance › From Orca plugins.');
  assert.equal(orcaWhereHint({ looks: [{}], editorThemes: 1 }), "Pick its look in Settings → Appearance; pick its editor theme in the IDE's Themes panel.");
  assert.equal(orcaWhereHint({ iconThemes: [{}] }), "Pick its file icons in the IDE's Themes panel.");
  assert.equal(orcaWhereHint({ syntaxes: [{}] }), 'The IDE editor colours its languages on its own.');
  assert.equal(orcaWhereHint({ fonts: [{}], terminalThemes: [{}] }), 'Choose its terminal colours and fonts in Settings → Appearance › From Orca plugins.');
  assert.equal(orcaWhereHint({}), '');
  assert.equal(orcaWhereHint(null), '');
});

test('the install notice uses the hint, not a fixed "Pick its look" line', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  assert.doesNotMatch(src, /Pick its look in Settings → Appearance\.\$\{warn\}/);
  assert.match(src, /const where = orcaWhereHint\(r\.plugin\);/);
});
