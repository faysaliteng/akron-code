//! Linux, before the first window and beside the windows: how WebKitGTK draws on this computer, and what the programs that
//! Akron starts get to see of the AppImage.

use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

static OLDER: AtomicBool = AtomicBool::new(false);
static PLAIN: AtomicBool = AtomicBool::new(false);

/// Before GTK begins and before there is a second thread. Without a graphics card, or with NVIDIA's own driver, WebKit's newer
/// way of handing over a picture is slower or shows nothing at all (measured for SwoopDive on a computer without a card: half
/// the memory and a seventh of the processor's work with the older way). Who has set the variable keeps what he has set.
pub fn early() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() && (nvidia() || !card()) {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        OLDER.store(true, Ordering::Relaxed);
    }
    // Without a card the layers of a page are put together by the processor, the whole window for every letter: 110 ms in the
    // editor on four cores (28 Dec 2026). Without layers only what has changed is painted.
    if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() && !card() {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        PLAIN.store(true, Ordering::Relaxed);
    }
}
/// NVIDIA's own driver, which hands over its pictures in its own way.
pub fn nvidia() -> bool {
    Path::new("/proc/driver/nvidia/version").exists()
}
/// Is there a card that Mesa draws with? Those that only show a picture, as in most virtual machines, have no "renderD".
pub fn card() -> bool {
    std::fs::read_dir("/dev/dri").is_ok_and(|d| d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD")))
}

/// An AppImage puts its own folders into the search paths. The user's terminals, tools and browser would look there for
/// their libraries, so they get the environment as it was. `APPIMAGE` stays: start at login and updates go by it.
pub fn clean(cmd: &mut Command) {
    if OLDER.load(Ordering::Relaxed) {
        cmd.env_remove("WEBKIT_DISABLE_DMABUF_RENDERER");
    }
    if PLAIN.load(Ordering::Relaxed) {
        cmd.env_remove("WEBKIT_DISABLE_COMPOSITING_MODE");
    }
    let Some(own) = std::env::var("APPDIR").ok().filter(|d| d.len() > 1) else { return };
    for (k, v) in std::env::vars_os() {
        let (Some(k), Some(v)) = (k.to_str(), v.to_str()) else { continue };
        if k == "APPIMAGE" {
            continue;
        }
        match without(v, &own) {
            None => {}
            Some(rest) if rest.is_empty() => drop(cmd.env_remove(k)),
            Some(rest) => drop(cmd.env(k, rest)),
        }
    }
    // What the start script of the AppImage sets for GTK alone.
    for k in ["APPDIR", "ARGV0", "OWD", "GDK_BACKEND", "GTK_THEME"] {
        cmd.env_remove(k);
    }
}
/// A list of folders without those of the AppImage; `None` when there are none of them in it.
fn without(v: &str, own: &str) -> Option<String> {
    let own = own.trim_end_matches('/');
    let ours = |p: &&str| p.strip_prefix(own).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    v.split(':').any(|p| ours(&p)).then(|| v.split(':').filter(|p| !p.is_empty() && !ours(p)).collect::<Vec<_>>().join(":"))
}

/// Is there a library for the sign beside the clock? The names are those the crate libappindicator-sys looks for.
pub fn can_sign() -> bool {
    use std::ffi::{c_char, c_int, c_void};
    extern "C" {
        fn dlopen(name: *const c_char, how: c_int) -> *mut c_void;
    }
    const LAZY: c_int = 1;
    let names = [c"libayatana-appindicator3.so.1", c"libappindicator3.so.1", c"libayatana-appindicator3.so", c"libappindicator3.so"];
    // SAFETY: glibc's own call with a name that ends in zero; what it opens stays open, as the crate needs it.
    names.iter().any(|n| !unsafe { dlopen(n.as_ptr(), LAZY) }.is_null())
}

/// Opens an address or a file with the user's own program. `None`: not from an AppImage, so the usual way does it.
pub fn open(what: &str) -> Option<Result<(), String>> {
    std::env::var_os("APPDIR")?;
    let mut cmd = Command::new("xdg-open");
    clean(&mut cmd);
    Some(cmd.arg(what).spawn().map_err(|e| format!("xdg-open: {e}")).map(|mut c| {
        std::thread::spawn(move || drop(c.wait()));
    }))
}

#[cfg(test)]
mod tests {
    use super::without;

    #[test]
    fn only_the_folders_of_the_appimage_go() {
        let own = "/tmp/.mount_Akron1";
        assert_eq!(without("/usr/bin:/bin", own), None);
        assert_eq!(without("/tmp/.mount_Akron1/usr/bin:/usr/bin:/bin", own).as_deref(), Some("/usr/bin:/bin"));
        assert_eq!(without("/tmp/.mount_Akron1//usr/lib/gtk-3.0", own).as_deref(), Some(""));
        assert_eq!(without("/tmp/.mount_Akron12/usr/lib:/lib", own), None); // another AppImage's
        assert_eq!(without("/tmp/.mount_Akron1:", own).as_deref(), Some(""));
        assert_eq!(without("https://example.org/a:b", own), None);
    }
}
