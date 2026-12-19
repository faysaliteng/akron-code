'use strict';
// The code index on Node's built-in SQLite (audit claim 9, item 13e).
//
// sql.js keeps the whole database in memory and the index had to write the whole
// file back after every change. Node 22.13+ (Electron 35+; Akron ships Electron 43
// with Node 24) has `node:sqlite`: the database lives in its file, a pass writes
// only the pages it changed, in one transaction, and nothing is held in memory.
//
// This is a thin wrapper with the few sql.js calls the index uses (run, exec,
// prepare/bind/step/getAsObject/free, close), so the index code stays one code
// path. The files are ordinary SQLite files, so an index written by sql.js opens
// here unchanged, and the other way round.
const fs = require('fs');
const path = require('path');

let _DatabaseSync; // undefined: not probed yet; null: not available
function nativeSqlite() {
  if (_DatabaseSync !== undefined) return _DatabaseSync;
  if (process.env.AKRON_INDEX_SQLJS === '1') { _DatabaseSync = null; return null; }
  try {
    // Node 22 prints a one-time "experimental" warning for node:sqlite; it is not an error.
    const origEmit = process.emitWarning;
    process.emitWarning = (w, ...rest) => { if (/SQLite is an experimental feature/i.test(String(w && w.message || w))) return; return origEmit.call(process, w, ...rest); };
    try { _DatabaseSync = require('node:sqlite').DatabaseSync || null; } finally { process.emitWarning = origEmit; }
  } catch (_) { _DatabaseSync = null; }
  return _DatabaseSync;
}

const clean = (params) => (Array.isArray(params) ? params : [params]).map((v) => (v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v)));

class NativeStatement {
  constructor(st) { this.st = st; this.params = []; this.it = null; this.row = null; }
  bind(params) { this.free(); this.params = clean(params || []); return true; }
  step() {
    if (!this.it) this.it = this.st.iterate(...this.params);
    const n = this.it.next();
    this.row = n.done ? null : n.value;
    if (n.done) this.it = null;
    return !n.done;
  }
  getAsObject() { return { ...(this.row || {}) }; }
  free() { if (this.it && typeof this.it.return === 'function') { try { this.it.return(); } catch (_) {} } this.it = null; this.row = null; }
}

class NativeDatabase {
  constructor(file) {
    const DatabaseSync = nativeSqlite();
    if (!DatabaseSync) throw new Error('node:sqlite is not available');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.file = file;
    this.native = true;
    this.db = new DatabaseSync(file);
    this.cache = new Map();
    // Another process (the CLI) may hold the file for a moment.
    this.db.exec('PRAGMA busy_timeout = 5000');
    // Fails here, not halfway through a pass, when the file is not a database.
    this.db.prepare('SELECT count(*) AS n FROM sqlite_master').get();
    try { fs.chmodSync(file, 0o600); } catch (_) {}
  }
  _prep(sql) {
    let st = this.cache.get(sql);
    if (!st) { st = this.db.prepare(sql); if (this.cache.size < 64) this.cache.set(sql, st); }
    return st;
  }
  run(sql, params) {
    if (params && (!Array.isArray(params) || params.length)) this._prep(sql).run(...clean(params));
    else this.db.exec(sql);
    return this;
  }
  /** sql.js shape: [{ columns, values }] for a query, [] when it returns no rows. */
  exec(sql) {
    const rows = this.db.prepare(sql).all();
    if (!rows.length) return [];
    const columns = Object.keys(rows[0]);
    return [{ columns, values: rows.map((r) => columns.map((c) => r[c])) }];
  }
  prepare(sql) { return new NativeStatement(this.db.prepare(sql)); }
  get inTransaction() { return !!this.db.isTransaction; }
  close() { this.cache.clear(); this.db.close(); }
}

/** Open (or create) an index file; a file that is not a database is moved aside and started fresh. */
function openNative(file) {
  try {
    return new NativeDatabase(file);
  } catch (e) {
    if (!fs.existsSync(file) || !/not a database|malformed|file is encrypted|disk image/i.test(String(e && e.message))) throw e;
    try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch (_) {}
    return new NativeDatabase(file);
  }
}

module.exports = { nativeSqlite, NativeDatabase, openNative, _reset: () => { _DatabaseSync = undefined; } };
