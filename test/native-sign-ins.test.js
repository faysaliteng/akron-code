'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Whoever was signed in to a site in the browser pane of the Electron version stays so in the Rust version
// (src-tauri/native/src/areas/takeover.rs, sidecar/electron-shim/sign-ins.js). The cookie file is made up here, in the form
// Chromium 150 gives it; Electron is not started, and no real keychain is asked.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const takeover = require('../electron/native/takeover');
const signIns = require('../src-tauri/sidecar/electron-shim/sign-ins');
const there = Boolean(require('../electron/native').area('takeover')) && (() => { try { require('node:sqlite'); return true; } catch (_) { return false; } })();
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-signins-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const who = { name: 'Akron Code', dir: root, mock: true };
const micro = (s) => BigInt(Math.floor(s + 11644473600)) * 1000000n;
const NOW = Date.now() / 1000;

/** As Chromium seals it: the hash of the site first, since version 24 of the table. */
function sealed(host, value, { password = process.platform === 'darwin' ? 'mock_password' : 'peanuts', site = true } = {}) {
  const key = crypto.pbkdf2Sync(password, 'saltysalt', process.platform === 'darwin' ? 1003 : 1, 16, 'sha1');
  const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  const plain = Buffer.concat([site ? crypto.createHash('sha256').update(host).digest() : Buffer.alloc(0), Buffer.from(value)]);
  return Buffer.concat([Buffer.from('v10'), c.update(plain), c.final()]);
}
function store(partition, rows, version = 24) {
  const dir = path.join(root, 'Partitions', partition, 'Network'); fs.mkdirSync(dir, { recursive: true });
  const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'Cookies'));
  db.exec("CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR); CREATE TABLE cookies(creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL, expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL, is_httponly INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL, priority INTEGER NOT NULL, samesite INTEGER NOT NULL, source_scheme INTEGER NOT NULL, source_port INTEGER NOT NULL, last_update_utc INTEGER NOT NULL, source_type INTEGER NOT NULL, has_cross_site_ancestor INTEGER NOT NULL)");
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('version', String(version));
  const put = db.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, 1, ?, 2, 443, 0, 0, 0)');
  rows.forEach((r, i) => put.run(BigInt(i), r.host, r.inside || '', r.name, r.plain || '', r.sealed || Buffer.alloc(0), r.path || '/', micro(r.until === undefined ? NOW + 86400 : r.until), r.secure === false ? 0 : 1, r.httpOnly ? 1 : 0, r.session ? 0 : 1, r.same === undefined ? -1 : r.same));
  db.close(); return path.join(dir, 'Cookies');
}

test('the cookies of the old browser pane are read, opened and handed on as Electron\'s own calls take them', { skip: !there && 'no Rust library with this area here' }, () => {
  const win = process.platform === 'win32'; const v = (host, value, o) => (win ? { plain: value } : { sealed: sealed(host, value, o) }); // Windows' key hangs on the person's sign-in there
  const file = store('autobot', [
    { host: '.example.com', name: 'login', ...v('.example.com', 'made up \u{1F33F}'), httpOnly: true, same: 1 },
    { host: 'shop.example', name: 'plain', plain: 'as it is', secure: false, path: '/cart', same: 0 },
    { host: 'old.example', name: 'gone', ...v('old.example', 'x'), until: NOW - 5 },
    { host: 'short.example', name: 'session', ...v('short.example', 'x'), session: true },
    { host: 'frame.example', name: 'inside', ...v('frame.example', 'x'), inside: 'https://other.example' },
    ...(process.platform === 'darwin' ? [{ host: 'earlier.example', name: 'earlier', ...v('earlier.example', 'kept', { password: 'peanuts' }) }] : []), // the mock keychain of older versions
    ...(win ? [] : [{ host: 'x.example', name: 'other key', sealed: sealed('x.example', 'made up', { password: 'somebody else' }) }]),
  ]);
  const before = fs.readFileSync(file); const r = takeover.cookies(root, 'persist:autobot', who);
  assert.equal(r.failed, win ? 0 : 1, 'what was sealed with another key is counted, not guessed');
  assert.deepEqual(r.cookies.map(({ expirationDate, ...c }) => { assert.ok(Math.abs(expirationDate - NOW - 86400) < 3); return c; }), [
    { name: 'login', value: 'made up \u{1F33F}', path: '/', secure: true, httpOnly: true, sameSite: 'lax', url: 'https://example.com/', domain: '.example.com' },
    { name: 'plain', value: 'as it is', path: '/cart', secure: false, httpOnly: false, sameSite: 'no_restriction', url: 'http://shop.example/cart' },
    ...(process.platform === 'darwin' ? [{ name: 'earlier', value: 'kept', path: '/', secure: true, httpOnly: false, sameSite: 'unspecified', url: 'https://earlier.example/' }] : []),
  ]);
  assert.ok(before.equals(fs.readFileSync(file)), 'the old file stays as it was');
  store('older', [{ host: 'a.example', name: 'n', ...(win ? { plain: 'v' } : { sealed: sealed('a.example', 'v', { site: false }) }) }], 23);
  assert.equal(takeover.cookies(root, 'persist:older', who).cookies[0].value, 'v', 'a table without the hash of the site');
  assert.equal(takeover.cookies(root, 'persist:none', who), null); assert.equal(takeover.cookies(root, 'made-up', who), null, 'a store that is only in memory');
});

test('they are put in once, before the first page, and one that is refused stops nothing', async () => {
  const dir = path.join(root, 'data'); fs.mkdirSync(dir); const put = []; let reads = 0;
  const from = { dir, who, cookies: () => { reads += 1; return { failed: 1, cookies: [{ name: 'a' }, { name: 'bad' }, { name: 'c' }] }; } };
  const set = async (c) => { if (c.name === 'bad') throw new Error('not a cookie'); put.push(c.name); };
  await Promise.all([1, 2, 3].map(() => signIns.before('persist:autobot', set, from)));
  assert.deepEqual([put, reads], [['a', 'c'], 1], 'three tabs at once, one takeover');
  const kept = JSON.parse(fs.readFileSync(path.join(dir, signIns.DONE), 'utf8'))['persist:autobot']; assert.deepEqual([kept.set, kept.refused, kept.failed], [2, 1, 1]);
  assert.equal(await signIns.take('persist:autobot', set, from), null, 'never again'); assert.equal(reads, 1);
  await signIns.take('persist:isolated', async () => { throw new Error('the store is not there'); }, from); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, signIns.DONE), 'utf8'))['persist:isolated'], undefined, 'nothing taken: tried again at the next start');
  assert.equal(await signIns.before('akron-guest', set, from), null, 'a store in memory had nothing');
  assert.equal(await signIns.take('persist:x', set, { dir, who, cookies: () => { throw new Error('locked'); } }), null);
});
