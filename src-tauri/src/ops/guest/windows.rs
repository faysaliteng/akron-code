//! Guests on Windows: WebView2 views of their own, each in a child window over the app's page. The contract is that of
//! mac.rs. Written and type-checked, not tried on a running Windows yet.
//!
//! What differs from macOS: WebView2 knows no separate script worlds in its own interface, so the scripts, their way to
//! the app and `executeJavaScript` go through the DevTools protocol, which has them. A load cannot be held open while
//! the back end thinks: one that a page starts is stopped and started again when the answer is yes (a form that is sent
//! goes on at once and is stopped when the answer is no). Every file is asked about once more when it is read.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::result::Result; // webview2_com has one of its own
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, *};
use windows::core::{w, Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetFocus, SetFocus};
use windows::Win32::UI::WindowsAndMessaging::*;

const LONG: Duration = Duration::from_secs(30);
const WORLD: &str = "akron";
/// The script that the other systems share speaks to `window.webkit.messageHandlers.akron`; in the guest's own world that is this binding.
const WAY: &str = "window.webkit={messageHandlers:{akron:{postMessage:(s)=>akronPost(String(s))}}};";
static APP: OnceLock<AppHandle> = OnceLock::new();

type Done<T> = Box<dyn FnOnce(T)>;

thread_local! {
    static GUESTS: RefCell<HashMap<u64, Rc<Guest>>> = RefCell::new(HashMap::new());
    static WAITING: RefCell<HashMap<u64, (u64, Done<Option<Value>>)>> = RefCell::new(HashMap::new());
    static NEXT: Cell<u64> = const { Cell::new(1) };
    static ENV: RefCell<Option<ICoreWebView2Environment>> = const { RefCell::new(None) };
    static SAVES: RefCell<HashMap<u64, (u64, ICoreWebView2DownloadOperation)>> = RefCell::new(HashMap::new());
}

struct Guest {
    id: u64,
    partition: String,
    main: HWND, // the app's window
    host: HWND, // the place of the tag; it cuts off what is outside of it
    ctl: ICoreWebView2Controller,
    view: ICoreWebView2,
    placed: Cell<u64>,
    expect: RefCell<Option<String>>,
    /// Addresses of the app that a newer one took the place of before their load began. It is not to begin any more.
    late: RefCell<Vec<String>>,
    /// The load that the app started: the number of its navigation as soon as that is known.
    mine: Cell<Option<u64>>,
    starting: Cell<bool>,
    loading: Cell<bool>,
    own_page: Cell<bool>,
    own_nav: Cell<Option<u64>>, // the number of the navigation to our own page
    /// A redirect that waits for the back end's answer: the number of its navigation, until WebView2 has told its end. A load
    /// that begins before that end is lost without a word (seen on Windows, 27 December 2026).
    turned: Cell<Option<u64>>,
    /// Where it leads to, once the back end has let it: the address, and whether the app had started the load.
    then: RefCell<Option<(String, bool)>>,
    no: Cell<u64>, // the back end's number of the load
    runs: RefCell<Vec<(u64, u64)>>, // the last navigations, each with the number under which it began
    ran: Cell<u64>, // the one that the load on its way belongs to; a newer one may have been asked for already
    failed: Cell<Option<i32>>, // why the last document did not come, by the protocol; WebView2 itself often says only "unknown"
    at: RefCell<String>,
    inspected: Cell<bool>,
}

fn number() -> u64 {
    NEXT.with(|n| n.replace(n.get() + 1))
}
fn tell(id: u64, e: &str, v: Value) {
    crate::ops::event("guest", "ev", json!({ "id": id, "e": e, "v": v }));
}
/// Asks the back end; `done` runs once, on the main thread, with the answer or with `None` when the guest goes.
fn ask(id: u64, kind: &str, mut v: Value, done: impl FnOnce(Option<Value>) + 'static) {
    let n = number();
    WAITING.with(|l| l.borrow_mut().insert(n, (id, Box::new(done))));
    v["n"] = json!(n);
    v["kind"] = json!(kind);
    tell(id, "ask", v);
}
fn yes(v: &Option<Value>) -> bool {
    v.as_ref().and_then(Value::as_bool).unwrap_or(false)
}
fn guest(id: u64) -> Option<Rc<Guest>> {
    GUESTS.with(|g| g.borrow().get(&id).cloned())
}
fn num(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn why(e: windows::core::Error) -> String {
    e.message()
}
/// A text that a call of WebView2 writes into a pointer.
fn read(f: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut p = PWSTR::null();
    match f(&mut p) {
        Ok(()) => take_pwstr(p),
        Err(_) => String::new(),
    }
}
fn flag(f: impl FnOnce(*mut BOOL) -> windows::core::Result<()>) -> bool {
    let mut b = BOOL::default();
    f(&mut b).is_ok() && b.as_bool()
}
fn origin(u: &str) -> String {
    tauri::Url::parse(u).map(|u| format!("{}://{}{}", u.scheme(), u.host_str().unwrap_or(""), u.port().map(|p| format!(":{p}")).unwrap_or_default())).unwrap_or_default()
}
fn same_address(a: &str, b: &str) -> bool {
    a.trim_end_matches('/') == b.trim_end_matches('/')
}
fn rect(v: &Value, scale: f64) -> RECT {
    let at = |i: usize| v.get(i).and_then(Value::as_f64).unwrap_or(0.0) * scale;
    RECT { left: at(0).round() as i32, top: at(1).round() as i32, right: (at(0) + at(2)).round() as i32, bottom: (at(1) + at(3)).round() as i32 }
}

fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(LONG).map_err(|_| "the window did not answer".to_string())?
}
fn with(app: &AppHandle, id: u64, f: impl FnOnce(&Rc<Guest>) -> Result<Value, String> + Send + 'static) -> Result<Value, String> {
    on_main(app, move || match guest(id) {
        Some(g) => f(&g),
        None => Err("the page is gone".into()),
    })
}
/// For what WebView2 answers later: `f` gets the way for the answer, this thread waits for it (never the main thread).
fn later<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(mpsc::Sender<Result<T, String>>) -> Result<(), String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    on_main(app, move || f(tx))?;
    rx.recv_timeout(LONG).map_err(|_| "the page did not answer".to_string())?
}

/// A call of the DevTools protocol.
fn cdp(view: &ICoreWebView2, method: &str, params: Value, done: impl FnOnce(Result<Value, String>) + 'static) {
    let h = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, out| {
        done(match r {
            Ok(()) => Ok(serde_json::from_str(&out).unwrap_or(Value::Null)),
            Err(e) => Err(serde_json::from_str::<Value>(&out).ok().and_then(|v| v["message"].as_str().map(str::to_string)).unwrap_or_else(|| why(e))),
        });
        Ok(())
    }));
    // SAFETY: on the main thread; the strings live during the call. A call that fails at once drops `done`.
    let _ = unsafe { view.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params.to_string()), &h) };
}

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    let _ = APP.set(app.clone());
    let id = a.get("id").and_then(Value::as_u64).unwrap_or(0);
    let a = a.clone();
    match name {
        "create" => create(app, id, a),
        "destroy" => on_main(app, move || {
            destroy(id);
            Ok(Value::Null)
        }),
        "place" => with(app, id, move |g| {
            place(g, &a);
            Ok(Value::Null)
        }),
        "load" => with(app, id, move |g| {
            let url = text(&a, "url");
            g.no.set(a.get("no").and_then(Value::as_u64).unwrap_or(0));
            if let Some(before) = g.expect.borrow_mut().replace(url.to_string()) {
                g.late.borrow_mut().push(before);
            }
            g.mine.set(None);
            g.starting.set(true);
            g.own_page.set(false);
            // SAFETY: on the main thread.
            unsafe { g.view.Navigate(&HSTRING::from(url)) }.map_err(|_| "ERR_INVALID_URL".to_string())?;
            Ok(Value::Null)
        }),
        "show" => with(app, id, move |g| {
            g.own_page.set(true);
            *g.at.borrow_mut() = text(&a, "url").to_string();
            // SAFETY: as above.
            unsafe { g.view.NavigateToString(&HSTRING::from(text(&a, "html"))) }.map_err(why)?;
            Ok(Value::Null)
        }),
        "move" => with(app, id, move |g| {
            // SAFETY: as above.
            unsafe {
                match text(&a, "to") {
                    "back" => g.view.GoBack().map_err(why)?,
                    "forward" => g.view.GoForward().map_err(why)?,
                    "reload" => g.view.Reload().map_err(why)?,
                    "fresh" => cdp(&g.view, "Page.reload", json!({ "ignoreCache": true }), |_| {}),
                    _ => g.view.Stop().map_err(why)?,
                }
            }
            Ok(Value::Null)
        }),
        "answer" => on_main(app, move || {
            let n = a.get("n").and_then(Value::as_u64).unwrap_or(0);
            let w = WAITING.with(|l| l.borrow_mut().remove(&n));
            if let Some((_, done)) = w {
                done(a.get("v").cloned().filter(|v| !v.is_null()));
            }
            Ok(Value::Null)
        }),
        "eval" => with(app, id, move |g| {
            eval(g, &a);
            Ok(Value::Null)
        }),
        "picture" => picture(app, id, a),
        "stretch" => with(app, id, move |g| {
            let (w, h) = (num(&a, "w"), num(&a, "h"));
            if w > 0.0 && h > 0.0 {
                cdp(&g.view, "Emulation.setDeviceMetricsOverride", json!({ "width": w as i64, "height": h as i64, "deviceScaleFactor": 0, "mobile": false }), |_| {});
            } else {
                cdp(&g.view, "Emulation.clearDeviceMetricsOverride", json!({}), |_| {});
            }
            Ok(Value::Null)
        }),
        "zoom" => with(app, id, move |g| {
            // SAFETY: as above.
            unsafe { g.ctl.SetZoomFactor(num(&a, "f").clamp(0.25, 5.0)) }.map_err(why)?;
            Ok(Value::Null)
        }),
        "focus" => with(app, id, move |g| {
            // Only from the app's own page, while the person is in this window.
            // SAFETY: plain questions about windows.
            let ok = unsafe { GetForegroundWindow() == g.main && has_focus(g.main) && IsWindowVisible(g.host).as_bool() };
            if ok {
                // SAFETY: on the main thread.
                unsafe { g.ctl.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) }.map_err(why)?;
            }
            Ok(json!(ok))
        }),
        "edit" => with(app, id, move |g| {
            let what = match text(&a, "do") {
                w @ ("copy" | "cut" | "paste" | "selectAll" | "undo" | "redo") => w,
                _ => return Err("unknown edit".into()),
            };
            // A key event may carry an editing command; that is how DevTools types them, too.
            cdp(&g.view, "Input.dispatchKeyEvent", json!({ "type": "rawKeyDown", "commands": [what] }), |_| {});
            Ok(Value::Null)
        }),
        "devtools" => with(app, id, move |g| {
            match a.get("open").and_then(Value::as_bool) {
                Some(true) if crate::host::unseen() => return Err("not in an unseen run".into()),
                Some(true) => {
                    // SAFETY: on the main thread.
                    unsafe { g.view.OpenDevToolsWindow() }.map_err(why)?;
                    g.inspected.set(true);
                }
                Some(false) => g.inspected.set(false), // WebView2 cannot close them; the person does
                None => {}
            }
            Ok(json!({ "open": g.inspected.get() }))
        }),
        "save" => with(app, id, move |g| {
            // WebView2 has no call for it: the page is told to fetch the address as a file, in the guest's own world.
            let code = format!("(()=>{{const a=document.createElement('a');a.href={};a.download='';a.click()}})()", json!(text(&a, "url")));
            in_world(g, move |v, world| cdp(v, "Runtime.evaluate", json!({ "expression": code, "contextId": world, "userGesture": true }), |_| {}));
            Ok(Value::Null)
        }),
        "stopSave" => on_main(app, move || {
            let n = a.get("save").and_then(Value::as_u64).unwrap_or(0);
            if let Some((_, d)) = SAVES.with(|l| l.borrow().get(&n).cloned()) {
                // SAFETY: on the main thread.
                let _ = unsafe { d.Cancel() };
            }
            Ok(Value::Null)
        }),
        "cookie" => later(app, move |tx| {
            let v = one_of(text(&a, "partition"))?;
            let mut c = a["cookie"].clone();
            c["url"] = a["url"].clone();
            cdp(&v, "Network.setCookie", c, move |r| {
                let _ = tx.send(r.and_then(|v| if v["success"].as_bool() == Some(false) { Err("not a cookie".into()) } else { Ok(Value::Null) }));
            });
            Ok(())
        }),
        "cookies" => later(app, move |tx| {
            cdp(&one_of(text(&a, "partition"))?, "Network.getAllCookies", json!({}), move |r| drop(tx.send(r.map(|mut v| v["cookies"].take()))));
            Ok(())
        }),
        "uncookie" => later(app, move |tx| {
            let which = json!({ "name": a["name"], "domain": a["domain"], "path": a["path"] });
            cdp(&one_of(text(&a, "partition"))?, "Network.deleteCookies", which, move |r| drop(tx.send(r.map(|_| Value::Null))));
            Ok(())
        }),
        "clear" => later(app, move |tx| {
            // SAFETY: on the main thread.
            unsafe {
                let p: ICoreWebView2Profile2 = one_of(text(&a, "partition"))?.cast::<ICoreWebView2_13>().and_then(|v| v.Profile()).and_then(|p| p.cast()).map_err(why)?;
                let h = ClearBrowsingDataCompletedHandler::create(Box::new(move |r| {
                    let _ = tx.send(r.map(|_| Value::Null).map_err(why));
                    Ok(())
                }));
                if text(&a, "what") == "cache" { p.ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, &h) } else { p.ClearBrowsingDataAll(&h) }.map_err(why)
            }
        }),
        "state" => with(app, id, move |g| Ok(state_of(g))),
        _ => Err(format!("not available in the Tauri build yet: guest.{name}")),
    }
}

/// Any guest of this store: WebView2 reaches a store only through a view in it.
fn one_of(partition: &str) -> Result<ICoreWebView2, String> {
    GUESTS.with(|l| l.borrow().values().find(|g| g.partition == partition).map(|g| g.view.clone())).ok_or_else(|| "open the browser pane first".into())
}
/// Is the keyboard in this window, but in none of its guests?
fn has_focus(main: HWND) -> bool {
    // SAFETY: plain questions about windows.
    unsafe {
        let f = GetFocus();
        !f.is_invalid() && (f == main || IsChild(main, f).as_bool()) && !GUESTS.with(|l| l.borrow().values().any(|g| IsChild(g.host, f).as_bool()))
    }
}

// ---- making one

unsafe extern "system" fn plain(h: HWND, m: u32, a: WPARAM, b: LPARAM) -> LRESULT {
    // SAFETY: the values are the system's own.
    unsafe { DefWindowProcW(h, m, a, b) }
}
fn host_window(main: HWND) -> Result<HWND, String> {
    const NAME: PCWSTR = w!("AkronGuest");
    // SAFETY: a plain child window of a window of this very thread; registering the class twice does no harm.
    unsafe {
        let own = GetModuleHandleW(None).map_err(why)?;
        RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(plain), hInstance: own.into(), lpszClassName: NAME, ..Default::default() });
        let h = CreateWindowExW(WINDOW_EX_STYLE(0), NAME, PCWSTR::null(), WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 10, 10, Some(main), None, Some(own.into()), None).map_err(why)?;
        let _ = SetWindowPos(h, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        Ok(h)
    }
}

fn create(app: &AppHandle, id: u64, a: Value) -> Result<Value, String> {
    let win = app.get_webview_window(text(&a, "label")).ok_or("the window is gone")?;
    let main = win.hwnd().map_err(|e| e.to_string())?.0 as isize;
    // The pages of the pane live in the browser process of the app's own page, each partition with a profile of its own in it.
    // A process apart would end with the last of them, and the next one would wait seconds for a new one.
    win.with_webview(|p| ENV.with(|l| drop(l.borrow_mut().get_or_insert_with(|| p.environment()).clone()))).map_err(|e| e.to_string())?;
    later(app, move |tx| {
        let main = HWND(main as *mut _);
        let env = ENV.with(|e| e.borrow().clone()).ok_or("the window has no page yet")?;
        let host = host_window(main)?;
        let partition = text(&a, "partition").to_string();
        let made = ControllerDone::create(Box::new(move |r, ctl| {
            let r = r.map_err(why).and_then(|()| ctl.ok_or_else(|| "no page".into())).and_then(|ctl| finish(id, main, host, ctl, &a));
            if r.is_err() {
                // SAFETY: made above, on this thread.
                let _ = unsafe { DestroyWindow(host) };
            }
            let _ = tx.send(r.map(|()| Value::Null));
            Ok(())
        }));
        // SAFETY: on the main thread. Without profiles (WebView2 before 1.0.1245) there is no guest: it would share a store.
        unsafe {
            let env: ICoreWebView2Environment10 = env.cast().map_err(why)?;
            let o = env.CreateCoreWebView2ControllerOptions().map_err(why)?;
            let name: String = partition.trim_start_matches("persist:").chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).take(60).collect();
            o.SetProfileName(&HSTRING::from(name)).map_err(why)?;
            o.SetIsInPrivateModeEnabled(!partition.starts_with("persist:")).map_err(why)?;
            env.CreateCoreWebView2ControllerWithOptions(host, &o, &made).map_err(why)
        }
    })
}
use CreateCoreWebView2ControllerCompletedHandler as ControllerDone;

fn finish(id: u64, main: HWND, host: HWND, ctl: ICoreWebView2Controller, a: &Value) -> Result<(), String> {
    // SAFETY: everything here is on the main thread, with objects that WebView2 has just made.
    unsafe {
        let view = ctl.CoreWebView2().map_err(why)?;
        let set = view.Settings().map_err(why)?;
        set.SetIsWebMessageEnabled(false).map_err(why)?; // the page's own way to an app: shut
        set.SetAreHostObjectsAllowed(false).map_err(why)?;
        set.SetAreDefaultScriptDialogsEnabled(false).map_err(why)?;
        set.SetIsStatusBarEnabled(false).map_err(why)?;
        set.SetIsZoomControlEnabled(false).map_err(why)?;
        set.SetIsBuiltInErrorPageEnabled(false).map_err(why)?;
        let g = Rc::new(Guest {
            id, partition: text(a, "partition").to_string(), main, host, ctl, view,
            placed: Cell::new(0), expect: RefCell::new(None), mine: Cell::new(None), starting: Cell::new(false), loading: Cell::new(false),
            own_page: Cell::new(false), own_nav: Cell::new(None), turned: Cell::new(None), then: RefCell::new(None), late: RefCell::new(Vec::new()), ran: Cell::new(0), failed: Cell::new(None),
            no: Cell::new(0), runs: RefCell::new(Vec::new()), at: RefCell::new(String::new()), inspected: Cell::new(false),
        });
        listen(&g).map_err(why)?;
        let v = &g.view;
        let ok = |_: Result<Value, String>| {};
        cdp(v, "Page.enable", json!({}), ok);
        cdp(v, "Runtime.enable", json!({}), ok);
        cdp(v, "Runtime.addBinding", json!({ "name": "akronPost", "executionContextName": WORLD }), ok);
        cdp(v, "Page.addScriptToEvaluateOnNewDocument", json!({ "source": format!("{WAY}{}", text(a, "side")), "worldName": WORLD }), ok);
        cdp(v, "Page.addScriptToEvaluateOnNewDocument", json!({ "source": text(a, "page") }), ok);
        let ready = format!("if(window===top)addEventListener('DOMContentLoaded',()=>{{{}}},{{once:true}})", text(a, "ready"));
        cdp(v, "Page.addScriptToEvaluateOnNewDocument", json!({ "source": ready, "worldName": WORLD }), ok);
        GUESTS.with(|l| l.borrow_mut().insert(id, g));
    }
    Ok(())
}

// ---- what WebView2 tells and asks

fn source(v: &ICoreWebView2) -> String {
    // SAFETY: a plain property, on the main thread.
    read(|p| unsafe { v.Source(p) })
}
fn state_of(g: &Guest) -> Value {
    // SAFETY: plain properties, on the main thread.
    unsafe {
        json!({
            "url": if g.own_page.get() { g.at.borrow().clone() } else { source(&g.view) }, "title": read(|p| g.view.DocumentTitle(p)),
            "loading": g.loading.get(), "back": flag(|b| g.view.CanGoBack(b)), "fwd": flag(|b| g.view.CanGoForward(b)),
        })
    }
}
fn changed(g: &Guest, key: &str) {
    tell(g.id, "state", json!({ "k": key, "own": g.own_page.get(), "s": state_of(g) }));
}

fn listen(g: &Rc<Guest>) -> windows::core::Result<()> {
    let id = g.id;
    let v = &g.view;
    let mut t = 0i64;
    // Everything here looks the guest up by its number: a handler must not keep it alive.
    // SAFETY: on the main thread; the handlers live as long as the view.
    unsafe {
        v.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let (Some(g), Some(args)) = (guest(id), args) {
                    starting(&g, &args)?;
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let url = read(|p| args.Uri(p));
                let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
                // A file in a frame is asked about when it is read (`files_are_asked_about`).
                if !matches!(scheme.as_str(), "http" | "https" | "about" | "blob" | "data" | "file") {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_ContentLoading(
            &ContentLoadingEventHandler::create(Box::new(move |v, args| {
                if let (Some(g), Some(v), Some(args)) = (guest(id), v, args) {
                    let url = source(&v);
                    if !g.own_page.get() && !flag(|b| args.IsErrorPage(b)) {
                        *g.at.borrow_mut() = url.clone();
                        tell(id, "commit", json!({ "url": url }));
                    }
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |v, args| {
                if let (Some(g), Some(v), Some(args)) = (guest(id), v, args) {
                    let url = source(&v);
                    if !flag(|b| args.IsNewDocument(b)) && !g.own_page.get() && *g.at.borrow() != url {
                        *g.at.borrow_mut() = url.clone();
                        tell(id, "moved", json!({ "url": url }));
                    }
                    changed(&g, "URL");
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |_, _| {
                if let Some(g) = guest(id) {
                    changed(&g, "canGoBack");
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |_, _| {
                if let Some(g) = guest(id) {
                    changed(&g, "title");
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if let (Some(g), Some(args)) = (guest(id), args) {
                    completed(&g, &args)?;
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?; // never a window of WebView2's own: the pane opens a tab
                    tell(id, "popup", json!({ "url": read(|p| args.Uri(p)) }));
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                let t = match kind {
                    COREWEBVIEW2_PERMISSION_KIND_CAMERA => 0,
                    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => 1,
                    _ => return args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY),
                };
                let wait = args.GetDeferral()?;
                ask(id, "media", json!({ "host": origin(&read(|p| args.Uri(p))), "type": t }), move |v| {
                    let _ = args.SetState(if yes(&v) { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY });
                    let _ = wait.Complete();
                });
                Ok(())
            })),
            &mut t,
        )?;
        v.add_ScriptDialogOpening(
            &ScriptDialogOpeningEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND::default();
                args.Kind(&mut kind)?;
                let name = match kind {
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT => "alert",
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT => "prompt",
                    _ => "confirm",
                };
                let wait = args.GetDeferral()?;
                let v = json!({ "text": read(|p| args.Message(p)), "host": origin(&read(|p| args.Uri(p))) });
                ask(id, name, v, move |v| {
                    if let Some(t) = v.as_ref().and_then(Value::as_str) {
                        let _ = args.SetResultText(&HSTRING::from(t));
                        let _ = args.Accept();
                    } else if yes(&v) {
                        let _ = args.Accept();
                    }
                    let _ = wait.Complete();
                });
                Ok(())
            })),
            &mut t,
        )?;
        v.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let (Some(g), Some(args)) = (guest(id), args) {
                    args.ProcessFailedKind(&mut kind)?;
                    if matches!(kind, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) {
                        g.loading.set(false);
                        tell(id, "gone", Value::Null);
                    }
                }
                Ok(())
            })),
            &mut t,
        )?;
        v.cast::<ICoreWebView2_4>()?.add_DownloadStarting(&DownloadStartingEventHandler::create(Box::new(move |_, args| args.map_or(Ok(()), |a| save_as(id, a)))), &mut t)?;
        v.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            // The app shows its own (electron/main.js, attachContextMenu); the guest's script tells what was clicked.
            &ContextMenuRequestedEventHandler::create(Box::new(move |_, args| args.map_or(Ok(()), |a| a.SetHandled(true)))),
            &mut t,
        )?;
        files_are_asked_about(id, v)?;
        let lost = v.GetDevToolsProtocolEventReceiver(w!("Network.loadingFailed"))?;
        lost.add_DevToolsProtocolEventReceived(
            &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                if let (Some(g), Some(args)) = (guest(id), args) {
                    let v: Value = serde_json::from_str(&read(|p| args.ParameterObjectAsJson(p))).unwrap_or(Value::Null);
                    if v["type"] == "Document" && v["canceled"] != true {
                        g.failed.set(v["errorText"].as_str().and_then(told));
                    }
                }
                Ok(())
            })),
            &mut t,
        )?;
        // Only for the event above: the protocol keeps nothing of what the pages load.
        cdp(v, "Network.enable", json!({ "maxTotalBufferSize": 0, "maxResourceBufferSize": 0 }), |_| {});
        let said = v.GetDevToolsProtocolEventReceiver(w!("Runtime.bindingCalled"))?;
        said.add_DevToolsProtocolEventReceived(
            &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                if let (Some(g), Some(args)) = (guest(id), args) {
                    let v: Value = serde_json::from_str(&read(|p| args.ParameterObjectAsJson(p))).unwrap_or(Value::Null);
                    if v["name"] == "akronPost" && !g.own_page.get() {
                        tell(id, "msg", json!({ "m": v["payload"], "main": true })); // only the top page says that it is ready
                    }
                }
                Ok(())
            })),
            &mut t,
        )?;
        g.ctl.add_GotFocus(&FocusChangedEventHandler::create(Box::new(move |_, _| { tell(id, "focus", Value::Null); Ok(()) })), &mut t)?;
        g.ctl.add_LostFocus(&FocusChangedEventHandler::create(Box::new(move |_, _| { tell(id, "blur", Value::Null); Ok(()) })), &mut t)?;
    }
    Ok(())
}

/// Every load of the top page passes here first.
unsafe fn starting(g: &Rc<Guest>, args: &ICoreWebView2NavigationStartingEventArgs) -> windows::core::Result<()> {
    // SAFETY: on the main thread, during the event.
    unsafe {
        let mut nav = 0u64;
        args.NavigationId(&mut nav)?;
        if g.own_page.get() {
            g.own_nav.set(Some(nav));
            return Ok(());
        }
        let url = read(|p| args.Uri(p));
        let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
        let web = scheme == "http" || scheme == "https";
        let redirect = flag(|b| args.IsRedirected(b));
        crate::ops::trace(|| format!("guest {} starting {nav} {}: redirect {redirect}, expects {:?}, late {:?}, no {}", g.id, crate::ops::page::short(&url), g.expect.borrow(), g.late.borrow(), g.no.get()));
        let expected = !redirect && g.expect.borrow().as_deref().is_some_and(|e| same_address(e, &url));
        let go = |mine: bool| {
            if mine {
                g.mine.set(Some(nav));
            }
            g.starting.set(false);
            g.loading.set(true);
            g.ran.set(g.no.get());
            {
                let mut runs = g.runs.borrow_mut();
                runs.retain(|r| r.0 != nav);
                runs.push((nav, g.no.get()));
                let from = runs.len().saturating_sub(16);
                runs.drain(..from);
            }
            g.failed.set(None);
            tell(g.id, if redirect { "redirect" } else { "start" }, json!({ "url": url }));
            changed(g, "loading");
        };
        if expected {
            *g.expect.borrow_mut() = None;
            g.late.borrow_mut().clear();
            go(true);
            return Ok(());
        }
        let before = g.late.borrow().iter().position(|l| !redirect && same_address(l, &url));
        if let Some(n) = before {
            g.late.borrow_mut().remove(n);
            return args.SetCancel(true); // the newer one is right behind it
        }
        let sent = args.RequestHeaders().map(|h| flag(|b| h.Contains(w!("Content-Type"), b))).unwrap_or(false);
        // Back, forward and "load again" of a page that is already allowed come without a sign; they are asked about like a link.
        let v = json!({ "url": url, "main": true, "redirect": redirect, "save": false, "from": origin(&g.at.borrow()), "clicked": flag(|b| args.IsUserInitiated(b)), "again": false, "method": if sent { "POST" } else { "GET" } });
        let id = g.id;
        if web && sent {
            go(false);
            ask(id, "go", v, move |a| {
                if a.as_ref().and_then(Value::as_str) != Some("allow") {
                    if let Some(g) = guest(id) {
                        let _ = g.view.Stop();
                    }
                }
            });
            return Ok(());
        }
        if url == "about:blank" {
            go(false);
            return Ok(());
        }
        // Back, forward and "load again" stay what they are: begun anew they would be a new page, and the way forward were lost.
        // The back end has let this page in before; if it says no now, the load stops.
        let mut kind = COREWEBVIEW2_NAVIGATION_KIND_NEW_DOCUMENT;
        if let Ok(a) = args.cast::<ICoreWebView2NavigationStartingEventArgs3>() {
            let _ = a.NavigationKind(&mut kind);
        }
        if !redirect && kind != COREWEBVIEW2_NAVIGATION_KIND_NEW_DOCUMENT && (web || scheme == "file" || scheme == "blob") {
            go(false);
            ask(id, "go", v, move |a| {
                if a.as_ref().and_then(Value::as_str) != Some("allow") {
                    if let Some(g) = guest(id) {
                        let _ = g.view.Stop();
                    }
                }
            });
            return Ok(());
        }
        args.SetCancel(true)?;
        if web || scheme == "file" || scheme == "blob" {
            let (mine, no) = (redirect && g.mine.get() == Some(nav), g.no.get());
            if redirect {
                g.turned.set(Some(nav));
                *g.then.borrow_mut() = None;
            }
            ask(id, "go", v, move |a| {
                crate::ops::trace(|| format!("guest {id} answer for {}: {a:?}, no was {no}, is {:?}", crate::ops::page::short(&url), guest(id).map(|g| g.no.get())));
                // Another address from the app in the meantime counts more than where the page wanted to go.
                let Some(g) = guest(id) else { return };
                let good = g.no.get() == no && a.as_ref().and_then(Value::as_str) == Some("allow");
                let ended = !redirect || g.turned.get() != Some(nav);
                match (good, ended) {
                    (true, true) => go_on(&g, url, mine),
                    (true, false) => *g.then.borrow_mut() = Some((url, mine)),
                    // Its end was told before the answer was there, and kept back for it.
                    (false, true) if redirect && g.no.get() == no => {
                        g.mine.set(None);
                        tell(id, "fail", json!({ "url": url, "code": -999, "domain": "NSURLErrorDomain", "text": "", "early": true, "mine": mine, "no": g.ran.get() }));
                        g.loading.set(false);
                        changed(&g, "loading");
                    }
                    (false, false) => g.turned.set(None),
                    (false, true) => {}
                }
            });
        }
        Ok(())
    }
}

/// The page goes where the back end has let it go.
fn go_on(g: &Guest, url: String, mine: bool) {
    *g.expect.borrow_mut() = Some(url.clone());
    g.starting.set(mine);
    // SAFETY: a live COM object on its own thread.
    let _ = unsafe { g.view.Navigate(&HSTRING::from(url)) };
}

unsafe fn completed(g: &Guest, args: &ICoreWebView2NavigationCompletedEventArgs) -> windows::core::Result<()> {
    // SAFETY: on the main thread, during the event.
    unsafe {
        let mut nav = 0u64;
        args.NavigationId(&mut nav)?;
        if g.own_nav.get() == Some(nav) {
            g.own_nav.set(None);
            g.own_page.set(false);
            tell(g.id, "shown", Value::Null);
            return Ok(());
        }
        if g.turned.get() == Some(nav) {
            g.turned.set(None);
            crate::ops::trace(|| format!("guest {} redirect of {nav} ended, goes on to {:?}", g.id, g.then.borrow().as_ref().map(|t| crate::ops::page::short(&t.0))));
            if let Some((url, mine)) = g.then.take() {
                go_on(g, url, mine);
            }
            return Ok(()); // without an answer yet: that one goes on by itself
        }
        let mut http = 0i32;
        if let Ok(a) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
            let _ = a.HttpStatusCode(&mut http);
        }
        let mine = g.mine.get() == Some(nav);
        let url = source(&g.view);
        crate::ops::trace(|| format!("guest {} completed {nav} {}: http {http}, good {}, mine {mine}, loading {}", g.id, crate::ops::page::short(&url), flag(|b| args.IsSuccess(b)), g.loading.get()));
        if http > 0 {
            tell(g.id, "response", json!({ "url": url, "status": http, "main": true }));
        }
        if flag(|b| args.IsSuccess(b)) || http > 0 {
            if mine {
                g.mine.set(None);
            }
            // The page before may tell its end only after the next one has begun: that end is the old one's.
            let no = g.runs.borrow().iter().find(|r| r.0 == nav).map_or(g.ran.get(), |r| r.1);
            tell(g.id, "finish", json!({ "url": url, "mine": mine, "no": no }));
        } else {
            let mut e = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            args.WebErrorStatus(&mut e)?;
            if e == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED && !g.loading.get() {
                return Ok(()); // the one that waits for the back end's answer
            }
            g.mine.set(None);
            let (id, no) = (g.id, g.ran.get());
            let lost = move |code: i32| tell(id, "fail", json!({ "url": url, "code": code, "domain": "NSURLErrorDomain", "text": "", "early": true, "mine": mine, "no": no }));
            if code(e) == -1 {
                // The protocol's own word for it comes before the answer to a question that is asked now.
                cdp(&g.view, "Page.getFrameTree", json!({}), move |_| {
                    let said = guest(id).and_then(|g| g.failed.take());
                    if said.is_none() {
                        eprintln!("[guest] WebView2 gives no reason that is known here: {}", e.0);
                    }
                    lost(said.unwrap_or(-1));
                });
            } else {
                lost(code(e));
            }
        }
        g.loading.set(false);
        changed(g, "loading");
        Ok(())
    }
}
/// Chromium's own words for why a page did not come, under the numbers of macOS, which the back end knows.
fn told(text: &str) -> Option<i32> {
    Some(match text.trim_start_matches("net::") {
        "ERR_NAME_NOT_RESOLVED" | "ERR_NAME_RESOLUTION_FAILED" => -1003,
        "ERR_CONNECTION_REFUSED" | "ERR_CONNECTION_FAILED" | "ERR_ADDRESS_UNREACHABLE" | "ERR_ADDRESS_INVALID" => -1004,
        "ERR_CONNECTION_TIMED_OUT" | "ERR_TIMED_OUT" => -1001,
        "ERR_INTERNET_DISCONNECTED" => -1009,
        "ERR_CONNECTION_RESET" | "ERR_CONNECTION_CLOSED" | "ERR_CONNECTION_ABORTED" | "ERR_NETWORK_CHANGED" => -1005,
        "ERR_TOO_MANY_REDIRECTS" => -1007,
        "ERR_EMPTY_RESPONSE" | "ERR_INVALID_RESPONSE" | "ERR_INVALID_HTTP_RESPONSE" => -1011,
        "ERR_SSL_PROTOCOL_ERROR" | "ERR_SSL_VERSION_OR_CIPHER_MISMATCH" => -1200,
        "ERR_CERT_DATE_INVALID" => -1201,
        t if t.starts_with("ERR_CERT_") => -1202,
        "ERR_FILE_NOT_FOUND" => -1100,
        "ERR_ACCESS_DENIED" => -1102,
        _ => return None,
    })
}
/// WebView2's errors under the same numbers.
fn code(e: COREWEBVIEW2_WEB_ERROR_STATUS) -> i32 {
    match e {
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => -1003,
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => -1004,
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => -1001,
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => -1009,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => -1005,
        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED => -999,
        COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => -1007,
        COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE => -1011,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED => -1201,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED => -1202,
        _ => -1,
    }
}

/// Whatever a guest reads from the disk, the page itself, a frame, a picture, is asked about before it is read.
unsafe fn files_are_asked_about(id: u64, v: &ICoreWebView2) -> windows::core::Result<()> {
    let mut t = 0i64;
    // SAFETY: on the main thread.
    unsafe {
        #[allow(deprecated)]
        v.AddWebResourceRequestedFilter(w!("file://*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        v.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let url = args.Request().map(|r| read(|p| r.Uri(p))).unwrap_or_default();
                let wait = args.GetDeferral()?;
                ask(id, "file", json!({ "url": url }), move |a| {
                    if !yes(&a) {
                        let no = ENV.with(|e| e.borrow().clone()).ok_or_else(windows::core::Error::empty).and_then(|e| e.CreateWebResourceResponse(None, 403, w!("Refused"), w!("Content-Type: text/plain")));
                        if no.and_then(|r| args.SetResponse(&r)).is_err() {
                            if let Some(g) = guest(id) {
                                let _ = g.view.Stop();
                            }
                        }
                    }
                    let _ = wait.Complete();
                });
                Ok(())
            })),
            &mut t,
        )
    }
}

unsafe fn save_as(id: u64, args: ICoreWebView2DownloadStartingEventArgs) -> windows::core::Result<()> {
    // SAFETY: on the main thread, during the event.
    unsafe {
        args.SetHandled(true)?; // no window of WebView2's own
        let d = args.DownloadOperation()?;
        let n = number();
        let mut size = 0i64;
        d.TotalBytesToReceive(&mut size)?;
        let name = read(|p| args.ResultFilePath(p));
        let name = name.rsplit(['\\', '/']).next().unwrap_or("").to_string();
        let v = json!({ "save": n, "url": read(|p| d.Uri(p)), "name": name, "size": size, "mime": read(|p| d.MimeType(p)) });
        let wait = args.GetDeferral()?;
        ask(id, "save", v, move |a| {
            match a.as_ref().and_then(Value::as_str) {
                Some(p) if args.SetResultFilePath(&HSTRING::from(p)).is_ok() => {
                    SAVES.with(|l| l.borrow_mut().insert(n, (id, d.clone())));
                    let mut t = 0i64;
                    let _ = d.add_StateChanged(
                        &StateChangedEventHandler::create(Box::new(move |d, _| {
                            let mut s = COREWEBVIEW2_DOWNLOAD_STATE::default();
                            if let Some(d) = d {
                                d.State(&mut s)?;
                            }
                            if s != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS && SAVES.with(|l| l.borrow_mut().remove(&n)).is_some() {
                                tell(id, "saved", json!({ "save": n, "ok": s == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED }));
                            }
                            Ok(())
                        })),
                        &mut t,
                    );
                }
                _ => {
                    let _ = args.SetCancel(true);
                }
            }
            let _ = wait.Complete();
        });
        Ok(())
    }
}

fn destroy(id: u64) {
    let Some(g) = GUESTS.with(|l| l.borrow_mut().remove(&id)) else { return };
    let open: Vec<Done<Option<Value>>> = WAITING.with(|l| {
        let mut l = l.borrow_mut();
        let mine: Vec<u64> = l.iter().filter(|(_, (of, _))| *of == id).map(|(n, _)| *n).collect();
        mine.iter().filter_map(|n| l.remove(n)).map(|(_, w)| w).collect()
    });
    for done in open {
        done(None);
    }
    let saves: Vec<_> = SAVES.with(|l| {
        let mut l = l.borrow_mut();
        let mine: Vec<u64> = l.iter().filter(|(_, (of, _))| *of == id).map(|(n, _)| *n).collect();
        mine.iter().filter_map(|n| l.remove(n)).map(|(_, d)| d).collect()
    });
    // SAFETY: on the main thread; the window was made in `host_window`.
    unsafe {
        for d in saves {
            let _ = d.Cancel();
        }
        let had = IsChild(g.host, GetFocus()).as_bool();
        let _ = g.ctl.Close();
        let _ = DestroyWindow(g.host);
        if had {
            let _ = SetFocus(Some(g.main));
        }
    }
}

/// See mac.rs. The numbers come in the CSS pixels of the app's page, which fills its window; Windows counts in real ones.
fn place(g: &Guest, a: &Value) {
    let no = a.get("no").and_then(Value::as_u64).unwrap_or(0);
    if no < g.placed.get() {
        return;
    }
    g.placed.set(no);
    // SAFETY: windows of this thread; `SetWindowRgn` takes the region over.
    unsafe {
        let mut c = RECT::default();
        let _ = GetClientRect(g.main, &mut c);
        let vw = num(a, "vw");
        let scale = if vw > 0.0 { f64::from(c.right) / vw } else { 1.0 };
        let seen = rect(a.get("clip").unwrap_or(&Value::Null), scale);
        let (w, h) = (seen.right - seen.left, seen.bottom - seen.top);
        if !a.get("shown").and_then(Value::as_bool).unwrap_or(false) || w < 1 || h < 1 {
            if IsWindowVisible(g.host).as_bool() {
                if IsChild(g.host, GetFocus()).as_bool() {
                    let _ = SetFocus(Some(g.main));
                }
                let _ = ShowWindow(g.host, SW_HIDE);
            }
            return;
        }
        let whole = rect(a.get("box").unwrap_or(&Value::Null), scale);
        let _ = SetWindowPos(g.host, Some(HWND_TOP), seen.left, seen.top, w, h, SWP_NOACTIVATE);
        let _ = g.ctl.SetBounds(RECT { left: whole.left - seen.left, top: whole.top - seen.top, right: whole.right - seen.left, bottom: whole.bottom - seen.top });
        let holes = a.get("holes").and_then(Value::as_array).cloned().unwrap_or_default();
        if holes.is_empty() {
            let _ = SetWindowRgn(g.host, None, true);
        } else {
            let all = CreateRectRgn(0, 0, w, h);
            for o in &holes {
                let r = rect(o, scale);
                let round = (o.get(4).and_then(Value::as_f64).unwrap_or(0.0) * scale * 2.0) as i32;
                let (l, t, r, b) = (r.left - seen.left, r.top - seen.top, r.right - seen.left, r.bottom - seen.top);
                let hole = if round > 0 { CreateRoundRectRgn(l, t, r + 1, b + 1, round, round) } else { CreateRectRgn(l, t, r, b) };
                CombineRgn(Some(all), Some(all), Some(hole), RGN_DIFF);
                let _ = DeleteObject(hole.into());
            }
            let _ = SetWindowRgn(g.host, Some(all), true);
        }
        if !IsWindowVisible(g.host).as_bool() {
            let _ = ShowWindow(g.host, SW_SHOWNOACTIVATE);
            let _ = g.ctl.SetIsVisible(true);
        }
    }
}

// ---- scripts and pictures

/// The guest's own world in its top page: the number that `Runtime.evaluate` wants.
fn in_world(g: &Rc<Guest>, f: impl FnOnce(&ICoreWebView2, Value) + 'static) {
    let v = g.view.clone();
    cdp(&g.view, "Page.getFrameTree", json!({}), move |t| {
        let frame = t.map(|t| t["frameTree"]["frame"]["id"].clone()).unwrap_or(Value::Null);
        let v2 = v.clone();
        cdp(&v, "Page.createIsolatedWorld", json!({ "frameId": frame, "worldName": WORLD }), move |r| {
            f(&v2, r.map(|r| r["executionContextId"].clone()).unwrap_or(json!(0)));
        });
    });
}
fn eval(g: &Rc<Guest>, a: &Value) {
    let (id, n) = (g.id, a.get("n").and_then(Value::as_u64).unwrap_or(0));
    let raw = a.get("raw").and_then(Value::as_bool).unwrap_or(false);
    let code = if raw { text(a, "code").to_string() } else { format!("(async()=>{{{}\n}})()", text(a, "code")) };
    let done = move |r: Result<Value, String>| {
        let v = match r {
            Err(e) => json!({ "n": n, "ok": false, "v": e }),
            Ok(r) if !r["exceptionDetails"].is_null() => {
                let e = &r["exceptionDetails"];
                let said = e["exception"]["description"].as_str().or(e["text"].as_str()).unwrap_or("Script failed to execute");
                json!({ "n": n, "ok": false, "v": said.lines().next().unwrap_or("").trim_start_matches("Error: ") })
            }
            Ok(r) => json!({ "n": n, "ok": true, "v": Value::Array(vec![r["result"]["value"].clone()]).to_string() }),
        };
        tell(id, "eval", v);
    };
    let ask = json!({ "expression": code, "awaitPromise": !raw, "returnByValue": true, "userGesture": true });
    if text(a, "world") == "side" {
        in_world(g, move |v, world| {
            let mut ask = ask;
            ask["contextId"] = world;
            cdp(v, "Runtime.evaluate", ask, done);
        });
    } else {
        cdp(&g.view, "Runtime.evaluate", ask, done);
    }
}

fn picture(app: &AppHandle, id: u64, a: Value) -> Result<Value, String> {
    let v = later(app, move |tx| {
        let g = guest(id).ok_or("the page is gone")?;
        let mut p = json!({ "format": if text(&a, "as") == "jpeg" { "jpeg" } else { "png" } });
        if a["rect"].is_array() {
            let r = &a["rect"];
            p["clip"] = json!({ "x": r[0], "y": r[1], "width": r[2], "height": r[3], "scale": 1 });
        }
        cdp(&g.view, "Page.captureScreenshot", p, move |r| {
            let _ = tx.send(r);
        });
        Ok(())
    })?;
    v["data"].as_str().map(|d| json!({ "data": d })).ok_or_else(|| "no picture of the page".into())
}
