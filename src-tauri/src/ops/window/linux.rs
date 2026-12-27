//! Linux: GTK's windows. Written after its documentation and type-checked; GitHub's machine is the first that runs it.

use gtk::prelude::*;
use serde_json::{json, Value};
use tauri::{AppHandle, WebviewWindow};

use super::{flag, number, parent, text};

fn window(w: &WebviewWindow) -> Result<gtk::ApplicationWindow, String> {
    w.gtk_window().map_err(|e| e.to_string())
}

pub fn look(w: &WebviewWindow, a: &Value) -> Result<Value, String> {
    let g = window(w)?;
    if let Some(p) = parent(w, a) {
        g.set_transient_for(p.map(|p| window(&p)).transpose()?.as_ref());
    }
    match text(a, "type") {
        "toolbar" => g.set_type_hint(gtk::gdk::WindowTypeHint::Toolbar),
        "notification" => g.set_type_hint(gtk::gdk::WindowTypeHint::Notification),
        "dock" => g.set_type_hint(gtk::gdk::WindowTypeHint::Dock),
        "desktop" => g.set_type_hint(gtk::gdk::WindowTypeHint::Desktop),
        "splash" => g.set_type_hint(gtk::gdk::WindowTypeHint::Splashscreen),
        _ => {}
    }
    if let Some(v) = number(a, "opacity") {
        g.set_opacity(v.clamp(0.0, 1.0));
    }
    if flag(a, "raise") == Some(true) {
        if let Some(d) = g.window() {
            d.raise();
        }
    }
    Ok(Value::Null)
}

/// The mouse goes through the window, or stops at it. The library's own call ends the app when the window was never shown.
pub fn pass_through(w: &WebviewWindow, on: bool) -> Result<(), String> {
    let nowhere = gtk::cairo::Region::create();
    window(w)?.input_shape_combine_region(on.then_some(&nowhere));
    Ok(())
}

pub fn show_inactive(w: &WebviewWindow) -> Result<(), String> {
    let g = window(w)?;
    // Read at the moment the window comes up: the window manager leaves the keyboard where it is.
    g.set_focus_on_map(false);
    g.deiconify();
    g.show_all();
    g.set_focus_on_map(true);
    Ok(())
}

/// Makes the page one that can be looked into, or shuts it again.
#[cfg(any(debug_assertions, feature = "devtools"))]
pub fn tools(w: &WebviewWindow, on: bool) -> Result<(), String> {
    use webkit2gtk::SettingsExt;
    w.with_webview(move |v| {
        if let Some(s) = webkit2gtk::WebViewExt::settings(&v.inner()) {
            s.set_enable_developer_extras(on);
        }
    })
    .map_err(|e| e.to_string())
}

pub fn attach(_: &WebviewWindow) {}
pub fn begin(_: &AppHandle) {}
/// No key opens developer tools here in a finished build (they are not in it), so none has to wait.
pub fn key(_: u64, _: bool) {}
/// Being in front and being hidden as a whole are things of macOS; a program has no name of that kind here.
pub fn own_state() -> Value {
    json!({ "active": false, "hidden": false, "bundle": null })
}

/// What GTK itself says about the window, for the check of a running app (scripts/tauri/window-proof.js).
#[cfg(feature = "drive")]
pub fn test(w: &WebviewWindow, _: &Value) -> Result<Value, String> {
    let g = window(w)?;
    Ok(json!({ "shown": g.is_visible(), "parent": g.transient_for().is_some(), "toolbar": g.type_hint() == gtk::gdk::WindowTypeHint::Toolbar, "takesFocus": g.accepts_focus(), "front": g.is_active(), "alpha": g.opacity() }))
}

pub fn clear(w: &WebviewWindow, cache: bool, tx: std::sync::mpsc::Sender<Result<(), String>>) -> Result<(), String> {
    use gtk::{gio, glib};
    use webkit2gtk::{WebViewExt, WebsiteDataManagerExtManual, WebsiteDataTypes};
    w.with_webview(move |v| {
        let what = if cache { WebsiteDataTypes::MEMORY_CACHE | WebsiteDataTypes::DISK_CACHE } else { WebsiteDataTypes::ALL };
        let Some(data) = v.inner().website_data_manager() else {
            let _ = tx.send(Err("no store".into()));
            return;
        };
        data.clear(what, glib::TimeSpan::from_seconds(0), gio::Cancellable::NONE, move |r| {
            let _ = tx.send(r.map_err(|e| e.message().to_string()));
        });
    })
    .map_err(|e| e.to_string())
}
