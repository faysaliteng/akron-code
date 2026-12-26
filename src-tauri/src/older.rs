//! Macs whose macOS is too old for the app's pages. They need WebKit of Safari 16.4 (patterns that look back), which came
//! with macOS 13.3 (vite.config.mjs builds for it, test/tauri-older-mac.test.js holds both together). On an older one the
//! window would stay empty, so none opens: a message of the system says what is needed, and the version from before comes
//! back if the update left it.
//!
//! The Info.plist says 11.0 on purpose. With 13.3 there macOS itself would refuse to start the app; the updater of 1.8.70,
//! which asks nobody for the lowest system, would then delete the old version, and nothing would be left that opens.

use std::ffi::{c_char, c_int, c_void};
use std::path::{Path, PathBuf};
use std::process::Command;

pub const OLDEST: (u32, u32) = (13, 3);
/// The last version for older Macs, as it was published (its own page is the changelog, which has no download).
const LAST: &str = "https://akroncode.dev/releases/download/v1.8.70/AkronCode-1.8.70-arm64.dmg";

/// True: this Mac is too old, everything is said, and the program ends.
pub fn stop() -> bool {
    let Some(has) = version().filter(|v| parts(v) < OLDEST) else { return false };
    let app = std::env::current_exe().ok().and_then(|p| p.canonicalize().ok()).and_then(|p| bundle_of(&p));
    // First of all, because the update that opened this program deletes the old version. The script of 1.8.70 is faster than
    // any start (tried: gone each time), so there it is the download that helps; the old version is here when that script was cut off.
    let before = app.as_deref().and_then(save);
    let needs = app.as_deref().map(number).unwrap_or_default();
    let back = match (&app, &before) {
        (Some(a), Some(b)) => whole(b) && put_back(a, b),
        _ => false,
    };
    if let Some(b) = before.filter(|_| !back) {
        to_trash(&b);
    }
    let needs = format!("Akron Code {needs}needs macOS {}.{} or later. This Mac has macOS {has}.", OLDEST.0, OLDEST.1);
    if back {
        say(&needs, "Your version from before is back in its place. Chats, settings and projects are as they were.", "Open It", None);
        run("/usr/bin/open", &[&app.unwrap_or_default().to_string_lossy()]);
    } else if say(&needs, &format!("The last version for this Mac is 1.8.70. Put it in the place of this one: chats, settings and projects are as they were.\n\n{LAST}"), "Download 1.8.70", Some("Close")) {
        run("/usr/bin/open", &[LAST]);
    }
    true
}

fn parts(v: &str) -> (u32, u32) {
    let mut n = v.split('.').map(|x| x.parse().unwrap_or(0));
    (n.next().unwrap_or(0), n.next().unwrap_or(0))
}
fn version() -> Option<String> {
    #[cfg(feature = "drive")]
    if let Ok(v) = std::env::var("AKRON_TRY_MACOS") {
        return Some(v);
    }
    extern "C" {
        fn sysctlbyname(name: *const c_char, old: *mut c_void, old_len: *mut usize, new: *const c_void, new_len: usize) -> c_int;
    }
    let (mut text, mut n) = ([0u8; 32], 32usize);
    // SAFETY: the system writes at most `n` bytes into a place of that size.
    let bad = unsafe { sysctlbyname(c"kern.osproductversion".as_ptr(), text.as_mut_ptr().cast(), &mut n, std::ptr::null(), 0) };
    let v = std::ffi::CStr::from_bytes_until_nul(&text).ok()?.to_str().ok()?.to_string();
    (bad == 0 && parts(&v).0 > 0).then_some(v)
}
/// `…/Akron Code.app` of `…/Akron Code.app/Contents/MacOS/<program>`.
fn bundle_of(program: &Path) -> Option<PathBuf> {
    let app = program.ancestors().nth(3)?;
    (app.extension()? == "app" && program.parent()?.ends_with("Contents/MacOS")).then(|| app.to_path_buf())
}
/// "1.9.0 ", or nothing when the Info.plist does not say it.
fn number(app: &Path) -> String {
    let o = Command::new("/usr/bin/defaults").arg("read").arg(app.join("Contents/Info.plist")).arg("CFBundleShortVersionString").output();
    o.ok().filter(|o| o.status.success()).map(|o| format!("{} ", String::from_utf8_lossy(&o.stdout).trim())).unwrap_or_default()
}
fn beside(app: &Path, end: &str) -> PathBuf {
    let mut p = app.as_os_str().to_owned();
    p.push(end);
    p.into()
}
/// Takes the old version out of the update's hands. In one step, so that it is either here or not.
fn save(app: &Path) -> Option<PathBuf> {
    let to = beside(app, &format!(".before-{}", std::process::id()));
    std::fs::rename(beside(app, ".bak"), &to).ok().map(|()| to)
}
/// Is every file of its signature there and as it was? Packages that a person added to its Python or Node are no fault.
fn whole(app: &Path) -> bool {
    let Ok(o) = Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict", "--verbose=4"]).arg(app).output() else { return false };
    o.status.success() || only_added(&String::from_utf8_lossy(&o.stderr))
}
fn only_added(said: &str) -> bool {
    said.contains("file added:") && !said.contains("file missing:") && !said.contains("file modified:")
}
fn put_back(app: &Path, before: &Path) -> bool {
    let new = beside(app, &format!(".new-{}", std::process::id()));
    if std::fs::rename(app, &new).is_err() {
        return false;
    }
    if std::fs::rename(before, app).is_err() {
        let _ = std::fs::rename(&new, app);
        return false;
    }
    to_trash(&new);
    true
}
fn to_trash(p: &Path) {
    #[cfg(feature = "drive")]
    if tried(&format!("trash {}", p.display())) {
        return;
    }
    use trash::macos::{DeleteMethod, TrashContextExtMacos};
    let mut how = trash::TrashContext::new();
    how.set_delete_method(DeleteMethod::NsFileManager); // the other way asks Finder, and macOS then asks the person
    if let Err(e) = how.delete(p) {
        eprintln!("[older] {}: {e}", p.display());
    }
}
fn run(program: &str, args: &[&str]) {
    #[cfg(feature = "drive")]
    if tried(&format!("{program} {}", args.join(" "))) {
        return;
    }
    let _ = Command::new(program).args(args).status();
}

/// A message of the system, without a window of ours. True: the first button.
fn say(title: &str, words: &str, yes: &str, no: Option<&str>) -> bool {
    #[cfg(feature = "drive")]
    if tried(&format!("{title}|{words}|{yes}|{}", no.unwrap_or(""))) {
        return true;
    }
    use objc2_foundation::NSString;
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFUserNotificationDisplayAlert(
            timeout: f64, flags: usize, icon: *const c_void, sound: *const c_void, localization: *const c_void, header: *const NSString,
            message: *const NSString, default: *const NSString, alternate: *const NSString, other: *const NSString, response: *mut usize,
        ) -> i32;
    }
    let (title, words, yes, no) = (NSString::from_str(title), NSString::from_str(words), NSString::from_str(yes), no.map(NSString::from_str));
    let none = std::ptr::null();
    let mut pressed = 0;
    // SAFETY: an NSString is a CFString; all of them live until the call returns.
    let bad = unsafe { CFUserNotificationDisplayAlert(0.0, 1, none, none, none, &*title, &*words, &*yes, no.as_deref().map_or(std::ptr::null(), |n| n), std::ptr::null(), &mut pressed) };
    bad == 0 && pressed & 3 == 0
}

/// In a test build with a made-up macOS nothing is shown or opened: it is written into the file the test names.
#[cfg(feature = "drive")]
fn tried(what: &str) -> bool {
    use std::io::Write;
    let Some(to) = std::env::var_os("AKRON_TRY_SAYS") else { return std::env::var_os("AKRON_TRY_MACOS").is_some() };
    let _ = std::fs::OpenOptions::new().create(true).append(true).open(to).and_then(|mut f| writeln!(f, "{}", what.replace('\n', " ")));
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn older_and_newer() {
        for (v, old) in [("11.7.10", true), ("12.7.6", true), ("13.0", true), ("13.2.1", true), ("13.3", false), ("13.3.1", false), ("14.0", false), ("27.2", false)] {
            assert_eq!(parts(v) < OLDEST, old, "{v}");
        }
        assert!(version().is_some_and(|v| parts(&v) >= OLDEST), "this Mac can run the app");
    }
    #[test]
    fn the_bundle_of_a_program() {
        assert_eq!(bundle_of(Path::new("/Applications/Akron Code.app/Contents/MacOS/akron-code")), Some("/Applications/Akron Code.app".into()));
        assert_eq!(bundle_of(Path::new("/somewhere/target/release/akron-code")), None);
        assert_eq!(beside(Path::new("/A b.app"), ".bak"), PathBuf::from("/A b.app.bak"));
    }
    #[test]
    fn what_a_person_added_is_no_fault() {
        assert!(only_added("x.app: a sealed resource is missing or invalid\nfile added: /x.app/Contents/Resources/python/a.py\n"));
        assert!(!only_added("file added: /a\nfile missing: /b\n") && !only_added("file modified: /a\n") && !only_added("no such file"));
    }
}
