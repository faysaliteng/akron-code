//! The browser pane: pages of other sites inside a window, each a child WebView under the place of its <webview> tag.
//!
//! A guest is no Tauri webview. It is made here directly, so nothing of the app can be in it by mistake: not the bridge,
//! not `ipc_invoke`, not the schemes that serve the app's files, not the data store of the app's own page. The page's
//! half is src-tauri/bridge/webview-tag.js, the back end's src-tauri/sidecar/electron-shim/areas/guest.js; every rule
//! about what a guest may open is asked there, before anything is loaded.

use serde_json::Value;
use tauri::AppHandle;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as system;

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    system::run(app, name, a)
}
