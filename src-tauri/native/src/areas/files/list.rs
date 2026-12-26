//! Folder lists: many folders in one call, a whole tree by name rules, and the times of many files. Threads read
//! folders side by side; the lists are the ones Node's `readdir` gives (same order, same kinds).

use std::collections::HashSet;
use std::fs::{self, FileType};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::UNIX_EPOCH;

use serde_json::{json, Value};

use super::strings;
use crate::call::{In, Out, Reply};

fn threads() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get()).min(8)
}

fn kind(t: &FileType) -> char {
    match t {
        t if t.is_symlink() => 'l',
        t if t.is_dir() => 'd',
        t if t.is_file() => 'f',
        _ => 'o',
    }
}

/// The entries of one folder, sorted by the bytes of their names as libuv does (Windows: as the system gives them).
/// None: the folder cannot be read.
fn entries(dir: &Path) -> Option<Vec<(String, char)>> {
    let mut v = vec![];
    for e in fs::read_dir(dir).ok()? {
        let e = e.ok()?;
        v.push((e.file_name(), e.file_type().map_or('o', |t| kind(&t))));
    }
    if cfg!(unix) {
        v.sort_by(|a, b| a.0.as_encoded_bytes().cmp(b.0.as_encoded_bytes()));
    }
    Some(v.into_iter().map(|(n, k)| (n.to_string_lossy().into_owned(), k)).collect())
}

/// `{ dirs }` → for each folder its entries as one text, kind and name with a slash between ("dsrc/fREADME.md"), or null.
pub fn list(i: &In, _: &Out) -> Reply {
    let dirs = strings(i, "dirs");
    let one = |d: &str| {
        entries(Path::new(d)).map(|v| {
            let mut s = String::with_capacity(v.iter().map(|(n, _)| n.len() + 2).sum());
            for (n, k) in v {
                if !s.is_empty() {
                    s.push('/');
                }
                s.push(k);
                s.push_str(&n);
            }
            s
        })
    };
    Ok(Value::Array(side_by_side(&dirs, |d| json!(one(d)))).into())
}

/// `{ files }` → the time of last change of each (links followed) as JavaScript's `mtimeMs`, 0 when there is none.
pub fn times(i: &In, _: &Out) -> Reply {
    let files = strings(i, "files");
    Ok(Value::Array(side_by_side(&files, |f| json!(fs::metadata(f).ok().map_or(0.0, |m| mtime_ms(&m))))).into())
}

/// `{ files }` → of each its time of last change as in `times` and its size, one after the other; -1 as the size: no plain
/// file (a link is not followed), or it cannot be looked at.
pub fn stats(i: &In, _: &Out) -> Reply {
    let files = strings(i, "files");
    let one = |f: &&str| match fs::symlink_metadata(f) {
        Ok(m) if m.is_file() => [mtime_ms(&m), m.len() as f64],
        _ => [0.0, -1.0],
    };
    Ok(Value::Array(side_by_side(&files, one).into_iter().flatten().map(|n| json!(n)).collect()).into())
}

#[cfg(unix)]
fn mtime_ms(m: &fs::Metadata) -> f64 {
    use std::os::unix::fs::MetadataExt;
    m.mtime() as f64 * 1000.0 + m.mtime_nsec() as f64 / 1e6
}
#[cfg(not(unix))]
fn mtime_ms(m: &fs::Metadata) -> f64 {
    let d = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
    d.as_secs() as f64 * 1000.0 + d.subsec_nanos() as f64 / 1e6
}
#[cfg(unix)]
const _: std::time::SystemTime = UNIX_EPOCH;

/// `f` for every item on several threads, the answers in the order of the items.
fn side_by_side<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let n = threads().min(items.len().div_ceil(16));
    if n < 2 {
        return items.iter().map(f).collect();
    }
    let next = Mutex::new(0);
    let mut all: Vec<(usize, Vec<R>)> = std::thread::scope(|s| {
        let work = || {
            let mut mine = vec![];
            loop {
                let from = {
                    let mut n = next.lock().unwrap();
                    let from = *n;
                    *n += 16;
                    from
                };
                if from >= items.len() {
                    return mine;
                }
                mine.push((from, items[from..items.len().min(from + 16)].iter().map(&f).collect()));
            }
        };
        let hands: Vec<_> = (0..n).map(|_| s.spawn(work)).collect();
        hands.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    all.sort_by_key(|(from, _)| *from);
    all.into_iter().flat_map(|(_, v)| v).collect()
}

struct Walk {
    todo: Vec<(PathBuf, String, u64)>, // folder, its path below the base, its depth
    busy: usize,
    seen: u64,
    found: Vec<Value>, // path below the base, its files; and so on
    deep: bool,
    over: bool,
}

/// `{ base, skip: [names], dots, maxDepth, maxSeen }` → `{ dirs: [rel, "fa.js/lb.js", …], deep, over }`: every folder below
/// `base` with its files and links to files. A link to a folder is not entered. `deep`: something lies below maxDepth;
/// `over`: more than maxSeen entries, the list is not whole.
pub fn walk(i: &In, _: &Out) -> Reply {
    let skip: HashSet<&str> = strings(i, "skip").into_iter().collect();
    let (dots, max_depth, max_seen) = (i.flag("dots"), i.u64("maxDepth")?, i.u64("maxSeen")?);
    let state = Mutex::new(Walk { todo: vec![(i.str("base")?.into(), String::new(), 0)], busy: 0, seen: 0, found: vec![], deep: false, over: false });
    let wake = Condvar::new();
    let work = || {
        let mut w = state.lock().unwrap();
        loop {
            if w.over || (w.todo.is_empty() && w.busy == 0) {
                wake.notify_all();
                return;
            }
            let Some((dir, rel, depth)) = w.todo.pop() else {
                w = wake.wait(w).unwrap();
                continue;
            };
            w.busy += 1;
            drop(w);
            let (mut files, mut dirs, mut seen) = (String::new(), vec![], 0);
            for (name, k) in entries(&dir).unwrap_or_default() {
                seen += 1;
                match k {
                    'd' => {
                        if !skip.contains(&*name) && (dots || !name.starts_with('.')) {
                            dirs.push((dir.join(&name), if rel.is_empty() { name } else { format!("{rel}/{name}") }, depth + 1));
                        }
                        continue;
                    }
                    'l' if !dir.join(&name).is_file() => continue,
                    _ => {}
                }
                if !files.is_empty() {
                    files.push('/');
                }
                files.push(if k == 'l' { 'l' } else { 'f' });
                files.push_str(&name);
            }
            w = state.lock().unwrap();
            w.busy -= 1;
            w.seen += seen;
            w.over |= w.seen > max_seen;
            if depth >= max_depth {
                w.deep |= !dirs.is_empty();
                dirs.clear();
            }
            if !files.is_empty() {
                w.found.push(json!(rel));
                w.found.push(json!(files));
            }
            w.todo.append(&mut dirs);
            wake.notify_all();
        }
    };
    std::thread::scope(|s| {
        for _ in 1..threads() {
            s.spawn(work);
        }
        work();
    });
    let w = state.into_inner().unwrap();
    Ok(json!({ "dirs": w.found, "deep": w.deep, "over": w.over }).into())
}
