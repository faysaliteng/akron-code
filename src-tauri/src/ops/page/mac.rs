//! macOS: WKWebView and AppKit. Everything here talks to objects that belong to the main thread; `on_main` and `on_view`
//! are the only ways in, and nothing here waits on the main thread for something the main thread has to do.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{c_void, CStr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};

use block2::{Block, RcBlock};
use objc2::rc::{Allocated, Retained, Weak};
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, NSObject, Sel};
use objc2::{define_class, ffi, msg_send, sel, AnyThread, DefinedClass};
use objc2_foundation::{NSData, NSError, NSMutableData, NSPoint, NSRange, NSRect, NSSize, NSString};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview, Wry};

use super::{flag, heard, number, on_main, text, texts, Frame, Paper, Way};

type Obj = Retained<AnyObject>;
type Answer<T> = Result<T, String>;

#[link(name = "AppKit", kind = "framework")]
extern "C" {
    static NSPrintSaveJob: &'static NSString;
    static NSPrintJobSavingURL: &'static NSString;
}
#[link(name = "UniformTypeIdentifiers", kind = "framework")]
extern "C" {}

/// An object that was made on the main thread and is only read on another one.
struct Carried(Obj);
// SAFETY: used for finished pictures alone, which AppKit lets any thread read.
unsafe impl Send for Carried {}

thread_local! {
    static VIEWS: RefCell<HashMap<String, Weak<AnyObject>>> = RefCell::default();
    static FRAME: Cell<Option<Frame>> = const { Cell::new(None) };
    /// What has to live until its window closes or its work is done.
    static OPEN: RefCell<HashMap<u64, Dialog>> = RefCell::default();
    static PRINTS: RefCell<Vec<Retained<Printed>>> = RefCell::default();
    /// Navigations that wait for the back end's word.
    static WAITS: RefCell<HashMap<u64, RcBlock<dyn Fn(isize)>>> = RefCell::default();
}
static DECIDE: OnceLock<usize> = OnceLock::new();

fn class(name: &CStr) -> &'static AnyClass {
    AnyClass::get(name).unwrap_or_else(|| panic!("macOS has no {name:?}"))
}
fn string(s: &str) -> Retained<NSString> {
    NSString::from_str(s)
}
fn string_of(o: Option<Obj>) -> String {
    o.and_then(|o| o.downcast::<NSString>().ok()).map(|s| s.to_string()).unwrap_or_default()
}
fn error_text(e: *mut NSError) -> String {
    // SAFETY: null or a live error, as the system hands it to a completion handler.
    unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default()
}

pub fn known(label: &str) -> bool {
    view(label).is_ok()
}
fn view(label: &str) -> Answer<Obj> {
    VIEWS.with_borrow(|v| v.get(label).and_then(Weak::load)).ok_or_else(|| format!("no window {label}"))
}
fn label_of(view: &AnyObject) -> Option<String> {
    VIEWS.with_borrow(|v| v.iter().find(|(_, w)| w.load().is_some_and(|o| std::ptr::eq(&*o, view))).map(|(l, _)| l.clone()))
}
fn window(view: &AnyObject) -> Option<Obj> {
    // SAFETY: every NSView has `window`.
    unsafe { msg_send![view, window] }
}

/// Runs `f` with a window's page on the main thread.
fn on_view<T: Send + 'static>(app: &AppHandle, label: &str, f: impl FnOnce(&AnyObject) -> Answer<T> + Send + 'static) -> Answer<T> {
    let label = label.to_string();
    on_main(app, move |_| f(&*view(&label)?))?
}
/// The same for work that ends later: `f` gives the sender away.
fn later<T: Send + 'static>(app: &AppHandle, label: &str, f: impl FnOnce(&AnyObject, mpsc::Sender<Answer<T>>) -> Answer<()> + Send + 'static) -> Answer<T> {
    let (tx, rx) = mpsc::channel();
    on_view(app, label, move |v| f(v, tx))?;
    rx.recv().map_err(|_| "the window was closed".to_string())?
}

// ---- every page

define_class!(
    // SAFETY: NSObject asks nothing of its subclasses, and there is no Drop.
    #[unsafe(super(NSObject))]
    #[name = "AkronPageListener"]
    #[ivars = (AppHandle, String)]
    struct Listener;

    impl Listener {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn message(&self, _: &AnyObject, message: &AnyObject) {
            // SAFETY: a WKScriptMessage has a body.
            let body: Option<Obj> = unsafe { msg_send![message, body] };
            if let Ok(m) = serde_json::from_str::<Value>(&string_of(body)) {
                let (app, label) = self.ivars();
                heard(app, label, &m);
            }
        }
    }
);

/// A new window: its page is listened to, and the class of WebView that Tauri makes learns what Electron's knows.
pub fn attach(w: &Webview<Wry>) {
    let (app, label) = (w.app_handle().clone(), w.label().to_string());
    let done = w.with_webview(move |p| {
        // SAFETY: both pointers are this window's own live objects, and this is the main thread.
        unsafe {
            let Some(view) = Retained::retain(p.inner().cast::<AnyObject>()) else { return };
            let controller = &*p.controller().cast::<AnyObject>();
            let world = world();
            let ear = Listener::alloc().set_ivars((app, label.clone()));
            let ear: Retained<Listener> = msg_send![super(ear), init];
            let _: () = msg_send![controller, addScriptMessageHandler: &*ear, contentWorld: &*world, name: &*string("akronPage")];
            let script: Allocated<AnyObject> = msg_send![class(c"WKUserScript"), alloc];
            let script: Obj = msg_send![script, initWithSource: &*string(super::EVENTS_JS), injectionTime: 0isize, forMainFrameOnly: false, inContentWorld: &*world];
            let _: () = msg_send![controller, addUserScript: &*script];

            teach(&view);
            watch(&view, &label);
            if super::own(&label) {
                hears_unseen(&view);
                let mic: Retained<Asker> = msg_send![super(Asker::alloc().set_ivars(())), init];
                let page: Obj = msg_send![class(c"WKContentWorld"), pageWorld];
                let _: () = msg_send![controller, addScriptMessageHandler: &*mic, contentWorld: &*page, name: &*string("akronMic")];
                let script: Allocated<AnyObject> = msg_send![class(c"WKUserScript"), alloc];
                let script: Obj = msg_send![script, initWithSource: &*string(include_str!("../../../bridge/mic.js")), injectionTime: 0isize, forMainFrameOnly: true, inContentWorld: &*page];
                let _: () = msg_send![controller, addUserScript: &*script];
            }
            VIEWS.with_borrow_mut(|v| {
                v.retain(|_, w| w.load().is_some());
                v.insert(label, Weak::from_retained(&view));
            });
        }
    });
    if let Err(e) = done {
        eprintln!("[page] {e}");
    }
}
/// The microphone opens in a window that is minimised or hidden, too (see `own`). The switch is there since macOS 13; whether
/// the microphone may be used at all is asked by macOS and by the app's own rule (host.rs, `permission`) as before.
unsafe fn hears_unseen(view: &AnyObject) {
    let settings: Obj = msg_send![view, configuration];
    let p: Obj = msg_send![&*settings, preferences];
    #[cfg(feature = "drive")]
    if super::made_up_microphone() {
        // The real one stays closed in a test; where WebKit has no made-up one the test ends here.
        let there: bool = msg_send![&*p, respondsToSelector: sel!(_setMockCaptureDevicesEnabled:)];
        if !there {
            eprintln!("[page] WebKit has no made-up microphone here");
            std::process::exit(87);
        }
        let _: () = msg_send![&*p, _setMockCaptureDevicesEnabled: true];
        let _: () = msg_send![&*p, _setMockCaptureDevicesPromptEnabled: false];
    }
    let there: bool = msg_send![&*p, respondsToSelector: sel!(_setGetUserMediaRequiresFocus:)];
    if there {
        let _: () = msg_send![&*p, _setGetUserMediaRequiresFocus: false];
    }
}

define_class!(
    // SAFETY: NSObject asks nothing of its subclasses, and there is no Drop.
    #[unsafe(super(NSObject))]
    #[name = "AkronMicListener"]
    #[ivars = ()]
    struct Asker;

    impl Asker {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn message(&self, _: &AnyObject, message: &AnyObject) {
            // SAFETY: a WKScriptMessage has all three; the view may be gone. WebKit calls this on the main thread.
            unsafe {
                let frame: Obj = msg_send![message, frameInfo];
                let view: Option<Obj> = msg_send![message, webView];
                let Some(w) = view.filter(|_| msg_send![&*frame, isMainFrame]).and_then(|v| window(&v)) else { return };
                asks(&w, string_of(msg_send![message, body]) == "1");
            }
        }
    }
);

/// The hidden windows whose page asks for the microphone at the moment, by the place of their NSWindow, and the number of
/// the question.
static ASKS: Mutex<Vec<(usize, u64)>> = Mutex::new(Vec::new());
fn asking(w: &AnyObject) -> bool {
    ASKS.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|x| x.0 == std::ptr::from_ref(w) as usize)
}
/// Whether the window stands there, whatever its page is told while it asks for the microphone.
unsafe fn stands(w: &AnyObject) -> bool {
    msg_send![super(w, class(c"NSWindow")), isVisible]
}
pub fn is_visible(w: &tauri::Window<Wry>) -> bool {
    if ASKS.lock().unwrap_or_else(|e| e.into_inner()).is_empty() {
        return w.is_visible().unwrap_or(false);
    }
    let own = w.clone();
    // SAFETY: the window's live NSWindow, on the main thread.
    on_main(w.app_handle(), move |_| own.ns_window().is_ok_and(|n| unsafe { stands(&*n.cast()) })).unwrap_or(false)
}
/// Once the microphone was allowed, WebKit answers the next question only when the page can be seen
/// (UserMediaPermissionRequestManagerProxy, `viewIsBecomingVisible`), and has no switch for that: whoever talks a second time
/// to a minimised window would wait until it is opened. So from the question to the answer the page is told that it can be
/// seen. No window comes up by that, and the sound goes on afterwards.
unsafe fn asks(w: &AnyObject, on: bool) {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let me = std::ptr::from_ref(w) as usize;
    let look_again = || {
        let center: Obj = msg_send![class(c"NSNotificationCenter"), defaultCenter];
        let _: () = msg_send![&*center, postNotificationName: &*string("NSWindowDidChangeOcclusionStateNotification"), object: w];
    };
    if !on {
        let was = asking(w);
        ASKS.lock().unwrap_or_else(|e| e.into_inner()).retain(|x| x.0 != me);
        if was {
            look_again();
        }
        return;
    }
    let state: usize = msg_send![w, occlusionState];
    if asking(w) || (stands(w) && state & 2 != 0) {
        return;
    }
    unsafe extern "C-unwind" fn visible(this: &AnyObject, _: Sel) -> Bool {
        Bool::new(asking(this) || stands(this))
    }
    unsafe extern "C-unwind" fn covered(this: &AnyObject, _: Sel) -> usize {
        let own: usize = msg_send![super(this, class(c"NSWindow")), occlusionState];
        if asking(this) { own | 2 } else { own }
    }
    let c = std::ptr::from_ref(w.class()).cast_mut();
    ffi::class_addMethod(c, sel!(isVisible), std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel) -> Bool, Imp>(visible), c"B@:".as_ptr());
    ffi::class_addMethod(c, sel!(occlusionState), std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel) -> usize, Imp>(covered), c"Q@:".as_ptr());
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    ASKS.lock().unwrap_or_else(|e| e.into_inner()).push((me, id));
    look_again();
    // A page that was closed or loaded anew never says that it was answered.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(20));
        ASKS.lock().unwrap_or_else(|e| e.into_inner()).retain(|x| x.1 != id);
    });
}
fn world() -> Obj {
    // SAFETY: a class method that gives the world of that name, always the same one.
    unsafe { msg_send![class(c"WKContentWorld"), worldWithName: &*string("akron-page")] }
}

/// WebKit tells of every request of a page, though it does not promise to (its header is private): so it is asked first
/// whether it can. The page's own knowledge (page-events.js) has no status and does not hear of a failed `fetch`.
pub fn sees_requests(_: &str) -> bool {
    true
}
/// `decide` has asked already, or it could not.
pub fn hold(_: &str, _: &tauri::Url) -> Option<bool> {
    None
}
define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[name = "AkronPageRequests"]
    #[ivars = String]
    struct Requests;

    impl Requests {
        #[unsafe(method(webView:resourceLoad:didCompleteWithError:response:))]
        fn ended(&self, _: &AnyObject, load: &AnyObject, error: *mut NSError, response: *mut AnyObject) {
            // SAFETY: WebKit hands out live objects, or null for the last two.
            unsafe { self.tell(load, error.as_ref(), response.as_ref()) }
        }
    }
);
impl Requests {
    unsafe fn tell(&self, load: &AnyObject, error: Option<&NSError>, response: Option<&AnyObject>) {
        let label = self.ivars();
        let status: isize = match response {
            Some(r) if msg_send![r, respondsToSelector: sel!(statusCode)] => msg_send![r, statusCode],
            _ => 0,
        };
        // Of the app's own pages only what went wrong; a page that is being checked is counted in full.
        if error.is_none() && status < 400 && !super::contents().contains_key(label) {
            return;
        }
        let url: Option<Obj> = msg_send![load, originalURL];
        let url = url.map(|u| string_of(msg_send![&*u, absoluteString])).unwrap_or_default();
        let above: Option<Obj> = msg_send![load, parentFrame];
        let kind: isize = msg_send![load, resourceType];
        let kind = match kind {
            3 if above.is_none() => "mainFrame",
            3 => "subFrame",
            4 | 12 => "xhr",
            5 => "image",
            6 => "media",
            7 => "object",
            1 | 9 => "ping",
            2 => "cspReport",
            10 => "script",
            11 | 13 => "stylesheet",
            _ => "other",
        };
        let cached: bool = msg_send![load, loadedFromCache];
        let error = error.map(|e| json!({ "domain": e.domain().to_string(), "code": e.code() }));
        let v = json!({ "label": label, "url": url.chars().take(2000).collect::<String>(), "method": string_of(msg_send![load, originalHTTPMethod]), "type": kind, "status": status, "error": error, "cached": cached });
        crate::ops::event("page", "resource", v);
    }
}
unsafe fn watch(view: &AnyObject, label: &str) {
    static KEY: u8 = 0;
    if !msg_send![view, respondsToSelector: sel!(_setResourceLoadDelegate:)] {
        eprintln!("[page] this macOS does not tell of requests");
        return;
    }
    let r = Requests::alloc().set_ivars(label.to_string());
    let r: Retained<Requests> = msg_send![super(r), init];
    let _: () = msg_send![view, _setResourceLoadDelegate: &*r];
    // The view does not keep it; now it does.
    let own: *mut AnyObject = Retained::as_ptr(&r).cast_mut().cast();
    ffi::objc_setAssociatedObject(std::ptr::from_ref(view).cast_mut(), std::ptr::addr_of!(KEY).cast(), own, ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

/// Adds the methods that wry leaves out to its classes. Adding one that is already there does nothing.
unsafe fn teach(view: &AnyObject) {
    let add = |c: &AnyClass, s: Sel, f: Imp, types: &CStr| ffi::class_addMethod(std::ptr::from_ref(c).cast_mut(), s, f, types.as_ptr());
    add(view.class(), sel!(willOpenMenu:withEvent:), std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, *mut AnyObject), Imp>(will_open_menu), c"v@:@@");
    let delegate: Option<Obj> = msg_send![view, navigationDelegate];
    let Some(delegate) = delegate else { return };
    let failed: Imp = std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, *mut AnyObject, *mut NSError), Imp>(did_fail);
    add(delegate.class(), sel!(webView:didFailProvisionalNavigation:withError:), failed, c"v@:@@@");
    add(delegate.class(), sel!(webView:didFailNavigation:withError:), failed, c"v@:@@@");
    let decide_sel = sel!(webView:decidePolicyForNavigationAction:decisionHandler:);
    if DECIDE.get().is_none() {
        let m = ffi::class_getInstanceMethod(delegate.class(), decide_sel);
        if !m.is_null() {
            let mine: Imp = std::mem::transmute::<Decide, Imp>(decide);
            if let Some(old) = ffi::method_setImplementation(m.cast_mut(), mine) {
                let _ = DECIDE.set(old as usize);
            }
        }
    }
    opens_without_a_screen(view);
    // WebKit asks a delegate only once what it can do.
    let _: () = msg_send![view, setNavigationDelegate: std::ptr::null::<AnyObject>()];
    let _: () = msg_send![view, setNavigationDelegate: &*delegate];
}

type OpenNew = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, *mut AnyObject, *mut AnyObject, *mut AnyObject) -> *mut AnyObject;
static OPEN_NEW: OnceLock<usize> = OnceLock::new();
thread_local! {
    static LENT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
/// A page opens a window. wry takes for granted that its own window stands on a screen and ends the whole app when it does
/// not: a hidden page (an extension's background, the check of a made page) that calls `window.open`. For the time of that
/// question such a window names the first screen; without any screen nothing is opened.
unsafe fn opens_without_a_screen(view: &AnyObject) {
    let ui: Option<Obj> = msg_send![view, UIDelegate];
    let (Some(ui), Some(w)) = (ui, window(view)) else { return };
    let named: Imp = std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel) -> *mut AnyObject, Imp>(screen_of);
    ffi::class_addMethod(std::ptr::from_ref(w.class()).cast_mut(), sel!(screen), named, c"@@:".as_ptr());
    if OPEN_NEW.get().is_none() {
        let m = ffi::class_getInstanceMethod(ui.class(), sel!(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:));
        if !m.is_null() {
            if let Some(old) = ffi::method_setImplementation(m.cast_mut(), std::mem::transmute::<OpenNew, Imp>(open_new)) {
                let _ = OPEN_NEW.set(old as usize);
            }
        }
    }
}
unsafe fn first_screen() -> *mut AnyObject {
    let all: Obj = msg_send![class(c"NSScreen"), screens];
    msg_send![&*all, firstObject]
}
unsafe extern "C-unwind" fn screen_of(this: &AnyObject, _: Sel) -> *mut AnyObject {
    let own: *mut AnyObject = msg_send![super(this, class(c"NSWindow")), screen];
    if own.is_null() && LENT.get() { first_screen() } else { own }
}
unsafe extern "C-unwind" fn open_new(this: &AnyObject, cmd: Sel, view: &AnyObject, config: *mut AnyObject, action: *mut AnyObject, features: *mut AnyObject) -> *mut AnyObject {
    let Some(old) = OPEN_NEW.get().filter(|_| window(view).is_some() && !first_screen().is_null()) else { return std::ptr::null_mut() };
    LENT.set(true);
    let made = std::mem::transmute::<usize, OpenNew>(*old)(this, cmd, view, config, action, features);
    LENT.set(false);
    made
}

type Decide = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, &AnyObject, *mut AnyObject);
/// wry asks about an address without saying for which part of the window; may_open wants to know.
unsafe extern "C-unwind" fn decide(this: &AnyObject, cmd: Sel, view: &AnyObject, action: &AnyObject, answer: *mut AnyObject) {
    let target: Option<Obj> = msg_send![action, targetFrame];
    let frame = match target {
        None => Frame::New,
        Some(f) if msg_send![&*f, isMainFrame] => Frame::Top,
        Some(_) => Frame::Inner,
    };
    let file: bool = msg_send![action, shouldPerformDownload];
    if let Some(label) = label_of(view).filter(|_| !file) {
        let request: Obj = msg_send![action, request];
        let url: Option<Obj> = msg_send![&*request, URL];
        let url = url.map(|u| string_of(msg_send![&*u, absoluteString])).unwrap_or_default();
        let way = url.parse().ok().and_then(|u| super::way(&label, &u, frame));
        if let Some(way) = way {
            let Some(answer) = RcBlock::copy(answer.cast::<Block<dyn Fn(isize)>>()) else { return };
            match way {
                Way::Open => answer.call((1,)),
                Way::Shut => answer.call((0,)),
                Way::Ask => {
                    static NEXT: AtomicU64 = AtomicU64::new(1);
                    let id = NEXT.fetch_add(1, Ordering::Relaxed);
                    WAITS.with_borrow_mut(|w| w.insert(id, answer));
                    // Not public, so it is asked for first; without it a redirect counts as the page's own step.
                    let redirect = msg_send![action, respondsToSelector: sel!(_isRedirect)] && msg_send![action, _isRedirect];
                    crate::ops::event("page", "navigate", json!({ "label": label, "id": id, "url": url, "redirect": redirect }));
                }
            }
            return;
        }
    }
    FRAME.set(Some(frame));
    if let Some(old) = DECIDE.get() {
        std::mem::transmute::<usize, Decide>(*old)(this, cmd, view, action, answer);
    }
    FRAME.set(None);
}
pub fn decided(app: &AppHandle, id: u64, allow: bool) -> Answer<()> {
    on_main(app, move |_| {
        // Taken out first: the answer may lead to the next question at once.
        let answer = WAITS.with_borrow_mut(|w| w.remove(&id));
        if let Some(answer) = answer {
            answer.call((isize::from(allow),));
        }
    })
}
pub fn frame() -> Frame {
    FRAME.get().unwrap_or(Frame::Top)
}

unsafe extern "C-unwind" fn did_fail(_: &AnyObject, _: Sel, view: &AnyObject, _: *mut AnyObject, error: *mut NSError) {
    let (Some(label), Some(e)) = (label_of(view), error.as_ref()) else { return };
    let info: Obj = msg_send![e, userInfo];
    let url: Option<Obj> = msg_send![&*info, objectForKey: &*string("NSErrorFailingURLStringKey")];
    let (domain, code) = (e.domain().to_string(), e.code());
    let v = json!({ "label": label, "domain": domain, "code": code, "text": error_text(error), "url": string_of(url) });
    crate::ops::event("page", "failed", v);
}

/// Keys and clicks, told apart from what a page makes up itself: only the system calls this.
pub fn begin() {
    const MASK: u64 = 1 << 1 | 1 << 2 | 1 << 3 | 1 << 4 | 1 << 10 | 1 << 11; // left and right button, keys: down and up
    let seen = RcBlock::new(|event: *mut AnyObject| -> *mut AnyObject {
        // SAFETY: AppKit gives the event that it is about to hand out.
        if let Some(e) = unsafe { event.as_ref() } {
            unsafe { input(e) };
        }
        event
    });
    // SAFETY: the monitor lives as long as the app; what it gives back would only be needed to stop it.
    let monitor: Option<Obj> = unsafe { msg_send![class(c"NSEvent"), addLocalMonitorForEventsMatchingMask: MASK, handler: &*seen] };
    std::mem::forget(monitor);
    // SAFETY: on the main thread, before the first page can be clicked; the methods keep their types.
    unsafe { keep_webkits_menu_shut() };
    #[cfg(feature = "drive")]
    if crate::host::unseen() {
        unsafe { drive::own_clipboard() };
    }
}
unsafe fn input(e: &AnyObject) {
    let w: Option<Obj> = msg_send![e, window];
    let Some(w) = w else { return };
    let kind: u64 = msg_send![e, type];
    let flags: u64 = msg_send![e, modifierFlags];
    let mut v = json!({ "shift": flags & 1 << 17 != 0, "control": flags & 1 << 18 != 0, "alt": flags & 1 << 19 != 0, "meta": flags & 1 << 20 != 0 });
    let views: Vec<(String, Obj)> = VIEWS.with_borrow(|v| v.iter().filter_map(|(l, w)| Some((l.clone(), w.load()?))).collect());
    let mut inside = views.into_iter().filter(|(_, v)| window(v).is_some_and(|x| Retained::as_ptr(&x) == Retained::as_ptr(&w)));
    let hit = if kind >= 10 {
        let first: Option<Obj> = msg_send![&*w, firstResponder];
        let Some(first) = first else { return };
        let is_view: bool = msg_send![&*first, isKindOfClass: class(c"NSView")];
        let text: Option<Obj> = msg_send![e, charactersIgnoringModifiers];
        let code: u16 = msg_send![e, keyCode];
        v["type"] = json!(if kind == 10 { "keyDown" } else { "keyUp" });
        v["key"] = json!(key_name(code).map(String::from).unwrap_or_else(|| string_of(text)));
        let again: bool = msg_send![e, isARepeat];
        v["isAutoRepeat"] = json!(again);
        inside.find(|(_, v)| is_view && msg_send![&*first, isDescendantOf: &**v])
    } else {
        let at: NSPoint = msg_send![e, locationInWindow];
        v["type"] = json!(if kind == 1 || kind == 3 { "mouseDown" } else { "mouseUp" });
        v["button"] = json!(if kind <= 2 { "left" } else { "right" });
        inside.find(|(_, view)| {
            let p: NSPoint = msg_send![&**view, convertPoint: at, fromView: std::ptr::null::<AnyObject>()];
            let b: NSRect = msg_send![&**view, bounds];
            if p.x < 0.0 || p.y < 0.0 || p.x >= b.size.width || p.y >= b.size.height {
                return false;
            }
            (v["x"], v["y"]) = (json!(p.x.round()), json!(p.y.round()));
            true
        })
    };
    if let Some((label, _)) = hit {
        crate::ops::event("page", "input", json!({ "label": label, "input": v }));
    }
}
/// The keys whose character is not their name.
fn key_name(code: u16) -> Option<&'static str> {
    Some(match code {
        36 | 76 => "Enter",
        48 => "Tab",
        51 => "Backspace",
        53 => "Escape",
        117 => "Delete",
        115 => "Home",
        119 => "End",
        116 => "PageUp",
        121 => "PageDown",
        123 => "ArrowLeft",
        124 => "ArrowRight",
        125 => "ArrowDown",
        126 => "ArrowUp",
        122 => "F1",
        120 => "F2",
        99 => "F3",
        118 => "F4",
        96 => "F5",
        97 => "F6",
        98 => "F7",
        100 => "F8",
        101 => "F9",
        109 => "F10",
        103 => "F11",
        111 => "F12",
        _ => return None,
    })
}

// ---- the right-click menu

#[cfg(feature = "drive")]
thread_local! {
    static MENU: std::cell::Cell<*const AnyObject> = const { std::cell::Cell::new(std::ptr::null()) };
}
/// WebKit's own menu never opens: taking its items away while it opens is too late on macOS 27, which draws it all the same.
/// So the three ways to open one are asked first. A menu is WebKit's when its delegate or a target of its items is. In an
/// unseen test run no menu opens at all.
unsafe fn keep_webkits_menu_shut() {
    type Up = unsafe extern "C-unwind" fn(&AnyClass, Sel, &AnyObject, *mut AnyObject, *mut AnyObject);
    type UpFont = unsafe extern "C-unwind" fn(&AnyClass, Sel, &AnyObject, *mut AnyObject, *mut AnyObject, *mut AnyObject);
    type At = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject, NSPoint, *mut AnyObject) -> Bool;
    static UP: OnceLock<usize> = OnceLock::new();
    static UP_FONT: OnceLock<usize> = OnceLock::new();
    static AT: OnceLock<usize> = OnceLock::new();
    /// Remembers the open menu for the tests, as long as it is open.
    unsafe fn shows<T>(_menu: &AnyObject, show: impl FnOnce() -> T) -> T {
        #[cfg(feature = "drive")]
        MENU.set(std::ptr::from_ref(_menu));
        let v = show();
        #[cfg(feature = "drive")]
        MENU.set(std::ptr::null());
        v
    }
    unsafe fn held(menu: &AnyObject, view: *mut AnyObject) -> bool {
        let of_webkit = |o: Option<Obj>| o.is_some_and(|o| o.class().name().to_bytes().starts_with(b"WK"));
        let ours = of_webkit(msg_send![menu, delegate]) || list(msg_send![menu, itemArray]).iter().any(|i| of_webkit(msg_send![&**i, target]));
        // In a guest nothing takes its place (electron/main.js puts its own there); in the app's page ours does, unless
        // nothing was hit: then it is another menu, such as the list of a `<select>`.
        let shut = ours && view.as_ref().and_then(|v| label_of(v)).is_none_or(|l| super::menu(&l));
        shut || crate::host::unseen()
    }
    unsafe extern "C-unwind" fn up(c: &AnyClass, s: Sel, menu: &AnyObject, e: *mut AnyObject, view: *mut AnyObject) {
        if held(menu, view) {
            return;
        }
        if let Some(f) = UP.get() {
            shows(menu, || std::mem::transmute::<usize, Up>(*f)(c, s, menu, e, view));
        }
    }
    unsafe extern "C-unwind" fn up_font(c: &AnyClass, s: Sel, menu: &AnyObject, e: *mut AnyObject, view: *mut AnyObject, font: *mut AnyObject) {
        if held(menu, view) {
            return;
        }
        if let Some(f) = UP_FONT.get() {
            shows(menu, || std::mem::transmute::<usize, UpFont>(*f)(c, s, menu, e, view, font));
        }
    }
    unsafe extern "C-unwind" fn at(menu: &AnyObject, s: Sel, item: *mut AnyObject, p: NSPoint, view: *mut AnyObject) -> Bool {
        if held(menu, view) {
            return Bool::NO;
        }
        AT.get().map_or(Bool::NO, |f| shows(menu, || std::mem::transmute::<usize, At>(*f)(menu, s, item, p, view)))
    }
    let menu = class(c"NSMenu");
    let swap = |m: *const objc2::runtime::Method, f: Imp, old: &OnceLock<usize>| {
        if m.is_null() || old.get().is_some() {
            return;
        }
        // The old one is known before the new one can be called: this is the main thread, and menus open only on it.
        if let Some(o) = ffi::method_setImplementation(m.cast_mut(), f) {
            let _ = old.set(o as usize);
        }
    };
    swap(ffi::class_getClassMethod(menu, sel!(popUpContextMenu:withEvent:forView:)), std::mem::transmute::<Up, Imp>(up), &UP);
    swap(ffi::class_getClassMethod(menu, sel!(popUpContextMenu:withEvent:forView:withFont:)), std::mem::transmute::<UpFont, Imp>(up_font), &UP_FONT);
    swap(ffi::class_getInstanceMethod(menu, sel!(popUpMenuPositioningItem:atLocation:inView:)), std::mem::transmute::<At, Imp>(at), &AT);
}

/// WebKit is about to show a menu of its own. After a right click that is the case only where the page stopped the event
/// on its way (page-events.js): its items go, and ours comes. An empty menu would still wait for a click, so it is closed.
unsafe extern "C-unwind" fn will_open_menu(this: &AnyObject, _: Sel, menu: &AnyObject, event: *mut AnyObject) {
    super::no_menu_in_a_test();
    let _: () = msg_send![super(this, class(c"WKWebView")), willOpenMenu: menu, withEvent: event];
    let ours = label_of(this).is_some_and(|l| super::menu(&l));
    if ours || crate::host::unseen() {
        let _: () = msg_send![menu, removeAllItems];
        let modes: Obj = msg_send![class(c"NSArray"), arrayWithObject: &*string("NSEventTrackingRunLoopMode")];
        let none = std::ptr::null::<AnyObject>();
        let _: () = msg_send![menu, performSelector: sel!(cancelTrackingWithoutAnimation), withObject: none, afterDelay: 0.0f64, inModes: &*modes];
    }
}

/// WebKit has selected the word that was hit; the system says whether it is misspelt and what may have been meant.
pub fn misspelt(word: &str, tell: impl FnOnce(Option<Vec<String>>) + Send + 'static) {
    tell(guesses(word));
}
fn guesses(word: &str) -> Option<Vec<String>> {
    // SAFETY: plain calls with live objects on the main thread.
    unsafe {
        let checker: Obj = msg_send![class(c"NSSpellChecker"), sharedSpellChecker];
        let w = string(word);
        let bad: NSRange = msg_send![&*checker, checkSpellingOfString: &*w, startingAt: 0isize];
        if bad.length == 0 {
            return None;
        }
        let all = NSRange::new(0, w.length());
        let none = std::ptr::null::<NSString>();
        let guesses: Option<Obj> = msg_send![&*checker, guessesForWordRange: all, inString: &*w, language: none, inSpellDocumentWithTag: 0isize];
        Some(list(guesses).into_iter().map(|g| string_of(Some(g))).take(5).collect())
    }
}
unsafe fn list(a: Option<Obj>) -> Vec<Obj> {
    let Some(a) = a else { return vec![] };
    let n: usize = msg_send![&*a, count];
    (0..n).map(|i| msg_send![&*a, objectAtIndex: i]).collect()
}

pub fn edit(app: &AppHandle, label: &str, cmd: &str, words: &str) -> Answer<Value> {
    let s = match cmd {
        "cut" => sel!(cut:),
        "copy" => sel!(copy:),
        "paste" => sel!(paste:),
        "pasteAndMatchStyle" => sel!(pasteAsPlainText:),
        "delete" => sel!(delete:),
        "selectAll" => sel!(selectAll:),
        "undo" | "redo" => {
            let undo = cmd == "undo";
            return on_view(app, label, move |v| {
                // SAFETY: WebKit keeps the page's steps in the view's NSUndoManager.
                unsafe {
                    let m: Option<Obj> = msg_send![v, undoManager];
                    if let Some(m) = m {
                        let _: () = if undo { msg_send![&*m, undo] } else { msg_send![&*m, redo] };
                    }
                }
                Ok(Value::Null)
            });
        }
        "insert" => {
            let code = format!("document.execCommand('insertText', false, {})", json!(words));
            return eval_in(app, label, &code, true, true);
        }
        _ => return Err(format!("unknown command {cmd}")),
    };
    on_view(app, label, move |v| {
        // SAFETY: an action method takes its sender, here nobody.
        unsafe {
            if !msg_send![v, respondsToSelector: s] {
                return Err(format!("this macOS has no {s}"));
            }
            let _: () = msg_send![v, performSelector: s, withObject: std::ptr::null::<AnyObject>()];
        }
        Ok(Value::Null)
    })
}

// ---- pages that are not the app's own

pub fn load(app: &AppHandle, label: &str, a: &Value) -> Answer<Value> {
    let (url, root, rules) = (text(a, "url").to_string(), text(a, "root").to_string(), text(a, "rules").to_string());
    let behind = flag(a, "behind", false);
    if !rules.is_empty() {
        later(app, label, move |v, tx| {
            let controller = Carried(unsafe { controller_of(v) });
            let done = RcBlock::new(move |list: *mut AnyObject, e: *mut NSError| {
                // SAFETY: the list is live during this call, and the page keeps it.
                let r = match unsafe { list.as_ref() } {
                    Some(l) => {
                        let _: () = unsafe { msg_send![&*controller.0, addContentRuleList: l] };
                        Ok(())
                    }
                    None => Err(format!("the page's block list was refused: {}", error_text(e))),
                };
                let _ = tx.send(r);
            });
            // SAFETY: the store keeps the block until it answers.
            unsafe {
                let store: Obj = msg_send![class(c"WKContentRuleListStore"), defaultStore];
                let _: () = msg_send![&*store, compileContentRuleListForIdentifier: &*string("akron-page"), encodedContentRuleList: &*string(&rules), completionHandler: &*done];
            }
            Ok(())
        })?;
    }
    on_view(app, label, move |v| {
        // SAFETY: plain calls with live objects on the main thread.
        unsafe {
            if behind {
                stand_behind(v);
            }
            let u: Option<Obj> = msg_send![class(c"NSURL"), URLWithString: &*string(&url)];
            let u = u.ok_or("not an address")?;
            let _: Option<Obj> = if root.is_empty() {
                let r: Obj = msg_send![class(c"NSURLRequest"), requestWithURL: &*u];
                msg_send![v, loadRequest: &*r]
            } else {
                let r: Obj = msg_send![class(c"NSURL"), fileURLWithPath: &*string(&root)];
                msg_send![v, loadFileURL: &*u, allowingReadAccessToURL: &*r]
            };
        }
        Ok(Value::Null)
    })
}
unsafe fn controller_of(view: &AnyObject) -> Obj {
    let c: Obj = msg_send![view, configuration];
    msg_send![&*c, userContentController]
}
/// Electron's `offscreen`: the page is drawn as if it were seen, yet it is nowhere on the screens, nor in the lists of
/// windows, and never has the keyboard. A hidden window would hold back animation frames.
unsafe fn stand_behind(view: &AnyObject) {
    let Some(w) = window(view) else { return };
    let _: () = msg_send![&*w, setExcludedFromWindowsMenu: true];
    let _: () = msg_send![&*w, setCollectionBehavior: 1u64 << 3 | 1 << 6]; // transient, not in the cycle
    let _: () = msg_send![&*w, setIgnoresMouseEvents: true];
    crate::unseen::drawn(view);
    crate::unseen::order_far(&w);
}

pub fn eval(app: &AppHandle, label: &str, code: &str, expr: bool) -> Answer<Value> {
    eval_in(app, label, code, expr, false)
}
/// `expr`: the code is one expression, and a promise is waited for. Otherwise statements, whose last value counts.
fn eval_in(app: &AppHandle, label: &str, code: &str, expr: bool, apart: bool) -> Answer<Value> {
    let code = if expr { format!("const v = await (\n{code}\n); return v === undefined ? 'null' : (JSON.stringify(v) ?? 'null');") } else { code.to_string() };
    let got = later(app, label, move |v, tx| {
        let done = RcBlock::new(move |v: *mut AnyObject, e: *mut NSError| {
            // SAFETY: both are null or live during this call.
            let r = unsafe {
                match e.as_ref() {
                    Some(e) => {
                        let info: Obj = msg_send![e, userInfo];
                        let said = string_of(msg_send![&*info, objectForKey: &*string("WKJavaScriptExceptionMessage")]);
                        Err(if said.is_empty() { e.localizedDescription().to_string() } else { said })
                    }
                    None if expr => Ok(string_of(Retained::retain(v))),
                    None => Ok(json_of(Retained::retain(v))),
                }
            };
            let _ = tx.send(r);
        });
        // SAFETY: WebKit copies the block and always calls it, also when the page goes away.
        unsafe {
            let none = std::ptr::null::<AnyObject>();
            let world = if apart { world() } else { msg_send![class(c"WKContentWorld"), pageWorld] };
            let code = string(&code);
            let _: () = if expr {
                msg_send![v, callAsyncJavaScript: &*code, arguments: none, inFrame: none, inContentWorld: &*world, completionHandler: &*done]
            } else {
                msg_send![v, evaluateJavaScript: &*code, inFrame: none, inContentWorld: &*world, completionHandler: &*done]
            };
        }
        Ok(())
    })?;
    Ok(serde_json::from_str(&got).unwrap_or(Value::Null))
}
/// What a script gave (text, numbers, lists …) as JSON; "null" where JSON has no word for it.
unsafe fn json_of(v: Option<Obj>) -> String {
    let Some(v) = v else { return "null".into() };
    let one: Obj = msg_send![class(c"NSArray"), arrayWithObject: &*v];
    let json = class(c"NSJSONSerialization");
    if !msg_send![json, isValidJSONObject: &*one] {
        return "null".into();
    }
    let none = std::ptr::null_mut::<*mut NSError>();
    let data: Option<Retained<NSData>> = msg_send![json, dataWithJSONObject: &*one, options: 0usize, error: none];
    let s = data.and_then(|d| String::from_utf8(d.to_vec()).ok()).unwrap_or_default();
    s.strip_prefix('[').and_then(|s| s.strip_suffix(']')).unwrap_or("null").to_string()
}

// ---- pictures

/// The page as it is drawn, in the screen's own pixels; `rect` in the page's units.
pub fn capture(app: &AppHandle, label: &str, rect: Option<&Value>) -> Answer<Value> {
    let rect = rect.map(|r| (number(r, "x").unwrap_or(0.0), number(r, "y").unwrap_or(0.0), number(r, "width").unwrap_or(0.0), number(r, "height").unwrap_or(0.0)));
    let picture = later(app, label, move |v, tx| {
        let done = RcBlock::new(move |image: *mut AnyObject, e: *mut NSError| {
            // SAFETY: null or a live NSImage, which is kept.
            let r = unsafe { Retained::retain(image) }.map(Carried).ok_or_else(|| format!("no picture of the page: {}", error_text(e)));
            let _ = tx.send(r);
        });
        // SAFETY: WebKit copies the settings and the block.
        unsafe {
            let how: Obj = msg_send![class(c"WKSnapshotConfiguration"), new];
            if let Some((x, y, w, h)) = rect.filter(|r| r.2 > 0.0 && r.3 > 0.0) {
                let b: NSRect = msg_send![v, bounds];
                let (x, y) = (x.clamp(0.0, b.size.width), y.clamp(0.0, b.size.height));
                let size = NSSize::new(w.min(b.size.width - x), h.min(b.size.height - y));
                if size.width < 1.0 || size.height < 1.0 {
                    return Err("the area lies outside the page".into());
                }
                let _: () = msg_send![&*how, setRect: NSRect::new(NSPoint::new(x, y), size)];
            }
            let _: () = msg_send![v, takeSnapshotWithConfiguration: &*how, completionHandler: &*done];
        }
        Ok(())
    })?;
    // SAFETY: the picture is finished; this thread alone reads it.
    Ok(json!({ "png": super::encode(&unsafe { png(&picture.0)? }) }))
}

#[repr(C)]
struct CGImage([u8; 0]);
// SAFETY: how the system itself names a CGImageRef.
unsafe impl objc2::RefEncode for CGImage {
    const ENCODING_REF: objc2::Encoding = objc2::Encoding::Pointer(&objc2::Encoding::Struct("CGImage", &[]));
}
/// PNG in sRGB, so that a colour of the page is the same number in the file whatever screen it was on.
unsafe fn png(image: &AnyObject) -> Answer<Vec<u8>> {
    let none = std::ptr::null_mut::<AnyObject>();
    let cg: *const CGImage = msg_send![image, CGImageForProposedRect: std::ptr::null_mut::<NSRect>(), context: none, hints: none];
    if cg.is_null() {
        return Err("the picture is empty".into());
    }
    let rep: Allocated<AnyObject> = msg_send![class(c"NSBitmapImageRep"), alloc];
    let rep: Obj = msg_send![rep, initWithCGImage: cg];
    let srgb: Obj = msg_send![class(c"NSColorSpace"), sRGBColorSpace];
    let same: Option<Obj> = msg_send![&*rep, bitmapImageRepByConvertingToColorSpace: &*srgb, renderingIntent: 1isize];
    let how: Obj = msg_send![class(c"NSDictionary"), dictionary];
    let data: Option<Retained<NSData>> = msg_send![&*same.unwrap_or(rep), representationUsingType: 4usize, properties: &*how];
    data.map(|d| d.to_vec()).ok_or("the picture could not be written as PNG".into())
}

// ---- PDF and printing

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[name = "AkronPagePrinted"]
    #[ivars = mpsc::Sender<Answer<()>>]
    struct Printed;

    impl Printed {
        #[unsafe(method(printed:success:context:))]
        fn printed(&self, _: &AnyObject, good: Bool, _: *mut std::ffi::c_void) {
            let _ = self.ivars().send(if good.as_bool() { Ok(()) } else { Err("cancelled".into()) });
            let me: *const Printed = self;
            PRINTS.with_borrow_mut(|p| p.retain(|x| !std::ptr::eq(&**x, me)));
        }
    }
);

unsafe fn run_print(view: &AnyObject, info: &AnyObject, panels: bool, tx: mpsc::Sender<Answer<()>>) -> Answer<()> {
    let w = window(view).ok_or("the page has no window")?;
    let op: Obj = msg_send![view, printOperationWithPrintInfo: info];
    let _: () = msg_send![&*op, setShowsPrintPanel: panels];
    let _: () = msg_send![&*op, setShowsProgressPanel: panels];
    let _: () = msg_send![&*op, setCanSpawnSeparateThread: true];
    // WebKit gives a view without a size, and a page printed from it stays empty.
    let sheet: Option<Obj> = msg_send![&*op, view];
    if let Some(sheet) = sheet {
        let size: NSSize = msg_send![info, paperSize];
        let _: () = msg_send![&*sheet, setFrame: NSRect::new(NSPoint::new(0.0, 0.0), size)];
    }
    let end: Retained<Printed> = msg_send![super(Printed::alloc().set_ivars(tx)), init];
    PRINTS.with_borrow_mut(|p| p.push(end.clone()));
    let _: () = msg_send![&*op, runOperationModalForWindow: &*w, delegate: &*end, didRunSelector: sel!(printed:success:context:), contextInfo: std::ptr::null_mut::<std::ffi::c_void>()];
    Ok(())
}

pub fn pdf(app: &AppHandle, label: &str, p: &Paper) -> Answer<Vec<u8>> {
    let file = super::temp_file("pdf")?;
    // WebKit lays a page out at 1.25 pixels to the point, Chromium at 96 pixels to the inch, and with a scale in
    // NSPrintInfo WebKit loses its page breaks. So the page is printed on a sheet of another size, which is then drawn
    // into the one that was asked for.
    let k = p.scale * 1.25 * 72.0 / 96.0;
    let (path, size, m, colours) = (file.to_string_lossy().into_owned(), NSSize::new(p.width / k, p.height / k), p.margins.map(|x| x / k), p.background);
    let done = later(app, label, move |v, tx| {
        // SAFETY: plain calls with live objects on the main thread.
        unsafe {
            let c: Obj = msg_send![v, configuration];
            let prefs: Obj = msg_send![&*c, preferences];
            if msg_send![&*prefs, respondsToSelector: sel!(setShouldPrintBackgrounds:)] {
                let _: () = msg_send![&*prefs, setShouldPrintBackgrounds: colours];
            }
            let shared: Obj = msg_send![class(c"NSPrintInfo"), sharedPrintInfo];
            let info: Obj = msg_send![&*shared, copy];
            let _: () = msg_send![&*info, setPaperSize: size];
            let _: () = msg_send![&*info, setOrientation: if size.width > size.height { 1isize } else { 0 }];
            let _: () = msg_send![&*info, setPaperSize: size];
            let _: () = msg_send![&*info, setTopMargin: m[0]];
            let _: () = msg_send![&*info, setRightMargin: m[1]];
            let _: () = msg_send![&*info, setBottomMargin: m[2]];
            let _: () = msg_send![&*info, setLeftMargin: m[3]];
            let _: () = msg_send![&*info, setHorizontallyCentered: false];
            let _: () = msg_send![&*info, setVerticallyCentered: false];
            let _: () = msg_send![&*info, setJobDisposition: NSPrintSaveJob];
            let how: Obj = msg_send![&*info, dictionary];
            let to: Obj = msg_send![class(c"NSURL"), fileURLWithPath: &*string(&path)];
            let _: () = msg_send![&*how, setObject: &*to, forKey: NSPrintJobSavingURL];
            run_print(v, &info, false, tx)
        }
    });
    let bytes = done.and_then(|()| std::fs::read(&file).map_err(|e| format!("no PDF was made: {e}")));
    let _ = std::fs::remove_file(&file);
    resized(&bytes?, k, p.width, p.height).ok_or_else(|| "the PDF could not be read".into())
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGDataProviderCreateWithCFData(d: *const NSData) -> *mut c_void;
    fn CGDataProviderRelease(p: *mut c_void);
    fn CGPDFDocumentCreateWithProvider(p: *mut c_void) -> *mut c_void;
    fn CGPDFDocumentRelease(d: *mut c_void);
    fn CGPDFDocumentGetNumberOfPages(d: *mut c_void) -> usize;
    fn CGPDFDocumentGetPage(d: *mut c_void, n: usize) -> *mut c_void;
    fn CGDataConsumerCreateWithCFData(d: *const NSMutableData) -> *mut c_void;
    fn CGDataConsumerRelease(c: *mut c_void);
    fn CGPDFContextCreate(to: *mut c_void, sheet: *const NSRect, info: *const c_void) -> *mut c_void;
    fn CGPDFContextBeginPage(c: *mut c_void, info: *const c_void);
    fn CGPDFContextEndPage(c: *mut c_void);
    fn CGPDFContextClose(c: *mut c_void);
    fn CGContextScaleCTM(c: *mut c_void, x: f64, y: f64);
    fn CGContextDrawPDFPage(c: *mut c_void, page: *mut c_void);
    fn CGContextRelease(c: *mut c_void);
}
/// Every page of a PDF `k` times as large, on a sheet of the given size. Text stays text.
fn resized(pdf: &[u8], k: f64, width: f64, height: f64) -> Option<Vec<u8>> {
    let (from, to) = (NSData::with_bytes(pdf), NSMutableData::new());
    let sheet = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, height));
    // SAFETY: NSData is CFData; what is created here is released here, and a page belongs to its document.
    unsafe {
        let provider = CGDataProviderCreateWithCFData(&*from);
        let doc = CGPDFDocumentCreateWithProvider(provider);
        CGDataProviderRelease(provider);
        if doc.is_null() {
            return None;
        }
        let consumer = CGDataConsumerCreateWithCFData(&*to);
        let c = CGPDFContextCreate(consumer, &sheet, std::ptr::null());
        CGDataConsumerRelease(consumer);
        if !c.is_null() {
            for n in 1..=CGPDFDocumentGetNumberOfPages(doc) {
                CGPDFContextBeginPage(c, std::ptr::null());
                CGContextScaleCTM(c, k, k);
                CGContextDrawPDFPage(c, CGPDFDocumentGetPage(doc, n));
                CGPDFContextEndPage(c);
            }
            CGPDFContextClose(c);
            CGContextRelease(c);
        }
        CGPDFDocumentRelease(doc);
    }
    Some(to.to_vec()).filter(|v| !v.is_empty())
}

/// The system's own print window, as a sheet on the page's window.
pub fn print(app: &AppHandle, label: &str) -> Answer<()> {
    later(app, label, move |v, tx| {
        // SAFETY: as above.
        unsafe {
            let info: Obj = msg_send![class(c"NSPrintInfo"), sharedPrintInfo];
            run_print(v, &info, true, tx)
        }
    })
}

// ---- dialogs (Electron: shell/browser/ui/message_box_mac.mm and file_dialog_mac.mm)

struct Dialog {
    /// What answers it from outside, for a caller that has given up waiting.
    close: Box<dyn Fn()>,
    /// Buttons and menus hold what they call only weakly.
    _keep: Vec<Obj>,
}

/// A window that a sheet can hang on: one that is seen.
fn parent(a: &Value) -> Option<Obj> {
    let w = window(&*view(text(a, "parent")).ok()?)?;
    // SAFETY: a live NSWindow.
    let seen = unsafe { stands(&w) };
    seen.then_some(w)
}

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[name = "AkronPageChoice"]
    #[ivars = Box<dyn Fn(isize)>]
    struct Choice;

    impl Choice {
        /// A button of a message box, or the format list of a save window: its tag.
        #[unsafe(method(chosen:))]
        fn chosen(&self, sender: &AnyObject) {
            // SAFETY: only controls call this.
            let tag: isize = unsafe { msg_send![sender, selectedTag] };
            (self.ivars())(tag);
        }
        #[unsafe(method(pressed:))]
        fn pressed(&self, sender: &AnyObject) {
            // SAFETY: as above.
            let tag: isize = unsafe { msg_send![sender, tag] };
            (self.ivars())(tag);
        }
    }
);
fn choice(f: impl Fn(isize) + 'static) -> Obj {
    let c = Choice::alloc().set_ivars(Box::new(f));
    // SAFETY: NSObject's init.
    let c: Retained<Choice> = unsafe { msg_send![super(c), init] };
    c.into_super().into_super()
}

pub fn close_dialog(app: &AppHandle, id: u64) -> Answer<()> {
    on_main(app, move |_| {
        // Taken out before it is closed: closing it ends in `OPEN` again.
        let d = OPEN.with_borrow_mut(|o| o.remove(&id));
        if let Some(d) = d {
            (d.close)();
        }
    })
}

pub fn message(app: &AppHandle, a: &Value) -> Answer<Value> {
    let (a, id) = (a.clone(), a.get("id").and_then(Value::as_u64).unwrap_or(0));
    let (tx, rx) = mpsc::channel::<(isize, bool)>();
    // SAFETY: AppKit objects on the main thread.
    on_main(app, move |_| unsafe { show_message(&a, id, tx) })??;
    let (response, checked) = rx.recv().map_err(|_| "the window was closed".to_string())?;
    drop(on_main(app, move |_| OPEN.with_borrow_mut(|o| o.remove(&id)).is_some()));
    Ok(json!({ "response": response, "checkboxChecked": checked }))
}
unsafe fn show_message(a: &Value, id: u64, tx: mpsc::Sender<(isize, bool)>) -> Answer<()> {
    let alert: Obj = msg_send![class(c"NSAlert"), new];
    let _: () = msg_send![&*alert, setMessageText: &*string(text(a, "message"))];
    let _: () = msg_send![&*alert, setInformativeText: &*string(text(a, "detail"))];
    let _: () = msg_send![&*alert, setAlertStyle: if matches!(text(a, "type"), "warning" | "error") { 2usize } else { 1 }];
    if let Ok(icon) = super::decode(text(a, "icon")) {
        let image: Allocated<AnyObject> = msg_send![class(c"NSImage"), alloc];
        let image: Option<Obj> = msg_send![image, initWithData: &*NSData::with_bytes(&icon)];
        if let Some(image) = image {
            let _: () = msg_send![&*alert, setIcon: &*image];
        }
    }
    let names = texts(a, "buttons");
    for (i, name) in names.iter().enumerate() {
        let b: Obj = msg_send![&*alert, addButtonWithTitle: &*string(if name.is_empty() { "(empty)" } else { name })];
        let _: () = msg_send![&*b, setTag: i as isize];
    }
    let buttons: Obj = msg_send![&*alert, buttons];
    let buttons = list(Some(buttons));
    let (first, cancel) = (number(a, "defaultId").unwrap_or(-1.0) as isize, number(a, "cancelId").unwrap_or(0.0) as isize);
    // The first button gets Return from AppKit; the one that the caller named gets it instead.
    if let Some(b) = usize::try_from(first).ok().and_then(|i| buttons.get(i)) {
        let _: () = msg_send![&*buttons[0], setKeyEquivalent: &*string("")];
        let _: () = msg_send![&**b, setKeyEquivalent: &*string("\r")];
    }
    if let Some(b) = usize::try_from(cancel).ok().and_then(|i| buttons.get(i)).filter(|_| buttons.len() > 1) {
        let _: () = msg_send![&**b, setKeyEquivalent: &*string("\u{1b}")];
    }
    let box_text = text(a, "checkboxLabel");
    if !box_text.is_empty() {
        let _: () = msg_send![&*alert, setShowsSuppressionButton: true];
        let b: Obj = msg_send![&*alert, suppressionButton];
        let _: () = msg_send![&*b, setTitle: &*string(box_text)];
        let _: () = msg_send![&*b, setState: flag(a, "checkboxChecked", false) as isize];
    }
    let end = {
        let alert = alert.clone();
        move |tag: isize| {
            let b: Option<Obj> = msg_send![&*alert, suppressionButton];
            let on: isize = b.map(|b| msg_send![&*b, state]).unwrap_or(0);
            let _ = tx.send((tag, on == 1));
        }
    };
    let own: Obj = msg_send![&*alert, window];
    if crate::host::unseen() {
        crate::unseen::made(&own); // stays transparent: a test presses its buttons, nobody looks at it
    }
    // A sheet brings its window onto the screen, wherever it stood. So an unseen run has none: the alert is made in full,
    // is never shown, and its buttons are pressed by the test (`sheet` below).
    if let Some(p) = parent(a).filter(|_| !crate::host::unseen()) {
        let count = names.len().max(1) as isize;
        let done = RcBlock::new(move |code: isize| end(if (0..count).contains(&code) { code } else { cancel }));
        let _: () = msg_send![&*alert, beginSheetModalForWindow: &*p, completionHandler: &*done];
        let close = move || {
            let _: () = msg_send![&*p, endSheet: &*own, returnCode: cancel];
        };
        OPEN.with_borrow_mut(|o| o.insert(id, Dialog { close: Box::new(close), _keep: vec![alert] }));
        return Ok(());
    }
    // Without a window to hang on. AppKit's own way (runModal) would hold up every other window of the app.
    let _: () = msg_send![&*alert, layout];
    let answered = {
        let own = own.clone();
        choice(move |tag| {
            let _: () = msg_send![&*own, orderOut: std::ptr::null::<AnyObject>()];
            end(tag);
        })
    };
    for b in list(Some(msg_send![&*alert, buttons])) {
        let _: () = msg_send![&*b, setTarget: &*answered];
        let _: () = msg_send![&*b, setAction: sel!(pressed:)];
    }
    let _: () = msg_send![&*own, setLevel: 8isize]; // above the app's windows, as a modal one
    let _: () = msg_send![&*own, center];
    if !crate::host::unseen() {
        let ns_app: Obj = msg_send![class(c"NSApplication"), sharedApplication];
        let _: () = msg_send![&*ns_app, activateIgnoringOtherApps: true];
        let _: () = msg_send![&*own, makeKeyAndOrderFront: std::ptr::null::<AnyObject>()];
    }
    let close = {
        let answered = answered.clone();
        move || {
            if let Some(c) = answered.downcast_ref::<Choice>() {
                (c.ivars())(cancel);
            }
        }
    };
    OPEN.with_borrow_mut(|o| o.insert(id, Dialog { close: Box::new(close), _keep: vec![alert, answered] }));
    Ok(())
}

pub fn open(app: &AppHandle, a: &Value) -> Answer<Value> {
    let paths = files(app, a, false)?;
    Ok(json!({ "canceled": paths.is_empty(), "filePaths": paths }))
}
pub fn save(app: &AppHandle, a: &Value) -> Answer<Value> {
    let path = files(app, a, true)?.into_iter().next();
    Ok(json!({ "canceled": path.is_none(), "filePath": path.unwrap_or_default() }))
}
fn files(app: &AppHandle, a: &Value, save: bool) -> Answer<Vec<String>> {
    if crate::host::unseen() {
        return Err("an unseen test run opens no file window".into()); // macOS draws it in a program of its own
    }
    let (a, id) = (a.clone(), a.get("id").and_then(Value::as_u64).unwrap_or(0));
    let (tx, rx) = mpsc::channel();
    // SAFETY: AppKit objects on the main thread.
    on_main(app, move |_| unsafe { show_files(&a, id, save, tx) })?;
    let paths = rx.recv().map_err(|_| "the window was closed".to_string())?;
    drop(on_main(app, move |_| OPEN.with_borrow_mut(|o| o.remove(&id)).is_some()));
    Ok(paths)
}
unsafe fn show_files(a: &Value, id: u64, save: bool, tx: mpsc::Sender<Vec<String>>) {
    let panel: Obj = if save { msg_send![class(c"NSSavePanel"), savePanel] } else { msg_send![class(c"NSOpenPanel"), openPanel] };
    if !text(a, "title").is_empty() {
        let _: () = msg_send![&*panel, setTitle: &*string(text(a, "title"))];
        // A sheet has no title bar; without a message of its own the title is what says what the window is for.
        if text(a, "message").is_empty() {
            let _: () = msg_send![&*panel, setMessage: &*string(text(a, "title"))];
        }
    }
    if !text(a, "message").is_empty() {
        let _: () = msg_send![&*panel, setMessage: &*string(text(a, "message"))];
    }
    if !text(a, "buttonLabel").is_empty() {
        let _: () = msg_send![&*panel, setPrompt: &*string(text(a, "buttonLabel"))];
    }
    if !text(a, "nameFieldLabel").is_empty() {
        let _: () = msg_send![&*panel, setNameFieldLabel: &*string(text(a, "nameFieldLabel"))];
    }
    let start = std::path::Path::new(text(a, "defaultPath"));
    let folder = if start.is_dir() { Some(start) } else { start.parent().filter(|p| p.is_dir()) };
    if let Some(f) = folder {
        let u: Obj = msg_send![class(c"NSURL"), fileURLWithPath: &*string(&f.to_string_lossy())];
        let _: () = msg_send![&*panel, setDirectoryURL: &*u];
    }
    if let Some(name) = start.file_name().filter(|_| save && !start.is_dir()) {
        let _: () = msg_send![&*panel, setNameFieldStringValue: &*string(&name.to_string_lossy())];
    }
    let props = texts(a, "properties");
    let has = |k: &str| props.iter().any(|p| p == k);
    let _: () = msg_send![&*panel, setShowsHiddenFiles: has("showHiddenFiles")];
    let _: () = msg_send![&*panel, setTreatsFilePackagesAsDirectories: has("treatPackageAsDirectory")];
    if save {
        let _: () = msg_send![&*panel, setCanSelectHiddenExtension: true];
        let _: () = msg_send![&*panel, setCanCreateDirectories: true];
        let _: () = msg_send![&*panel, setShowsTagField: flag(a, "showsTagField", true)];
    } else {
        let folders = has("openDirectory");
        let _: () = msg_send![&*panel, setCanChooseFiles: has("openFile") || !folders];
        let _: () = msg_send![&*panel, setCanChooseDirectories: folders];
        let _: () = msg_send![&*panel, setCanCreateDirectories: has("createDirectory")];
        let _: () = msg_send![&*panel, setAllowsMultipleSelection: has("multiSelections")];
        let _: () = msg_send![&*panel, setResolvesAliases: !has("noResolveAliases")];
    }
    let mut keep = vec![panel.clone()];
    filters(a, &panel, &mut keep);

    let done = {
        let panel = panel.clone();
        RcBlock::new(move |code: isize| {
            let urls = match (code == 1, save) {
                (false, _) => vec![],
                (true, true) => { let u: Option<Obj> = msg_send![&*panel, URL]; u.into_iter().collect() }
                (true, false) => list(msg_send![&*panel, URLs]),
            };
            let _ = tx.send(urls.into_iter().map(|u| string_of(msg_send![&*u, path])).filter(|p| !p.is_empty()).collect());
        })
    };
    match parent(a) {
        Some(p) => { let _: () = msg_send![&*panel, beginSheetModalForWindow: &*p, completionHandler: &*done]; }
        None => { let _: () = msg_send![&*panel, beginWithCompletionHandler: &*done]; }
    }
    let close = move || { let _: () = msg_send![&*panel, cancel: std::ptr::null::<AnyObject>()]; };
    OPEN.with_borrow_mut(|o| o.insert(id, Dialog { close: Box::new(close), _keep: keep }));
}

/// The kinds of file: the first counts at once, a list lets the person take another.
unsafe fn filters(a: &Value, panel: &Obj, keep: &mut Vec<Obj>) {
    let all: Vec<(String, Vec<String>)> = a["filters"].as_array().map(|l| l.iter().map(|f| (text(f, "name").to_string(), texts(f, "extensions"))).collect()).unwrap_or_default();
    if all.is_empty() {
        return;
    }
    let sets: Vec<(Obj, bool)> = all.iter().map(|(_, ext)| {
        let any = ext.iter().any(|e| e == "*" || e.is_empty());
        let types: Obj = msg_send![class(c"NSMutableArray"), array];
        for e in ext.iter().filter(|_| !any) {
            let last = e.rsplit('.').next().unwrap_or(e); // "tar.gz": macOS knows only what follows the last dot
            let t: Option<Obj> = msg_send![class(c"UTType"), typeWithFilenameExtension: &*string(last)];
            if let Some(t) = t {
                let _: () = msg_send![&*types, addObject: &*t];
            }
        }
        (types, any)
    }).collect();
    let take = {
        let panel = panel.clone();
        move |i: isize| {
            if let Some((types, any)) = usize::try_from(i).ok().and_then(|i| sets.get(i)) {
                let _: () = msg_send![&*panel, setAllowedContentTypes: &**types];
                let _: () = msg_send![&*panel, setAllowsOtherFileTypes: *any];
            }
        }
    };
    take(0);
    if all.len() < 2 {
        return;
    }
    let popup: Allocated<AnyObject> = msg_send![class(c"NSPopUpButton"), alloc];
    let popup: Obj = msg_send![popup, initWithFrame: NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(240.0, 26.0)), pullsDown: false];
    let menu: Obj = msg_send![&*popup, menu];
    for (i, (name, _)) in all.iter().enumerate() {
        let item: Allocated<AnyObject> = msg_send![class(c"NSMenuItem"), alloc];
        let item: Obj = msg_send![item, initWithTitle: &*string(name), action: None::<Sel>, keyEquivalent: &*string("")];
        let _: () = msg_send![&*item, setTag: i as isize];
        let _: () = msg_send![&*menu, addItem: &*item];
    }
    let target = choice(take);
    let _: () = msg_send![&*popup, setTarget: &*target];
    let _: () = msg_send![&*popup, setAction: sel!(chosen:)];
    let label: Obj = msg_send![class(c"NSTextField"), labelWithString: &*string("Format:")];
    let row: Obj = msg_send![class(c"NSStackView"), stackViewWithViews: &*{ let v: Obj = msg_send![class(c"NSMutableArray"), array]; let _: () = msg_send![&*v, addObject: &*label]; let _: () = msg_send![&*v, addObject: &*popup]; v }];
    let _: () = msg_send![&*row, setFrame: NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(320.0, 44.0))];
    let _: () = msg_send![&*panel.clone(), setAccessoryView: &*row];
    let open: bool = msg_send![&**panel, respondsToSelector: sel!(setAccessoryViewDisclosed:)];
    if open {
        let _: () = msg_send![&**panel, setAccessoryViewDisclosed: true];
    }
    keep.push(target);
}

/// What only a test build can do: a click and a key as the system would send them, inside this process alone.
#[cfg(feature = "drive")]
pub fn test(app: &AppHandle, label: &str, a: &Value) -> Answer<Value> {
    if !crate::host::unseen() && !crate::host::nobody_here() {
        return Err("only in an unseen test run".into());
    }
    if text(a, "do") == "menu" {
        return drive::menu(text(a, "press"));
    }
    let a = a.clone();
    // SAFETY: AppKit on the main thread.
    on_view(app, label, move |v| unsafe { drive::test(v, &a) })
}
#[cfg(feature = "drive")]
mod drive {
    use super::*;

    /// The menu that is open on the screen: its lines, and `press` takes one of them ("esc" none). As long as a menu is
    /// open the app's own way to the main thread waits; the system's queue is heard.
    pub fn menu(press: &str) -> Answer<Value> {
        let (tx, rx) = mpsc::channel();
        let press = press.to_string();
        let look = RcBlock::new(move || {
            // SAFETY: on the main thread, and the menu is held by the call that shows it (`at`, `up`).
            drop(tx.send(unsafe { MENU.with(|m| m.get().as_ref()).map(|m| lines(m, &press)) }));
        });
        // SAFETY: documented calls that any thread may make.
        unsafe {
            let queue: Obj = msg_send![class(c"NSOperationQueue"), mainQueue];
            let _: () = msg_send![&*queue, addOperationWithBlock: &*look];
        }
        Ok(rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "the main thread does not answer")?.unwrap_or_default())
    }
    unsafe fn lines(m: &AnyObject, press: &str) -> Value {
        let all: Vec<String> = list(msg_send![m, itemArray]).iter().map(|i| string_of(msg_send![&**i, title])).collect();
        if !press.is_empty() {
            let _: () = msg_send![m, cancelTracking];
            if let Some(i) = all.iter().position(|t| t == press) {
                let _: () = msg_send![m, performActionForItemAtIndex: i as isize];
            }
        }
        json!(all)
    }

    /// An unseen run has a clipboard of its own: the person at the computer keeps theirs.
    pub unsafe fn own_clipboard() {
        static OWN: OnceLock<usize> = OnceLock::new();
        let own: Obj = msg_send![class(c"NSPasteboard"), pasteboardWithUniqueName];
        let _ = OWN.set(Retained::into_raw(own) as usize);
        unsafe extern "C-unwind" fn general(_: &AnyObject, _: Sel) -> *mut AnyObject {
            OWN.get().map_or(std::ptr::null_mut(), |p| *p as *mut AnyObject)
        }
        unsafe extern "C-unwind" fn named(_: &AnyObject, _: Sel, _: *mut AnyObject) -> *mut AnyObject {
            OWN.get().map_or(std::ptr::null_mut(), |p| *p as *mut AnyObject)
        }
        for (s, f) in [
            (sel!(generalPasteboard), std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel) -> *mut AnyObject, Imp>(general)),
            (sel!(pasteboardWithName:), std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> *mut AnyObject, Imp>(named)),
        ] {
            let m = ffi::class_getClassMethod(class(c"NSPasteboard"), s);
            if !m.is_null() {
                ffi::method_setImplementation(m.cast_mut(), f);
            }
        }
    }

    pub unsafe fn test(v: &AnyObject, a: &Value) -> Answer<Value> {
        let w = window(v).ok_or("no window")?;
        let number_: isize = msg_send![&*w, windowNumber];
        let b: NSRect = msg_send![v, bounds];
        let (x, y) = (number(a, "x").unwrap_or(0.0), number(a, "y").unwrap_or(0.0));
        let at: NSPoint = msg_send![v, convertPoint: NSPoint::new(x, y), toView: std::ptr::null::<AnyObject>()];
        let none = std::ptr::null::<AnyObject>();
        match text(a, "do") {
            // The process that draws this very page ends, as in a crash.
            "crash" => {
                let pid: i32 = msg_send![v, _webProcessIdentifier];
                if pid <= 1 || pid == std::process::id() as i32 {
                    return Err(format!("the page has no process of its own ({pid})"));
                }
                extern "C" {
                    fn kill(pid: i32, sig: i32) -> i32;
                }
                Ok(json!({ "ended": kill(pid, 9) == 0 }))
            }
            "rightClick" => {
                for kind in [3usize, 4] {
                    let e: Obj = msg_send![class(c"NSEvent"), mouseEventWithType: kind, location: at, modifierFlags: 0usize, timestamp: 0.0f64, windowNumber: number_, context: none, eventNumber: 0isize, clickCount: 1isize, pressure: 1.0f32];
                    let _: () = if kind == 3 { msg_send![v, rightMouseDown: &*e] } else { msg_send![v, rightMouseUp: &*e] };
                }
                Ok(json!({ "width": b.size.width, "height": b.size.height }))
            }
            "key" => {
                let e: Obj = msg_send![class(c"NSEvent"), keyEventWithType: 10usize, location: at, modifierFlags: 0usize, timestamp: 0.0f64, windowNumber: number_, context: none, characters: &*string(text(a, "key")), charactersIgnoringModifiers: &*string(text(a, "key")), isARepeat: false, keyCode: number(a, "code").unwrap_or(0.0) as u16];
                let ns_app: Obj = msg_send![class(c"NSApplication"), sharedApplication];
                let _: () = msg_send![&*w, makeFirstResponder: v];
                let _: () = msg_send![&*ns_app, sendEvent: &*e];
                Ok(Value::Null)
            }
            "clipboard" => {
                let p: Obj = msg_send![class(c"NSPasteboard"), generalPasteboard];
                Ok(json!(string_of(msg_send![&*p, stringForType: &*string("public.utf8-plain-text")])))
            }
            // The sheet on this window: what it says, its buttons with their keys; `press` takes one of them.
            "sheet" => {
                let mut s: Option<Obj> = msg_send![&*w, attachedSheet];
                if crate::host::unseen() {
                    s = OPEN.with_borrow(|o| o.values().next().and_then(|d| d._keep.first().cloned())).map(|alert| msg_send![&*alert, window]);
                }
                let Some(s) = s else { return Ok(Value::Null) };
                // A window of files is drawn by another program: it is answered through its own call.
                if msg_send![&*s, isKindOfClass: class(c"NSSavePanel")] {
                    let none = std::ptr::null::<AnyObject>();
                    match text(a, "press") {
                        "ok" => { let _: () = msg_send![&*s, ok: none]; }
                        "cancel" => { let _: () = msg_send![&*s, cancel: none]; }
                        _ => {}
                    }
                    let shown: bool = msg_send![&*s, isVisible];
                    return Ok(json!({ "class": s.class().name().to_string_lossy(), "files": true, "shown": shown }));
                }
                let content: Obj = msg_send![&*s, contentView];
                let (mut said, mut buttons) = (vec![], vec![]);
                walk(&content, &mut |o| {
                    if msg_send![o, isKindOfClass: class(c"NSButton")] {
                        let title = string_of(msg_send![o, title]);
                        let key = string_of(msg_send![o, keyEquivalent]);
                        if !title.is_empty() && title == text(a, "press") {
                            let _: () = msg_send![o, performClick: std::ptr::null::<AnyObject>()];
                        }
                        buttons.push(json!({ "title": title, "key": key }));
                    } else if msg_send![o, isKindOfClass: class(c"NSTextField")] {
                        said.push(string_of(msg_send![o, stringValue]));
                    }
                });
                // AppKit takes Return from the button and keeps it as the window's default.
                let default: Option<Obj> = msg_send![&*s, defaultButtonCell];
                let default = default.map(|c| string_of(msg_send![&*c, title])).unwrap_or_default();
                Ok(json!({ "class": s.class().name().to_string_lossy(), "said": said, "buttons": buttons, "default": default }))
            }
            "where" => {
                let f: NSRect = msg_send![&*w, frame];
                let shown = stands(&w);
                let alpha: f64 = msg_send![&*w, alphaValue];
                let alpha = if crate::host::unseen() { crate::unseen::asked(alpha) } else { alpha };
                Ok(json!({ "x": f.origin.x, "y": f.origin.y, "shown": shown, "alpha": alpha, "seen": crate::unseen::guard::look(false).map(|w| w.at) }))
            }
            other => Err(format!("unknown test {other}")),
        }
    }
    unsafe fn walk(v: &AnyObject, f: &mut dyn FnMut(&AnyObject)) {
        f(v);
        for s in list(msg_send![v, subviews]) {
            walk(&s, f);
        }
    }
}
