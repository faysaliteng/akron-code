//! Linux: WebKitGTK. Written after its documentation and type-checked; GitHub's machine is the first that runs it.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::mpsc;

use gtk::prelude::*;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview, Wry};
use webkit2gtk::{
    PrintOperation, PrintOperationExt, PrintOperationResponse, SettingsExt, SnapshotOptions, SnapshotRegion, URIRequestExt, URIResponseExt, UserContentInjectedFrames, UserContentManagerExt, UserScript,
    UserScriptInjectionTime, WebResource, WebResourceExt, WebView, WebViewExt,
};

use super::{flag, heard, number, on_main, text, texts, Frame, Paper, Way};

type Answer<T> = Result<T, String>;
const WORLD: &str = "akron-page";

thread_local! {
    static VIEWS: RefCell<HashMap<String, WebView>> = RefCell::default();
    static OPEN: RefCell<HashMap<u64, (gtk::MessageDialog, i32)>> = RefCell::default();
    static MENU: RefCell<Option<gtk::Menu>> = const { RefCell::new(None) };
}
const NEVER: Option<&gtk::gio::Cancellable> = None;

pub fn known(label: &str) -> bool {
    VIEWS.with_borrow(|v| v.contains_key(label))
}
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
        // The microphone: WebKitGTK has it switched off, and then the page is not even asked. Who may use it is decided by
        // the app's own rule (host.rs, `permission`).
        if let Some(s) = WebViewExt::settings(&view) {
            s.set_enable_media_stream(true);
            #[cfg(feature = "drive")]
            if super::made_up_microphone() {
                s.set_enable_mock_capture_devices(true);
            }
            if super::own(&label) {
                without(&s, &[c"GetUserMediaRequiresFocus"]);
            }
            // Since 2.54 WebKitGTK draws anew only what has changed. A window that lets the desktop shine through then lacks
            // whatever has no layer of its own (seen on Kali); there everything is drawn, as it was before.
            if view.background_color().alpha() < 1.0 {
                without(&s, &[c"PropagateDamagingInformation", c"UseDamagingInformationForCompositing", c"UnifyDamagedRegions"]);
            }
        }
        if let Some(c) = view.context() {
            spelling::begin(&c);
        }
        if let Some(m) = view.user_content_manager() {
            if super::own(&label) {
                m.add_script(&UserScript::new(include_str!("../../../bridge/mic-linux.js"), UserContentInjectedFrames::TopFrame, UserScriptInjectionTime::Start, &[], &[]));
            }
            // Tauri listens to every message of the usual kind, whatever its name, and answers one that is not its own with an
            // error in the page's console. That error came back here as a message, and so on without an end. The kind that
            // can be answered has a signal of its own, which Tauri does not hear.
            m.register_script_message_handler_with_reply("akronPage", Some(WORLD));
            let own = label.clone();
            m.connect_local("script-message-with-reply-received::akronPage", false, move |v| {
                if let Some(m) = v.get(1).and_then(|v| v.get::<javascriptcore::Value>().ok()).and_then(|v| serde_json::from_str(&v.to_string()).ok()) {
                    heard(&app, &own, &m);
                }
                Some(false.to_value())
            });
            // WebKitGTK gives a page's keys and clicks to nobody else either; the script tells of those a person made.
            let script = format!("globalThis.__akronInput = globalThis.__akronWords = true;\n{}", super::EVENTS_JS);
            m.add_script(&UserScript::for_world(&script, UserContentInjectedFrames::AllFrames, UserScriptInjectionTime::Start, WORLD, &[], &[]));
        }
        if !super::own(&label) {
            decide(&view, &label);
        }
        let own = label.clone();
        view.connect_context_menu(move |_, _, _, _| super::menu(&own));
        let own = label.clone();
        view.connect_load_failed(move |_, _, url, e| {
            crate::ops::event("page", "failed", json!({ "label": own, "domain": "net", "code": chromium(e), "text": e.message(), "url": url }));
            false
        });
        // The page's process has ended: the page stays white until the back end loads it again (electron/renderer-recovery.js).
        let own = label.clone();
        view.connect_web_process_terminated(move |_, _| crate::host::page_gone(&own));
        let own = label.clone();
        view.connect_resource_load_started(move |v, r, q| {
            let wants = q.http_headers().and_then(|h| h.one("Accept")).map(|a| a.to_string()).unwrap_or_default();
            watch(&own, v, r, q.http_method().map(|m| m.to_string()).unwrap_or_default(), wants);
        });
        let own = label.clone();
        view.connect_destroy(move |_| drop(VIEWS.with_borrow_mut(|v| v.remove(&own))));
        VIEWS.with_borrow_mut(|v| v.insert(label, view));
    });
    if let Err(e) = done {
        eprintln!("[page] {e}");
    }
}
/// Switches rules of WebKit off. The calls are there since 2.42, and the app runs on 2.40: so each is looked for first.
fn without(s: &webkit2gtk::Settings, names: &[&std::ffi::CStr]) {
    use gtk::glib::translate::ToGlibPtr;
    use std::ffi::{c_char, c_int, c_void, CStr};
    type P = *mut c_void;
    extern "C" {
        fn dlsym(library: P, name: *const c_char) -> P;
    }
    let own: *mut webkit2gtk::ffi::WebKitSettings = s.to_glib_none().0;
    // SAFETY: the types are those of WebKitSettings.h and WebKitFeature.h; the list is ours and is given back, its entries
    // live as long as it does; `own` is a living object, and this is the main thread.
    unsafe {
        let of = |name: &CStr| Some(dlsym(std::ptr::null_mut(), name.as_ptr())).filter(|p| !p.is_null());
        let (Some(all), Some(count), Some(get), Some(name), Some(set), Some(done)) = (
            of(c"webkit_settings_get_all_features"),
            of(c"webkit_feature_list_get_length"),
            of(c"webkit_feature_list_get"),
            of(c"webkit_feature_get_identifier"),
            of(c"webkit_settings_set_feature_enabled"),
            of(c"webkit_feature_list_unref"),
        ) else {
            return;
        };
        let all: extern "C" fn() -> P = std::mem::transmute(all);
        let count: extern "C" fn(P) -> usize = std::mem::transmute(count);
        let get: extern "C" fn(P, usize) -> P = std::mem::transmute(get);
        let name: extern "C" fn(P) -> *const c_char = std::mem::transmute(name);
        let set: extern "C" fn(P, P, c_int) = std::mem::transmute(set);
        let done: extern "C" fn(P) = std::mem::transmute(done);
        let list = all();
        if list.is_null() {
            return;
        }
        for i in 0..count(list) {
            let f = get(list, i);
            let id = name(f);
            if !id.is_null() && names.contains(&CStr::from_ptr(id)) {
                set(own.cast(), f, 0);
            }
        }
        done(list);
    }
}
/// The reason in Chromium's numbers.
fn chromium(e: &gtk::glib::Error) -> i32 {
    use gtk::gio::{IOErrorEnum, ResolverError};
    if e.matches(webkit2gtk::NetworkError::Cancelled) || e.matches(webkit2gtk::PolicyError::FrameLoadInterruptedByPolicyChange) {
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

/// WebKitGTK puts its guesses only into its own menu, so the dictionaries it uses are asked directly.
pub fn misspelt(word: &str, tell: impl FnOnce(Option<Vec<String>>) + Send + 'static) {
    tell(spelling::guesses(word));
}
mod spelling {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::sync::OnceLock;
    use webkit2gtk::{WebContext, WebContextExt};

    /// The languages of the desktop as dictionaries name them ("de_CH", then "de"); English where it names none.
    fn languages() -> Vec<String> {
        let mut l: Vec<String> = gtk::glib::language_names().iter().map(|n| n.to_string()).filter(|n| n != "C" && n != "POSIX" && !n.contains(['.', '@'])).collect();
        l.dedup();
        if l.is_empty() {
            l.push("en_US".into());
        }
        l
    }
    pub fn begin(c: &WebContext) {
        let l = languages();
        c.set_spell_checking_languages(&l.iter().map(String::as_str).collect::<Vec<_>>());
        c.set_spell_checking_enabled(true);
    }

    extern "C" {
        fn dlopen(name: *const c_char, how: c_int) -> *mut c_void;
        fn dlsym(library: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    /// Enchant, the library that WebKitGTK itself asks (each of its packages needs it, so it is there without a word of ours).
    struct Enchant {
        check: unsafe extern "C" fn(*mut c_void, *const c_char, isize) -> c_int,
        suggest: unsafe extern "C" fn(*mut c_void, *const c_char, isize, *mut usize) -> *mut *mut c_char,
        free: unsafe extern "C" fn(*mut c_void, *mut *mut c_char),
        dictionaries: Vec<*mut c_void>,
    }
    // SAFETY: used on the main thread only (page.rs, `menu`), and the dictionaries live as long as the program.
    unsafe impl Send for Enchant {}
    unsafe impl Sync for Enchant {}

    fn enchant() -> Option<&'static Enchant> {
        static ONE: OnceLock<Option<Enchant>> = OnceLock::new();
        // SAFETY: the names and forms are those of enchant.h, the same in every 2.x; a name that is missing ends it.
        ONE.get_or_init(|| unsafe {
            let library = dlopen(c"libenchant-2.so.2".as_ptr(), 2); // RTLD_NOW
            if library.is_null() {
                return None;
            }
            let of = |name: &CStr| Some(dlsym(library, name.as_ptr())).filter(|p| !p.is_null());
            let begin: unsafe extern "C" fn() -> *mut c_void = std::mem::transmute(of(c"enchant_broker_init")?);
            let ask: unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_void = std::mem::transmute(of(c"enchant_broker_request_dict")?);
            let broker = begin();
            if broker.is_null() {
                return None;
            }
            let dictionaries: Vec<_> = languages().into_iter().filter_map(|l| CString::new(l).ok()).map(|l| ask(broker, l.as_ptr())).filter(|d| !d.is_null()).collect();
            Some(Enchant { check: std::mem::transmute(of(c"enchant_dict_check")?), suggest: std::mem::transmute(of(c"enchant_dict_suggest")?), free: std::mem::transmute(of(c"enchant_dict_free_string_list")?), dictionaries })
        })
        .as_ref()
        .filter(|e| !e.dictionaries.is_empty())
    }
    /// `None`: right in one of the languages, or there is no dictionary.
    pub fn guesses(word: &str) -> Option<Vec<String>> {
        let e = enchant()?;
        let (w, n) = (word.as_ptr().cast::<c_char>(), word.len() as isize);
        // SAFETY: the word is given with its length; each list goes back to the dictionary that made it.
        unsafe {
            if e.dictionaries.iter().any(|d| (e.check)(*d, w, n) <= 0) {
                return None;
            }
            let mut out: Vec<String> = vec![];
            for d in &e.dictionaries {
                let mut many = 0usize;
                let list = (e.suggest)(*d, w, n, &mut many);
                if list.is_null() {
                    continue;
                }
                for i in 0..many {
                    let g = CStr::from_ptr(*list.add(i)).to_string_lossy().into_owned();
                    if !out.contains(&g) {
                        out.push(g);
                    }
                }
                (e.free)(*d, list);
            }
            out.truncate(5);
            Some(out)
        }
    }
}

/// WebKitGTK tells of every request of a page and how it ended. The page's own knowledge (page-events.js) has no status
/// for much of it and does not hear of a failed `fetch`.
pub fn sees_requests(_: &str) -> bool {
    true
}
fn watch(label: &str, view: &WebView, r: &WebResource, method: String, wants: String) {
    use std::{cell::Cell, rc::Rc};
    let (main, over) = (view.main_resource().is_some_and(|m| m == *r), Rc::new(Cell::new(false)));
    let tell = {
        let label = label.to_string();
        move |r: &WebResource, error: Option<&gtk::glib::Error>| {
            if over.replace(true) {
                return; // a failure is told first, then the end
            }
            let answer = r.response();
            let told = answer.as_ref().map_or(0, |a| a.status_code());
            // A style sheet that is not there is given up after the server has said so: its answer says more than "cancelled".
            let error = error.filter(|_| told < 400);
            let status = if error.is_some() { 0 } else { told };
            // Of the app's own pages only what went wrong; a page that is being checked is counted in full.
            if error.is_none() && status < 400 && !super::contents().contains_key(&label) {
                return;
            }
            let url = r.uri().map(|u| u.chars().take(2000).collect::<String>()).unwrap_or_default();
            let kind = if main { "mainFrame" } else { asked_for(&wants, &url).unwrap_or_else(|| kind(answer.and_then(|a| a.mime_type()).as_deref().unwrap_or(""))) };
            // A file and the app's own addresses have no status; Chromium calls them 200.
            let status = if status == 0 && error.is_none() { 200 } else { status };
            crate::ops::event("page", "resource", json!({ "label": label, "url": url, "method": method, "type": kind, "status": status, "error": error.map(|e| json!({ "domain": "net", "code": chromium(e) })), "cached": false }));
        }
    };
    let failed = tell.clone();
    r.connect_failed(move |r, e| failed(r, Some(e)));
    r.connect_finished(move |r| tell(r, None));
}
/// What a request was for, by what it accepts or by its name. A picture that is not there comes back as text.
fn asked_for(wants: &str, url: &str) -> Option<&'static str> {
    let name = url.split(['?', '#']).next().unwrap_or("");
    let end = name.rsplit('/').next().and_then(|n| n.rsplit_once('.')).map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    Some(match end.as_str() {
        _ if wants.starts_with("text/css") => "stylesheet",
        _ if wants.starts_with("image/") => "image",
        "css" => "stylesheet",
        "js" | "mjs" => "script",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "ico" => "image",
        "woff" | "woff2" | "ttf" | "otf" => "font",
        "mp3" | "mp4" | "webm" | "ogg" | "wav" | "m4a" => "media",
        _ => return None,
    })
}
/// WebKitGTK does not say what a request was for; what came says it well enough.
fn kind(mime: &str) -> &'static str {
    match mime.split('/').next().unwrap_or("") {
        "image" => "image",
        "audio" | "video" => "media",
        "font" => "font",
        _ if mime == "text/css" => "stylesheet",
        _ if mime.ends_with("javascript") => "script",
        _ if mime == "text/html" => "subFrame",
        _ if mime.ends_with("json") || mime == "text/plain" => "xhr",
        _ => "other",
    }
}
pub fn frame() -> Frame {
    Frame::Top
}
/// A page from elsewhere is asked about in `decide` below; wry's own answer, which cannot wait, is taken away there.
pub fn hold(_: &str, _: &tauri::Url) -> Option<bool> {
    None
}

thread_local! {
    /// The questions to the back end that are open: where the page wants to go.
    static WAITS: RefCell<HashMap<u64, (webkit2gtk::PolicyDecision, WebView, String, String)>> = RefCell::default();
    /// By window: the address that was refused though a frame of the page may have asked for it.
    static REFUSED: RefCell<HashMap<String, String>> = RefCell::default();
}
/// Electron's `will-navigate` and `will-redirect`: the back end says whether the page may leave, and WebKitGTK waits for it.
fn decide(view: &WebView, label: &str) {
    use gtk::glib::{gobject_ffi::*, translate::IntoGlib};
    use std::ptr::null_mut;
    use webkit2gtk::{LoadEvent, NavigationPolicyDecision, NavigationPolicyDecisionExt, PolicyDecisionExt, PolicyDecisionType};
    // SAFETY: a living object of this kind; wry has connected one handler to this signal (its answer for every navigation), and it stays shut.
    unsafe {
        let (it, id) = (view.as_ptr().cast(), g_signal_lookup(c"decide-policy".as_ptr(), view.type_().into_glib()));
        // One by one: `g_signal_handlers_block_matched` takes a search by the signal alone only since GLib 2.78, and does nothing before.
        loop {
            let one = g_signal_handler_find(it, G_SIGNAL_MATCH_ID | G_SIGNAL_MATCH_UNBLOCKED, id, 0, null_mut(), null_mut(), null_mut());
            if one == 0 {
                break;
            }
            g_signal_handler_block(it, one);
        }
    }
    let own = label.to_string();
    view.connect_decide_policy(move |v, d, kind| {
        if kind != PolicyDecisionType::NavigationAction {
            return false;
        }
        let Some(mut action) = d.downcast_ref::<NavigationPolicyDecision>().and_then(|d| d.navigation_action()) else { return false };
        let Some(url) = action.request().and_then(|r| r.uri()).map(|u| u.to_string()) else { return false };
        match url.parse().ok().and_then(|u| super::way(&own, &u, Frame::Top)) {
            Some(Way::Shut) => d.ignore(),
            Some(Way::Ask) => {
                static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
                let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                WAITS.with_borrow_mut(|w| w.insert(id, (d.clone(), v.clone(), own.clone(), url.clone())));
                crate::ops::event("page", "navigate", json!({ "label": own, "id": id, "url": url, "redirect": action.is_redirect() }));
            }
            _ => d.use_(),
        }
        true
    });
    let own = label.to_string();
    view.connect_load_changed(move |v, e| {
        if matches!(e, LoadEvent::Started | LoadEvent::Redirected) && REFUSED.with_borrow_mut(|r| r.remove(&own)).is_some_and(|u| v.uri().as_deref() == Some(u.as_str())) {
            v.stop_loading();
        }
    });
}
pub fn decided(app: &AppHandle, id: u64, allow: bool) -> Answer<()> {
    use javascriptcore::ValueExt;
    use webkit2gtk::PolicyDecisionExt;
    on_main(app, move |_| {
        let Some((d, v, label, url)) = WAITS.with_borrow_mut(|w| w.remove(&id)) else { return };
        if allow {
            return d.use_();
        }
        // Electron asks for the whole page alone, and WebKitGTK does not say who wants to go. Without a frame in the page it
        // was the page. With one, the step begins, and it ends at once when it turns out to be the whole page's (`decide`).
        v.evaluate_javascript("Boolean(document.querySelector('iframe,frame,object,embed'))", Some(WORLD), None, NEVER, move |r| {
            if r.is_ok_and(|v| v.to_boolean()) {
                REFUSED.with_borrow_mut(|r| r.insert(label, url));
                d.use_();
            } else {
                d.ignore();
            }
        });
    })
}

pub fn edit(app: &AppHandle, label: &str, cmd: &str, words: &str) -> Answer<Value> {
    let name = match cmd {
        "insert" => {
            let words = words.to_string();
            // The word that the right click hit is marked only now (page-events.js, `caretWord`). When it is no longer there, nothing is written.
            return later(app, label, move |v, tx| {
                let view = v.clone();
                use javascriptcore::ValueExt;
                v.evaluate_javascript("__akronTakeWord()", Some(WORLD), None, NEVER, move |r| {
                    let there = r.is_ok_and(|v| v.to_boolean());
                    if there {
                        view.execute_editing_command_with_argument("InsertText", &words);
                    }
                    let _ = tx.send(if there { Ok(Value::Null) } else { Err("the word is no longer there".into()) });
                });
                Ok(())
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

/// A window that was never shown gives its page no size, and of such a page there is no picture. Under Electron it has the
/// size that it was made with.
fn with_size(v: &WebView) {
    if v.is_mapped() || v.allocated_width() > 1 {
        return;
    }
    if let Some(top) = v.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok()) {
        let (w, h) = top.size();
        v.realize();
        v.size_allocate(&gtk::Allocation::new(0, 0, w.max(1), h.max(1)));
    }
}

/// Shown, because a page that is not shown draws nothing by itself, and yet not to be seen: beyond every screen. A window
/// manager keeps a strip of each window on the screen, so it has no say about this one. Wayland gives a program no place to
/// choose: there the window is as clear as glass, and the mouse goes through it.
fn aside(w: &gtk::Window) {
    use gtk::gdk::prelude::DisplayExtManual;
    if w.display().backend().is_x11() {
        if !w.is_mapped() {
            w.realize();
            if let Some(d) = w.window() {
                d.set_override_redirect(true);
            }
        }
        w.move_(-30000, 100);
        w.show_all();
        w.move_(-30000, 100);
    } else {
        w.set_opacity(0.0);
        w.input_shape_combine_region(Some(&gtk::cairo::Region::create()));
        w.show_all();
    }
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
                aside(&w);
            }
        }
        with_size(v);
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
        with_size(v);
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

/// Opens a menu at the mouse and answers when it is closed. Until then the main thread goes on with everything else.
pub fn popup(app: &AppHandle, label: &str, template: &Value) -> Answer<Value> {
    let template = template.clone();
    let own = app.clone();
    later(app, label, move |v, tx| {
        let menu = gtk::Menu::new();
        rows(&own, &menu, &template);
        // The menu holds an own reference to its window until it is destroyed; a second one takes the place of the first.
        if let Some(old) = MENU.with_borrow_mut(|m| m.replace(menu.clone())) {
            shut(old);
        }
        menu.set_property("attach-widget", v.upcast_ref::<gtk::Widget>());
        menu.connect_selection_done(move |m| {
            let _ = tx.send(Ok(Value::Null));
            let ours = MENU.with_borrow_mut(|own| if own.as_ref() == Some(m) { own.take() } else { None });
            if let Some(m) = ours {
                gtk::glib::idle_add_local_once(move || shut(m)); // not while its own signal is still on the way
            }
        });
        let (at, mouse) = v.window().zip(v.display().default_seat().and_then(|s| s.pointer())).ok_or("the page is not on the screen")?;
        let (_, x, y, _) = at.device_position(&mouse);
        // Without an event of a button GTK takes the menu for one that nobody asked for, and the release of the right button
        // closes it again.
        let mut e = gtk::gdk::Event::new(gtk::gdk::EventType::ButtonPress);
        e.set_device(Some(&mouse));
        // SAFETY: an event of this kind was just made, so it is a GdkEventButton; nobody else has it yet.
        unsafe {
            use gtk::glib::translate::ToGlibPtrMut;
            let to: *mut gtk::gdk::ffi::GdkEvent = e.to_glib_none_mut().0;
            (*to.cast::<gtk::gdk::ffi::GdkEventButton>()).time = (gtk::glib::monotonic_time() / 1000) as u32;
        }
        menu.popup_at_rect(&at, &gtk::gdk::Rectangle::new(x, y, 1, 1), gtk::gdk::Gravity::SouthEast, gtk::gdk::Gravity::NorthWest, Some(&e));
        if !menu.is_visible() {
            if let Some(m) = MENU.with_borrow_mut(Option::take) {
                shut(m);
            }
            return Err("the menu could not be opened".into());
        }
        Ok(())
    })
}
fn shut(m: gtk::Menu) {
    // SAFETY: on the main thread, and nothing here uses the menu afterwards.
    unsafe { m.destroy() };
}
fn rows(app: &AppHandle, into: &gtk::Menu, template: &Value) {
    for v in template.as_array().into_iter().flatten().filter(|v| flag(v, "visible", true)) {
        let kind = text(v, "type");
        // As in Electron: one `&` marks the letter of the keyboard, two are one that is shown.
        let name = text(v, "label").replace("&&", "\u{1}").replace('&', "").replace('\u{1}', "&");
        let item: gtk::MenuItem = match kind {
            "separator" => gtk::SeparatorMenuItem::new().upcast(),
            "checkbox" | "radio" => {
                let i = gtk::CheckMenuItem::with_label(&name);
                i.set_draw_as_radio(kind == "radio");
                i.set_active(flag(v, "checked", false));
                i.upcast()
            }
            _ => gtk::MenuItem::with_label(&name),
        };
        item.set_sensitive(kind != "separator" && flag(v, "enabled", true));
        if let Some(sub) = v.get("submenu").filter(|s| s.is_array()) {
            let below = gtk::Menu::new();
            rows(app, &below, sub);
            item.set_submenu(Some(&below));
        } else if kind != "separator" {
            let (app, id) = (app.clone(), text(v, "id").to_string());
            item.connect_activate(move |_| crate::bridge::notify(&app, json!({ "t": "menu", "id": id })));
        }
        into.append(&item);
    }
    into.show_all();
}

/// What only a test build can do: a click and a key as the system would send them, inside this process alone.
#[cfg(feature = "drive")]
pub fn test(app: &AppHandle, label: &str, a: &Value) -> Answer<Value> {
    let a = a.clone();
    on_view(app, label, move |v| drive::test(v, &a))
}
#[cfg(feature = "drive")]
mod drive {
    use super::*;
    use gtk::gdk::{self, ffi};
    use gtk::glib::translate::{IntoGlib, IntoGlibPtr, ToGlibPtrMut};

    pub fn test(v: &WebView, a: &Value) -> Answer<Value> {
        let own = v.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok()).ok_or("no window")?;
        match text(a, "do") {
            // The process that draws this page ends, as in a crash.
            "crash" => {
                v.terminate_web_process();
                Ok(json!({ "ended": true }))
            }
            "rightClick" => {
                let (x, y) = (number(a, "x").unwrap_or(0.0), number(a, "y").unwrap_or(0.0));
                for kind in [gdk::EventType::ButtonPress, gdk::EventType::ButtonRelease] {
                    let (mut e, w) = event(v, kind)?;
                    let (_, left, top) = w.origin();
                    // SAFETY: an event of this kind was just made, so it is a GdkEventButton; nobody else has it yet.
                    unsafe {
                        let to: *mut ffi::GdkEvent = e.to_glib_none_mut().0;
                        let b = to.cast::<ffi::GdkEventButton>();
                        (*b).window = w.into_glib_ptr(); // the event gives it back when it is freed
                        ((*b).x, (*b).y) = (x, y);
                        ((*b).x_root, (*b).y_root) = (x + f64::from(left), y + f64::from(top));
                        (*b).button = 3;
                    }
                    e.set_device(gdk::Display::default().and_then(|d| d.default_seat()).and_then(|s| s.pointer()).as_ref());
                    v.event(&e);
                }
                Ok(json!({ "width": v.allocated_width(), "height": v.allocated_height() }))
            }
            "key" => {
                let sign = text(a, "key").chars().next().ok_or("no key")?;
                let value = gdk::keys::Key::from_unicode(sign);
                v.grab_focus();
                for kind in [gdk::EventType::KeyPress, gdk::EventType::KeyRelease] {
                    let (mut e, w) = event(v, kind)?;
                    let code = gdk::Display::default().and_then(|d| gdk::Keymap::for_display(&d)).and_then(|m| m.entries_for_keyval(*value).first().map(|k| k.keycode()));
                    // SAFETY: as above, a GdkEventKey.
                    unsafe {
                        let to: *mut ffi::GdkEvent = e.to_glib_none_mut().0;
                        let k = to.cast::<ffi::GdkEventKey>();
                        (*k).window = w.into_glib_ptr();
                        (*k).keyval = value.into_glib();
                        (*k).hardware_keycode = code.unwrap_or(0) as u16;
                    }
                    e.set_device(gdk::Display::default().and_then(|d| d.default_seat()).and_then(|s| s.keyboard()).as_ref());
                    v.event(&e);
                }
                Ok(Value::Null)
            }
            "clipboard" => Ok(json!(gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD).wait_for_text().map(|t| t.to_string()))),
            // The question that is open: what it says, its buttons with their keys; `press` takes one of them.
            "sheet" => {
                let Some((d, cancel)) = OPEN.with_borrow(|o| o.values().next().cloned()) else {
                    // The window of files is GTK's own.
                    let Some(f) = gtk::Window::list_toplevels().into_iter().find_map(|w| w.downcast::<gtk::FileChooserDialog>().ok().filter(|w| w.is_visible())) else { return Ok(Value::Null) };
                    if text(a, "press") == "cancel" {
                        f.response(gtk::ResponseType::Cancel);
                    }
                    return Ok(json!({ "class": "GtkFileChooserDialog", "said": [f.title().map(|t| t.to_string())], "name": f.current_name().map(|t| t.to_string()) }));
                };
                let buttons: Vec<(u16, gtk::Button)> = (0..20).filter_map(|i| Some((i, d.widget_for_response(gtk::ResponseType::Other(i))?.downcast().ok()?))).collect();
                let title = |b: &gtk::Button| b.label().map(|t| t.to_string()).unwrap_or_default();
                let said: Vec<Option<String>> = ["text", "secondary-text"].map(|p| d.property(p)).into();
                let first = d.default_widget().and_then(|w| w.downcast::<gtk::Button>().ok());
                let seen = json!({
                    "class": "GtkMessageDialog", "said": said, "default": first.as_ref().map(title).unwrap_or_default(),
                    "buttons": buttons.iter().map(|(i, b)| json!({ "title": title(b), "key": if i32::from(*i) == cancel { "\u{1b}" } else { "" } })).collect::<Vec<_>>(),
                });
                if let Some((_, b)) = buttons.iter().find(|(_, b)| !text(a, "press").is_empty() && title(b) == text(a, "press")) {
                    b.clicked();
                }
                Ok(seen)
            }
            // The open menu of the app: what stands in it, and one line of it chosen.
            "menu" => MENU.with_borrow(|m| {
                let Some(m) = m else { return Ok(Value::Null) };
                let all: Vec<gtk::MenuItem> = m.children().into_iter().filter_map(|c| c.downcast().ok()).collect();
                let names: Vec<String> = all.iter().map(|i| i.label().map(String::from).unwrap_or_default()).collect();
                if let Some(i) = a.get("choose").and_then(Value::as_str).and_then(|n| names.iter().position(|x| x == n)) {
                    let (m, item) = (m.clone(), all[i].clone());
                    gtk::glib::idle_add_local_once(move || m.activate_item(&item, true));
                }
                Ok(json!({ "names": names, "open": m.is_visible(), "width": m.allocated_width(), "height": m.allocated_height() }))
            }),
            "where" => {
                let (x, y) = own.position();
                Ok(json!({ "x": x, "y": y, "shown": own.is_visible(), "alpha": own.opacity(), "seen": null }))
            }
            other => Err(format!("unknown test {other}")),
        }
    }
    fn event(v: &WebView, kind: gdk::EventType) -> Answer<(gdk::Event, gdk::Window)> {
        Ok((gdk::Event::new(kind), v.window().ok_or("the page is not on the screen")?))
    }
}
