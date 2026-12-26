//! One Akron Code at a time on one data folder, also beside the Electron versions, which know nothing of this one.
//! Every Electron app that asks for its single-instance lock keeps Chromium's: in the data folder `SingletonLock` (a link
//! that names computer and process), `SingletonSocket` (a link to a socket) and `SingletonCookie`. Whoever comes second
//! connects to that socket, says what it was started with and goes. This file does both sides of it:
//!   take     refuses when another one answers there, otherwise holds the same lock: an Electron version that is started
//!            later finds it, hands over its arguments (event "second") and ends by itself;
//!   release  gives it back.
//! On Windows Chromium has a hidden window instead, whose title is the data folder, and an open `lockfile` there. A second
//! copy sends that window its command line. Here too both sides are done, with the same names.
//! The other app is asked nothing and never ended. After a crash the links stay behind; nobody answers, so they are replaced.
//! Node side: electron/native/instance.js.

use crate::call::Op;

#[cfg(unix)]
pub const OPS: &[Op] = &[("take", unix::take), ("release", unix::release)];
#[cfg(windows)]
pub const OPS: &[Op] = &[("take", win::take), ("release", win::release)];
#[cfg(not(any(unix, windows)))]
pub const OPS: &[Op] = &[];

#[cfg(unix)]
mod unix {
    use std::fs;
    use std::io::{Read, Write};
    use std::os::unix::fs::{symlink, DirBuilderExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use serde_json::json;

    use crate::call::{In, Out, Reply};

    const LOCK: &str = "SingletonLock";
    const SOCKET: &str = "SingletonSocket";
    const COOKIE: &str = "SingletonCookie";
    const LONGEST: u64 = 1 << 20; // of what a second copy says

    struct Held {
        dir: PathBuf,
        room: PathBuf, // the folder of the socket, for this user only
        lock: String,
        cookie: String,
    }
    static HELD: Mutex<Option<Held>> = Mutex::new(None);

    fn link(dir: &Path, name: &str) -> Option<String> {
        fs::read_link(dir.join(name)).ok().map(|p| p.to_string_lossy().into_owned())
    }

    fn host() -> String {
        extern "C" {
            fn gethostname(name: *mut std::ffi::c_char, len: usize) -> i32;
        }
        let mut b = [0u8; 256];
        // SAFETY: the buffer is as long as said, and its last byte stays 0.
        unsafe { gethostname(b.as_mut_ptr().cast(), b.len() - 1) };
        String::from_utf8_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(0)]).into_owned()
    }

    /// The name of a running program, or nothing when there is none with that number.
    fn program(pid: u32) -> Option<String> {
        let o = std::process::Command::new("/bin/ps").args(["-p", &pid.to_string(), "-o", "comm="]).output().ok()?;
        let name = String::from_utf8_lossy(&o.stdout).trim().to_string();
        (!name.is_empty()).then_some(name)
    }

    /// Does somebody answer at the socket this folder names? The cookie shows that both links are of the same start.
    fn answers(dir: &Path) -> bool {
        let (Some(socket), Some(cookie)) = (link(dir, SOCKET), link(dir, COOKIE)) else { return false };
        let Some(room) = Path::new(&socket).parent() else { return false };
        UnixStream::connect(&socket).is_ok() && link(room, COOKIE) == Some(cookie)
    }

    /// The process that has the folder, if one is there.
    fn owner(dir: &Path) -> Option<u32> {
        let lock = link(dir, LOCK)?;
        let (on, pid) = lock.rsplit_once('-')?;
        let pid: u32 = pid.parse().ok()?;
        if answers(dir) {
            return Some(pid);
        }
        // Nobody answers: left over from a crash, or a copy that is just starting (first the lock, then the socket).
        let akron = |p: u32| program(p).is_some_and(|n| ["akron", "helio", "electron"].iter().any(|w| n.to_lowercase().contains(w)));
        if on != host() || pid == std::process::id() || !akron(pid) {
            return None;
        }
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            std::thread::sleep(Duration::from_millis(100));
            if link(dir, LOCK).as_deref() != Some(&lock) || program(pid).is_none() {
                return None;
            }
            if answers(dir) {
                break;
            }
        }
        Some(pid)
    }

    fn random() -> Result<u64, String> {
        let mut b = [0u8; 8];
        fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).map_err(|e| format!("no random number: {e}"))?;
        Ok(u64::from_ne_bytes(b))
    }

    /// `{ dir, others }`: the data folder, and folders under which older versions kept the same chats.
    pub fn take(i: &In, out: &Out) -> Reply {
        let dir = PathBuf::from(i.str("dir")?);
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(h) = held.as_ref() {
            return if h.dir == dir { Ok(json!({ "held": true }).into()) } else { Err(format!("already held for {}", h.dir.display())) };
        }
        let others = i.args.get("others").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        for other in others.iter().filter_map(|v| v.as_str()).map(Path::new).chain([dir.as_path()]) {
            if let Some(pid) = owner(other) {
                return Ok(json!({ "held": false, "pid": pid, "dir": other.to_string_lossy() }).into());
            }
        }
        fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let lock = format!("{}-{}", host(), std::process::id());
        // Making a link fails when it is there: of two copies that start together one gets it.
        let mut tries = 0;
        while let Err(e) = symlink(&lock, dir.join(LOCK)) {
            tries += 1;
            if e.kind() != std::io::ErrorKind::AlreadyExists || tries > 3 {
                return Err(format!("{}: {e}", dir.join(LOCK).display()));
            }
            if let Some(pid) = owner(&dir) {
                return Ok(json!({ "held": false, "pid": pid, "dir": dir.to_string_lossy() }).into());
            }
            for n in [LOCK, SOCKET, COOKIE] {
                let _ = fs::remove_file(dir.join(n));
            }
        }
        match open(&dir, out) {
            Ok((room, cookie)) => {
                *held = Some(Held { dir, room, lock, cookie });
                Ok(json!({ "held": true }).into())
            }
            Err(e) => {
                let _ = fs::remove_file(dir.join(LOCK));
                Err(e)
            }
        }
    }

    /// The socket, in a folder that only this user can enter, and the links to it.
    fn open(dir: &Path, out: &Out) -> Result<(PathBuf, String), String> {
        let cookie = random()?.to_string();
        let name = format!("akron-{:016x}", random()?);
        let mut room = std::env::temp_dir().join(&name);
        if room.join(SOCKET).as_os_str().len() > 100 {
            room = Path::new("/tmp").join(&name); // the system allows about 104 characters
        }
        fs::DirBuilder::new().mode(0o700).create(&room).map_err(|e| format!("{}: {e}", room.display()))?;
        let made = (|| {
            let listener = UnixListener::bind(room.join(SOCKET))?;
            symlink(&cookie, room.join(COOKIE))?;
            for (n, to) in [(COOKIE, Path::new(&cookie)), (SOCKET, &room.join(SOCKET))] {
                let _ = fs::remove_file(dir.join(n));
                symlink(to, dir.join(n))?;
            }
            let out = out.clone();
            std::thread::Builder::new().name("akron-instance".into()).spawn(move || {
                for s in listener.incoming() {
                    match s {
                        Ok(s) => hear(s, &out),
                        Err(_) => std::thread::sleep(Duration::from_millis(200)),
                    }
                }
            })?;
            Ok::<_, std::io::Error>(())
        })();
        if let Err(e) = made {
            let _ = clear(&room);
            return Err(format!("{}: {e}", room.display()));
        }
        Ok((room, cookie))
    }

    /// "START", the folder it was started in, and its arguments, with zeros between them. Without an answer Chromium
    /// takes this app for hung and ends it, so the answer never waits for anything.
    fn hear(mut s: UnixStream, out: &Out) {
        let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
        let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
        let mut said = Vec::new();
        let _ = (&mut s).take(LONGEST).read_to_end(&mut said);
        let Some((cwd, argv)) = parse(&said) else { return };
        let _ = s.write_all(b"ACK");
        out.event("second", json!({ "cwd": cwd, "argv": argv }));
    }

    /// Chromium: START, folder, arguments. Electron puts the number of arguments before them and data of the app after them.
    pub(super) fn parse(said: &[u8]) -> Option<(String, Vec<String>)> {
        let mut parts = said.split(|b| *b == 0).map(|p| String::from_utf8_lossy(p).into_owned());
        if parts.next()? != "START" {
            return None;
        }
        let cwd = parts.next()?;
        let rest: Vec<String> = parts.collect();
        let count = rest.first().and_then(|n| n.parse::<usize>().ok()).filter(|n| *n < rest.len());
        Some(match count {
            Some(n) => (cwd, rest[1..=n].to_vec()),
            None => (cwd, rest),
        })
    }

    fn clear(room: &Path) -> std::io::Result<()> {
        for n in [SOCKET, COOKIE] {
            let _ = fs::remove_file(room.join(n));
        }
        fs::remove_dir(room)
    }

    pub fn release(_: &In, _: &Out) -> Reply {
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(h) = held.take() {
            // Only what is still ours; the lock last, so that nobody takes the folder while the rest is cleared.
            if link(&h.dir, LOCK).as_deref() == Some(&h.lock) {
                if link(&h.dir, COOKIE).as_deref() == Some(&h.cookie) {
                    let _ = fs::remove_file(h.dir.join(SOCKET));
                    let _ = fs::remove_file(h.dir.join(COOKIE));
                }
                let _ = clear(&h.room);
                let _ = fs::remove_file(h.dir.join(LOCK));
            }
        }
        Ok(json!({}).into())
    }
}

#[cfg(windows)]
mod win {
    use std::fs::{File, OpenOptions};
    use std::os::windows::fs::OpenOptionsExt;
    use std::path::PathBuf;
    use std::sync::{mpsc, Mutex, OnceLock};

    use serde_json::json;
    use windows_sys::Win32::Foundation::{LocalFree, HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::DataExchange::COPYDATASTRUCT;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Shell::CommandLineToArgvW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW, GetMessageW, GetWindowThreadProcessId, PostMessageW, PostQuitMessage, RegisterClassExW, HWND_MESSAGE, MSG,
        WM_APP, WM_COPYDATA, WM_DESTROY, WNDCLASSEXW,
    };

    use crate::call::{In, Out, Reply};

    const CLASS: &str = "Chrome_MessageWindow"; // Chromium's name for it; a second copy looks for this one
    const SHARE_READ: u32 = 1;
    const DELETE_ON_CLOSE: u32 = 0x0400_0000;
    const LONGEST: usize = 1 << 20;
    const CLOSE: u32 = WM_APP + 1;

    struct Held {
        dir: PathBuf,
        window: isize,
        _file: File, // goes away with its handle
    }
    static HELD: Mutex<Option<Held>> = Mutex::new(None);
    static OUT: OnceLock<Mutex<Option<Out>>> = OnceLock::new();

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    /// The process whose hidden window carries this folder as its title.
    fn owner(dir: &str) -> Option<u32> {
        let (class, title) = (wide(CLASS), wide(dir));
        let mut pid = 0;
        // SAFETY: both texts end with a zero and live until the calls are over.
        unsafe {
            let w = FindWindowExW(HWND_MESSAGE, std::ptr::null_mut(), class.as_ptr(), title.as_ptr());
            if w.is_null() || GetWindowThreadProcessId(w, &mut pid) == 0 {
                return None;
            }
        }
        Some(pid)
    }

    pub fn take(i: &In, out: &Out) -> Reply {
        let dir = i.str("dir")?.to_string();
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(h) = held.as_ref() {
            return if h.dir == PathBuf::from(&dir) { Ok(json!({ "held": true }).into()) } else { Err(format!("already held for {}", h.dir.display())) };
        }
        let others = i.args.get("others").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        for other in others.iter().filter_map(|v| v.as_str()).chain([dir.as_str()]) {
            if let Some(pid) = owner(other) {
                return Ok(json!({ "held": false, "pid": pid, "dir": other }).into());
            }
        }
        std::fs::create_dir_all(&dir).map_err(|e| format!("{dir}: {e}"))?;
        // Of two copies that start together one gets the file, as in Chromium.
        let file = match OpenOptions::new().write(true).create(true).truncate(true).share_mode(SHARE_READ).custom_flags(DELETE_ON_CLOSE).open(PathBuf::from(&dir).join("lockfile")) {
            Ok(f) => f,
            Err(_) => return Ok(json!({ "held": false, "pid": owner(&dir), "dir": dir }).into()),
        };
        *OUT.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner()) = Some(out.clone());
        let (tell, told) = mpsc::channel();
        let title = wide(&dir);
        std::thread::Builder::new().name("akron-instance".into()).spawn(move || window(&title, tell)).map_err(|e| e.to_string())?;
        let window = told.recv().map_err(|_| "the window for a second copy ended")??;
        *held = Some(Held { dir: PathBuf::from(dir), window, _file: file });
        Ok(json!({ "held": true }).into())
    }

    /// The window and its messages, on a thread of its own: a second copy never waits for anything else in this app.
    fn window(title: &[u16], tell: mpsc::Sender<Result<isize, String>>) {
        let class = wide(CLASS);
        // SAFETY: the texts live as long as this thread; the class stays registered, which a second registration may find.
        unsafe {
            let module = GetModuleHandleW(std::ptr::null());
            let c = WNDCLASSEXW { cbSize: size_of::<WNDCLASSEXW>() as u32, lpfnWndProc: Some(hear), hInstance: module, lpszClassName: class.as_ptr(), ..std::mem::zeroed() };
            RegisterClassExW(&c);
            let w = CreateWindowExW(0, class.as_ptr(), title.as_ptr(), 0, 0, 0, 0, 0, HWND_MESSAGE, std::ptr::null_mut(), module, std::ptr::null());
            if w.is_null() {
                let _ = tell.send(Err(format!("no window for a second copy: {}", std::io::Error::last_os_error())));
                return;
            }
            let _ = tell.send(Ok(w as isize));
            let mut m: MSG = std::mem::zeroed();
            while GetMessageW(&mut m, std::ptr::null_mut(), 0, 0) > 0 {
                DispatchMessageW(&m);
            }
        }
    }

    unsafe extern "system" fn hear(w: HWND, message: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match message {
            WM_COPYDATA => {
                // SAFETY: the system hands over a valid COPYDATASTRUCT with this message, for as long as the call lasts.
                let said = unsafe {
                    let d = &*(lp as *const COPYDATASTRUCT);
                    let n = d.cbData as usize;
                    if d.lpData.is_null() || n > LONGEST { Vec::new() } else { std::slice::from_raw_parts(d.lpData.cast::<u8>(), n).chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect() }
                };
                let Some((cwd, line)) = parse(&said) else { return 0 };
                if let Some(out) = OUT.get().and_then(|o| o.lock().ok()).and_then(|o| o.clone()) {
                    out.event("second", json!({ "cwd": cwd, "argv": split(&line) }));
                }
                1
            }
            CLOSE => {
                unsafe { DestroyWindow(w) };
                0
            }
            WM_DESTROY => {
                unsafe { PostQuitMessage(0) };
                0
            }
            _ => unsafe { DefWindowProcW(w, message, wp, lp) },
        }
    }

    /// "START", the folder, the command line, with zeros between them; Electron may add data of the app.
    pub(super) fn parse(said: &[u16]) -> Option<(String, String)> {
        let mut parts = said.split(|c| *c == 0).map(String::from_utf16_lossy);
        (parts.next()? == "START").then_some(())?;
        Some((parts.next()?, parts.next()?))
    }

    pub(super) fn split(line: &str) -> Vec<String> {
        if line.trim().is_empty() {
            return Vec::new(); // the system would answer with this program's own name
        }
        let line = wide(line);
        let mut n = 0;
        // SAFETY: the answer is an array of n texts that end with a zero, freed once after it was copied.
        unsafe {
            let a = CommandLineToArgvW(line.as_ptr(), &mut n);
            if a.is_null() {
                return Vec::new();
            }
            let all = (0..n as usize).map(|i| { let p = *a.add(i); let len = (0..).take_while(|k| *p.add(*k) != 0).count(); String::from_utf16_lossy(std::slice::from_raw_parts(p, len)) }).collect();
            LocalFree(a.cast());
            all
        }
    }

    pub fn release(_: &In, _: &Out) -> Reply {
        if let Some(h) = HELD.lock().unwrap_or_else(|e| e.into_inner()).take() {
            // SAFETY: a message to our own window; when it is gone already nothing happens.
            unsafe { PostMessageW(h.window as HWND, CLOSE, 0, 0) };
        }
        Ok(json!({}).into())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::win::{parse, split};

    #[test]
    fn what_a_second_copy_says() {
        let w = |s: &str| s.encode_utf16().collect::<Vec<_>>();
        assert_eq!(parse(&w("START\0C:\\work\0\"C:\\A B\\Akron.exe\" akron://x\0")), Some(("C:\\work".into(), "\"C:\\A B\\Akron.exe\" akron://x".into())));
        assert_eq!(parse(&w("hello")), None);
        assert_eq!(split("\"C:\\A B\\Akron.exe\" akron://x"), ["C:\\A B\\Akron.exe", "akron://x"]);
        assert!(split("").is_empty());
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::unix::parse;

    #[test]
    fn what_a_second_copy_says() {
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(parse(b"START\0/work\0/App\0akron://chat/1"), Some(("/work".into(), v(&["/App", "akron://chat/1"]))));
        assert_eq!(parse(b"START\0/work\x002\0/App\0--x\x004\0data"), Some(("/work".into(), v(&["/App", "--x"]))));
        assert_eq!(parse(b""), None);
        assert_eq!(parse(b"GET / HTTP/1.1"), None);
    }
}
