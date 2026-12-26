'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const imp = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

test('checkpoint: a failed write removes its tmp file and rethrows; stale tmp files are swept at open', async () => {
  const sdb = require('../electron/session-db');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-sdb-'));
  const dbPath = path.join(dir, 'sessions.db');
  const stale = `${dbPath}.tmp.1.old`;
  const fresh = `${dbPath}.tmp.1.new`;
  fs.writeFileSync(stale, 'x');
  fs.writeFileSync(fresh, 'x');
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(stale, old, old);
  await sdb.initSessionDb({ dbPath });
  assert.ok(!fs.existsSync(stale), 'stale tmp swept');
  assert.ok(fs.existsSync(fresh), 'recent tmp kept (may belong to a live write)');
  const realWrite = fs.writeSync;
  fs.writeSync = (fd, buf, off, len) => { realWrite.call(fs, fd, buf, off, 1); const e = new Error('no space'); e.code = 'ENOSPC'; throw e; };
  const { db } = sdb._instanceFor(dbPath);
  // Rust writes the file itself, not with Node's writeSync (test/native-db.test.js has a write of its own that fails)
  if (db.rust) db.saveTo = (file) => { fs.closeSync(fs.openSync(file, 'w')); throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); };
  try {
    assert.throws(() => sdb.checkpointSessionDb(dbPath), /no space/);
  } finally { fs.writeSync = realWrite; if (db.rust) delete db.saveTo; }
  const left = fs.readdirSync(dir).filter((n) => n.includes('.tmp.') && n !== path.basename(fresh));
  assert.deepEqual(left, [], 'partial tmp removed');
  assert.equal(sdb.checkpointSessionDb(dbPath).ok, true, 'normal checkpoint still works');
  assert.ok(fs.existsSync(dbPath));
});

test('devserver: Windows spawns npm.cmd through a shell with a validated name; spawn error returns at once', async () => {
  const ds = require('../electron/devserver');
  assert.deepEqual(ds.npmCommand('dev', 'win32'), { cmd: 'npm.cmd', args: ['run', 'dev'], shell: true });
  assert.equal(ds.npmCommand('dev & calc', 'win32'), null);
  assert.deepEqual(ds.npmCommand('dev', 'linux'), { cmd: 'npm', args: ['run', 'dev'], shell: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ds-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { 'dev:x': 'echo hi' } }));
  const { EventEmitter } = require('node:events');
  const realSpawn = ds._deps.spawn, realPlat = ds._deps.platform;
  let seen;
  ds._deps.platform = () => 'win32';
  ds._deps.spawn = (cmd, args, opts) => {
    seen = { cmd, args, opts };
    const c = new EventEmitter(); c.pid = 1; c.unref = () => {};
    setImmediate(() => c.emit('error', Object.assign(new Error('spawn npm.cmd ENOENT'), { code: 'ENOENT' })));
    return c;
  };
  try {
    const t0 = Date.now();
    const r = await ds.start(dir, 'dev:x');
    assert.equal(r.ok, false);
    assert.match(r.error, /ENOENT/);
    assert.ok(Date.now() - t0 < 5000, 'no 25 s poll');
    assert.equal(seen.cmd, 'npm.cmd');
    assert.equal(seen.opts.shell, true);
    const bad = await ds.start(dir, 'x&y');
    assert.equal(bad.ok, false);
  } finally { ds._deps.spawn = realSpawn; ds._deps.platform = realPlat; }
});

test('linkify stays linear on long unclosed [ and <; normal links and math still work', async () => {
  const { linkifyBareDomains } = await imp('src', 'utils', 'linkAndFileHelpers.js');
  for (const ch of ['[', '<']) {
    const big = (ch + 'a ').repeat(50000);
    const t0 = Date.now();
    linkifyBareDomains(big);
    assert.ok(Date.now() - t0 < 200, `100 KB of ${ch} took ${Date.now() - t0} ms`);
  }
  const out = linkifyBareDomains('See [docs](https://a.example/x) and b.app/path and <span>c.app</span>');
  assert.ok(out.includes('[docs](https://a.example/x)'));
  assert.ok(out.includes('[b.app/path](https://b.app/path)') || /\]\(https:\/\/b\.example\/path\)/.test(out));
  const { protectMath } = await imp('src', 'utils', 'mathRender.js');
  assert.equal(protectMath('Then \\(3n+1\\) and \\[x^2\\].').slots.length, 2);
  const t1 = Date.now();
  protectMath('\\('.repeat(50000));
  protectMath('\\['.repeat(50000));
  assert.ok(Date.now() - t1 < 1500, 'unclosed math delimiters are linear');
});
