'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Settings › Runtimes & Updates: what the page says about Akron's own update.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('a download that failed is said, not hidden behind "available"', async () => {
  const { appUpdateLine } = await import('../src/utils/appUpdateText.js');
  const found = { ok: true, updateAvailable: true, latestVersion: '9.9.9', asset: { name: 'a.dmg' } };
  assert.equal(appUpdateLine(found), 'New version v9.9.9 is available.');
  assert.equal(appUpdateLine({ ...found, error: 'The checksum does not match.' }), 'The checksum does not match.');
  assert.equal(appUpdateLine({ ok: false }), 'Could not check releases');
  assert.equal(appUpdateLine({ ok: true, updateAvailable: false, latestVersion: '1.0.0' }), 'Up to date: v1.0.0 is the latest version.');
  assert.equal(appUpdateLine({ ok: true, updateAvailable: true, latestVersion: '9.9.9', asset: null, message: 'No build for this processor.' }), 'No build for this processor.');
  assert.match(appUpdateLine({ ok: true, storeManaged: true, updateAvailable: false }), /Microsoft Store/);
});

test('the page uses it, names no made-up version, and offers the download again after an install that failed', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'SettingsSections.jsx'), 'utf8');
  assert.match(s, /upd \? appUpdateLine\(upd\) :/);
  assert.doesNotMatch(s, /'1\.5\.5'/);
  assert.match(s, /else if \(r && r\.error\) \{ setStaged\(null\);/);
});
