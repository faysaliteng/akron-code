'use strict';
// The cookies of the browser pane of somebody who has used the Electron version: a made-up file in the form Chromium 150
// gives it. Electron is not started. For test/native-sign-ins.test.js and the walk through the running app (scripts/tauri/tour.js).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const micro = (s) => BigInt(Math.floor(s + 11644473600)) * 1000000n;

/** As Chromium seals it: the hash of the site first, since version 24 of the table. */
function sealed(host, value, { password = process.platform === 'darwin' ? 'mock_password' : 'peanuts', site = true } = {}) {
  const key = crypto.pbkdf2Sync(password, 'saltysalt', process.platform === 'darwin' ? 1003 : 1, 16, 'sha1');
  const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  const plain = Buffer.concat([site ? crypto.createHash('sha256').update(host).digest() : Buffer.alloc(0), Buffer.from(value)]);
  return Buffer.concat([Buffer.from('v10'), c.update(plain), c.final()]);
}
/** Writes the file of one store of the pane below `root`, the old version's data folder. */
function store(root, partition, rows, version = 24) {
  const NOW = Date.now() / 1000;
  const dir = path.join(root, 'Partitions', partition, 'Network'); fs.mkdirSync(dir, { recursive: true });
  const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'Cookies'));
  db.exec("CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR); CREATE TABLE cookies(creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL, expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL, is_httponly INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL, priority INTEGER NOT NULL, samesite INTEGER NOT NULL, source_scheme INTEGER NOT NULL, source_port INTEGER NOT NULL, last_update_utc INTEGER NOT NULL, source_type INTEGER NOT NULL, has_cross_site_ancestor INTEGER NOT NULL)");
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('version', String(version));
  const put = db.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, 1, ?, 2, 443, 0, 0, 0)');
  rows.forEach((r, i) => put.run(BigInt(i), r.host, r.inside || '', r.name, r.plain || '', r.sealed || Buffer.alloc(0), r.path || '/', micro(r.until === undefined ? NOW + 86400 : r.until), r.secure === false ? 0 : 1, r.httpOnly ? 1 : 0, r.session ? 0 : 1, r.same === undefined ? -1 : r.same));
  db.close(); return path.join(dir, 'Cookies');
}

module.exports = { sealed, store };
