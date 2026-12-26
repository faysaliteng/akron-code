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
  assert.equal(await say('START\0/work\x002\0/App\0akron://chat/2\x004\0data'), 'ACK', 'Electron puts the number of arguments before them and data after them');
  assert.equal(await say('something else'), '');
  assert.ok(await until(() => got.length === 2));
  assert.deepEqual(got, [{ cwd: '/work', argv: ['/App', 'akron://chat/1'] }, { cwd: '/work', argv: ['/App', 'akron://chat/2'] }]);
  assert.deepEqual(names(dir), MARKS, 'the lock is still ours');
  assert.equal(fs.statSync(path.dirname(fs.readlinkSync(path.join(dir, 'SingletonSocket')))).mode & 0o077, 0, 'nobody else on the computer can reach the socket');
  instance.release();
});

// The Electron version is never started, also not here. A stand-in does what a real one did on 26 Dec 2026 (macOS, both
// orders tried): three links in the data folder, and a socket on which it hears of whoever comes second.
const oldCopy = (dir) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['-e', `const fs = require('fs'), net = require('net'), os = require('os'), path = require('path'); const dir = ${JSON.stringify(dir)};
    const room = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'scoped_dir')); const sock = path.join(room, 'SingletonSocket'); const cookie = '12345678901234567890';
    net.createServer((s) => { let said = ''; s.on('data', (d) => { said += d; }); s.on('error', () => {}); s.on('close', () => console.log(said ? 'heard ' + JSON.stringify(said) : 'looked at')); }).listen(sock, () => {
      fs.symlinkSync(cookie, path.join(room, 'SingletonCookie')); fs.symlinkSync(cookie, path.join(dir, 'SingletonCookie')); fs.symlinkSync(sock, path.join(dir, 'SingletonSocket')); fs.symlinkSync(os.hostname() + '-' + process.pid, path.join(dir, 'SingletonLock')); console.log('open'); });
    process.on('SIGTERM', () => { for (const n of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(path.join(dir, n)); fs.rmSync(room, { recursive: true }); process.exit(0); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
  p.out = ''; p.stdout.on('data', (d) => { p.out += d; if (/^open/m.test(p.out)) resolve(p); });
});

test('an Electron version that is open keeps us out, and we do not disturb it', { skip: skip || (WIN && 'on Windows it is a hidden window, which has no test yet'), timeout: 30000 }, async () => {
  const dir = dirOf('old-first'); const p = await oldCopy(dir); const links = names(dir).map((n) => fs.readlinkSync(path.join(dir, n)));
  try {
    const no = instance.take(dir);
    assert.deepEqual([no.held, no.pid], [false, p.pid]);
    assert.deepEqual(names(dir).map((n) => fs.readlinkSync(path.join(dir, n))), links, 'its links are as they were');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(p.exitCode, null); assert.doesNotMatch(p.out, /^heard/m, 'it is not told that a second one started: its window would come forward');
  } finally { p.kill('SIGTERM'); await ended(p); }
  assert.deepEqual(instance.take(dir), { held: true }, 'once it is closed the folder is ours');
  instance.release();
});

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
