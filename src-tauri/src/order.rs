//! The page's messages in the order in which it sent them. Electron gives them over like that, and typed letters rely on it;
//! here each one travels by itself (a request of its own, and a command that runs on one of several threads). So the page
//! numbers them (src-tauri/bridge/renderer-electron.js), and they are put in order here before the back end gets them.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;

/// So long the ones behind it wait for a message that does not come. It is never thrown away: it goes on when it arrives.
const PATIENCE: Duration = Duration::from_millis(400);

#[derive(Default)]
struct Lines {
    open: HashMap<String, Line>,
    /// The page each window had before this one.
    left: HashMap<String, String>,
}

struct Line {
    window: String,
    next: u64,
    early: BTreeMap<u64, Value>,
}

#[derive(Clone)]
pub struct Order {
    lines: Arc<Mutex<Lines>>,
    out: Arc<dyn Fn(Value) + Send + Sync>,
}

impl Order {
    pub fn new(out: impl Fn(Value) + Send + Sync + 'static) -> Self {
        Order { lines: Arc::default(), out: Arc::new(out) }
    }

    /// `page`: a name the page gave itself when it was loaded; `n`: 1 for its first message, then one more each time.
    /// Whatever is handed on leaves inside the lock, or two threads could still change places.
    pub fn take(&self, window: &str, page: &str, n: u64, msg: Value) {
        let mut lines = self.lines.lock().unwrap();
        if lines.left.get(window).is_some_and(|p| p == page) {
            return (self.out)(msg); // its last word, while the next one is there already
        }
        if !lines.open.contains_key(page) {
            // The window has another page now. What its last one still had waiting goes first.
            let gone: Vec<String> = lines.open.iter().filter(|(_, l)| l.window == window).map(|(p, _)| p.clone()).collect();
            for p in gone {
                if let Some(l) = lines.open.remove(&p) {
                    l.early.into_values().for_each(|m| (self.out)(m));
                }
                lines.left.insert(window.to_string(), p);
            }
            lines.open.insert(page.to_string(), Line { window: window.to_string(), next: 1, early: BTreeMap::new() });
        }
        let line = lines.open.get_mut(page).expect("just made");
        if n < line.next {
            (self.out)(msg);
        } else if n > line.next {
            let first = line.early.is_empty();
            line.early.insert(n, msg);
            if first {
                self.later(page.to_string(), line.next);
            }
        } else {
            (self.out)(msg);
            line.next += 1;
            self.follow(line);
        }
    }

    /// Hands on what stands ready behind the last one.
    fn follow(&self, line: &mut Line) {
        while let Some(m) = line.early.remove(&line.next) {
            (self.out)(m);
            line.next += 1;
        }
    }

    /// Looks again after a while: still the same gap, and it is stepped over.
    fn later(&self, page: String, missing: u64) {
        let own = self.clone();
        std::thread::spawn(move || {
            let mut missing = missing;
            loop {
                std::thread::sleep(PATIENCE);
                let mut lines = own.lines.lock().unwrap();
                let Some(line) = lines.open.get_mut(&page) else { return };
                if line.next == missing {
                    if let Some(&n) = line.early.keys().next() {
                        line.next = n;
                        own.follow(line);
                    }
                }
                if line.early.is_empty() {
                    return;
                }
                missing = line.next;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn made() -> (Order, Arc<Mutex<Vec<u64>>>) {
        let got = Arc::new(Mutex::new(Vec::new()));
        let g = got.clone();
        (Order::new(move |v| g.lock().unwrap().push(v.as_u64().unwrap())), got)
    }

    #[test]
    fn letters_that_overtake_each_other_arrive_as_they_were_typed() {
        let (o, got) = made();
        for n in [2, 1, 5, 4, 3, 6] {
            o.take("w1", "a", n, json!(n));
        }
        assert_eq!(*got.lock().unwrap(), [1, 2, 3, 4, 5, 6]);
    }

    #[test]
    fn many_threads_at_once_change_nothing() {
        let (o, got) = made();
        let all: Vec<_> = (0..8u64)
            .map(|t| {
                let o = o.clone();
                std::thread::spawn(move || (0..250).for_each(|k| o.take("w1", "a", k * 8 + t + 1, json!(k * 8 + t + 1))))
            })
            .collect();
        all.into_iter().for_each(|t| t.join().unwrap());
        assert_eq!(*got.lock().unwrap(), (1..=2000).collect::<Vec<u64>>());
    }

    #[test]
    fn one_that_never_comes_does_not_hold_up_the_rest_and_a_late_one_is_not_lost() {
        let (o, got) = made();
        for n in [1, 3, 4] {
            o.take("w1", "a", n, json!(n));
        }
        assert_eq!(*got.lock().unwrap(), [1]);
        std::thread::sleep(PATIENCE * 2);
        assert_eq!(*got.lock().unwrap(), [1, 3, 4]);
        o.take("w1", "a", 2, json!(2));
        o.take("w1", "a", 5, json!(5));
        assert_eq!(*got.lock().unwrap(), [1, 3, 4, 2, 5]);
    }

    #[test]
    fn a_page_that_is_loaded_again_counts_anew_and_every_window_for_itself() {
        let (o, got) = made();
        o.take("w1", "a", 1, json!(1));
        o.take("w1", "a", 3, json!(3)); // waits for 2, and the page is loaded again
        o.take("w2", "b", 1, json!(10));
        o.take("w1", "c", 1, json!(21));
        o.take("w1", "c", 2, json!(22));
        assert_eq!(*got.lock().unwrap(), [1, 10, 3, 21, 22]);
        o.take("w1", "a", 4, json!(4)); // its last word
        o.take("w1", "c", 4, json!(24));
        o.take("w1", "c", 3, json!(23)); // and the page that is there goes on in order
        assert_eq!(*got.lock().unwrap(), [1, 10, 3, 21, 22, 4, 23, 24]);
    }

    #[test]
    fn the_first_message_of_a_page_loaded_again_may_be_overtaken_too() {
        let (o, got) = made();
        o.take("w1", "a", 1, json!(1));
        o.take("w1", "b", 2, json!(12));
        o.take("w1", "b", 1, json!(11));
        assert_eq!(*got.lock().unwrap(), [1, 11, 12]);
    }
}
