//! The browser pane: pages of other sites inside a window, each a child WebView under the place of its <webview> tag.

use serde_json::Value;
use tauri::AppHandle;

pub fn run(_app: &AppHandle, name: &str, _a: &Value) -> Result<Value, String> {
    match name {
        _ => Err(format!("not available in the Tauri build yet: guest.{name}")),
    }
}
