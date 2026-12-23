'use strict';
require('./helpers/seal-home');
// 23 Dec: found by hand in the installed app, which has a features.json from before Deepdive. "On by default" was true
// for new profiles only, the settings search did not know the word, and /deepdive opened the top of a long page.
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

test('a features file from before Deepdive gets its default, on', () => {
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

test('the settings search finds Deepdive, and /deepdive goes to its card', async () => {
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /MORE_SEARCH_WORDS = \{ security: '[^']*\bdeepdive\b/);
  assert.match(body, /const hay = `[^`]*MORE_SEARCH_WORDS\[s\.id\]/);
  const cmd = read('src', 'hooks', 'slashCommands.jsx');
  assert.match(cmd, /requestSettingsFocus\('deepdive'\);\s*openSettingsAt\('security'\)/);
  assert.match(body, /<DeepdiveAnchor \/><label className="check" data-testid="deepdive-toggle"/);
  const { requestSettingsFocus, takeSettingsFocus } = await import('../src/utils/settingsFocus.js');
  requestSettingsFocus('deepdive');
  assert.equal(takeSettingsFocus('deepseek-router'), false, 'another card does not take it');
  assert.equal(takeSettingsFocus('deepdive'), true);
  assert.equal(takeSettingsFocus('deepdive'), false, 'once');
});
