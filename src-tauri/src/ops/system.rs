//! The system around the app: which WebView draws it, start at login, the app's links, what Electron left behind.
//! Idle time and permissions, which Electron answers synchronously, are in src-tauri/native (area `os`).

use serde_json::{json, Value};
use tauri::AppHandle;

/// The identifier of test builds (tauri.conf.json). They never enter themselves for login or for akron:// links: those
/// belong to the Akron Code that is installed on the same computer.
pub const TEST_ID: &str = "com.akronbot.tauri";

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    let release = app.config().identifier != TEST_ID;
    match name {
        "webview" => Ok(json!({ "version": tauri::webview_version().map_err(|e| e.to_string())? })),
        "login" => Ok(json!({ "on": login::on()? })),
        "setLogin" if !release => Err("a test build is not entered for login".into()),
        "setLogin" => {
            login::set(a.get("on").and_then(Value::as_bool).unwrap_or(false))?;
            Ok(json!({ "on": login::on()? }))
        }
        _ => Err(format!("not available in the Tauri build yet: system.{name}")),
    }
}

/// Start at login. macOS 13 and newer: the app itself is the login item, as with Electron. Linux does it with a file of
/// its own (electron/app-system.js); Windows is still to come.
#[cfg(target_os = "macos")]
mod login {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::msg_send;
    use objc2_foundation::NSError;

    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    fn service() -> Result<Retained<AnyObject>, String> {
        let class = AnyClass::get(c"SMAppService").ok_or("start at login needs macOS 13")?;
        // SAFETY: a class property without arguments that gives an object.
        Ok(unsafe { msg_send![class, mainAppService] })
    }
    pub fn on() -> Result<bool, String> {
        const ENABLED: isize = 1; // SMAppServiceStatusEnabled
        // SAFETY: `status` is an NSInteger without arguments.
        let status: isize = unsafe { msg_send![&*service()?, status] };
        Ok(status == ENABLED)
    }
    pub fn set(on: bool) -> Result<(), String> {
        let s = service()?;
        if on == self::on()? {
            return Ok(());
        }
        // SAFETY: both take only the place for an error and answer with a BOOL, which msg_send turns into a Result.
        let r: Result<(), Retained<NSError>> = unsafe {
            if on { msg_send![&*s, registerAndReturnError: _] } else { msg_send![&*s, unregisterAndReturnError: _] }
        };
        r.map_err(|e| e.localizedDescription().to_string())
    }
}

#[cfg(not(target_os = "macos"))]
mod login {
    pub fn on() -> Result<bool, String> {
        Err("not available in the Tauri build yet: start at login".into())
    }
    pub fn set(_: bool) -> Result<(), String> {
        on().map(|_| ())
    }
}
