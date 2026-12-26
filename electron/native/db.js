'use strict';
// SQLite in Rust with the calls of sql.js (Rust side: src-tauri/native/src/areas/db.rs), so that session-db.js and
// session-index.js have one code for both. `engine()` is null without the library: sqljs.js then gives out sql.js.
//
// The calls the app uses are here (run, exec, prepare, export, close; bind, step, get, getAsObject, reset, run, free),
// with the same answers down to the odd ones: errors, half characters, a byte-order mark. What is new:
//   Database.open(file)     read by Rust, not carried through Node
//   db.runMany(sql, rows)   one call for many rows, all of them or none
//   db.atomic(fn)           what fn changes, or nothing of it
//   db.saveTo(file)         the whole database into a file, on the disk when it returns
//   db.snapshot().writeTo(file)   the same on another thread, as the database is now
// Also here, for both engines: `lock(file)`, so that two programs never write the same database.
const fs = require('fs');

const TAG = { NULL: 0, INT: 1, REAL: 2, TEXT: 3, BLOB: 4 };
const TOO_BIG = 0x3fffffff; // SQLite takes no value of more than a billion bytes
let area; // undefined: not asked yet
const rust = () => (area === undefined ? (area = require('./index').area('db')) : area);

// ---- errors -----------------------------------------------------------------------------------------------------
const CODES = {
  1: 'SQLITE_ERROR', 5: 'SQLITE_BUSY', 6: 'SQLITE_LOCKED', 7: 'SQLITE_NOMEM', 8: 'SQLITE_READONLY', 10: 'SQLITE_IOERR', 11: 'SQLITE_CORRUPT',
  13: 'SQLITE_FULL', 14: 'SQLITE_CANTOPEN', 17: 'SQLITE_SCHEMA', 18: 'SQLITE_TOOBIG', 19: 'SQLITE_CONSTRAINT', 20: 'SQLITE_MISMATCH', 21: 'SQLITE_MISUSE',
  25: 'SQLITE_RANGE', 26: 'SQLITE_NOTADB', 275: 'SQLITE_CONSTRAINT_CHECK', 787: 'SQLITE_CONSTRAINT_FOREIGNKEY', 1299: 'SQLITE_CONSTRAINT_NOTNULL',
  1555: 'SQLITE_CONSTRAINT_PRIMARYKEY', 1811: 'SQLITE_CONSTRAINT_TRIGGER', 2067: 'SQLITE_CONSTRAINT_UNIQUE', 2579: 'SQLITE_CONSTRAINT_ROWID',
};
function errorOf(text) {
  const m = /^sqlite:(\d+):([\s\S]*)$/.exec(text);
  if (!m) { // of the disk: with its code, as Node's own have it
    const code = /^(E[A-Z]+): /.exec(text);
    return Object.assign(new Error(text), code && { code: code[1] });
  }
  const e = new Error(m[2]);
  e.errcode = Number(m[1]);
  e.code = CODES[e.errcode] || CODES[e.errcode & 0xff];
  return e;
}
function call(op, args, bytes) {
  try { return rust().callSync(op, args, bytes); } catch (e) {
    if (e.message === 'Database closed' || e.message === 'Statement closed') throw e.message; // sql.js throws these as plain text
    throw errorOf(e.message);
  }
}

// ---- values to bytes --------------------------------------------------------------------------------------------
let shared = Buffer.allocUnsafeSlow(64 * 1024); // the call copies it, so the next one may use it again
let sharedInUse = false;

/**
 * UTF-8 as sql.js writes it: half of a surrogate pair stays what it is, three bytes, instead of becoming U+FFFD.
 * Not with codePointAt: at the end of a string cut out of a longer one, V8's Maglev (Node 26.15) lets it read on in the
 * longer one, and half an emoji is stored as a whole one.
 */
function halfCharacters(s) {
  const out = Buffer.allocUnsafe(s.length * 3);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    let u = s.charCodeAt(i);
    if (u >= 0xd800 && u < 0xdc00 && i + 1 < s.length) {
      const low = s.charCodeAt(i + 1);
      if (low >= 0xdc00 && low < 0xe000) { u = 0x10000 + ((u - 0xd800) << 10) + (low - 0xdc00); i++; }
    }
    if (u < 0x80) out[n++] = u;
    else if (u < 0x800) { out[n++] = 0xc0 | (u >> 6); out[n++] = 0x80 | (u & 63); } else if (u < 0x10000) { out[n++] = 0xe0 | (u >> 12); out[n++] = 0x80 | ((u >> 6) & 63); out[n++] = 0x80 | (u & 63); } else { out[n++] = 0xf0 | (u >> 18); out[n++] = 0x80 | ((u >> 12) & 63); out[n++] = 0x80 | ((u >> 6) & 63); out[n++] = 0x80 | (u & 63); }
  }
  return out.subarray(0, n);
}

class Writer {
  constructor() { this.own = sharedInUse; sharedInUse = true; this.b = this.own ? Buffer.allocUnsafe(4096) : shared; this.n = 0; }
  room(more) {
    if (this.n + more <= this.b.length) return;
    const b = Buffer.allocUnsafeSlow(Math.max(this.n + more, this.b.length * 2));
    this.b.copy(b, 0, 0, this.n);
    this.b = b;
    if (!this.own && b.length <= 1 << 20) shared = b; // a long chat's buffer is not kept
  }
  u32(v) { this.room(4); this.n = this.b.writeUInt32LE(v, this.n); }
  bytes(tag, v) {
    if (v.length > TOO_BIG) throw errorOf('sqlite:18:string or blob too big');
    this.room(5 + v.length);
    if (tag) this.b[this.n++] = tag;
    this.n = this.b.writeUInt32LE(v.length, this.n);
    this.b.set(v, this.n);
    this.n += v.length;
  }
  text(tag, s) {
    if (!s.isWellFormed()) { this.bytes(tag, halfCharacters(s)); return; }
    if (s.length > TOO_BIG) throw errorOf('sqlite:18:string or blob too big');
    this.room(5 + (s.length > 4096 ? Buffer.byteLength(s) : s.length * 3));
    if (tag) this.b[this.n++] = tag;
    const len = this.b.write(s, this.n + 4);
    this.b.writeUInt32LE(len, this.n);
    this.n += 4 + len;
  }
  value(v) {
    switch (typeof v) {
      case 'string': this.text(TAG.TEXT, v); return;
      case 'boolean': case 'number': {
        const x = +v;
        this.room(9);
        // sql.js: 32-bit whole numbers as integers, all others (times in milliseconds, too) as doubles.
        if (x === (x | 0)) { this.b[this.n] = TAG.INT; this.b.writeInt32LE(x | 0, this.n + 1); this.b.writeInt32LE(x < 0 ? -1 : 0, this.n + 5); } else { this.b[this.n] = TAG.REAL; this.b.writeDoubleLE(x, this.n + 1); }
        this.n += 9;
        return;
      }
      case 'bigint':
        if (BigInt.asIntN(64, v) !== v) throw new RangeError(`BigInt value is out of range for a 64-bit integer: ${v}`);
        this.room(9); this.b[this.n] = TAG.INT; this.b.writeBigInt64LE(v, this.n + 1); this.n += 9;
        return;
      case 'object':
        if (v === null) { this.room(1); this.b[this.n++] = TAG.NULL; return; }
        if (v.length != null) { this.bytes(TAG.BLOB, v instanceof Uint8Array ? v : Uint8Array.from(v)); return; }
        break;
      default:
    }
    throw `Wrong API use : tried to bind a value of an unknown type (${String(v)}).`; // eslint-disable-line no-throw-literal
  }
  /** An array, or an object with the names of the statement's parameters; nothing for null. */
  values(v, names) {
    let list = v;
    if (v == null || typeof v !== 'object') list = [];
    else if (!Array.isArray(v)) list = (names || []).map((n) => (n && Object.prototype.hasOwnProperty.call(v, n) ? v[n] : null));
    this.u32(list.length);
    for (let i = 0; i < list.length; i++) this.value(list[i]);
  }
  done() { return this.b.subarray(0, this.n); }
}
/** Writes with `fill`, and gives the bytes to `use` before anybody else can write over them. */
function withBytes(fill, use) {
  const w = new Writer();
  try { fill(w); return use(w.done()); } finally { if (!w.own) sharedInUse = false; }
}

// ---- bytes to values --------------------------------------------------------------------------------------------
const decoder = new TextDecoder(); // as sql.js: without a byte-order mark at the start, and U+FFFD for what is no UTF-8
/** Node's own way is faster and gives the same, except for the mark. */
const readText = (b, from, to) => (b[from] === 0xef && b[from + 1] === 0xbb && b[from + 2] === 0xbf ? decoder.decode(b.subarray(from, to)) : b.utf8Slice(from, to));

class Reader {
  constructor(b, at = 0) { this.b = b; this.at = at; }
  u32() { const v = this.b.readUInt32LE(this.at); this.at += 4; return v; }
  text() { const n = this.u32(); this.at += n; return this.b.utf8Slice(this.at - n, this.at); }
  names() { const out = []; for (let n = this.u32(); n > 0; n--) out.push(this.text()); return out; }
  value() {
    const { b } = this;
    const at = this.at + 1;
    switch (b[this.at]) {
      case TAG.INT: this.at = at + 8; return b.readInt32LE(at + 4) * 4294967296 + b.readUInt32LE(at); // rounds once, like a double in C
      case TAG.REAL: this.at = at + 8; return b.readDoubleLE(at);
      case TAG.TEXT: this.at = at + 4 + b.readUInt32LE(at); return readText(b, at + 4, this.at);
      case TAG.BLOB: this.at = at + 4 + b.readUInt32LE(at); return new Uint8Array(b.subarray(at + 4, this.at));
      default: this.at = at; return null;
    }
  }
  row(width) { const out = new Array(width); for (let i = 0; i < width; i++) out[i] = this.value(); return out; }
}

// ---- the calls of sql.js ----------------------------------------------------------------------------------------
const NOTHING = Buffer.alloc(4); // no values
const Closed = (what) => { throw `${what} closed`; }; // eslint-disable-line no-throw-literal

class Statement {
  constructor(db, { s, names, columns }) {
    this.db = db; this.s = s; this.names = names; this.columns = columns;
    this.bound = NOTHING;
    this._clear();
  }
  /** Rows come from Rust many at a time. `next` says what follows those: start, more, end or failed. */
  _clear() { this.rows = null; this.left = 0; this.next = 'start'; this.error = null; this.row = null; }
  _at() { if (!this.s) Closed('Statement'); return { d: this.db.d, s: this.s }; }
  bind(values) {
    this._at();
    this.reset();
    if (Array.isArray(values) && values.length > this.names.length) throw errorOf('sqlite:25:column index out of range');
    this.bound = withBytes((w) => w.values(values, this.names), (b) => Buffer.from(b));
    return true;
  }
  step() {
    const at = this._at();
    this.row = null;
    if (!this.left) {
      const { next, error } = this;
      if (next === 'end' || next === 'failed') { this._clear(); if (error) throw error; return false; }
      this.next = 'start'; // also after an error in the next line
      const b = next === 'more' ? call('rows', { ...at, more: true }) : call('rows', at, this.bound);
      this.rows = new Reader(b, 1);
      if (next === 'start') this.columns = this.rows.names();
      this.left = this.rows.u32();
      if (!this.left) return false;
      this.next = ['more', 'end', 'failed'][b[0]];
      if (this.next === 'failed') {
        const end = new Reader(b, this.rows.at);
        for (let i = 0; i < this.left; i++) end.row(this.columns.length);
        this.error = errorOf(end.text());
      }
    }
    this.left--;
    this.row = this.rows.row(this.columns.length);
    return true;
  }
  get(params) {
    if (params != null && this.bind(params)) this.step();
    return this.row || [];
  }
  getColumnNames() { return this.columns; }
  getAsObject(params) {
    const row = this.get(params);
    return Object.fromEntries(this.columns.map((name, i) => [name, row[i]]));
  }
  run(values) {
    const at = this._at();
    this._stop();
    if (values == null) call('run', at, this.bound);
    else withBytes((w) => w.values(values, this.names), (b) => call('run', at, b));
    return this.reset();
  }
  /** Leaves off in the middle: Rust lets go of its place in the table. */
  _stop() {
    if (this.next === 'more' && this.db.d) call('reset', this._at());
    this._clear();
  }
  reset() { if (this.s) this._stop(); this.bound = NOTHING; return true; }
  free() {
    if (!this.s) return true;
    const ok = this.db.d ? call('finalize', this._at()) : true;
    this.db.statements.delete(this);
    this._clear(); this.bound = NOTHING; this.s = 0;
    return ok;
  }
}

class Database {
  constructor(data) { this._opened(call('open', {}, data == null ? undefined : asBuffer(data))); }
  /** The database in `file`; a new one when there is no such file. */
  static open(file) { const db = Object.create(Database.prototype); db._opened(call('open', { file })); return db; }
  _opened(r) { this.d = r.d; this.statements = new Set(); this.native = true; this.deep = 0; }
  _at() { if (!this.d) Closed('Database'); return { d: this.d }; }

  run(sql, params) {
    const at = this._at();
    if (!params) { call('script', at, utf8(sql)); return this; }
    // (an object's names are only known to a prepared statement)
    if (Array.isArray(params)) {
      if (!withBytes((w) => { w.text(0, sql); w.values(params); }, (b) => call('once', at, b))) throw 'Nothing to prepare'; // eslint-disable-line no-throw-literal
      return this;
    }
    const st = this.prepare(sql, params);
    try { st.step(); } finally { st.free(); }
    return this;
  }
  exec(sql, params) {
    const at = this._at();
    if (params != null && !Array.isArray(params)) throw new Error('exec takes its values as an array');
    const r = new Reader(withBytes((w) => { w.text(0, sql); w.values(params); }, (b) => call('exec', at, b)));
    const out = [];
    for (let n = r.u32(); n > 0; n--) {
      const columns = r.names();
      const values = new Array(r.u32());
      for (let i = 0; i < values.length; i++) values[i] = r.row(columns.length);
      out.push({ columns, values });
    }
    return out;
  }
  prepare(sql, params) {
    const r = call('prepare', this._at(), utf8(sql));
    if (!r.s) throw 'Nothing to prepare'; // eslint-disable-line no-throw-literal
    const st = new Statement(this, r);
    this.statements.add(st);
    if (params != null) st.bind(params);
    return st;
  }
  getRowsModified() { return call('changes', this._at()); }
  export() { return call('export', this._at()); }
  close() {
    if (!this.d) return;
    const { d } = this;
    this.d = null;
    for (const st of [...this.statements]) st.free(); // Rust ends them with the database
    call('close', { d });
  }

  /** `sql` once for each row of values, as one change: all of them, or an error and none. */
  runMany(sql, rows) {
    if (!rows.length) return this;
    if (!this.deep) return this.atomic(() => this.runMany(sql, rows));
    const st = this.prepare(sql);
    try {
      for (let i = 0; i < rows.length;) {
        withBytes((w) => {
          w.u32(0);
          const from = i;
          while (i < rows.length && w.n < 1 << 20) w.values(rows[i++], st.names);
          w.b.writeUInt32LE(i - from, 0);
        }, (b) => call('runMany', st._at(), b));
      }
    } finally { st.free(); }
    return this;
  }
  /** What `fn` changes, or nothing of it when it throws. May stand inside another one. */
  atomic(fn) {
    this.run('SAVEPOINT whole');
    let r;
    this.deep++;
    try { r = fn(); } catch (e) {
      // (SQLite may have undone everything already, on a full disk for example)
      try { this.run('ROLLBACK TO whole; RELEASE whole'); } catch (_) {}
      throw e;
    } finally { this.deep--; }
    this.run('RELEASE whole');
    return r;
  }
  saveTo(file) { return call('save', { ...this._at(), file }); }
  snapshot() {
    const snapshot = call('snapshot', this._at());
    return { writeTo: (file) => rust().call('write', { snapshot, file }) };
  }
}

const asBuffer = (v) => (Buffer.isBuffer(v) ? v : v instanceof Uint8Array ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : Buffer.from(v));
const utf8 = (s) => { const t = String(s); return t.isWellFormed() ? Buffer.from(t, 'utf8') : halfCharacters(t); };

/** What `await initSqlJs()` gives, in Rust; null when this build has no such library. */
const engine = () => (rust() ? { Database, native: true } : null);

// ---- one writer at a time ---------------------------------------------------------------------------------------
// A lock that the system takes back when the process ends, so none is ever left behind. Rust has it on every system.
// Without Rust, Node can ask for the same one while opening a file on macOS (O_EXLOCK) and Windows (a file open for
// one process alone); on Linux it can only see that a Rust version holds it.
const mine = globalThis[Symbol.for('akron.db.locks')] || (globalThis[Symbol.for('akron.db.locks')] = new Map()); // file -> { fd, n }
const EXCLUSIVE = { darwin: 0x20 | fs.constants.O_NONBLOCK, win32: 0x10000000 };

function lockedOnLinux(file, table = '/proc/locks') {
  try {
    const { ino } = fs.statSync(file);
    for (const line of fs.readFileSync(table, 'utf8').split('\n')) {
      const m = /FLOCK\s+\S+\s+WRITE\s+(-?\d+)\s+\w+:\w+:(\d+)\s/.exec(line);
      if (m && Number(m[2]) === ino && Number(m[1]) !== process.pid) return Number(m[1]) > 0 ? Number(m[1]) : null;
    }
  } catch (_) {}
  return undefined;
}

/** { held: true } or { held: false, by: number of the other process or null }. `none`: this place has no locks. */
function lock(file) {
  if (rust()) return call('lock', { file });
  const have = mine.get(file);
  if (have) { have.n++; return { held: true }; }
  const flag = EXCLUSIVE[process.platform];
  if (!flag) {
    const by = lockedOnLinux(file);
    return by === undefined ? { held: true, none: 'no locks in Node here' } : { held: false, by };
  }
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | flag, 0o600); } catch (e) {
    if (e.code !== 'EAGAIN' && e.code !== 'EBUSY') return { held: true, none: e.code };
    let by = null;
    try { by = Number(fs.readFileSync(file, 'utf8')) || null; } catch (_) {}
    return { held: false, by };
  }
  try { fs.ftruncateSync(fd, 0); fs.writeSync(fd, String(process.pid), 0); } catch (_) {}
  mine.set(file, { fd, n: 1 });
  return { held: true };
}
function unlock(file) {
  if (rust()) return call('unlock', { file });
  const have = mine.get(file);
  if (!have) return false;
  if (--have.n === 0) { mine.delete(file); try { fs.closeSync(have.fd); } catch (_) {} }
  return true;
}

module.exports = { engine, lock, unlock, _lockedOnLinux: lockedOnLinux, _held: () => (rust() ? call('held') : null) };
