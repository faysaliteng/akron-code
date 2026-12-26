'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// One Akron Code at a time on one data folder (src-tauri/native/src/areas/instance.rs, src-tauri/sidecar/alone.js), also
// beside a real Electron, where one is installed: that is the version people have, and it knows nothing of ours.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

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

test('a second copy that speaks as Chromium does gets its answer, and its arguments arrive', { skip: skip || (WIN && 'a real Electron below says it on Windows') }, async () => {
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

let electron = ''; try { electron = require('electron'); if (!fs.existsSync(electron)) electron = ''; } catch (_) { /* not installed */ }
const noElectron = skip || (!electron ? 'no Electron here' : (process.platform === 'linux' && !process.env.DISPLAY ? 'no screen' : false));
/** A real Electron without a window that asks for its lock on `dir`, says the answer and stays when it got it. */
const theirs = (dir) => new Promise((resolve, reject) => {
  const main = path.join(root, 'main.js');
  fs.writeFileSync(main, `const { app } = require('electron'); if (app.setActivationPolicy) app.setActivationPolicy('prohibited');
    app.commandLine.appendSwitch('use-mock-keychain'); // never the person's keychain
    app.setPath('userData', ${JSON.stringify(dir)}); const got = app.requestSingleInstanceLock(); console.log('got ' + got);
    app.on('second-instance', (e, argv) => console.log('second ' + JSON.stringify(argv))); if (!got) app.exit(0);`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const p = spawn(electron, [...(process.platform === 'linux' ? ['--no-sandbox'] : []), main, 'akron://chat/7'], { cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'] });
  p.out = ''; p.stdout.on('data', (d) => { p.out += d; const m = /^got (true|false)/m.exec(p.out); if (m) resolve({ p, got: m[1] === 'true' }); });
  p.once('error', reject); p.once('exit', () => reject(new Error(`Electron ended: ${p.out}`)));
});

test('a real Electron that is open keeps us out, and we do not disturb it', { skip: noElectron, timeout: 60000 }, async () => {
  const dir = dirOf('electron-first');
  const { p, got } = await theirs(dir);
  try {
    assert.equal(got, true);
    const r = instance.take(dir);
    assert.deepEqual([r.held, r.pid], [false, p.pid]);
    assert.equal(p.exitCode, null);
    assert.doesNotMatch(p.out, /^second/m);
  } finally { p.kill('SIGTERM'); await ended(p); }
  assert.deepEqual(instance.take(dir), { held: true }, 'once it is closed the folder is ours');
  instance.release();
});

test('a real Electron that is started later finds us, hands over its link and ends by itself', { skip: noElectron, timeout: 60000 }, async () => {
  const dir = dirOf('we-first'); const seen = [];
  assert.deepEqual(instance.take(dir, { onSecond: (m) => seen.push(m) }), { held: true });
  const { p, got } = await theirs(dir);
  assert.equal(got, false);
  await ended(p);
  assert.ok(await until(() => seen.length));
  assert.ok(seen[0].argv.includes('akron://chat/7'), JSON.stringify(seen));
  assert.deepEqual(names(dir), MARKS, 'the lock is still ours');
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
