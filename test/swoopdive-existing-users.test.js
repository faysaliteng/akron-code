'use strict';
require('./helpers/seal-home');
// 23 Dec: found by hand in the installed app, which has a features.json from before SwoopDive. "On by default" was true
// for new profiles only, the settings search did not know the word, and /swoopdive opened the top of a long page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
// Its own data folder: the runner shares one between all files, and this one saves switches.
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(process.env.AUTOBOT_HOME, 'dd-users-'));
const store = require('../electron/store');

const FILE = path.join(store.DATA_DIR, 'features.json');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const save = (o) => { fs.mkdirSync(store.DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(o)); };

test('a features file from before SwoopDive gets its default, on', () => {
  save({ computerUse: true, chrome: true });
  assert.equal(store.getFeatures().deepdive, true);
  assert.equal(store.getFeatures().chrome, true);
  store.setFeatures({ chrome: false });
  assert.equal(JSON.parse(fs.readFileSync(FILE, 'utf8')).deepdive, true);
});

test('switched off stays off, also after another switch is saved', () => {
  save({ computerUse: true, deepdive: false });
  assert.equal(store.getFeatures().deepdive, false);
  store.setFeatures({ chrome: true });
  assert.equal(store.getFeatures().deepdive, false);
  save({ deepdive: 'off' });
  assert.equal(store.getFeatures().deepdive, false);
});

test('the switch in Settings writes the name that is read', () => {
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /checked=\{!!features\.deepdive && features\.computerUse !== false\} onChange=\{\(e\) => saveFeat\(\{ \.\.\.features, deepdive: e\.target\.checked, computerUse: e\.target\.checked \}\)\}/);
  assert.doesNotMatch(body, /features, swoopdive:/);
});

test('the settings search finds SwoopDive, and /swoopdive goes to its card', async () => {
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /MORE_SEARCH_WORDS = \{ security: '[^']*\bswoopdive\b/);
  assert.match(body, /const hay = `[^`]*MORE_SEARCH_WORDS\[s\.id\]/);
  const cmd = read('src', 'hooks', 'slashCommands.jsx');
  assert.match(cmd, /requestSettingsFocus\('swoopdive'\);\s*openSettingsAt\('security'\)/);
  assert.match(body, /<SwoopDiveAnchor \/><label className="check" data-testid="swoopdive-toggle"/);
  const { requestSettingsFocus, takeSettingsFocus } = await import('../src/utils/settingsFocus.js');
  requestSettingsFocus('swoopdive');
  assert.equal(takeSettingsFocus('deepseek-router'), false, 'another card does not take it');
  assert.equal(takeSettingsFocus('swoopdive'), true);
  assert.equal(takeSettingsFocus('swoopdive'), false, 'once');
});

test('a rule of one\'s own under the old name is overwritten and deleted under the new one', () => {
  const perms = require('../electron/permissions'); const fs = require('node:fs'); const file = require('node:path').join(fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'rules-')), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ permissions: { customRules: [{ id: 'a', pattern: 'mcp__computer__deepdive', mode: 'handoff' }] } }));
  const r = perms.saveCustomRule({ pattern: 'mcp__computer__swoopdive', mode: 'ask', settingsPath: file });
  assert.deepEqual(r.customRules.map((x) => [x.id, x.pattern, x.mode]), [['a', 'mcp__computer__swoopdive', 'ask']]);
  fs.writeFileSync(file, JSON.stringify({ permissions: { customRules: [{ id: 'a', pattern: 'mcp__computer__deepdive', mode: 'handoff' }] } }));
  assert.equal(perms.deleteCustomRule({ pattern: 'mcp__computer__swoopdive', settingsPath: file }).customRules.length, 0);
});
