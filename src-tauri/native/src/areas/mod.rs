//! The list of areas. An area is one file next to this one and one line here; it has its own feature in Cargo.toml.
//! An area without operations is not there for Node, so the JavaScript version goes on working (electron/native).

use crate::call::Op;

macro_rules! areas {
    ($($(#[$cfg:meta])* $name:ident),* $(,)?) => {
        $( $(#[$cfg])* pub mod $name; )*
        const AREAS: &[(&str, &[Op])] = &[ $( $(#[$cfg])* (stringify!($name), $name::OPS), )* ];
    };
}

areas! {
    example,
    #[cfg(feature = "pty")] pty,         // terminals and running programs
    #[cfg(feature = "files")] files,     // watching, file tree, search
    #[cfg(feature = "db")] db,           // SQLite
    #[cfg(feature = "secrets")] secrets, // keys sealed by the system
    #[cfg(feature = "os")] os,           // idle time, permissions; Windows: login, links, toasts
    #[cfg(feature = "clipboard")] clipboard, // macOS and Windows; Linux needs a window system (src-tauri/src/ops/system)
    #[cfg(feature = "takeover")] takeover, // what the Electron version kept in Chromium's own files
    #[cfg(feature = "instance")] instance, // one copy at a time on one data folder
}

pub fn find(area: &str) -> Option<(&'static str, &'static [Op])> {
    AREAS.iter().find(|(n, ops)| *n == area && !ops.is_empty()).copied()
}

pub fn list() -> Vec<(&'static str, Vec<&'static str>)> {
    AREAS.iter().filter(|(_, ops)| !ops.is_empty()).map(|(n, ops)| (*n, ops.iter().map(|(o, _)| *o).collect())).collect()
}
