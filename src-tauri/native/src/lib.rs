//! Akron Code's back end, the parts written in Rust (docs/RUST-PORT.md, "Functions in Rust").
//!
//! An *area* is one subject in one file: `src/areas/<area>.rs` here, `electron/native/<area>.js` on the Node side.
//! It offers operations, `fn(&In, &Out) -> Reply`, and may send events for as long as it holds an `Out`.
//! Nothing here knows Node or Tauri; `node.rs` is the addon that Node loads, and the shell can call `call()` itself.

pub mod areas;
pub mod call;
#[cfg(feature = "node")]
mod node;
mod pool;
#[cfg(feature = "secrets")]
mod seal;

pub use call::{call, In, Op, Out, Reply, Sink};
