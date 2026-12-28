//! Links akron:// and helio:// from outside. A link may start the app: it is then there before the back end is, so it is
//! kept until the back end asks (`system.start`); later ones go to it at once, as the event `link`.
//! Windows and Linux hand a link over as an argument; the second copy they start passes it on (lib.rs, single instance).

use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::AppHandle;

/// `None` as soon as the back end has asked.
static KEPT: Mutex<Option<Vec<String>>> = Mutex::new(Some(Vec::new()));

/// macOS: the system asks this app to open these.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn opened(urls: Vec<String>) {
    let mut kept = KEPT.lock().unwrap();
    match kept.as_mut() {
        Some(k) => k.extend(urls),
        None => {
            drop(kept);
            urls.into_iter().for_each(|u| crate::ops::event("system", "link", json!(u)));
        }
    }
}

/// What came before the back end was there, and whether this copy may enter itself in the system at all (`enter`).
pub fn start(app: &AppHandle, enter: bool) -> Value {
    let kept = KEPT.lock().unwrap().take().unwrap_or_default();
    json!({ "links": kept, "argv": std::env::args().skip(1).collect::<Vec<_>>(), "enter": enter, "unseen": crate::host::unseen(), "id": app.config().identifier })
}

/// macOS knows our schemes from the app's Info.plist. This settles who gets them when several apps want the same one.
#[cfg(target_os = "macos")]
pub fn claim(scheme: &str) -> Result<Value, String> {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSBundle, NSString, NSURL};

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {}

    if scheme.is_empty() || !scheme.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') {
        return Err("not a scheme".into());
    }
    let ours = NSBundle::mainBundle();
    let id = ours.bundleIdentifier().ok_or("not an app in a bundle")?;
    let class = AnyClass::get(c"NSWorkspace").ok_or("no NSWorkspace")?;
    let probe = NSURL::URLWithString(&NSString::from_str(&format!("{scheme}://x"))).ok_or("not a scheme")?;
    // SAFETY: messages of NSWorkspace with the argument types its header gives; the last one is asked for first.
    unsafe {
        let space: Retained<AnyObject> = msg_send![class, sharedWorkspace];
        let now: Option<Retained<NSURL>> = msg_send![&*space, URLForApplicationToOpenURL: &*probe];
        if now.and_then(|u| NSBundle::bundleWithURL(&u)).and_then(|b| b.bundleIdentifier()).is_some_and(|b| b == id) {
            return Ok(json!({ "ours": true }));
        }
        let can: Bool = msg_send![&*space, respondsToSelector: sel!(setDefaultApplicationAtURL:toOpenURLsWithScheme:completionHandler:)];
        if !can.as_bool() {
            return Ok(json!({ "ours": false })); // macOS 11: the Info.plist has to do
        }
        let none: *const AnyObject = std::ptr::null();
        let _: () = msg_send![&*space, setDefaultApplicationAtURL: &*ours.bundleURL(), toOpenURLsWithScheme: &*NSString::from_str(scheme), completionHandler: none.cast::<block2::Block<dyn Fn()>>()];
    }
    Ok(json!({ "ours": true }))
}

/// Windows: a registry entry, written by the back end (electron/native/os.js). Linux: the menu entry of the package names
/// the schemes, and electron/app-system.js writes one for an AppImage.
#[cfg(not(target_os = "macos"))]
pub fn claim(_: &str) -> Result<Value, String> {
    Ok(json!({ "ours": false }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_wait_for_the_back_end_and_are_given_once() {
        opened(vec!["akron://one".into()]);
        opened(vec!["helio://two".into()]);
        let kept = KEPT.lock().unwrap().take();
        assert_eq!(kept, Some(vec!["akron://one".to_string(), "helio://two".to_string()]));
        opened(vec!["akron://later".into()]); // goes out as an event; nothing is kept any more
        assert_eq!(*KEPT.lock().unwrap(), None);
    }
}
