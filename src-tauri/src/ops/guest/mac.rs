//! Guests on macOS: WebKit views of their own, over the app's page and clipped to the place of their tag.
//!
//! Everything here lives on the main thread. What WebKit wants to know (may this load? where to save?) is held open as
//! `Waiting` and asked of the back end; nothing loads until it has answered, and nobody waits on the main thread.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr::{self, NonNull};
use std::rc::Rc;
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, sel, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSAutoresizingMaskOptions, NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventModifierFlags, NSEventType,
    NSImage, NSMenu, NSResponder, NSView, NSWindowOrderingMode,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::CGMutablePath;
use objc2_foundation::{
    ns_string, NSArray, NSData, NSDate, NSDictionary, NSError, NSHTTPCookie, NSHTTPURLResponse, NSJSONSerialization, NSJSONWritingOptions,
    NSKeyValueChangeKey, NSKeyValueObservingOptions, NSMutableDictionary, NSNumber, NSObjectNSKeyValueObserverRegistration, NSSet, NSString,
    NSURLRequest, NSURLResponse, NSURL, NSUUID,
};
use objc2_quartz_core::{kCAFillRuleEvenOdd, CAShapeLayer};
use objc2_web_kit::*;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

const LONG: Duration = Duration::from_secs(30);

static APP: OnceLock<AppHandle> = OnceLock::new();

thread_local! {
    static GUESTS: RefCell<HashMap<u64, Rc<Guest>>> = RefCell::new(HashMap::new());
    static LAST: RefCell<HashMap<u64, Rc<Guest>>> = RefCell::new(HashMap::new()); // put away, but a picture may still be on its way
    static WAITING: RefCell<HashMap<u64, (u64, Waiting)>> = RefCell::new(HashMap::new());
    static NEXT: Cell<u64> = const { Cell::new(1) };
    static STORES: RefCell<HashMap<String, Retained<WKWebsiteDataStore>>> = RefCell::new(HashMap::new());
    static DOWNLOADS: RefCell<HashMap<u64, Retained<WKDownload>>> = RefCell::new(HashMap::new());
}

struct Guest {
    id: u64,
    main: Retained<NSView>, // the page of the app's window
    frame: Retained<Frame>,
    view: Retained<Page>,
    eyes: Retained<Eyes>,
    placed: Cell<u64>,
    inner: Cell<CGRect>,
    stretched: Cell<bool>,
}

/// A question of WebKit's that the back end answers. Each block has to be called exactly once, or WebKit ends the app.
enum Waiting {
    Go(RcBlock<dyn Fn(WKNavigationActionPolicy)>),
    Alert(RcBlock<dyn Fn()>),
    Confirm(RcBlock<dyn Fn(Bool)>),
    Prompt(RcBlock<dyn Fn(*mut NSString)>),
    Files(RcBlock<dyn Fn(*mut NSArray<NSURL>)>),
    Media(RcBlock<dyn Fn(WKPermissionDecision)>),
    SaveAs(RcBlock<dyn Fn(*mut NSURL)>),
}

impl Waiting {
    /// `None` is a refusal; so is every answer that is not the expected one.
    fn settle(self, v: Option<&Value>) {
        match self {
            Waiting::Go(f) => f.call((match v.and_then(Value::as_str) {
                Some("allow") => ALLOW,
                Some("download") => WKNavigationActionPolicy::Download,
                _ => WKNavigationActionPolicy::Cancel,
            },)),
            Waiting::Alert(f) => f.call(()),
            Waiting::Confirm(f) => f.call((Bool::new(v.and_then(Value::as_bool).unwrap_or(false)),)),
            Waiting::Prompt(f) => match v.and_then(Value::as_str) {
                Some(t) => f.call((Retained::as_ptr(&NSString::from_str(t)).cast_mut(),)),
                None => f.call((ptr::null_mut(),)),
            },
            Waiting::Files(f) => match v.and_then(Value::as_array).filter(|l| !l.is_empty()) {
                Some(l) => {
                    let urls: Vec<_> = l.iter().filter_map(Value::as_str).map(|p| NSURL::fileURLWithPath(&NSString::from_str(p))).collect();
                    let list = NSArray::from_retained_slice(&urls);
                    f.call((Retained::as_ptr(&list).cast_mut(),))
                }
                None => f.call((ptr::null_mut(),)),
            },
            Waiting::Media(f) => f.call((if v.and_then(Value::as_bool).unwrap_or(false) { WKPermissionDecision::Grant } else { WKPermissionDecision::Deny },)),
            Waiting::SaveAs(f) => match v.and_then(Value::as_str) {
                Some(p) => f.call((Retained::as_ptr(&NSURL::fileURLWithPath(&NSString::from_str(p))).cast_mut(),)),
                None => f.call((ptr::null_mut(),)),
            },
        }
    }
}

/// Load it here. The plain "allow" may hand a link to another app that claims its address (a universal link).
const ALLOW: WKNavigationActionPolicy = WKNavigationActionPolicy(WKNavigationActionPolicy::Allow.0 + 2);

fn number() -> u64 {
    NEXT.with(|n| n.replace(n.get() + 1))
}
fn tell(id: u64, e: &str, v: Value) {
    crate::ops::event("guest", "ev", json!({ "id": id, "e": e, "v": v }));
}
fn ask(id: u64, kind: &str, w: Waiting, mut v: Value) {
    let n = number();
    WAITING.with(|l| l.borrow_mut().insert(n, (id, w)));
    v["n"] = json!(n);
    v["kind"] = json!(kind);
    tell(id, "ask", v);
}
fn guest(id: u64) -> Option<Rc<Guest>> {
    GUESTS.with(|g| g.borrow().get(&id).cloned())
}
fn address(u: Option<Retained<NSURL>>) -> String {
    u.and_then(|u| u.absoluteString()).map(|t| t.to_string()).unwrap_or_default()
}
fn without_fragment(u: &str) -> &str {
    u.split('#').next().unwrap_or(u)
}
fn num(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn rect(v: &Value, scale: f64) -> CGRect {
    let at = |i: usize| v.get(i).and_then(Value::as_f64).unwrap_or(0.0) * scale;
    CGRect::new(CGPoint::new(at(0), at(1)), CGSize::new(at(2).max(0.0), at(3).max(0.0)))
}
fn inside(r: &CGRect, p: CGPoint) -> bool {
    p.x >= r.origin.x && p.y >= r.origin.y && p.x < r.origin.x + r.size.width && p.y < r.origin.y + r.size.height
}

// ---- the views

#[derive(Default)]
struct FrameState {
    holes: RefCell<Vec<CGRect>>,
    through: Cell<bool>,
}

define_class!(
    /// The place of the tag. It clips the page, and where something of the app stands over the tag it is cut out: the
    /// app's own page shows through there and gets the clicks.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "AkronGuestFrame"]
    #[ivars = FrameState]
    struct Frame;

    impl Frame {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }
        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, point: CGPoint) -> Option<Retained<NSView>> {
            let iv = self.ivars();
            // SAFETY: the superview is only used here, on the main thread.
            let up = unsafe { self.superview() };
            let here = self.convertPoint_fromView(point, up.as_deref());
            if iv.through.get() || iv.holes.borrow().iter().any(|h| inside(h, here)) {
                None
            } else {
                // SAFETY: the same method of the superclass.
                unsafe { msg_send![super(self), hitTest: point] }
            }
        }
    }
);

impl Frame {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(FrameState::default());
        // SAFETY: the designated initializer of NSView.
        unsafe { msg_send![super(this), initWithFrame: CGRect::default()] }
    }
    fn cut(&self, holes: Vec<(CGRect, f64)>) {
        let Some(layer) = self.layer() else { return };
        if holes.is_empty() {
            // SAFETY: no mask is always allowed.
            unsafe { layer.setMask(None) };
        } else {
            let path = CGMutablePath::new();
            // SAFETY: no transform is given; the radius never passes half a side.
            unsafe {
                CGMutablePath::add_rect(Some(&path), ptr::null(), self.bounds());
                for (r, round) in &holes {
                    let round = round.min(r.size.width / 2.0).min(r.size.height / 2.0).max(0.0);
                    CGMutablePath::add_rounded_rect(Some(&path), ptr::null(), *r, round, round);
                }
            }
            let shape = CAShapeLayer::new();
            shape.setPath(Some(&path));
            // SAFETY: the constant is a string of the system; the mask belongs to no other layer.
            unsafe {
                shape.setFillRule(kCAFillRuleEvenOdd);
                layer.setMask(Some(&shape));
            }
        }
        *self.ivars().holes.borrow_mut() = holes.into_iter().map(|(r, _)| r).collect();
    }
}

struct PageState {
    id: u64,
    may: Cell<bool>, // the app itself hands the keyboard over
}

define_class!(
    /// The page of the other site.
    #[unsafe(super(WKWebView, NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AkronGuestPage"]
    #[ivars = PageState]
    struct Page;

    impl Page {
        /// Only a click into the page, or the app, gives it the keyboard: never the page itself, nor the Tab key.
        #[unsafe(method(becomeFirstResponder))]
        fn become_first_responder(&self) -> bool {
            let mtm = MainThreadMarker::from(self);
            let clicked = NSApplication::sharedApplication(mtm).currentEvent().is_some_and(|e| {
                matches!(e.r#type(), NSEventType::LeftMouseDown | NSEventType::RightMouseDown | NSEventType::OtherMouseDown)
            });
            let iv = self.ivars();
            if clicked || iv.may.get() {
                // SAFETY: the same method of the superclass.
                let ok: bool = unsafe { msg_send![super(self), becomeFirstResponder] };
                if ok {
                    tell(iv.id, "focus", Value::Null);
                }
                ok
            } else {
                let id = iv.id;
                if let Some(app) = APP.get() {
                    let _ = app.run_on_main_thread(move || give_back(id));
                }
                false
            }
        }
        #[unsafe(method(resignFirstResponder))]
        fn resign_first_responder(&self) -> bool {
            // SAFETY: the same method of the superclass.
            let ok: bool = unsafe { msg_send![super(self), resignFirstResponder] };
            if ok {
                tell(self.ivars().id, "blur", Value::Null);
            }
            ok
        }
        #[unsafe(method(canBecomeKeyView))]
        fn can_become_key_view(&self) -> bool {
            false
        }
        /// The app shows its own menu (electron/main.js, attachContextMenu); an empty one is not shown.
        #[unsafe(method(willOpenMenu:withEvent:))]
        fn will_open_menu(&self, menu: &NSMenu, _event: &NSEvent) {
            crate::ops::page::no_menu_in_a_test();
            menu.removeAllItems();
        }
    }
);

/// The keyboard goes back to the app's page when a guest that has it goes away.
fn give_back(id: u64) {
    if let (Some(g), Some(w)) = (guest(id), guest(id).and_then(|g| g.main.window())) {
        let first = w.firstResponder();
        let window: &NSResponder = &w;
        let own = first.as_deref().is_none_or(|r| ptr::eq(r, window) || is_in(r, &g.view));
        if own {
            w.makeFirstResponder(Some(&g.main));
        }
    }
}
fn is_in(r: &NSResponder, view: &NSView) -> bool {
    r.downcast_ref::<NSView>().is_some_and(|v| v.isDescendantOf(view))
}

// ---- what WebKit tells and asks

struct EyesState {
    id: u64,
    /// The address the app itself is opening: the only one that is not asked about again.
    expect: RefCell<Option<String>>,
    /// The navigation the app started, to tell its end from that of an older one.
    mine: RefCell<Option<Retained<WKNavigation>>>,
    /// Between the start of a load and its first bytes; the address changes then without the page moving on its own.
    going: Cell<bool>,
    at: RefCell<String>,
    /// A page of ours stands for one that did not load; it is no event of the guest.
    own_page: Cell<bool>,
    saves: RefCell<HashMap<usize, u64>>,
    /// The back end's number of the load, so that it knows the end of an older one that crossed its own on the way.
    no: Cell<u64>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AkronGuestEyes"]
    #[ivars = EyesState]
    struct Eyes;

    unsafe impl NSObjectProtocol for Eyes {}

    impl Eyes {
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn observed(&self, key: Option<&NSString>, of: Option<&AnyObject>, _c: Option<&NSDictionary<NSKeyValueChangeKey, AnyObject>>, _x: *mut c_void) {
            if let (Some(key), Some(view)) = (key, of.and_then(|o| o.downcast_ref::<WKWebView>())) {
                self.changed(&key.to_string(), view);
            }
        }
    }

    unsafe impl WKScriptMessageHandler for Eyes {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        unsafe fn message(&self, _c: &WKUserContentController, m: &WKScriptMessage) {
            if self.ivars().own_page.get() {
                return;
            }
            if let Some(t) = m.body().downcast_ref::<NSString>() {
                let f = m.frameInfo();
                tell(self.ivars().id, "msg", json!({ "m": t.to_string(), "main": f.isMainFrame() }));
            }
        }
    }

    unsafe impl WKNavigationDelegate for Eyes {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        unsafe fn may_go(&self, view: &WKWebView, act: &WKNavigationAction, done: &DynBlock<dyn Fn(WKNavigationActionPolicy)>) {
            self.decide(view, act, done);
        }
        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        unsafe fn may_show(&self, _v: &WKWebView, r: &WKNavigationResponse, done: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>) {
            let iv = self.ivars();
            let resp = r.response();
            let http = resp.downcast_ref::<NSHTTPURLResponse>();
            let attached = http
                .and_then(|h| h.valueForHTTPHeaderField(ns_string!("Content-Disposition")))
                .is_some_and(|d| d.to_string().trim_start().to_ascii_lowercase().starts_with("attachment"));
            if !iv.own_page.get() {
                let status = http.map(|h| h.statusCode()).unwrap_or(0);
                tell(iv.id, "response", json!({ "url": address(resp.URL()), "status": status, "main": r.isForMainFrame() }));
            }
            done.call((if attached || !r.canShowMIMEType() { WKNavigationResponsePolicy::Download } else { WKNavigationResponsePolicy::Allow },));
        }
        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        unsafe fn started(&self, view: &WKWebView, _n: Option<&WKNavigation>) {
            self.ivars().going.set(true);
            self.say("start", view);
        }
        #[unsafe(method(webView:didReceiveServerRedirectForProvisionalNavigation:))]
        unsafe fn redirected(&self, view: &WKWebView, _n: Option<&WKNavigation>) {
            self.say("redirect", view);
        }
        #[unsafe(method(webView:didCommitNavigation:))]
        unsafe fn committed(&self, view: &WKWebView, _n: Option<&WKNavigation>) {
            let iv = self.ivars();
            iv.going.set(false);
            *iv.at.borrow_mut() = address(view.URL());
            self.say("commit", view);
        }
        #[unsafe(method(webView:didFinishNavigation:))]
        unsafe fn finished(&self, view: &WKWebView, n: Option<&WKNavigation>) {
            if self.ivars().own_page.get() {
                self.ivars().own_page.set(false);
                tell(self.ivars().id, "shown", Value::Null);
                return;
            }
            tell(self.ivars().id, "finish", json!({ "url": address(view.URL()), "mine": self.is_mine(n), "no": self.ivars().no.get() }));
        }
        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        unsafe fn failed_early(&self, _v: &WKWebView, n: Option<&WKNavigation>, e: &NSError) {
            self.failed(n, e, true);
        }
        #[unsafe(method(webView:didFailNavigation:withError:))]
        unsafe fn failed_late(&self, _v: &WKWebView, n: Option<&WKNavigation>, e: &NSError) {
            self.failed(n, e, false);
        }
        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        unsafe fn gone(&self, _v: &WKWebView) {
            self.ivars().going.set(false);
            self.ivars().own_page.set(false);
            tell(self.ivars().id, "gone", Value::Null);
        }
        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        unsafe fn action_saves(&self, _v: &WKWebView, _a: &WKNavigationAction, d: &WKDownload) {
            self.keep(d);
        }
        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        unsafe fn response_saves(&self, _v: &WKWebView, _r: &WKNavigationResponse, d: &WKDownload) {
            self.keep(d);
        }
    }

    unsafe impl WKUIDelegate for Eyes {
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        unsafe fn new_window(&self, _v: &WKWebView, _c: &WKWebViewConfiguration, a: &WKNavigationAction, _f: &WKWindowFeatures) -> Option<Retained<WKWebView>> {
            tell(self.ivars().id, "popup", json!({ "url": address(a.request().URL()) }));
            None // never a window of WebKit's own: the pane opens a tab
        }
        #[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
        unsafe fn alert(&self, _v: &WKWebView, m: &NSString, f: &WKFrameInfo, done: &DynBlock<dyn Fn()>) {
            ask(self.ivars().id, "alert", Waiting::Alert(done.copy()), json!({ "text": m.to_string(), "host": host(f) }));
        }
        #[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        unsafe fn confirm(&self, _v: &WKWebView, m: &NSString, f: &WKFrameInfo, done: &DynBlock<dyn Fn(Bool)>) {
            ask(self.ivars().id, "confirm", Waiting::Confirm(done.copy()), json!({ "text": m.to_string(), "host": host(f) }));
        }
        #[unsafe(method(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:))]
        unsafe fn prompt(&self, _v: &WKWebView, m: &NSString, _d: Option<&NSString>, f: &WKFrameInfo, done: &DynBlock<dyn Fn(*mut NSString)>) {
            ask(self.ivars().id, "prompt", Waiting::Prompt(done.copy()), json!({ "text": m.to_string(), "host": host(f) }));
        }
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        unsafe fn files(&self, _v: &WKWebView, p: &WKOpenPanelParameters, f: &WKFrameInfo, done: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>) {
            let v = json!({ "many": p.allowsMultipleSelection(), "folders": p.allowsDirectories(), "host": host(f) });
            ask(self.ivars().id, "files", Waiting::Files(done.copy()), v);
        }
        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        unsafe fn media(&self, _v: &WKWebView, _o: &WKSecurityOrigin, f: &WKFrameInfo, t: WKMediaCaptureType, done: &DynBlock<dyn Fn(WKPermissionDecision)>) {
            ask(self.ivars().id, "media", Waiting::Media(done.copy()), json!({ "host": host(f), "type": t.0 }));
        }
    }

    unsafe impl WKDownloadDelegate for Eyes {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        unsafe fn save_as(&self, d: &WKDownload, r: &NSURLResponse, name: &NSString, done: &DynBlock<dyn Fn(*mut NSURL)>) {
            let v = json!({
                "save": self.save_no(d), "url": address(r.URL()), "name": name.to_string(), "size": r.expectedContentLength(),
                "mime": r.MIMEType().map(|m| m.to_string()),
            });
            ask(self.ivars().id, "save", Waiting::SaveAs(done.copy()), v);
        }
        #[unsafe(method(downloadDidFinish:))]
        unsafe fn saved(&self, d: &WKDownload) {
            self.save_ends(d, json!({ "ok": true }));
        }
        #[unsafe(method(download:didFailWithError:resumeData:))]
        unsafe fn not_saved(&self, d: &WKDownload, e: &NSError, _r: Option<&NSData>) {
            self.save_ends(d, json!({ "ok": false, "code": e.code(), "text": e.localizedDescription().to_string() }));
        }
    }
);

fn host(f: &WKFrameInfo) -> String {
    // SAFETY: plain properties, on the main thread.
    unsafe {
        let o = f.securityOrigin();
        let port = o.port();
        format!("{}://{}{}", o.protocol(), o.host(), if port > 0 { format!(":{port}") } else { String::new() })
    }
}

impl Eyes {
    fn new(id: u64, mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(EyesState {
            id,
            expect: RefCell::new(None),
            mine: RefCell::new(None),
            going: Cell::new(false),
            at: RefCell::new(String::new()),
            own_page: Cell::new(false),
            saves: RefCell::new(HashMap::new()),
            no: Cell::new(0),
        });
        // SAFETY: the plain initializer of NSObject.
        unsafe { msg_send![super(this), init] }
    }
    fn is_mine(&self, n: Option<&WKNavigation>) -> bool {
        match (self.ivars().mine.borrow().as_deref(), n) {
            (Some(a), Some(b)) => ptr::eq(a, b),
            _ => false,
        }
    }
    fn say(&self, e: &str, view: &WKWebView) {
        if !self.ivars().own_page.get() {
            // SAFETY: a plain property, on the main thread.
            tell(self.ivars().id, e, json!({ "url": address(unsafe { view.URL() }) }));
        }
    }
    fn failed(&self, n: Option<&WKNavigation>, e: &NSError, early: bool) {
        let iv = self.ivars();
        let mine = self.is_mine(n);
        if iv.own_page.replace(false) {
            tell(iv.id, "shown", Value::Null);
            return;
        }
        let own = e.domain().to_string() == "WebKitErrorDomain"; // it became a download, or was refused: no newer load has taken its place
        if early && (mine || own) {
            iv.going.set(false);
        }
        let info = e.userInfo();
        let url = info
            .objectForKey(ns_string!("NSErrorFailingURLStringKey"))
            .and_then(|o| o.downcast_ref::<NSString>().map(|t| t.to_string()))
            .unwrap_or_default();
        let v = json!({
            "url": url, "code": e.code(), "domain": e.domain().to_string(), "text": e.localizedDescription().to_string(),
            "early": early, "mine": mine, "no": iv.no.get(),
        });
        tell(iv.id, "fail", v);
    }
    /// The address, the title, loading or the way back has changed.
    fn changed(&self, key: &str, view: &WKWebView) {
        let iv = self.ivars();
        let state = state_of(view);
        // While a page is on its way WebKit already names its address, and a link that becomes a download never arrives there.
        let url = committed(view).unwrap_or_else(|| state["url"].as_str().unwrap_or("").to_string());
        if key == "URL" && !iv.going.get() && !iv.own_page.get() && !url.is_empty() && *iv.at.borrow() != url && !iv.at.borrow().is_empty() {
            *iv.at.borrow_mut() = url.clone();
            tell(iv.id, "moved", json!({ "url": url }));
        }
        tell(iv.id, "state", json!({ "k": key, "own": iv.own_page.get(), "s": state }));
    }
    /// Every load of a guest passes here before its first byte is asked for.
    fn decide(&self, view: &WKWebView, act: &WKNavigationAction, done: &DynBlock<dyn Fn(WKNavigationActionPolicy)>) {
        let iv = self.ivars();
        // SAFETY: properties of the action, on the main thread; the private one is asked for first.
        let (url, method, target, kind, keys, button, save, redirect) = unsafe {
            let r = act.request();
            let redirect: bool = act.respondsToSelector(sel!(_isRedirect)) && msg_send![act, _isRedirect];
            let save = act.respondsToSelector(sel!(shouldPerformDownload)) && act.shouldPerformDownload();
            let method = r.HTTPMethod().map(|m| m.to_string()).unwrap_or_default();
            (address(r.URL()), method, act.targetFrame(), act.navigationType(), act.modifierFlags(), act.buttonNumber(), save, redirect)
        };
        let go = |p: WKNavigationActionPolicy| done.call((p,));
        if iv.own_page.get() {
            return go(ALLOW);
        }
        let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
        let web = scheme == "http" || scheme == "https";
        // SAFETY: a property of the frame.
        let main = target.as_ref().is_none_or(|f| unsafe { f.isMainFrame() });
        if target.is_none() && !save {
            // A new window: createWebView... reports it and opens none.
            return go(if web { ALLOW } else { WKNavigationActionPolicy::Cancel });
        }
        let clicked = kind == WKNavigationType::LinkActivated;
        // Bit 1 is the middle button (WebKit numbers them from 1: left 1, right 2, middle 4).
        if clicked && web && !save && (keys.contains(NSEventModifierFlags::Command) || button == 4) {
            tell(iv.id, "popup", json!({ "url": url }));
            return go(WKNavigationActionPolicy::Cancel);
        }
        if main && !redirect && !save {
            let expected = iv.expect.borrow().as_deref().is_some_and(|e| same_address(e, &url));
            if expected {
                *iv.expect.borrow_mut() = None;
                return go(ALLOW);
            }
            let here = address(unsafe { view.URL() }); // SAFETY: a plain property
            let same_page = url.contains('#') && without_fragment(&url) == without_fragment(&here);
            if same_page || url == "about:blank" {
                return go(ALLOW);
            }
            let again = kind == WKNavigationType::BackForward || kind == WKNavigationType::Reload;
            if web && again {
                return go(ALLOW);
            }
            if !web && scheme != "file" && scheme != "blob" {
                return go(WKNavigationActionPolicy::Cancel); // data:, mailto:, other apps' schemes, the app's own
            }
        } else if !main && !save {
            match scheme.as_str() {
                "http" | "https" | "about" | "blob" | "data" => return go(ALLOW),
                "file" => {}
                _ => return go(WKNavigationActionPolicy::Cancel),
            }
        }
        // SAFETY: may be missing for loads that no page started.
        let from = unsafe { act.sourceFrame() }.map(|f| host(&f)).unwrap_or_default();
        let v = json!({
            "url": url, "main": main, "redirect": redirect, "save": save, "method": method, "from": from, "clicked": clicked,
            "again": kind == WKNavigationType::BackForward || kind == WKNavigationType::Reload,
        });
        ask(iv.id, "go", Waiting::Go(done.copy()), v);
    }
    // ---- downloads
    fn save_no(&self, d: &WKDownload) -> u64 {
        let key = d as *const WKDownload as usize;
        *self.ivars().saves.borrow_mut().entry(key).or_insert_with(number)
    }
    fn keep(&self, d: &WKDownload) {
        let n = self.save_no(d);
        // SAFETY: retained for as long as it runs; this object outlives it (`DOWNLOADS` is emptied when a guest goes).
        unsafe { d.setDelegate(Some(ProtocolObject::from_ref(self))) };
        use objc2::Message;
        DOWNLOADS.with(|l| l.borrow_mut().insert(n, d.retain()));
    }
    fn save_ends(&self, d: &WKDownload, mut v: Value) {
        let n = self.save_no(d);
        self.ivars().saves.borrow_mut().remove(&(d as *const WKDownload as usize));
        v["save"] = json!(n);
        tell(self.ivars().id, "saved", v);
        // Not here: WebKit still uses it in this very call.
        if let Some(app) = APP.get() {
            let _ = app.run_on_main_thread(move || drop(DOWNLOADS.with(|l| l.borrow_mut().remove(&n))));
        }
    }
}

fn same_address(a: &str, b: &str) -> bool {
    a.trim_end_matches('/') == b.trim_end_matches('/')
}

/// The address of the page that stands there, not of one that is on its way.
fn committed(view: &WKWebView) -> Option<String> {
    // SAFETY: asked for first; a plain property, on the main thread.
    unsafe {
        if !view.respondsToSelector(sel!(_committedURL)) {
            return None;
        }
        let u: Option<Retained<NSURL>> = msg_send![view, _committedURL];
        Some(address(u))
    }
}
fn state_of(view: &WKWebView) -> Value {
    // SAFETY: plain properties, on the main thread.
    unsafe {
        json!({
            "url": address(view.URL()), "title": view.title().map(|t| t.to_string()).unwrap_or_default(),
            "loading": view.isLoading(), "back": view.canGoBack(), "fwd": view.canGoForward(),
        })
    }
}

const WATCHED: [&str; 5] = ["URL", "title", "loading", "canGoBack", "canGoForward"];

// ---- what the back end asks for

fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(MainThreadMarker) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(crate::ops::held(|| MainThreadMarker::new().ok_or_else(|| "not the main thread".to_string()).and_then(f)).and_then(|r| r));
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(LONG).map_err(|_| "the window did not answer".to_string())?
}

fn with(app: &AppHandle, id: u64, f: impl FnOnce(&Guest, MainThreadMarker) -> Result<Value, String> + Send + 'static) -> Result<Value, String> {
    on_main(app, move |mtm| match guest(id) {
        Some(g) => f(&g, mtm),
        None => Err("the page is gone".into()),
    })
}

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    let _ = APP.set(app.clone());
    let id = a.get("id").and_then(Value::as_u64).unwrap_or(0);
    let a = a.clone();
    match name {
        "create" => create(app, id, a),
        "destroy" => {
            let then = app.clone();
            on_main(app, move |_| {
                destroy(&then, id);
                Ok(Value::Null)
            })
        }
        "place" => with(app, id, move |g, _| {
            place(g, &a);
            Ok(Value::Null)
        }),
        // For scripts/tauri/guest-check.js: a window outside the screens has no picture, so it puts one together from the
        // pictures of both pages and what really holds here: place, size, order and the parts that are cut out.
        #[cfg(feature = "drive")]
        "test" => with(app, id, move |g, _| {
            // SAFETY: only used here, on the main thread.
            let up = unsafe { g.frame.superview() };
            let at = g.main.convertRect_fromView(g.frame.frame(), up.as_deref());
            let all: Vec<_> = up.iter().flat_map(|u| u.subviews().to_vec()).collect();
            let place = |v: &NSView| all.iter().position(|x| std::ptr::eq(&**x, v));
            let holes: Vec<_> = g.frame.ivars().holes.borrow().iter().map(|r| [r.origin.x, r.origin.y, r.size.width, r.size.height]).collect();
            Ok(json!({ "at": [at.origin.x, at.origin.y, at.size.width, at.size.height], "hidden": g.frame.isHidden(), "above": place(&g.frame) > place(&g.main), "holes": holes }))
        }),
        "load" => with(app, id, move |g, _| load(g, &a)),
        "show" => with(app, id, move |g, _| show(g, &a)),
        "move" => with(app, id, move |g, _| {
            // SAFETY: plain calls, on the main thread.
            unsafe {
                match text(&a, "to") {
                    "back" => drop(g.view.goBack()),
                    "forward" => drop(g.view.goForward()),
                    "reload" => drop(g.view.reload()),
                    "fresh" => drop(g.view.reloadFromOrigin()),
                    _ => g.view.stopLoading(),
                }
            }
            Ok(Value::Null)
        }),
        "answer" => on_main(app, move |_| {
            let n = a.get("n").and_then(Value::as_u64).unwrap_or(0);
            let w = WAITING.with(|l| l.borrow_mut().remove(&n));
            if let Some((_, w)) = w {
                w.settle(a.get("v"));
            }
            Ok(Value::Null)
        }),
        "eval" => with(app, id, move |g, mtm| {
            eval(g, &a, mtm);
            Ok(Value::Null)
        }),
        "picture" => picture(app, id, a),
        "stretch" => with(app, id, move |g, _| {
            let (w, h) = (num(&a, "w"), num(&a, "h"));
            g.stretched.set(w > 0.0 && h > 0.0);
            let r = if g.stretched.get() { CGRect::new(g.inner.get().origin, CGSize::new(w, h)) } else { g.inner.get() };
            g.view.setFrame(r);
            Ok(Value::Null)
        }),
        "zoom" => with(app, id, move |g, _| {
            // SAFETY: a plain property, on the main thread.
            unsafe { g.view.setPageZoom(num(&a, "f").clamp(0.25, 5.0)) };
            Ok(Value::Null)
        }),
        "focus" => with(app, id, move |g, _| {
            // Only from the app's own page, while the person is in this window.
            let Some(w) = g.main.window().filter(|w| w.isKeyWindow()) else { return Ok(json!(false)) };
            let from_app = w.firstResponder().is_some_and(|r| is_in(&r, &g.main));
            if !from_app || g.frame.isHidden() {
                return Ok(json!(false));
            }
            g.view.ivars().may.set(true);
            let ok = w.makeFirstResponder(Some(&g.view));
            g.view.ivars().may.set(false);
            Ok(json!(ok))
        }),
        "edit" => with(app, id, move |g, _| {
            let what = match text(&a, "do") {
                "copy" => sel!(copy:),
                "cut" => sel!(cut:),
                "paste" => sel!(paste:),
                "selectAll" => sel!(selectAll:),
                "undo" => sel!(undo:),
                "redo" => sel!(redo:),
                _ => return Err("unknown edit".into()),
            };
            // SAFETY: standard actions of a text view; they take the sender, which may be missing.
            Ok(json!(unsafe { g.view.tryToPerform_with(what, None) }))
        }),
        "devtools" => with(app, id, move |g, _| devtools(g, &a)),
        "save" => with(app, id, move |g, _| {
            let url = NSURL::URLWithString(&NSString::from_str(text(&a, "url"))).ok_or("no address")?;
            let eyes = g.eyes.clone();
            let done = RcBlock::new(move |d: std::ptr::NonNull<WKDownload>| {
                // SAFETY: WebKit hands over a download that lives during this call; `keep` retains it.
                eyes.keep(unsafe { d.as_ref() });
            });
            // SAFETY: the block stays alive until WebKit has called it.
            unsafe { g.view.startDownloadUsingRequest_completionHandler(&NSURLRequest::requestWithURL(&url), &done) };
            Ok(Value::Null)
        }),
        "stopSave" => on_main(app, move |_| {
            let n = a.get("save").and_then(Value::as_u64).unwrap_or(0);
            if let Some(d) = DOWNLOADS.with(|l| l.borrow().get(&n).cloned()) {
                // SAFETY: no handler is needed.
                unsafe { d.cancel(None) };
            }
            Ok(Value::Null)
        }),
        "cookie" => cookie(app, a),
        "cookies" => cookies(app, a),
        "uncookie" => uncookie(app, a),
        "clear" => clear(app, a),
        "state" => with(app, id, move |g, _| Ok(state_of(&g.view))),
        _ => Err(format!("not available in the Tauri build yet: guest.{name}")),
    }
}

/// A store of its own for each partition, never the one of the app's page. The name gives the number, so it is the same
/// after a restart. Before macOS 14 WebKit has only one lasting store, the app's own: there a guest forgets at the end.
fn store(partition: &str, mtm: MainThreadMarker) -> Retained<WKWebsiteDataStore> {
    if let Some(s) = STORES.with(|l| l.borrow().get(partition).cloned()) {
        return s;
    }
    let lasting = partition.starts_with("persist:") && objc2::available!(macos = 14.0);
    // SAFETY: on the main thread; the number is never 0.
    let s = unsafe {
        if lasting {
            WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(store_id(partition)), mtm)
        } else {
            WKWebsiteDataStore::nonPersistentDataStore(mtm)
        }
    };
    STORES.with(|l| l.borrow_mut().insert(partition.to_string(), s.clone()));
    s
}

fn store_id(partition: &str) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(format!("akron code guest store: {partition}").as_bytes());
    let mut id = [0u8; 16];
    id.copy_from_slice(&d[..16]);
    id[6] = (id[6] & 0x0f) | 0x80; // a UUID of version 8, "made by the application"
    id[8] = (id[8] & 0x3f) | 0x80;
    id
}

fn create(app: &AppHandle, id: u64, a: Value) -> Result<Value, String> {
    let win = app.get_webview_window(text(&a, "label")).ok_or("the window is gone")?;
    let (tx, rx) = mpsc::channel();
    win.with_webview(move |pw| {
        // SAFETY: on the main thread, and the pointer is the window's WKWebView, which is a view.
        let made = unsafe { Retained::retain(pw.inner().cast::<NSView>()) }.ok_or_else(|| "the window has no page".to_string()).and_then(|main| {
            let mtm = MainThreadMarker::new().ok_or("not the main thread")?;
            add(id, main, &a, mtm)
        });
        let _ = tx.send(made);
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(LONG).map_err(|_| "the window did not answer".to_string())??;
    Ok(Value::Null)
}

fn add(id: u64, main: Retained<NSView>, a: &Value, mtm: MainThreadMarker) -> Result<(), String> {
    // SAFETY: only used here, on the main thread.
    let parent = unsafe { main.superview() }.ok_or("the window has no place for a page")?;
    let eyes = Eyes::new(id, mtm);
    // SAFETY: WebKit objects made, filled and handed over on the main thread; each optional setting is asked for first.
    let view = unsafe {
        let conf = WKWebViewConfiguration::new(mtm);
        conf.setWebsiteDataStore(&store(text(a, "partition"), mtm));
        conf.setApplicationNameForUserAgent(Some(&NSString::from_str(text(a, "agent"))));
        conf.setMediaTypesRequiringUserActionForPlayback(WKAudiovisualMediaTypes::None);
        let prefs = conf.preferences();
        prefs.setJavaScriptCanOpenWindowsAutomatically(false);
        if prefs.respondsToSelector(sel!(setElementFullscreenEnabled:)) {
            prefs.setElementFullscreenEnabled(true);
        }
        if crate::host::unseen() && prefs.respondsToSelector(sel!(setInactiveSchedulingPolicy:)) {
            prefs.setInactiveSchedulingPolicy(WKInactiveSchedulingPolicy::None);
        }
        let _: () = msg_send![&prefs, setValue: &*NSNumber::new_bool(true), forKey: ns_string!("developerExtrasEnabled")];
        // The page's own world gets one script, which keeps the clipboard shut and passes on what the page logs. All that
        // speaks to the app is in a world of its own, which no page can reach.
        let side = WKContentWorld::worldWithName(ns_string!("akron"), mtm);
        let ucc = conf.userContentController();
        let script = |code: &str, when, main_only, world: &WKContentWorld| {
            let code = NSString::from_str(code);
            ucc.addUserScript(&WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(WKUserScript::alloc(mtm), &code, when, main_only, world));
        };
        script(text(a, "side"), WKUserScriptInjectionTime::AtDocumentStart, false, &side);
        script(text(a, "page"), WKUserScriptInjectionTime::AtDocumentStart, false, &WKContentWorld::pageWorld(mtm));
        script(text(a, "ready"), WKUserScriptInjectionTime::AtDocumentEnd, true, &side);
        ucc.addScriptMessageHandler_contentWorld_name(ProtocolObject::from_ref(&*eyes), &side, ns_string!("akron"));

        let this = Page::alloc(mtm).set_ivars(PageState { id, may: Cell::new(false) });
        let view: Retained<Page> = msg_send![super(this), initWithFrame: CGRect::default(), configuration: &*conf];
        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*eyes)));
        view.setUIDelegate(Some(ProtocolObject::from_ref(&*eyes)));
        view.setAllowsLinkPreview(false);
        view.setAllowsMagnification(false);
        view.setAllowsBackForwardNavigationGestures(false);
        if view.respondsToSelector(sel!(setInspectable:)) {
            view.setInspectable(true);
        }
        for key in WATCHED {
            view.addObserver_forKeyPath_options_context(&eyes, &NSString::from_str(key), NSKeyValueObservingOptions::New, ptr::null_mut());
        }
        view
    };
    let frame = Frame::new(mtm);
    frame.setWantsLayer(true);
    if let Some(l) = frame.layer() {
        l.setMasksToBounds(true);
    }
    let grow = NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable;
    frame.setAutoresizingMask(grow);
    view.setAutoresizingMask(grow);
    frame.setHidden(true); // until the page has said where it stands
    frame.addSubview(&view);
    parent.addSubview_positioned_relativeTo(&frame, NSWindowOrderingMode::Above, Some(&main));
    let g = Guest {
        id, main, frame, view, eyes,
        placed: Cell::new(0), inner: Cell::new(CGRect::default()), stretched: Cell::new(false),
    };
    GUESTS.with(|l| l.borrow_mut().insert(id, Rc::new(g)));
    Ok(())
}

fn destroy(app: &AppHandle, id: u64) {
    give_back(id);
    let Some(g) = GUESTS.with(|l| l.borrow_mut().remove(&id)) else { return };
    let open: Vec<Waiting> = WAITING.with(|l| {
        let mut l = l.borrow_mut();
        let mine: Vec<u64> = l.iter().filter(|(_, (of, _))| *of == id).map(|(n, _)| *n).collect();
        mine.iter().filter_map(|n| l.remove(n)).map(|(_, w)| w).collect()
    });
    for w in open {
        w.settle(None);
    }
    // SAFETY: on the main thread; the observers were added in `add`.
    unsafe {
        for key in WATCHED {
            g.view.removeObserver_forKeyPath(&g.eyes, &NSString::from_str(key));
        }
        g.view.stopLoading();
        g.view.setNavigationDelegate(None);
        g.view.setUIDelegate(None);
        let ucc = g.view.configuration().userContentController();
        ucc.removeAllScriptMessageHandlers();
        ucc.removeAllUserScripts();
    }
    for n in g.eyes.ivars().saves.borrow().values() {
        if let Some(d) = DOWNLOADS.with(|l| l.borrow_mut().remove(n)) {
            // SAFETY: a download without its page ends; nothing is told any more.
            unsafe {
                d.setDelegate(None);
                d.cancel(None);
            }
        }
    }
    last_picture(app, id, g);
}

/// A page that is still drawing can have one more picture on its way, and WebKit reaches for what it has already put away when
/// the view is gone by then (host.rs, last_picture). So it is hidden, asked for a word, and let go when that has come; the
/// answer comes behind every picture. A page that hangs is let go after a second.
fn last_picture(app: &AppHandle, id: u64, g: Rc<Guest>) {
    let away = move |app: &AppHandle| {
        let _ = app.run_on_main_thread(move || {
            if let Some(g) = LAST.with(|l| l.borrow_mut().remove(&id)) {
                g.frame.removeFromSuperview();
            }
        });
    };
    g.frame.setHidden(true);
    let (said, late) = (app.clone(), app.clone());
    let done = RcBlock::new(move |_: *mut AnyObject, _: *mut NSError| away(&said));
    // SAFETY: on the main thread; the block stays alive until WebKit has called it.
    unsafe { g.view.evaluateJavaScript_completionHandler(ns_string!("1"), Some(&done)) };
    LAST.with(|l| l.borrow_mut().insert(id, g));
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(1));
        away(&late);
    });
}

/// Where the tag stands in the app's page, in its CSS pixels: `box` the whole tag, `clip` what of it is to be seen,
/// `holes` what stands over it, `vw` the width of the page (which gives the scale when the app itself is zoomed).
fn place(g: &Guest, a: &Value) {
    let no = a.get("no").and_then(Value::as_u64).unwrap_or(0);
    if no < g.placed.get() {
        return; // older than what is shown
    }
    g.placed.set(no);
    let clip = a.get("clip").cloned().unwrap_or(Value::Null);
    let vw = num(a, "vw");
    let scale = if vw > 0.0 { g.main.bounds().size.width / vw } else { 1.0 };
    let seen = rect(&clip, scale);
    if !a.get("shown").and_then(Value::as_bool).unwrap_or(false) || seen.size.width < 1.0 || seen.size.height < 1.0 {
        if !g.frame.isHidden() {
            give_back_if_first(g);
            g.frame.setHidden(true);
        }
        return;
    }
    let whole = rect(a.get("box").unwrap_or(&Value::Null), scale);
    // SAFETY: only used here, on the main thread.
    let up = unsafe { g.frame.superview() };
    let at = g.main.convertRect_toView(seen, up.as_deref());
    if g.frame.frame() != at {
        g.frame.setFrame(at);
    }
    let inner = CGRect::new(CGPoint::new(whole.origin.x - seen.origin.x, whole.origin.y - seen.origin.y), whole.size);
    g.inner.set(inner);
    if !g.stretched.get() && g.view.frame() != inner {
        g.view.setFrame(inner);
    }
    g.frame.ivars().through.set(a.get("through").and_then(Value::as_bool).unwrap_or(false));
    let holes = a.get("holes").and_then(Value::as_array).cloned().unwrap_or_default();
    g.frame.cut(
        holes
            .iter()
            .map(|h| {
                let mut r = rect(h, scale);
                r.origin.x -= seen.origin.x;
                r.origin.y -= seen.origin.y;
                (r, h.get(4).and_then(Value::as_f64).unwrap_or(0.0) * scale)
            })
            .filter(|(r, _)| r.size.width > 0.0 && r.size.height > 0.0)
            .collect(),
    );
    if g.frame.isHidden() {
        g.frame.setHidden(false);
    }
}

fn give_back_if_first(g: &Guest) {
    if let Some(w) = g.main.window() {
        if w.firstResponder().is_some_and(|r| is_in(&r, &g.view)) {
            w.makeFirstResponder(Some(&g.main));
        }
    }
}

/// Opens an address the back end has already checked. A file is opened with the folder it may read from.
fn load(g: &Guest, a: &Value) -> Result<Value, String> {
    let url = text(a, "url");
    let to = NSURL::URLWithString(&NSString::from_str(url)).ok_or("ERR_INVALID_URL")?;
    let iv = g.eyes.ivars();
    iv.no.set(a.get("no").and_then(Value::as_u64).unwrap_or(0));
    iv.own_page.set(false);
    iv.going.set(true);
    *iv.mine.borrow_mut() = None;
    *iv.expect.borrow_mut() = Some(address(Some(to.clone())));
    // SAFETY: plain calls, on the main thread.
    let n = unsafe {
        if url.to_ascii_lowercase().starts_with("file:") {
            let read = NSURL::fileURLWithPath(&NSString::from_str(text(a, "read")));
            g.view.loadFileURL_allowingReadAccessToURL(&to, &read)
        } else {
            g.view.loadRequest(&NSURLRequest::requestWithURL(&to))
        }
    };
    let ok = n.is_some();
    *iv.mine.borrow_mut() = n;
    if !ok {
        iv.going.set(false);
        return Err("ERR_INVALID_URL".into());
    }
    Ok(Value::Null)
}

/// A page of ours in place of one that did not load. It keeps the address, so that "reload" tries that again.
fn show(g: &Guest, a: &Value) -> Result<Value, String> {
    let to = NSURL::URLWithString(&NSString::from_str(text(a, "url"))).ok_or("ERR_INVALID_URL")?;
    let html = NSString::from_str(text(a, "html"));
    let iv = g.eyes.ivars();
    iv.going.set(false);
    *iv.at.borrow_mut() = address(Some(to.clone()));
    // SAFETY: plain calls, on the main thread; the newer one is asked for first.
    unsafe {
        if g.view.respondsToSelector(sel!(loadSimulatedRequest:responseHTMLString:)) {
            iv.own_page.set(true);
            g.view.loadSimulatedRequest_responseHTMLString(&NSURLRequest::requestWithURL(&to), &html);
        }
    }
    Ok(Value::Null)
}

/// Runs a script and tells its end as an event: a page's promise may never settle, and nobody should wait for it here.
fn eval(g: &Guest, a: &Value, mtm: MainThreadMarker) {
    let (id, n) = (g.id, a.get("n").and_then(Value::as_u64).unwrap_or(0));
    let done = RcBlock::new(move |v: *mut AnyObject, e: *mut NSError| {
        // SAFETY: WebKit gives an object or nothing for each, alive during this call.
        let out = unsafe {
            match e.as_ref() {
                Some(e) => {
                    let info = e.userInfo();
                    let said = info
                        .objectForKey(ns_string!("WKJavaScriptExceptionMessage"))
                        .and_then(|o| o.downcast_ref::<NSString>().map(|t| t.to_string()))
                        .unwrap_or_else(|| e.localizedDescription().to_string());
                    json!({ "n": n, "ok": false, "v": said, "code": e.code() })
                }
                None => json!({ "n": n, "ok": true, "v": v.as_ref().and_then(plain) }),
            }
        };
        tell(id, "eval", out);
    });
    let code = NSString::from_str(text(a, "code"));
    // SAFETY: the block stays alive until WebKit has called it; no arguments and no frame are given.
    unsafe {
        let world = if text(a, "world") == "side" { WKContentWorld::worldWithName(ns_string!("akron"), mtm) } else { WKContentWorld::pageWorld(mtm) };
        if a.get("raw").and_then(Value::as_bool).unwrap_or(false) {
            g.view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(&code, None, &world, Some(&done));
        } else {
            g.view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(&code, None, None, &world, Some(&done));
        }
    }
}

/// A script's value as JSON text, or nothing where JSON has no word for it.
fn plain(v: &AnyObject) -> Option<String> {
    let list = NSArray::from_slice(&[v]);
    // SAFETY: checked first; writing cannot fail then.
    unsafe {
        if !NSJSONSerialization::isValidJSONObject(&list) {
            return None;
        }
        let d = NSJSONSerialization::dataWithJSONObject_options_error(&list, NSJSONWritingOptions::empty()).ok()?;
        String::from_utf8(d.to_vec()).ok()
    }
}

/// What the page shows, as PNG or JPEG in base64. `rect` in its own CSS pixels.
fn picture(app: &AppHandle, id: u64, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel::<Result<Value, String>>();
    with(app, id, move |g, mtm| {
        let jpeg = text(&a, "as") == "jpeg";
        // SAFETY: made and used on the main thread; WebKit gives an object or nothing for each, alive during the call.
        unsafe {
            let conf = WKSnapshotConfiguration::new(mtm);
            let whole = g.view.bounds();
            let r = match a.get("rect") {
                Some(r) if r.is_array() => rect(r, g.view.pageZoom()),
                _ => whole,
            };
            if r.size.width < 1.0 || r.size.height < 1.0 {
                return Err("the page has no size (is the pane hidden?)".into());
            }
            conf.setRect(r);
            let scale = g.main.window().map(|w| w.backingScaleFactor()).unwrap_or(1.0);
            // A very tall page would not fit into one picture of the graphics card.
            let shrink = (16000.0 / (r.size.height * scale)).min(1.0);
            if shrink < 1.0 {
                conf.setSnapshotWidth(Some(&NSNumber::new_f64((r.size.width * shrink).floor().max(1.0))));
            }
            conf.setAfterScreenUpdates(a.get("fresh").and_then(Value::as_bool).unwrap_or(true) && !g.frame.isHidden());
            let done = RcBlock::new(move |img: *mut NSImage, e: *mut NSError| {
                let out = match (img.as_ref(), e.as_ref()) {
                    (Some(img), _) => encoded(img, jpeg).ok_or_else(|| "the picture could not be written".to_string()),
                    (None, Some(e)) => Err(e.localizedDescription().to_string()),
                    _ => Err("no picture".into()),
                };
                let _ = tx.send(out);
            });
            g.view.takeSnapshotWithConfiguration_completionHandler(Some(&conf), &done);
        }
        Ok(Value::Null)
    })?;
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "the page gave no picture in time".to_string())?
}

fn encoded(img: &NSImage, jpeg: bool) -> Option<Value> {
    // SAFETY: no rectangle, context or hints are given; the properties are of the kind the encoder reads.
    let (rep, data) = unsafe {
        let cg = img.CGImageForProposedRect_context_hints(ptr::null_mut(), None, None)?;
        let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &cg);
        let kind = if jpeg { NSBitmapImageFileType::JPEG } else { NSBitmapImageFileType::PNG };
        let data = rep.representationUsingType_properties(kind, &NSDictionary::new())?;
        (rep, data)
    };
    let b64 = data.base64EncodedStringWithOptions(objc2_foundation::NSDataBase64EncodingOptions::empty()).to_string();
    Some(json!({ "data": b64, "width": rep.pixelsWide(), "height": rep.pixelsHigh() }))
}

/// WebKit's inspector in a window of its own. Private, as in wry; without it nothing happens.
fn devtools(g: &Guest, a: &Value) -> Result<Value, String> {
    let open = a.get("open").and_then(Value::as_bool).unwrap_or(false);
    if open && crate::host::unseen() {
        return Err("no developer tools in an unseen run".into());
    }
    // SAFETY: each message is asked for first; both take nothing and give nothing.
    unsafe {
        if !g.view.respondsToSelector(sel!(_inspector)) {
            return Err("this macOS gives no developer tools".into());
        }
        let i: Option<Retained<NSObject>> = msg_send![&g.view, _inspector];
        if let Some(i) = i {
            if open && i.respondsToSelector(sel!(show)) {
                let _: () = msg_send![&i, show];
                if i.respondsToSelector(sel!(detach)) {
                    let _: () = msg_send![&i, detach];
                }
            } else if !open && i.respondsToSelector(sel!(close)) {
                let _: () = msg_send![&i, close];
            }
        }
    }
    Ok(Value::Null)
}

/// One cookie, given as a server would: the only way to one that scripts cannot read (HttpOnly).
fn cookie(app: &AppHandle, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    on_main(app, move |mtm| {
        let url = NSURL::URLWithString(&NSString::from_str(text(&a, "url"))).ok_or("no address")?;
        let head = NSMutableDictionary::<NSString, NSString>::new();
        head.insert(ns_string!("Set-Cookie"), &*NSString::from_str(text(&a, "header")));
        let list = NSHTTPCookie::cookiesWithResponseHeaderFields_forURL(&head, &url);
        let c = list.firstObject().ok_or("not a cookie")?;
        let done = RcBlock::new(move || {
            let _ = tx.send(());
        });
        // SAFETY: on the main thread; the block stays alive until WebKit has called it.
        unsafe { store(text(&a, "partition"), mtm).httpCookieStore().setCookie_completionHandler(&c, Some(&done)) };
        Ok(())
    })?;
    rx.recv_timeout(LONG).map_err(|_| "the cookie was not taken in time".to_string())?;
    Ok(Value::Null)
}

/// All cookies of a store, also those that no script can read.
fn cookies(app: &AppHandle, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    on_main(app, move |mtm| {
        let done = RcBlock::new(move |all: NonNull<NSArray<NSHTTPCookie>>| {
            // SAFETY: WebKit gives a list that lives as long as this call.
            let all = unsafe { all.as_ref() };
            let _ = tx.send(all.iter().map(|c| json!({
                "name": c.name().to_string(), "value": c.value().to_string(), "domain": c.domain().to_string(), "path": c.path().to_string(),
                "secure": c.isSecure(), "httpOnly": c.isHTTPOnly(), "sameSite": c.sameSitePolicy().map(|p| p.to_string().to_lowercase()),
                "expirationDate": c.expiresDate().filter(|_| !c.isSessionOnly()).map(|d| d.timeIntervalSince1970()),
            })).collect::<Vec<_>>());
        });
        // SAFETY: on the main thread; the block stays alive until WebKit has called it.
        unsafe { store(text(&a, "partition"), mtm).httpCookieStore().getAllCookies(&done) };
        Ok(())
    })?;
    Ok(Value::Array(rx.recv_timeout(LONG).map_err(|_| "the store did not answer".to_string())?))
}

/// Takes one cookie out: the one with this name, domain and path.
fn uncookie(app: &AppHandle, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    on_main(app, move |mtm| {
        // SAFETY: on the main thread.
        let jar = unsafe { store(text(&a, "partition"), mtm).httpCookieStore() };
        let from = jar.clone();
        let done = RcBlock::new(move |all: NonNull<NSArray<NSHTTPCookie>>| {
            // SAFETY: as above.
            let all = unsafe { all.as_ref() };
            let is = |s: Retained<NSString>, k: &str| s.to_string() == text(&a, k);
            let Some(c) = all.iter().find(|c| is(c.name(), "name") && is(c.domain(), "domain") && is(c.path(), "path")) else {
                let _ = tx.send(());
                return;
            };
            let tx = tx.clone();
            let gone = RcBlock::new(move || {
                let _ = tx.send(());
            });
            // SAFETY: WebKit calls this on the main thread.
            unsafe { jar.deleteCookie_completionHandler(&c, Some(&gone)) };
        });
        // SAFETY: on the main thread; the block stays alive until WebKit has called it.
        unsafe { from.getAllCookies(&done) };
        Ok(())
    })?;
    rx.recv_timeout(LONG).map_err(|_| "the store did not answer".to_string())?;
    Ok(Value::Null)
}

fn clear(app: &AppHandle, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    on_main(app, move |mtm| {
        let done = RcBlock::new(move || {
            let _ = tx.send(());
        });
        // SAFETY: names of the system's own; on the main thread.
        unsafe {
            let what = if text(&a, "what") == "cache" {
                NSSet::from_slice(&[WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache])
            } else {
                WKWebsiteDataStore::allWebsiteDataTypes(mtm)
            };
            store(text(&a, "partition"), mtm).removeDataOfTypes_modifiedSince_completionHandler(&what, &NSDate::distantPast(), &done);
        }
        Ok(())
    })?;
    rx.recv_timeout(LONG).map_err(|_| "the data was not cleared in time".to_string())?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_partition_has_a_store_of_its_own_that_stays_the_same() {
        let all = ["persist:autobot", "persist:autobot-isolated", "persist:akron-live-preview"].map(store_id);
        assert_eq!(all[0], store_id("persist:autobot"));
        assert!(all[0] != all[1] && all[1] != all[2] && all[0] != all[2]);
        assert!(all.iter().all(|i| i != &[0u8; 16]));
    }

    #[test]
    fn only_the_very_address_the_app_opens_is_expected() {
        assert!(same_address("http://127.0.0.1:9/", "http://127.0.0.1:9"));
        assert!(!same_address("http://127.0.0.1:9/a", "http://127.0.0.1:9/b"));
        assert!(!same_address("http://127.0.0.1:9/a", "file:///a"));
    }
}
