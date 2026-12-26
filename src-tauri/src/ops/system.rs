//! The system around the app: which WebView draws it, permissions, idle time, login item, links, what Electron left behind.

use serde_json::{json, Value};
use tauri::AppHandle;

pub fn run(_app: &AppHandle, name: &str, _a: &Value) -> Result<Value, String> {
    match name {
        "webview" => Ok(json!({ "version": tauri::webview_version().map_err(|e| e.to_string())? })),
        _ => Err(format!("not available in the Tauri build yet: system.{name}")),
    }
}
