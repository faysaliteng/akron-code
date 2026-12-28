//! SQLite (rusqlite) for the chat database and the session index. Node side: electron/native/db.js.
//!
//! It does what sql.js did for them, call by call: the whole database is in memory, and it reaches the disk only as a
//! complete new file that takes the old one's place (session-db.js writes a log of every change in between). So a file
//! is never half new, and the JavaScript version can go on with it at any time. For the same reason a database here
//! has the abilities of sql.js and no others: with FTS5, which this SQLite has and sql.js has not, `akron.db` would get
//! a table that makes every later save of the JavaScript version fail.
//!
//! Values travel as bytes, not as JSON: chats hold every kind of text, and JSON has no way to say some of it.
//!   value: 0 | 1 i64 | 2 f64 | 3 len text | 4 len blob       values: count, value …       (all numbers little endian)
//!   rows:  state (0 more, 1 done, 2 failed) | columns: count, len name … (first part only) | count of rows, value … | error

use std::collections::HashMap;
use std::ffi::{c_char, c_int, CStr};
use std::fs::{File, OpenOptions, TryLockError};
use std::io::{ErrorKind, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut, NonNull};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};

use rusqlite::config::DbConfig;
use rusqlite::{ffi, Connection, OpenFlags};
use serde_json::json;

use crate::call::{In, Op, Out, Reply};

pub const OPS: &[Op] = &[
    ("open", open), ("close", close), ("prepare", prepare), ("rows", rows), ("run", run), ("runMany", run_many), ("reset", reset),
    ("finalize", finalize), ("once", once), ("script", script), ("exec", exec), ("changes", changes), ("export", export),
    ("save", save), ("snapshot", snapshot), ("write", write), ("lock", lock), ("unlock", unlock), ("held", held),
];

// ---- what is open --------------------------------------------------------------------------------------------------

struct Db {
    conn: Connection,
    statements: HashMap<u64, NonNull<ffi::sqlite3_stmt>>,
}

// SAFETY: the statements belong to `conn`, which is `Send`; both are only reached through the `Mutex` around `Db`.
unsafe impl Send for Db {}

impl Drop for Db {
    fn drop(&mut self) {
        for (_, st) in self.statements.drain() {
            // SAFETY: every pointer in the map came from sqlite3_prepare_v3 on `conn`, which closes after this, and a
            // finalized one is taken out of the map first.
            unsafe { ffi::sqlite3_finalize(st.as_ptr()) };
        }
    }
}

static DBS: LazyLock<Mutex<HashMap<u64, Arc<Mutex<Db>>>>> = LazyLock::new(Default::default);
/// Copies of a database on their way to the disk: taken by `snapshot`, used up by `write`.
static SNAPSHOTS: LazyLock<Mutex<HashMap<u64, Copied>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// A fault in one call must not lock everybody else out of the chats: SQLite's own state is whole after every call.
fn get<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn next() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn with<T>(i: &In, f: impl FnOnce(&mut Db) -> Result<T, String>) -> Result<T, String> {
    let db = get(&DBS).get(&i.u64("d")?).cloned().ok_or("Database closed")?;
    let mut db = get(&db);
    f(&mut db)
}

impl Db {
    fn raw(&self) -> *mut ffi::sqlite3 {
        // SAFETY: only used while `self` is borrowed, and never closed through this pointer.
        unsafe { self.conn.handle() }
    }

    fn statement(&self, i: &In) -> Result<Stmt<'_>, String> {
        let raw = *self.statements.get(&i.u64("s")?).ok_or("Statement closed")?;
        Ok(Stmt { raw, db: self })
    }

    /// The error of the call just made, as electron/native/db.js takes it apart: `sqlite:<code>:<text>`.
    fn error(&self, rc: c_int) -> String {
        // SAFETY: an open connection; the text is copied before anything else is called on it.
        let (code, text) = unsafe { (ffi::sqlite3_extended_errcode(self.raw()), CStr::from_ptr(ffi::sqlite3_errmsg(self.raw())).to_string_lossy().into_owned()) };
        format!("sqlite:{}:{text}", if code & 0xff == rc & 0xff { code } else { rc })
    }

    /// Prepares the first statement of `sql`. Gives it (None for a blank or a comment) and the length of what it used.
    fn compile(&self, sql: &[u8]) -> Result<(Option<NonNull<ffi::sqlite3_stmt>>, usize), String> {
        let len = c_int::try_from(sql.len()).map_err(|_| format!("sqlite:{}:string or blob too big", ffi::SQLITE_TOOBIG))?;
        let (mut st, mut tail) = (null_mut(), null());
        // SAFETY: `sql` is `len` readable bytes for the length of the call; `tail` points into it or to its end.
        let rc = unsafe { ffi::sqlite3_prepare_v3(self.raw(), sql.as_ptr().cast::<c_char>(), len, 0, &mut st, &mut tail) };
        if rc != ffi::SQLITE_OK {
            return Err(self.error(rc));
        }
        let used = if tail.is_null() { sql.len() } else { (tail as usize).saturating_sub(sql.as_ptr() as usize).min(sql.len()) };
        Ok((NonNull::new(st), used))
    }

    /// Runs `each` on every statement of `sql` in turn, and finalizes it whatever happens.
    fn each(&self, sql: &[u8], mut each: impl FnMut(&Stmt) -> Result<(), String>) -> Result<(), String> {
        let mut rest = up_to_nul(sql);
        while !rest.is_empty() {
            let (st, used) = self.compile(rest)?;
            if let Some(raw) = st {
                let done = each(&Stmt { raw, db: self });
                // SAFETY: made a few lines above and not kept anywhere.
                unsafe { ffi::sqlite3_finalize(raw.as_ptr()) };
                done?;
            } else if used == 0 {
                break;
            }
            rest = &rest[used..];
        }
        Ok(())
    }

    /// The bytes of the database as a file has them, without a copy.
    fn image(&mut self) -> Result<&[u8], String> {
        // In a transaction some pages are not in the image yet.
        if !self.conn.is_autocommit() {
            return Err(format!("sqlite:{}:Unable to export: SQLite is busy or locked. Finish active write transactions before exporting.", ffi::SQLITE_BUSY));
        }
        let mut len = 0i64;
        // SAFETY: `database()` made "main" a database in one piece of memory, for which NOCOPY gives that memory and
        // its length. It moves or changes only when SQLite writes, and nobody can while `self` is borrowed mutably.
        unsafe {
            let p = ffi::sqlite3_serialize(self.raw(), c"main".as_ptr(), &mut len, ffi::SQLITE_SERIALIZE_NOCOPY);
            if p.is_null() || len < 0 {
                return Err("the database is not in memory any more".into());
            }
            Ok(std::slice::from_raw_parts(p, len as usize))
        }
    }
}

/// C strings end at a zero, and so did the SQL that sql.js was given.
fn up_to_nul(sql: &[u8]) -> &[u8] {
    &sql[..sql.iter().position(|b| *b == 0).unwrap_or(sql.len())]
}

// ---- one statement -------------------------------------------------------------------------------------------------

/// A statement that is alive for as long as `db` is borrowed.
struct Stmt<'a> {
    raw: NonNull<ffi::sqlite3_stmt>,
    db: &'a Db,
}

// SAFETY, for every `unsafe` in here: `raw` is a statement of `db` that has not been finalized (it is in the map, or
// `each` holds it), the caller holds the lock on `db`, and column pointers are copied before the next call on `raw`.
impl Stmt<'_> {
    /// Back to the start, without its values.
    fn reset(&self) {
        unsafe {
            ffi::sqlite3_reset(self.raw.as_ptr()); // repeats the error of the last step, which was already reported
            ffi::sqlite3_clear_bindings(self.raw.as_ptr());
        }
    }

    fn bind(&self, values: &mut Frame) -> Result<(), String> {
        let st = self.raw.as_ptr();
        for at in 1..=values.u32()? as c_int {
            let rc = match values.u8()? {
                0 => unsafe { ffi::sqlite3_bind_null(st, at) },
                1 => unsafe { ffi::sqlite3_bind_int64(st, at, i64::from_le_bytes(values.eight()?)) },
                2 => unsafe { ffi::sqlite3_bind_double(st, at, f64::from_le_bytes(values.eight()?)) },
                tag @ (3 | 4) => {
                    let len = values.u32()? as usize;
                    let b = values.take(len)?;
                    // SQLITE_TRANSIENT: SQLite takes its own copy now, so the bytes may go when this call ends.
                    unsafe {
                        if tag == 3 {
                            ffi::sqlite3_bind_text64(st, at, b.as_ptr().cast::<c_char>(), len as u64, ffi::SQLITE_TRANSIENT(), ffi::SQLITE_UTF8 as u8)
                        } else if len == 0 {
                            ffi::sqlite3_bind_zeroblob(st, at, 0)
                        } else {
                            ffi::sqlite3_bind_blob64(st, at, b.as_ptr().cast(), len as u64, ffi::SQLITE_TRANSIENT())
                        }
                    }
                }
                tag => return Err(format!("a value of an unknown kind ({tag})")),
            };
            if rc != ffi::SQLITE_OK {
                return Err(self.db.error(rc));
            }
        }
        Ok(())
    }

    /// True for a row, false at the end.
    fn step(&self) -> Result<bool, String> {
        match unsafe { ffi::sqlite3_step(self.raw.as_ptr()) } {
            ffi::SQLITE_ROW => Ok(true),
            ffi::SQLITE_DONE => Ok(false),
            rc => Err(self.db.error(rc)),
        }
    }

    /// Values in, one step, back to the start: what `run` does in sql.js.
    fn run(&self, values: &mut Frame) -> Result<(), String> {
        self.reset();
        let done = self.bind(values).and_then(|()| self.step());
        self.reset();
        done.map(|_| ())
    }

    fn columns(&self) -> c_int {
        unsafe { ffi::sqlite3_column_count(self.raw.as_ptr()) }
    }

    fn put_names(&self, out: &mut Vec<u8>) {
        let n = self.columns();
        out.extend((n as u32).to_le_bytes());
        for c in 0..n {
            let name = unsafe { ffi::sqlite3_column_name(self.raw.as_ptr(), c) };
            put_bytes(out, if name.is_null() { b"" } else { unsafe { CStr::from_ptr(name) }.to_bytes() });
        }
    }

    fn put_row(&self, out: &mut Vec<u8>) {
        let st = self.raw.as_ptr();
        for c in 0..self.columns() {
            unsafe {
                match ffi::sqlite3_column_type(st, c) {
                    ffi::SQLITE_INTEGER => {
                        out.push(1);
                        out.extend(ffi::sqlite3_column_int64(st, c).to_le_bytes());
                    }
                    ffi::SQLITE_FLOAT => {
                        out.push(2);
                        out.extend(ffi::sqlite3_column_double(st, c).to_le_bytes());
                    }
                    kind @ (ffi::SQLITE_TEXT | ffi::SQLITE_BLOB) => {
                        let text = kind == ffi::SQLITE_TEXT;
                        out.push(if text { 3 } else { 4 });
                        // The pointer first, then the length: the order SQLite asks for.
                        let p = if text { ffi::sqlite3_column_text(st, c) } else { ffi::sqlite3_column_blob(st, c).cast() };
                        let len = ffi::sqlite3_column_bytes(st, c) as usize;
                        put_bytes(out, if p.is_null() { b"" } else { std::slice::from_raw_parts(p, len) });
                    }
                    _ => out.push(0),
                }
            }
        }
    }
}

fn put_bytes(out: &mut Vec<u8>, b: &[u8]) {
    out.extend((b.len() as u32).to_le_bytes()); // SQLite's own limit is far below 4 GB
    out.extend(b);
}

/// Reads what electron/native/db.js wrote.
struct Frame<'a>(&'a [u8]);

impl<'a> Frame<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let (a, b) = self.0.split_at_checked(n).ok_or("the values of a call end too early")?;
        self.0 = b;
        Ok(a)
    }
    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn u32(&mut self) -> Result<u32, String> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn eight(&mut self) -> Result<[u8; 8], String> {
        let mut x = [0; 8];
        x.copy_from_slice(self.take(8)?);
        Ok(x)
    }
    fn text(&mut self) -> Result<&'a [u8], String> {
        let n = self.u32()? as usize;
        self.take(n)
    }
}

// ---- operations on a database --------------------------------------------------------------------------------------

/// The largest piece of memory SQLite gives out; its database in memory is one piece. (sql.js ended here too: Node
/// reads no file of more than 2 GB at once.)
const LARGEST: u64 = 0x7fff_f000;

/// `{ file }`, or the bytes of a database, or neither for a new one. A file that is not there is a new one.
fn open(i: &In, _: &Out) -> Reply {
    let mut found = None;
    if let Some(file) = i.opt_str("file") {
        match File::open(file) {
            Ok(f) => found = Some(f),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{e}, open '{file}'")),
        }
    }
    let existed = found.is_some();
    let conn = match found {
        Some(f) => {
            let len = f.metadata().map_err(|e| e.to_string())?.len();
            database(f, len)?
        }
        None => database(i.bytes.as_slice(), i.bytes.len() as u64)?,
    };
    let id = next();
    get(&DBS).insert(id, Arc::new(Mutex::new(Db { conn, statements: HashMap::new() })));
    Ok(json!({ "d": id, "existed": existed }).into())
}

fn database(mut from: impl Read, len: u64) -> Result<Connection, String> {
    if len > LARGEST {
        return Err(format!("the database has {len} bytes; {LARGEST} is the most that can be opened"));
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_in_memory_with_flags(flags).map_err(|e| e.to_string())?;
    let room = len.max(1);
    // SAFETY: sqlite3_malloc64 gives `room` bytes or null, and they are zero before anybody sees them. From
    // sqlite3_deserialize on they are SQLite's, which frees them with the connection or on failure (FREEONCLOSE);
    // until then every way out frees them here. `image` is not used after that call.
    unsafe {
        let p = ffi::sqlite3_malloc64(room).cast::<u8>();
        if p.is_null() {
            return Err("out of memory".into());
        }
        std::ptr::write_bytes(p, 0, room as usize);
        let image = std::slice::from_raw_parts_mut(p, len as usize);
        if let Err(e) = from.read_exact(image) {
            ffi::sqlite3_free(p.cast());
            return Err(format!("could not read the database: {e}"));
        }
        // A program that switched the file to write-ahead logging: this memory has none, and the two bytes are all
        // there is to it (sql.js writes them back as 1, too).
        if len > 19 && image[18] == 2 && image[19] == 2 {
            image[18] = 1;
            image[19] = 1;
        }
        let how = ffi::SQLITE_DESERIALIZE_FREEONCLOSE | ffi::SQLITE_DESERIALIZE_RESIZEABLE;
        let rc = ffi::sqlite3_deserialize(conn.handle(), c"main".as_ptr(), p, len as i64, room as i64, how);
        if rc != ffi::SQLITE_OK {
            return Err(format!("sqlite:{rc}:the database could not be opened in memory"));
        }
    }
    // As sql.js is built: no foreign keys unless asked for, and only its kinds of virtual tables.
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, false).map_err(|e| e.to_string())?;
    let mut keep = [c"fts3".as_ptr(), c"fts4".as_ptr(), c"fts4aux".as_ptr(), c"fts3tokenize".as_ptr(), null()];
    let mut most = LARGEST as i64; // the default is 1 GB
    // SAFETY: an open connection; the list ends with a null, and both outlive the calls.
    unsafe {
        ffi::sqlite3_drop_modules(conn.handle(), keep.as_mut_ptr());
        ffi::sqlite3_file_control(conn.handle(), c"main".as_ptr(), ffi::SQLITE_FCNTL_SIZE_LIMIT, (&raw mut most).cast());
    }
    // Sorting many rows must not put chats into the system's temp folder. (A damaged file fails at its first use, as in
    // sql.js, not here.)
    let _ = conn.execute_batch("PRAGMA temp_store = MEMORY");
    Ok(conn)
}

fn close(i: &In, _: &Out) -> Reply {
    Ok(json!(get(&DBS).remove(&i.u64("d")?).is_some()).into())
}

/// Bytes: the SQL. Gives the statement's number `s` (null for a blank), the names of its values and of its columns.
fn prepare(i: &In, _: &Out) -> Reply {
    with(i, |db| {
        let (Some(raw), _) = db.compile(up_to_nul(&i.bytes))? else { return Ok(json!({ "s": null }).into()) };
        let st = raw.as_ptr();
        // SAFETY: just made; SQLite gives a name or null, and the names are copied at once.
        let (names, columns): (Vec<_>, Vec<_>) = unsafe {
            let text = |p: *const c_char| (!p.is_null()).then(|| CStr::from_ptr(p).to_string_lossy().into_owned());
            (
                (1..=ffi::sqlite3_bind_parameter_count(st)).map(|n| text(ffi::sqlite3_bind_parameter_name(st, n))).collect(),
                (0..ffi::sqlite3_column_count(st)).map(|n| text(ffi::sqlite3_column_name(st, n))).collect(),
            )
        };
        let id = next();
        db.statements.insert(id, raw);
        Ok(json!({ "s": id, "names": names, "columns": columns }).into())
    })
}

const ROWS: u32 = 1024;
const BYTES: usize = 256 * 1024;

/// The next rows of a statement: at most `ROWS`, or about `BYTES`. Without `more` it starts again with the values in the
/// bytes. An error after some rows comes behind them, so that it reaches the caller at the same row as in sql.js.
fn rows(i: &In, _: &Out) -> Reply {
    with(i, |db| {
        let st = db.statement(i)?;
        let start = !i.flag("more");
        if start {
            st.reset();
            st.bind(&mut Frame(&i.bytes))?;
        }
        let mut out = vec![0u8];
        let (mut n, mut count_at) = (0u32, 0);
        loop {
            let step = st.step();
            if n == 0 {
                if step.is_ok() && start {
                    st.put_names(&mut out); // after the first step: SQLite may have read a changed table anew for it
                }
                count_at = out.len();
                out.extend([0; 4]);
            }
            match step {
                Ok(true) => {
                    st.put_row(&mut out);
                    n += 1;
                    if n < ROWS && out.len() < BYTES {
                        continue;
                    }
                }
                Ok(false) => {
                    st.reset();
                    out[0] = 1;
                }
                Err(e) => {
                    st.reset();
                    if n == 0 {
                        return Err(e);
                    }
                    out[0] = 2;
                    put_bytes(&mut out, e.as_bytes());
                }
            }
            out[count_at..count_at + 4].copy_from_slice(&n.to_le_bytes());
            return Ok(out.into());
        }
    })
}

fn run(i: &In, _: &Out) -> Reply {
    with(i, |db| db.statement(i)?.run(&mut Frame(&i.bytes)).map(|()| json!(true).into()))
}

/// Bytes: a count, then that many times the values of one run. Stops at the first error; the caller has a transaction.
fn run_many(i: &In, _: &Out) -> Reply {
    with(i, |db| {
        let st = db.statement(i)?;
        let mut all = Frame(&i.bytes);
        for _ in 0..all.u32()? {
            st.run(&mut all)?;
        }
        Ok(json!(true).into())
    })
}

fn reset(i: &In, _: &Out) -> Reply {
    with(i, |db| db.statement(i).map(|st| st.reset())).map(|()| json!(true).into())
}

fn finalize(i: &In, _: &Out) -> Reply {
    let id = i.u64("s")?;
    with(i, |db| {
        let st = db.statements.remove(&id);
        // SAFETY: a statement of this database, and nobody can find it any more.
        Ok(json!(st.is_some_and(|st| unsafe { ffi::sqlite3_finalize(st.as_ptr()) == ffi::SQLITE_OK })).into())
    })
}

/// Bytes: the SQL with its length, then the values. The first statement, one step.
fn once(i: &In, _: &Out) -> Reply {
    with(i, |db| {
        let mut f = Frame(&i.bytes);
        let (Some(raw), _) = db.compile(up_to_nul(f.text()?))? else { return Ok(json!(false).into()) };
        let done = Stmt { raw, db }.run(&mut f);
        // SAFETY: made two lines above and not kept anywhere.
        unsafe { ffi::sqlite3_finalize(raw.as_ptr()) };
        done.map(|()| json!(true).into())
    })
}

/// Bytes: any number of statements, whose rows nobody wants.
fn script(i: &In, _: &Out) -> Reply {
    with(i, |db| {
        db.each(&i.bytes, |st| {
            while st.step()? {}
            Ok(())
        })?;
        Ok(json!(true).into())
    })
}

/// Bytes: SQL with its length, and values for each statement in it. Gives a count, then columns and rows of every
/// statement that has rows.
fn exec(i: &In, _: &Out) -> Reply {
    with(i, |db| {
        let mut f = Frame(&i.bytes);
        let sql = f.text()?;
        let mut out = vec![0; 4];
        let mut results = 0u32;
        db.each(sql, |st| {
            st.bind(&mut Frame(f.0))?;
            let (mut n, mut count_at) = (0u32, 0);
            while st.step()? {
                if n == 0 {
                    results += 1;
                    st.put_names(&mut out);
                    count_at = out.len();
                    out.extend([0; 4]);
                }
                st.put_row(&mut out);
                n += 1;
            }
            if n > 0 {
                out[count_at..count_at + 4].copy_from_slice(&n.to_le_bytes());
            }
            Ok(())
        })?;
        out[..4].copy_from_slice(&results.to_le_bytes());
        Ok(out.into())
    })
}

fn changes(i: &In, _: &Out) -> Reply {
    with(i, |db| Ok(json!(db.conn.changes()).into()))
}

// ---- to the disk ---------------------------------------------------------------------------------------------------

fn export(i: &In, _: &Out) -> Reply {
    with(i, |db| Ok(db.image()?.to_vec().into()))
}

/// Writes the database into `file` and waits until the disk has it. The caller then puts it in the old one's place.
fn save(i: &In, _: &Out) -> Reply {
    with(i, |db| {
        let image = db.image()?;
        to_disk(Path::new(i.str("file")?), image)?;
        Ok(json!(image.len()).into())
    })
}

/// The bytes of a snapshot. macOS keeps a freed block of this size for the program's next need: a second copy of the
/// whole history, for ever, after the first save in the background. So there the copy gets memory of its own from the
/// system, which has it back at once. Elsewhere the ordinary allocator does that by itself.
enum Copied {
    Plain(Vec<u8>),
    #[cfg(target_os = "macos")]
    Own(NonNull<u8>, usize),
}

#[cfg(target_os = "macos")]
extern "C" {
    fn mmap(at: *mut std::ffi::c_void, len: usize, protection: c_int, flags: c_int, fd: c_int, offset: i64) -> *mut std::ffi::c_void;
    fn munmap(at: *mut std::ffi::c_void, len: usize) -> c_int;
}

impl Copied {
    fn of(data: &[u8]) -> Self {
        #[cfg(target_os = "macos")]
        if data.len() >= 1 << 20 {
            // SAFETY: new memory for reading and writing (1 | 2), private and of no file (2 | 0x1000), as long as `data`.
            // -1 means that there is none; everything else is ours until `drop`, and does not overlap `data`.
            unsafe {
                let p = mmap(null_mut(), data.len(), 1 | 2, 2 | 0x1000, -1, 0);
                if p as isize != -1 {
                    if let Some(p) = NonNull::new(p.cast::<u8>()) {
                        std::ptr::copy_nonoverlapping(data.as_ptr(), p.as_ptr(), data.len());
                        return Self::Own(p, data.len());
                    }
                }
            }
        }
        Self::Plain(data.to_vec())
    }
}

impl std::ops::Deref for Copied {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        match self {
            Self::Plain(v) => v,
            // SAFETY: `of` filled exactly these bytes, and nobody changes them.
            #[cfg(target_os = "macos")]
            Self::Own(p, len) => unsafe { std::slice::from_raw_parts(p.as_ptr(), *len) },
        }
    }
}

#[cfg(target_os = "macos")]
impl Drop for Copied {
    fn drop(&mut self) {
        if let Self::Own(p, len) = self {
            // SAFETY: from `mmap` with this length, and given back once.
            unsafe { munmap(p.as_ptr().cast(), *len) };
        }
    }
}

// SAFETY: it alone has its memory, which any thread may read and give back.
#[cfg(target_os = "macos")]
unsafe impl Send for Copied {}

/// A copy of the database as it is now, for `write` on another thread while this one goes on changing it.
fn snapshot(i: &In, _: &Out) -> Reply {
    let copy = with(i, |db| Ok(Copied::of(db.image()?)))?;
    let id = next();
    get(&SNAPSHOTS).insert(id, copy);
    Ok(json!(id).into())
}

fn write(i: &In, _: &Out) -> Reply {
    let copy = get(&SNAPSHOTS).remove(&i.u64("snapshot")?).ok_or("no such copy")?;
    to_disk(Path::new(i.str("file")?), &copy)?;
    Ok(json!(copy.len()).into())
}

#[cfg_attr(not(unix), allow(unused_mut))]
fn owner_only() -> OpenOptions {
    let mut o = OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    o
}

fn to_disk(file: &Path, data: &[u8]) -> Result<(), String> {
    let told = |e: std::io::Error| format!("{}{e}, write '{}'", if is_full(&e) { "ENOSPC: " } else { "" }, file.display());
    let mut f = owner_only().write(true).create(true).truncate(true).open(file).map_err(told)?;
    f.write_all(data).map_err(told)?;
    // Some network drives cannot do this and say so; that never stopped a save. A disk that is full or broken does: the
    // log is emptied next, and the chats would be nowhere.
    match f.sync_all() {
        Err(e) if is_full(&e) || is_broken(&e) => Err(told(e)),
        _ => Ok(()),
    }
}

fn is_full(e: &std::io::Error) -> bool {
    matches!(e.kind(), ErrorKind::StorageFull | ErrorKind::QuotaExceeded | ErrorKind::FileTooLarge)
}

fn is_broken(e: &std::io::Error) -> bool {
    // EIO, and on Windows ERROR_CRC and ERROR_IO_DEVICE
    e.raw_os_error().is_some_and(|c| if cfg!(windows) { c == 23 || c == 1117 } else { c == 5 })
}

// ---- one writer at a time ------------------------------------------------------------------------------------------

/// Files this process holds, and how many ask for each. The system lets go of them when the process ends, however it
/// ends, so a lock is never left behind.
static LOCKS: LazyLock<Mutex<HashMap<PathBuf, (File, usize)>>> = LazyLock::new(Default::default);

#[cfg(not(windows))]
fn try_lock(f: &File) -> Result<(), TryLockError> {
    f.try_lock()
}

/// What is locked on Windows cannot be read by others either. So only one byte is, far behind the end, and the number of
/// the process in front of it stays readable. A lock on the whole file, as `File::try_lock` takes it, still meets this one.
#[cfg(windows)]
fn try_lock(f: &File) -> Result<(), TryLockError> {
    use std::ffi::c_void;
    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        event: *mut c_void,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LockFileEx(file: *mut c_void, flags: u32, reserved: u32, low: u32, high: u32, at: *mut Overlapped) -> i32;
    }
    const AT_ONCE: u32 = 1; // LOCKFILE_FAIL_IMMEDIATELY
    const ALONE: u32 = 2; // LOCKFILE_EXCLUSIVE_LOCK
    let mut at = Overlapped { internal: 0, internal_high: 0, offset: 0, offset_high: 0x4000_0000, event: null_mut() };
    // SAFETY: the handle is open as long as `f` lives, and `at` outlives the call, which does not wait.
    if unsafe { LockFileEx(std::os::windows::io::AsRawHandle::as_raw_handle(f), AT_ONCE | ALONE, 0, 1, 0, &mut at) } != 0 {
        return Ok(());
    }
    let e = std::io::Error::last_os_error();
    Err(if matches!(e.raw_os_error(), Some(33 | 997)) { TryLockError::WouldBlock } else { TryLockError::Error(e) }) // ERROR_LOCK_VIOLATION, ERROR_IO_PENDING
}

/// `{ held: true }`, or `{ held: false, by }` with the number of the process that has it, if it can be read.
/// `{ held: true, none: reason }` on a drive that has no locks: there it stays as it was before.
fn lock(i: &In, _: &Out) -> Reply {
    let file = PathBuf::from(i.str("file")?);
    let mut locks = get(&LOCKS);
    if let Some((_, n)) = locks.get_mut(&file) {
        *n += 1;
        return Ok(json!({ "held": true }).into());
    }
    let mut f = match owner_only().read(true).write(true).create(true).truncate(false).open(&file) {
        Ok(f) => f,
        // Windows: the JavaScript side has it open for itself alone (ERROR_SHARING_VIOLATION).
        Err(e) if cfg!(windows) && e.raw_os_error() == Some(32) => return Ok(json!({ "held": false, "by": null }).into()),
        Err(e) => return Ok(json!({ "held": true, "none": e.to_string() }).into()),
    };
    match try_lock(&f) {
        Ok(()) => {
            // Only for the message in the other process; the lock itself does not depend on it.
            let _ = f.set_len(0).and_then(|()| f.write_all(std::process::id().to_string().as_bytes()));
            locks.insert(file, (f, 1));
            Ok(json!({ "held": true }).into())
        }
        Err(TryLockError::WouldBlock) => {
            let mut by = String::new();
            let _ = f.rewind().and_then(|()| f.take(20).read_to_string(&mut by).map(|_| ()));
            Ok(json!({ "held": false, "by": by.trim().parse::<u32>().ok() }).into())
        }
        Err(TryLockError::Error(e)) => Ok(json!({ "held": true, "none": e.to_string() }).into()),
    }
}

fn unlock(i: &In, _: &Out) -> Reply {
    let file = PathBuf::from(i.str("file")?);
    let mut locks = get(&LOCKS);
    let last = match locks.get_mut(&file) {
        Some((_, n)) => {
            *n -= 1;
            *n == 0
        }
        None => return Ok(json!(false).into()),
    };
    if last {
        let _was = locks.remove(&file); // closing the file gives the lock back,
        #[cfg(unix)]
        if let Some((f, _)) = &_was {
            let _ = f.unlock(); // on Unix only when no child that is just being started has it too
        }
    }
    Ok(json!(true).into())
}

/// What is open, for the tests that look for things left behind.
fn held(_: &In, _: &Out) -> Reply {
    let dbs: Vec<_> = get(&DBS).values().cloned().collect();
    let statements: usize = dbs.iter().map(|d| get(d).statements.len()).sum();
    Ok(json!({ "databases": dbs.len(), "statements": statements, "snapshots": get(&SNAPSHOTS).len(), "locks": get(&LOCKS).len() }).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call::call;
    use serde_json::Value;

    fn op(name: &str, args: Value, bytes: Vec<u8>) -> Reply {
        call("db", name, In { args, bytes }, Arc::new(|_, _, _, _| {}))
    }
    fn new() -> u64 {
        op("open", json!({}), vec![]).unwrap().value["d"].as_u64().unwrap()
    }
    fn sql(text: &str, values: &[&str]) -> Vec<u8> {
        let mut b = vec![];
        put_bytes(&mut b, text.as_bytes());
        b.extend((values.len() as u32).to_le_bytes());
        for v in values {
            b.push(3);
            put_bytes(&mut b, v.as_bytes());
        }
        b
    }
    #[test]
    fn a_copy_holds_the_same_bytes_small_and_large() {
        for len in [0, 1, (1 << 20) - 1, 1 << 20, (3 << 20) + 5] {
            let data: Vec<u8> = (0..len).map(|i: usize| (i * 7 + i / 255) as u8).collect();
            let copy = Copied::of(&data);
            assert!(*copy == *data, "{len}");
            assert!(std::thread::spawn(move || copy.len()).join().unwrap() == len);
        }
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("akron-db-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn has_the_abilities_of_sql_js_and_no_others() {
        let d = new();
        for kind in ["fts5(a)", "rtree(a, b, c)", "geopoly(a)"] {
            let e = op("script", json!({ "d": d }), format!("CREATE VIRTUAL TABLE t USING {kind}").into()).unwrap_err();
            assert!(e.contains("no such module"), "{e}");
        }
        op("script", json!({ "d": d }), "CREATE VIRTUAL TABLE t USING fts4(a)".into()).unwrap();
        let keys = op("exec", json!({ "d": d }), sql("PRAGMA foreign_keys", &[])).unwrap().bytes.unwrap();
        assert_eq!(keys[keys.len() - 8..], 0i64.to_le_bytes());
        op("close", json!({ "d": d }), vec![]).unwrap();
        assert_eq!(op("script", json!({ "d": d }), vec![]).unwrap_err(), "Database closed");
    }

    #[test]
    fn an_exported_database_opens_again_also_with_the_mark_of_write_ahead_logging() {
        let d = new();
        op("script", json!({ "d": d }), "CREATE TABLE t(a); INSERT INTO t VALUES ('x')".into()).unwrap();
        let mut file = op("export", json!({ "d": d }), vec![]).unwrap().bytes.unwrap();
        assert_eq!((&file[..15], file[18], file[19]), (&b"SQLite format 3"[..], 1, 1));
        file[18] = 2;
        file[19] = 2;
        let again = op("open", json!({}), file).unwrap().value["d"].as_u64().unwrap();
        op("once", json!({ "d": again }), sql("INSERT INTO t VALUES (?)", &["y"])).unwrap();
        op("script", json!({ "d": again }), "BEGIN; INSERT INTO t VALUES (1)".into()).unwrap();
        assert!(op("export", json!({ "d": again }), vec![]).unwrap_err().contains("Unable to export"));
        for d in [d, again] {
            op("close", json!({ "d": d }), vec![]).unwrap();
        }
    }

    #[test]
    fn a_broken_call_is_an_error_and_the_database_goes_on() {
        let d = new();
        op("script", json!({ "d": d }), "CREATE TABLE t(a UNIQUE)".into()).unwrap();
        for bytes in [vec![], vec![9], vec![255; 12], sql("INSERT INTO t VALUES (?)", &["a"])[..30].to_vec()] {
            assert!(op("once", json!({ "d": d }), bytes).is_err());
        }
        op("once", json!({ "d": d }), sql("INSERT INTO t VALUES (?)", &["a"])).unwrap();
        let e = op("once", json!({ "d": d }), sql("INSERT INTO t VALUES (?)", &["a"])).unwrap_err();
        assert_eq!(e, "sqlite:2067:UNIQUE constraint failed: t.a");
        assert_eq!(op("once", json!({ "d": d }), sql("SELECT 1", &["a"])).unwrap_err(), "sqlite:25:column index out of range");
        op("close", json!({ "d": d }), vec![]).unwrap();
    }

    #[test]
    fn a_disk_that_takes_nothing_is_an_error() {
        let d = dir("full");
        assert!(to_disk(&d, b"x").is_err()); // a folder
        #[cfg(target_os = "linux")]
        assert!(to_disk(Path::new("/dev/full"), &[1; 100_000]).unwrap_err().starts_with("ENOSPC: "));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_lock_is_given_back_although_a_program_that_is_just_starting_still_has_the_file() {
        let d = dir("lock-child");
        let file = d.join("x.lock");
        let args = json!({ "file": file.to_str().unwrap() });
        op("lock", args.clone(), vec![]).unwrap();
        let childs = get(&LOCKS).get(&file).unwrap().0.try_clone().unwrap(); // what a child holds between fork and exec
        op("unlock", args, vec![]).unwrap();
        OpenOptions::new().read(true).write(true).open(&file).unwrap().try_lock().unwrap();
        drop(childs);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_lock_is_shared_in_this_process_and_given_back() {
        let d = dir("lock");
        let file = d.join("x.lock");
        let args = json!({ "file": file.to_str().unwrap() });
        for _ in 0..2 {
            assert_eq!(op("lock", args.clone(), vec![]).unwrap().value, json!({ "held": true }));
        }
        let other = || OpenOptions::new().read(true).write(true).open(&file).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), std::process::id().to_string(), "others can read who has it");
        assert_eq!(op("unlock", args.clone(), vec![]).unwrap().value, true);
        assert!(matches!(other().try_lock(), Err(TryLockError::WouldBlock)));
        assert_eq!(op("unlock", args.clone(), vec![]).unwrap().value, true);
        assert_eq!(op("unlock", args.clone(), vec![]).unwrap().value, false);
        let theirs = other();
        theirs.try_lock().unwrap();
        assert_eq!(op("lock", args, vec![]).unwrap().value["held"], false);
        drop(theirs);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
