//! What the back end asks of the shell, one file per area (docs/RUST-PORT.md, "Functions in the shell"). An operation is
//! `<area>.<name>`; the older ones without an area of their own are in host.rs. The Node side of an area is
//! `src-tauri/sidecar/electron-shim/areas/<area>.js`. Work without windows belongs in `src-tauri/native` instead.

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::bridge;

pub mod guest;
pub mod page;
pub mod system;
pub mod window;

type Run = fn(&AppHandle, &str, &Value) -> Result<Value, String>;

const AREAS: &[(&str, Run)] = &[
    ("page", page::run),     // pictures of a page, PDF, right-click, developer tools
    ("guest", guest::run),   // the browser pane's pages
    ("system", system::run), // permissions, idle time, login item, links, what Electron left behind
    ("window", window::run), // SwoopDive's wishes, title bar, icon, shortcuts, connections of other pages
];

/// `None`: no area has that name. Runs on a thread of its own; what must happen on the main thread uses
/// `app.run_on_main_thread` and waits for it with a channel.
pub fn run(app: &AppHandle, op: &str, a: &Value) -> Option<Result<Value, String>> {
    let (area, name) = op.split_once('.')?;
    AREAS.iter().find(|(n, _)| *n == area).map(|(_, run)| run(app, name, a))
}

/// Does `f` and gives back what it gives. An exception of macOS inside it becomes an error with its reason: one that got out of
/// a call on the main thread would end the whole app, with everything the person has open.
#[cfg(target_os = "macos")]
pub fn held<T>(f: impl FnOnce() -> T) -> Result<T, String> {
    objc2::exception::catch(std::panic::AssertUnwindSafe(f)).map_err(|e| {
        let why = e.map_or("an exception without a reason".to_string(), |e| format!("{e}"));
        eprintln!("macOS refused something: {why}");
        format!("macOS refused it: {why}")
    })
}
#[cfg(not(target_os = "macos"))]
pub fn held<T>(f: impl FnOnce() -> T) -> Result<T, String> {
    Ok(f())
}

/// What a page does, line by line, for a check that failed (`AKRON_TRACE`; test builds only).
#[allow(dead_code)]
pub fn trace(what: impl FnOnce() -> String) {
    #[cfg(feature = "drive")]
    if std::env::var_os("AKRON_TRACE").is_some() {
        eprintln!("[trace] {} {}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |t| t.as_millis() % 1_000_000), what());
    }
    #[cfg(not(feature = "drive"))]
    let _ = what;
}

/// An event for the Node side: `channel.area('<area>').on('<event>', value => …)`.
#[allow(dead_code)]
pub fn event(area: &str, name: &str, value: Value) {
    if let Some(b) = bridge::get() {
        b.send(json!({ "t": "area", "a": area, "n": name, "v": value }));
    }
}
