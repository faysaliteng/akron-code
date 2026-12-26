'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The settings of the interface come along from the Electron version (src-tauri/native/src/areas/takeover.rs,
// sidecar/electron-shim/seed.js, src-tauri/bridge/takeover.js). Electron is not started any more, also not
// in tests; reading its files wants a made-up profile that is kept with the tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const takeover = require('../electron/native/takeover');
const { profile } = require('./helpers/old-profile');
const { run, MARK } = require('../src-tauri/bridge/takeover');
const seed = require('../src-tauri/sidecar/electron-shim/seed');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-take-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const there = Boolean(require('../electron/native').area('takeover'));
const storage = (limit = Infinity) => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { if (v.length > limit) throw new Error('QuotaExceededError'); m.set(k, String(v)); } }; };
const all = (d) => Object.fromEntries(fs.readdirSync(d).sort().map((n) => [n, fs.readFileSync(path.join(d, n)).toString('base64')]));

test('what an Electron version kept is read whole: overwritten, deleted, long, in every script; its files stay as they are', { skip: !there && 'no Rust library with this area here' }, () => {
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`akron.n${i}`, `v${i}`]));
  const dir = profile(path.join(root, 'old'), [
    { 'akron.theme': 'dark', 'akron.gone': 'x', 'akron.bn': JSON.stringify({ name: 'বাংলা \u{1F600}' }), 'akron.de': 'grüße', 'akron.empty': '' },
    { 'akron.theme': 'light', 'akron.gone': null, 'akron.long': 'ab'.repeat(200000), 'বাংলা-key': 'found', ...many },
    { 'akron.n7': 'seven' },
  ]);
  const level = path.join(dir, 'Local Storage', 'leveldb'); const before = all(level);
  const items = takeover.localStorage(dir); const got = Object.fromEntries(items);
  assert.deepEqual([got['akron.theme'], got['akron.gone'], got['akron.bn'], got['akron.de'], got['akron.empty'], got['বাংলা-key'], got['akron.n7'], got['akron.n299'], got['akron.long']],
    ['light', undefined, JSON.stringify({ name: 'বাংলা \u{1F600}' }), 'grüße', '', 'found', 'seven', 'v299', 'ab'.repeat(200000)]);
  assert.equal(items.at(-1)[0], 'akron.long', 'the big one last');
  // The rest is what the old version itself wrote for a made-up person, who had skipped the setup and had one chat open.
  const its = items.filter(([k]) => k.startsWith('autobot:')); assert.equal(its.length, 36); assert.equal(items.length, 36 + 306);
  for (const [k, v] of its) assert.doesNotThrow(() => JSON.parse(v), k);
  assert.equal(JSON.parse(got['autobot:firstRun']).skipped, true);
  assert.ok(JSON.parse(got['autobot:convs']).some((c) => c.id === JSON.parse(got['autobot:activeId'])));
  assert.deepEqual(all(level), before, 'only a copy was opened');
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('akron-takeover-')), [], 'the copy is gone');
  assert.deepEqual(takeover.localStorage(profile(path.join(root, 'web'), [{ 'other.site': 'x' }], { origin: 'https://example.com' })).filter(([k]) => k === 'other.site'), [], 'what a web page kept is not ours');
});

test('where no Electron version was there is nothing to take over', { skip: !there && 'no Rust library with this area here' }, () => {
  assert.deepEqual(takeover.localStorage(path.join(root, 'nobody')), []);
});

test('the page gets them before anything of it runs, once, and keeps what it has', () => {
  const localStorage = storage(1000); localStorage.setItem('akron.theme', 'mine'); const told = [];
  const win = { localStorage, __AKRON_SEED: [['akron.theme', 'dark'], ['akron.lang', 'de'], ['akron.big', 'x'.repeat(2000)]] };
  run(win, (m) => told.push(m));
  assert.deepEqual(told, [{ set: 1, kept: 1, full: ['akron.big'] }]);
  assert.deepEqual([localStorage.getItem('akron.theme'), localStorage.getItem('akron.lang'), win.__AKRON_SEED], ['mine', 'de', undefined]);
  assert.ok(localStorage.getItem(MARK));
  localStorage.m.delete('akron.lang'); // the person puts it back to its default, then the page is loaded again
  run({ localStorage, __AKRON_SEED: [['akron.lang', 'de']] }, (m) => told.push(m));
  assert.equal(localStorage.getItem('akron.lang'), null);
  run({ localStorage: storage() }, (m) => told.push(m)); // a start with nothing to take over
  run({ get localStorage() { throw new Error('SecurityError'); }, __AKRON_SEED: [] }, (m) => told.push(m));
  assert.equal(told.length, 1);
});

test('it is offered until the page has said that it has it, and never again', () => {
  const dir = path.join(root, 'offered'); fs.mkdirSync(path.join(dir, 'Local Storage', 'leveldb'), { recursive: true });
  const app = { getPath: () => dir }; const ipcMain = new EventEmitter(); const read = () => [['a', '1']];
  assert.equal(seed.take({ app, ipcMain, read }), undefined, 'no Electron version was here');
  fs.writeFileSync(path.join(dir, 'Local Storage', 'leveldb', 'CURRENT'), 'x');
  assert.equal(seed.take({ app, ipcMain, read: () => { throw new Error('unreadable'); } }), undefined);
  assert.deepEqual(seed.take({ app, ipcMain, read }), [['a', '1']]);
  assert.deepEqual(seed.take({ app, ipcMain, read }), [['a', '1']], 'the window was closed before it was loaded');
  ipcMain.emit('akron-shell:taken-over', {}, { set: 1, kept: 0, full: [] });
  const r = JSON.parse(fs.readFileSync(path.join(dir, seed.DONE), 'utf8'));
  assert.deepEqual([r.from, r.set, r.full], ['Electron', 1, []]);
  assert.equal(seed.take({ app, ipcMain, read }), undefined);
});
