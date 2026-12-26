//! What Electron answers synchronously about the computer and what needs no window: how long nobody touched it, and which
//! permissions the app has. The system asks about the app that started this process, so the answer is Akron Code's.
//! Windows also: what the app writes about itself into the person's part of the registry (start at login, links, toasts).
//! Node side: electron/native/os.js.

use serde_json::json;

use crate::call::{In, Op, Out, Reply};

pub const OPS: &[Op] = &[
    ("idle", idle),
    ("accessibility", accessibility),
    ("screen", screen),
    #[cfg(windows)]
    ("login", entries::login),
    #[cfg(windows)]
    ("setLogin", entries::set_login),
    #[cfg(windows)]
    ("claimLink", entries::claim_link),
    #[cfg(windows)]
    ("nameApp", entries::name_app),
    #[cfg(windows)]
    ("forget", entries::forget),
];

/// Seconds since the last key, click or movement; an error where the system does not say.
fn idle(_: &In, _: &Out) -> Reply {
    system::idle().map(|s| json!({ "seconds": s }).into())
}

/// May the app control other apps? `ask` shows the system's own question (macOS).
fn accessibility(i: &In, _: &Out) -> Reply {
    system::accessibility(i.flag("ask")).map(|v| json!({ "trusted": v }).into())
}

/// May the app see the screen? Asks nobody, unless `ask`: then macOS puts the app into its list and shows its question.
fn screen(i: &In, _: &Out) -> Reply {
    system::screen(i.flag("ask")).map(|v| json!({ "granted": v }).into())
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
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
    pub fn screen(ask: bool) -> Result<bool, String> {
        // SAFETY: no arguments; the first only reads the permission, the second asks for it.
        Ok(unsafe { if ask { CGRequestScreenCaptureAccess() } else { CGPreflightScreenCaptureAccess() } })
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
    pub fn screen(_: bool) -> Result<bool, String> {
        Ok(true)
    }
    pub fn accessibility(_: bool) -> Result<bool, String> {
        Ok(true)
    }
}

/// All below HKEY_CURRENT_USER: no administrator, no other person's account. Every name comes from the caller, so that a
/// test uses its own and never touches those of the installed app.
#[cfg(windows)]
mod entries {
    use serde_json::json;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_SZ,
    };

    use crate::call::{In, Out, Reply};

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// What the person chose in the Task Manager or the settings of Windows; the first byte is odd when it is switched off.
    const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const CLASSES: &str = r"Software\Classes";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    fn fault(what: &str, code: u32) -> String {
        format!("{what}: {}", std::io::Error::from_raw_os_error(code as i32))
    }

    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            // SAFETY: opened by us, closed once.
            unsafe { RegCloseKey(self.0) };
        }
    }
    impl Key {
        fn open(path: &str) -> Option<Key> {
            let mut k: HKEY = std::ptr::null_mut();
            // SAFETY: a text that ends with zero and a place for the answer.
            (unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, wide(path).as_ptr(), 0, KEY_READ | KEY_SET_VALUE, &mut k) } == 0).then_some(Key(k))
        }
        fn make(path: &str) -> Result<Key, String> {
            let mut k: HKEY = std::ptr::null_mut();
            // SAFETY: as above; what is not needed is null.
            let r = unsafe { RegCreateKeyExW(HKEY_CURRENT_USER, wide(path).as_ptr(), 0, std::ptr::null(), 0, KEY_READ | KEY_SET_VALUE, std::ptr::null(), &mut k, std::ptr::null_mut()) };
            if r == 0 { Ok(Key(k)) } else { Err(fault(path, r)) }
        }
        fn bytes(&self, name: &str) -> Option<Vec<u8>> {
            let (name, mut size) = (wide(name), 0u32);
            // SAFETY: first the size, then a place of that size.
            unsafe {
                if RegQueryValueExW(self.0, name.as_ptr(), std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut(), &mut size) != 0 {
                    return None;
                }
                let mut out = vec![0u8; size as usize];
                if RegQueryValueExW(self.0, name.as_ptr(), std::ptr::null(), std::ptr::null_mut(), out.as_mut_ptr(), &mut size) != 0 {
                    return None;
                }
                out.truncate(size as usize);
                Some(out)
            }
        }
        fn text(&self, name: &str) -> Option<String> {
            let b = self.bytes(name)?;
            let w: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            Some(String::from_utf16_lossy(&w).trim_end_matches('\0').to_string())
        }
        fn set(&self, name: &str, value: &str) -> Result<(), String> {
            let v = wide(value);
            // SAFETY: the size is that of the text with its zero, in bytes.
            let r = unsafe { RegSetValueExW(self.0, wide(name).as_ptr(), 0, REG_SZ, v.as_ptr().cast(), (v.len() * 2) as u32) };
            if r == 0 { Ok(()) } else { Err(fault(name, r)) }
        }
        fn drop_value(&self, name: &str) {
            // SAFETY: a text that ends with zero; a value that is not there is no fault.
            unsafe { RegDeleteValueW(self.0, wide(name).as_ptr()) };
        }
    }

    /// One part of a path in the registry: no way out of it.
    fn part<'a>(i: &'a In, key: &str) -> Result<&'a str, String> {
        let s = i.str(key)?;
        if s.is_empty() || s.len() > 128 || !s.chars().all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c)) {
            return Err(format!("'{key}' is not a name"));
        }
        Ok(s)
    }

    /// { command: what starts at login under this name, or null; allowed: false when the person switched it off in Windows }
    pub fn login(i: &In, _: &Out) -> Reply {
        let name = part(i, "name")?;
        let command = Key::open(RUN).and_then(|k| k.text(name));
        let off = Key::open(APPROVED).and_then(|k| k.bytes(name)).and_then(|b| b.first().copied()).is_some_and(|b| b & 1 == 1);
        Ok(json!({ "command": command, "allowed": !off }).into())
    }

    /// `command` null: no start at login. The app writes its entry again at each start; one that is already right is left
    /// alone, and with it the person's own choice in the Task Manager.
    pub fn set_login(i: &In, o: &Out) -> Reply {
        let name = part(i, "name")?;
        match i.opt_str("command") {
            Some(command) => {
                let run = Key::make(RUN)?;
                if run.text(name).as_deref() != Some(command) {
                    run.set(name, command)?;
                    if let Some(k) = Key::open(APPROVED) {
                        k.drop_value(name);
                    }
                }
            }
            None => [RUN, APPROVED].iter().filter_map(|p| Key::open(p)).for_each(|k| k.drop_value(name)),
        }
        login(i, o)
    }

    /// { scheme, exe }: links of that scheme start the app with the link as its argument.
    pub fn claim_link(i: &In, _: &Out) -> Reply {
        let (scheme, exe) = (part(i, "scheme")?, i.str("exe")?);
        let base = format!("{CLASSES}\\{scheme}");
        let k = Key::make(&base)?;
        k.set("", &format!("URL:{scheme}"))?;
        k.set("URL Protocol", "")?;
        Key::make(&format!("{base}\\DefaultIcon"))?.set("", &format!("\"{exe}\",0"))?;
        let command = format!("\"{exe}\" \"%1\"");
        Key::make(&format!("{base}\\shell\\open\\command"))?.set("", &command)?;
        Ok(json!({ "command": command }).into())
    }

    /// { id, name, icon }: the name and the picture above our toasts. Without it Windows shows none for an app that has no
    /// entry in the Start menu with this id.
    pub fn name_app(i: &In, _: &Out) -> Reply {
        let k = Key::make(&format!("{CLASSES}\\AppUserModelId\\{}", part(i, "id")?))?;
        k.set("DisplayName", i.str("name")?)?;
        if let Some(icon) = i.opt_str("icon") {
            k.set("IconUri", icon)?;
        }
        Ok(json!({ "name": k.text("DisplayName") }).into())
    }

    /// { scheme } or { id }: takes one of the two above away again.
    pub fn forget(i: &In, _: &Out) -> Reply {
        let path = if i.opt_str("scheme").is_some() { format!("{CLASSES}\\{}", part(i, "scheme")?) } else { format!("{CLASSES}\\AppUserModelId\\{}", part(i, "id")?) };
        // SAFETY: a text that ends with zero; it names one key of ours.
        let r = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(&path).as_ptr()) };
        Ok(json!({ "gone": r == 0 }).into())
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::sync::Mutex;

    use x11rb::protocol::screensaver::ConnectionExt;
    use x11rb::rust_connection::RustConnection;

    /// X11 only. On a Wayland desktop X11 sees nothing of the keyboard and would say "nobody there" to someone who is
    /// typing; the shell asks GNOME there (src-tauri/src/ops/system.rs).
    pub fn idle() -> Result<f64, String> {
        if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty()) {
            return Err("a Wayland desktop: X11 does not know it".into());
        }
        static OPEN: Mutex<Option<(RustConnection, u32)>> = Mutex::new(None);
        let mut open = OPEN.lock().map_err(|e| e.to_string())?;
        if open.is_none() {
            let (c, screen) = x11rb::connect(None).map_err(|e| e.to_string())?;
            let root = x11rb::connection::Connection::setup(&c).roots.get(screen).ok_or("no screen")?.root;
            *open = Some((c, root));
        }
        let (c, root) = open.as_ref().ok_or("no display")?;
        let ms = c.screensaver_query_info(*root).map_err(|e| e.to_string()).and_then(|q| q.reply().map_err(|e| e.to_string())).map(|r| r.ms_since_user_input);
        if ms.is_err() {
            *open = None; // the display may come back
        }
        ms.map(|ms| f64::from(ms) / 1000.0)
    }
    pub fn screen(_: bool) -> Result<bool, String> {
        Ok(true)
    }
    pub fn accessibility(_: bool) -> Result<bool, String> {
        Ok(true)
    }
}
