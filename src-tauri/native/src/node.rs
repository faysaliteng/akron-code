//! The addon that Node loads. JavaScript sees one class: `new Native(callback)`, `callSync`, `callAsync`, `areas`.
//! The callback gets `(head, bytes)`: head is JSON, `{"r":id,"v":…}` or `{"r":id,"e":"…"}` for an answer and
//! `{"a":area,"n":name,"v":…}` for an event. electron/native/index.js turns that into promises and listeners.

use std::sync::Arc;

use napi::bindgen_prelude::{Buffer, Either, FnArgs, Function};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Error, Status};
use napi_derive::napi;
use serde_json::{json, Value};

use crate::call::{call, In, Sink};

type Args = FnArgs<(String, Option<Buffer>)>;
type Back = ThreadsafeFunction<(String, Option<Vec<u8>>), (), Args, Status, false, true, 0>;

#[napi]
pub struct Native {
    back: Arc<Back>,
}

fn input(args: &str, bytes: Option<Buffer>) -> Result<In, Error> {
    let args = serde_json::from_str::<Value>(args).map_err(|e| Error::from_reason(e.to_string()))?;
    Ok(In { args, bytes: bytes.map(|b| b.to_vec()).unwrap_or_default() })
}

#[napi]
impl Native {
    #[napi(constructor)]
    pub fn new(callback: Function<Args, ()>) -> Result<Self, Error> {
        let back = callback
            .build_threadsafe_function::<(String, Option<Vec<u8>>)>()
            .callee_handled::<false>()
            .weak::<true>() // listening alone does not keep Node running
            .build_callback(|c| Ok(FnArgs::from((c.value.0, c.value.1.map(Buffer::from)))))?;
        Ok(Native { back: Arc::new(back) })
    }

    fn sink(&self) -> Sink {
        let back = self.back.clone();
        Arc::new(move |area, name, value, bytes| {
            back.call((json!({ "a": area, "n": name, "v": value }).to_string(), bytes), ThreadsafeFunctionCallMode::NonBlocking);
        })
    }

    /// `{ area: [operations] }` of this build.
    #[napi]
    pub fn areas(&self) -> String {
        Value::Object(crate::areas::list().into_iter().map(|(n, ops)| (n.to_string(), json!(ops))).collect()).to_string()
    }

    /// Runs on the calling thread. Gives the JSON text of the value, or the bytes when the operation returned bytes.
    #[napi]
    pub fn call_sync(&self, area: String, op: String, args: String, bytes: Option<Buffer>) -> Result<Either<String, Buffer>, Error> {
        let a = call(&area, &op, input(&args, bytes)?, self.sink()).map_err(Error::from_reason)?;
        Ok(match a.bytes {
            Some(b) => Either::B(b.into()),
            None => Either::A(a.value.to_string()),
        })
    }

    /// Runs on a thread of its own; the answer comes through the callback with this `id`.
    #[napi]
    pub fn call_async(&self, id: u32, area: String, op: String, args: String, bytes: Option<Buffer>) -> Result<(), Error> {
        let (input, sink, back) = (input(&args, bytes)?, self.sink(), self.back.clone());
        crate::pool::run(move || {
            let (head, bytes) = match call(&area, &op, input, sink) {
                Ok(a) => (json!({ "r": id, "v": a.value }), a.bytes),
                Err(e) => (json!({ "r": id, "e": e }), None),
            };
            back.call((head.to_string(), bytes), ThreadsafeFunctionCallMode::NonBlocking);
        });
        Ok(())
    }
}
