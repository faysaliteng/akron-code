//! The pattern for an area, as small as it gets: an answer, an error, bytes, events from a thread of its own, and
//! something that lives until it is closed. test/tauri-native.test.js runs all of it from Node.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::call::{In, Op, Out, Reply};

pub const OPS: &[Op] = &[("upper", upper), ("reverse", reverse), ("tick", tick), ("stop", stop), ("fault", fault)];

fn upper(i: &In, _: &Out) -> Reply {
    Ok(json!({ "text": i.str("text")?.to_uppercase() }).into())
}

fn reverse(i: &In, _: &Out) -> Reply {
    Ok(i.bytes.iter().rev().copied().collect::<Vec<u8>>().into())
}

/// Everything that stays open has a number, given by `tick` and taken back by `stop`.
static OPEN: Mutex<Option<HashMap<u64, Arc<AtomicBool>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// Sends `tick {id,n}` every `ms` until stopped, then `end {id}`.
fn tick(i: &In, out: &Out) -> Reply {
    let every = Duration::from_millis(i.u64("ms")?.max(1));
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let on = Arc::new(AtomicBool::new(true));
    OPEN.lock().unwrap().get_or_insert_default().insert(id, on.clone());
    let out = out.clone();
    std::thread::spawn(move || {
        let mut n = 0;
        while on.load(Ordering::Relaxed) {
            n += 1;
            out.event("tick", json!({ "id": id, "n": n }));
            std::thread::sleep(every);
        }
        out.event("end", json!({ "id": id }));
    });
    Ok(json!({ "id": id }).into())
}

fn stop(i: &In, _: &Out) -> Reply {
    let open = OPEN.lock().unwrap().as_mut().and_then(|m| m.remove(&i.u64("id").unwrap_or(0)));
    if let Some(on) = &open {
        on.store(false, Ordering::Relaxed);
    }
    Ok(Value::Bool(open.is_some()).into())
}

fn fault(_: &In, _: &Out) -> Reply {
    panic!("on purpose")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call::call;

    fn quiet() -> crate::Sink {
        Arc::new(|_, _, _, _| {})
    }
    fn input(args: Value) -> In {
        In { args, bytes: vec![] }
    }

    #[test]
    fn answers_and_errors() {
        assert_eq!(call("example", "upper", input(json!({ "text": "größe" })), quiet()).unwrap().value["text"], "GRÖSSE");
        assert_eq!(call("example", "upper", input(json!({})), quiet()).unwrap_err(), "'text' must be a string");
        assert!(call("example", "fault", input(json!({})), quiet()).unwrap_err().contains("on purpose"));
        assert!(call("nothing", "x", input(json!({})), quiet()).unwrap_err().contains("no area"));
        assert!(call("example", "x", input(json!({})), quiet()).unwrap_err().contains("no operation"));
    }
}
