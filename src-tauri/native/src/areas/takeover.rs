//! What the Electron version left in files that only Chromium writes: the page's localStorage, where the interface keeps
//! its settings, and the cookies of the browser pane, with which somebody is signed in there. The files are copied first and the copy is read; the Electron version can go on with its own.
//! Node side: electron/native/takeover.js.

use std::fs;
use std::path::{Path, PathBuf};

use rusty_leveldb::{LdbIterator, Options, DB};
use serde_json::{json, Value};

use crate::call::{In, Op, Out, Reply};
use crate::seal::{self, Who};

pub const OPS: &[Op] = &[("localStorage", local_storage), ("cookies", cookies)];

/// A folder of our own that goes away with the value.
struct Copy(PathBuf);
impl Drop for Copy {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// `wanted`: the files of the folder that are copied.
fn copy(from: &Path, wanted: impl Fn(&str) -> bool) -> Result<Copy, String> {
    let say = |p: &Path, e: std::io::Error| format!("{}: {e}", p.display());
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let to = std::env::temp_dir().join(format!("akron-takeover-{}-{now}", std::process::id()));
    #[allow(unused_mut)]
    let mut make = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut make, 0o700);
    make.create(&to).map_err(|e| say(&to, e))?;
    let copy = Copy(to);
    for f in fs::read_dir(from).map_err(|e| say(from, e))? {
        let f = f.map_err(|e| say(from, e))?;
        if f.file_type().is_ok_and(|t| t.is_file()) && f.file_name().to_str().is_some_and(&wanted) {
            fs::copy(f.path(), copy.0.join(f.file_name())).map_err(|e| say(&f.path(), e))?;
        }
    }
    Ok(copy)
}

/// Chromium writes a mark before every text: 0 = UTF-16, 1 = one byte for each character.
fn text(b: &[u8]) -> Option<String> {
    match b.split_first()? {
        (0, b) => Some(String::from_utf16_lossy(&b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>())),
        (1, b) => Some(b.iter().map(|c| *c as char).collect()),
        _ => None,
    }
}

/// `{ dir, origin }` -> `{ items: [[key, value], …] }`, the small ones first.
fn local_storage(i: &In, _: &Out) -> Reply {
    let dir = Path::new(i.str("dir")?);
    let prefix = format!("_{}\0", i.opt_str("origin").unwrap_or("file://")).into_bytes();
    if !dir.join("CURRENT").is_file() {
        return Ok(json!({ "items": [] }).into());
    }
    let copy = copy(dir, |n| !["LOCK", "LOG", "LOG.old"].contains(&n))?; // LOCK is Chromium's; LOG is only a diary
    let mut o = Options::default();
    o.create_if_missing = false;
    let fault = |e: rusty_leveldb::Status| format!("{}: {e}", dir.display());
    let mut db = DB::open(&copy.0, o).map_err(fault)?;
    let mut it = db.new_iter().map_err(fault)?;
    let mut items: Vec<(String, String)> = Vec::new();
    it.seek(&prefix);
    while let Some((k, v)) = it.current() {
        let Some(key) = k.strip_prefix(prefix.as_slice()) else { break };
        if let (Some(k), Some(v)) = (text(key), text(&v)) {
            items.push((k, v));
        }
        if !it.advance() {
            break;
        }
    }
    items.sort_by_key(|(k, v)| k.len() + v.len());
    Ok(json!({ "items": items.into_iter().map(|(k, v)| json!([k, v])).collect::<Vec<Value>>() }).into())
}

/// Chromium counts microseconds from the year 1601.
const EPOCH: i64 = 11_644_473_600;
/// Since this version of its table a value has the SHA-256 of its site before it.
const WITH_SITE: i64 = 24;

/// `{ dir: the folder of the store, name, data, mock: whose key }` -> `{ cookies, failed }`, `null` without such a file.
/// Left out: what has run out, what ended with the old version (no date), and what belonged to a site inside another one.
fn cookies(i: &In, _: &Out) -> Reply {
    let store = Path::new(i.str("dir")?);
    let Some(dir) = [store.join("Network"), store.to_path_buf()].into_iter().find(|d| d.join("Cookies").is_file()) else { return Ok(Value::Null.into()) };
    let who = Who { name: i.str("name")?.into(), dir: PathBuf::from(i.str("data")?), mock: i.flag("mock") };
    let copy = copy(&dir, |n| ["Cookies", "Cookies-journal", "Cookies-wal"].contains(&n))?;
    let fault = |e: rusqlite::Error| format!("{}: {e}", dir.display());
    let db = rusqlite::Connection::open(copy.0.join("Cookies")).map_err(fault)?;
    let version: i64 = db.query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'version'", [], |r| r.get(0)).map_err(fault)?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let mut ask = db
        .prepare("SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies WHERE is_persistent = 1 AND top_frame_site_key = '' ORDER BY creation_utc")
        .map_err(fault)?;
    let (mut good, mut failed) = (Vec::new(), 0);
    let mut rows = ask.query([]).map_err(fault)?;
    while let Some(r) = rows.next().map_err(fault)? {
        let mut one = || -> rusqlite::Result<Option<Value>> {
            let (host, sealed): (String, Vec<u8>) = (r.get(0)?, r.get(3)?);
            let until = r.get::<_, i64>(5)? / 1_000_000 - EPOCH;
            if until <= now {
                return Ok(None);
            }
            let skip = if version >= WITH_SITE { 32 } else { 0 };
            let value = if sealed.is_empty() {
                r.get(2)?
            } else {
                let text = |p: &[u8]| p.get(skip..).and_then(|p| std::str::from_utf8(p).ok()).map(String::from);
                match seal::open_cookie(&who, &sealed, |p| text(p).is_some()).ok().and_then(|p| text(&p)) {
                    Some(v) => v,
                    None => {
                        failed += 1;
                        return Ok(None);
                    }
                }
            };
            let same = match r.get::<_, i64>(8)? {
                0 => "no_restriction",
                1 => "lax",
                2 => "strict",
                _ => "unspecified",
            };
            Ok(Some(json!({ "host": host, "name": r.get::<_, String>(1)?, "value": value, "path": r.get::<_, String>(4)?, "expirationDate": until,
                "secure": r.get::<_, i64>(6)? != 0, "httpOnly": r.get::<_, i64>(7)? != 0, "sameSite": same })))
        };
        good.extend(one().map_err(fault)?);
    }
    Ok(json!({ "cookies": good, "failed": failed }).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_kinds_of_text() {
        assert_eq!(text(b"\x01gr\xfc\xdfe").as_deref(), Some("grüße"));
        assert_eq!(text(&[0, 0x3d, 0xd8, 0x00, 0xde]).as_deref(), Some("\u{1F600}"));
        assert_eq!(text(b"\x01").as_deref(), Some(""));
        assert_eq!(text(b""), None);
        assert_eq!(text(b"\x07x"), None);
    }
}
