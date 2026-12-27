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
    let (tx, rx) = mpsc::channel::<Answer<Value>>();
    let (method, args) = (HSTRING::from(method), HSTRING::from(args.to_string()));
    on_page(app, label, move |p| {
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, json| {
            let _ = tx.send(r.map_err(e).and_then(|()| serde_json::from_str(&json).map_err(|e| e.to_string())));
            Ok(())
        }));
        // SAFETY: live COM objects on the thread they belong to.
        unsafe { p.view.CallDevToolsProtocolMethod(&method, &args, &done) }.map_err(e)
    })?;
    rx.recv().map_err(|_| "the window was closed".to_string())?
}
/// The same without an answer, from the main thread.
unsafe fn tell(view: &ICoreWebView2, method: &str, args: Value) -> Win {
    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
    view.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(args.to_string()), &done)
}

pub fn begin() {}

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
    let on = DevToolsProtocolEventReceivedEventHandler::create(Box::new({
        let label = label.to_string();
        move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let v: Value = serde_json::from_str(&taken(|p| unsafe { args.ParameterObjectAsJson(p) })).unwrap_or_default();
            if text(&v, "name") == "akronPage" {
                if let Ok(m) = serde_json::from_str(text(&v, "payload")) {
                    heard(&app, &label, &m);
                }
            }
            Ok(())
        }
    }));
    view.GetDevToolsProtocolEventReceiver(&HSTRING::from("Runtime.bindingCalled"))?.add_DevToolsProtocolEventReceived(&on, &mut token)?;
    tell(&view, "Runtime.enable", json!({}))?;
    tell(&view, "Page.enable", json!({}))?;
    tell(&view, "Runtime.addBinding", json!({ "name": "akronPage", "executionContextName": "akron-page" }))?;
    let script = format!("globalThis.__akronInput = true;\n{}", super::EVENTS_JS);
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
            if !good.as_bool() {
                if let Some(code) = chromium(why) {
                    crate::ops::event("page", "failed", json!({ "label": label, "domain": "net", "code": code, "text": "", "url": taken(|p| unsafe { view.Source(p) }) }));
                }
            }
            Ok(())
        }
    }));
    view.add_NavigationCompleted(&on, &mut token)?;
    PAGES.with_borrow_mut(|p| p.insert(label.to_string(), Page { controller, view, env }));
    Ok(())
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
        _ => -2,
    })
}

/// WebView2 tells nobody which words it finds misspelt.
pub fn misspelt(_: &str) -> Option<Vec<String>> {
    None
}
pub const SEES_REQUESTS: bool = false;
/// WebView2 asks only for the whole page; it cannot wait for an answer, so `Way::Ask` is answered by `may_open`.
pub fn frame() -> Frame {
    let _ = |w: Way| matches!(w, Way::Ask);
    FRAME.get()
}
pub fn decided(_: &AppHandle, _: u64, _: bool) -> Answer<()> {
    Ok(())
}

pub fn edit(app: &AppHandle, label: &str, cmd: &str, words: &str) -> Answer<Value> {
    if cmd == "insert" {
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

pub fn eval(app: &AppHandle, label: &str, code: &str, _expr: bool) -> Answer<Value> {
    let r = ask(app, label, "Runtime.evaluate", json!({ "expression": code, "awaitPromise": true, "returnByValue": true, "userGesture": true }))?;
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
    let r = ask(app, label, "Page.captureScreenshot", how)?;
    Ok(json!({ "png": r["data"].as_str().ok_or("no picture of the page")? }))
}

pub fn pdf(app: &AppHandle, label: &str, p: &Paper) -> Answer<Vec<u8>> {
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
    let done = rx.recv().map_err(|_| "the window was closed".to_string())?;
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

#[cfg(feature = "drive")]
pub fn test(app: &AppHandle, label: &str, a: &Value) -> Answer<Value> {
    match text(a, "do") {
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
            let p = app.get_webview_window(label).ok_or("no window")?.outer_position().map_err(|e| e.to_string())?;
            Ok(json!({ "x": p.x, "y": p.y, "seen": null }))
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
