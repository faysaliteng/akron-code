//! What the Node back end asks of the "Electron main process" that only the shell can do: windows, dialogs,
//! notifications, opening things, the tray, global shortcuts, quitting. Each request is `host {id, op, a}`;
//! the answer is `hostResult {id, ok, v|e}`. Window, page and app events go the other way as they happen.

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::http::{Request, Response};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, RunEvent, Theme, UriSchemeContext, Webview, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window, WindowEvent, Wry,
};

use crate::bridge;

#[cfg(target_os = "macos")]
const TRAFFIC_LIGHT_Y_OFFSET: f64 = 10.0;

const PRELOAD_JS: &str = include_str!("../gen/preload.js");

/// Labels of windows the back end has really closed (its 'close' handlers did not prevent it).
static CLOSING: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Windows that were told to go and have not said yet that they are gone. The window library knows a window by the place of
/// its object in memory (tao, get_window_id), and a new one may get the place of one that was just closed: the late word
/// "destroyed" of the old one then took the new one away ("no window w4"). So a window is made only when all have gone.
static LEAVING: (Mutex<Vec<String>>, std::sync::Condvar) = (Mutex::new(Vec::new()), std::sync::Condvar::new());
fn leaves(label: &str) {
    LEAVING.0.lock().unwrap().push(label.to_string());
}
fn has_left(label: &str) {
    LEAVING.0.lock().unwrap().retain(|l| l != label);
    LEAVING.1.notify_all();
}
/// macOS: and the object itself stays in memory until its goodbye is long done, so that no new window can get its place.
/// The waiting alone was not enough on a slow Mac, where a goodbye takes longer than anybody should wait.
#[cfg(target_os = "macos")]
mod kept {
    use super::*;
    use objc2::{rc::Retained, runtime::AnyObject};
    static KEPT: Mutex<std::collections::BTreeMap<String, usize>> = Mutex::new(std::collections::BTreeMap::new());
    pub fn keep(w: &WebviewWindow<Wry>) {
        let Ok(p) = w.ns_window() else { return };
        // SAFETY: the live NSWindow of `w`; it is counted once more here, and once less in `let_go`.
        if let Some(o) = unsafe { Retained::retain(p.cast::<AnyObject>()) } {
            KEPT.lock().unwrap().insert(w.label().to_string(), Retained::into_raw(o) as usize);
        }
    }
    pub fn let_go(app: &AppHandle, label: &str) {
        let Some(p) = KEPT.lock().unwrap().remove(label) else { return };
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(500)); // the library is still busy with the goodbye when it tells us
            // SAFETY: the count that `keep` took; AppKit's objects end on the main thread.
            let _ = app.run_on_main_thread(move || drop(unsafe { Retained::from_raw(p as *mut AnyObject) }));
        });
    }
}

/// macOS: a page that is still drawing can have one more picture on its way when its window goes, and WebKit then reaches for
/// what it has already put away (a crash in didCommitLayerTree, seen on 28 Dec 2026 with a window that closed after a save).
/// So the window is hidden first, which ends the drawing, and the page is asked for a word: its answer comes behind every
/// picture that was sent before it. A page that hangs holds nobody up. Not on the main thread, which brings the answer.
#[cfg(target_os = "macos")]
fn last_picture(w: &WebviewWindow<Wry>) {
    if !w.is_fullscreen().unwrap_or(false) {
        let _ = w.hide(); // hidden out of full screen, a window would leave its black space behind
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let said = w.eval_with_callback("1", move |_| {
        let _ = tx.send(());
    });
    if said.is_ok() {
        let _ = rx.recv_timeout(std::time::Duration::from_millis(300));
    }
}

/// Not on the main thread: that is the one which brings the word. A window that never says it holds nobody up for good; two seconds
/// were too few on a slow Mac (one of 80 windows was taken away).
fn all_have_left() {
    let (l, _) = LEAVING.1.wait_timeout_while(LEAVING.0.lock().unwrap(), std::time::Duration::from_secs(12), |l| !l.is_empty()).unwrap();
    if !l.is_empty() {
        eprintln!("[host] still not gone: {}", l.join(", "));
    }
}

fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(|x| x.as_str())
}
fn f(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(|x| x.as_f64())
}
fn b(v: &Value, k: &str) -> Option<bool> {
    v.get(k).and_then(|x| x.as_bool())
}

pub fn hello(app: &AppHandle) -> Value {
    json!({
        "t": "hello",
        "displays": displays(app),
        "theme": system_theme(app),
        "resourceDir": bridge::resources(app),
        "devUrl": bridge::get().and_then(|b| b.dev_url.clone()),
        "release": app.config().identifier != crate::ops::system::TEST_ID,
        "store": from_store(),
        "noCard": !card(),
        "links": links(std::env::args_os().skip(1)),
    })
}

/// A copy from the Microsoft Store runs from its package folder, which nothing else can write to.
fn from_store() -> bool {
    cfg!(windows) && std::env::current_exe().map(|p| p.to_string_lossy().contains("\\WindowsApps\\")).unwrap_or(false)
}

/// Is there a graphics card that draws? Without one the processor draws the window, and the page leaves its costly effects
/// out (electron/gpu-safe.js, src/styles/soft-gfx.css), as in 1.8.70, where Chromium said it.
#[cfg(target_os = "macos")]
fn card() -> bool {
    true
}
#[cfg(target_os = "linux")]
fn card() -> bool {
    crate::linux::card() || crate::linux::nvidia()
}
/// Windows itself stands in as the first "card" when there is no other.
#[cfg(windows)]
fn card() -> bool {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    // SAFETY: plain calls of DXGI; every object is released when it leaves this block.
    unsafe {
        let Ok(all) = CreateDXGIFactory1::<IDXGIFactory1>() else { return true };
        let Ok(first) = all.EnumAdapters1(0) else { return false };
        first.GetDesc1().map(|d| d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 == 0).unwrap_or(true)
    }
}

/// The app's links among the words this program was started with: Windows and Linux hand a link over that way, and Node,
/// which acts on it, was started with words of its own.
fn links(args: impl Iterator<Item = std::ffi::OsString>) -> Vec<String> {
    let link = |a: &String| ["akron://", "helio://"].iter().any(|p| a.get(..p.len()).is_some_and(|s| s.eq_ignore_ascii_case(p)));
    args.filter_map(|a| a.into_string().ok()).filter(link).collect()
}

fn system_theme(app: &AppHandle) -> &'static str {
    // No window exists yet at hello time; ask any window if there is one, else assume dark (the app's default).
    for (_, w) in app.webview_windows() {
        if let Ok(t) = w.theme() {
            return if t == Theme::Light { "light" } else { "dark" };
        }
    }
    "dark"
}

fn displays(app: &AppHandle) -> Value {
    let primary = app.primary_monitor().ok().flatten();
    let primary_name = primary.as_ref().and_then(|m| m.name().cloned());
    let list = app.available_monitors().unwrap_or_default();
    let mut out = Vec::new();
    for (i, m) in list.iter().enumerate() {
        let sf = m.scale_factor();
        let pos = m.position().to_logical::<f64>(sf);
        let size = m.size().to_logical::<f64>(sf);
        let wa = m.work_area();
        let wpos = wa.position.to_logical::<f64>(sf);
        let wsize = wa.size.to_logical::<f64>(sf);
        out.push(json!({
            "id": i + 1,
            "label": m.name(),
            "primary": primary_name.is_some() && m.name().cloned() == primary_name,
            "scaleFactor": sf,
            "bounds": { "x": pos.x, "y": pos.y, "width": size.width, "height": size.height },
            "workArea": { "x": wpos.x, "y": wpos.y, "width": wsize.width, "height": wsize.height },
            "size": { "width": size.width, "height": size.height },
            "workAreaSize": { "width": wsize.width, "height": wsize.height },
        }));
    }
    Value::Array(out)
}

/// Every state has a number, taken before it is read: an answer that Node applies after a newer event loses to it.
static STATE_NO: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

pub fn window_state(w: &Window<Wry>) -> Value {
    let no = STATE_NO.fetch_add(1, Ordering::SeqCst);
    let sf = w.scale_factor().unwrap_or(1.0);
    let pos = w.outer_position().map(|p| p.to_logical::<f64>(sf)).unwrap_or(LogicalPosition::new(0.0, 0.0));
    let size = w.outer_size().map(|p| p.to_logical::<f64>(sf)).unwrap_or(LogicalSize::new(0.0, 0.0));
    let inner = w.inner_size().map(|p| p.to_logical::<f64>(sf)).unwrap_or(LogicalSize::new(0.0, 0.0));
    json!({
        "no": no,
        "x": pos.x.round(), "y": pos.y.round(), "width": size.width.round(), "height": size.height.round(),
        "contentWidth": inner.width.round(), "contentHeight": inner.height.round(),
        "maximized": w.is_maximized().unwrap_or(false),
        "minimized": w.is_minimized().unwrap_or(false),
        "fullscreen": w.is_fullscreen().unwrap_or(false),
        "visible": crate::ops::page::is_visible(w),
        "focused": w.is_focused().unwrap_or(false),
    })
}

/// A message the back end wants a window to receive (`webContents.send`, or a script to run).
/// `p` is already the JS codec's string; it is handed to the page's bridge shim as a string literal.
pub fn deliver(app: &AppHandle, msg: &Value) {
    let p = match msg.get("p").and_then(|v| v.as_str()) {
        Some(p) => p,
        None => return,
    };
    let lit = serde_json::to_string(p).unwrap_or_default();
    let js = format!("window.__akronDeliver&&window.__akronDeliver({})", lit);
    match s(msg, "w") {
        Some("*") | None => {
            for (_, w) in app.webview_windows() {
                let _ = w.eval(&js);
            }
        }
        Some(label) => {
            if let Some(w) = app.get_webview_window(label) {
                let _ = w.eval(&js);
            }
        }
    }
}

/// Every window, with or without the app's preload: report same-document navigations (a `location.hash`
/// change, as the Computer Use HUD's Stop button makes) so the back end gets Electron's `did-navigate-in-page`.
const IN_PAGE_JS: &str = r#"(function(){if(window.__akronInPage)return;window.__akronInPage=1;
function r(){try{window.__TAURI_INTERNALS__.invoke('ipc_send',{channel:'__akron:inPage',args:JSON.stringify([location.href])})}catch(e){}}
addEventListener('hashchange',r);addEventListener('popstate',r);})();"#;

/// The part of Node's `process` that electron/preload.js reads, with Node's names for the systems.
fn page_process() -> Value {
    let env: serde_json::Map<String, Value> = ["HOME", "USERPROFILE", "AKRON_NO_DIALOG", "AKRON_COLD_BOOT_CHECK", "NODE_ENV"]
        .iter()
        .map(|k| (k.to_string(), json!(std::env::var(k).unwrap_or_default())))
        .collect();
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    json!({ "env": env, "platform": platform, "windowsStore": from_store(), "mas": false, "versions": {} })
}

/// `seed`: what the Electron version kept in the page's storage, once, at the first start (sidecar/electron-shim/seed.js).
/// `last`: what the pages kept in their last minutes before the app ended (sidecar/electron-shim/leaving.js).
fn init_script(kind: &str, seed: Option<&Value>, last: Option<&Value>) -> String {
    if kind != "main" {
        return IN_PAGE_JS.to_string();
    }
    let seed = seed.filter(|v| v.is_array()).map(|v| format!("window.__AKRON_SEED={v};\n")).unwrap_or_default();
    let last = last.filter(|v| v.is_object()).map(|v| format!("window.__AKRON_LAST={v};\n")).unwrap_or_default();
    format!("window.__AKRON_PROCESS={};\n{}{}{}\n{}", page_process(), seed, last, IN_PAGE_JS, PRELOAD_JS)
}

/// Maps the URL the back end gave (`app:index.html`, `akronfile:<rel>`, http(s)://…) to a WebView URL.
fn webview_url(url: &str) -> Result<WebviewUrl, String> {
    if let Some(rest) = url.strip_prefix("app:") {
        return Ok(WebviewUrl::App(PathBuf::from(rest)));
    }
    let parsed: tauri::Url = url.parse().map_err(|e| format!("bad url {}: {}", url, e))?;
    Ok(WebviewUrl::External(parsed))
}

fn is_app_url(u: &tauri::Url) -> bool {
    match u.scheme() {
        "tauri" | "akronfile" | "about" | "data" | "blob" => true,
        "http" | "https" => {
            if u.host_str() == Some("tauri.localhost") || u.host_str() == Some("akronfile.localhost") {
                return true;
            }
            if let Some(dev) = bridge::get().and_then(|b| b.dev_url.clone()) {
                if let Ok(d) = dev.parse::<tauri::Url>() {
                    return d.origin() == u.origin();
                }
            }
            false
        }
        _ => false,
    }
}

/// A test build shows nothing to the person at the computer: its windows stand far outside every screen, never take the
/// keyboard, and draw as if seen. Whoever wants to see one says so (AKRON_SEEN); GitHub's machines have nobody to disturb.
pub fn unseen() -> bool {
    let set = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    cfg!(feature = "drive") && (set("AKRON_UNSEEN") || !(set("AKRON_SEEN") || set("GITHUB_ACTIONS")))
}
/// A test build on GitHub's machines, shown: only there may a test enter itself for login and links and open real sheets,
/// menus and file windows. Never on a computer that somebody uses, and never in a build that ships.
pub fn nobody_here() -> bool {
    cfg!(feature = "drive") && !unseen() && std::env::var_os("GITHUB_ACTIONS").is_some_and(|v| !v.is_empty())
}
const FAR: (f64, f64) = (-30000.0, 100.0);

/// Windows that another one opens, so that both pages can reach each other (`window.opener`): by the opener's label.
type Opened = (String, Value, std::sync::mpsc::Sender<Result<(), String>>);
static TO_OPEN: Mutex<Vec<Opened>> = Mutex::new(Vec::new());

/// The page of `opener` opens the window, and the web view joins the two. False: it did not, and it is made as any other.
fn opened_by(app: &AppHandle, opener: &str, a: &Value) -> Result<bool, String> {
    let Some(w) = app.get_webview_window(opener) else { return Ok(false) };
    // The page goes to the address by itself. When the shell sends it there, WebKit takes another process for it and the two
    // lose each other (`window.opener` is null).
    let url = s(a, "url").unwrap_or("about:blank");
    let mut a = a.clone();
    a["opens"] = json!(url);
    a["url"] = json!("about:blank");
    let a = &a;
    let (tx, rx) = std::sync::mpsc::channel();
    TO_OPEN.lock().unwrap().push((opener.to_string(), a.clone(), tx));
    let said = w.eval(format!("window.open({}, '_blank')", json!(url))).map_err(|e| e.to_string()).and_then(|()| rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "the page did not open it".into()));
    TO_OPEN.lock().unwrap().retain(|(o, b, _)| o != opener || b != a);
    match said {
        Ok(done) => done.map(|()| true),
        Err(e) => {
            eprintln!("[host] {opener}: {e}");
            Ok(false)
        }
    }
}

fn create_window(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let label = s(a, "label").ok_or("label missing")?.to_string();
    if !crate::ops::window::opener(&label).map_or(Ok(false), |o| opened_by(app, &o, a))? {
        build_window(app, a, None)?;
    }
    let w = app.get_webview_window(&label).ok_or_else(|| format!("no window {label}"))?;
    if unseen() {
        #[cfg(target_os = "macos")]
        {
            crate::unseen::through(w.ns_window().map_err(|e| e.to_string())?, false);
            on_window(&w, |w| unsafe { crate::unseen::made(w) })?;
            // SAFETY: this window's live WKWebView, on the main thread.
            w.with_webview(|v| unsafe { crate::unseen::drawn(&*v.inner().cast()) }).map_err(|e| e.to_string())?;
        }
        if a.get("opts").and_then(|o| b(o, "show")).unwrap_or(true) {
            show_inactive(&w)?;
        }
    }
    Ok(window_state(&w.as_ref().window()))
}

/// Any thread. With `features` only inside the call in which a page opens it (`on_new_window`), on the main thread.
fn build_window(app: &AppHandle, a: &Value, features: Option<tauri::webview::NewWindowFeatures>) -> Result<tauri::WebviewWindow<Wry>, String> {
    let label = s(a, "label").ok_or("label missing")?.to_string();
    let url = webview_url(s(a, "url").unwrap_or("app:index.html"))?;
    let o = a.get("opts").cloned().unwrap_or(json!({}));
    let preload = s(a, "preload").unwrap_or("none").to_string();
    let nav_label = label.clone();
    let shown = b(&o, "show").unwrap_or(true);
    let mut wb = WebviewWindowBuilder::new(app, &label, url)
        .title(s(&o, "title").unwrap_or("Akron Code"))
        .inner_size(f(&o, "width").unwrap_or(1200.0), f(&o, "height").unwrap_or(800.0))
        .resizable(b(&o, "resizable").unwrap_or(true))
        .visible(shown && !unseen())
        .decorations(b(&o, "frame").unwrap_or(true))
        .always_on_top(b(&o, "alwaysOnTop").unwrap_or(false))
        .disable_drag_drop_handler() // Tauri's own one keeps every drag from the page, the app's own drags too (ops/system/drops.rs)
        .skip_taskbar(b(&o, "skipTaskbar").unwrap_or(false))
        .focused(b(&o, "focusable").unwrap_or(true) && shown)
        .fullscreen(b(&o, "fullscreen").unwrap_or(false))
        // See-through windows (the Computer Use HUD). On macOS this needs the `macos-private-api` feature,
        // which keeps the app out of the Mac App Store; it is shipped outside the store, as the Electron build is.
        .transparent(b(&o, "transparent").unwrap_or(false))
        .shadow(b(&o, "hasShadow").unwrap_or(true))
        .initialization_script(&init_script(&preload, a.get("seed"), a.get("last")))
        .on_navigation(move |u| {
            if crate::ops::page::may_open(&nav_label, u).unwrap_or_else(|| is_app_url(u)) {
                return true;
            }
            if let Some(br) = bridge::get() {
                br.send(json!({ "t": "nav", "w": nav_label, "u": u.to_string(), "k": "navigate" }));
            }
            false
        });
    wb = crate::ops::page::builder(wb, &label);
    if let (Some(mw), Some(mh)) = (f(&o, "minWidth"), f(&o, "minHeight")) {
        wb = wb.min_inner_size(mw, mh);
    }
    if let (Some(x), Some(y)) = (f(&o, "x"), f(&o, "y")) {
        wb = wb.position(x, y);
    } else if b(&o, "center").unwrap_or(true) {
        wb = wb.center();
    }
    if unseen() {
        wb = wb.position(FAR.0, FAR.1).focused(false).background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    if let Some(t) = s(&o, "theme") {
        wb = wb.theme(Some(if t == "light" { Theme::Light } else { Theme::Dark }));
    }
    if let Some(col) = s(&o, "backgroundColor").and_then(parse_color) {
        wb = wb.background_color(col);
    }
    if b(&o, "contentProtection").unwrap_or(false) {
        wb = wb.content_protected(true);
    }
    #[cfg(target_os = "macos")]
    {
        if s(&o, "titleBarStyle") == Some("hiddenInset") || s(&o, "titleBarStyle") == Some("hidden") {
            wb = wb.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            if let Some(tl) = o.get("trafficLightPosition") {
                // Electron's `y` is the distance from the window top to the top of the buttons. wry instead makes
                // the title-bar container `button height + y` tall and keeps each button's own origin in it, which
                // puts the buttons TRAFFIC_LIGHT_Y_OFFSET points higher than Electron for the same number
                // (measured on macOS 26: y=12 drew them at 2).
                wb = wb.traffic_light_position(LogicalPosition::new(
                    f(tl, "x").unwrap_or(14.0),
                    f(tl, "y").unwrap_or(12.0) + TRAFFIC_LIGHT_Y_OFFSET,
                ));
            }
        }
    }
    let (nw_label, nw_app) = (label.clone(), app.clone());
    wb = wb.on_new_window(move |u, features| {
        let ours = {
            let mut all = TO_OPEN.lock().unwrap();
            all.iter().position(|(o, a, _)| *o == nw_label && s(a, "opens").and_then(|t| t.parse::<tauri::Url>().ok()).is_some_and(|t| t == u)).map(|i| all.remove(i))
        };
        if let Some((_, a, tx)) = ours {
            return match build_window(&nw_app, &a, Some(features)) {
                Ok(window) => {
                    let _ = tx.send(Ok(()));
                    tauri::webview::NewWindowResponse::Create { window }
                }
                Err(e) => {
                    let _ = tx.send(Err(e));
                    tauri::webview::NewWindowResponse::Deny
                }
            };
        }
        if let Some(br) = bridge::get() {
            br.send(json!({ "t": "nav", "w": nw_label, "u": u.to_string(), "k": "new-window" }));
        }
        tauri::webview::NewWindowResponse::Deny
    });
    wb = crate::ops::window::builder(wb, &label);
    if let Some(f) = features {
        #[cfg(target_os = "macos")]
        {
            // The configuration is the opener's: its scripts would run here too, and what this page says would count as the
            // opener's. So it gets a place of its own for both. The `ipc:` addresses stay the opener's, and this page is
            // told that they do not work: Tauri then takes the other way, which is the window's own.
            let main = objc2_foundation::MainThreadMarker::new().ok_or("not on the main thread")?;
            // SAFETY: documented calls with live objects on the main thread, before the web view is made.
            unsafe { f.opener().target_configuration.setUserContentController(&objc2_web_kit::WKUserContentController::new(main)) };
            wb = wb.initialization_script("(() => { const f = window.fetch; window.fetch = function (u, ...more) { return /^ipc:/i.test(String((u && u.url) || u)) ? Promise.reject(new TypeError('not from here')) : f.call(this, u, ...more); }; })();");
        }
        wb = wb.window_features(f);
        // What the page asked for is nothing; the size and the place are the back end's.
        wb = wb.inner_size(self::f(&o, "width").unwrap_or(1200.0), self::f(&o, "height").unwrap_or(800.0));
        if unseen() {
            wb = wb.position(FAR.0, FAR.1);
        }
    }
    wb.build().map_err(|e| e.to_string())
}

fn parse_color(c: &str) -> Option<tauri::window::Color> {
    let h = c.trim_start_matches('#');
    let v = |i: usize| u8::from_str_radix(h.get(i..i + 2)?, 16).ok();
    match h.len() {
        6 => Some(tauri::window::Color(v(0)?, v(2)?, v(4)?, 255)),
        8 => Some(tauri::window::Color(v(2)?, v(4)?, v(6)?, v(0)?)),
        _ => None,
    }
}

fn win(app: &AppHandle, a: &Value) -> Result<WebviewWindow, String> {
    let label = s(a, "label").ok_or("label missing")?;
    app.get_webview_window(label).ok_or_else(|| format!("no window {}", label))
}

/// Shows a window and leaves the keyboard where it is. `show()` of the window library makes it the key window on macOS.
#[cfg(target_os = "macos")]
fn show_inactive(w: &WebviewWindow<Wry>) -> Result<(), String> {
    on_window(w, |w| unsafe {
        if unseen() {
            crate::unseen::order_far(w);
        } else {
            let _: () = objc2::msg_send![w, orderFrontRegardless];
        }
    })
}
/// Runs `f` with the window's NSWindow on the main thread.
#[cfg(target_os = "macos")]
fn on_window(w: &WebviewWindow<Wry>, f: impl FnOnce(&objc2::runtime::AnyObject) + Send + 'static) -> Result<(), String> {
    let win = w.clone();
    w.run_on_main_thread(move || {
        if let Ok(p) = win.ns_window() {
            // SAFETY: the pointer is this window's NSWindow, `win` keeps it alive, and this is the main thread.
            let _ = crate::ops::held(|| f(unsafe { &*(p as *const objc2::runtime::AnyObject) }));
        }
    })
    .map_err(|e| e.to_string())
}
/// Windows and Linux: still the ordinary way, which may take the keyboard.
#[cfg(not(target_os = "macos"))]
fn show_inactive(w: &WebviewWindow<Wry>) -> Result<(), String> {
    w.show().map_err(|e| e.to_string())
}

fn window_call(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let w = win(app, a)?;
    let m = s(a, "m").unwrap_or("");
    let x = a.get("x").cloned().unwrap_or(Value::Null);
    let e = |r: tauri::Result<()>| r.map_err(|e| e.to_string());
    let m = match m {
        _ if !unseen() => m,
        "focus" | "restore" => "show",
        "setBounds" => "setSize",
        "setFullScreen" | "maximize" | "unmaximize" | "minimize" | "center" | "setPosition" | "setAlwaysOnTop" | "flashFrame" => "state",
        _ => m,
    };
    match m {
        "show" | "showInactive" => {
            if m == "show" && !unseen() { e(w.show())? } else { show_inactive(&w)? }
            told_seen(app, w.label())
        }
        "hide" => {
            e(w.hide())?;
            told_seen(app, w.label())
        }
        "focus" => {
            e(w.show())?;
            e(w.set_focus())?
        }
        "blur" => {}
        "minimize" => e(w.minimize())?,
        "maximize" => e(w.maximize())?,
        "unmaximize" => e(w.unmaximize())?,
        "restore" => {
            e(w.unminimize())?;
            e(w.show())?
        }
        "setFullScreen" => e(w.set_fullscreen(x.as_bool().unwrap_or(false)))?,
        "setTitle" => e(w.set_title(x.as_str().unwrap_or("")))?,
        "setBounds" => {
            if let (Some(px), Some(py)) = (f(&x, "x"), f(&x, "y")) {
                e(w.set_position(LogicalPosition::new(px, py)))?;
            }
            if let (Some(ww), Some(hh)) = (f(&x, "width"), f(&x, "height")) {
                e(w.set_size(LogicalSize::new(ww, hh)))?;
            }
        }
        "setSize" => e(w.set_size(LogicalSize::new(f(&x, "width").unwrap_or(800.0), f(&x, "height").unwrap_or(600.0))))?,
        "setPosition" => e(w.set_position(LogicalPosition::new(f(&x, "x").unwrap_or(0.0), f(&x, "y").unwrap_or(0.0))))?,
        "setMinimumSize" => e(w.set_min_size(Some(LogicalSize::new(f(&x, "width").unwrap_or(0.0), f(&x, "height").unwrap_or(0.0)))))?,
        "center" => e(w.center())?,
        "setAlwaysOnTop" => e(w.set_always_on_top(x.as_bool().unwrap_or(false)))?,
        "setResizable" => e(w.set_resizable(x.as_bool().unwrap_or(true)))?,
        "setContentProtection" => e(w.set_content_protected(x.as_bool().unwrap_or(false)))?,
        "setIgnoreMouseEvents" => {
            let on = x.as_bool().unwrap_or(false);
            #[cfg(target_os = "macos")]
            if unseen() {
                crate::unseen::through(w.ns_window().map_err(|e| e.to_string())?, on);
            }
            #[cfg(target_os = "linux")]
            crate::ops::window::pass_through(&w, on)?;
            #[cfg(not(target_os = "linux"))]
            e(w.set_ignore_cursor_events(on))?
        }
        "setVisibleOnAllWorkspaces" => e(w.set_visible_on_all_workspaces(x.as_bool().unwrap_or(false)))?,
        "setSkipTaskbar" => e(w.set_skip_taskbar(x.as_bool().unwrap_or(false)))?,
        "setFocusable" => e(w.set_focusable(x.as_bool().unwrap_or(true)))?,
        "setEnabled" => e(w.set_enabled(x.as_bool().unwrap_or(true)))?,
        "setClosable" => e(w.set_closable(x.as_bool().unwrap_or(true)))?,
        "setMinimizable" => e(w.set_minimizable(x.as_bool().unwrap_or(true)))?,
        "setMaximizable" => e(w.set_maximizable(x.as_bool().unwrap_or(true)))?,
        "setShadow" => e(w.set_shadow(x.as_bool().unwrap_or(true)))?,
        "flashFrame" => {
            let t = if x.as_bool().unwrap_or(false) { Some(tauri::UserAttentionType::Informational) } else { None };
            e(w.request_user_attention(t))?
        }
        "setProgressBar" => {
            let p = x.as_f64().unwrap_or(-1.0);
            let st = tauri::window::ProgressBarState {
                status: Some(if p < 0.0 { tauri::window::ProgressBarStatus::None } else { tauri::window::ProgressBarStatus::Normal }),
                progress: if p < 0.0 { None } else { Some((p.min(1.0) * 100.0) as u64) },
            };
            e(w.set_progress_bar(st))?
        }
        "setBackgroundColor" => {
            if let Some(c) = x.as_str().and_then(parse_color) {
                e(w.set_background_color(Some(c)))?
            }
        }
        "setTheme" => {
            let t = match x.as_str() {
                Some("light") => Some(Theme::Light),
                Some("dark") => Some(Theme::Dark),
                _ => None,
            };
            e(w.set_theme(t))?
        }
        "setZoom" => e(w.set_zoom(x.as_f64().unwrap_or(1.0)))?,
        "reload" => e(w.reload())?,
        "navigate" => {
            let u = x.as_str().unwrap_or("app:index.html");
            let target = match webview_url(u)? {
                WebviewUrl::App(p) => {
                    let base = w.url().map_err(|e| e.to_string())?;
                    base.join(&p.to_string_lossy()).map_err(|e| e.to_string())?
                }
                WebviewUrl::External(u) => u,
                _ => return Err("unsupported url".into()),
            };
            e(w.navigate(target))?
        }
        "openDevTools" => {
            #[cfg(any(debug_assertions, feature = "devtools"))]
            w.open_devtools();
        }
        "closeDevTools" => {
            #[cfg(any(debug_assertions, feature = "devtools"))]
            w.close_devtools();
        }
        "isDevToolsOpened" => {
            #[cfg(any(debug_assertions, feature = "devtools"))]
            return Ok(json!(w.is_devtools_open()));
        }
        "destroy" | "close" => {
            CLOSING.lock().unwrap().push(w.label().to_string());
            leaves(w.label());
            #[cfg(target_os = "macos")]
            last_picture(&w);
            if let Err(x) = w.destroy() {
                has_left(w.label());
                return Err(x.to_string());
            }
            return Ok(Value::Null);
        }
        "state" => {}
        other => return Err(format!("window method not supported in the Tauri build: {}", other)),
    }
    Ok(window_state(&w.as_ref().window()))
}

// The dialogs of the dialog plugin; macOS has its own (ops/page/mac.rs), which knows which button Return and Esc press.
#[cfg(not(target_os = "macos"))]
fn path_of(fp: tauri_plugin_dialog::FilePath) -> Option<String> {
    fp.into_path().ok().map(|p| p.to_string_lossy().to_string())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn dialog_open(app: &AppHandle, a: &Value) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;
    let props: Vec<String> = a
        .get("properties")
        .and_then(|p| p.as_array())
        .map(|v| v.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let has = |k: &str| props.iter().any(|p| p == k);
    let mut fd = app.dialog().file();
    if let Some(t) = s(a, "title") {
        fd = fd.set_title(t);
    }
    if let Some(p) = s(a, "defaultPath") {
        let pb = PathBuf::from(p);
        if pb.is_dir() {
            fd = fd.set_directory(pb);
        } else {
            if let Some(parent) = pb.parent() {
                fd = fd.set_directory(parent);
            }
            if let Some(name) = pb.file_name() {
                fd = fd.set_file_name(name.to_string_lossy());
            }
        }
    }
    fd = add_filters(fd, a);
    if let Some(w) = s(a, "parent").and_then(|l| app.get_webview_window(l)) {
        fd = fd.set_parent(&w);
    }
    if has("createDirectory") {
        fd = fd.set_can_create_directories(true);
    }
    let paths: Vec<String> = if has("openDirectory") {
        if has("multiSelections") {
            fd.blocking_pick_folders().unwrap_or_default().into_iter().filter_map(path_of).collect()
        } else {
            fd.blocking_pick_folder().and_then(path_of).into_iter().collect()
        }
    } else if has("multiSelections") {
        fd.blocking_pick_files().unwrap_or_default().into_iter().filter_map(path_of).collect()
    } else {
        fd.blocking_pick_file().and_then(path_of).into_iter().collect()
    };
    Ok(json!({ "canceled": paths.is_empty(), "filePaths": paths }))
}

#[cfg(not(target_os = "macos"))]
fn add_filters<R: tauri::Runtime>(mut fd: tauri_plugin_dialog::FileDialogBuilder<R>, a: &Value) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    if let Some(filters) = a.get("filters").and_then(|v| v.as_array()) {
        let mut any = false;
        for flt in filters {
            let name = s(flt, "name").unwrap_or("Files");
            let mut exts: Vec<&str> = flt.get("extensions").and_then(|e| e.as_array()).map(|v| v.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
            // "All files" first or alone is what the dialog shows without a filter; Windows would take "*" for an ending.
            if exts.contains(&"*") {
                exts = if any { vec!["*"] } else { Vec::new() };
            }
            if !exts.is_empty() {
                fd = fd.add_filter(name, &exts);
                any = true;
            }
        }
    }
    fd
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn dialog_save(app: &AppHandle, a: &Value) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut fd = app.dialog().file();
    if let Some(t) = s(a, "title") {
        fd = fd.set_title(t);
    }
    if let Some(p) = s(a, "defaultPath") {
        let pb = PathBuf::from(p);
        if let Some(parent) = pb.parent().filter(|x| !x.as_os_str().is_empty()) {
            fd = fd.set_directory(parent);
        }
        if let Some(name) = pb.file_name() {
            fd = fd.set_file_name(name.to_string_lossy());
        }
    }
    fd = add_filters(fd, a);
    if let Some(w) = s(a, "parent").and_then(|l| app.get_webview_window(l)) {
        fd = fd.set_parent(&w);
    }
    let p = fd.blocking_save_file().and_then(path_of);
    Ok(json!({ "canceled": p.is_none(), "filePath": p.unwrap_or_default() }))
}

#[allow(deprecated)]
fn tray_op(app: &AppHandle, op: &str, a: &Value) -> Result<Value, String> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let id = s(a, "id").unwrap_or("tray").to_string();
    match op {
        "tray.create" => {
            // Without its library the crate for the sign beside the clock ends the whole program.
            #[cfg(target_os = "linux")]
            if !crate::linux::can_sign() {
                return Err("no sign beside the clock: the package libayatana-appindicator3-1 is missing".into());
            }
            let mut tb = TrayIconBuilder::with_id(&id).show_menu_on_left_click(false);
            if let Some(img) = s(a, "png").and_then(decode_b64) {
                if let Ok(i) = tauri::image::Image::from_bytes(&img) {
                    tb = tb.icon(i.to_owned()).icon_as_template(b(a, "template").unwrap_or(false));
                }
            } else if let Some(i) = app.default_window_icon() {
                tb = tb.icon(i.clone());
            }
            let tid = id.clone();
            tb = tb.on_tray_icon_event(move |_tray, ev| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                    if let Some(br) = bridge::get() {
                        br.send(json!({ "t": "tray", "id": tid, "e": "click" }));
                    }
                }
            });
            tb.build(app).map_err(|e| e.to_string())?;
        }
        "tray.setToolTip" => {
            if let Some(t) = app.tray_by_id(&id) {
                t.set_tooltip(s(a, "text")).map_err(|e| e.to_string())?;
            }
        }
        "tray.setImage" => {
            if let (Some(t), Some(img)) = (app.tray_by_id(&id), s(a, "png").and_then(decode_b64)) {
                if let Ok(i) = tauri::image::Image::from_bytes(&img) {
                    t.set_icon(Some(i.to_owned())).map_err(|e| e.to_string())?;
                    let _ = t.set_icon_as_template(b(a, "template").unwrap_or(false));
                }
            }
        }
        "tray.setMenu" => {
            if let Some(t) = app.tray_by_id(&id) {
                let menu = crate::menu::build_menu(app, a.get("template").unwrap_or(&json!([])))?;
                t.set_menu(Some(menu)).map_err(|e| e.to_string())?;
            }
        }
        "tray.destroy" => {
            let _ = app.remove_tray_by_id(&id);
        }
        _ => {}
    }
    Ok(Value::Null)
}

fn decode_b64(s: &str) -> Option<Vec<u8>> {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut map = [255u8; 256];
    for (i, c) in T.iter().enumerate() {
        map[*c as usize] = i as u8;
    }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        if c == b'=' || c == b'\n' || c == b'\r' {
            continue;
        }
        let v = map[c as usize];
        if v == 255 {
            return None;
        }
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

fn shortcut_op(app: &AppHandle, op: &str, a: &Value) -> Result<Value, String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
    let gs = app.global_shortcut();
    match op {
        "shortcut.register" => {
            let accel = s(a, "accelerator").ok_or("accelerator missing")?.to_string();
            let norm = accel.replace("CmdOrCtrl", "CommandOrControl").replace("CommandOrCtrl", "CommandOrControl");
            let sent = accel.clone();
            gs.on_shortcut(norm.as_str(), move |_app, _sc, ev| {
                if ev.state == ShortcutState::Pressed {
                    if let Some(br) = bridge::get() {
                        br.send(json!({ "t": "shortcut", "a": sent }));
                    }
                }
            })
            .map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
        "shortcut.unregister" => {
            let accel = s(a, "accelerator").unwrap_or("").replace("CmdOrCtrl", "CommandOrControl");
            let _ = gs.unregister(accel.as_str());
            Ok(Value::Null)
        }
        "shortcut.isRegistered" => {
            let accel = s(a, "accelerator").unwrap_or("").replace("CmdOrCtrl", "CommandOrControl");
            Ok(json!(gs.is_registered(accel.as_str())))
        }
        _ => {
            let _ = gs.unregister_all();
            Ok(Value::Null)
        }
    }
}

fn host_op(app: &AppHandle, op: &str, a: &Value) -> Result<Value, String> {
    match op {
        "window.create" => {
            all_have_left();
            bridge::mark("a window is asked for");
            let r = create_window(app, a);
            #[cfg(target_os = "macos")]
            if let Some(w) = s(a, "label").and_then(|l| app.get_webview_window(l)) {
                kept::keep(&w);
            }
            bridge::mark("the window is made");
            r
        }
        "window.call" => window_call(app, a),
        "dialog.open" => crate::ops::page::dialog_open(app, a),
        "dialog.save" => crate::ops::page::dialog_save(app, a),
        "dialog.message" => crate::ops::page::dialog_message(app, a),
        "dialog.error" => {
            use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
            app.dialog()
                .message(s(a, "content").unwrap_or(""))
                .title(s(a, "title").unwrap_or("Akron Code"))
                .kind(MessageDialogKind::Error)
                .blocking_show();
            Ok(Value::Null)
        }
        "shell.openExternal" => {
            #[cfg(target_os = "linux")]
            if let Some(r) = crate::linux::open(s(a, "url").unwrap_or("")) {
                return r.map(|()| Value::Null);
            }
            use tauri_plugin_opener::OpenerExt;
            app.opener().open_url(s(a, "url").unwrap_or(""), None::<&str>).map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
        "shell.openPath" => {
            #[cfg(target_os = "linux")]
            if let Some(r) = crate::linux::open(s(a, "path").unwrap_or("")) {
                return Ok(json!(r.err().unwrap_or_default()));
            }
            use tauri_plugin_opener::OpenerExt;
            match app.opener().open_path(s(a, "path").unwrap_or(""), None::<&str>) {
                Ok(_) => Ok(json!("")),
                Err(e) => Ok(json!(e.to_string())),
            }
        }
        "shell.showItemInFolder" => {
            use tauri_plugin_opener::OpenerExt;
            app.opener().reveal_item_in_dir(s(a, "path").unwrap_or("")).map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
        "shell.trashItem" => {
            trash::delete(s(a, "path").unwrap_or("")).map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
        "menu.setApplication" => {
            let menu = crate::menu::build_app_menu(app, a.get("template"))?;
            app.set_menu(menu).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        // The menu library waits for the end of a menu inside the main thread's loop. On Linux nothing else of the app was
        // done meanwhile: the answer of an agent stood still as long as a menu was open.
        #[cfg(target_os = "linux")]
        "menu.popup" => crate::ops::page::popup(app, s(a, "label").ok_or("label missing")?, a.get("template").unwrap_or(&Value::Null)),
        #[cfg(not(target_os = "linux"))]
        "menu.popup" => {
            let menu = crate::menu::build_menu(app, a.get("template").unwrap_or(&json!([])))?;
            let w = win(app, a)?;
            w.popup_menu(&menu).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        op if op.starts_with("tray.") => tray_op(app, op, a),
        op if op.starts_with("shortcut.") => shortcut_op(app, op, a),
        "screen.displays" => Ok(displays(app)),
        "screen.cursor" => {
            let p = app.cursor_position().map_err(|e| e.to_string())?;
            let sf = app.primary_monitor().ok().flatten().map(|m| m.scale_factor()).unwrap_or(1.0);
            Ok(json!({ "x": (p.x / sf).round(), "y": (p.y / sf).round() }))
        }
        "theme.set" => {
            let t = match s(a, "source") {
                Some("light") => Some(Theme::Light),
                Some("dark") => Some(Theme::Dark),
                _ => None,
            };
            app.set_theme(t);
            Ok(json!({ "theme": system_theme(app) }))
        }
        "app.hide" => {
            #[cfg(target_os = "macos")]
            app.hide().map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "app.show" => {
            #[cfg(target_os = "macos")]
            app.show().map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "app.badge" => {
            let count = a.get("count").and_then(|v| v.as_i64());
            for (_, w) in app.webview_windows() {
                let _ = w.set_badge_count(count.filter(|c| *c > 0));
                break;
            }
            Ok(Value::Null)
        }
        "app.quit" => {
            if let Some(br) = bridge::get() {
                br.quitting.store(true, Ordering::SeqCst);
            }
            let code = a.get("code").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            app.exit(code);
            Ok(Value::Null)
        }
        "app.relaunch" => {
            if let Some(br) = bridge::get() {
                br.quitting.store(true, Ordering::SeqCst);
            }
            app.restart();
        }
        _ => crate::ops::run(app, op, a).unwrap_or_else(|| Err(format!("not available in the Tauri build yet: {}", op))),
    }
}

pub fn run_host_op(app: AppHandle, msg: Value) {
    tauri::async_runtime::spawn_blocking(move || {
        let id = msg.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let op = s(&msg, "op").unwrap_or("").to_string();
        let a = msg.get("a").cloned().unwrap_or(Value::Null);
        let reply = match host_op(&app, &op, &a) {
            Ok(v) => json!({ "t": "hostResult", "id": id, "ok": true, "v": v }),
            Err(e) => json!({ "t": "hostResult", "id": id, "ok": false, "e": e }),
        };
        if let Some(br) = bridge::get() {
            br.send(reply);
        }
    });
}

/// Windows: whether anybody can see the window is told to its page (macOS and Linux do it themselves).
fn told_seen(_app: &AppHandle, _label: &str) {
    #[cfg(windows)]
    crate::ops::page::seen(_app, _label);
}

pub fn window_event(window: &Window<Wry>, event: &WindowEvent) {
    let br = match bridge::get() {
        Some(b) => b,
        None => return,
    };
    let label = window.label().to_string();
    let send = |e: &str, extra: Value| {
        br.send(json!({ "t": "win", "w": label, "e": e, "s": window_state(window), "x": extra }));
    };
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let mut closing = CLOSING.lock().unwrap();
            if let Some(i) = closing.iter().position(|l| *l == label) {
                closing.remove(i);
                return;
            }
            // Electron's 'close' can be prevented (an agent still working asks first): the back end decides.
            api.prevent_close();
            drop(closing);
            send("close", Value::Null);
        }
        WindowEvent::Destroyed => {
            has_left(&label);
            #[cfg(target_os = "macos")]
            kept::let_go(window.app_handle(), &label);
            br.send(json!({ "t": "win", "w": label, "e": "closed" }));
        }
        WindowEvent::Focused(true) => {
            told_seen(window.app_handle(), &label);
            send("focus", Value::Null)
        }
        WindowEvent::Focused(false) => send("blur", Value::Null),
        WindowEvent::Moved(_) => send("move", Value::Null),
        WindowEvent::Resized(_) => {
            told_seen(window.app_handle(), &label); // minimising and coming back are changes of the size
            send("resize", Value::Null)
        }
        WindowEvent::ThemeChanged(t) => {
            br.send(json!({ "t": "app", "e": "theme", "theme": if *t == Theme::Light { "light" } else { "dark" } }));
        }
        _ => {}
    }
}

pub fn page_load(webview: &Webview<Wry>, payload: &tauri::webview::PageLoadPayload<'_>) {
    if let Some(br) = bridge::get() {
        let e = match payload.event() {
            tauri::webview::PageLoadEvent::Started => "started",
            tauri::webview::PageLoadEvent::Finished => "finished",
        };
        crate::ops::trace(|| format!("page {} {e} {}", webview.label(), crate::ops::page::short(payload.url().as_str())));
        bridge::mark(&format!("page {} {e}", webview.label()));
        br.send(json!({ "t": "page", "w": webview.label(), "e": e, "u": crate::ops::page::address(webview.label(), payload.url().to_string()) }));
    }
}

/// A page has ended to load under an address that Tauri does not take for one, so that it says nothing itself.
#[cfg(windows)]
pub fn page_ended(label: &str, url: &str) {
    if let Some(br) = bridge::get() {
        br.send(json!({ "t": "page", "w": label, "e": "finished", "u": url }));
    }
}

/// A page of a browser pane has a foreign address and gets nothing; a frame of another origin inside the app's own page
/// needs `allow=` from that page before the system even asks here.
pub fn permission(webview: Webview<Wry>, _: tauri::webview::PermissionKind) -> tauri::webview::PermissionResponse {
    match webview.url() {
        Ok(u) if is_app_url(&u) && !matches!(u.scheme(), "about" | "data" | "blob") => tauri::webview::PermissionResponse::Allow,
        _ => tauri::webview::PermissionResponse::Deny,
    }
}

/// The process of a window's page has ended. macOS says it through Tauri, Linux through WebKitGTK (ops/page/linux.rs).
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub fn page_gone(label: &str) {
    if let Some(br) = bridge::get() {
        br.send(json!({ "t": "page", "w": label, "e": "gone", "u": "" }));
    }
}

pub fn run_event(app: &AppHandle, event: RunEvent) {
    match event {
        RunEvent::ExitRequested { api, code, .. } => {
            let quitting = bridge::get().map(|b| b.quitting.load(Ordering::SeqCst)).unwrap_or(true);
            if code.is_none() && !quitting {
                // The last window closed: the back end decides (Electron's 'window-all-closed').
                api.prevent_exit();
                bridge::notify(app, json!({ "t": "app", "e": "window-all-closed" }));
            }
        }
        RunEvent::Exit => {
            if let Some(b) = bridge::get() {
                b.quitting.store(true, Ordering::SeqCst);
                b.kill_sidecar();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows, .. } => {
            bridge::notify(app, json!({ "t": "app", "e": "activate", "hasVisibleWindows": has_visible_windows }));
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => crate::ops::system::opened(urls.iter().map(|u| u.to_string()).collect()),
        _ => {}
    }
}

/// `akronfile://localhost/<path inside the app>`: the app's own files that are not part of the Vite build
/// (the About window, Computer Use panel and the like). Never anything outside the app folder.
pub fn serve_app_file(_ctx: UriSchemeContext<'_, Wry>, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let not_found = || Response::builder().status(404).body(Vec::new()).unwrap();
    let root = match bridge::get() {
        Some(b) => b.app_root.clone(),
        None => return not_found(),
    };
    let raw = req.uri().path().trim_start_matches('/');
    let decoded = percent_decode(raw);
    let rel = Path::new(&decoded);
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return not_found();
    }
    let full = root.join(rel);
    let full = match full.canonicalize().map(bridge::plain) {
        Ok(p) if p.starts_with(&root) => p,
        _ => return not_found(),
    };
    match std::fs::read(&full) {
        Ok(bytes) => Response::builder()
            .header("Content-Type", mime_for(&full))
            .header("Access-Control-Allow-Origin", "*")
            .body(bytes)
            .unwrap(),
        Err(_) => not_found(),
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn mime_for(p: &Path) -> &'static str {
    match p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_links_of_the_app_are_handed_on() {
        let given = ["--hidden", "akron://chat/1", "HELIO://old", "https://akroncode.dev", "akron:/x", "ä", ""].map(std::ffi::OsString::from);
        assert_eq!(links(given.into_iter()), ["akron://chat/1", "HELIO://old"]);
    }
}
