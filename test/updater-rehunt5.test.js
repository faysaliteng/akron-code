'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const updater = require('../electron/updater');

const ROOT = path.join(__dirname, '..');
const mkFile = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh5-'));
  const f = path.join(d, 'Setup.exe'); fs.writeFileSync(f, 'x');
  return { d, f };
};

test('countRunningWork counts live replies and running background jobs', () => {
  assert.equal(updater.countRunningWork({ liveRuns: () => ({}), bgJobs: () => [] }), 0);
  assert.equal(updater.countRunningWork({
    liveRuns: () => ({ a: {}, b: {} }),
    bgJobs: () => [{ status: 'running' }, { status: 'completed' }],
  }), 3);
});

test('applyUpdate refuses while work runs, proceeds with force or when idle', async () => {
  const { d, f } = mkFile();
  try {
    let quit = 0; let spawned = 0;
    const base = { platform: 'win32', quitApp: () => { quit++; }, startCheckMs: 5, spawn: () => { spawned++; return new EventEmitter(); } };
    const busy = await updater.applyUpdate(f, { ...base, getRunning: () => 2 });
    assert.deepEqual(busy, { ok: false, busy: true, running: 2 });
    assert.equal(quit, 0); assert.equal(spawned, 0);
    const forced = await updater.applyUpdate(f, { ...base, getRunning: () => 2, force: true });
    assert.equal(forced.ok, true);
    const idle = await updater.applyUpdate(f, { ...base, getRunning: () => 0 });
    assert.equal(idle.ok, true);
    assert.equal(quit, 2);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('mac swap script waits for the app PID, never swaps under it, and uses open without -n', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'updater.js'), 'utf8');
  assert.match(src, /kill -0 "\$PID"/);
  assert.match(src, /-lt 300/);
  assert.doesNotMatch(src, /'sleep 1',/);
  assert.doesNotMatch(src, /open -n/);
  assert.match(src, /still running after 60 s/);
  // the abort path sets DONE=1 so the EXIT trap does not open a second copy
  assert.match(src, /DONE=1; exit 0/);
  // the PID is passed as the 5th argument, the Rust version's shell as the 6th
  assert.match(src, /copyDir, \.\.\.\(opts\.pid \? \[String\(opts\.pid\)\] : ownPids\(\)\)\]/);
});

test('mac applyUpdate passes the PID to the script', () => {
  const crypto = require('crypto');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh5m-'));
  try {
    const zip = path.join(d, 'a.zip'); fs.writeFileSync(zip, 'zip');
    const app = path.join(d, 'Akron Code.app'); fs.mkdirSync(app);
    const sha = crypto.createHash('sha256').update('zip').digest('hex');
    const cp = require('child_process'); const orig = cp.spawn; let args;
    // updater destructures spawn at load time, so check through a fresh load with a patched child_process
    cp.spawn = (cmd, a) => { args = a; return { unref() {} }; };
    delete require.cache[require.resolve('../electron/updater')];
    const fresh = require('../electron/updater');
    try { fresh.applyUpdate(zip, { platform: 'darwin', appBundlePath: app, expectSha256: sha, pid: 4242 }); } finally { cp.spawn = orig; delete require.cache[require.resolve('../electron/updater')]; }
    assert.ok(args, 'script was spawned');
    assert.equal(args[args.length - 1], '4242');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('windows: installer spawn error means no quit and an error is returned', async () => {
  const { d, f } = mkFile();
  try {
    let quit = 0;
    const r = await updater.applyUpdate(f, {
      platform: 'win32', startCheckMs: 50, quitApp: () => { quit++; },
      spawn: () => { const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit('error', new Error('operation was canceled by the user'))); return c; },
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /The installer did not start \(.*canceled/);
    assert.equal(quit, 0);
    // exits at once with a non-zero code
    const r2 = await updater.applyUpdate(f, {
      platform: 'win32', startCheckMs: 50, quitApp: () => { quit++; },
      spawn: () => { const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit('exit', 1)); return c; },
    });
    assert.equal(r2.ok, false); assert.equal(quit, 0);
    // spawn throws
    const r3 = await updater.applyUpdate(f, { platform: 'win32', startCheckMs: 5, quitApp: () => { quit++; }, spawn: () => { throw new Error('EACCES'); } });
    assert.equal(r3.ok, false); assert.equal(quit, 0);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('windows: installer that stays alive quits the app', async () => {
  const { d, f } = mkFile();
  try {
    let quit = 0; let unref = 0;
    const r = await updater.applyUpdate(f, {
      platform: 'win32', startCheckMs: 20, quitApp: () => { quit++; },
      spawn: () => { const c = new EventEmitter(); c.unref = () => { unref++; }; return c; },
    });
    assert.equal(r.ok, true); assert.equal(r.strategy, 'win-nsis');
    assert.equal(quit, 1); assert.equal(unref, 1);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('IPC handler and CLI check running work; renderer asks and can force', () => {
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  assert.match(ipc, /countRunningWork\(\);\s*if \(running > 0 && !force\) return \{ ok: false, busy: true, running \}/);
  const cli = fs.readFileSync(path.join(ROOT, 'electron', 'cli', 'index.js'), 'utf8');
  assert.match(cli, /getRunning: updater\.countRunningWork, force: args\.includes\('--force'\)/);
  const ui = fs.readFileSync(path.join(ROOT, 'src', 'components', 'settings', 'SettingsSections.jsx'), 'utf8');
  assert.match(ui, /r\.busy/);
  assert.match(ui, /updateApply\(staged\.path, \{ force: true \}\)/);
});
