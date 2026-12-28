//! Notifications with a click. `show` hands one over to the system; what becomes of it comes as the event
//! `notification {id, what, why}` with `what` = show | click | close | failed. The number is the caller's
//! (sidecar/electron-shim/areas/system/notifications.js), so nothing about a chat ever leaves the back end.
//! The system does the rest itself: macOS UserNotifications, Windows toasts, Linux org.freedesktop.Notifications.

use serde_json::{json, Value};
use tauri::AppHandle;

#[cfg_attr(windows, allow(dead_code))] // there everything stands in `xml`
pub struct Note {
    pub id: i32,
    pub title: String,
    pub subtitle: String,
    pub body: String,
    pub silent: bool,
    /// Linux: the picture beside the text (a file). Windows has it in `xml`.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub icon: String,
    /// Windows: the whole toast, as electron/notifications.js writes it.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub xml: String,
}

fn note(a: &Value) -> Result<Note, String> {
    let text = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let id = a.get("id").and_then(Value::as_i64).and_then(|n| i32::try_from(n).ok()).filter(|n| *n > 0);
    Ok(Note {
        id: id.ok_or("a notification needs a number")?,
        title: text("title"),
        subtitle: text("subtitle"),
        body: text("body"),
        silent: a.get("silent").and_then(Value::as_bool).unwrap_or(false),
        icon: text("icon"),
        xml: text("xml"),
    })
}

/// A test run, seen or not: nothing of it may reach the notification centre of the person at this computer. Nobody sits
/// at GitHub's machines. The back end hears "show", as if it had been shown; `system.tryClick` makes the click.
fn kept(var: impl Fn(&str) -> Option<String>) -> bool {
    var("GITHUB_ACTIONS").is_none() && (crate::host::unseen() || var("AKRON_TEST").as_deref() == Some("1"))
}

pub fn show(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let n = note(a)?;
    if kept(|k| std::env::var(k).ok()) {
        happened(n.id, "show", None);
        return Ok(json!({ "kept": true }));
    }
    system::show(app, n).map(|_| Value::Null)
}

/// Takes one away again, on the screen and in the system's list.
pub fn close(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let id = note(a)?.id;
    if kept(|k| std::env::var(k).ok()) {
        return Ok(Value::Null);
    }
    system::close(app, id).map(|_| Value::Null)
}

/// Every road from the system ends here, on whatever thread it comes in.
pub fn happened(id: i32, what: &str, why: Option<&str>) {
    crate::ops::event("system", "notification", json!({ "id": id, "what": what, "why": why }));
}

#[cfg(target_os = "macos")]
mod system {
    use std::ptr::NonNull;
    use std::sync::Once;

    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread};
    use objc2_foundation::{NSArray, NSBundle, NSError, NSObjectProtocol, NSSet, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification, UNNotificationCategory,
        UNNotificationCategoryOptions, UNNotificationDefaultActionIdentifier, UNNotificationDismissActionIdentifier,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNNotificationSettings, UNNotificationSound,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use tauri::AppHandle;

    use super::{happened, Note};

    /// Our notifications say when they were put away, too; only those of a category do.
    const KIND: &str = "akron";

    define_class!(
        // SAFETY: NSObject asks nothing of its subclasses, and this one holds nothing.
        #[unsafe(super(NSObject))]
        #[thread_kind = AnyThread]
        #[name = "AkronNotificationDelegate"]
        pub(super) struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            // Asked while the app is in front: without an answer macOS shows nothing. The back end has already decided.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn present(&self, _: &UNUserNotificationCenter, _: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
            }
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn answered(&self, _: &UNUserNotificationCenter, r: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                if let Some((id, what)) = read(&r.notification().request().identifier(), &r.actionIdentifier()) {
                    happened(id, what, None);
                }
                done.call(());
            }
        }
    );

    impl Delegate {
        pub(super) fn new() -> Retained<Self> {
            // SAFETY: plain init of NSObject.
            unsafe { msg_send![Self::alloc(), init] }
        }
    }

    /// The name of a notification for macOS. The process is in it, so that one of an earlier start is not taken for ours.
    pub(super) fn name(id: i32) -> String {
        format!("akron-{}-{id}", std::process::id())
    }
    pub(super) fn read(name: &NSString, action: &NSString) -> Option<(i32, &'static str)> {
        let id = name.to_string().strip_prefix(&format!("akron-{}-", std::process::id()))?.parse().ok()?;
        // SAFETY: two constants of the system.
        let (click, dismiss) = unsafe { (UNNotificationDefaultActionIdentifier, UNNotificationDismissActionIdentifier) };
        if action == click {
            Some((id, "click"))
        } else {
            (action == dismiss).then_some((id, "close"))
        }
    }

    /// macOS ends a process that asks for its notification centre without being an app, so that is asked first.
    fn center() -> Result<Retained<UNUserNotificationCenter>, String> {
        let bundle = NSBundle::mainBundle();
        if bundle.bundleIdentifier().is_none() || !bundle.bundlePath().to_string().ends_with(".app") {
            return Err("macOS shows notifications only for an app in a bundle".into());
        }
        let center = objc2::exception::catch(UNUserNotificationCenter::currentNotificationCenter)
            .map_err(|e| e.map_or("macOS gave no notification centre".into(), |e| format!("{e}")))?;
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            let delegate = Delegate::new();
            center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            std::mem::forget(delegate); // the centre does not hold it, and it is needed as long as the app runs
            let kind = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
                &NSString::from_str(KIND),
                &NSArray::new(),
                &NSArray::new(),
                UNNotificationCategoryOptions::CustomDismissAction,
            );
            center.setNotificationCategories(&NSSet::from_retained_slice(&[kind]));
        });
        Ok(center)
    }

    fn why(e: *mut NSError) -> Option<String> {
        // SAFETY: the system hands over a valid error or none.
        unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string())
    }

    fn deliver(n: &Note) {
        let center = match center() {
            Ok(c) => c,
            Err(e) => return happened(n.id, "failed", Some(&e)),
        };
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&n.title));
        content.setSubtitle(&NSString::from_str(&n.subtitle));
        content.setBody(&NSString::from_str(&n.body));
        content.setCategoryIdentifier(&NSString::from_str(KIND));
        if !n.silent {
            content.setSound(Some(&UNNotificationSound::defaultSound()));
        }
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&name(n.id)), &content, None);
        let id = n.id;
        let done = RcBlock::new(move |e: *mut NSError| match why(e) {
            None => happened(id, "show", None),
            Some(e) => happened(id, "failed", Some(&e)),
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
    }

    /// Asks for the permission the first time; the person may take as long as he likes, nobody waits for it here.
    /// Someone who switched our notifications off gets none: that is "close", not "failed", because for "failed" the
    /// back end takes another way (electron/notifications.js, fallbackMac).
    pub fn show(_: &AppHandle, n: Note) -> Result<(), String> {
        let center = center()?;
        let n = std::sync::Arc::new(n);
        let asked = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            // SAFETY: the system hands over valid settings.
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            if status == UNAuthorizationStatus::Denied {
                return happened(n.id, "close", None);
            }
            if status != UNAuthorizationStatus::NotDetermined {
                return deliver(&n);
            }
            let n = n.clone();
            let answer = RcBlock::new(move |yes: Bool, e: *mut NSError| match why(e) {
                Some(e) => happened(n.id, "failed", Some(&e)),
                None if yes.as_bool() => deliver(&n),
                None => happened(n.id, "close", None),
            });
            if let Ok(center) = self::center() {
                center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &answer);
            }
        });
        center.getNotificationSettingsWithCompletionHandler(&asked);
        Ok(())
    }

    pub fn close(_: &AppHandle, id: i32) -> Result<(), String> {
        center()?.removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&[NSString::from_str(&name(id))]));
        Ok(())
    }
}

#[cfg(windows)]
mod system {
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    use tauri::AppHandle;
    use windows::core::{HSTRING, PCWSTR};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    use windows::UI::Notifications::{ToastDismissalReason, ToastDismissedEventArgs, ToastFailedEventArgs, ToastNotification, ToastNotificationManager, ToastNotifier};

    use super::{happened, Note};

    /// A toast that nobody holds any more never says that it was clicked. The oldest go first.
    static SHOWN: Mutex<BTreeMap<u64, (i32, ToastNotification)>> = Mutex::new(BTreeMap::new());
    const MOST: usize = 50;
    /// The app user model id the back end named; none in a copy from the Store, which Windows knows by its package.
    static ID: Mutex<Option<String>> = Mutex::new(None);

    pub fn set_id(id: &str) -> Result<(), String> {
        let wide = HSTRING::from(id);
        // SAFETY: a text that ends with zero and lives until the call is over.
        unsafe { SetCurrentProcessExplicitAppUserModelID(PCWSTR(wide.as_ptr())) }.map_err(|e| e.to_string())?;
        *ID.lock().unwrap() = Some(id.to_string());
        Ok(())
    }

    fn notifier() -> windows::core::Result<ToastNotifier> {
        match &*ID.lock().unwrap() {
            Some(id) => ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(id)),
            None => ToastNotificationManager::CreateToastNotifier(),
        }
    }
    fn forget(id: i32) -> Option<ToastNotification> {
        let mut shown = SHOWN.lock().unwrap();
        let at = shown.iter().find(|(_, (n, _))| *n == id).map(|(at, _)| *at)?;
        shown.remove(&at).map(|(_, t)| t)
    }

    fn toast(n: &Note) -> windows::core::Result<()> {
        let id = n.id;
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(&n.xml))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        toast.SetTag(&HSTRING::from(id.to_string()))?;
        toast.Activated(&TypedEventHandler::new(move |_, _| {
            happened(id, "click", None);
            Ok(())
        }))?;
        toast.Dismissed(&TypedEventHandler::new(move |_, e: windows::core::Ref<ToastDismissedEventArgs>| {
            // One that merely ran out of time lies in the notification centre and may still be clicked there.
            if e.ok()?.Reason()? != ToastDismissalReason::TimedOut {
                forget(id);
                happened(id, "close", None);
            }
            Ok(())
        }))?;
        toast.Failed(&TypedEventHandler::new(move |_, e: windows::core::Ref<ToastFailedEventArgs>| {
            forget(id);
            happened(id, "failed", Some(&e.ok()?.ErrorCode()?.message()));
            Ok(())
        }))?;
        {
            let mut shown = SHOWN.lock().unwrap();
            let at = shown.last_key_value().map_or(0, |(at, _)| at + 1);
            shown.insert(at, (id, toast.clone()));
            while shown.len() > MOST {
                shown.pop_first();
            }
        }
        notifier()?.Show(&toast)
    }

    pub fn show(_: &AppHandle, n: Note) -> Result<(), String> {
        toast(&n).map_err(|e| {
            forget(n.id);
            e.message()
        })?;
        happened(n.id, "show", None);
        Ok(())
    }
    pub fn close(_: &AppHandle, id: i32) -> Result<(), String> {
        let Some(t) = forget(id) else { return Ok(()) };
        notifier().and_then(|n| n.Hide(&t)).map_err(|e| e.message())
    }
}

#[cfg(windows)]
pub use system::set_id;

#[cfg(target_os = "linux")]
mod system {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use gtk::gio::{self, prelude::*, BusType, Cancellable, DBusCallFlags, DBusConnection, DBusSignalFlags};
    use gtk::glib::{Variant, VariantTy};
    use tauri::AppHandle;

    use super::{happened, Note};

    const BUS: (&str, &str) = ("org.freedesktop.Notifications", "/org/freedesktop/Notifications");
    /// The server's number -> ours, for what is on the screen or in its list.
    static SHOWN: Mutex<Vec<(u32, i32)>> = Mutex::new(Vec::new());

    /// The connection stays open: GNOME takes a notification away as soon as its sender is gone. The signals come in on
    /// the main thread, where GTK's loop runs.
    fn bus(app: &AppHandle) -> Result<DBusConnection, String> {
        let bus = gio::bus_get_sync(BusType::Session, Cancellable::NONE).map_err(|e| e.message().to_string())?;
        static HEARD: Mutex<bool> = Mutex::new(false);
        let mut heard = HEARD.lock().unwrap();
        if !*heard {
            let (tx, rx) = std::sync::mpsc::channel();
            let b = bus.clone();
            app.run_on_main_thread(move || {
                for signal in ["ActionInvoked", "NotificationClosed"] {
                    // A subscription ends when it is dropped; these two stay as long as the app runs.
                    std::mem::forget(b.subscribe_to_signal(Some(BUS.0), Some(BUS.0), Some(signal), Some(BUS.1), None, DBusSignalFlags::NONE, |s| on_signal(s.signal_name, s.parameters)));
                }
                let _ = tx.send(());
            })
            .map_err(|e| e.to_string())?;
            rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "the main thread did not answer")?;
            *heard = true;
        }
        Ok(bus)
    }

    fn on_signal(name: &str, v: &Variant) {
        let Some(server) = v.try_child_value(0).and_then(|n| n.get::<u32>()) else { return };
        let mut shown = SHOWN.lock().unwrap();
        let Some(at) = shown.iter().position(|(n, _)| *n == server) else { return }; // that of another app
        let id = shown[at].1;
        let closed = name == "NotificationClosed";
        if closed {
            shown.remove(at);
        }
        drop(shown);
        happened(id, if closed { "close" } else { "click" }, None);
    }

    fn call(bus: &DBusConnection, method: &str, args: Option<&Variant>, answer: &str) -> Result<Variant, String> {
        let kind = VariantTy::new(answer).map_err(|e| e.to_string())?;
        bus.call_sync(Some(BUS.0), BUS.1, BUS.0, method, args, Some(kind), DBusCallFlags::NONE, 5000, Cancellable::NONE).map_err(|e| e.message().to_string())
    }

    /// Servers that read markup would swallow `a < b` and show nothing of a text with a stray `&`.
    pub(super) fn plain(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
    }

    pub fn show(app: &AppHandle, n: Note) -> Result<(), String> {
        let bus = bus(app)?;
        let can = call(&bus, "GetCapabilities", None, "(as)")?.try_child_value(0).and_then(|v| v.get::<Vec<String>>()).unwrap_or_default();
        let body = if can.iter().any(|c| c == "body-markup") { plain(&n.body) } else { n.body };
        let title = if n.subtitle.is_empty() { n.title } else { format!("{}: {}", n.title, n.subtitle) };
        let mut hints: HashMap<String, Variant> = HashMap::new();
        if let Some(entry) = desktop_entry() {
            hints.insert("desktop-entry".into(), entry.to_variant()); // GNOME and KDE take name, picture and the person's own rules from it
        }
        if n.silent {
            hints.insert("suppress-sound".into(), true.to_variant());
        }
        // The action named "default" is the click on the notification itself.
        let args = ("Akron Code", 0u32, n.icon, title, body, vec!["default", "Open"], hints, -1i32).to_variant();
        {
            // Held while it is sent: a very quick click then waits until the number is known.
            let mut shown = SHOWN.lock().unwrap();
            let server = call(&bus, "Notify", Some(&args), "(u)")?.try_child_value(0).and_then(|v| v.get::<u32>()).ok_or("the notification server gave no number")?;
            shown.push((server, n.id));
            if shown.len() > 100 {
                shown.remove(0);
            }
        }
        happened(n.id, "show", None);
        Ok(())
    }

    pub fn close(app: &AppHandle, id: i32) -> Result<(), String> {
        let server = SHOWN.lock().unwrap().iter().find(|(_, n)| *n == id).map(|(s, _)| *s);
        let Some(server) = server else { return Ok(()) };
        call(&bus(app)?, "CloseNotification", Some(&(server,).to_variant()), "()").map(|_| ())
    }

    /// The name of our menu entry, when there is one: a server that does not find it shows a grey cog instead of the picture.
    fn desktop_entry() -> Option<String> {
        let exe = std::env::current_exe().ok()?;
        gio::AppInfo::all().into_iter().find(|a| a.executable().is_some_and(|p| p.file_name() == exe.file_name())).and_then(|a| a.id()).map(|id| id.trim_end_matches(".desktop").to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notification_needs_its_number() {
        assert!(note(&json!({ "title": "t" })).is_err());
        assert!(note(&json!({ "id": 0 })).is_err());
        let n = note(&json!({ "id": 7, "title": "t", "body": "b" })).unwrap();
        assert_eq!((n.id, n.title.as_str(), n.body.as_str(), n.silent), (7, "t", "b", false));
    }

    #[test]
    fn a_test_run_shows_nothing_to_the_person_at_this_computer() {
        let with = |set: &'static [(&'static str, &'static str)]| kept(move |k| set.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string()));
        assert!(with(&[("AKRON_TEST", "1")]));
        assert!(!with(&[("AKRON_TEST", "1"), ("GITHUB_ACTIONS", "true")]));
        assert!(!with(&[]) || crate::host::unseen(), "a person's app shows them");
    }

    /// The real delegate gets the real message macOS sends on a click; only the answer object is made up, because the
    /// system gives nobody a way to make one.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_click_reaches_the_delegate_with_its_number() {
        use super::system::{name, read, Delegate};
        use block2::RcBlock;
        use objc2::rc::Retained;
        use objc2::runtime::NSObject;
        use objc2::{define_class, msg_send, AnyThread, DefinedClass};
        use objc2_foundation::NSString;
        use objc2_user_notifications::{UNMutableNotificationContent, UNNotificationDefaultActionIdentifier, UNNotificationDismissActionIdentifier, UNNotificationRequest};
        use std::sync::atomic::{AtomicU32, Ordering};
        use std::sync::Arc;

        define_class!(
            // SAFETY: NSObject asks nothing of its subclasses.
            #[unsafe(super(NSObject))]
            #[thread_kind = AnyThread]
            #[name = "AkronTestResponse"]
            #[ivars = Retained<UNNotificationRequest>]
            struct Response;
            impl Response {
                #[unsafe(method_id(notification))]
                fn notification(&self) -> Retained<Self> {
                    use objc2::Message;
                    self.retain() // answers `request` as well
                }
                #[unsafe(method_id(request))]
                fn request(&self) -> Retained<UNNotificationRequest> {
                    self.ivars().clone()
                }
                #[unsafe(method_id(actionIdentifier))]
                fn action(&self) -> Retained<NSString> {
                    unsafe { UNNotificationDefaultActionIdentifier }.into()
                }
            }
        );
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&name(41)), &UNMutableNotificationContent::new(), None);
        let made = Response::alloc().set_ivars(request);
        // SAFETY: plain init of NSObject; then the message with the types of the protocol (no centre is needed).
        let response: Retained<Response> = unsafe { msg_send![super(made), init] };
        let answered = Arc::new(AtomicU32::new(0));
        let count = answered.clone();
        let done = RcBlock::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
        });
        let delegate = Delegate::new();
        let _: () = unsafe { msg_send![&*delegate, userNotificationCenter: &*response, didReceiveNotificationResponse: &*response, withCompletionHandler: &*done] };
        assert_eq!(answered.load(Ordering::SeqCst), 1, "macOS waits for this answer");
        let (click, dismiss) = unsafe { (UNNotificationDefaultActionIdentifier, UNNotificationDismissActionIdentifier) };
        assert_eq!(read(&NSString::from_str(&name(41)), click), Some((41, "click")));
        assert_eq!(read(&NSString::from_str(&name(41)), dismiss), Some((41, "close")));
        assert_eq!(read(&NSString::from_str("akron-1-41"), click), None, "one of an earlier start is not ours");
        assert_eq!(read(&NSString::from_str(&name(41)), &NSString::from_str("other")), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn markup_in_a_text_stays_text() {
        assert_eq!(super::system::plain("a < b & c"), "a &lt; b &amp; c");
    }
}
