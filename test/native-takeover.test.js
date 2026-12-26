'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The settings of the interface come along from the Electron version (src-tauri/native/src/areas/takeover.rs,
// sidecar/electron-shim/seed.js, src-tauri/bridge/takeover.js). The profile is made up and written by a real Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const takeover = require('../electron/native/takeover');
const { profile, electron } = require('./helpers/electron-profile');
const { run, MARK } = require('../src-tauri/bridge/takeover');
const seed = require('../src-tauri/sidecar/electron-shim/seed');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-take-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const there = Boolean(require('../electron/native').area('takeover'));
const skip = !there ? 'no Rust library with this area here' : (!electron() ? 'no Electron here' : (process.platform === 'linux' && !process.env.DISPLAY ? 'no screen' : false));
const storage = (limit = Infinity) => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { if (v.length > limit) throw new Error('QuotaExceededError'); m.set(k, String(v)); } }; };
const all = (d) => Object.fromEntries(fs.readdirSync(d).sort().map((n) => [n, fs.readFileSync(path.join(d, n)).toString('base64')]));

test('what a real Electron wrote is read whole: overwritten, deleted, long, and in every script', { skip, timeout: 120000 }, async () => {
  const dir = await profile(root, [
    "localStorage.setItem('akron.theme', 'dark'); localStorage.setItem('akron.gone', 'x'); localStorage.setItem('akron.bn', JSON.stringify({ name: 'বাংলা \u{1F600}' })); localStorage.setItem('akron.de', 'grüße'); localStorage.setItem('akron.empty', '')",
    "localStorage.setItem('akron.theme', 'light'); localStorage.removeItem('akron.gone'); localStorage.setItem('akron.long', 'ab'.repeat(200000)); for (let i = 0; i < 300; i++) localStorage.setItem('akron.n' + i, 'v' + i)",
    "localStorage.setItem('akron.n7', 'seven')",
  ]);
  const level = path.join(dir, 'Local Storage', 'leveldb');
  const before = all(level);
  const items = takeover.localStorage(dir);
  const got = Object.fromEntries(items);
  assert.equal(items.length, 305);
  assert.deepEqual([got['akron.theme'], got['akron.gone'], got['akron.bn'], got['akron.de'], got['akron.empty'], got['akron.n7'], got['akron.n299']],
    ['light', undefined, JSON.stringify({ name: 'বাংলা \u{1F600}' }), 'grüße', '', 'seven', 'v299']);
  assert.equal(got['akron.long'], 'ab'.repeat(200000));
  assert.equal(items.at(-1)[0], 'akron.long', 'the big one last');
  assert.deepEqual(all(level), before, "Electron's own files are not touched");
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('akron-takeover-')), [], 'the copy is gone');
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
