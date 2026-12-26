//! Watching folders (notify), folder lists and search (ignore, grep). Node side: electron/native/files.js.
//!
//! What runs has a number from `open`; `stop` ends it. A search and a watched folder have threads of their own, never
//! one of the pool's: a network folder that does not answer must not hold up another area.

mod list;
mod search;
mod watch;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::call::{In, Op, Out, Reply};

pub const OPS: &[Op] = &[
    ("search", search::search),
    ("more", more),
    ("stop", stop),
    ("list", list::list),
    ("walk", list::walk),
    ("times", list::times),
    ("stats", list::stats),
    ("watch", watch::watch),
    ("unwatch", watch::unwatch),
];

/// One running search: told to stop from outside, and how many hits it may still send.
#[derive(Default)]
pub struct Run {
    stopped: AtomicBool,
    room: AtomicI64,
    wait: Mutex<()>,
    wake: Condvar,
}

impl Run {
    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Relaxed)
    }
    fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        self.tell();
    }
    fn tell(&self) {
        drop(self.wait.lock().unwrap());
        self.wake.notify_all();
    }
    /// Takes the right to send one hit; false when there is no room left.
    fn take(&self) -> bool {
        let got = self.room.fetch_sub(1, Ordering::Relaxed) > 0;
        if !got {
            self.room.fetch_add(1, Ordering::Relaxed);
        }
        got
    }
    /// Stands until Node has refused hits (`more`) or has enough (`stop`), but not for long.
    fn wait(&self) {
        let held = self.wait.lock().unwrap();
        if !self.stopped() && self.room.load(Ordering::Relaxed) <= 0 {
            drop(self.wake.wait_timeout(held, Duration::from_millis(50)).unwrap());
        }
    }
}

static RUNS: Mutex<Option<HashMap<u64, Arc<Run>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn number() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn open(room: i64) -> (u64, Arc<Run>) {
    let (id, run) = (number(), Arc::new(Run { room: AtomicI64::new(room), ..Default::default() }));
    RUNS.lock().unwrap().get_or_insert_default().insert(id, run.clone());
    (id, run)
}

fn close(id: u64) -> Option<Arc<Run>> {
    RUNS.lock().unwrap().as_mut().and_then(|m| m.remove(&id))
}

/// `{ id, n }`: Node did not want n of the hits it got; as many may come after them.
fn more(i: &In, _: &Out) -> Reply {
    let run = RUNS.lock().unwrap().as_ref().and_then(|m| m.get(&i.u64("id").unwrap_or(0)).cloned());
    if let Some(run) = &run {
        run.room.fetch_add(i.u64("n")? as i64, Ordering::Relaxed);
        run.tell();
    }
    Ok(Value::Bool(run.is_some()).into())
}

fn stop(i: &In, _: &Out) -> Reply {
    let run = close(i.u64("id")?);
    if let Some(run) = &run {
        run.stop();
    }
    Ok(json!(run.is_some()).into())
}

/// The strings of an optional list argument.
fn strings<'a>(i: &'a In, key: &str) -> Vec<&'a str> {
    i.args.get(key).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
}
