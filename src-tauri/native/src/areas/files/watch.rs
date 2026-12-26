//! Watching folders: one stream of the system for all of them (notify; on macOS FSEvents), however many there are.
//! Changes are joined by path and sent as lists, so Node wakes up once for an install of packages and never for what
//! the caller does not want to hear about.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Condvar, Mutex, Once};
use std::time::{Duration, Instant};

use notify::event::{EventKindMask, ModifyKind};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;

use super::{number, strings};
use crate::call::{In, Out, Reply};

struct Root {
    folder: PathBuf, // with links resolved, as the system names it
    any: Vec<String>,
    top: Vec<String>,
    temp: Option<String>,
    wait: Duration,
    quiet: bool,
    out: Out,
    changes: HashMap<String, Change>,
    count: u64,
    due: Option<Instant>,
}
struct Change {
    first: u64,
    last: u64,
    kind: &'static str,
}

impl Root {
    fn wants(&self, rel: &Path) -> bool {
        let mut names = rel.components().filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy()),
            _ => None,
        });
        let Some(first) = names.next() else { return true };
        if self.top.iter().any(|t| *t == first) || self.any.iter().any(|a| *a == first) {
            return false;
        }
        let mut last = first;
        for n in names {
            if self.any.iter().any(|a| *a == n) {
                return false;
            }
            last = n;
        }
        !self.temp.as_ref().is_some_and(|t| last.contains(t.as_str()))
    }

    /// True: the thread that sends has to look at its clock again.
    fn note(&mut self, rel: &Path, kind: &'static str) -> bool {
        if !self.wants(rel) {
            return false;
        }
        let rel = rel.to_string_lossy();
        let rel = if cfg!(windows) { rel.replace('\\', "/") } else { rel.into_owned() };
        self.count += 1;
        let n = self.count;
        let c = self.changes.entry(rel).or_insert(Change { first: n, last: n, kind });
        c.last = n;
        if c.kind != "rename" && c.kind != "create" || kind == "delete" {
            c.kind = kind;
        }
        let sleeping = self.due.is_none();
        if self.quiet || sleeping {
            self.due = Some(Instant::now() + self.wait);
        }
        sleeping
    }
}

/// The folders, for the thread the system calls. Never held while `WATCHER` is being changed: changing it waits for
/// that thread.
static ROOTS: Mutex<Option<HashMap<u64, Root>>> = Mutex::new(None);
static WAKE: Condvar = Condvar::new();
static WATCHER: Mutex<Option<(RecommendedWatcher, HashMap<PathBuf, usize>)>> = Mutex::new(None);

/// The names Node's watchers use: `rename` and `change` on macOS (fs.watch), elsewhere those of @parcel/watcher.
fn name(kind: &EventKind) -> &'static str {
    let mac = cfg!(target_os = "macos");
    match kind {
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)) if mac => "rename",
        _ if mac => "change",
        EventKind::Create(_) => "create",
        EventKind::Remove(_) => "delete",
        _ => "update",
    }
}

fn heard(e: notify::Result<Event>) {
    let mut held = ROOTS.lock().unwrap();
    let Some(roots) = held.as_mut() else { return };
    let mut look = false;
    match e {
        Ok(e) if e.need_rescan() || !matches!(e.kind, EventKind::Access(_)) => {
            let kind = name(&e.kind);
            for r in roots.values_mut() {
                if e.need_rescan() && e.paths.iter().all(|p| r.folder.starts_with(p)) {
                    look |= r.note(Path::new(""), kind); // changes were lost, here or above: the whole folder may be different
                }
                for p in &e.paths {
                    let Ok(rel) = p.strip_prefix(&r.folder) else { continue };
                    // The folder itself: only that it went, came or changed its name; its own times say nothing.
                    let itself = rel.as_os_str().is_empty();
                    if itself && !matches!(e.kind, EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))) {
                        continue;
                    }
                    look |= r.note(rel, kind);
                }
            }
        }
        Ok(_) => {}
        Err(e) => {
            for (id, r) in roots.iter().filter(|(_, r)| e.paths.is_empty() || e.paths.iter().any(|p| p.starts_with(&r.folder))) {
                r.out.event("watchError", json!({ "id": id, "error": e.to_string() }));
            }
        }
    }
    if look {
        WAKE.notify_all();
    }
}

/// Sends the joined changes when their time has come. Sleeps without any timer while nothing changes.
fn sender() {
    let mut held = ROOTS.lock().unwrap();
    loop {
        let now = Instant::now();
        let mut ready = vec![];
        for (id, r) in held.iter_mut().flatten() {
            if r.due.is_some_and(|d| d <= now) {
                r.due = None;
                ready.push((*id, r.out.clone(), std::mem::take(&mut r.changes)));
            }
        }
        if !ready.is_empty() {
            drop(held);
            for (id, out, changes) in ready {
                let mut v: Vec<_> = changes.into_iter().collect();
                v.sort_by_key(|(_, c)| c.first);
                out.event("changes", json!({ "id": id, "e": v.iter().map(|(p, c)| json!([p, c.kind, c.last])).collect::<Vec<_>>() }));
            }
            held = ROOTS.lock().unwrap();
            continue;
        }
        held = match held.iter().flatten().filter_map(|(_, r)| r.due).min() {
            Some(due) => WAKE.wait_timeout(held, due.saturating_duration_since(now)).unwrap().0,
            None => WAKE.wait(held).unwrap(),
        };
    }
}

/// `{ root, any: [names], top: [names], temp, ms, quiet }` → `{ id }`, then `changes { id, e: [[path, kind, last]] }`: paths
/// below root, first seen first; `last` orders them by their latest change. `quiet`: sent when nothing changed for ms;
/// otherwise ms after the first change. Not reported: `any` at every depth, `top` directly below root, file names with
/// `temp` in them.
pub fn watch(i: &In, out: &Out) -> Reply {
    static SENDER: Once = Once::new();
    let folder = Path::new(i.str("root")?).canonicalize().map_err(|e| e.to_string())?;
    let own = |k| strings(i, k).into_iter().map(String::from).collect();
    let (id, wait) = (number(), Duration::from_millis(i.u64("ms")?));
    let root = Root { folder: folder.clone(), any: own("any"), top: own("top"), temp: i.opt_str("temp").map(String::from), wait, quiet: i.flag("quiet"), out: out.clone(), changes: HashMap::new(), count: 0, due: None };
    let mut w = WATCHER.lock().unwrap();
    ROOTS.lock().unwrap().get_or_insert_default().insert(id, root);
    let started = (|| {
        if w.is_none() {
            let config = Config::default().with_event_kinds(EventKindMask::CORE).with_follow_symlinks(false);
            *w = Some((RecommendedWatcher::new(heard, config)?, HashMap::new()));
        }
        let (watcher, uses) = w.as_mut().unwrap();
        if !uses.contains_key(&folder) {
            watcher.watch(&folder, RecursiveMode::Recursive)?;
        }
        *uses.entry(folder.clone()).or_default() += 1;
        Ok::<_, notify::Error>(())
    })();
    if let Err(e) = started {
        ROOTS.lock().unwrap().as_mut().unwrap().remove(&id);
        return Err(e.to_string());
    }
    SENDER.call_once(|| drop(std::thread::Builder::new().name("akron-watch".into()).stack_size(256 << 10).spawn(sender)));
    Ok(json!({ "id": id }).into())
}

/// `{ id }` → whether it was watched. The last one ends the system's stream and its thread.
pub fn unwatch(i: &In, _: &Out) -> Reply {
    let mut w = WATCHER.lock().unwrap();
    let root = ROOTS.lock().unwrap().as_mut().and_then(|r| r.remove(&i.u64("id").unwrap_or(0)));
    if let (Some(root), Some((watcher, uses))) = (&root, w.as_mut()) {
        if let Some(n) = uses.get_mut(&root.folder) {
            *n -= 1;
            if *n == 0 {
                uses.remove(&root.folder);
                let _ = watcher.unwatch(&root.folder); // an error says that the folder is gone, and its watch with it
            }
        }
        if uses.is_empty() {
            *w = None;
        }
    }
    Ok(json!(root.is_some()).into())
}
