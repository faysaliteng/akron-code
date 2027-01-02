//! Windows: WebView2. Written after its documentation and type-checked, not tried on a computer yet.
//! What WebView2 has no call for goes through its developer tools protocol (DevTools itself stays shut).

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{mpsc, Mutex};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview, Wry};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, ContextMenuRequestedEventHandler, DevToolsProtocolEventReceivedEventHandler, NavigationCompletedEventHandler,
    PrintToPdfCompletedHandler, WebResourceRequestedEventHandler,
};
use windows::core::{Interface, BOOL, HRESULT, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, S_OK, WPARAM};
use windows::Win32::UI::Controls::*;
use windows::Win32::UI::WindowsAndMessaging::*;

use super::{flag, heard, number, on_main, text, texts, Frame, Paper, Way};

type Answer<T> = Result<T, String>;
type Win = windows::core::Result<()>;

struct Page {
    controller: ICoreWebView2Controller,
    view: ICoreWebView2,
    env: ICoreWebView2Environment,
}
thread_local! {
    static PAGES: RefCell<HashMap<String, Page>> = RefCell::default();
    static FRAME: Cell<Frame> = const { Cell::new(Frame::Top) };
    /// By window: what only its page's protocol tells.
    static KNOWN: RefCell<HashMap<String, Known>> = RefCell::default();
    /// The questions to the back end that are open: may the page of this window go there?
    static WAITS: RefCell<HashMap<u64, (String, Step)>> = RefCell::default();
}
#[derive(Default)]
struct Known {
    /// The protocol's name for the whole page, as opposed to a frame in it.
    main: String,
    /// The whole page wants to leave: its request is held until the back end has answered.
    leaves: bool,
    /// It may not: the end of that step is no failure of the page.
    refused: bool,
    /// Why the last load of the whole page failed, in Chromium's words. WebView2 itself often says only "unknown".
    failed: String,
    /// The page is a text in its address (`data:`), which WebView2 calls "about:blank" from then on.
    inside: Option<String>,
    /// Requests under way: method, address, what for.
    asked: HashMap<String, (String, String, &'static str)>,
}
enum Step {
    /// A held request, by its number.
    Request(String),
    /// Not a request of the network: the page goes there anew once it may.
    Address(String),
}
/// A page may start to load: which address it will have.
pub fn starts(label: &str, url: &tauri::Url) {
    known_of(label, |k| k.inside = (url.scheme() == "data").then(|| url.to_string()));
}
/// The address that WebView2 tells, or the one that it hides.
pub fn address(label: &str, url: String) -> String {
    if url != "about:blank" && !url.is_empty() {
        return url;
    }
    known_of(label, |k| k.inside.clone()).unwrap_or(url)
}
fn known_of<T>(label: &str, f: impl FnOnce(&mut Known) -> T) -> T {
    KNOWN.with_borrow_mut(|k| f(k.entry(label.to_string()).or_default()))
}
fn next() -> u64 {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}
/// Message boxes that are open: the window of each, by the caller's number.
static BOXES: Mutex<Vec<(u64, isize, i32)>> = Mutex::new(Vec::new());

fn e(x: windows::core::Error) -> String {
    x.message()
}
/// A text that WebView2 gives and we have to free.
fn taken(get: impl FnOnce(*mut PWSTR) -> Win) -> String {
    let mut p = PWSTR::null();
    if get(&mut p).is_err() {
        return String::new();
    }
    webview2_com::take_pwstr(p)
}

pub fn known(label: &str) -> bool {
    PAGES.with_borrow(|p| p.contains_key(label))
}
fn on_page<T: Send + 'static>(app: &AppHandle, label: &str, f: impl FnOnce(&Page) -> Answer<T> + Send + 'static) -> Answer<T> {
    let label = label.to_string();
    on_main(app, move |_| PAGES.with_borrow(|p| f(p.get(&label).ok_or_else(|| format!("no window {label}"))?)))?
}

/// One call of the developer tools protocol; the answer comes as JSON.
fn ask(app: &AppHandle, label: &str, method: &str, args: Value) -> Answer<Value> {
    ask_within(app, label, method, args, Some(std::time::Duration::from_secs(30)))
}
fn ask_within(app: &AppHandle, label: &str, method: &str, args: Value, limit: Option<std::time::Duration>) -> Answer<Value> {
    let (tx, rx) = mpsc::channel::<Answer<Value>>();
    let (what, method, args) = (method, HSTRING::from(method), HSTRING::from(args.to_string()));
    on_page(app, label, move |p| {
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, json| {
            let _ = tx.send(r.map_err(e).and_then(|()| serde_json::from_str(&json).map_err(|e| e.to_string())));
            Ok(())
        }));
        // SAFETY: live COM objects on the thread they belong to.
        unsafe { p.view.CallDevToolsProtocolMethod(&method, &args, &done) }.map_err(e)
    })?;
    match limit {
        Some(limit) => rx.recv_timeout(limit).map_err(|_| format!("WebView2 gave no answer to {what}"))?,
        None => rx.recv().map_err(|_| "the window was closed".to_string())?,
    }
}
/// The same from the main thread, without waiting: `then` gets the answer.
unsafe fn tell_then(view: &ICoreWebView2, method: &str, args: Value, then: impl FnOnce(Value) + 'static) -> Win {
    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, json| {
        then(serde_json::from_str(&json).unwrap_or_default());
        Ok(())
    }));
    view.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(args.to_string()), &done)
}
unsafe fn tell(view: &ICoreWebView2, method: &str, args: Value) -> Win {
    tell_then(view, method, args, |_| ())
}
/// What the protocol tells by itself.
unsafe fn on_event(view: &ICoreWebView2, name: &str, f: impl Fn(Value) + 'static) -> Win {
    let on = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
        if let Some(args) = args {
            f(serde_json::from_str(&taken(|p| unsafe { args.ParameterObjectAsJson(p) })).unwrap_or_default());
        }
        Ok(())
    }));
    let mut token = 0i64;
    view.GetDevToolsProtocolEventReceiver(&HSTRING::from(name))?.add_DevToolsProtocolEventReceived(&on, &mut token)
}

pub fn begin() {
    spelling::begin();
}

pub fn attach(w: &Webview<Wry>) {
    let (app, label) = (w.app_handle().clone(), w.label().to_string());
    let done = w.with_webview(move |p| {
        // SAFETY: this window's own live objects on the main thread.
        if let Err(x) = unsafe { listen(app, &label, p.controller(), p.environment()) } {
            eprintln!("[page] {label}: {}", x.message());
        }
    });
    if let Err(e) = done {
        eprintln!("[page] {e}");
    }
}

unsafe fn listen(app: AppHandle, label: &str, controller: ICoreWebView2Controller, env: ICoreWebView2Environment) -> Win {
    let view = controller.CoreWebView2()?;
    let mut token = 0i64;
    // Our script runs in a world of its own and speaks through a binding that only this world has.
    let own = label.to_string();
    on_event(&view, "Runtime.bindingCalled", move |v| {
        if text(&v, "name") == "akronPage" {
            if let Ok(m) = serde_json::from_str(text(&v, "payload")) {
                heard(&app, &own, &m);
            }
        }
    })?;
    // An error that nothing caught: Chromium tells it only to the scripts of the page itself, not to one in a world of its own.
    let own = label.to_string();
    on_event(&view, "Runtime.exceptionThrown", move |v| {
        let d = &v["exceptionDetails"];
        let what = d["exception"]["description"].as_str().map(String::from).unwrap_or_else(|| d["exception"]["value"].to_string());
        let begin = text(d, "text"); // "Uncaught"; a promise that failed is told by page-console.js
        if !begin.contains("in promise") {
            let line = number(d, "lineNumber").unwrap_or(0.0) as i64 + 1;
            crate::ops::event("page", "console", json!({ "label": own, "level": "error", "text": format!("{begin} {}", what.lines().next().unwrap_or("")), "source": d["url"].as_str().unwrap_or(""), "line": line }));
        }
    })?;
    if super::contents().contains_key(label) {
        requests(&view, label)?;
    }
    tell(&view, "Runtime.enable", json!({}))?;
    tell(&view, "Page.enable", json!({}))?;
    tell(&view, "Runtime.addBinding", json!({ "name": "akronPage", "executionContextName": "akron-page" }))?;
    let script = format!("globalThis.__akronInput = globalThis.__akronWords = true;\n{}", super::EVENTS_JS);
    tell(&view, "Page.addScriptToEvaluateOnNewDocument", json!({ "source": script, "worldName": "akron-page", "runImmediately": true }))?;

    if let Ok(v) = view.cast::<ICoreWebView2_11>() {
        let on = ContextMenuRequestedEventHandler::create(Box::new({
            let label = label.to_string();
            move |_, args| {
                let Some(args) = args else { return Ok(()) };
                if super::menu(&label) {
                    // SAFETY: the event is live during this call.
                    unsafe { args.SetHandled(true) }?;
                }
                Ok(())
            }
        }));
        v.add_ContextMenuRequested(&on, &mut token)?;
    }
    let on = NavigationCompletedEventHandler::create(Box::new({
        let label = label.to_string();
        move |view, args| {
            let (Some(view), Some(args)) = (view, args) else { return Ok(()) };
            let mut good = BOOL(0);
            let mut why = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
            // SAFETY: as above.
            unsafe { (args.IsSuccess(&mut good)?, args.WebErrorStatus(&mut why)?) };
            let refused = known_of(&label, |k| std::mem::take(&mut k.refused));
            let now = taken(|p| unsafe { view.Source(p) });
            crate::ops::trace(|| format!("page {label} completed: good {}, reason {}, refused {refused}, source {:?}", good.as_bool(), why.0, crate::ops::page::short(&now)));
            if good.as_bool() && now.parse::<tauri::Url>().is_err() {
                crate::host::page_ended(&label, &address(&label, String::new()));
            }
            if good.as_bool() || (refused && why == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED) {
                return Ok(());
            }
            if let Some(code) = chromium(why) {
                let (own, url) = (label.clone(), taken(|p| unsafe { view.Source(p) }));
                // The protocol's own word for it comes before the answer to a question that is asked now.
                let then = move |_| {
                    let said = known_of(&own, |k| std::mem::take(&mut k.failed));
                    crate::ops::event("page", "failed", json!({ "label": own, "domain": "net", "code": code, "text": said, "url": url }));
                };
                // SAFETY: as above.
                unsafe { tell_then(&view, "Page.getFrameTree", json!({}), then) }?;
            }
            Ok(())
        }
    }));
    view.add_NavigationCompleted(&on, &mut token)?;
    PAGES.with_borrow_mut(|p| p.insert(label.to_string(), Page { controller, view, env }));
    Ok(())
}
/// What a page from elsewhere asks the network for, and whether it may leave for another address.
unsafe fn requests(view: &ICoreWebView2, label: &str) -> Win {
    KNOWN.with_borrow_mut(|k| k.insert(label.to_string(), Known::default()));
    let own = label.to_string();
    tell_then(view, "Page.getFrameTree", json!({}), move |v| known_of(&own, |k| k.main = text(&v["frameTree"]["frame"], "id").to_string()))?;
    let own = label.to_string();
    on_event(view, "Network.requestWillBeSent", move |v| {
        known_of(&own, |k| {
            let what = match text(&v, "type") {
                "Document" if text(&v, "frameId") == k.main => "mainFrame",
                "Document" => "subFrame",
                "Stylesheet" => "stylesheet",
                "Image" => "image",
                "Media" => "media",
                "Font" => "font",
                "Script" => "script",
                "XHR" | "Fetch" | "Preflight" => "xhr",
                "WebSocket" => "webSocket",
                "Ping" => "ping",
                _ => "other",
            };
            let q = &v["request"];
            k.asked.insert(text(&v, "requestId").to_string(), (text(q, "method").to_string(), text(q, "url").chars().take(2000).collect(), what));
        });
    })?;
    let own = label.to_string();
    on_event(view, "Network.responseReceived", move |v| {
        let Some((method, url, what)) = known_of(&own, |k| k.asked.remove(text(&v, "requestId"))) else { return };
        // A file and a text in the address have no status; Chromium calls them 200.
        let status = number(&v["response"], "status").filter(|s| *s > 0.0).unwrap_or(200.0) as i64;
        crate::ops::event("page", "resource", json!({ "label": own, "url": url, "method": method, "type": what, "status": status, "cached": flag(&v["response"], "fromDiskCache", false) }));
    })?;
    let own = label.to_string();
    on_event(view, "Network.loadingFailed", move |v| {
        let Some((method, url, what)) = known_of(&own, |k| k.asked.remove(text(&v, "requestId"))) else { return };
        let why = text(&v, "errorText");
        if what == "mainFrame" {
            known_of(&own, |k| k.failed = why.to_string());
        }
        crate::ops::event("page", "resource", json!({ "label": own, "url": url, "method": method, "type": what, "status": 0, "error": { "domain": "net", "code": if flag(&v, "canceled", false) { -3 } else { -2 }, "text": why } }));
    })?;
    let (own, v) = (label.to_string(), view.clone());
    on_event(view, "Fetch.requestPaused", move |q| {
        let id = text(&q, "requestId").to_string();
        let page = known_of(&own, |k| text(&q, "frameId") == k.main && std::mem::take(&mut k.leaves));
        if !page {
            // SAFETY: a live COM object on its own thread.
            let _ = unsafe { tell(&v, "Fetch.continueRequest", json!({ "requestId": id })) };
            return;
        }
        let n = next();
        WAITS.with_borrow_mut(|w| w.insert(n, (own.clone(), Step::Request(id))));
        crate::ops::event("page", "navigate", json!({ "label": own, "id": n, "url": q["request"]["url"], "redirect": q.get("redirectedRequestId").is_some() }));
    })
}
/// WebView2's reason in Chromium's numbers. An answer such as 404 is a page like any other.
fn chromium(s: COREWEBVIEW2_WEB_ERROR_STATUS) -> Option<i32> {
    Some(match s {
        COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED | COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED => return None,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT => -200,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED => -201,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED => -202,
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => -118,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => -101,
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => -106,
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => -102,
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => -105,
        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED => -3,
        COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => -310,
        _ => {
            eprintln!("[page] WebView2 gives no reason that is known here: {}", s.0);
            -2
        }
    })
}

/// WebView2 tells nobody which words it finds misspelt, so Windows' own spell checker is asked, as WebView2 does itself.
/// `None`: right in one of the languages, or there is no dictionary. `tell` is called on the thread of the dictionaries.
pub fn misspelt(word: &str, tell: impl FnOnce(Option<Vec<String>>) + Send + 'static) {
    spelling::ask(word.to_string(), Box::new(tell));
}
mod spelling {
    use std::sync::{mpsc, OnceLock};
    use std::time::Duration;

    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Globalization::{GetUserPreferredUILanguages, ISpellChecker, ISpellCheckerFactory, SpellCheckerFactory, MUI_LANGUAGE_NAME};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};

    type Tell = Box<dyn FnOnce(Option<Vec<String>>) + Send>;
    static WORDS: OnceLock<mpsc::Sender<(String, Tell)>> = OnceLock::new();

    /// The dictionaries have a thread of their own: on the main one the whole app stands still while Windows loads them for the
    /// first word (on 1 January 2027 that word's menu came more than 2 s late on GitHub's Windows). They are loaded a little
    /// after the start, or when a word is asked for before that.
    pub fn begin() {
        let (tx, rx) = mpsc::channel::<(String, Tell)>();
        let run = move || {
            // SAFETY: the first use of COM on this thread. Where it fails there are no dictionaries, and no word is wrong.
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let mut early = rx.recv_timeout(Duration::from_secs(3)).ok();
            let all = checkers();
            while let Some((word, tell)) = early.take().or_else(|| rx.recv().ok()) {
                #[cfg(feature = "drive")]
                std::thread::sleep(Duration::from_millis(super::HOLD.load(std::sync::atomic::Ordering::SeqCst)));
                tell(look_up(&all, &word));
                #[cfg(feature = "drive")]
                super::OPEN.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            }
        };
        if std::thread::Builder::new().name("akron-spelling".into()).spawn(run).is_ok() {
            drop(WORDS.set(tx));
        }
    }
    pub fn ask(word: String, tell: Tell) {
        #[cfg(feature = "drive")]
        super::OPEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        // Without that thread the menu comes all the same, only without guesses.
        let Some(to) = WORDS.get() else { return tell(None) };
        if let Err(mpsc::SendError((_, tell))) = to.send((word, tell)) {
            tell(None);
        }
    }
    fn look_up(all: &[ISpellChecker], word: &str) -> Option<Vec<String>> {
        if all.is_empty() || all.iter().any(|c| right(c, word)) {
            return None;
        }
        let mut out: Vec<String> = vec![];
        for g in all.iter().flat_map(|c| guesses(c, word)) {
            if !out.contains(&g) {
                out.push(g);
            }
        }
        out.truncate(5);
        Some(out)
    }

    /// The languages of the person's Windows, the first one first; English where there is a dictionary for none of them.
    fn languages() -> Vec<String> {
        let (mut n, mut len) = (0u32, 0u32);
        // SAFETY: asked twice, first for the size; the list is names that end with 0 and an empty one at the end.
        unsafe {
            if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut n, None, &mut len).is_err() || len == 0 {
                return vec![];
            }
            let mut b = vec![0u16; len as usize];
            if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut n, Some(PWSTR(b.as_mut_ptr())), &mut len).is_err() {
                return vec![];
            }
            String::from_utf16_lossy(&b).split('\0').filter(|l| !l.is_empty()).map(String::from).collect()
        }
    }
    fn checkers() -> Vec<ISpellChecker> {
        // SAFETY: COM runs on this thread, which alone has these objects.
        unsafe {
            let Ok(f) = CoCreateInstance::<_, ISpellCheckerFactory>(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER) else { return vec![] };
            let of = |l: &str| Some(HSTRING::from(l)).filter(|l| f.IsSupported(l).is_ok_and(|y| y.as_bool())).and_then(|l| f.CreateSpellChecker(&l).ok());
            let own: Vec<_> = languages().iter().filter_map(|l| of(l)).collect();
            if own.is_empty() { of("en-US").into_iter().collect() } else { own }
        }
    }
    fn right(c: &ISpellChecker, word: &str) -> bool {
        let mut one = None;
        // SAFETY: a live object of this thread. No first fault, or no answer: the word counts as right.
        unsafe { c.Check(&HSTRING::from(word)).map_or(true, |faults| faults.Next(&mut one).0 != 0 || one.is_none()) }
    }
    fn guesses(c: &ISpellChecker, word: &str) -> Vec<String> {
        // SAFETY: as above; each word is ours to free, which take_pwstr does.
        unsafe {
            let Ok(list) = c.Suggest(&HSTRING::from(word)) else { return vec![] };
            let mut out = vec![];
            loop {
                let (mut one, mut n) = ([PWSTR::null()], 0u32);
                if list.Next(&mut one, Some(&mut n)).0 != 0 || n == 0 {
                    return out;
                }
                out.push(webview2_com::take_pwstr(one[0]));
            }
        }
    }
}
/// Of a page from elsewhere the protocol tells every request (`requests`); in the app's own pages their script tells what went wrong.
pub fn sees_requests(label: &str) -> bool {
    super::contents().contains_key(label)
}
/// WebView2 asks only for the whole page.
pub fn frame() -> Frame {
    let _ = |w: Way| matches!(w, Way::Ask);
    FRAME.get()
}
/// WebView2 cannot wait for an answer. So the step goes on, and its request is held (`Fetch.requestPaused`), form and all. What
/// is no request of the network ends here, and the page goes there anew once it may.
pub fn hold(label: &str, url: &tauri::Url) -> Option<bool> {
    if matches!(url.scheme(), "http" | "https") {
        known_of(label, |k| k.leaves = true);
        return Some(true);
    }
    known_of(label, |k| k.refused = true);
    let n = next();
    WAITS.with_borrow_mut(|w| w.insert(n, (label.to_string(), Step::Address(url.to_string()))));
    crate::ops::event("page", "navigate", json!({ "label": label, "id": n, "url": url.as_str(), "redirect": false }));
    Some(false)
}
pub fn decided(app: &AppHandle, id: u64, allow: bool) -> Answer<()> {
    on_main(app, move |_| {
        let Some((label, step)) = WAITS.with_borrow_mut(|w| w.remove(&id)) else { return };
        let Some(view) = PAGES.with_borrow(|p| p.get(&label).map(|p| p.view.clone())) else { return };
        // SAFETY: a live COM object on its own thread. A page that has gone elsewhere in the meantime refuses, which is right.
        let _ = unsafe {
            match step {
                Step::Request(r) if allow => tell(&view, "Fetch.continueRequest", json!({ "requestId": r })),
                Step::Request(r) => {
                    known_of(&label, |k| k.refused = true);
                    tell(&view, "Fetch.failRequest", json!({ "requestId": r, "errorReason": "Aborted" }))
                }
                Step::Address(url) if allow => {
                    if let Some(p) = super::contents().get_mut(&label) {
                        p.pending = true;
                    }
                    view.Navigate(&HSTRING::from(url))
                }
                Step::Address(_) => Ok(()),
            }
        };
    })
}

pub fn edit(app: &AppHandle, label: &str, cmd: &str, words: &str) -> Answer<Value> {
    if cmd == "insert" {
        // The word that the right click hit is marked only now (page-events.js, `caretWord`). When it is no longer there, nothing is written.
        let tree = ask(app, label, "Page.getFrameTree", json!({}))?;
        let world = ask(app, label, "Page.createIsolatedWorld", json!({ "frameId": tree["frameTree"]["frame"]["id"], "worldName": "akron-page" }))?; // the one that our script has
        let there = ask(app, label, "Runtime.evaluate", json!({ "expression": "__akronTakeWord()", "contextId": world["executionContextId"], "returnByValue": true }))?;
        if there["result"]["value"] != json!(true) {
            return Ok(Value::Null);
        }
        return ask(app, label, "Input.insertText", json!({ "text": words })).map(|_| Value::Null);
    }
    let name = match cmd {
        "undo" => "Undo",
        "redo" => "Redo",
        "cut" => "Cut",
        "copy" => "Copy",
        "paste" => "Paste",
        "pasteAndMatchStyle" => "PasteAndMatchStyle",
        "delete" => "Delete",
        "selectAll" => "SelectAll",
        _ => return Err(format!("unknown command {cmd}")),
    };
    ask(app, label, "Input.dispatchKeyEvent", json!({ "type": "rawKeyDown", "commands": [name] })).map(|_| Value::Null)
}

pub fn load(app: &AppHandle, label: &str, a: &Value) -> Answer<Value> {
    // WebKit's block list, as the patterns that this protocol knows.
    let hosts = ["169.254.*", "100.100.100.200*", "metadata/*", "metadata:*", "metadata.google.internal*", "metadata.azure.internal*", "instance-data*", "[fe8*", "[fe9*", "[fea*", "[feb*", "[fd00:ec2:*", "[::ffff:a9fe:*"];
    let blocked: Vec<String> = hosts.iter().map(|h| format!("*://{h}")).collect();
    ask(app, label, "Network.enable", json!({}))?;
    ask(app, label, "Network.setBlockedURLs", json!({ "urls": blocked }))?;
    if super::contents().get(label).is_some_and(|p| !p.js) {
        ask(app, label, "Emulation.setScriptExecutionDisabled", json!({ "value": true }))?;
    }
    ask(app, label, "Fetch.enable", json!({ "patterns": [{ "urlPattern": "*", "resourceType": "Document", "requestStage": "Request" }] }))?;
    let (url, root, behind) = (HSTRING::from(text(a, "url")), PathBuf::from(text(a, "root")), flag(a, "behind", false));
    on_page(app, label, move |p| {
        // SAFETY: live COM objects on the thread they belong to.
        unsafe {
            if behind {
                stand_behind(&p.controller).map_err(e)?;
            }
            if !root.as_os_str().is_empty() {
                stay_within(p, root).map_err(e)?;
            }
            p.view.Navigate(&url).map_err(e)?;
        }
        Ok(Value::Null)
    })
}
/// A local page reads its own folder and nothing else of the disk.
unsafe fn stay_within(p: &Page, root: PathBuf) -> Win {
    let env = p.env.clone();
    let mut token = 0i64;
    let on = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        // SAFETY: the event is live during this call.
        unsafe {
            let request = args.Request()?;
            let url = taken(|p| request.Uri(p));
            let file = url.parse::<tauri::Url>().ok().and_then(|u| u.to_file_path().ok()).and_then(|f| f.canonicalize().ok());
            let inside = file.is_some_and(|f| root.canonicalize().is_ok_and(|r| f.starts_with(r)));
            if !inside {
                let no = env.CreateWebResourceResponse(None::<&windows::Win32::System::Com::IStream>, 403, &HSTRING::from("Forbidden"), &HSTRING::from(""))?;
                args.SetResponse(&no)?;
            }
        }
        Ok(())
    }));
    #[allow(deprecated)]
    p.view.AddWebResourceRequestedFilter(&HSTRING::from("file:///*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
    p.view.add_WebResourceRequested(&on, &mut token)
}
/// Drawn as if it were seen, but outside every screen and in no list of windows.
unsafe fn stand_behind(c: &ICoreWebView2Controller) -> Win {
    let mut own = HWND::default();
    c.ParentWindow(&mut own)?;
    let top = GetAncestor(own, GA_ROOT);
    let style = GetWindowLongPtrW(top, GWL_EXSTYLE);
    SetWindowLongPtrW(top, GWL_EXSTYLE, (style | WS_EX_TOOLWINDOW.0 as isize | WS_EX_NOACTIVATE.0 as isize) & !(WS_EX_APPWINDOW.0 as isize));
    SetWindowPos(top, None, -30000, 100, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW)
}

/// WebView2 draws nothing for a window that is not shown, and the answer to a question for its picture never comes. For as long
/// as `f` takes, such a window stands outside every screen.
/// Chromium in Electron tells a page that its window is hidden or minimised (`document.visibilityState`), and then
/// draws nothing and lets its timers rest. WebView2 does that only when it is told.
pub fn seen(app: &AppHandle, label: &str) {
    let _ = on_page(app, label, |p| {
        let mut own = HWND::default();
        let mut is = BOOL(0);
        // SAFETY: the window of a live controller, on its own thread.
        unsafe {
            p.controller.ParentWindow(&mut own).map_err(e)?;
            let top = GetAncestor(own, GA_ROOT);
            let now = IsWindowVisible(top).as_bool() && !IsIconic(top).as_bool();
            p.controller.IsVisible(&mut is).map_err(e)?;
            if is.as_bool() != now {
                p.controller.SetIsVisible(now).map_err(e)?;
            }
            Ok(())
        }
    });
}

fn drawn<T>(app: &AppHandle, label: &str, f: impl FnOnce() -> Answer<T>) -> Answer<T> {
    let was = on_page(app, label, |p| {
        let mut own = HWND::default();
        let mut seen = BOOL(0);
        let mut at = windows::Win32::Foundation::RECT::default();
        // SAFETY: the window of a live controller, on its own thread.
        unsafe {
            p.controller.ParentWindow(&mut own).map_err(e)?;
            let top = GetAncestor(own, GA_ROOT);
            p.controller.IsVisible(&mut seen).map_err(e)?;
            if IsWindowVisible(top).as_bool() {
                if seen.as_bool() {
                    return Ok(None);
                }
                p.controller.SetIsVisible(true).map_err(e)?; // minimised: nothing to move, it only has to draw again
                return Ok(Some(None));
            }
            GetWindowRect(top, &mut at).map_err(e)?;
            let style = GetWindowLongPtrW(top, GWL_EXSTYLE);
            stand_behind(&p.controller).map_err(e)?;
            p.controller.SetIsVisible(true).map_err(e)?;
            Ok(Some(Some((top.0 as isize, style, at.left, at.top, seen.as_bool()))))
        }
    })?;
    let got = f();
    if let Some(None) = was {
        seen(app, label);
    }
    if let Some(Some((top, style, x, y, seen))) = was {
        let _ = on_page(app, label, move |p| {
            // SAFETY: as above.
            unsafe {
                let top = HWND(top as *mut _);
                let _ = SetWindowPos(top, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW);
                SetWindowLongPtrW(top, GWL_EXSTYLE, style);
                p.controller.SetIsVisible(seen).map_err(e)
            }
        });
    }
    got
}

pub fn eval(app: &AppHandle, label: &str, code: &str, _expr: bool) -> Answer<Value> {
    // A script may wait as long as it likes.
    let r = ask_within(app, label, "Runtime.evaluate", json!({ "expression": code, "awaitPromise": true, "returnByValue": true, "userGesture": true }), None)?;
    if let Some(x) = r.get("exceptionDetails") {
        let said = x["exception"]["description"].as_str().or(x["text"].as_str()).unwrap_or("the script failed");
        return Err(said.lines().next().unwrap_or(said).to_string());
    }
    Ok(r["result"]["value"].clone())
}

pub fn capture(app: &AppHandle, label: &str, rect: Option<&Value>) -> Answer<Value> {
    let mut how = json!({ "format": "png", "fromSurface": true });
    if let Some(r) = rect {
        let n = |k| number(r, k).unwrap_or(0.0).max(0.0);
        how["clip"] = json!({ "x": n("x"), "y": n("y"), "width": n("width"), "height": n("height"), "scale": 1 });
    }
    let r = drawn(app, label, || ask_within(app, label, "Page.captureScreenshot", how, Some(std::time::Duration::from_secs(20))))?;
    Ok(json!({ "png": r["data"].as_str().ok_or("no picture of the page")? }))
}

pub fn pdf(app: &AppHandle, label: &str, p: &Paper) -> Answer<Vec<u8>> {
    drawn(app, label, || printed(app, label, p))
}
fn printed(app: &AppHandle, label: &str, p: &Paper) -> Answer<Vec<u8>> {
    let file = super::temp_file("pdf")?;
    let (path, w, h, m, scale, colours) = (HSTRING::from(file.as_os_str()), p.width / 72.0, p.height / 72.0, p.margins.map(|x| x / 72.0), p.scale, p.background);
    let (tx, rx) = mpsc::channel::<Answer<()>>();
    on_page(app, label, move |p| {
        // SAFETY: live COM objects on the thread they belong to.
        unsafe {
            let s = p.env.cast::<ICoreWebView2Environment6>().map_err(e)?.CreatePrintSettings().map_err(e)?;
            (|| {
                s.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
                s.SetPageWidth(w)?;
                s.SetPageHeight(h)?;
                s.SetMarginTop(m[0])?;
                s.SetMarginRight(m[1])?;
                s.SetMarginBottom(m[2])?;
                s.SetMarginLeft(m[3])?;
                s.SetScaleFactor(scale)?;
                s.SetShouldPrintBackgrounds(colours)?;
                s.SetShouldPrintHeaderAndFooter(false)
            })()
            .map_err(e)?;
            let done = PrintToPdfCompletedHandler::create(Box::new(move |r, good| {
                let _ = tx.send(r.map_err(e).and_then(|()| if good { Ok(()) } else { Err("no PDF was made".into()) }));
                Ok(())
            }));
            p.view.cast::<ICoreWebView2_7>().map_err(e)?.PrintToPdf(&path, &s, &done).map_err(e)
        }
    })?;
    let done = rx.recv_timeout(std::time::Duration::from_secs(60)).map_err(|_| "WebView2 made no PDF in a minute".to_string())?;
    let bytes = done.and_then(|()| std::fs::read(&file).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&file);
    bytes
}
pub fn print(app: &AppHandle, label: &str) -> Answer<()> {
    // SAFETY: as above.
    on_page(app, label, |p| unsafe { p.view.cast::<ICoreWebView2_16>().map_err(e)?.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM).map_err(e) })
}

// ---- dialogs

/// The window of files is the dialog plugin's, which is Windows' own.
pub fn open(app: &AppHandle, a: &Value) -> Answer<Value> {
    crate::host::dialog_open(app, a)
}
pub fn save(app: &AppHandle, a: &Value) -> Answer<Value> {
    crate::host::dialog_save(app, a)
}

const FIRST: i32 = 100; // above the numbers that Windows gives its own buttons
/// A task dialog on this thread, with a message loop of its own; Electron does the same (message_box_win.cc).
pub fn message(app: &AppHandle, a: &Value) -> Answer<Value> {
    let mut names = texts(a, "buttons");
    if names.is_empty() {
        names.push("OK".into());
    }
    let cancel = number(a, "cancelId").unwrap_or(0.0) as i32;
    let first = number(a, "defaultId").map(|x| x as i32).filter(|x| (0..names.len() as i32).contains(x));
    let owner = app.get_webview_window(text(a, "parent")).filter(|w| w.is_visible().unwrap_or(false)).and_then(|w| w.hwnd().ok());
    let wide: Vec<HSTRING> = names.iter().map(HSTRING::from).collect();
    let buttons: Vec<TASKDIALOG_BUTTON> = wide.iter().enumerate().map(|(i, w)| TASKDIALOG_BUTTON { nButtonID: FIRST + i as i32, pszButtonText: PCWSTR(w.as_ptr()) }).collect();
    let title = if text(a, "title").is_empty() { "Akron Code" } else { text(a, "title") };
    let (title, main, detail, check) = (HSTRING::from(title), HSTRING::from(text(a, "message")), HSTRING::from(text(a, "detail")), HSTRING::from(text(a, "checkboxLabel")));
    let id = a.get("id").and_then(Value::as_u64).unwrap_or(0);
    let mark = (id, FIRST + cancel);
    let how = TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT | TDF_POSITION_RELATIVE_TO_WINDOW;
    let mut c = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: owner.map(|h| HWND(h.0)).unwrap_or_default(),
        dwFlags: if flag(a, "checkboxChecked", false) { how | TDF_VERIFICATION_FLAG_CHECKED } else { how },
        pszWindowTitle: PCWSTR(title.as_ptr()),
        pszMainInstruction: PCWSTR(main.as_ptr()),
        pszContent: PCWSTR(detail.as_ptr()),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: first.map_or(0, |i| FIRST + i),
        pfCallback: Some(opened),
        lpCallbackData: std::ptr::from_ref(&mark) as isize,
        ..Default::default()
    };
    c.Anonymous1.pszMainIcon = match text(a, "type") {
        "error" => TD_ERROR_ICON,
        "warning" => TD_WARNING_ICON,
        "none" | "" => PCWSTR::null(),
        _ => TD_INFORMATION_ICON,
    };
    if !check.is_empty() {
        c.pszVerificationText = PCWSTR(check.as_ptr());
    }
    let (mut pressed, mut checked) = (0i32, BOOL(0));
    // SAFETY: everything that the structure points at lives until the call returns.
    let shown = unsafe { TaskDialogIndirect(&c, Some(&mut pressed), None, Some(&mut checked)) };
    BOXES.lock().unwrap_or_else(|e| e.into_inner()).retain(|(i, _, _)| *i != id);
    shown.map_err(e)?;
    let response = if pressed >= FIRST { pressed - FIRST } else { cancel };
    Ok(json!({ "response": response, "checkboxChecked": checked.as_bool() }))
}
unsafe extern "system" fn opened(h: HWND, what: TASKDIALOG_NOTIFICATIONS, _: WPARAM, _: LPARAM, mark: isize) -> HRESULT {
    if what == TDN_CREATED {
        let (id, cancel) = *(mark as *const (u64, i32));
        BOXES.lock().unwrap_or_else(|e| e.into_inner()).push((id, h.0 as isize, cancel));
    }
    S_OK
}
pub fn close_dialog(_: &AppHandle, id: u64) -> Answer<()> {
    let open = BOXES.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(i, _, _)| *i == id).copied();
    if let Some((_, h, cancel)) = open {
        // SAFETY: a message to a window that may be gone by now does nothing.
        unsafe { PostMessageW(Some(HWND(h as *mut _)), TDM_CLICK_BUTTON.0 as u32, WPARAM(cancel as usize), LPARAM(0)) }.map_err(e)?;
    }
    Ok(())
}

/// For the tests: how long each word is held up (ms), and how many words wait for their answer.
#[cfg(feature = "drive")]
static HOLD: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
#[cfg(feature = "drive")]
static OPEN: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

#[cfg(feature = "drive")]
pub fn test(app: &AppHandle, label: &str, a: &Value) -> Answer<Value> {
    match text(a, "do") {
        "spelling" => {
            use std::sync::atomic::Ordering::SeqCst;
            if let Some(ms) = number(a, "hold") {
                HOLD.store(ms as u64, SeqCst);
            }
            Ok(json!({ "open": OPEN.load(SeqCst) }))
        }
        "rightClick" => {
            for kind in ["mousePressed", "mouseReleased"] {
                ask(app, label, "Input.dispatchMouseEvent", json!({ "type": kind, "x": number(a, "x"), "y": number(a, "y"), "button": "right", "clickCount": 1 }))?;
            }
            Ok(Value::Null)
        }
        "key" => {
            let key = text(a, "key");
            for kind in ["keyDown", "keyUp"] {
                ask(app, label, "Input.dispatchKeyEvent", json!({ "type": kind, "key": key, "text": if kind == "keyDown" { key } else { "" }, "windowsVirtualKeyCode": key.to_uppercase().bytes().next().unwrap_or(0) }))?;
            }
            Ok(Value::Null)
        }
        // The process that draws this page ends, as in a crash. No answer can come from it.
        "crash" => {
            let _ = ask(app, label, "Page.crash", json!({}));
            Ok(json!({ "ended": true }))
        }
        "where" => {
            let w = app.get_webview_window(label).ok_or("no window")?;
            let p = w.outer_position().map_err(|e| e.to_string())?;
            let h = w.hwnd().map_err(|e| e.to_string())?;
            // SAFETY: questions about a window of this process.
            let seen = unsafe { IsWindowVisible(h).as_bool() && !windows::Win32::Graphics::Gdi::MonitorFromWindow(h, windows::Win32::Graphics::Gdi::MONITOR_DEFAULTTONULL).is_invalid() };
            Ok(json!({ "x": p.x, "y": p.y, "seen": seen, "alpha": 1 }))
        }
        // SAFETY: questions and messages to windows of this process; one that is gone by now does nothing.
        "sheet" => unsafe { drive::question(text(a, "press")) },
        // SAFETY: as above.
        "menu" => unsafe { drive::menu(text(a, "press")) },
        other => Err(format!("unknown test {other}")),
    }
}

/// What a test sees of the boxes and menus that Windows draws, and presses there.
#[cfg(feature = "drive")]
mod drive {
    use super::*;

    unsafe extern "system" fn each(h: HWND, into: LPARAM) -> BOOL {
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid == std::process::id() && IsWindowVisible(h).as_bool() {
            (*(into.0 as *mut Vec<HWND>)).push(h);
        }
        true.into()
    }
    unsafe fn windows(inside: Option<HWND>) -> Vec<HWND> {
        let mut all: Vec<HWND> = vec![];
        let into = LPARAM(&mut all as *mut _ as isize);
        match inside {
            Some(h) => drop(EnumChildWindows(Some(h), Some(each), into)),
            None => drop(EnumWindows(Some(each), into)),
        }
        all
    }
    unsafe fn class_of(h: HWND) -> String {
        let mut t = [0u16; 128];
        let n = GetClassNameW(h, &mut t);
        String::from_utf16_lossy(&t[..n as usize])
    }
    unsafe fn title_of(h: HWND) -> String {
        let mut t = [0u16; 512];
        let n = GetWindowTextW(h, &mut t);
        String::from_utf16_lossy(&t[..n as usize]).replace('&', "")
    }

    /// The box in front: its title, its buttons, which one has Return. Its other words stand in no window of their own;
    /// the test asks Windows' own reader for them. `press`: a button by its words, or "ok" and "cancel" by their numbers.
    pub unsafe fn question(press: &str) -> Answer<Value> {
        let Some(h) = windows(None).into_iter().find(|h| class_of(*h) == "#32770") else { return Ok(Value::Null) };
        let buttons: Vec<HWND> = windows(Some(h)).into_iter().filter(|b| class_of(*b) == "Button" && !title_of(*b).is_empty()).collect();
        let default = buttons.iter().find(|b| GetWindowLongPtrW(**b, GWL_STYLE) & 0xf == BS_DEFPUSHBUTTON as isize).map(|b| title_of(*b)).unwrap_or_default();
        let seen = json!({ "class": "#32770", "said": [title_of(h)], "buttons": buttons.iter().map(|b| json!({ "title": title_of(*b), "key": "" })).collect::<Vec<_>>(), "default": default });
        match (press, buttons.iter().find(|b| title_of(**b) == press)) {
            ("", _) => {}
            ("ok" | "cancel", None) => PostMessageW(Some(h), WM_COMMAND, WPARAM(if press == "ok" { 1 } else { 2 }), LPARAM(0)).map_err(e)?,
            (_, Some(b)) => PostMessageW(Some(*b), BM_CLICK, WPARAM(0), LPARAM(0)).map_err(e)?,
            _ => return Err(format!("no button {press}: {seen}")),
        }
        Ok(seen)
    }

    /// The menu on the screen: its lines. `press` goes to a line with the arrow key and takes it with Return, "esc" closes it.
    pub unsafe fn menu(press: &str) -> Answer<Value> {
        const MN_GETHMENU: u32 = 0x01e1;
        let Some(h) = windows(None).into_iter().find(|h| class_of(*h) == "#32768") else { return Ok(Value::Null) };
        let m = HMENU(SendMessageW(h, MN_GETHMENU, None, None).0 as *mut _);
        let all: Vec<String> = (0..GetMenuItemCount(Some(m)).max(0))
            .map(|i| {
                let mut t = [0u16; 256];
                let n = GetMenuStringW(m, i as u32, Some(&mut t), MF_BYPOSITION);
                String::from_utf16_lossy(&t[..n.max(0) as usize]).split('\t').next().unwrap_or("").replace('&', "")
            })
            .collect();
        let key = |k: usize| PostMessageW(Some(h), WM_KEYDOWN, WPARAM(k), LPARAM(0)).map_err(e);
        match all.iter().position(|t| t == press) {
            _ if press.is_empty() => {}
            Some(at) => {
                for _ in 0..all[..=at].iter().filter(|t| !t.is_empty()).count() {
                    key(0x28)?;
                }
                key(0x0d)?;
            }
            None => key(0x1b)?,
        }
        Ok(json!(all))
    }
}

#[cfg(test)]
mod tests {
    /// On the main thread it would hold up the whole app while Windows loads its dictionaries.
    #[test]
    fn a_word_is_looked_up_on_another_thread() {
        let (tx, rx) = std::sync::mpsc::channel();
        super::spelling::begin();
        for word in ["recieve", "receive"] {
            let tx = tx.clone();
            super::misspelt(word, move |guesses| drop(tx.send((std::thread::current().id(), guesses))));
        }
        let next = || rx.recv_timeout(std::time::Duration::from_secs(60)).expect("an answer");
        let (there, wrong) = next();
        assert_ne!(there, std::thread::current().id());
        assert!(wrong.expect("misspelt").contains(&"receive".to_string()));
        assert_eq!(next().1, None);
    }
}
