//! Test builds only (feature "drive"): a drag from the Finder without a mouse. WebKit gets the same messages as from
//! AppKit, with a pasteboard of its own name, so nobody's real drag is read or changed and no window comes to the front.
//!   system.tryDrop { w, step: enter | over | drop | end, x, y, paths }

use std::cell::{Cell, RefCell};
use std::sync::mpsc::channel;
use std::sync::Mutex;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_foundation::{NSArray, NSPoint, NSString, NSURL};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// The board of the drag that is under way; drops.rs reads that one instead of the system's.
pub static BOARD: Mutex<Option<String>> = Mutex::new(None);

struct Drag {
    board: Retained<AnyObject>,
    window: Retained<AnyObject>,
    at: Cell<NSPoint>,
}

define_class!(
    // SAFETY: NSObject asks nothing of its subclasses; the methods are those of NSDraggingInfo that WebKit sends.
    #[unsafe(super(NSObject))]
    #[thread_kind = AnyThread]
    #[name = "AkronTestDrag"]
    #[ivars = Drag]
    struct Info;
    impl Info {
        #[unsafe(method_id(draggingDestinationWindow))]
        fn window(&self) -> Retained<AnyObject> {
            self.ivars().window.clone()
        }
        #[unsafe(method_id(draggingPasteboard))]
        fn board(&self) -> Retained<AnyObject> {
            self.ivars().board.clone()
        }
        #[unsafe(method(draggingLocation))]
        fn at(&self) -> NSPoint {
            self.ivars().at.get()
        }
        #[unsafe(method(draggedImageLocation))]
        fn image_at(&self) -> NSPoint {
            self.ivars().at.get()
        }
        #[unsafe(method_id(draggedImage))]
        fn image(&self) -> Option<Retained<AnyObject>> {
            None
        }
        #[unsafe(method_id(draggingSource))]
        fn source(&self) -> Option<Retained<AnyObject>> {
            None // from another app
        }
        #[unsafe(method(draggingSourceOperationMask))]
        fn mask(&self) -> usize {
            1 | 2 | 4 | 16 // copy, link, generic, move: what the Finder offers
        }
        #[unsafe(method(draggingSequenceNumber))]
        fn number(&self) -> isize {
            1
        }
        #[unsafe(method(numberOfValidItemsForDrop))]
        fn valid(&self) -> isize {
            1
        }
        #[unsafe(method(setNumberOfValidItemsForDrop:))]
        fn set_valid(&self, _: isize) {}
        #[unsafe(method(animatesToDestination))]
        fn animates(&self) -> bool {
            false
        }
        #[unsafe(method(setAnimatesToDestination:))]
        fn set_animates(&self, _: bool) {}
        #[unsafe(method(draggingFormation))]
        fn formation(&self) -> isize {
            0
        }
        #[unsafe(method(setDraggingFormation:))]
        fn set_formation(&self, _: isize) {}
        /// WebKit asks here for files that a program only promises (macOS 27); these are real ones.
        #[unsafe(method(enumerateDraggingItemsWithOptions:forView:classes:searchOptions:usingBlock:))]
        fn each(&self, _: usize, _: *const AnyObject, _: *const AnyObject, _: *const AnyObject, _: *const AnyObject) {}
    }
);

thread_local! {
    static NOW: RefCell<Option<Retained<Info>>> = const { RefCell::new(None) };
}

pub fn step(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let text = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let (label, step) = (text("w"), text("step"));
    let point = NSPoint::new(a.get("x").and_then(Value::as_f64).unwrap_or(0.0), a.get("y").and_then(Value::as_f64).unwrap_or(0.0));
    let paths: Vec<String> = a.get("paths").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
    let window = app.get_webview_window(&label).ok_or("no such window")?;
    let ns_window = window.ns_window().map_err(|e| e.to_string())? as usize;
    let (tx, rx) = channel();
    window
        .with_webview(move |view| {
            // SAFETY: on the main thread, with the window and the web view of this app; the types are those of the headers.
            let r = unsafe {
                let view = &*view.inner().cast::<AnyObject>();
                NOW.with(|now| {
                    let nobody: *const AnyObject = std::ptr::null();
                    let at: NSPoint = msg_send![view, convertPoint: point, toView: nobody];
                    if step == "enter" {
                        let name = format!("akron-test-drag-{}", std::process::id());
                        let board: Retained<AnyObject> = msg_send![AnyClass::get(c"NSPasteboard").unwrap(), pasteboardWithName: &*NSString::from_str(&name)];
                        let _: isize = msg_send![&*board, clearContents];
                        let urls: Vec<_> = paths.iter().map(|p| NSURL::fileURLWithPath(&NSString::from_str(p))).collect();
                        let _: Bool = msg_send![&*board, writeObjects: &*NSArray::from_retained_slice(&urls)];
                        *BOARD.lock().unwrap() = Some(name);
                        let window = Retained::retain(ns_window as *mut AnyObject).unwrap();
                        let made = Info::alloc().set_ivars(Drag { board, window, at: Cell::new(at) });
                        let made: Retained<Info> = msg_send![super(made), init];
                        *now.borrow_mut() = Some(made);
                    }
                    let info = now.borrow().clone();
                    let Some(info) = info else { return Err("no drag is under way".to_string()) };
                    info.ivars().at.set(at);
                    Ok(match step.as_str() {
                        "enter" => {
                            let op: usize = msg_send![view, draggingEntered: &*info];
                            json!(op)
                        }
                        "over" => {
                            let op: usize = msg_send![view, draggingUpdated: &*info];
                            json!(op)
                        }
                        "drop" => {
                            let ready: Bool = msg_send![view, prepareForDragOperation: &*info];
                            let done: Bool = msg_send![view, performDragOperation: &*info];
                            let _: () = msg_send![view, concludeDragOperation: &*info];
                            json!(ready.as_bool() && done.as_bool())
                        }
                        _ => {
                            let _: () = msg_send![&*info.ivars().board, releaseGlobally];
                            *BOARD.lock().unwrap() = None;
                            now.borrow_mut().take();
                            json!(true)
                        }
                    })
                })
            };
            let _ = tx.send(r);
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|_| "the main thread did not answer")?
}
