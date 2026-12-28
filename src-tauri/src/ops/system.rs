//! The system around the app: which WebView draws it, notifications, links from outside, files dropped on a window, the
//! Dock, start at login, and on Linux the clipboard and the idle time.
//! What needs no window is in src-tauri/native (areas `os` and `clipboard`): idle time, permissions, Windows' registry.

use serde_json::{json, Value};
use tauri::AppHandle;

#[cfg(target_os = "linux")]
mod clipboard;
mod dock;
mod drops;
#[cfg(target_os = "linux")]
mod idle;
mod links;
mod notify;
#[cfg(any(windows, target_os = "linux"))]
mod screens;
#[cfg(all(feature = "drive", target_os = "macos"))]
mod try_drop;

#[cfg(target_os = "macos")]
pub use links::opened;

/// The identifier of test builds (tauri.conf.json). They never enter themselves for login or for akron:// links: those
/// belong to the Akron Code that is installed on the same computer.
pub const TEST_ID: &str = "com.akronbot.tauri";

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    let release = (app.config().identifier != TEST_ID || crate::host::nobody_here()) && !crate::host::unseen();
    match name {
        "webview" => Ok(json!({ "version": tauri::webview_version().map_err(|e| e.to_string())? })),
        "start" => Ok(links::start(app, release)),
        "claimLink" if !release => Err("a test build takes no links".into()),
        "claimLink" => links::claim(a.get("scheme").and_then(Value::as_str).unwrap_or("")),
        "notify" => notify::show(app, a),
        "unnotify" => notify::close(app, a),
        #[cfg(windows)]
        "appId" => notify::set_id(if release { a.get("id").and_then(Value::as_str).unwrap_or(TEST_ID) } else { TEST_ID }).map(|_| Value::Null),
        "bounce" => dock::bounce(app, a),
        "heedDrops" => drops::heed(app, a),
        "dropPaths" => drops::paths(app, a),
        #[cfg(target_os = "linux")]
        "clipRead" => clipboard::read(app),
        #[cfg(target_os = "linux")]
        "clipWrite" => clipboard::write(app, a),
        #[cfg(target_os = "linux")]
        "idle" => idle().or_else(|_| idle::seconds().map(|s| json!({ "seconds": s }))),
        #[cfg(any(windows, target_os = "linux"))]
        "screens" => screens::shoot(app, a),
        "login" => Ok(json!({ "on": login::on()? })),
        "setLogin" if !release => Err("a test build is not entered for login".into()),
        "setLogin" => {
            login::set(a.get("on").and_then(Value::as_bool).unwrap_or(false))?;
            Ok(json!({ "on": login::on()? }))
        }
        // Test builds: the click that no person makes, from the place where the system's own arrives.
        #[cfg(feature = "drive")]
        "tryClick" => {
            notify::happened(a.get("id").and_then(Value::as_i64).unwrap_or(0) as i32, a.get("what").and_then(Value::as_str).unwrap_or("click"), None);
            Ok(Value::Null)
        }
        #[cfg(all(feature = "drive", target_os = "macos"))]
        "tryDrop" => try_drop::step(app, a),
        #[cfg(all(feature = "drive", target_os = "macos"))]
        "tryLink" => {
            opened(vec![a.get("url").and_then(Value::as_str).unwrap_or("").to_string()]);
            Ok(Value::Null)
        }
        _ => Err(format!("not available in the Tauri build yet: system.{name}")),
    }
}

/// Seconds since the last input on a Wayland desktop, where X11 (src-tauri/native, `os`) sees nothing. GNOME says it; the others are listened to (idle.rs).
#[cfg(target_os = "linux")]
fn idle() -> Result<Value, String> {
    use gtk::gio::{self, BusType, Cancellable, DBusCallFlags};
    const WHO: &str = "org.gnome.Mutter.IdleMonitor";
    let said = gio::bus_get_sync(BusType::Session, Cancellable::NONE)
        .and_then(|bus| bus.call_sync(Some(WHO), "/org/gnome/Mutter/IdleMonitor/Core", WHO, "GetIdletime", None, None, DBusCallFlags::NONE, 2000, Cancellable::NONE))
        .map_err(|e| e.message().to_string())?;
    let ms = said.try_child_value(0).and_then(|v| v.get::<u64>()).ok_or("no number")?;
    Ok(json!({ "seconds": ms as f64 / 1000.0 }))
}

/// Start at login. macOS 13 and newer: the app itself is the login item, as with Electron. Linux does it with a file of
/// its own (electron/app-system.js), Windows with a registry entry (electron/native/os.js).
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
        Err("the back end does this one itself on this system".into())
    }
    pub fn set(_: bool) -> Result<(), String> {
        on().map(|_| ())
    }
}
