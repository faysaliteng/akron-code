'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: sync judged "which theme is newer" by settings.json's mtime, which every
// unrelated save moved. store.setSettings now stamps syncChangedAt only when a synced key changes.
const test = require('node:test');
const assert = require('node:assert/strict');

test('only a real change to a synced key moves syncChangedAt; sync reads that stamp', async () => {
  const store = require('../electron/store');
  assert.deepEqual(store.SYNCED_SETTINGS_KEYS, require('../electron/settings-sync').SETTINGS_KEYS);
  store.setSettings({ theme: 'dark-' + Date.now() });
  const t1 = store.getSettings().syncChangedAt;
  assert.ok(t1 > 0);
  await new Promise((r) => setTimeout(r, 5));
  store.setSettings({ someUnsyncedChoice: 'x' });
  store.setSettings({ theme: store.getSettings().theme }); // same value again
  assert.equal(store.getSettings().syncChangedAt, t1);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'settings-sync.js'), 'utf8');
  assert.match(src, /changedAt: stamp \|\| mtime\(f\)/);
});
