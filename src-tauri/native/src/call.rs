//! What an operation gets and gives, and how it is run: the only types an area needs.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

use serde_json::Value;

/// Where events go: to whoever made the call (Node's main thread, a worker thread, or the shell).
pub type Sink = Arc<dyn Fn(&'static str, &str, Value, Option<Vec<u8>>) + Send + Sync>;

/// The arguments of one call: JSON, and optionally bytes that would be wasteful as JSON.
pub struct In {
    pub args: Value,
    pub bytes: Vec<u8>,
}

impl In {
    pub fn str(&self, key: &str) -> Result<&str, String> {
        self.args.get(key).and_then(Value::as_str).ok_or_else(|| format!("'{key}' must be a string"))
    }
    pub fn u64(&self, key: &str) -> Result<u64, String> {
        self.args.get(key).and_then(Value::as_u64).ok_or_else(|| format!("'{key}' must be a whole number"))
    }
    pub fn opt_str(&self, key: &str) -> Option<&str> {
        self.args.get(key).and_then(Value::as_str)
    }
    pub fn flag(&self, key: &str) -> bool {
        self.args.get(key).and_then(Value::as_bool).unwrap_or(false)
    }
}

/// The way back for events. Clone it and keep it (in a watcher, a reading thread); it stays valid, and events sent
/// after the caller has gone are dropped.
#[derive(Clone)]
pub struct Out {
    area: &'static str,
    sink: Sink,
}

impl Out {
    pub fn event(&self, name: &str, value: Value) {
        (self.sink)(self.area, name, value, None);
    }
    pub fn event_bytes(&self, name: &str, value: Value, bytes: Vec<u8>) {
        (self.sink)(self.area, name, value, Some(bytes));
    }
}

/// `Ok(value)`, `Ok((value, bytes))` through `Answer`, or an error text that becomes a JavaScript Error.
pub type Reply = Result<Answer, String>;

#[derive(Debug, Default)]
pub struct Answer {
    pub value: Value,
    pub bytes: Option<Vec<u8>>,
}
impl From<Value> for Answer {
    fn from(value: Value) -> Self {
        Answer { value, bytes: None }
    }
}
impl From<Vec<u8>> for Answer {
    fn from(bytes: Vec<u8>) -> Self {
        Answer { value: Value::Null, bytes: Some(bytes) }
    }
}

pub type Op = (&'static str, fn(&In, &Out) -> Reply);

/// Runs one operation. A panic inside an area is that caller's error, not the end of the process.
pub fn call(area: &str, op: &str, input: In, sink: Sink) -> Reply {
    let (name, ops) = crate::areas::find(area).ok_or_else(|| format!("no area '{area}' in this build"))?;
    let (_, run) = ops.iter().find(|(n, _)| *n == op).ok_or_else(|| format!("no operation '{area}.{op}'"))?;
    let out = Out { area: name, sink };
    catch_unwind(AssertUnwindSafe(|| run(&input, &out))).unwrap_or_else(|p| {
        let why = p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()));
        Err(format!("{area}.{op} failed inside: {}", why.unwrap_or_else(|| "unknown fault".into())))
    })
}
