//! The clipboard of macOS and Windows, for the back end: which forms the copied thing has, one of them, and a new copy
//! in several forms at once. What the bytes mean is settled in electron/native/clipboard.js, on every system the same way.
//!   formats {}            -> { formats: [name] }
//!   get { format }        -> bytes, or null when the copy has no such form
//!   set { items: [{ format, length }] } + the bytes of all, one after the other; an empty list empties the clipboard
//!   toPng {} + bytes      -> bytes (macOS: a picture in one of its other forms)
//! `board` (macOS) is the name of a pasteboard of its own: tests must not overwrite what the person has copied.

#[cfg(any(target_os = "macos", windows))]
use serde_json::{json, Value};

#[cfg(any(target_os = "macos", windows))]
use crate::call::{In, Out, Reply};
use crate::call::Op;

#[cfg(any(target_os = "macos", windows))]
pub const OPS: &[Op] = &[
    ("formats", |i, _| system::formats(i).map(|f| json!({ "formats": f }).into())),
    ("get", |i, _| Ok(system::get(i, i.str("format")?)?.map_or(Value::Null.into(), Into::into))),
    ("set", set),
    #[cfg(target_os = "macos")]
    ("toPng", |i, _| system::to_png(&i.bytes).map(Into::into)),
    #[cfg(target_os = "macos")]
    ("release", |i, _| system::release(i).map(|_| Value::Null.into())),
];
#[cfg(not(any(target_os = "macos", windows)))]
pub const OPS: &[Op] = &[];

#[cfg(any(target_os = "macos", windows))]
fn set(i: &In, _: &Out) -> Reply {
    let list = i.args.get("items").and_then(Value::as_array).ok_or("'items' must be a list")?;
    let (mut items, mut at) = (vec![], 0usize);
    for it in list {
        let format = it.get("format").and_then(Value::as_str).ok_or("a form needs a name")?;
        let end = it.get("length").and_then(Value::as_u64).and_then(|n| at.checked_add(n as usize)).filter(|e| *e <= i.bytes.len()).ok_or("fewer bytes than said")?;
        items.push((format, &i.bytes[at..end]));
        at = end;
    }
    system::set(i, &items)?;
    Ok(Value::Null.into())
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::msg_send;
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};

    use crate::call::In;

    /// AppKit is loaded with the first use, not with this library: it would cost every start of the back end time.
    fn class(name: &std::ffi::CStr) -> Result<&'static AnyClass, String> {
        static ONCE: std::sync::Once = std::sync::Once::new();
        // SAFETY: a library of the system, loaded once and kept.
        ONCE.call_once(|| unsafe {
            libc::dlopen(c"/System/Library/Frameworks/AppKit.framework/AppKit".as_ptr(), libc::RTLD_LAZY);
        });
        AnyClass::get(name).ok_or_else(|| "macOS gave no pasteboard".into())
    }

    fn board(i: &In) -> Result<Retained<AnyObject>, String> {
        let class = class(c"NSPasteboard")?;
        // SAFETY: both give a pasteboard; a name that is not there yet makes one.
        Ok(unsafe {
            match i.opt_str("board") {
                Some(name) => msg_send![class, pasteboardWithName: &*NSString::from_str(name)],
                None => msg_send![class, generalPasteboard],
            }
        })
    }

    pub fn formats(i: &In) -> Result<Vec<String>, String> {
        autoreleasepool(|_| {
            let b = board(i)?;
            // SAFETY: no arguments; a list of texts, or nothing.
            let types: Option<Retained<NSArray<NSString>>> = unsafe { msg_send![&*b, types] };
            Ok(types.map_or(vec![], |t| t.iter().map(|s| s.to_string()).collect()))
        })
    }

    pub fn get(i: &In, format: &str) -> Result<Option<Vec<u8>>, String> {
        autoreleasepool(|_| {
            let b = board(i)?;
            // SAFETY: a text in, data or nothing out.
            let d: Option<Retained<NSData>> = unsafe { msg_send![&*b, dataForType: &*NSString::from_str(format)] };
            Ok(d.map(|d| d.to_vec()))
        })
    }

    pub fn set(i: &In, items: &[(&str, &[u8])]) -> Result<(), String> {
        autoreleasepool(|_| {
            let b = board(i)?;
            // SAFETY: the types are those of the header; the data is copied by NSData.
            unsafe {
                let _: isize = msg_send![&*b, clearContents];
                for (format, bytes) in items {
                    let ok: Bool = msg_send![&*b, setData: &*NSData::with_bytes(bytes), forType: &*NSString::from_str(format)];
                    if !ok.as_bool() {
                        return Err(format!("macOS did not take '{format}'"));
                    }
                }
            }
            Ok(())
        })
    }

    pub fn to_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
        const PNG: usize = 4; // NSBitmapImageFileTypePNG
        autoreleasepool(|_| {
            // SAFETY: data in, a picture or nothing out; then the same with a number and an empty list.
            let png: Option<Retained<NSData>> = unsafe {
                let picture: Option<Retained<AnyObject>> = msg_send![class(c"NSBitmapImageRep")?, imageRepWithData: &*NSData::with_bytes(bytes)];
                let picture = picture.ok_or("not a picture")?;
                msg_send![&*picture, representationUsingType: PNG, properties: &*NSDictionary::<NSString, AnyObject>::new()]
            };
            Ok(png.ok_or("the picture could not be written as PNG")?.to_vec())
        })
    }

    /// Gives a pasteboard of a test back to the system. The one everybody uses is never given back.
    pub fn release(i: &In) -> Result<(), String> {
        i.str("board")?;
        let b = board(i)?;
        // SAFETY: no arguments, no answer.
        unsafe {
            let _: () = msg_send![&*b, releaseGlobally];
        }
        Ok(())
    }
}

#[cfg(windows)]
mod system {
    use std::ptr::null;
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{GetLastError, GlobalFree, HWND};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardFormatNameW, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
    use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE};

    use crate::call::In;

    /// The forms Windows knows by number; all others have a name.
    const OWN: [(&str, u32); 7] = [("CF_TEXT", 1), ("CF_BITMAP", 2), ("CF_DIB", 8), ("CF_UNICODETEXT", 13), ("CF_HDROP", 15), ("CF_LOCALE", 16), ("CF_DIBV5", 17)];

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    fn fault(what: &str) -> String {
        // SAFETY: only reads the last fault of this thread.
        format!("{what}: {}", std::io::Error::from_raw_os_error(unsafe { GetLastError() } as i32))
    }
    fn number(name: &str) -> Result<u32, String> {
        if let Some((_, n)) = OWN.iter().find(|(o, _)| *o == name) {
            return Ok(*n);
        }
        // SAFETY: a text that ends with zero.
        match unsafe { RegisterClipboardFormatW(wide(name).as_ptr()) } {
            0 => Err(fault(name)),
            n => Ok(n),
        }
    }

    /// The clipboard, open for this thread. Who writes needs a window that owns the copy; it is never shown, and it may
    /// go again at once because all the data is handed over complete.
    struct Open(HWND);
    impl Open {
        fn new() -> Result<Open, String> {
            // SAFETY: a window of the system's own class that only receives messages.
            let w = unsafe { CreateWindowExW(0, wide("STATIC").as_ptr(), null(), 0, 0, 0, 0, 0, HWND_MESSAGE, std::ptr::null_mut(), GetModuleHandleW(null()), null()) };
            if w.is_null() {
                return Err(fault("the clipboard's window"));
            }
            for _ in 0..40 {
                // SAFETY: closed again in `drop`.
                if unsafe { OpenClipboard(w) } != 0 {
                    return Ok(Open(w));
                }
                std::thread::sleep(Duration::from_millis(10)); // another program has it at this moment
            }
            let e = fault("the clipboard is in use by another program");
            // SAFETY: ours, and it did not get the clipboard.
            unsafe { DestroyWindow(w) };
            Err(e)
        }
    }
    impl Drop for Open {
        fn drop(&mut self) {
            // SAFETY: opened and made by us, on this thread.
            unsafe {
                CloseClipboard();
                DestroyWindow(self.0);
            }
        }
    }

    pub fn formats(_: &In) -> Result<Vec<String>, String> {
        let _open = Open::new()?;
        let (mut out, mut n) = (vec![], 0u32);
        loop {
            // SAFETY: the clipboard is open.
            n = unsafe { EnumClipboardFormats(n) };
            if n == 0 {
                return Ok(out);
            }
            if let Some((name, _)) = OWN.iter().find(|(_, o)| *o == n) {
                out.push(name.to_string());
                continue;
            }
            let mut name = [0u16; 256];
            // SAFETY: a place and its size.
            let len = unsafe { GetClipboardFormatNameW(n, name.as_mut_ptr(), name.len() as i32) };
            if len > 0 {
                out.push(String::from_utf16_lossy(&name[..len as usize]));
            }
        }
    }

    pub fn get(_: &In, format: &str) -> Result<Option<Vec<u8>>, String> {
        let n = number(format)?;
        let _open = Open::new()?;
        // SAFETY: the memory belongs to the clipboard; it is only read, while it is locked and the clipboard is open.
        unsafe {
            let h = GetClipboardData(n);
            if h.is_null() {
                return Ok(None);
            }
            let (p, size) = (GlobalLock(h), GlobalSize(h));
            if p.is_null() {
                return Err(fault(format));
            }
            let out = std::slice::from_raw_parts(p.cast::<u8>(), size).to_vec();
            GlobalUnlock(h);
            Ok(Some(out))
        }
    }

    pub fn set(_: &In, items: &[(&str, &[u8])]) -> Result<(), String> {
        let items = items.iter().map(|(f, b)| Ok((number(f)?, *b))).collect::<Result<Vec<_>, String>>()?;
        let _open = Open::new()?;
        // SAFETY: the memory is ours until the clipboard has taken it; what it did not take is given back.
        unsafe {
            if EmptyClipboard() == 0 {
                return Err(fault("the clipboard"));
            }
            for (n, bytes) in items {
                let h = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1));
                let p = GlobalLock(h);
                if p.is_null() {
                    return Err(fault("no memory for the clipboard"));
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), p.cast::<u8>(), bytes.len());
                GlobalUnlock(h);
                if SetClipboardData(n, h).is_null() {
                    let e = fault("the clipboard");
                    GlobalFree(h);
                    return Err(e);
                }
            }
        }
        Ok(())
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    fn call(op: &str, args: Value, bytes: &[u8]) -> Result<crate::call::Answer, String> {
        crate::call::call("clipboard", op, In { args, bytes: bytes.to_vec() }, std::sync::Arc::new(|_, _, _, _| {}))
    }

    /// On a pasteboard of its own; the person's copy stays as it is.
    #[test]
    fn several_forms_of_one_copy() {
        let board = format!("akron-test-{}", std::process::id());
        let items = json!([{ "format": "public.utf8-plain-text", "length": 5 }, { "format": "public.html", "length": 7 }]);
        call("set", json!({ "board": board, "items": items }), b"hello<i>a</i").unwrap();
        let formats = call("formats", json!({ "board": board }), b"").unwrap().value;
        assert!(formats["formats"].as_array().unwrap().contains(&json!("public.html")), "{formats}");
        assert_eq!(call("get", json!({ "board": board, "format": "public.utf8-plain-text" }), b"").unwrap().bytes.unwrap(), b"hello");
        assert_eq!(call("get", json!({ "board": board, "format": "public.png" }), b"").unwrap().value, Value::Null);
        assert!(call("set", json!({ "board": board, "items": [{ "format": "x", "length": 9 }] }), b"123").is_err());
        call("release", json!({ "board": board }), b"").unwrap();
        assert!(call("release", json!({}), b"").is_err(), "never the general one");
    }
}
