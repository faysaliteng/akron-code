//! Windows. Written after Microsoft's documentation and type-checked; GitHub's machine is the first that runs it.
//! Everything here runs on the main thread, which owns the windows (window.rs sees to that).

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::sync::mpsc::Sender;

use serde_json::{json, Value};
use tauri::{AppHandle, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{ClearBrowsingDataCompletedHandler, ProcessFailedEventHandler};
use windows::core::Interface;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_OR};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::*;

use super::{flag, number, parent};

const OURS: usize = 0x616b77; // the number of our ear among those that hang on a window

fn hwnd(w: &WebviewWindow) -> Result<HWND, String> {
    w.hwnd().map_err(|e| e.to_string())
}
fn said(e: windows::core::Error) -> String {
    e.message()
}

pub fn look(w: &WebviewWindow, a: &Value) -> Result<Value, String> {
    let h = hwnd(w)?;
    if let Some(v) = number(a, "opacity") {
        opacity(h, (v.clamp(0.0, 1.0) * 255.0).round() as u8)?;
    }
    if let Some(rects) = a.get("shape").and_then(Value::as_array) {
        shape(h, rects, w.scale_factor().unwrap_or(1.0))?;
    }
    if let Some(p) = parent(w, a) {
        let owner = p.map(|p| hwnd(&p)).transpose()?.unwrap_or_default();
        // SAFETY: both are windows of this thread. An owned window stays above its owner and goes with it.
        unsafe { SetWindowLongPtrW(h, GWLP_HWNDPARENT, owner.0 as isize) };
    }
    if flag(a, "raise") == Some(true) {
        // SAFETY: only the order changes, the keyboard stays where it is.
        unsafe { SetWindowPos(h, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) }.map_err(said)?;
    }
    Ok(Value::Null)
}

fn opacity(h: HWND, alpha: u8) -> Result<(), String> {
    // SAFETY: `h` is a window of this thread. The ear remembers that the window is a layered one (see `ear`).
    unsafe {
        let _ = SetWindowSubclass(h, Some(ear), OURS, 1);
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE);
        if ex & WS_EX_LAYERED.0 as isize == 0 {
            SetWindowLongPtrW(h, GWL_EXSTYLE, ex | WS_EX_LAYERED.0 as isize);
        }
        SetLayeredWindowAttributes(h, COLORREF(0), alpha, LWA_ALPHA).map_err(said)
    }
}

/// The parts of the window that there are, `[x, y, width, height]` in scaled pixels from its outer corner. None: all of it.
fn shape(h: HWND, rects: &[Value], scale: f64) -> Result<(), String> {
    // SAFETY: regions of our own; the system takes the one that a window gets, the others are given back.
    unsafe {
        if rects.is_empty() {
            SetWindowRgn(h, None, true);
            return Ok(());
        }
        let all = CreateRectRgn(0, 0, 0, 0);
        for r in rects {
            let at = |i: usize| r.get(i).and_then(Value::as_f64).unwrap_or(0.0);
            let (x, y) = (at(0), at(1));
            // Both edges are scaled, not the width: neighbours then meet without a line between them.
            let edge = |v: f64| (v * scale).round() as i32;
            let one = CreateRectRgn(edge(x), edge(y), edge(x + at(2)), edge(y + at(3)));
            CombineRgn(Some(all), Some(all), Some(one), RGN_OR);
            let _ = DeleteObject(one.into());
        }
        if SetWindowRgn(h, Some(all), true) == 0 {
            let _ = DeleteObject(all.into());
            return Err("the window did not take its shape".into());
        }
    }
    Ok(())
}

thread_local! {
    /// While this is set, no window of ours takes the keyboard by being shown.
    static QUIET: Cell<bool> = const { Cell::new(false) };
}
pub fn show_inactive(w: &WebviewWindow) -> Result<(), String> {
    let h = hwnd(w)?;
    // SAFETY: questions about, and the showing of, a window of this thread.
    let (small, zoomed_before) = unsafe {
        let mut p = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
        let known = GetWindowPlacement(h, &mut p).is_ok();
        (IsIconic(h).as_bool(), known && p.flags.contains(WPF_RESTORETOMAXIMIZED))
    };
    // SAFETY: as above. Shown like this first, the window has nothing left to take the keyboard for when the library shows it.
    let front = unsafe {
        let front = GetForegroundWindow();
        if !small || !zoomed_before {
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
        }
        front
    };
    // Through the window library, which keeps its own account of what is shown and would hide the window again otherwise.
    QUIET.set(true);
    let done = if small { w.unminimize() } else { w.show() };
    QUIET.set(false);
    // SAFETY: as above. Whoever had the keyboard keeps it, whatever took it on the way.
    unsafe {
        if !front.is_invalid() && front != h && GetForegroundWindow() == h {
            eprintln!("[window] {} came to the front by being shown; the keyboard goes back", w.label());
            let _ = SetForegroundWindow(front);
        }
    }
    done.map_err(|e| e.to_string())
}

thread_local! {
    /// Which of the app's windows a handle is.
    static LABELS: RefCell<HashMap<isize, String>> = RefCell::default();
}
/// Nothing to do: what is shut off in the web view is only the user's own way to the tools, not ours (`AreDevToolsEnabled`).
#[cfg(any(debug_assertions, feature = "devtools"))]
pub fn tools(_: &WebviewWindow, _: bool) -> Result<(), String> {
    Ok(())
}

pub fn attach(w: &WebviewWindow) {
    if let Ok(h) = w.hwnd() {
        LABELS.with_borrow_mut(|l| l.insert(h.0 as isize, w.label().to_string()));
        // SAFETY: a window of this thread; the ear takes itself off when the window ends.
        let _ = unsafe { SetWindowSubclass(h, Some(ear), OURS, 0) };
    }
    let label = w.label().to_string();
    let heard = w.with_webview(move |p| {
        // SAFETY: this window's own live objects on the main thread.
        if let Err(e) = unsafe { crashes(label.clone(), &p.controller()) } {
            eprintln!("[window] {label}: {}", e.message());
        }
    });
    if let Err(e) = heard {
        eprintln!("[window] {e}");
    }
}
/// WebView2's processes: the page's own (it stays white, the back end loads it again), the one that draws, the others.
unsafe fn crashes(label: String, c: &ICoreWebView2Controller) -> windows::core::Result<()> {
    let mut t = 0i64;
    let said = ProcessFailedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        args.ProcessFailedKind(&mut kind)?;
        let (mut why, mut code) = (COREWEBVIEW2_PROCESS_FAILED_REASON_UNEXPECTED, 0i32);
        if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
            more.Reason(&mut why)?;
            more.ExitCode(&mut code)?;
        }
        let what = match kind {
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "page",
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => "still",
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "Browser",
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => "GPU",
            _ => "Utility",
        };
        // Electron's words for the reasons.
        let why = match why {
            COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED => "crashed",
            COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED => "launch-failed",
            COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY => "oom",
            COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED | COREWEBVIEW2_PROCESS_FAILED_REASON_PROFILE_DELETED => "killed",
            _ => "abnormal-exit",
        };
        crate::ops::event("window", "ended", json!({ "label": label, "what": what, "reason": why, "code": code }));
        Ok(())
    }));
    // SAFETY: the page is there; it keeps the handler for as long as it lives.
    unsafe { c.CoreWebView2()?.add_ProcessFailed(&said, &mut t) }
}

pub fn clear(w: &WebviewWindow, cache: bool, tx: Sender<Result<(), String>>) -> Result<(), String> {
    w.with_webview(move |p| {
        let done = tx.clone();
        // SAFETY: this window's own live objects on the main thread.
        let asked = unsafe {
            (|| {
                let profile: ICoreWebView2Profile2 = p.controller().CoreWebView2()?.cast::<ICoreWebView2_13>()?.Profile()?.cast()?;
                let h = ClearBrowsingDataCompletedHandler::create(Box::new(move |r| {
                    let _ = done.send(r.map_err(said));
                    Ok(())
                }));
                if cache { profile.ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, &h) } else { profile.ClearBrowsingDataAll(&h) }
            })()
        };
        if let Err(e) = asked {
            let _ = tx.send(Err(said(e)));
        }
    })
    .map_err(|e| e.to_string())
}
/// Hears what Windows says to a window before the window library does. `layered`: it was made see-through once.
unsafe extern "system" fn ear(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM, id: usize, layered: usize) -> LRESULT {
    match msg {
        // The window library writes all of a window's styles anew when one changes and knows nothing of this one.
        WM_STYLECHANGING if layered != 0 && wp.0 as i32 == GWL_EXSTYLE.0 => {
            let s = unsafe { &mut *(lp.0 as *mut STYLESTRUCT) };
            s.styleNew |= WS_EX_LAYERED.0;
        }
        WM_WINDOWPOSCHANGING if QUIET.get() => {
            let p = unsafe { &mut *(lp.0 as *mut WINDOWPOS) };
            p.flags |= SWP_NOACTIVATE;
        }
        WM_QUERYENDSESSION => LABELS.with_borrow(|l| l.get(&(h.0 as isize)).into_iter().for_each(|l| super::session(l, false))),
        WM_ENDSESSION if wp.0 != 0 => LABELS.with_borrow(|l| l.get(&(h.0 as isize)).into_iter().for_each(|l| super::session(l, true))),
        WM_NCDESTROY => {
            LABELS.with_borrow_mut(|l| l.remove(&(h.0 as isize)));
            let _ = unsafe { RemoveWindowSubclass(h, Some(ear), id) };
        }
        _ => {}
    }
    unsafe { DefSubclassProc(h, msg, wp, lp) }
}

/// Lets the ear alone hear that the session ends.
#[cfg(feature = "drive")]
unsafe fn ear_only(h: HWND) {
    LABELS.with_borrow(|l| l.get(&(h.0 as isize)).into_iter().for_each(|l| {
        super::session(l, false);
        super::session(l, true);
    }));
}

pub fn begin(_: &AppHandle) {}
/// No key opens developer tools here in a finished build (they are not in it), so none has to wait.
pub fn key(_: u64, _: bool) {}
/// Being in front and being hidden as a whole are things of macOS; a program has no name of that kind here.
pub fn own_state() -> Value {
    json!({ "active": false, "hidden": false, "bundle": null })
}

/// What Windows itself says about the window, for the check of a running app (scripts/tauri/window-proof.js).
#[cfg(feature = "drive")]
pub fn test(w: &WebviewWindow, a: &Value) -> Result<Value, String> {
    let h = hwnd(w)?;
    if flag(a, "sessionEnds") == Some(true) {
        // SAFETY: only our ear hears it; the window library would end the program.
        unsafe { ear_only(h) };
    }
    // SAFETY: plain questions about a window of this thread.
    unsafe {
        let (ex, mut alpha, mut guard) = (GetWindowLongPtrW(h, GWL_EXSTYLE) as u32, 255u8, 0u32);
        let _ = GetLayeredWindowAttributes(h, None, Some(&mut alpha), None);
        let _ = GetWindowDisplayAffinity(h, &mut guard);
        let r = CreateRectRgn(0, 0, 0, 0);
        let shaped = windows::Win32::Graphics::Gdi::GetWindowRgn(h, r).0 > 1;
        let hole = |x: i32, y: i32| shaped && !windows::Win32::Graphics::Gdi::PtInRegion(r, x, y).as_bool();
        let holes = json!([hole(5, 5), hole(100, 100)]);
        let _ = DeleteObject(r.into());
        Ok(json!({
            "id": h.0 as isize, "alpha": f64::from(alpha) / 255.0, "layered": ex & WS_EX_LAYERED.0 != 0, "passes": ex & WS_EX_TRANSPARENT.0 != 0,
            "top": ex & WS_EX_TOPMOST.0 != 0, "quiet": ex & WS_EX_NOACTIVATE.0 != 0, "guard": guard, "shaped": shaped, "holes": holes,
            "shown": IsWindowVisible(h).as_bool(), "small": IsIconic(h).as_bool(), "front": GetForegroundWindow() == h,
            "caption": GetWindowLongPtrW(h, GWL_STYLE) as u32 & WS_CAPTION.0 == WS_CAPTION.0, "menu": !GetMenu(h).is_invalid(),
            "parent": GetWindow(h, GW_OWNER).map(|p| p.0 as isize).unwrap_or(0),
        }))
    }
}
