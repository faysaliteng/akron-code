//! What the Electron version left in files that only Chromium writes. So far: the page's localStorage, where the interface
//! keeps its settings. The files are copied first and the copy is read; the Electron version can go on with its own.
//! Node side: electron/native/takeover.js.

use std::fs;
use std::path::{Path, PathBuf};

use rusty_leveldb::{LdbIterator, Options, DB};
use serde_json::{json, Value};

use crate::call::{In, Op, Out, Reply};

pub const OPS: &[Op] = &[("localStorage", local_storage)];

/// A folder of our own that goes away with the value.
struct Copy(PathBuf);
impl Drop for Copy {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy(from: &Path) -> Result<Copy, String> {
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
        // LOCK is Chromium's; LOG is only a diary.
        if f.file_type().is_ok_and(|t| t.is_file()) && !["LOCK", "LOG", "LOG.old"].iter().any(|n| f.file_name() == *n) {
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
    let copy = copy(dir)?;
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
