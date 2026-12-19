require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A plugin look made for one colour mode goes back to the Akron look when another mode is picked
// (hand test 5 Dec: Orca Midnight, dark only, in Light hid Done and the title's "Code_").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'components', 'firstrun', 'firstRun.js')).href);

test('modeSettings keeps the look unless it is a plugin look for the other mode', async () => {
  const { registerPluginLooks, modeSettings } = await load();
  registerPluginLooks([{ id: 'orca-midnight', label: 'Orca Midnight', plugin: 'Orca Midnight', only: 'dark', accent: '#ffffff', dark: ['#000', '#111', '#eee'], light: ['#fff', '#eee', '#111'] }]);
  assert.deepEqual(modeSettings('orca-midnight', 'dark'), { theme: 'dark' });
  const light = modeSettings('orca-midnight', 'light');
  assert.equal(light.theme, 'light');
  assert.equal(light.look, 'akron');
  assert.equal(light.accentColor, '#10b981');
  assert.equal(modeSettings('orca-midnight', 'auto').look, 'akron');
  assert.deepEqual(modeSettings('nord', 'light'), { theme: 'light' });
  assert.deepEqual(modeSettings('akron', 'light'), { theme: 'light' });
  registerPluginLooks([]);
});

test('Settings and the first-run setup both go through modeSettings', () => {
  const card = fs.readFileSync(path.join(ROOT, 'src', 'components', 'settings', 'LookLayoutCard.jsx'), 'utf8');
  assert.match(card, /onChange=\{\(m\) => setSettings\(\{ \.\.\.s, \.\.\.modeSettings\(look, m\) \}\)\}/);
  const fr = fs.readFileSync(path.join(ROOT, 'src', 'components', 'firstrun', 'FirstRun.jsx'), 'utf8');
  assert.match(fr, /const m = p0\.colorMode \? modeSettings\(choices\.look, p0\.colorMode\) : null;/);
});
