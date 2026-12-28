//! macOS: windows that nobody may see, and the guard of test runs.
//!
//! AppKit pushes a window with a title bar back to where it can be seen as soon as it is shown: one that was moved to
//! x -30000 stands at x 0, in front of the person at the computer. So a window's class learns here to leave a window
//! alone that stands far out, and the window stays transparent until it really does. The guard asks the window server
//! the whole time whether anything of a test run can be seen, and ends the run if so.

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{class, ffi, msg_send, sel};
use objc2_foundation::{NSPoint, NSRect};

pub const FAR: f64 = -30000.0;
/// How solid a window outside the screens is: one part in a hundred. macOS once brought a small window back to the edge of
/// the screen while it faded one (27 Dec 2026), and place alone is no promise. At nothing at all WebKit would draw no page.
const FAINT: f64 = 0.01;
/// The app's own value for how solid a window is, as an unseen run sets it, and back.
pub fn faint(asked: f64) -> f64 {
    asked * FAINT
}
pub fn asked(is: f64) -> f64 {
    (is / FAINT * 1000.0).round() / 1000.0
}

/// A window that was just made and was never shown: transparent, without the mouse, and AppKit leaves it where it is put.
///
/// # Safety
/// `w` is a live NSWindow, and this is the main thread.
pub unsafe fn made(w: &AnyObject) {
    unsafe extern "C-unwind" fn constrain(this: &AnyObject, _: Sel, r: NSRect, screen: *mut AnyObject) -> NSRect {
        if r.origin.x < FAR / 2.0 {
            return r;
        }
        msg_send![super(this, class!(NSWindow)), constrainFrameRect: r, toScreen: screen]
    }
    let f = std::mem::transmute::<unsafe extern "C-unwind" fn(&AnyObject, Sel, NSRect, *mut AnyObject) -> NSRect, Imp>(constrain);
    let types = c"{CGRect={CGPoint=dd}{CGSize=dd}}@:{CGRect={CGPoint=dd}{CGSize=dd}}@";
    // The class of the window library's own windows; NSWindow itself has the method already, and then nothing is added.
    ffi::class_addMethod(std::ptr::from_ref(w.class()).cast_mut(), sel!(constrainFrameRect:toScreen:), f, types.as_ptr());
    let _: () = msg_send![w, setAnimationBehavior: 2isize]; // NSWindowAnimationBehaviorNone: no fading in and out
    let _: () = msg_send![w, setAlphaValue: 0.0f64];
    let _: () = msg_send![w, setIgnoresMouseEvents: true];
}

/// The windows that the app lets the mouse through, by the place of their NSWindow. A window far outside gets back what the
/// app asked for. The app's calls come on other threads than the one that shows windows.
static THROUGH: std::sync::Mutex<std::collections::BTreeSet<usize>> = std::sync::Mutex::new(std::collections::BTreeSet::new());
/// The app lets the mouse through this window, or no longer. Only the place is looked at, never the window.
pub fn through(w: *mut std::ffi::c_void, on: bool) {
    let mut t = THROUGH.lock().unwrap();
    if on { t.insert(w as usize) } else { t.remove(&(w as usize)) };
}

/// WebKit draws no animation frames for a page it takes for covered, and one outside the screens counts as that.
///
/// # Safety
/// `view` is a live WKWebView, and this is the main thread.
pub unsafe fn drawn(view: &AnyObject) {
    // Not public, so it is asked for first.
    if msg_send![view, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)] {
        let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: false];
    }
}

/// Shows a window outside every screen, without the keyboard. `false`: AppKit did not leave it there; it stays transparent.
///
/// # Safety
/// As for `made`.
pub unsafe fn order_far(w: &AnyObject) -> bool {
    made(w);
    let clear = if cfg!(feature = "drive") { std::env::var(CLEAR).ok() } else { None };
    let x = if clear.as_deref() == Some("near") { 100.0 } else { FAR };
    let _: () = msg_send![w, setFrameOrigin: NSPoint::new(x, 100.0)];
    let _: () = msg_send![w, orderFrontRegardless];
    let at: NSRect = msg_send![w, frame];
    let far = at.origin.x < FAR / 2.0;
    if !far {
        eprintln!("[unseen] macOS did not leave a window outside the screens; it stays transparent");
    } else if clear.is_none() {
        let _: () = msg_send![w, setAlphaValue: faint(1.0)];
        let on = THROUGH.lock().unwrap().contains(&(std::ptr::from_ref(w) as usize));
        let _: () = msg_send![w, setIgnoresMouseEvents: on]; // no mouse gets there; what the app asked for can be seen again
    }
    far
}

/// A run in which every window stays transparent, and in which the guard counts transparent ones too: the trial of all
/// this shows nothing even if it fails. With the value "near" the window is put on the screen on purpose, transparent and
/// deaf to the mouse: then the guard has to end the run (scripts/tauri/unseen-proof.js).
const CLEAR: &str = "AKRON_UNSEEN_CLEAR";

#[cfg(feature = "drive")]
pub mod guard {
    use super::*;
    use std::ffi::c_void;
    use std::time::Duration;

    /// The exit code of a run that was ended because it could be seen.
    pub const SEEN: i32 = 86;
    const EVERY: Duration = Duration::from_millis(60);

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(which: u32, below: u32) -> *mut AnyObject;
        fn CGGetActiveDisplayList(max: u32, all: *mut u32, n: *mut u32) -> i32;
        fn CGDisplayBounds(d: u32) -> NSRect;
    }
    extern "C" {
        fn proc_pidinfo(pid: i32, what: i32, arg: u64, to: *mut c_void, size: i32) -> i32;
        fn dlsym(from: *mut c_void, name: *const std::ffi::c_char) -> *mut c_void;
        fn kill(pid: i32, signal: i32) -> i32;
        fn _exit(code: i32) -> !;
    }

    #[derive(Debug, Clone, PartialEq)]
    pub struct Seen {
        pub pid: i32,
        pub owner: String,
        /// x, y, width, height
        pub at: [f64; 4],
        pub layer: f64,
        pub alpha: f64,
    }

    /// From the start of the program to its end, in every test build that shall not be seen.
    pub fn start() {
        let clear = std::env::var_os(CLEAR).is_some();
        std::thread::spawn(move || {
            // macOS now and then sets a small window back onto the screen for a moment. Faint as it is nobody can see it, so
            // it has five looks to be gone again; anything more solid ends the run at once.
            let mut faintly = 0;
            loop {
            let seen = look(clear);
            faintly = if seen.as_ref().is_some_and(|w| !clear && w.alpha <= FAINT + 0.001) { faintly + 1 } else { 0 };
            if let Some(w) = seen.filter(|_| faintly == 0 || faintly > 5) {
                eprintln!("[unseen] this test run can be seen, so it ends: {w:?}");
                let own = std::process::id() as i32;
                // SAFETY: a process that this program started, and this program itself.
                unsafe {
                    if w.pid != own && comes_from(w.pid, own) {
                        kill(w.pid, 15);
                    }
                    _exit(SEEN);
                }
            }
            std::thread::sleep(EVERY);
            }
        });
    }

    /// The first window of this program, or of a process it started, that is drawn on a screen. `clear`: also a
    /// transparent one.
    pub fn look(clear: bool) -> Option<Seen> {
        // SAFETY: asks the window server, which any thread may; everything is released with the pool.
        objc2::rc::autoreleasepool(|_| unsafe {
            let (mut ids, mut n) = ([0u32; 16], 0u32);
            CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut n);
            let screens: Vec<NSRect> = ids[..n as usize].iter().map(|d| CGDisplayBounds(*d)).collect();
            let all = Retained::from_raw(CGWindowListCopyWindowInfo(1, 0))?; // those on the screens, of every program
            let count: usize = msg_send![&*all, count];
            let own = std::process::id() as i32;
            (0..count).find_map(|i| {
                let w: Retained<AnyObject> = msg_send![&*all, objectAtIndex: i];
                let alpha = number(&w, c"kCGWindowAlpha");
                let b = value(&w, c"kCGWindowBounds")?;
                let at = [number(&b, c"X"), number(&b, c"Y"), number(&b, c"Width"), number(&b, c"Height")];
                let on = screens.iter().any(|s| at[0] < s.origin.x + s.size.width && at[1] < s.origin.y + s.size.height && at[0] + at[2] > s.origin.x && at[1] + at[3] > s.origin.y);
                if !on || !(clear || alpha > 0.0) {
                    return None;
                }
                let pid = number(&w, c"kCGWindowOwnerPID") as i32;
                if pid != own && !comes_from(pid, own) && !answers_to(pid, own) {
                    return None;
                }
                let owner = value(&w, c"kCGWindowOwnerName").map(|o| text(&o)).unwrap_or_default();
                Some(Seen { pid, owner, at, layer: number(&w, c"kCGWindowLayer"), alpha })
            })
        })
    }

    unsafe fn value(o: &AnyObject, key: &std::ffi::CStr) -> Option<Retained<AnyObject>> {
        let k: Retained<AnyObject> = msg_send![class!(NSString), stringWithUTF8String: key.as_ptr()];
        msg_send![o, objectForKey: &*k]
    }
    unsafe fn number(o: &AnyObject, key: &std::ffi::CStr) -> f64 {
        value(o, key).map_or(0.0, |v| msg_send![&*v, doubleValue])
    }
    unsafe fn text(o: &AnyObject) -> String {
        let p: *const std::ffi::c_char = msg_send![o, UTF8String];
        if p.is_null() { String::new() } else { std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned() }
    }

    /// Was `pid` started by `own`, or by something that it started?
    pub fn comes_from(pid: i32, own: i32) -> bool {
        let mut p = pid;
        for _ in 0..32 {
            p = parent(p);
            if p == own {
                return true;
            }
            if p <= 1 {
                return false;
            }
        }
        false
    }
    fn parent(pid: i32) -> i32 {
        let mut b = [0u32; 16]; // proc_bsdshortinfo: pid, parent, group, status …
        // SAFETY: the call writes at most the size it is given.
        let n = unsafe { proc_pidinfo(pid, 13, 0, b.as_mut_ptr().cast(), 64) };
        if n == 64 { b[1] as i32 } else { 0 }
    }
    /// The system starts the processes of web views and of the windows for files itself, but knows for whom.
    pub fn answers_to(pid: i32, own: i32) -> bool {
        // SAFETY: looked up by name, since no header has it; it takes a process number and gives one.
        unsafe {
            let f = dlsym(-2isize as *mut c_void, c"responsibility_get_pid_responsible_for_pid".as_ptr());
            if f.is_null() {
                return false;
            }
            std::mem::transmute::<*mut c_void, extern "C" fn(i32) -> i32>(f)(pid) == own
        }
    }
}
