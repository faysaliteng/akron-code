//! What the system seals, as Electron's `safeStorage` does it: the key that wraps the app's own key on Windows, and the
//! journal of the computer use. The app's secrets themselves are in electron/secretstore.js, with a key of their own.
//! Node side: electron/native/secrets.js. `dir`: the data folder, `name`: the app's name, `mock`: see seal::Who.

use std::path::PathBuf;

use serde_json::json;

use crate::call::{Answer, In, Op, Out, Reply};
use crate::seal::{self, Who};

pub const OPS: &[Op] = &[("state", state), ("seal", close), ("open", open)];

fn who(i: &In) -> Result<Who, String> {
    Ok(Who { name: i.str("name")?.into(), dir: PathBuf::from(i.str("dir")?), mock: i.flag("mock") })
}

fn state(i: &In, _: &Out) -> Reply {
    Ok(json!({ "available": seal::available(&who(i)?), "store": seal::store() }).into())
}

fn close(i: &In, _: &Out) -> Reply {
    Ok(seal::seal(&who(i)?, &i.bytes)?.into())
}

fn open(i: &In, _: &Out) -> Reply {
    Ok(Answer { value: serde_json::Value::Null, bytes: Some(seal::open(&who(i)?, &i.bytes)?.to_vec()) })
}
