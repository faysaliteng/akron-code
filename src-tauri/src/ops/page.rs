//! Pages: pictures (capturePage), PDF (printToPDF), the right-click menu, developer tools, console messages.

use serde_json::Value;
use tauri::AppHandle;

pub fn run(_app: &AppHandle, name: &str, _a: &Value) -> Result<Value, String> {
    match name {
        _ => Err(format!("not available in the Tauri build yet: page.{name}")),
    }
}
