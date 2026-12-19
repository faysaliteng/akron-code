require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const g = require('../electron/startup-guard');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-sg-'));

test('losing instance does not run startup; cold-boot check still does', () => {
  assert.equal(g.shouldRunStartup({ gotLock: false, coldBootCheck: undefined }), false);
  assert.equal(g.shouldRunStartup({ gotLock: true }), true);
  assert.equal(g.shouldRunStartup({ gotLock: false, coldBootCheck: '1' }), true);
});

test('migration copies, skips Singleton*, writes marker last', () => {
  const base = tmp();
  fs.mkdirSync(path.join(base, 'Akron Bot', 'Local Storage'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Akron Bot', 'Local Storage', 'a'), 'old');
  fs.writeFileSync(path.join(base, 'Akron Bot', 'SingletonLock'), 'x');
  assert.equal(g.migrateUserData(base), 'copied');
  const c = path.join(base, 'Akron Code');
  assert.equal(fs.readFileSync(path.join(c, 'Local Storage', 'a'), 'utf8'), 'old');
  assert.ok(!fs.existsSync(path.join(c, 'SingletonLock')));
  assert.ok(fs.existsSync(path.join(c, g.MARKER)));
  assert.equal(g.migrateUserData(base), 'done');
});

test('round 12: an install that already has its own data is only marked done (deleted files never come back)', () => {
  const base = tmp();
  fs.mkdirSync(path.join(base, 'Akron Bot', 'Local Storage'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Akron Bot', 'Local Storage', 'a'), 'old');
  fs.writeFileSync(path.join(base, 'Akron Bot', 'signed-out-token.json'), 'old-token');
  const c = path.join(base, 'Akron Code');
  fs.mkdirSync(path.join(c, 'Local Storage'), { recursive: true });
  fs.writeFileSync(path.join(c, 'Local Storage', 'a'), 'newer');
  assert.equal(g.migrateUserData(base), 'existing');
  assert.equal(fs.readFileSync(path.join(c, 'Local Storage', 'a'), 'utf8'), 'newer');
  assert.ok(!fs.existsSync(path.join(c, 'signed-out-token.json')), 'a file the user removed is not copied back');
  assert.ok(fs.existsSync(path.join(c, g.MARKER)));
  assert.equal(g.migrateUserData(base), 'done');
});

test('interrupted copy (started marker, no done marker) resumes without overwriting newer data and skips caches', () => {
  const base = tmp();
  fs.mkdirSync(path.join(base, 'Akron Bot', 'Local Storage'), { recursive: true });
  fs.mkdirSync(path.join(base, 'Akron Bot', 'Cache'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Akron Bot', 'Local Storage', 'a'), 'old');
  fs.writeFileSync(path.join(base, 'Akron Bot', 'Local Storage', 'b'), 'old-b');
  fs.writeFileSync(path.join(base, 'Akron Bot', 'Cache', 'b'), 'cache');
  const c = path.join(base, 'Akron Code');
  fs.mkdirSync(path.join(c, 'Local Storage'), { recursive: true });
  fs.writeFileSync(path.join(c, 'Local Storage', 'a'), 'newer');
  fs.writeFileSync(path.join(c, '.migrating'), '1');
  assert.equal(g.migrateUserData(base), 'copied');
  assert.equal(fs.readFileSync(path.join(c, 'Local Storage', 'a'), 'utf8'), 'newer');
  assert.equal(fs.readFileSync(path.join(c, 'Local Storage', 'b'), 'utf8'), 'old-b');
  assert.ok(!fs.existsSync(path.join(c, 'Cache')), 'caches are rebuilt, not copied');
  assert.ok(fs.existsSync(path.join(c, g.MARKER)) && !fs.existsSync(path.join(c, '.migrating')));
});

test('a file that cannot be copied does not make the copy repeat on every start', () => {
  const base = tmp();
  fs.mkdirSync(path.join(base, 'Akron Bot'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Akron Bot', 'ok'), '1');
  const bad = path.join(base, 'Akron Bot', 'locked');
  fs.writeFileSync(bad, 'x'); fs.chmodSync(bad, 0);
  const r = g.migrateUserData(base);
  fs.chmodSync(bad, 0o600);
  assert.ok(['copied', 'copied-with-errors'].includes(r));
  assert.ok(fs.existsSync(path.join(base, 'Akron Code', g.MARKER)));
  assert.ok(!fs.readdirSync(path.join(base, 'Akron Code')).some((n) => n.endsWith('.akron-tmp')));
  assert.equal(g.migrateUserData(base), 'done');
});

test('stale temp file from an interrupted copy is replaced by a whole file', () => {
  const base = tmp();
  fs.mkdirSync(path.join(base, 'Akron Bot'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Akron Bot', 'f'), 'whole');
  fs.mkdirSync(path.join(base, 'Akron Code'), { recursive: true });
  fs.writeFileSync(path.join(base, 'Akron Code', 'f.akron-tmp'), 'par');
  g.migrateUserData(base);
  assert.equal(fs.readFileSync(path.join(base, 'Akron Code', 'f'), 'utf8'), 'whole');
});

test('no source: nothing happens; Helio Bot is renamed', () => {
  const base = tmp();
  assert.equal(g.migrateUserData(base), 'no-source');
  fs.mkdirSync(path.join(base, 'Helio Bot'));
  fs.writeFileSync(path.join(base, 'Helio Bot', 'x'), '1');
  assert.equal(g.migrateUserData(base), 'copied');
  assert.ok(fs.existsSync(path.join(base, 'Akron Code', 'x')));
});

test('deep-link queue keeps the first link and delivers once', () => {
  const q = g.createDeepLinkQueue();
  q.park('akron://a');
  q.park('akron://boot');
  assert.equal(q.take(), 'akron://a');
  assert.equal(q.has(), false);
  assert.equal(q.isReady(), false);
  q.markReady();
  assert.equal(q.isReady(), true);
});

test('round 13: a link into the old profile is re-pointed into the new one', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r13-'));
  const oldDir = path.join(base, 'Akron Bot'); fs.mkdirSync(path.join(oldDir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(oldDir, 'sub', 'real.txt'), 'x');
  fs.symlinkSync(path.join(oldDir, 'sub', 'real.txt'), path.join(oldDir, 'link.txt'));
  g.migrateUserData(base);
  const t = fs.readlinkSync(path.join(base, 'Akron Code', 'link.txt'));
  assert.equal(t, path.join(base, 'Akron Code', 'sub', 'real.txt'));
});
