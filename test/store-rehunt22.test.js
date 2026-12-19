'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Rehunt 22: a damaged settings.json must never be overwritten by a save; writes are fsynced.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const store = require('../electron/store');
const sf = require('../electron/secret-fields');

const dataDir = path.dirname(store.SETTINGS_FILE || path.join(process.env.AUTOBOT_HOME, 'settings.json'));
const file = store.SETTINGS_FILE || path.join(process.env.AUTOBOT_HOME, 'settings.json');
const backups = () => fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith(path.basename(file) + '.corrupt-'));

test('corrupt settings.json: a copy is kept before a save replaces it; the app is never stuck', () => {
  fs.writeFileSync(file, '{"theme":"light","x":');
  assert.equal(store.getSettings().theme, 'dark'); // startup read opens with defaults
  assert.ok(backups().some((f) => fs.readFileSync(path.join(path.dirname(file), f), 'utf8') === '{"theme":"light","x":'), 'the damaged text is kept');
  assert.equal(store.setSettings({ a: 1 }).a, 1); // saving works again
});

test('second corruption in the same process is backed up too', () => {
  const before = backups().length;
  fs.writeFileSync(file, '{"second":corrupt!!');
  store.setSettings({ a: 2 });
  assert.equal(backups().length, before + 1);
  const copies = backups().map((f) => fs.readFileSync(path.join(path.dirname(file), f), 'utf8'));
  assert.ok(copies.includes('{"second":corrupt!!'));
});

test('a damaged file that cannot be copied is never saved over', () => {
  fs.writeFileSync(file, '');
  const real = fs.copyFileSync;
  fs.copyFileSync = () => { const e = new Error('disk full'); e.code = 'ENOSPC'; throw e; };
  try { assert.throws(() => store.setSettings({ a: 3 }), (e) => e.code === 'ESTOREREAD'); } finally { fs.copyFileSync = real; }
  assert.equal(fs.statSync(file).size, 0);
});

test('a valid file saves again after repair', () => {
  fs.writeFileSync(file, '{"theme":"light"}');
  assert.equal(store.setSettings({ a: 1 }).theme, 'light');
});

test('writes fsync the temp file (store and secret-fields)', () => {
  const orig = fs.fsyncSync;
  let n = 0;
  fs.fsyncSync = (...a) => { n++; return orig.apply(fs, a); };
  try {
    store.setSettings({ b: 2 });
    assert.ok(n >= 1, 'store write fsynced');
    const before = n;
    sf.writeJsonAtomic(path.join(path.dirname(file), 'x-test.json'), { a: 1 });
    assert.ok(n > before, 'writeJsonAtomic fsynced');
  } finally { fs.fsyncSync = orig; }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'x-test.json'), 'utf8')), { a: 1 });
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.tmp.')), []);
});
