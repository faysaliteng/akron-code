//! Pages: the right-click menu, dialogs, pictures (capturePage), PDF (printToPDF), printing, console messages, and
//! windows that show a page which is not the app's own. Node side: electron-shim/areas/page.js; what runs in the page:
//! src-tauri/bridge/page-*.js. Each system has its own file; macOS is the one that was tried.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url, WebviewWindowBuilder, Wry};

#[cfg(target_os = "linux")]
#[path = "page/linux.rs"]
mod os;
#[cfg(target_os = "linux")]
pub use os::popup;
#[cfg(windows)]
pub use os::seen;
#[cfg(target_os = "macos")]
#[path = "page/mac.rs"]
mod os;
#[cfg(target_os = "windows")]
#[path = "page/win.rs"]
mod os;

/// In the page's own script world, before its scripts.
const CONSOLE_JS: &str = include_str!("../../bridge/page-console.js");
/// In a world of its own, in every frame; it posts to `akronPage`.
const EVENTS_JS: &str = include_str!("../../bridge/page-events.js");

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    let label = text(a, "label");
    if matches!(name, "load" | "eval" | "edit" | "capture" | "pdf" | "print") {
        attached(app, label)?;
    }
    match name {
        "start" => start(app),
        "prepare" => {
            let p = Content { js: flag(a, "js", true), private: flag(a, "private", false), free: false, pending: false };
            contents().insert(label.to_string(), p);
            Ok(Value::Null)
        }
        "forget" => Ok(json!(contents().remove(label).is_some())),
        "load" => {
            let found = contents().get_mut(label).map(|p| (p.pending, p.free) = (true, flag(a, "free", false)));
            found.ok_or("this window shows the app's own pages")?;
            os::load(app, label, a)
        }
        "decide" => os::decided(app, number(a, "id").unwrap_or(0.0) as u64, flag(a, "allow", false)).map(|_| Value::Null),
        "eval" => os::eval(app, label, text(a, "code"), flag(a, "expr", true)),
        "edit" => os::edit(app, label, text(a, "cmd"), text(a, "text")),
        "capture" => os::capture(app, label, a.get("rect").filter(|r| r.is_object())),
        "pdf" => Ok(json!({ "pdf": encode(&os::pdf(app, label, &Paper::from(a))?) })),
        "print" if crate::host::unseen() => Err("an unseen test run prints nothing".into()),
        "print" => os::print(app, label).map(|_| Value::Null),
        "closeDialog" => os::close_dialog(app, a.get("id").and_then(Value::as_u64).unwrap_or(0)).map(|_| Value::Null),
        #[cfg(feature = "drive")]
        "test" => os::test(app, label, a),
        _ => Err(format!("not available in the Tauri build yet: page.{name}")),
    }
}

/// A new window exists for the Node side before the main thread has attached its page here.
fn attached(app: &AppHandle, label: &str) -> Result<(), String> {
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        let own = label.to_string();
        if on_main(app, move |_| os::known(&own))? {
            return Ok(());
        }
        if app.get_webview_window(label).is_none() || Instant::now() > end {
            return Err(format!("no window {label}"));
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

pub fn dialog_message(app: &AppHandle, a: &Value) -> Result<Value, String> {
    os::message(app, a)
}
pub fn dialog_open(app: &AppHandle, a: &Value) -> Result<Value, String> {
    os::open(app, a)
}
pub fn dialog_save(app: &AppHandle, a: &Value) -> Result<Value, String> {
    os::save(app, a)
}

/// A window whose page is not the app's own: a made page, an artifact, a document to print. The Node side announces it
/// (`page.prepare`) before the window is made.
struct Content {
    js: bool,
    private: bool,
    /// Where the system cannot wait for the Node side's word (Windows): the page may lead elsewhere by itself, and the
    /// Node side only hears of it. Otherwise the attempt is refused and told, as in the app's own window.
    free: bool,
    /// The next address of the whole page is the one that the Node side asked for.
    pending: bool,
}
fn contents() -> std::sync::MutexGuard<'static, HashMap<String, Content>> {
    static ALL: OnceLock<Mutex<HashMap<String, Content>>> = OnceLock::new();
    ALL.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Is this a window of the app itself, and not one that shows a page from elsewhere? WebKit lets a page that nobody sees wait
/// with its microphone until it is seen (MediaDevices.cpp, `whenVisible`), without a word: the standby that waits for its name
/// and the voice button would hear nothing in a minimised window. The app's own windows are freed of that, no other page is.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn own(label: &str) -> bool {
    !contents().contains_key(label)
}
/// Whether the window stands there. On macOS a page is told so for a moment though it does not (mac.rs, `asks`).
pub fn is_visible(w: &tauri::Window<Wry>) -> bool {
    #[cfg(target_os = "macos")]
    return os::is_visible(w);
    #[cfg(not(target_os = "macos"))]
    w.is_visible().unwrap_or(false)
}
/// A test with a microphone that the web view makes up; the real one is never opened by a test.
#[cfg(feature = "drive")]
pub(super) fn made_up_microphone() -> bool {
    std::env::var_os("AKRON_MOCK_MIC").is_some()
}

/// What a new window needs from here (host.rs, create_window).
pub fn builder<'a>(wb: WebviewWindowBuilder<'a, Wry, AppHandle>, label: &str) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let own = label.to_string();
    let wb = wb.on_download(move |_, e| download(&own, e));
    let all = contents();
    let Some(p) = all.get(label) else { return wb };
    let wb = wb.incognito(p.private).background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    // Windows: the page's own scripts are shut in `load`. WebView2's setting would shut ours as well, which draw and measure the page.
    if p.js || cfg!(windows) { wb } else { wb.disable_javascript() }
}

/// A file that a page gives (a link with `download`): it is fetched into a folder of its own, then the Node side asks
/// where it shall go, as Electron does before it.
fn download(label: &str, e: tauri::webview::DownloadEvent<'_>) -> bool {
    static ALL: Mutex<Vec<(String, std::path::PathBuf)>> = Mutex::new(Vec::new());
    let mut all = ALL.lock().unwrap_or_else(|e| e.into_inner());
    match e {
        tauri::webview::DownloadEvent::Requested { url, destination } => {
            let Some(name) = destination.file_name().map(|n| n.to_os_string()) else { return false };
            let Ok(folder) = temp_file("download") else { return false };
            if std::fs::create_dir(&folder).is_err() {
                return false;
            }
            *destination = folder.join(name);
            all.push((url.to_string(), destination.clone()));
            true
        }
        tauri::webview::DownloadEvent::Finished { url, success, .. } => {
            if let Some(i) = all.iter().position(|(u, _)| *u == url.as_str()) {
                let (url, path) = all.remove(i);
                crate::ops::event("page", "downloaded", json!({ "label": label, "url": url.chars().take(2000).collect::<String>(), "path": path, "ok": success }));
            }
            true
        }
        _ => true,
    }
}

/// May the window go to this address? `None`: not such a window, the app's own rule decides.
pub fn may_open(label: &str, url: &Url) -> Option<bool> {
    let way = way(label, url, os::frame())?;
    crate::ops::trace(|| format!("page {label} wants {}: {}", short(url.as_str()), match way { Way::Open => "open", Way::Shut => "shut", Way::Ask => "ask" }));
    Some(match way {
        Way::Open => {
            #[cfg(windows)]
            os::starts(label, url);
            true
        }
        Way::Shut => false,
        Way::Ask => os::hold(label, url).unwrap_or_else(|| contents().get(label).is_some_and(|p| p.free)),
    })
}
/// The beginning of an address, for a line of a log.
pub fn short(url: &str) -> String {
    url.chars().take(60).collect()
}
enum Way {
    Open,
    Shut,
    /// The whole page leads elsewhere by itself: Electron's `will-navigate`, which the back end may prevent.
    Ask,
}
fn way(label: &str, url: &Url, frame: Frame) -> Option<Way> {
    let mut all = contents();
    let p = all.get_mut(label)?;
    // The app's own addresses are never open to a foreign page: what comes from them may call the app.
    let own = matches!(url.scheme(), "tauri" | "akronfile") || matches!(url.host_str(), Some("tauri.localhost" | "akronfile.localhost" | "ipc.localhost"));
    Some(if own || !matches!(url.scheme(), "http" | "https" | "file" | "data" | "blob" | "about") {
        Way::Shut
    } else if !matches!(frame, Frame::Top) || url.as_str() == "about:blank" || std::mem::take(&mut p.pending) {
        Way::Open
    } else {
        Way::Ask
    })
}
/// The address of a window's page, as the back end knows it.
pub fn address(label: &str, url: String) -> String {
    #[cfg(windows)]
    let url = if contents().contains_key(label) { os::address(label, url) } else { url };
    #[cfg(not(windows))]
    let _ = label;
    url
}
/// Which part of a window a navigation is for.
#[allow(dead_code)]
#[derive(Clone, Copy)]
enum Frame {
    Top,
    Inner,
    /// A window of its own (`target=_blank`); whether it opens is decided there.
    New,
}

/// Puts the page scripts into every window that is made from now on.
fn start(app: &AppHandle) -> Result<Value, String> {
    static DONE: OnceLock<()> = OnceLock::new();
    if DONE.set(()).is_err() {
        return Ok(Value::Null);
    }
    app.plugin(
        tauri::plugin::Builder::<Wry>::new("akron-page")
            .js_init_script_on_all_frames(CONSOLE_JS)
            .on_webview_ready(|w| os::attach(&w))
            .build(),
    )
    .map_err(|e| e.to_string())?;
    on_main(app, |_| os::begin())?;
    Ok(Value::Null)
}

#[cfg(target_os = "macos")]
/// AppKit says so just before it draws a menu. In an unseen run that must never come so far (keep_webkits_menu_shut), and
/// if it does, the run is over before anybody sees it.
pub fn no_menu_in_a_test() {
    if crate::host::unseen() {
        eprintln!("[unseen] a menu was about to open, so this test run ends");
        std::process::exit(86);
    }
}

thread_local! {
    /// The last right click in each window's page. Main thread, like everything that a page says.
    static HIT: RefCell<HashMap<String, (Instant, Value)>> = RefCell::default();
}
fn hit(label: &str) -> Option<Value> {
    HIT.with_borrow_mut(|h| h.remove(label)).filter(|(at, _)| at.elapsed() < Duration::from_secs(3)).map(|(_, p)| p)
}
/// Counts the right clicks of all pages.
static CLICKS: AtomicU64 = AtomicU64::new(0);

/// The page left a right click to the app: the back end builds the menu from what was hit (electron/main.js,
/// attachContextMenu). `false`: nothing was hit, so it is another menu, such as the list of a `<select>`.
/// A word in a text field is looked up first. The menu comes with the answer, whenever that is (Windows loads its dictionaries
/// for the first one), and not at all when the person has clicked elsewhere by then.
fn menu(label: &str) -> bool {
    let Some(mut params) = hit(label) else { return false };
    let word = params.as_object_mut().and_then(|p| p.remove("word")).and_then(|w| w.as_str().map(String::from)).unwrap_or_default();
    if word.is_empty() {
        crate::ops::event("page", "menu", json!({ "label": label, "params": params }));
        return true;
    }
    let (label, click, asked) = (label.to_string(), CLICKS.load(Ordering::SeqCst), word.clone());
    os::misspelt(&asked, move |guesses| {
        if CLICKS.load(Ordering::SeqCst) != click {
            return;
        }
        if let Some(guesses) = guesses {
            (params["misspelledWord"], params["dictionarySuggestions"]) = (json!(word), json!(guesses));
        }
        crate::ops::event("page", "menu", json!({ "label": label, "params": params }));
    });
    true
}

/// What a page script (page-events.js) reported.
fn heard(app: &AppHandle, label: &str, m: &Value) {
    let mut v = m.clone();
    v["label"] = json!(label);
    match text(m, "k") {
        "hit" => {
            CLICKS.fetch_add(1, Ordering::SeqCst);
            HIT.with_borrow_mut(|h| h.insert(label.to_string(), (Instant::now(), m["v"].clone())));
        }
        "kept" => drop(hit(label)),
        "menu" => drop(menu(label)),
        "console" => crate::ops::event("page", "console", v),
        "moved" => crate::ops::event("page", "moved", v),
        "resource" if !os::sees_requests(label) => crate::ops::event("page", "resource", v),
        "input" => crate::ops::event("page", "input", json!({ "label": label, "input": m["v"] })),
        "print" if !crate::host::unseen() => {
            let (app, label) = (app.clone(), label.to_string());
            std::thread::spawn(move || os::print(&app, &label));
        }
        _ => {}
    }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn number(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}
fn flag(v: &Value, k: &str, otherwise: bool) -> bool {
    v.get(k).and_then(Value::as_bool).unwrap_or(otherwise)
}
fn texts(v: &Value, k: &str) -> Vec<String> {
    v.get(k).and_then(Value::as_array).map(|l| l.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

/// Runs `f` on the main thread and waits for what it gives.
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    let own = app.clone();
    app.run_on_main_thread(move || drop(tx.send(super::held(|| f(&own))))).map_err(|e| e.to_string())?;
    rx.recv().map_err(|_| "the app is ending".to_string())?
}

/// The sheet of a PDF, in points (1/72 inch). The Node side has worked out Electron's options.
#[allow(dead_code)]
struct Paper {
    width: f64,
    height: f64,
    /// top, right, bottom, left
    margins: [f64; 4],
    scale: f64,
    background: bool,
}
impl Paper {
    fn from(a: &Value) -> Paper {
        let m = |i: usize| a["margins"][i].as_f64().unwrap_or(28.8).max(0.0);
        Paper {
            width: number(a, "width").unwrap_or(612.0).clamp(36.0, 14400.0),
            height: number(a, "height").unwrap_or(792.0).clamp(36.0, 14400.0),
            margins: [m(0), m(1), m(2), m(3)],
            scale: number(a, "scale").unwrap_or(1.0).clamp(0.1, 2.0),
            background: flag(a, "background", false),
        }
    }
}

/// A file of our own in the temp folder, for what a system can only write to a file.
#[allow(dead_code)]
fn temp_file(ending: &str) -> Result<std::path::PathBuf, String> {
    let mut r = [0u8; 12];
    getrandom::getrandom(&mut r).map_err(|e| e.to_string())?;
    Ok(std::env::temp_dir().join(format!("akron-{}.{ending}", r.iter().map(|b| format!("{b:02x}")).collect::<String>())))
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
fn encode(b: &[u8]) -> String {
    let mut out = Vec::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            out.push(if i <= c.len() { B64[(n >> (18 - 6 * i)) as usize & 63] } else { b'=' });
        }
    }
    String::from_utf8(out).unwrap_or_default()
}
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // the picture of a message box, which only macOS shows
fn decode(s: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let (mut n, mut bits) = (0u32, 0);
    for c in s.bytes().filter(|c| *c != b'=' && !c.is_ascii_whitespace()) {
        let v = B64.iter().position(|x| *x == c).ok_or("not base64")? as u32;
        n = n << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((n >> bits) as u8);
            n &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_goes_there_and_back() {
        for t in ["", "a", "ab", "abc", "abcd", "\u{0}\u{1f600}"] {
            assert_eq!(decode(&encode(t.as_bytes())).unwrap(), t.as_bytes());
        }
        assert_eq!(encode(b"alice and bob"), "YWxpY2UgYW5kIGJvYg==");
        assert!(decode("a*b").is_err());
    }
}
