//! Windows, beyond what Tauri's own functions give (those are in host.rs): how solid a window is, its shape, its level
//! and desktops, its parent, showing it without taking the keyboard, and who this app is to the system. SwoopDive works
//! underneath the app's windows with these (electron/swoopdive-underneath.js, electron/computer-hud.js).
//! Node side: electron-shim/areas/window.js. Each system has its own file; macOS is the one that was tried.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Condvar, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};

#[cfg(target_os = "linux")]
#[path = "window/linux.rs"]
mod os;
#[cfg(target_os = "linux")]
pub use os::pass_through;
#[cfg(target_os = "macos")]
#[path = "window/mac.rs"]
mod os;
#[cfg(target_os = "windows")]
#[path = "window/win.rs"]
mod os;

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    match name {
        "start" => start(app),
        // What a window needs to be made with; `builder` takes it when `window.create` comes.
        "plan" => {
            plans(|all| all.insert(text(a, "label").into(), a.clone()));
            Ok(Value::Null)
        }
        // Only what is named changes; `null` is Electron's "none" (no parent).
        "look" => {
            let own = a.clone();
            on_window(app, text(a, "label"), move |w| os::look(w, &own))
        }
        "showInactive" => on_window(app, text(a, "label"), |w| os::show_inactive(w)).map(|()| Value::Null),
        // Developer tools. `on` missing: the other way round. Answers whether they are open, as far as the system says it.
        "tools" => {
            let on = flag(a, "on");
            tools(app, text(a, "label"), on).map(|open| json!(open))
        }
        "key" => {
            let (id, pass) = (number(a, "id").unwrap_or(0.0) as u64, flag(a, "pass").unwrap_or(false));
            on_main(app, move |_| os::key(id, pass)).map(|()| Value::Null)
        }
        "ended" => {
            *ENDED.0.lock().unwrap_or_else(|e| e.into_inner()) = true;
            ENDED.1.notify_all();
            Ok(Value::Null)
        }
        "serve" => serve(app, text(a, "scheme")).map(|()| Value::Null),
        // What the app's own pages keep: `cache`, or everything (Electron's default session).
        "clear" => {
            let (tx, rx) = std::sync::mpsc::channel();
            let cache = text(a, "what") == "cache";
            let label = app.webview_windows().into_keys().next().ok_or("no window is open")?;
            on_window(app, &label, move |w| os::clear(w, cache, tx))?;
            rx.recv_timeout(Duration::from_secs(30)).map_err(|_| "the store did not answer".to_string())??;
            Ok(Value::Null)
        }
        // No drawing by the graphics card, for a computer whose driver is broken (electron/gpu-safe.js). Before the first window.
        "software" => {
            SOFTWARE.store(true, Ordering::SeqCst);
            Ok(Value::Null)
        }
        "answer" => {
            answer(a);
            Ok(Value::Null)
        }
        #[cfg(feature = "drive")]
        "test" => {
            let own = a.clone();
            on_window(app, text(a, "label"), move |w| os::test(w, &own))
        }
        _ => Err(format!("not available in the Tauri build yet: window.{name}")),
    }
}

/// Once, before the first window: every window that comes is looked after from now on. The answer is what Electron's
/// `app` says about itself: the process and the name the system knows the windows' owner by.
fn start(app: &AppHandle) -> Result<Value, String> {
    static DONE: OnceLock<()> = OnceLock::new();
    if DONE.set(()).is_ok() {
        let plugin = tauri::plugin::Builder::<Wry>::new("akron-window")
            .on_webview_ready(|w| {
                if let Some(w) = w.get_webview_window(w.label()) {
                    os::attach(&w);
                    scale(w.label(), w.scale_factor().unwrap_or(1.0));
                }
            })
            .on_event(|_, e| {
                if let RunEvent::WindowEvent { label, event: WindowEvent::ScaleFactorChanged { scale_factor, .. }, .. } = e {
                    scale(label, *scale_factor);
                }
            })
            .build();
        app.plugin(plugin).map_err(|e| e.to_string())?;
        on_main(app, os::begin)?;
    }
    let mut v = on_main(app, |_| os::own_state())?;
    v["pid"] = json!(std::process::id());
    Ok(v)
}

/// The back end asks for this only while "Developer mode" is on (areas/window.js).
#[cfg(any(debug_assertions, feature = "devtools"))]
fn tools(app: &AppHandle, label: &str, on: Option<bool>) -> Result<bool, String> {
    let w = app.get_webview_window(label).ok_or_else(|| format!("no window {label}"))?;
    let on = on.unwrap_or_else(|| !w.is_devtools_open()); // Windows never says so; there the window of the tools comes forward
    on_window(app, label, move |w| {
        if on {
            os::tools(w, true)?;
            w.open_devtools();
        } else {
            w.close_devtools();
            os::tools(w, false)?;
        }
        Ok(on)
    })
}
/// A build without them (for Apple's store).
#[cfg(not(any(debug_assertions, feature = "devtools")))]
fn tools(_: &AppHandle, _: &str, _: Option<bool>) -> Result<bool, String> {
    Err("this build has no developer tools".into())
}

static SOFTWARE: AtomicBool = AtomicBool::new(false);
/// What WebView2 has to be told about drawing, for the app's own pages and for the guests (guest/windows.rs).
#[cfg(windows)]
pub fn drawing() -> Option<&'static str> {
    SOFTWARE.load(Ordering::SeqCst).then_some("--disable-gpu")
}

static PLANS: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
/// The last word on a window before host.rs makes it. A window without a plan stays as it is.
pub fn builder<'a>(mut wb: WebviewWindowBuilder<'a, Wry, AppHandle>, label: &str) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    // Windows' web view has keys of a browser (print, find, reload, F5 …) that the app never had: they are the app's own.
    wb = wb.browser_accelerator_keys(false);
    // Nobody gets at the developer tools by himself, nor another program (Safari) from outside: see `tools`.
    wb = wb.devtools(false);
    #[cfg(windows)]
    {
        let more = drawing();
        #[cfg(feature = "drive")]
        let more = if super::page::made_up_microphone() { Some(format!("--use-fake-device-for-media-stream {}", more.unwrap_or(""))) } else { more.map(str::to_string) };
        if let Some(more) = more {
            // The first two are what wry gives by itself; naming any of them takes its own away.
            wb = wb.additional_browser_args(&format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required {more}"));
        }
    }
    let Some(p) = plans(|all| all.remove(label)) else { return wb };
    if flag(&p, "frameless") == Some(true) {
        wb = wb.decorations(false); // with its shadow and round corners; the edges still take hold of the mouse
    }
    if flag(&p, "awake") == Some(true) {
        wb = wb.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled); // works on though nobody sees it
    }
    if let Some(v) = flag(&p, "firstMouse") {
        wb = wb.accept_first_mouse(v);
    }
    if let Some(v) = flag(&p, "focusable") {
        wb = wb.focusable(v);
    }
    if let Some(v) = flag(&p, "minimizable") {
        wb = wb.minimizable(v);
    }
    if let Some(v) = flag(&p, "maximizable") {
        wb = wb.maximizable(v);
    }
    if let Some(v) = flag(&p, "closable") {
        wb = wb.closable(v);
    }
    if let Some(s) = p.get("script").and_then(Value::as_str) {
        wb = wb.initialization_script(s);
    }
    // A page of an artifact or an extension stays among its own; the back end hears where else it wanted to go.
    if let Some(home) = p.get("home").and_then(Value::as_str) {
        let (home, own) = (home.to_string(), label.to_string());
        wb = wb.on_navigation(move |u| {
            if u.as_str().starts_with(&home) || matches!(u.scheme(), "about" | "data" | "blob") {
                return true;
            }
            if let Some(b) = crate::bridge::get() {
                b.send(json!({ "t": "nav", "w": own, "u": u.to_string(), "k": "navigate" }));
            }
            false
        });
    }
    wb
}
/// The window whose page opens this one, when the plan names it.
pub fn opener(label: &str) -> Option<String> {
    plans(|all| all.get(label)?.get("opener")?.as_str().map(String::from))
}
fn plans<T>(f: impl FnOnce(&mut HashMap<String, Value>) -> T) -> T {
    f(PLANS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}

type Asked = HashMap<u64, tauri::UriSchemeResponder>;
/// Requests of pages that the back end answers, by number.
static ASKED: Mutex<(u64, Option<Asked>)> = Mutex::new((0, None));
/// From now on windows know addresses of this scheme, and the back end gives what stands there (electron-shim/links.js).
/// Being known, such a page is one of ours to Tauri: it may send requests, and the back end says which ones count.
fn serve(app: &AppHandle, scheme: &str) -> Result<(), String> {
    if !scheme.starts_with("akronpage") && !scheme.starts_with("helio-extension") {
        return Err(format!("no scheme of ours: {scheme}"));
    }
    let name: &'static str = Box::leak(format!("akron-{scheme}").into_boxed_str());
    let plugin = tauri::plugin::Builder::<Wry>::new(name)
        .register_asynchronous_uri_scheme_protocol(scheme.to_string(), |_, request, responder| {
            let mut all = ASKED.lock().unwrap_or_else(|e| e.into_inner());
            all.0 += 1;
            let id = all.0;
            all.1.get_or_insert_default().insert(id, responder);
            drop(all);
            crate::ops::event("window", "asked", json!({ "id": id, "url": request.uri().to_string() }));
        })
        .build();
    app.plugin(plugin).map_err(|e| e.to_string())
}
/// A page of the app asks the person something and waits (bridge/questions.js). The back end shows the box and answers.
pub fn question(at: tauri::UriSchemeContext<'_, Wry>, request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    let mut all = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    all.0 += 1;
    let id = all.0;
    all.1.get_or_insert_default().insert(id, responder);
    drop(all);
    crate::ops::event("window", "question", json!({ "id": id, "label": at.webview_label(), "url": request.uri().to_string() }));
}
fn answer(a: &Value) {
    let waiting = ASKED.lock().unwrap_or_else(|e| e.into_inner()).1.as_mut().and_then(|all| all.remove(&(number(a, "id").unwrap_or(0.0) as u64)));
    let Some(waiting) = waiting else { return };
    let body: Vec<u8> = text(a, "body").chars().map(|c| c as u8).collect(); // one character for each byte (latin1)
    let mut r = tauri::http::Response::builder().status(number(a, "status").unwrap_or(500.0) as u16).header("content-type", text(a, "type"));
    if !text(a, "policy").is_empty() {
        r = r.header("content-security-policy", text(a, "policy"));
    }
    if flag(a, "open") == Some(true) {
        r = r.header("access-control-allow-origin", "*").header("cache-control", "no-store");
    }
    waiting.respond(r.body(body).unwrap_or_default());
}

/// The back end has heard that the session ends.
static ENDED: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());
/// Tells it so and waits a moment, for once this answer is given the system may end the program at any time.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn session(label: &str, end: bool) {
    crate::ops::event("window", "session", json!({ "label": label, "end": end }));
    if end {
        let done = ENDED.0.lock().unwrap_or_else(|e| e.into_inner());
        drop(ENDED.1.wait_timeout_while(done, Duration::from_millis(1500), |d| !*d));
    }
}

fn scale(label: &str, factor: f64) {
    crate::ops::event("window", "scale", json!({ "label": label, "scale": factor }));
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn number(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}
fn flag(v: &Value, k: &str) -> Option<bool> {
    v.get(k).and_then(Value::as_bool)
}
/// The window that `parent` names. `None`: nothing was said about a parent; `Some(None)`: it shall have none.
fn parent(w: &WebviewWindow, a: &Value) -> Option<Option<WebviewWindow>> {
    a.get("parent").map(|p| p.as_str().and_then(|l| w.get_webview_window(l)))
}

/// Runs `f` on the main thread and waits for what it gives.
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    let own = app.clone();
    app.run_on_main_thread(move || drop(tx.send(super::held(|| f(&own))))).map_err(|e| e.to_string())?;
    rx.recv().map_err(|_| "the app is ending".to_string())?
}
fn on_window<T: Send + 'static>(app: &AppHandle, label: &str, f: impl FnOnce(&WebviewWindow) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let label = label.to_string();
    on_main(app, move |app| f(&app.get_webview_window(&label).ok_or_else(|| format!("no window {label}"))?))?
}

/// Electron's names of the levels, as numbers of macOS. An unknown name counts as "floating", its default.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn level(name: &str) -> isize {
    match name {
        "normal" => 0,
        "modal-panel" => 8,
        "main-menu" => 24,
        "status" => 25,
        "pop-up-menu" => 101,
        "screen-saver" => 1000,
        _ => 3, // floating, torn-off-menu
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_stand_in_electrons_order() {
        let all = ["normal", "floating", "modal-panel", "main-menu", "status", "pop-up-menu", "screen-saver"].map(level);
        assert!(all.windows(2).all(|p| p[0] < p[1]), "{all:?}");
        assert_eq!(level("torn-off-menu"), level("floating"));
    }
}
