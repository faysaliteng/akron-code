//! macOS: AppKit's windows. Everything here runs on the main thread (window.rs sees to that).

use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::sync::mpsc::Sender;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{msg_send, sel};
use objc2_foundation::{MainThreadMarker, NSDate, NSSet, NSString};
use objc2_web_kit::{WKWebView, WKWebsiteDataStore, WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache};
#[cfg(feature = "drive")]
use objc2_foundation::{NSPoint, NSRect};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::{flag, level, number, parent, text};

type Obj = Retained<AnyObject>;

// NSWindowCollectionBehavior
const ALL_SPACES: usize = 1 << 0;
const TRANSIENT: usize = 1 << 3;
const FULL_SCREEN: usize = 1 << 7;
const BESIDE_FULL_SCREEN: usize = 1 << 8;

fn ns(w: &WebviewWindow) -> Result<Obj, String> {
    let p = w.ns_window().map_err(|e| e.to_string())?;
    // SAFETY: the pointer is this window's live NSWindow, and this is the main thread.
    unsafe { Retained::retain(p.cast::<AnyObject>()) }.ok_or_else(|| "the window is gone".into())
}
fn ns_app() -> Obj {
    // SAFETY: a class property that always gives the one application.
    unsafe { msg_send![AnyClass::get(c"NSApplication").expect("AppKit is there"), sharedApplication] }
}

/// Is the window outside every screen? AppKit brings one with a title bar back to x 0 when it is shown.
unsafe fn far_out(n: &AnyObject) -> bool {
    let r: objc2_foundation::NSRect = unsafe { msg_send![n, frame] };
    r.origin.x < -15000.0
}
/// Everything here that puts a window on the screen asks first. In an unseen run it goes far outside the screens, the
/// one way for that (src/unseen.rs), and `false` says that this was all.
unsafe fn door(n: &AnyObject) -> bool {
    if crate::host::unseen() {
        crate::unseen::order_far(n);
        return false;
    }
    true
}

pub fn look(w: &WebviewWindow, a: &Value) -> Result<Value, String> {
    let n = ns(w)?;
    // SAFETY: plain setters of NSWindow on the main thread.
    unsafe {
        if let Some(v) = number(a, "opacity") {
            if crate::host::unseen() && !far_out(&n) {
                return Err("an unseen run: this window is on a screen and stays transparent".into());
            }
            let _: () = msg_send![&*n, setAlphaValue: if crate::host::unseen() { crate::unseen::faint(v.clamp(0.0, 1.0)) } else { v.clamp(0.0, 1.0) }];
        }
        if a.get("level").is_some() {
            let _: () = msg_send![&*n, setLevel: level(text(a, "level")) + number(a, "relative").unwrap_or(0.0) as isize];
        }
        let was: usize = msg_send![&*n, collectionBehavior];
        let mut now = was;
        let mut put = |bits: usize, on: Option<bool>| match on {
            Some(true) => now |= bits,
            Some(false) => now &= !bits,
            None => {}
        };
        // Electron's "panel": over the full-screen windows of other apps and on every desktop; a click in it is no reason
        // for the app to come to the front.
        if let Some(on) = flag(a, "panel") {
            put(ALL_SPACES | BESIDE_FULL_SCREEN, Some(on));
            // Not public, so it is asked for first. It is the very mark that an NSPanel of that kind gets.
            if msg_send![&*n, respondsToSelector: sel!(_setPreventsActivation:)] {
                let _: () = msg_send![&*n, _setPreventsActivation: on];
            }
        }
        put(ALL_SPACES, flag(a, "allSpaces"));
        put(BESIDE_FULL_SCREEN, flag(a, "besideFullScreen"));
        put(TRANSIENT, flag(a, "hiddenInMissionControl"));
        if let Some(on) = flag(a, "fullScreenable") {
            put(FULL_SCREEN, Some(on));
            put(BESIDE_FULL_SCREEN, Some(!on));
        }
        if now != was {
            let _: () = msg_send![&*n, setCollectionBehavior: now];
        }
        if let Some(v) = flag(a, "movable") {
            let _: () = msg_send![&*n, setMovable: v];
        }
        if let Some(p) = parent(w, a) {
            let before: Option<Obj> = msg_send![&*n, parentWindow];
            if let Some(before) = before {
                let _: () = msg_send![&*before, removeChildWindow: &*n];
            }
            let seen: bool = msg_send![super(&*n, AnyClass::get(c"NSWindow").expect("AppKit is there")), isVisible]; // see `asks` in ops/page/mac.rs
            // AppKit shows a child at once; one that is still hidden is hung on when it is shown (areas/window.js).
            if let Some(p) = p.filter(|_| seen) {
                door(&n); // a child of a window far out stays beside it
                let _: () = msg_send![&*ns(&p)?, addChildWindow: &*n, ordered: 1isize];
            }
        }
        if flag(a, "raise") == Some(true) && door(&n) {
            let _: () = msg_send![&*n, orderWindow: 1isize, relativeTo: 0isize];
        }
    }
    Ok(Value::Null)
}

pub fn show_inactive(w: &WebviewWindow) -> Result<(), String> {
    let n = ns(w)?;
    // SAFETY: as above.
    unsafe {
        if door(&n) {
            let _: () = msg_send![&*n, orderFrontRegardless];
        }
    }
    Ok(())
}

/// Makes the page one that can be looked into, or shuts it again. The names are WebKit's own and not public, except the
/// second, which lets Safari look in as well.
#[cfg(any(debug_assertions, feature = "devtools"))]
pub fn tools(w: &WebviewWindow, on: bool) -> Result<(), String> {
    if on && crate::host::unseen() {
        return Err("an unseen run opens no developer tools: they may come in a window of their own".into());
    }
    w.with_webview(move |v| {
        // SAFETY: this window's live WKWebView, on the main thread.
        unsafe {
            let v = &*v.inner().cast::<AnyObject>();
            let c: Obj = msg_send![v, configuration];
            let p: Obj = msg_send![&*c, preferences];
            let yes: Obj = msg_send![AnyClass::get(c"NSNumber").expect("Foundation is there"), numberWithBool: on];
            let _: () = msg_send![&*p, setValue: &*yes, forKey: &*NSString::from_str("developerExtrasEnabled")];
            if msg_send![v, respondsToSelector: sel!(setInspectable:)] {
                let _: () = msg_send![v, setInspectable: on];
            }
        }
    })
    .map_err(|e| e.to_string())
}

pub fn attach(_: &WebviewWindow) {}

pub fn clear(w: &WebviewWindow, cache: bool, tx: Sender<Result<(), String>>) -> Result<(), String> {
    w.with_webview(move |p| {
        let done = RcBlock::new(move || {
            let _ = tx.send(Ok(()));
        });
        // SAFETY: this window's own live page on the main thread; the names are the system's.
        unsafe {
            let mtm = MainThreadMarker::new_unchecked();
            let v = &*p.inner().cast::<WKWebView>();
            let what = if cache { NSSet::from_slice(&[WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]) } else { WKWebsiteDataStore::allWebsiteDataTypes(mtm) };
            v.configuration().websiteDataStore().removeDataOfTypes_modifiedSince_completionHandler(&what, &NSDate::distantPast(), &done);
        }
    })
    .map_err(|e| e.to_string())
}

thread_local! {
    static STATE: Cell<(bool, bool)> = const { Cell::new((false, false)) };
}
/// Is this app the one in front, is it hidden? Electron answers both at once, so the Node side hears of every change.
pub fn begin(app: &AppHandle) {
    keys(app.clone());
    let center: Obj = unsafe { msg_send![AnyClass::get(c"NSNotificationCenter").expect("Foundation is there"), defaultCenter] };
    for name in ["DidBecomeActive", "DidResignActive", "DidHide", "DidUnhide"] {
        let told = RcBlock::new(move |_: NonNull<AnyObject>| {
            let before = STATE.get();
            let now = match name {
                "DidBecomeActive" => (true, before.1),
                "DidResignActive" => (false, before.1),
                "DidHide" => (before.0, true),
                _ => (before.0, false),
            };
            STATE.set(now);
            if now != before {
                crate::ops::event("window", "app", json!({ "active": now.0, "hidden": now.1 }));
            }
        });
        let name = NSString::from_str(&format!("NSApplication{name}Notification"));
        let none = std::ptr::null::<AnyObject>();
        // SAFETY: the center keeps the block for as long as the app runs; the notes come on the main thread.
        let _: Obj = unsafe { msg_send![&*center, addObserverForName: &*name, object: none, queue: none, usingBlock: &*told] };
    }
}

const F12: u16 = 111;
thread_local! {
    /// Keys that wait for the back end's word, the oldest first.
    static WAITING: RefCell<Vec<(u64, Obj)>> = const { RefCell::new(Vec::new()) };
    static PASSING: Cell<bool> = const { Cell::new(false) };
}
/// The keys that open developer tools (F12; Command or Control with Shift or Option and I) wait until the back end has
/// said whether they count: Electron's `before-input-event` with `preventDefault()`. Neither the page nor the menu gets
/// one that does not. Every other key goes its way at once; the back end only hears of those (areas/page.js).
fn keys(app: AppHandle) {
    let next = Cell::new(1u64);
    let held = RcBlock::new(move |event: *mut AnyObject| -> *mut AnyObject {
        // SAFETY: AppKit gives the event that it is about to hand out, on the main thread.
        let Some(e) = (unsafe { event.as_ref() }).filter(|_| !PASSING.get()) else { return event };
        let (code, flags, letters): (u16, usize, Option<Retained<NSString>>) = unsafe { (msg_send![e, keyCode], msg_send![e, modifierFlags], msg_send![e, charactersIgnoringModifiers]) };
        let (shift, control, alt, meta) = (flags & 1 << 17 != 0, flags & 1 << 18 != 0, flags & 1 << 19 != 0, flags & 1 << 20 != 0);
        let key = letters.map(|l| l.to_string()).unwrap_or_default();
        if code != F12 && !((control || meta) && (shift || alt) && key.eq_ignore_ascii_case("i")) {
            return event;
        }
        let window: Option<Obj> = unsafe { msg_send![e, window] };
        let Some(window) = window else { return event };
        let own = |w: &WebviewWindow| w.ns_window().is_ok_and(|p| p.cast::<AnyObject>().cast_const() == Retained::as_ptr(&window));
        let Some(label) = app.webview_windows().into_iter().find(|(_, w)| own(w)).map(|(l, _)| l) else { return event };
        let id = next.replace(next.get() + 1);
        WAITING.with_borrow_mut(|w| w.push((id, unsafe { Retained::retain(event) }.expect("it is there"))));
        let again: bool = unsafe { msg_send![e, isARepeat] };
        let input = json!({ "type": "keyDown", "key": if code == F12 { "F12" } else { &key }, "code": if code == F12 { "F12" } else { "KeyI" }, "shift": shift, "control": control, "alt": alt, "meta": meta, "isAutoRepeat": again });
        crate::ops::event("window", "key", json!({ "id": id, "label": label, "input": input }));
        std::ptr::null_mut()
    });
    // SAFETY: the monitor lives as long as the app; what it gives back would only be needed to stop it.
    let monitor: Option<Obj> = unsafe { msg_send![AnyClass::get(c"NSEvent").expect("AppKit is there"), addLocalMonitorForEventsMatchingMask: 1u64 << 10, handler: &*held] };
    std::mem::forget(monitor);
}
/// The back end's word on a key that waits: it goes on as if nothing had been, or it was never pressed.
pub fn key(id: u64, pass: bool) {
    let event = WAITING.with_borrow_mut(|w| w.iter().position(|(n, _)| *n == id).map(|i| w.remove(i).1));
    if let Some(e) = event.filter(|_| pass) {
        PASSING.set(true);
        // SAFETY: an event that AppKit made and that nobody has had yet.
        let _: () = unsafe { msg_send![&*ns_app(), sendEvent: &*e] };
        PASSING.set(false);
    }
}

pub fn own_state() -> Value {
    let app = ns_app();
    // SAFETY: plain questions to the application and its bundle.
    let (active, hidden): (bool, bool) = unsafe { (msg_send![&*app, isActive], msg_send![&*app, isHidden]) };
    STATE.set((active, hidden));
    let id: Option<Retained<NSString>> = unsafe {
        let b: Obj = msg_send![AnyClass::get(c"NSBundle").expect("Foundation is there"), mainBundle];
        msg_send![&*b, bundleIdentifier]
    };
    json!({ "active": active, "hidden": hidden, "bundle": id.map(|s| s.to_string()) })
}

/// What the window itself says, for the check of a running app (scripts/tauri/window-proof.js).
#[cfg(feature = "drive")]
pub fn test(w: &WebviewWindow, a: &Value) -> Result<Value, String> {
    let n = ns(w)?;
    // SAFETY: plain questions, and a click that goes to this window alone, the way the system would bring it.
    unsafe {
        if let (Some(x), Some(y)) = (number(a, "x"), number(a, "y")) {
            let frame: NSRect = msg_send![&*n, frame];
            let number: isize = msg_send![&*n, windowNumber];
            let none = std::ptr::null::<AnyObject>();
            for kind in [1usize, 2] {
                let e: Obj = msg_send![AnyClass::get(c"NSEvent").expect("AppKit is there"), mouseEventWithType: kind, location: NSPoint::new(x, frame.size.height - y), modifierFlags: 0usize, timestamp: 0.0f64, windowNumber: number, context: none, eventNumber: 0isize, clickCount: 1isize, pressure: 1.0f32];
                let _: () = msg_send![&*n, sendEvent: &*e];
            }
        }
        if let Some(code) = number(a, "code") {
            let letters = NSString::from_str(text(a, "key"));
            let view: Obj = msg_send![&*n, contentView];
            let _: bool = msg_send![&*n, makeFirstResponder: &*page(&view).unwrap_or(view)];
            let number: isize = msg_send![&*n, windowNumber];
            let e: Obj = msg_send![AnyClass::get(c"NSEvent").expect("AppKit is there"), keyEventWithType: 10usize, location: NSPoint::new(0.0, 0.0), modifierFlags: super::number(a, "flags").unwrap_or(0.0) as usize, timestamp: 0.0f64, windowNumber: number, context: std::ptr::null::<AnyObject>(), characters: &*letters, charactersIgnoringModifiers: &*letters, isARepeat: false, keyCode: code as u16];
            let _: () = msg_send![&*ns_app(), sendEvent: &*e];
        }
        let (alpha, lvl, spaces): (f64, isize, usize) = (msg_send![&*n, alphaValue], msg_send![&*n, level], msg_send![&*n, collectionBehavior]);
        let alpha = if crate::host::unseen() { crate::unseen::asked(alpha) } else { alpha };
        let (key, main, passes): (bool, bool, bool) = (msg_send![&*n, canBecomeKeyWindow], msg_send![&*n, isKeyWindow], msg_send![&*n, ignoresMouseEvents]);
        let (shown, movable, sharing, id): (bool, bool, usize, isize) = (msg_send![&*n, isVisible], msg_send![&*n, isMovable], msg_send![&*n, sharingType], msg_send![&*n, windowNumber]);
        let up: Option<Obj> = msg_send![&*n, parentWindow];
        let up: Option<isize> = up.map(|p| msg_send![&*p, windowNumber]);
        let quiet: bool = msg_send![&*n, respondsToSelector: sel!(_preventsActivation)] && msg_send![&*n, _preventsActivation];
        let app = own_state();
        let view: Obj = msg_send![&*n, contentView];
        let open_to: Option<bool> = page(&view).filter(|v| msg_send![&**v, respondsToSelector: sel!(isInspectable)]).map(|v| msg_send![&*v, isInspectable]);
        Ok(json!({
            "inspectable": open_to,
            "id": id, "alpha": alpha, "level": lvl, "allSpaces": spaces & ALL_SPACES != 0, "transient": spaces & TRANSIENT != 0,
            "fullScreen": spaces & FULL_SCREEN != 0, "besideFullScreen": spaces & BESIDE_FULL_SCREEN != 0, "canBeKey": key, "isKey": main,
            "passes": passes, "shown": shown, "movable": movable, "sharing": sharing, "parent": up, "quiet": quiet, "app": app,
            "others": w.webview_windows().len(),
        }))
    }
}

#[cfg(feature = "drive")]
unsafe fn page(v: &AnyObject) -> Option<Obj> {
    if unsafe { msg_send![v, isKindOfClass: AnyClass::get(c"WKWebView")?] } {
        return unsafe { Retained::retain(std::ptr::from_ref(v).cast_mut()) };
    }
    let all: Retained<objc2_foundation::NSArray<AnyObject>> = unsafe { msg_send![v, subviews] };
    all.iter().find_map(|s| unsafe { page(&s) })
}
