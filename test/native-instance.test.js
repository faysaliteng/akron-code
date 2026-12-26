'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// One Akron Code at a time on one data folder (src-tauri/native/src/areas/instance.rs, src-tauri/sidecar/alone.js), also
// beside an Electron version: that is the one people have, and it knows nothing of ours.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const instance = require('../electron/native/instance');
const there = Boolean(require('../electron/native').area('instance'));
const skip = there ? false : 'no Rust library with this area here';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-one-')));
test.after(() => { instance.release(); fs.rmSync(root, { recursive: true, force: true }); });
const dirOf = (n) => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); return d; };
const WIN = process.platform === 'win32'; // a hidden window and an open file there, three links elsewhere
const MARKS = WIN ? ['lockfile'] : ['SingletonCookie', 'SingletonLock', 'SingletonSocket'];
const names = (d) => fs.readdirSync(d).filter((n) => /^(Singleton|lockfile$)/.test(n)).sort();
const until = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) return v; await new Promise((r) => setTimeout(r, 30)); } };
/** Another process that takes the folder with our library and waits. */
const other = (dir) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['-e', `const i = require('./electron/native/instance'); console.log(JSON.stringify(i.take(${JSON.stringify(dir)}))); setInterval(() => {}, 1000);`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  p.stdout.once('data', (d) => resolve({ p, r: JSON.parse(d) }));
});
const ended = (p) => new Promise((r) => (p.exitCode !== null || p.signalCode ? r() : p.once('exit', r)));

test('the second process is refused and told who has the folder; after a crash the folder is free', { skip }, async () => {
  const dir = dirOf('two');
  const { p, r } = await other(dir);
  try {
    assert.deepEqual(r, { held: true });
    assert.deepEqual(names(dir), MARKS);
    const no = instance.take(dir);
    assert.deepEqual([no.held, no.pid, no.dir], [false, p.pid, dir]);
    assert.equal(instance.take(dirOf('mine'), { others: [dir] }).pid, p.pid, 'an older version in its own folder counts too');
    assert.equal(p.exitCode, null, 'the other one goes on');
  } finally { p.kill('SIGKILL'); await ended(p); }
  assert.equal(names(dir).length, WIN ? 0 : 3, 'a crash leaves its links; Windows takes the file away');
  assert.deepEqual(instance.take(dir), { held: true });
  instance.release();
  assert.deepEqual(names(dir), [], 'given back, nothing is left');
});

test('a second copy that speaks as Chromium does gets its answer, and its arguments arrive', { skip: skip || (WIN && 'on Windows a hidden window does it, which has no test yet') }, async () => {
  const dir = dirOf('speak'); const got = [];
  assert.deepEqual(instance.take(dir, { onSecond: (m) => got.push(m) }), { held: true });
  const say = (text) => new Promise((resolve) => { let back = ''; const s = net.connect({ path: fs.readlinkSync(path.join(dir, 'SingletonSocket')), allowHalfOpen: true }, () => s.end(text)); s.on('data', (d) => { back += d; }); s.on('close', () => resolve(back)); s.on('error', () => resolve('error')); });
  assert.equal(await say('START\0/work\0/App\0akron://chat/1'), 'ACK');
  assert.equal(await say('something else'), '');
  assert.ok(await until(() => got.length));
  assert.deepEqual(got, [{ cwd: '/work', argv: ['/App', 'akron://chat/1'] }]);
  assert.equal(fs.statSync(path.dirname(fs.readlinkSync(path.join(dir, 'SingletonSocket')))).mode & 0o077, 0, 'nobody else on the computer can reach the socket');
  instance.release();
});

// Electron is not started any more, also not in tests. What two tests with a real one checked wants a stand-in that
// does what Chromium does: on Mac and Linux its three links, on Windows its hidden window.
test.todo('an Electron version that is open keeps us out, and we do not disturb it: with a stand-in for it');
test.todo('an Electron version that is started later finds us, hands over its link and ends: with a stand-in for it');

test('before any data is opened the app asks to close the other one, and goes on once it is closed', async () => {
  const { alone } = require('../src-tauri/sidecar/alone');
  const seconds = [];
  const app = { getPath: (n) => path.join(root, n === 'appData' ? 'data' : 'data/Akron Code'), emit: (...a) => seconds.push(a) };
  let open = 2; const asked = []; let released = 0;
  const inst = { take: (dir, o) => { assert.equal(dir, path.join(root, 'data/Akron Code')); assert.deepEqual(o.others.map((d) => path.basename(d)), ['Akron Bot', 'Helio Bot']); o.onSecond({ argv: ['x'], cwd: '/' }); return open-- > 0 ? { held: false, pid: 1 } : { held: true }; }, release: () => { released++; } };
  const ask = async (o) => { asked.push(o); return { response: 0 }; };
  assert.equal(await alone({ app }, ROOT, { instance: inst, ask }), true);
  assert.equal(asked.length, 2);
  assert.match(asked[0].detail, /^Quit it, then click Try again/);
  assert.deepEqual([seconds[0][0], seconds[0][2]], ['second-instance', ['x']]);
  open = 1;
  assert.equal(await alone({ app }, ROOT, { instance: inst, ask: async () => ({ response: 1 }) }), false, 'Quit ends this copy');
  assert.equal(await alone({ app }, ROOT, { instance: { take: () => null }, ask }), true, 'a library without this area does not stop the app');
  assert.equal(released, 0);
});
