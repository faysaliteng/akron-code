//! The real paths of files that were dropped on a window or pasted into it. The page gets the files from the WebView
//! itself, which never says where they lie; src-tauri/bridge/drops.js holds the event back, asks here, and matches both.
//!   macOS    the pasteboard of the drag, which stays until the next one
//!   Windows  the page hands its files to WebView2, which tells us (`postMessageWithAdditionalObjects`)
//!   Linux    what GTK gave the WebView during the drag; the page itself got nothing, so the back end reads the files too

use serde_json::{json, Value};
use tauri::AppHandle;

#[cfg(any(windows, target_os = "linux"))]
fn window(app: &AppHandle, a: &Value) -> Result<tauri::WebviewWindow, String> {
    use tauri::Manager;
    let label = a.get("w").and_then(Value::as_str).unwrap_or("");
    app.get_webview_window(label).ok_or_else(|| format!("no window '{label}'"))
}

/// Called for each new window, before anybody can drop something on it.
pub fn heed(app: &AppHandle, a: &Value) -> Result<Value, String> {
    system::heed(app, a).map(|_| Value::Null)
}

/// The paths of the drop (or, with `paste`, of the files on the clipboard) that the page is holding.
pub fn paths(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let paste = a.get("paste").and_then(Value::as_bool).unwrap_or(false);
    Ok(json!(system::paths(app, a, paste)?))
}

#[cfg(target_os = "macos")]
pub(super) mod system {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::{NSArray, NSString, NSURL};
    use serde_json::Value;
    use tauri::AppHandle;

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        static NSPasteboardNameDrag: &'static NSString;
        static NSPasteboardNameGeneral: &'static NSString;
    }

    pub fn heed(_: &AppHandle, _: &Value) -> Result<(), String> {
        Ok(())
    }

    /// The files on a pasteboard, in its order.
    pub fn on_board(name: &NSString) -> Vec<String> {
        let Some(class) = AnyClass::get(c"NSPasteboard") else { return vec![] };
        // SAFETY: messages with the types of their header; a board of that name is made when there is none.
        unsafe {
            let board: Retained<AnyObject> = msg_send![class, pasteboardWithName: name];
            let items: Option<Retained<NSArray<AnyObject>>> = msg_send![&*board, pasteboardItems];
            items.iter().flat_map(|l| l.iter()).filter_map(|item| {
                let url: Option<Retained<NSString>> = msg_send![&*item, stringForType: &*NSString::from_str("public.file-url")];
                let url = NSURL::URLWithString(&*url?)?;
                Some(url.filePathURL().unwrap_or(url).path()?.to_string())
            }).collect()
        }
    }

    pub fn paths(_: &AppHandle, _: &Value, paste: bool) -> Result<Vec<String>, String> {
        #[cfg(feature = "drive")]
        if !paste {
            if let Some(name) = super::super::try_drop::BOARD.lock().unwrap().as_deref() {
                return Ok(on_board(&NSString::from_str(name))); // a test's own board: nobody else's drag is read or changed
            }
        }
        // SAFETY: constants of AppKit.
        Ok(on_board(unsafe { if paste { NSPasteboardNameGeneral } else { NSPasteboardNameDrag } }))
    }
}

#[cfg(windows)]
mod system {
    use std::collections::HashMap;
    use std::sync::{Condvar, Mutex};
    use std::time::Duration;

    use serde_json::Value;
    use tauri::AppHandle;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2};
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    /// (window, number of the drop) -> its paths
    static TOLD: Mutex<Option<HashMap<(String, u64), Vec<String>>>> = Mutex::new(None);
    static NEWS: Condvar = Condvar::new();

    /// The number of the drop, when the message is ours: a text (bridge/drops.js says why) that holds an object.
    fn number(message: &str) -> Option<u64> {
        let text: String = serde_json::from_str(message).ok()?;
        serde_json::from_str::<Value>(&text).ok()?.get("akronFiles")?.as_u64()
    }

    pub fn heed(app: &AppHandle, a: &Value) -> Result<(), String> {
        let w = super::window(app, a)?;
        let label = w.label().to_string();
        w.with_webview(move |view| {
            // SAFETY: on the thread of the WebView, with objects it gave us.
            let r = unsafe {
                (|| -> windows::core::Result<()> {
                    let core = view.controller().CoreWebView2()?;
                    let mut token = 0i64;
                    core.add_WebMessageReceived(
                        &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                            let Some(args) = args else { return Ok(()) };
                            let mut text = PWSTR::null();
                            args.WebMessageAsJson(&mut text)?;
                            let Some(n) = number(&take_pwstr(text)) else { return Ok(()) };
                            let mut paths = vec![];
                            let objects = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().and_then(|a| a.AdditionalObjects());
                            if let Err(e) = &objects {
                                eprintln!("[system] dropped files: WebView2 gave no objects: {e}");
                            }
                            if let Ok(list) = objects {
                                let mut count = 0;
                                list.Count(&mut count)?;
                                for i in 0..count {
                                    let mut path = PWSTR::null();
                                    paths.push(match list.GetValueAtIndex(i).and_then(|o| o.cast::<ICoreWebView2File>()).and_then(|f| f.Path(&mut path)) {
                                        Ok(()) => take_pwstr(path),
                                        Err(e) => {
                                            eprintln!("[system] dropped files: number {i} has no place: {e}");
                                            String::new() // its place counts
                                        }
                                    });
                                }
                            }
                            TOLD.lock().unwrap().get_or_insert_with(HashMap::new).insert((label.clone(), n), paths);
                            NEWS.notify_all();
                            Ok(())
                        })),
                        &mut token,
                    )
                })()
            };
            if let Err(e) = r {
                eprintln!("[system] paths of dropped files: {e}");
            }
        })
        .map_err(|e| e.to_string())
    }

    pub fn paths(_: &AppHandle, a: &Value, _: bool) -> Result<Vec<String>, String> {
        let key = (a.get("w").and_then(Value::as_str).unwrap_or("").to_string(), a.get("n").and_then(Value::as_u64).ok_or("a number is needed")?);
        let told = TOLD.lock().unwrap();
        let (mut told, _) = NEWS
            .wait_timeout_while(told, Duration::from_secs(3), |t| !t.as_ref().is_some_and(|t| t.contains_key(&key)))
            .unwrap();
        told.as_mut().and_then(|t| t.remove(&key)).ok_or_else(|| "WebView2 did not say where the files lie".into())
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::sync::Mutex;

    use gtk::glib;
    use gtk::prelude::*;
    use serde_json::Value;
    use tauri::AppHandle;

    static LAST: Mutex<Vec<String>> = Mutex::new(Vec::new());

    fn files(uris: &[glib::GString]) -> Vec<String> {
        uris.iter().filter_map(|u| glib::filename_from_uri(u).ok()).map(|(p, _)| p.to_string_lossy().into_owned()).collect()
    }

    pub fn heed(app: &AppHandle, a: &Value) -> Result<(), String> {
        super::window(app, a)?
            .with_webview(|view| {
                view.inner().connect_drag_data_received(|_, _, _, _, data, _, _| {
                    let list = files(&data.uris());
                    if !list.is_empty() {
                        *LAST.lock().unwrap() = list;
                    }
                });
            })
            .map_err(|e| e.to_string())
    }

    pub fn paths(app: &AppHandle, _: &Value, paste: bool) -> Result<Vec<String>, String> {
        if !paste {
            return Ok(std::mem::take(&mut *LAST.lock().unwrap())); // each drag names its files anew
        }
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).request_uris(move |_, uris| {
                let _ = tx.send(files(uris));
            });
        })
        .map_err(|e| e.to_string())?;
        rx.recv_timeout(std::time::Duration::from_secs(3)).map_err(|_| "the clipboard did not answer".into())
    }
}
