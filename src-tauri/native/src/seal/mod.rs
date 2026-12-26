//! The format and the keys of Electron's `safeStorage`, both ways: what the Electron version sealed is opened here, and what
//! is sealed here the Electron version opens. No key and no text ever stands in an error.

#[allow(dead_code)] // each system uses its own key
pub mod format;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod windows;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use format::{Broken, Key, Secret};

/// How far one may go to get at the key.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum How {
    /// Nobody is asked for anything, and nothing is made.
    Quiet,
    /// The system may ask the user. Nothing is made: there is something to open, and a new key would not open it.
    Read,
    /// The system may ask the user, and where there is no key yet, one is made.
    Make,
}

/// Why there is no key.
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)] // each system knows some of them
pub enum Why {
    /// Only with `Quiet`: the system would ask the user now.
    Asks,
    /// There is none yet.
    New(bool),
    /// Nothing here could keep one. As the Electron version on Linux, which does without the keyring (electron/keychain-policy.js).
    NoStore,
    /// The user said no.
    Refused,
    /// The system gave another answer; its number or name, never more.
    Failed(String),
}

/// Whose key: the name the app seals under (Electron: `app.getName()`), its data folder, and whether it is Chromium's mock
/// keychain, which a Mac app without a Team ID uses so that macOS does not ask after every update.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Who {
    pub name: String,
    pub dir: PathBuf,
    pub mock: bool,
}

/// The system is asked at most once while the program runs, as in Electron, and a no holds until the next start.
type Kept = Mutex<Vec<(Who, Result<Key, Why>)>>;
static KEPT: OnceLock<Kept> = OnceLock::new();

#[cfg(target_os = "macos")]
fn ask(w: &Who, how: How) -> Result<Key, Why> {
    if w.mock { Ok(Key::mac(b"mock_password")) } else { mac::key(&w.name, &w.dir, how) }
}
#[cfg(windows)]
fn ask(w: &Who, how: How) -> Result<Key, Why> {
    windows::key(&w.name, &w.dir, how)
}
#[cfg(not(any(windows, target_os = "macos")))]
fn ask(_: &Who, _: How) -> Result<Key, Why> {
    Err(Why::NoStore)
}

fn key(w: &Who, how: How) -> Result<Key, Why> {
    let mut kept = KEPT.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, k)) = kept.iter().find(|(o, _)| o == w) {
        return k.clone();
    }
    let k = ask(w, how);
    if !matches!(k, Err(Why::Asks | Why::New(_))) {
        kept.push((w.clone(), k.clone()));
    }
    k
}

/// As Electron's `isEncryptionAvailable`, but it asks nobody: where the system will have to ask first, this is still a yes.
pub fn available(w: &Who) -> bool {
    matches!(key(w, How::Quiet), Ok(_) | Err(Why::Asks | Why::New(_)))
}

pub fn store() -> &'static str {
    #[cfg(target_os = "macos")]
    return mac::store();
    #[cfg(windows)]
    return windows::store();
    #[cfg(not(any(windows, target_os = "macos")))]
    "basic_text"
}

fn say(w: Why) -> String {
    match w {
        Why::Asks => "the system has to ask the user first".into(),
        Why::New(_) => "nothing was sealed on this computer yet".into(),
        Why::NoStore => "this computer has nothing that could keep the key".into(),
        Why::Refused => "the user did not allow it".into(),
        Why::Failed(e) => format!("the secret store of this computer gave no key ({e})"),
    }
}
fn broken(b: Broken) -> String {
    match b {
        Broken::NotSealed => "this is no sealed text".into(),
        Broken::Damaged => "this sealed text is damaged, or it was sealed with another key".into(),
        Broken::NoKey => say(Why::NoStore),
    }
}

pub fn seal(w: &Who, plain: &[u8]) -> Result<Vec<u8>, String> {
    key(w, How::Make).map_err(say)?.seal(plain).map_err(broken)
}
pub fn open(w: &Who, sealed: &[u8]) -> Result<Secret, String> {
    open_as(w, sealed, |p| std::str::from_utf8(p).is_ok())
}
/// A cookie of the Electron version. On Linux that one did without the keyring, and Chromium then seals with a password that
/// everybody knows; for the app's own secrets that does not count as sealed, so `open` refuses it there.
pub fn open_cookie(w: &Who, sealed: &[u8], right: impl Fn(&[u8]) -> bool) -> Result<Secret, String> {
    if cfg!(any(windows, target_os = "macos")) { open_as(w, sealed, right) } else { Key::linux(None).open(sealed).map_err(broken) }
}
/// `right`: could this have been sealed? A wrong key goes unnoticed once in 256 times.
fn open_as(w: &Who, sealed: &[u8], right: impl Fn(&[u8]) -> bool) -> Result<Secret, String> {
    if sealed.is_empty() {
        return Ok(Secret::default());
    }
    if !matches!(sealed.get(..3), Some(b"v10" | b"v11")) {
        return Err(broken(Broken::NotSealed)); // no question for something that is not sealed at all
    }
    let plain = key(w, How::Read).map_err(say)?.open(sealed);
    // The mock keychain had another password in older versions of Chromium.
    if cfg!(target_os = "macos") && w.mock && !plain.as_ref().is_ok_and(|p| right(p)) {
        if let Some(p) = Key::mac(b"peanuts").open(sealed).ok().filter(|p| right(p)) {
            return Ok(p);
        }
    }
    plain.map_err(broken)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn both_mock_keychains_are_opened() {
        let w = Who { name: "made up".into(), dir: "/nowhere".into(), mock: true };
        assert_eq!(open(&w, &seal(&w, b"new").unwrap()).unwrap().as_slice(), b"new");
        assert_eq!(open(&w, &Key::mac(b"peanuts").seal("grün".as_bytes()).unwrap()).unwrap().as_slice(), "grün".as_bytes());
        assert!(open(&w, &Key::mac(b"somebody else").seal(b"0123456789abcdef0123").unwrap()).map(|p| p.as_slice() != b"0123456789abcdef0123").unwrap_or(true));
    }
}

/// Whole or not at all: written beside the file, then put in its place.
#[cfg_attr(not(windows), allow(dead_code))]
fn write(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let beside = file.with_extension(format!("{}.new", std::process::id()));
    let made = std::fs::File::create(&beside).and_then(|mut f| f.write_all(bytes).and_then(|()| f.sync_all())).and_then(|()| std::fs::rename(&beside, file));
    if made.is_err() {
        let _ = std::fs::remove_file(&beside);
    }
    made
}

/// Keeps what cannot be read, under the first free name.
#[cfg_attr(not(windows), allow(dead_code))]
fn aside(file: &Path) -> std::io::Result<()> {
    let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let free = (0..1000).map(|n| file.with_file_name(if n == 0 { format!("{name}.unread") } else { format!("{name}.unread-{n}") })).find(|p| !p.exists());
    std::fs::rename(file, free.ok_or(std::io::ErrorKind::AlreadyExists)?)
}
