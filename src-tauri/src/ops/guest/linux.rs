//! Guests on Linux: WebKitGTK views of their own over the app's page, in a `gtk::Overlay`. The contract is that of
//! mac.rs. Written and type-checked, not tried on a running Linux yet.
//!
//! What differs from macOS: WebKitGTK does not say whether a load belongs to the main frame, so every load that is no
//! plain web address is asked about; a local page may load other local files beside itself, not only those of its project.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use base64::Engine;
use gtk::prelude::*;
use gtk::{cairo, gdk, gio, glib};
use javascriptcore::ValueExt;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use webkit2gtk::*;

const LONG: Duration = Duration::from_secs(30);
const WORLD: &str = "akron";
static APP: OnceLock<AppHandle> = OnceLock::new();

thread_local! {
    static GUESTS: RefCell<HashMap<u64, Rc<Guest>>> = RefCell::new(HashMap::new());
    static WAITING: RefCell<HashMap<u64, (u64, Waiting)>> = RefCell::new(HashMap::new());
    static NEXT: Cell<u64> = const { Cell::new(1) };
    static STORES: RefCell<HashMap<String, WebContext>> = RefCell::new(HashMap::new());
    static DOWNLOADS: RefCell<HashMap<u64, (u64, Download)>> = RefCell::new(HashMap::new());
}

struct Guest {
    id: u64,
    main: webkit2gtk::WebView, // the page of the app's window
    frame: gtk::Layout,        // the place of the tag; it cuts off what is outside of it
    view: webkit2gtk::WebView,
    placed: Cell<u64>,
    size: Cell<(i32, i32)>,
    stretched: Cell<bool>,
    seen: RefCell<Option<cairo::Region>>, // what is drawn of it, when something of the app lies over it
    expect: RefCell<Option<String>>,
    /// The load that the app started is still under way.
    mine: Cell<bool>,
    going: Cell<bool>,
    failed: Cell<bool>,
    own_page: Cell<bool>,
    no: Cell<u64>, // the back end's number of the load
    at: RefCell<String>,
    inspected: Cell<bool>,
}

/// A question that the back end answers; until then WebKit holds the page.
enum Waiting {
    Go(PolicyDecision),
    Script(ScriptDialog),
    Files(FileChooserRequest),
    Media(PermissionRequest),
    SaveAs(Download),
}

impl Waiting {
    fn settle(self, v: Option<&Value>) {
        let yes = v.and_then(Value::as_bool).unwrap_or(false);
        match self {
            Waiting::Go(d) => match v.and_then(Value::as_str) {
                Some("allow") => d.use_(),
                Some("download") => d.download(),
                _ => d.ignore(),
            },
            Waiting::Script(d) => {
                match d.dialog_type() {
                    ScriptDialogType::Confirm | ScriptDialogType::BeforeUnloadConfirm => d.confirm_set_confirmed(yes),
                    ScriptDialogType::Prompt => {
                        if let Some(t) = v.and_then(Value::as_str) {
                            d.prompt_set_text(t);
                        }
                    }
                    _ => {}
                }
                d.close();
            }
            Waiting::Files(r) => match v.and_then(Value::as_array).filter(|l| !l.is_empty()) {
                Some(l) => r.select_files(&l.iter().filter_map(Value::as_str).collect::<Vec<_>>()),
                None => r.cancel(),
            },
            Waiting::Media(r) => {
                if yes {
                    r.allow();
                } else {
                    r.deny();
                }
            }
            Waiting::SaveAs(d) => match v.and_then(Value::as_str) {
                Some(p) => d.set_destination(p),
                None => d.cancel(),
            },
        }
    }
}

fn number() -> u64 {
    NEXT.with(|n| n.replace(n.get() + 1))
}
fn tell(id: u64, e: &str, v: Value) {
    crate::ops::event("guest", "ev", json!({ "id": id, "e": e, "v": v }));
}
fn ask(id: u64, kind: &str, w: Waiting, mut v: Value) {
    let n = number();
    WAITING.with(|l| l.borrow_mut().insert(n, (id, w)));
    v["n"] = json!(n);
    v["kind"] = json!(kind);
    tell(id, "ask", v);
}
fn guest(id: u64) -> Option<Rc<Guest>> {
    GUESTS.with(|g| g.borrow().get(&id).cloned())
}
fn num(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
fn origin(u: &str) -> String {
    tauri::Url::parse(u).map(|u| format!("{}://{}{}", u.scheme(), u.host_str().unwrap_or(""), u.port().map(|p| format!(":{p}")).unwrap_or_default())).unwrap_or_default()
}
fn same_address(a: &str, b: &str) -> bool {
    a.trim_end_matches('/') == b.trim_end_matches('/')
}
/// x, y, width, height of a list, in the pixels of the window.
fn rect(v: &Value, scale: f64) -> cairo::RectangleInt {
    let at = |i: usize| v.get(i).and_then(Value::as_f64).unwrap_or(0.0) * scale;
    let (x, y) = (at(0).round(), at(1).round());
    cairo::RectangleInt::new(x as i32, y as i32, ((at(0) + at(2)).round() - x).max(0.0) as i32, ((at(1) + at(3)).round() - y).max(0.0) as i32)
}

fn within(a: &cairo::RectangleInt, b: &cairo::RectangleInt) -> cairo::RectangleInt {
    let (x, y) = (a.x().max(b.x()), a.y().max(b.y()));
    cairo::RectangleInt::new(x, y, (a.x() + a.width()).min(b.x() + b.width()) - x, (a.y() + a.height()).min(b.y() + b.height()) - y)
}
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(LONG).map_err(|_| "the window did not answer".to_string())?
}
fn with(app: &AppHandle, id: u64, f: impl FnOnce(&Rc<Guest>) -> Result<Value, String> + Send + 'static) -> Result<Value, String> {
    on_main(app, move || match guest(id) {
        Some(g) => f(&g),
        None => Err("the page is gone".into()),
    })
}

pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    let _ = APP.set(app.clone());
    let id = a.get("id").and_then(Value::as_u64).unwrap_or(0);
    let a = a.clone();
    match name {
        "create" => create(app, id, a),
        "destroy" => on_main(app, move || {
            destroy(id);
            Ok(Value::Null)
        }),
        "place" => with(app, id, move |g| {
            place(g, &a);
            Ok(Value::Null)
        }),
        "load" => with(app, id, move |g| {
            let url = text(&a, "url");
            g.no.set(a.get("no").and_then(Value::as_u64).unwrap_or(0));
            g.own_page.set(false);
            g.failed.set(false);
            g.going.set(true);
            g.mine.set(true);
            *g.expect.borrow_mut() = Some(url.to_string());
            g.view.load_uri(url);
            Ok(Value::Null)
        }),
        "show" => with(app, id, move |g| {
            g.own_page.set(true);
            g.going.set(false);
            *g.at.borrow_mut() = text(&a, "url").to_string();
            g.view.load_alternate_html(text(&a, "html"), text(&a, "url"), None);
            Ok(Value::Null)
        }),
        "move" => with(app, id, move |g| {
            match text(&a, "to") {
                "back" => g.view.go_back(),
                "forward" => g.view.go_forward(),
                "reload" => g.view.reload(),
                "fresh" => g.view.reload_bypass_cache(),
                _ => g.view.stop_loading(),
            }
            Ok(Value::Null)
        }),
        "answer" => on_main(app, move || {
            let n = a.get("n").and_then(Value::as_u64).unwrap_or(0);
            let w = WAITING.with(|l| l.borrow_mut().remove(&n));
            if let Some((_, w)) = w {
                w.settle(a.get("v"));
            }
            Ok(Value::Null)
        }),
        "eval" => with(app, id, move |g| {
            eval(g, &a);
            Ok(Value::Null)
        }),
        "picture" => picture(app, id, a),
        "stretch" => with(app, id, move |g| {
            let (w, h) = (num(&a, "w") as i32, num(&a, "h") as i32);
            g.stretched.set(w > 0 && h > 0);
            let (w, h) = if g.stretched.get() { (w, h) } else { g.size.get() };
            g.view.set_size_request(w, h);
            Ok(Value::Null)
        }),
        "zoom" => with(app, id, move |g| {
            g.view.set_zoom_level(num(&a, "f").clamp(0.25, 5.0));
            Ok(Value::Null)
        }),
        "focus" => with(app, id, move |g| {
            let ok = g.main.has_focus() && g.frame.is_visible(); // only from the app's own page, while the person is there
            if ok {
                g.view.grab_focus();
            }
            Ok(json!(ok))
        }),
        "edit" => with(app, id, move |g| {
            let what = match text(&a, "do") {
                "copy" => "Copy",
                "cut" => "Cut",
                "paste" => "Paste",
                "selectAll" => "SelectAll",
                "undo" => "Undo",
                "redo" => "Redo",
                _ => return Err("unknown edit".into()),
            };
            g.view.execute_editing_command(what);
            Ok(Value::Null)
        }),
        "devtools" => with(app, id, move |g| {
            let Some(i) = g.view.inspector() else { return Ok(json!({ "open": false })) };
            match a.get("open").and_then(Value::as_bool) {
                Some(true) if crate::host::unseen() => return Err("not in an unseen run".into()),
                Some(true) => {
                    i.show();
                    i.detach();
                    g.inspected.set(true);
                }
                Some(false) => i.close(),
                None => {}
            }
            Ok(json!({ "open": g.inspected.get() }))
        }),
        "save" => with(app, id, move |g| {
            g.view.download_uri(text(&a, "url")); // `download-started` of its store takes it from there
            Ok(Value::Null)
        }),
        "stopSave" => on_main(app, move || {
            let n = a.get("save").and_then(Value::as_u64).unwrap_or(0);
            if let Some((_, d)) = DOWNLOADS.with(|l| l.borrow().get(&n).cloned()) {
                d.cancel();
            }
            Ok(Value::Null)
        }),
        "cookie" => cookie(app, a),
        "clear" => clear(app, a),
        "state" => with(app, id, move |g| Ok(state_of(&g.view))),
        _ => Err(format!("not available in the Tauri build yet: guest.{name}")),
    }
}

/// A store of its own for each partition, in a folder of its own; without "persist:" it is gone at the end.
fn store(app: &AppHandle, partition: &str) -> Result<WebContext, String> {
    if let Some(s) = STORES.with(|l| l.borrow().get(partition).cloned()) {
        return Ok(s);
    }
    let ctx = if let Some(name) = partition.strip_prefix("persist:") {
        let name: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
        let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("guests").join(name);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let data = WebsiteDataManager::builder().base_data_directory(dir.to_string_lossy().as_ref()).base_cache_directory(dir.join("cache").to_string_lossy().as_ref()).build();
        if let Some(c) = data.cookie_manager() {
            c.set_persistent_storage(&dir.join("cookies.sqlite").to_string_lossy(), CookiePersistentStorage::Sqlite);
        }
        WebContext::builder().website_data_manager(&data).build()
    } else {
        WebContext::new_ephemeral()
    };
    ctx.connect_download_started(|_, d| started_download(d));
    STORES.with(|l| l.borrow_mut().insert(partition.to_string(), ctx.clone()));
    Ok(ctx)
}

fn started_download(d: &Download) {
    let of = d.web_view().and_then(|v| GUESTS.with(|l| l.borrow().values().find(|g| g.view == v).map(|g| g.id)));
    let Some(id) = of else {
        d.cancel();
        return;
    };
    let n = number();
    DOWNLOADS.with(|l| l.borrow_mut().insert(n, (id, d.clone())));
    let ended = Rc::new(Cell::new(false));
    d.connect_decide_destination(move |d, name| {
        let r = d.response();
        let v = json!({
            "save": n, "url": d.request().and_then(|r| r.uri()).map(|u| u.to_string()), "name": name,
            "size": r.as_ref().map(|r| r.content_length()).unwrap_or(0), "mime": r.and_then(|r| r.mime_type()).map(|m| m.to_string()),
        });
        ask(id, "save", Waiting::SaveAs(d.clone()), v);
        true // the place is given later, by the answer
    });
    let over = ended.clone();
    d.connect_failed(move |_, e| {
        if !over.replace(true) {
            tell(id, "saved", json!({ "save": n, "ok": false, "text": e.message() }));
        }
    });
    d.connect_finished(move |_| {
        if !ended.replace(true) {
            tell(id, "saved", json!({ "save": n, "ok": true }));
        }
        DOWNLOADS.with(|l| l.borrow_mut().remove(&n));
    });
}

fn create(app: &AppHandle, id: u64, a: Value) -> Result<Value, String> {
    let win = app.get_webview_window(text(&a, "label")).ok_or("the window is gone")?;
    let (tx, rx) = mpsc::channel();
    let app = app.clone();
    win.with_webview(move |pw| {
        let _ = tx.send(add(&app, id, pw.inner(), &a));
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(LONG).map_err(|_| "the window did not answer".to_string())??;
    Ok(Value::Null)
}

/// The app's page stands in a box; the first guest puts an overlay in between.
fn overlay_of(main: &webkit2gtk::WebView) -> Result<gtk::Overlay, String> {
    let up = main.parent().ok_or("the window has no place for a page")?;
    let up = match up.downcast::<gtk::Overlay>() {
        Ok(o) => return Ok(o),
        Err(up) => up,
    };
    let bx = up.downcast::<gtk::Box>().map_err(|_| "the window's page stands in no box")?;
    let (expand, fill, padding, _) = bx.query_child_packing(main);
    let at = bx.child_position(main);
    let over = gtk::Overlay::new();
    bx.remove(main);
    over.add(main);
    bx.pack_start(&over, expand, fill, padding);
    bx.reorder_child(&over, at);
    over.show();
    main.grab_focus();
    Ok(over)
}

fn add(app: &AppHandle, id: u64, main: webkit2gtk::WebView, a: &Value) -> Result<(), String> {
    let ctx = store(app, text(a, "partition"))?;
    let over = overlay_of(&main)?;
    let ucm = UserContentManager::new();
    let all = UserContentInjectedFrames::AllFrames;
    ucm.add_script(&UserScript::for_world(text(a, "side"), all, UserScriptInjectionTime::Start, WORLD, &[], &[]));
    ucm.add_script(&UserScript::new(text(a, "page"), all, UserScriptInjectionTime::Start, &[], &[]));
    ucm.add_script(&UserScript::for_world(text(a, "ready"), UserContentInjectedFrames::TopFrame, UserScriptInjectionTime::End, WORLD, &[], &[]));
    ucm.connect_script_message_received(Some("akron"), move |_, r| {
        if guest(id).is_some_and(|g| g.own_page.get()) {
            return;
        }
        if let Some(v) = r.js_value().filter(|v| v.is_string()) {
            // The script at the end of a page runs in the main frame only; WebKitGTK does not name the frame of a message.
            tell(id, "msg", json!({ "m": v.to_string(), "main": true }));
        }
    });
    if !ucm.register_script_message_handler_in_world("akron", WORLD) {
        return Err("no way for the page's log".into());
    }
    let set = Settings::builder()
        .enable_developer_extras(true)
        .javascript_can_open_windows_automatically(false)
        .javascript_can_access_clipboard(false)
        .media_playback_requires_user_gesture(false)
        .enable_back_forward_navigation_gestures(false)
        .enable_media_stream(true)
        .build();
    let view = WebView::builder().web_context(&ctx).user_content_manager(&ucm).settings(&set).build();
    let frame = gtk::Layout::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    frame.set_halign(gtk::Align::Start);
    frame.set_valign(gtk::Align::Start);
    frame.put(&view, 0, 0);
    view.show();
    over.add_overlay(&frame); // stays hidden until the page has said where it stands
    // GTK puts a window of its own around the frame. A click in a hole must fall through that one too, down to the app's page.
    over.set_overlay_pass_through(&frame, true);
    let g = Rc::new(Guest {
        id, main, frame, view,
        placed: Cell::new(0), size: Cell::new((0, 0)), stretched: Cell::new(false), seen: RefCell::new(None), expect: RefCell::new(None), mine: Cell::new(false),
        going: Cell::new(false), failed: Cell::new(false), own_page: Cell::new(false), no: Cell::new(0), at: RefCell::new(String::new()), inspected: Cell::new(false),
    });
    listen(&g);
    let own = Rc::downgrade(&g);
    g.frame.connect_draw(move |frame, cr| {
        let Some(g) = own.upgrade() else { return glib::Propagation::Proceed };
        let Some(r) = g.seen.borrow().clone() else { return glib::Propagation::Proceed };
        for i in 0..r.num_rectangles() {
            let r = r.rectangle(i);
            cr.rectangle(r.x().into(), r.y().into(), r.width().into(), r.height().into());
        }
        cr.clip();
        // GTK takes back what one handler has set before the next one runs. So the page is drawn from here, and nobody draws it again.
        frame.propagate_draw(&g.view, cr);
        glib::Propagation::Stop
    });
    GUESTS.with(|l| l.borrow_mut().insert(id, g));
    Ok(())
}

fn address(v: &WebView) -> String {
    v.uri().map(|u| u.to_string()).unwrap_or_default()
}
fn state_of(v: &WebView) -> Value {
    json!({ "url": address(v), "title": v.title().map(|t| t.to_string()).unwrap_or_default(), "loading": v.is_loading(), "back": v.can_go_back(), "fwd": v.can_go_forward() })
}

fn listen(g: &Rc<Guest>) {
    let id = g.id;
    let v = &g.view;
    // Everything here looks the guest up by its number: a signal must not keep it alive.
    let on = move |f: &dyn Fn(&Guest)| {
        if let Some(g) = guest(id) {
            f(&g);
        }
    };
    v.connect_decide_policy(move |v, d, t| guest(id).is_none_or(|g| decide(&g, v, d, t)));
    v.connect_create(move |_, a| {
        tell(id, "popup", json!({ "url": a.request().and_then(|r| r.uri()).map(|u| u.to_string()).unwrap_or_default() }));
        None // never a window of WebKit's own: the pane opens a tab
    });
    v.connect_load_changed(move |v, e| {
        on(&|g| {
            let url = json!({ "url": address(v) });
            match e {
                LoadEvent::Started => {
                    g.going.set(true);
                    g.failed.set(false);
                    if !g.own_page.get() {
                        tell(id, "start", url);
                    }
                }
                LoadEvent::Redirected if !g.own_page.get() => tell(id, "redirect", url),
                LoadEvent::Committed => {
                    g.going.set(false);
                    *g.at.borrow_mut() = address(v);
                    if !g.own_page.get() {
                        tell(id, "commit", url);
                    }
                }
                LoadEvent::Finished => {
                    g.going.set(false);
                    if g.own_page.replace(false) {
                        tell(id, "shown", Value::Null);
                    } else if !g.failed.replace(false) {
                        tell(id, "finish", json!({ "url": address(v), "mine": g.mine.replace(false), "no": g.no.get() }));
                    }
                }
                _ => {}
            }
        });
    });
    let failed = move |url: &str, e: LoadEvent, code: i32, domain: &str, text: &str| {
        on(&|g| {
            g.failed.set(true);
            g.going.set(false);
            if !g.own_page.get() {
                tell(id, "fail", json!({ "url": url, "code": code, "domain": domain, "text": text, "early": e != LoadEvent::Committed, "mine": g.mine.replace(false), "no": g.no.get() }));
            }
        });
        true // no page of WebKit's own
    };
    v.connect_load_failed(move |_, e, url, err| {
        let (code, domain) = error_name(err);
        failed(url, e, code, domain, err.message())
    });
    v.connect_load_failed_with_tls_errors(move |_, url, _, _| failed(url, LoadEvent::Started, -1202, "NSURLErrorDomain", "the certificate is not trusted"));
    v.connect_web_process_terminated(move |_, _| {
        on(&|g| {
            g.going.set(false);
            g.own_page.set(false);
            tell(id, "gone", Value::Null);
        })
    });
    let changed = move |v: &WebView, key: &str| {
        on(&|g| {
            let url = address(v);
            if key == "URL" && !g.going.get() && !g.own_page.get() && !url.is_empty() && !g.at.borrow().is_empty() && *g.at.borrow() != url {
                *g.at.borrow_mut() = url.clone();
                tell(id, "moved", json!({ "url": url }));
            }
            tell(id, "state", json!({ "k": key, "own": g.own_page.get(), "s": state_of(v) }));
        })
    };
    v.connect_uri_notify(move |v| changed(v, "URL"));
    v.connect_title_notify(move |v| changed(v, "title"));
    v.connect_is_loading_notify(move |v| changed(v, "loading"));
    if let Some(l) = v.back_forward_list() {
        let view = v.downgrade();
        l.connect_local("changed", false, move |_| {
            if let Some(v) = view.upgrade() {
                changed(&v, "canGoBack");
            }
            None
        });
    }
    v.connect_script_dialog(move |v, d| {
        let kind = match d.dialog_type() {
            ScriptDialogType::Alert => "alert",
            ScriptDialogType::Prompt => "prompt",
            _ => "confirm",
        };
        ask(id, kind, Waiting::Script(d.clone()), json!({ "text": d.message().map(|m| m.to_string()).unwrap_or_default(), "host": origin(&address(v)) }));
        true
    });
    v.connect_permission_request(move |v, r| {
        match r.downcast_ref::<UserMediaPermissionRequest>() {
            Some(m) => {
                let t = match (m.is_for_video_device(), m.is_for_audio_device()) {
                    (true, true) => 2,
                    (true, false) => 0,
                    _ => 1,
                };
                ask(id, "media", Waiting::Media(r.clone()), json!({ "host": origin(&address(v)), "type": t }));
            }
            None => r.deny(), // place, notifications, keys for protected films, the list of devices
        }
        true
    });
    v.connect_run_file_chooser(move |v, r| {
        ask(id, "files", Waiting::Files(r.clone()), json!({ "many": r.selects_multiple(), "folders": false, "host": origin(&address(v)) }));
        true
    });
    v.connect_context_menu(|_, _, _, _| true); // the app shows its own (electron/main.js, attachContextMenu)
    v.connect_focus_in_event(move |_, _| {
        tell(id, "focus", Value::Null);
        glib::Propagation::Proceed
    });
    v.connect_focus_out_event(move |_, _| {
        tell(id, "blur", Value::Null);
        glib::Propagation::Proceed
    });
    if let Some(i) = v.inspector() {
        i.connect_closed(move |_| on(&|g| g.inspected.set(false)));
    }
}

/// WebKitGTK's and GLib's errors under the numbers of macOS, which the back end knows.
fn error_name(e: &glib::Error) -> (i32, &'static str) {
    const NS: &str = "NSURLErrorDomain";
    if let Some(n) = e.kind::<NetworkError>() {
        return match n {
            NetworkError::Cancelled => (-999, NS),
            NetworkError::UnknownProtocol => (-1002, NS),
            NetworkError::FileDoesNotExist => (-1100, NS),
            _ => (-1, NS),
        };
    }
    if e.matches(PolicyError::FrameLoadInterruptedByPolicyChange) {
        return (102, "WebKitErrorDomain");
    }
    if e.kind::<gio::ResolverError>().is_some() {
        return (-1003, NS);
    }
    match e.kind::<gio::IOErrorEnum>() {
        Some(gio::IOErrorEnum::ConnectionRefused) => (-1004, NS),
        Some(gio::IOErrorEnum::TimedOut) => (-1001, NS),
        Some(gio::IOErrorEnum::HostUnreachable | gio::IOErrorEnum::NetworkUnreachable) => (-1009, NS),
        Some(gio::IOErrorEnum::BrokenPipe) => (-1005, NS),
        Some(gio::IOErrorEnum::Cancelled) => (-999, NS),
        _ => (-1, NS),
    }
}

/// Every load of a guest passes here first. `true` says that it is decided, now or later.
fn decide(g: &Guest, view: &WebView, d: &PolicyDecision, t: PolicyDecisionType) -> bool {
    if let Some(r) = d.downcast_ref::<ResponsePolicyDecision>() {
        let resp = r.response();
        let main = r.is_main_frame_main_resource();
        let attached = resp.as_ref().and_then(|r| r.http_headers()).and_then(|h| h.one("Content-Disposition")).is_some_and(|c| c.trim_start().to_ascii_lowercase().starts_with("attachment"));
        if !g.own_page.get() {
            if let Some(resp) = &resp {
                tell(g.id, "response", json!({ "url": resp.uri().map(|u| u.to_string()), "status": resp.status_code(), "main": main }));
            }
        }
        if attached || (main && !r.is_mime_type_supported()) {
            d.download();
        } else {
            d.use_();
        }
        return true;
    }
    let Some(act) = d.downcast_ref::<NavigationPolicyDecision>().and_then(|n| n.navigation_action()) else {
        d.ignore();
        return true;
    };
    let mut act = act;
    let req = act.request();
    let url = req.as_ref().and_then(|r| r.uri()).map(|u| u.to_string()).unwrap_or_default();
    let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
    let web = scheme == "http" || scheme == "https";
    let kind = act.navigation_type();
    let clicked = kind == NavigationType::LinkClicked;
    let ctrl = act.modifiers() & gdk::ModifierType::CONTROL_MASK.bits() != 0;
    if t == PolicyDecisionType::NewWindowAction || (clicked && web && (ctrl || act.mouse_button() == 2)) {
        if web || scheme == "about" {
            tell(g.id, "popup", json!({ "url": url }));
        }
        d.ignore();
        return true;
    }
    let expected = g.expect.borrow().as_deref().is_some_and(|e| same_address(e, &url));
    if expected {
        *g.expect.borrow_mut() = None;
    }
    let here = address(view);
    let same_page = url.contains('#') && url.split('#').next() == here.split('#').next();
    let again = matches!(kind, NavigationType::BackForward | NavigationType::Reload);
    // data: at the top is refused by WebKit itself (allow-top-navigation-to-data-urls is off); in a frame it is allowed.
    if g.own_page.get() || expected || same_page || matches!(scheme.as_str(), "about" | "data" | "blob") || (web && again) {
        d.use_();
        return true;
    }
    if !web && scheme != "file" {
        d.ignore(); // mailto:, other apps' schemes, the app's own
        return true;
    }
    let v = json!({
        "url": url, "main": true, "redirect": act.is_redirect(), "save": false, "from": origin(&here), "clicked": clicked, "again": again,
        "method": req.and_then(|r| r.http_method()).map(|m| m.to_string()).unwrap_or_default(),
    });
    ask(g.id, "go", Waiting::Go(d.clone()), v);
    true
}

fn destroy(id: u64) {
    let Some(g) = GUESTS.with(|l| l.borrow_mut().remove(&id)) else { return };
    let had = g.view.has_focus();
    let open: Vec<Waiting> = WAITING.with(|l| {
        let mut l = l.borrow_mut();
        let mine: Vec<u64> = l.iter().filter(|(_, (of, _))| *of == id).map(|(n, _)| *n).collect();
        mine.iter().filter_map(|n| l.remove(n)).map(|(_, w)| w).collect()
    });
    for w in open {
        w.settle(None);
    }
    let saves: Vec<Download> = DOWNLOADS.with(|l| {
        let mut l = l.borrow_mut();
        let mine: Vec<u64> = l.iter().filter(|(_, (of, _))| *of == id).map(|(n, _)| *n).collect();
        mine.iter().filter_map(|n| l.remove(n)).map(|(_, d)| d).collect()
    });
    for d in saves {
        d.cancel();
    }
    g.view.stop_loading();
    // SAFETY: nothing else holds this widget; GTK takes it out of the window and lets it go.
    unsafe { g.frame.destroy() };
    if had {
        g.main.grab_focus();
    }
}

/// See mac.rs. The numbers come in the CSS pixels of the app's page; GTK counts in the same, times the page's zoom.
fn place(g: &Guest, a: &Value) {
    let no = a.get("no").and_then(Value::as_u64).unwrap_or(0);
    if no < g.placed.get() {
        return;
    }
    g.placed.set(no);
    let vw = num(a, "vw");
    let scale = if vw > 0.0 { f64::from(g.main.allocated_width()) / vw } else { 1.0 };
    let seen = rect(a.get("clip").unwrap_or(&Value::Null), scale);
    if !a.get("shown").and_then(Value::as_bool).unwrap_or(false) || seen.width() < 1 || seen.height() < 1 {
        if g.frame.is_visible() {
            if g.view.has_focus() {
                g.main.grab_focus();
            }
            g.frame.hide();
        }
        return;
    }
    let whole = rect(a.get("box").unwrap_or(&Value::Null), scale);
    g.frame.set_margin_start(seen.x());
    g.frame.set_margin_top(seen.y());
    g.frame.set_size_request(seen.width(), seen.height());
    g.frame.move_(&g.view, whole.x() - seen.x(), whole.y() - seen.y());
    g.size.set((whole.width(), whole.height()));
    if !g.stretched.get() {
        g.view.set_size_request(whole.width(), whole.height());
    }
    g.frame.show();
    let Some(win) = g.frame.window() else { return };
    let holes: Vec<_> = a.get("holes").and_then(Value::as_array).map(|l| l.iter().map(|h| rect(h, scale)).collect()).unwrap_or_default();
    let shape = cairo::Region::create_rectangle(&cairo::RectangleInt::new(0, 0, seen.width(), seen.height()));
    for h in &holes {
        let _ = shape.subtract_rectangle(&cairo::RectangleInt::new(h.x() - seen.x(), h.y() - seen.y(), h.width(), h.height()));
    }
    let through = a.get("through").and_then(Value::as_bool).unwrap_or(false);
    // GTK draws the whole window in one go and does not ask the shape of a window inside it: what lies over the page is left
    // out while drawing (add, `connect_draw`), the shape is for the mouse only.
    *g.seen.borrow_mut() = if holes.is_empty() { None } else { Some(shape.clone()) };
    g.frame.queue_draw();
    let none = cairo::Region::create();
    win.input_shape_combine_region(if through { &none } else { &shape }, 0, 0);
}

fn eval(g: &Guest, a: &Value) {
    let (id, n) = (g.id, a.get("n").and_then(Value::as_u64).unwrap_or(0));
    let world = (text(a, "world") == "side").then_some(WORLD);
    let done = move |r: Result<javascriptcore::Value, glib::Error>| {
        use javascriptcore::ValueExt;
        let v = match r {
            Ok(v) => json!({ "n": n, "ok": true, "v": v.to_json(0).map(|t| format!("[{t}]")) }),
            Err(e) => json!({ "n": n, "ok": false, "v": e.message() }),
        };
        tell(id, "eval", v);
    };
    let code = text(a, "code");
    if a.get("raw").and_then(Value::as_bool).unwrap_or(false) {
        g.view.evaluate_javascript(code, world, None, gio::Cancellable::NONE, done);
    } else {
        g.view.call_async_javascript_function(code, None, world, None, gio::Cancellable::NONE, done);
    }
}

fn picture(app: &AppHandle, id: u64, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel::<Result<Value, String>>();
    with(app, id, move |g| {
        let jpeg = text(&a, "as") == "jpeg";
        let region = if g.stretched.get() { SnapshotRegion::FullDocument } else { SnapshotRegion::Visible };
        let width = f64::from(g.view.allocated_width().max(1));
        let cut = a.get("rect").cloned();
        g.view.snapshot(region, SnapshotOptions::NONE, gio::Cancellable::NONE, move |r| {
            let made = r.map_err(|e| e.message().to_string()).and_then(|s| {
                let s = cairo::ImageSurface::try_from(s).map_err(|_| "no picture".to_string())?;
                let whole = cairo::RectangleInt::new(0, 0, s.width(), s.height());
                let at = cut.map(|c| rect(&c, f64::from(s.width()) / width)).map(|c| within(&c, &whole)).filter(|c| c.width() > 0 && c.height() > 0).unwrap_or(whole);
                let p = gdk::pixbuf_get_from_surface(&s, at.x(), at.y(), at.width(), at.height()).ok_or("an empty picture")?;
                let data = p.save_to_bufferv(if jpeg { "jpeg" } else { "png" }, &[]).map_err(|e| e.message().to_string())?;
                Ok(json!({ "data": base64::engine::general_purpose::STANDARD.encode(data), "width": p.width(), "height": p.height() }))
            });
            let _ = tx.send(made);
        });
        Ok(Value::Null)
    })?;
    rx.recv_timeout(LONG).map_err(|_| "no picture of the page".to_string())?
}

fn cookie(app: &AppHandle, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    let h = app.clone();
    on_main(app, move || {
        let ctx = store(&h, text(&a, "partition"))?;
        let from = glib::Uri::parse(text(&a, "url"), glib::UriFlags::NONE).map_err(|e| e.message().to_string())?;
        let mut c = soup::Cookie::parse(text(&a, "header"), Some(&from)).ok_or("not a cookie")?;
        let jar = ctx.website_data_manager().and_then(|d| d.cookie_manager()).ok_or("no store for cookies")?;
        jar.add_cookie(&mut c, gio::Cancellable::NONE, move |r| {
            let _ = tx.send(r.map_err(|e| e.message().to_string()));
        });
        Ok(())
    })?;
    rx.recv_timeout(LONG).map_err(|_| "the store did not answer".to_string())??;
    Ok(Value::Null)
}

fn clear(app: &AppHandle, a: Value) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    let h = app.clone();
    on_main(app, move || {
        let ctx = store(&h, text(&a, "partition"))?;
        let what = if text(&a, "what") == "cache" { WebsiteDataTypes::MEMORY_CACHE | WebsiteDataTypes::DISK_CACHE } else { WebsiteDataTypes::ALL };
        let data = ctx.website_data_manager().ok_or("no store")?;
        data.clear(what, glib::TimeSpan::from_seconds(0), gio::Cancellable::NONE, move |r| {
            let _ = tx.send(r.map_err(|e| e.message().to_string()));
        });
        Ok(())
    })?;
    rx.recv_timeout(LONG).map_err(|_| "the store did not answer".to_string())??;
    Ok(Value::Null)
}
