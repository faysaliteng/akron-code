//! Linux: WebKitGTK. Written after its documentation and type-checked, not tried on a computer yet.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use gtk::prelude::*;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview, Wry};
use webkit2gtk::{
    PrintOperation, PrintOperationExt, PrintOperationResponse, SettingsExt, SnapshotOptions, SnapshotRegion, UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime,
    WebView, WebViewExt,
};

use super::{flag, heard, number, on_main, text, texts, Frame, Paper, Way};

type Answer<T> = Result<T, String>;
const WORLD: &str = "akron-page";

thread_local! {
    static VIEWS: RefCell<HashMap<String, WebView>> = RefCell::default();
    static HIT: RefCell<HashMap<String, (Instant, Value)>> = RefCell::default();
    static OPEN: RefCell<HashMap<u64, (gtk::MessageDialog, i32)>> = RefCell::default();
}
const NEVER: Option<&gtk::gio::Cancellable> = None;

fn on_view<T: Send + 'static>(app: &AppHandle, label: &str, f: impl FnOnce(&WebView) -> Answer<T> + Send + 'static) -> Answer<T> {
    let label = label.to_string();
    on_main(app, move |_| {
        let view = VIEWS.with_borrow(|v| v.get(&label).cloned()).ok_or_else(|| format!("no window {label}"))?;
        f(&view)
    })?
}
fn later<T: Send + 'static>(app: &AppHandle, label: &str, f: impl FnOnce(&WebView, mpsc::Sender<Answer<T>>) -> Answer<()> + Send + 'static) -> Answer<T> {
    let (tx, rx) = mpsc::channel();
    on_view(app, label, move |v| f(v, tx))?;
    rx.recv().map_err(|_| "the window was closed".to_string())?
}

pub fn begin() {}

pub fn attach(w: &Webview<Wry>) {
    let (app, label) = (w.app_handle().clone(), w.label().to_string());
    let done = w.with_webview(move |p| {
        let view = p.inner();
        if let Some(m) = view.user_content_manager() {
            m.register_script_message_handler_in_world("akronPage", WORLD);
            let own = label.clone();
            m.connect_script_message_received(Some("akronPage"), move |_, r| {
                if let Some(m) = r.js_value().and_then(|v| serde_json::from_str(&v.to_string()).ok()) {
                    heard(&app, &own, &m);
                }
            });
            // WebKitGTK gives a page's keys and clicks to nobody else either; the script tells of those a person made.
            let script = format!("globalThis.__akronInput = true;\n{}", super::EVENTS_JS);
            m.add_script(&UserScript::for_world(&script, UserContentInjectedFrames::AllFrames, UserScriptInjectionTime::Start, WORLD, &[], &[]));
        }
        let own = label.clone();
        view.connect_context_menu(move |_, _, _, _| {
            let found = HIT.with_borrow_mut(|h| h.remove(&own)).filter(|(at, _)| at.elapsed() < Duration::from_secs(3));
            let Some((_, mut params)) = found else { return false };
            if let Some(p) = params.as_object_mut() {
                p.remove("word");
            }
            crate::ops::event("page", "menu", json!({ "label": own, "params": params }));
            true
        });
        let own = label.clone();
        view.connect_load_failed(move |_, _, url, e| {
            crate::ops::event("page", "failed", json!({ "label": own, "domain": "net", "code": chromium(e), "text": e.message(), "url": url }));
            false
        });
        let own = label.clone();
        view.connect_destroy(move |_| drop(VIEWS.with_borrow_mut(|v| v.remove(&own))));
        VIEWS.with_borrow_mut(|v| v.insert(label, view));
    });
    if let Err(e) = done {
        eprintln!("[page] {e}");
    }
}
/// The reason in Chromium's numbers.
fn chromium(e: &gtk::glib::Error) -> i32 {
    use gtk::gio::{IOErrorEnum, ResolverError};
    if e.matches(webkit2gtk::NetworkError::Cancelled) {
        return -3;
    }
    if e.matches(webkit2gtk::NetworkError::FileDoesNotExist) {
        return -6;
    }
    if e.kind::<ResolverError>().is_some() {
        return -105;
    }
    match e.kind::<IOErrorEnum>() {
        Some(IOErrorEnum::ConnectionRefused) => -102,
        Some(IOErrorEnum::TimedOut) => -118,
        Some(IOErrorEnum::HostNotFound) => -105,
        Some(IOErrorEnum::NetworkUnreachable | IOErrorEnum::HostUnreachable) => -106,
        Some(IOErrorEnum::NotFound) => -6,
        _ => -2,
    }
}

pub fn hit(label: &str, params: &Value) {
    HIT.with_borrow_mut(|h| h.insert(label.to_string(), (Instant::now(), params.clone())));
}
/// wry answers at once and does not say for which frame it asks, so `Way::Ask` is answered by `may_open`.
pub fn frame() -> Frame {
    let _ = |w: Way| matches!(w, Way::Ask);
    Frame::Top
}
pub fn decided(_: &AppHandle, _: u64, _: bool) -> Answer<()> {
    Ok(())
}

pub fn edit(app: &AppHandle, label: &str, cmd: &str, words: &str) -> Answer<Value> {
    let name = match cmd {
        "insert" => {
            let words = words.to_string();
            return on_view(app, label, move |v| {
                v.execute_editing_command_with_argument("InsertText", &words);
                Ok(Value::Null)
            });
        }
        "undo" => "Undo",
        "redo" => "Redo",
        "cut" => "Cut",
        "copy" => "Copy",
        "paste" => "Paste",
        "pasteAndMatchStyle" => "PasteAsPlainText",
        "delete" => "Delete",
        "selectAll" => "SelectAll",
        _ => return Err(format!("unknown command {cmd}")),
    };
    on_view(app, label, move |v| {
        v.execute_editing_command(name);
        Ok(Value::Null)
    })
}

/// WebKitGTK compiles a block list before a page may have it. The crate has no names of its own for these calls.
fn block(v: &WebView, rules: String, tx: mpsc::Sender<Answer<()>>) -> Answer<()> {
    use gtk::glib::translate::{from_glib_full, ToGlibPtr};
    use gtk::{gio, glib};
    use webkit2gtk::ffi::*;
    struct Wait(webkit2gtk::UserContentManager, mpsc::Sender<Answer<()>>);
    unsafe extern "C" fn done(store: *mut glib::gobject_ffi::GObject, r: *mut gio::ffi::GAsyncResult, wait: glib::ffi::gpointer) {
        // SAFETY: `wait` is the box made below, given back once; the filter is ours until the manager holds it.
        unsafe {
            let Wait(manager, tx) = *Box::from_raw(wait.cast::<Wait>());
            let mut error = std::ptr::null_mut();
            let filter = webkit_user_content_filter_store_save_finish(store.cast(), r, &mut error);
            let _ = tx.send(if filter.is_null() {
                let e: glib::Error = from_glib_full(error);
                Err(format!("the page's block list was refused: {}", e.message()))
            } else {
                webkit_user_content_manager_add_filter(manager.to_glib_none().0, filter);
                webkit_user_content_filter_unref(filter);
                Ok(())
            });
        }
    }
    let manager = v.user_content_manager().ok_or("the page takes no block list")?;
    let folder = glib::user_cache_dir().join("akron-page-rules");
    let rules = glib::Bytes::from_owned(rules.into_bytes());
    // SAFETY: the store holds itself until `done` was called.
    unsafe {
        let store = webkit_user_content_filter_store_new(folder.to_glib_none().0);
        let wait = Box::into_raw(Box::new(Wait(manager, tx)));
        webkit_user_content_filter_store_save(store, c"akron-page".as_ptr(), rules.to_glib_none().0, std::ptr::null_mut(), Some(done), wait.cast());
        glib::gobject_ffi::g_object_unref(store.cast());
    }
    Ok(())
}

pub fn load(app: &AppHandle, label: &str, a: &Value) -> Answer<Value> {
    let (url, rules, behind) = (text(a, "url").to_string(), text(a, "rules").to_string(), flag(a, "behind", false));
    if !rules.is_empty() {
        later(app, label, move |v, tx| block(v, rules, tx))?;
    }
    on_view(app, label, move |v| {
        if let Some(s) = WebViewExt::settings(v) {
            s.set_allow_file_access_from_file_urls(false);
        }
        if behind {
            if let Some(w) = v.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok()) {
                w.set_skip_taskbar_hint(true);
                w.set_skip_pager_hint(true);
                w.set_accept_focus(false);
                w.show();
                w.move_(-30000, 100);
            }
        }
        v.load_uri(&url);
        Ok(Value::Null)
    })
}

pub fn eval(app: &AppHandle, label: &str, code: &str, expr: bool) -> Answer<Value> {
    let body = if expr {
        format!("const v = await (\n{code}\n); return v === undefined ? 'null' : (JSON.stringify(v) ?? 'null');")
    } else {
        format!("const v = await (0, eval)({}); return v === undefined ? 'null' : (JSON.stringify(v) ?? 'null');", json!(code))
    };
    let got: String = later(app, label, move |v, tx| {
        v.call_async_javascript_function(&body, None, None, None, NEVER, move |r| {
            let _ = tx.send(r.map(|v| v.to_string()).map_err(|e| e.message().to_string()));
        });
        Ok(())
    })?;
    Ok(serde_json::from_str(&got).unwrap_or(Value::Null))
}

pub fn capture(app: &AppHandle, label: &str, rect: Option<&Value>) -> Answer<Value> {
    let rect = rect.map(|r| ["x", "y", "width", "height"].map(|k| number(r, k).unwrap_or(0.0).max(0.0)));
    let png: Vec<u8> = later(app, label, move |v, tx| {
        v.snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, NEVER, move |r| {
            let _ = tx.send(r.map_err(|e| e.message().to_string()).and_then(|s| picture(&s, rect)));
        });
        Ok(())
    })?;
    Ok(json!({ "png": super::encode(&png) }))
}
fn picture(whole: &gtk::cairo::Surface, rect: Option<[f64; 4]>) -> Answer<Vec<u8>> {
    use gtk::cairo::{Context, Format, ImageSurface};
    let e = |x: gtk::cairo::Error| x.to_string();
    let whole = ImageSurface::try_from(whole.clone()).map_err(|_| "no picture of the page")?;
    let mut out = Vec::new();
    match rect.filter(|r| r[2] > 0.0 && r[3] > 0.0) {
        None => whole.write_to_png(&mut out).map_err(|e| e.to_string())?,
        Some([x, y, w, h]) => {
            let (sx, sy) = whole.device_scale();
            let part = ImageSurface::create(Format::ARgb32, (w * sx).round() as i32, (h * sy).round() as i32).map_err(e)?;
            part.set_device_scale(sx, sy);
            let c = Context::new(&part).map_err(e)?;
            c.set_source_surface(&whole, -x, -y).map_err(e)?;
            c.paint().map_err(e)?;
            drop(c);
            part.write_to_png(&mut out).map_err(|e| e.to_string())?;
        }
    }
    Ok(out)
}

pub fn pdf(app: &AppHandle, label: &str, p: &Paper) -> Answer<Vec<u8>> {
    let file = super::temp_file("pdf")?;
    let uri = gtk::glib::filename_to_uri(&file, None).map_err(|e| e.message().to_string())?.to_string();
    let (w, h, m, scale, colours) = (p.width, p.height, p.margins, p.scale, p.background);
    let done = later(app, label, move |v, tx| {
        use gtk::Unit::Points;
        if let Some(s) = WebViewExt::settings(v) {
            s.set_print_backgrounds(colours);
        }
        let sheet = gtk::PageSetup::new();
        sheet.set_paper_size(&gtk::PaperSize::new_custom("akron", "Akron", w, h, Points));
        sheet.set_top_margin(m[0], Points);
        sheet.set_right_margin(m[1], Points);
        sheet.set_bottom_margin(m[2], Points);
        sheet.set_left_margin(m[3], Points);
        let how = gtk::PrintSettings::new();
        // GTK finds its file printer by its translated name, and takes the first one that writes files for an unknown one.
        how.set_printer("Print to File");
        how.set("output-uri", Some(&uri));
        how.set("output-file-format", Some("pdf"));
        how.set_scale(scale * 100.0);
        let op = PrintOperation::new(v);
        op.set_page_setup(&sheet);
        op.set_print_settings(&how);
        let failed = tx.clone();
        op.connect_failed(move |_, e| drop(failed.send(Err(e.message().to_string()))));
        // The operation holds itself until it has ended.
        let own = op.clone();
        op.connect_finished(move |_| {
            let _ = &own;
            let _ = tx.send(Ok(()));
        });
        op.print();
        Ok(())
    });
    let bytes = done.and_then(|()| std::fs::read(&file).map_err(|e| format!("no PDF was made: {e}")));
    let _ = std::fs::remove_file(&file);
    bytes
}
pub fn print(app: &AppHandle, label: &str) -> Answer<()> {
    on_view(app, label, |v| {
        let parent = v.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok());
        match PrintOperation::new(v).run_dialog(parent.as_ref()) {
            PrintOperationResponse::Print => Ok(()),
            _ => Err("cancelled".into()),
        }
    })
}

// ---- dialogs

/// The window of files is the dialog plugin's, which is GTK's own.
pub fn open(app: &AppHandle, a: &Value) -> Answer<Value> {
    crate::host::dialog_open(app, a)
}
pub fn save(app: &AppHandle, a: &Value) -> Answer<Value> {
    crate::host::dialog_save(app, a)
}

pub fn message(app: &AppHandle, a: &Value) -> Answer<Value> {
    let (a, id) = (a.clone(), a.get("id").and_then(Value::as_u64).unwrap_or(0));
    let cancel = number(&a, "cancelId").unwrap_or(0.0) as i32;
    let (tx, rx) = mpsc::channel();
    on_main(app, move |app| {
        let parent = app.get_webview_window(text(&a, "parent")).filter(|w| w.is_visible().unwrap_or(false)).and_then(|w| w.gtk_window().ok());
        let kind = match text(&a, "type") {
            "error" => gtk::MessageType::Error,
            "warning" => gtk::MessageType::Warning,
            "question" => gtk::MessageType::Question,
            "none" => gtk::MessageType::Other,
            _ => gtk::MessageType::Info,
        };
        let d = gtk::MessageDialog::new(parent.as_ref(), gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT, kind, gtk::ButtonsType::None, text(&a, "message"));
        d.set_title(if text(&a, "title").is_empty() { "Akron Code" } else { text(&a, "title") });
        d.set_secondary_text(Some(text(&a, "detail")).filter(|t| !t.is_empty()));
        let mut names = texts(&a, "buttons");
        if names.is_empty() {
            names.push("OK".into());
        }
        for (i, name) in names.iter().enumerate() {
            d.add_button(name, gtk::ResponseType::Other(i as u16));
        }
        if let Some(i) = number(&a, "defaultId").filter(|i| *i >= 0.0 && (*i as usize) < names.len()) {
            d.set_default_response(gtk::ResponseType::Other(i as u16));
        }
        let check = Some(text(&a, "checkboxLabel")).filter(|t| !t.is_empty()).map(|t| {
            let c = gtk::CheckButton::with_label(t);
            c.set_active(flag(&a, "checkboxChecked", false));
            d.content_area().add(&c);
            c.show();
            c
        });
        d.connect_response(move |d, r| {
            OPEN.with_borrow_mut(|o| o.remove(&id));
            let i = if let gtk::ResponseType::Other(i) = r { i32::from(i) } else { cancel };
            let _ = tx.send((i, check.as_ref().is_some_and(|c| c.is_active())));
            d.close();
        });
        OPEN.with_borrow_mut(|o| o.insert(id, (d.clone(), cancel)));
        d.show();
    })?;
    let (response, checked) = rx.recv().map_err(|_| "the window was closed".to_string())?;
    Ok(json!({ "response": response, "checkboxChecked": checked }))
}
pub fn close_dialog(app: &AppHandle, id: u64) -> Answer<()> {
    on_main(app, move |_| {
        let open = OPEN.with_borrow(|o| o.get(&id).cloned());
        if let Some((d, cancel)) = open {
            d.response(gtk::ResponseType::Other(cancel as u16));
        }
    })
}

#[cfg(feature = "drive")]
pub fn test(_: &AppHandle, _: &str, _: &Value) -> Answer<Value> {
    Err("not on this system".into())
}
