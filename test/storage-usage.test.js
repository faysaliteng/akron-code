'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStorageUsage, HOUR, DAY } = require('../electron/storage-usage');

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-storage-'));
  const home = path.join(base, 'home');
  const ud = path.join(base, 'ud');
  const w = (p, n) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(n)); };
  w(path.join(home, '.autobot', 'akron.db'), 3000);
  w(path.join(home, '.autobot', 'sessions', 'a.json'), 1000);
  w(path.join(home, '.autobot', 'settings.json'), 200);
  w(path.join(home, '.autobot', 'logs', 'reports', 'old.txt'), 500);
  w(path.join(home, '.autobot', 'logs', 'reports', 'new.txt'), 400);
  // Runtimes: codex has a current pointer + one previous version; a symlink must not double count.
  w(path.join(ud, 'runtimes', 'codex', '1.0.0', 'bin'), 5000);
  w(path.join(ud, 'runtimes', 'codex', '0.9.0', 'bin'), 4000);
  fs.writeFileSync(path.join(ud, 'runtimes', 'codex', 'current.ptr'), '1.0.0\n');
  fs.symlinkSync(path.join(ud, 'runtimes', 'codex', '1.0.0'), path.join(ud, 'runtimes', 'codex', 'current'));
  // A runtime whose version in use can't be told: left alone.
  w(path.join(ud, 'runtimes', 'grok', '2.0.0', 'bin'), 100);
  w(path.join(ud, 'runtimes', 'grok', '1.0.0', 'bin'), 100);
  // Leftovers: one stale (2 days), one fresh (possibly an install in progress).
  w(path.join(ud, 'runtimes', '.tmp', 'codex-old', 'artifact.tgz'), 7000);
  w(path.join(ud, 'runtimes', '.tmp', 'codex-new', 'artifact.tgz'), 6000);
  const old = (Date.now() - 2 * DAY) / 1000;
  fs.utimesSync(path.join(ud, 'runtimes', '.tmp', 'codex-old'), old, old);
  fs.utimesSync(path.join(home, '.autobot', 'logs', 'reports', 'old.txt'), (Date.now() - 30 * DAY) / 1000, (Date.now() - 30 * DAY) / 1000);
  w(path.join(ud, 'rea', 'bin', 'rea'), 8000);
  w(path.join(ud, 'Cache', 'data_0'), 900);
  return { base, home, ud };
}

test('scan: groups, sizes, symlinks not double counted, leftovers reported', async () => {
  const { home, ud } = setup();
  const su = createStorageUsage({ home, userData: ud });
  const r = await su.scan();
  assert.equal(r.ok, true);
  const g = Object.fromEntries(r.groups.map((x) => [x.id, x]));
  assert.equal(g.chats.bytes, 4000, 'db + sessions');
  assert.equal(g.runtimes.bytes, 5000 + 4000 + 200 + 'x'.length * 6, 'version dirs + current.ptr, the current symlink not counted');
  const codex = g.runtimes.items.find((i) => i.label === 'codex');
  assert.equal(codex.current, '1.0.0');
  assert.deepEqual(codex.previous, ['0.9.0']);
  assert.equal(g.tools.bytes, 8000, 'REA');
  assert.equal(r.leftovers, 13000);
  assert.ok(g.caches.items.some((i) => i.leftover && i.bytes === 13000));
  assert.equal(g.other.bytes, 200, 'settings.json lands in Other');
  assert.equal(r.total, r.groups.reduce((n, x) => n + x.bytes, 0));
});

test('clean leftovers: only entries older than an hour', async () => {
  const { home, ud } = setup();
  const su = createStorageUsage({ home, userData: ud });
  const r = await su.clean('leftovers');
  assert.equal(r.ok, true);
  assert.equal(r.removed, 1);
  assert.equal(r.freed, 7000);
  assert.ok(!fs.existsSync(path.join(ud, 'runtimes', '.tmp', 'codex-old')));
  assert.ok(fs.existsSync(path.join(ud, 'runtimes', '.tmp', 'codex-new')), 'a fresh one may be an install in progress');
  const day = await su.sweepLeftovers(DAY * 3);
  assert.equal(day.removed, 0);
  assert.ok(HOUR < DAY);
});

test('clean caches: clears the session cache, stale leftovers and old reports only', async () => {
  const { home, ud } = setup();
  let cleared = 0;
  const ses = { clearCache: async () => { cleared += 1; fs.rmSync(path.join(ud, 'Cache'), { recursive: true, force: true }); }, clearCodeCaches: async () => { cleared += 1; } };
  const su = createStorageUsage({ home, userData: ud, getSession: () => ses });
  const r = await su.clean('caches');
  assert.equal(r.ok, true);
  assert.equal(cleared, 2);
  assert.equal(r.freed, 900 + 7000 + 500);
  assert.ok(!fs.existsSync(path.join(home, '.autobot', 'logs', 'reports', 'old.txt')));
  assert.ok(fs.existsSync(path.join(home, '.autobot', 'logs', 'reports', 'new.txt')));
  assert.ok(fs.existsSync(path.join(home, '.autobot', 'akron.db')), 'chats are never touched');
});

test('previous runtimes: keeps the version in use; unknown current is left alone', async () => {
  const { home, ud } = setup();
  const su = createStorageUsage({ home, userData: ud });
  const r = await su.clean('previous-runtimes');
  assert.equal(r.removed, 1);
  assert.ok(fs.existsSync(path.join(ud, 'runtimes', 'codex', '1.0.0')));
  assert.ok(!fs.existsSync(path.join(ud, 'runtimes', 'codex', '0.9.0')));
  assert.ok(fs.existsSync(path.join(ud, 'runtimes', 'grok', '1.0.0')) && fs.existsSync(path.join(ud, 'runtimes', 'grok', '2.0.0')));
});

test('folderFor: only folders the scan reports', async () => {
  const { home, ud } = setup();
  const su = createStorageUsage({ home, userData: ud });
  assert.equal(await su.folderFor('root'), path.join(home, '.autobot'));
  assert.equal(await su.folderFor('runtimes'), path.join(ud, 'runtimes'));
  assert.equal(await su.folderFor(path.join(ud, 'runtimes', 'codex')), path.join(ud, 'runtimes', 'codex'));
  assert.equal(await su.folderFor('/etc'), '');
  assert.equal((await su.clean('everything')).ok, false);
});
