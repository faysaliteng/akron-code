//! The app part (`<Resources>/app`) is loose files, where the Electron build has one `app.asar` whose checksum is
//! bound to the program by a fuse. This is the same bond for the Rust build: `app.seal` lists every file with its
//! SHA-256, the digest of that list is compiled in (`AKRON_APP_SEAL`, scripts/tauri/seal.js and build.rs), and the back
//! end gets no answer from this process before list and files were found to be right. A changed, missing or added file
//! stops the start. The licence gate is part of those files.

use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use sha2::{Digest, Sha256};

const SEAL: &str = env!("AKRON_APP_SEAL");

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(char::from_digit((b >> 4) as u32, 16).unwrap_or('0'));
        out.push(char::from_digit((b & 15) as u32, 16).unwrap_or('0'));
    }
    out
}

fn sha(data: &[u8]) -> String {
    hex(Sha256::digest(data).as_slice())
}

/// Files a system puts into folders by itself; they are never loaded.
fn harmless(name: &str) -> bool {
    matches!(name, ".DS_Store" | "Thumbs.db" | "desktop.ini")
}

/// Every file below `root`, as "a/b/c".
fn files_below(root: &Path, rel: &str, out: &mut Vec<String>) -> std::io::Result<()> {
    for e in fs::read_dir(if rel.is_empty() { root.to_path_buf() } else { root.join(rel) })? {
        let e = e?;
        let name = e.file_name().to_string_lossy().to_string();
        let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        if e.file_type()?.is_dir() {
            files_below(root, &r, out)?;
        } else if !harmless(&name) {
            out.push(r);
        }
    }
    Ok(())
}

/// Checks `app` against `list` (whose digest has to be `digest`). `Err` says what is wrong, in one line.
pub fn check(app: &Path, list: &Path, digest: &str) -> Result<usize, String> {
    if digest.len() != 64 {
        return Err("this build was made without a seal".into());
    }
    let text = fs::read(list).map_err(|_| "app.seal is missing".to_string())?;
    if sha(&text) != digest {
        return Err("app.seal was changed".into());
    }
    let text = String::from_utf8(text).map_err(|_| "app.seal is not readable".to_string())?;
    let want: Vec<(&str, &str)> = text.lines().filter_map(|l| l.split_once("  ")).collect();

    let names: HashSet<&str> = want.iter().map(|(_, n)| *n).collect();
    let mut there = Vec::with_capacity(want.len());
    files_below(app, "", &mut there).map_err(|e| format!("the app folder is not readable: {e}"))?;
    if let Some(extra) = there.iter().find(|n| !names.contains(n.as_str())) {
        return Err(format!("{extra} does not belong to the app"));
    }

    let next = AtomicUsize::new(0);
    let wrong: Mutex<Option<String>> = Mutex::new(None);
    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(1, 6);
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some((sum, name)) = want.get(i) else { return };
                let ok = fs::read(app.join(name)).map(|b| sha(&b) == *sum).unwrap_or(false);
                if !ok {
                    *wrong.lock().unwrap() = Some(format!("{name} was changed or is missing"));
                    next.store(want.len(), Ordering::Relaxed);
                    return;
                }
            });
        }
    });
    match wrong.into_inner().unwrap() {
        Some(w) => Err(w),
        None => Ok(want.len()),
    }
}

/// The installed app: checks the files this very build was made with.
pub fn verify(app: &Path, resources: &Path) -> Result<usize, String> {
    // The digest has to stand in the program as the text it is, once: Apple's signature changes program files of the app
    // part, and scripts/mac-sign.js then writes the digest of the new list over it. `black_box` keeps the compiler from
    // taking it apart.
    check(app, &resources.join("app.seal"), std::hint::black_box(SEAL))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn made(name: &str) -> (std::path::PathBuf, std::path::PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("akron-seal-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let app = dir.join("app");
        fs::create_dir_all(app.join("electron")).unwrap();
        fs::write(app.join("electron/license.js"), b"gate").unwrap();
        fs::write(app.join("package.json"), b"{}").unwrap();
        let text = format!("{}  electron/license.js\n{}  package.json\n", sha(b"gate"), sha(b"{}"));
        fs::write(dir.join("app.seal"), &text).unwrap();
        (app, dir.join("app.seal"), sha(text.as_bytes()))
    }

    #[test]
    fn a_whole_app_passes_and_every_change_is_found() {
        let (app, list, digest) = made("all");
        assert_eq!(check(&app, &list, &digest), Ok(2));
        fs::write(app.join(".DS_Store"), b"x").unwrap();
        assert_eq!(check(&app, &list, &digest), Ok(2), "what the Finder leaves behind is no change");

        fs::write(app.join("electron/license.js"), b"open").unwrap();
        assert!(check(&app, &list, &digest).unwrap_err().contains("electron/license.js"));
        fs::write(app.join("electron/license.js"), b"gate").unwrap();

        fs::write(app.join("electron/extra.js"), b"x").unwrap();
        assert!(check(&app, &list, &digest).unwrap_err().contains("extra.js"));
        fs::remove_file(app.join("electron/extra.js")).unwrap();

        fs::remove_file(app.join("package.json")).unwrap();
        assert!(check(&app, &list, &digest).unwrap_err().contains("package.json"));
        fs::write(app.join("package.json"), b"{}").unwrap();

        // A list rewritten to fit a changed file does not fit the digest in the program.
        fs::write(&list, format!("{}  package.json\n", sha(b"{}"))).unwrap();
        assert!(check(&app, &list, &digest).unwrap_err().contains("app.seal"));
        assert!(check(&app, &list, "").is_err(), "a build without a seal is refused");
        let _ = fs::remove_dir_all(app.parent().unwrap());
    }
}
