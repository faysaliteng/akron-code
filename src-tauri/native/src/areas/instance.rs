//! One Akron Code at a time on one data folder, also beside the Electron versions, which know nothing of this one.
//! Every Electron app that asks for its single-instance lock keeps Chromium's: in the data folder `SingletonLock` (a link
//! that names computer and process), `SingletonSocket` (a link to a socket) and `SingletonCookie`. Whoever comes second
//! connects to that socket, says what it was started with and goes. This file does both sides of it:
//!   take     refuses when another one answers there, otherwise holds the same lock: an Electron version that is started
//!            later finds it, hands over its arguments (event "second") and ends by itself;
//!   release  gives it back.
//! The other app is asked nothing and never ended. After a crash the links stay behind; nobody answers, so they are replaced.
//! Node side: electron/native/instance.js.

use crate::call::Op;

#[cfg(unix)]
pub const OPS: &[Op] = &[("take", unix::take), ("release", unix::release)];
#[cfg(not(unix))]
pub const OPS: &[Op] = &[]; // Windows: Chromium has a hidden window there instead; not written yet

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
