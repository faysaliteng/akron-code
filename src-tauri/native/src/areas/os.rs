//! What Electron answers synchronously about the computer and what needs no window: how long nobody touched it, and which
//! permissions the app has. The system asks about the app that started this process, so the answer is Akron Code's.
//! Node side: electron/native/os.js.

use serde_json::json;

use crate::call::{In, Op, Out, Reply};

pub const OPS: &[Op] = &[("idle", idle), ("accessibility", accessibility), ("screen", screen)];

/// Seconds since the last key, click or movement; an error where the system does not say.
fn idle(_: &In, _: &Out) -> Reply {
    system::idle().map(|s| json!({ "seconds": s }).into())
}

/// May the app control other apps? `ask` shows the system's own question (macOS).
fn accessibility(i: &In, _: &Out) -> Reply {
    system::accessibility(i.flag("ask")).map(|v| json!({ "trusted": v }).into())
}

/// May the app see the screen? Asks nobody.
fn screen(_: &In, _: &Out) -> Reply {
    system::screen().map(|v| json!({ "granted": v }).into())
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
        static kAXTrustedCheckOptionPrompt: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDictionaryCreate(a: *const c_void, keys: *const *const c_void, values: *const *const c_void, n: isize, kc: *const c_void, vc: *const c_void) -> *const c_void;
        fn CFRelease(o: *const c_void);
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
    }

    const SESSION: i32 = 0; // kCGEventSourceStateCombinedSessionState
    const ANY_INPUT: u32 = !0; // kCGAnyInputEventType

    pub fn idle() -> Result<f64, String> {
        // SAFETY: a plain question with two numbers.
        Ok(unsafe { CGEventSourceSecondsSinceLastEventType(SESSION, ANY_INPUT) })
    }
    pub fn screen() -> Result<bool, String> {
        // SAFETY: no arguments; it only reads the permission.
        Ok(unsafe { CGPreflightScreenCaptureAccess() })
    }
    pub fn accessibility(ask: bool) -> Result<bool, String> {
        if !ask {
            // SAFETY: "no options" is allowed.
            return Ok(unsafe { AXIsProcessTrustedWithOptions(std::ptr::null()) } != 0);
        }
        // SAFETY: a dictionary with one key and one value, both constants of the system; it is released once, here.
        unsafe {
            let (key, value) = (kAXTrustedCheckOptionPrompt, kCFBooleanTrue);
            let options = CFDictionaryCreate(std::ptr::null(), &key, &value, 1, &raw const kCFTypeDictionaryKeyCallBacks, &raw const kCFTypeDictionaryValueCallBacks);
            let trusted = AXIsProcessTrustedWithOptions(options) != 0;
            CFRelease(options);
            Ok(trusted)
        }
    }
}

#[cfg(windows)]
mod system {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    pub fn idle() -> Result<f64, String> {
        let mut last = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        // SAFETY: the structure is ours and says its own size.
        if unsafe { GetLastInputInfo(&mut last) } == 0 {
            return Err("Windows did not say when the last input was".into());
        }
        // Both count milliseconds since the start and begin again after 49 days, together.
        Ok(unsafe { GetTickCount() }.wrapping_sub(last.dwTime) as f64 / 1000.0)
    }
    pub fn screen() -> Result<bool, String> {
        Ok(true)
    }
    pub fn accessibility(_: bool) -> Result<bool, String> {
        Ok(true)
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod system {
    pub fn idle() -> Result<f64, String> {
        Err("not known on this system".into())
    }
    pub fn screen() -> Result<bool, String> {
        Ok(true)
    }
    pub fn accessibility(_: bool) -> Result<bool, String> {
        Ok(true)
    }
}
