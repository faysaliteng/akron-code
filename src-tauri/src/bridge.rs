//! The channel between this process and the Node sidecar that runs `electron/main.js`.
//!
//! Transport: one loopback TCP connection. Rust listens on 127.0.0.1 with an OS-picked port, starts Node with
//! `AKRON_BRIDGE=<port>:<token>` (32 random bytes, hex), accepts exactly one connection whose first line is that
//! token, and closes the listener, so no other local process can ever attach. Messages are one JSON object per
//! line. Renderer payloads stay opaque strings here (the JS codec on both ends encodes binary data, dates and so
//! on); Rust only routes them.
//!
//! Rust -> Node:  hello | invoke {id,w,u,c,a} | send {w,u,c,a} | win {w,e,s} | page {w,e,u} | nav {w,u,k}
//!                | app {e,...} | area {a,n,v} | menu {id} | tray {id,e} | shortcut {a} | hostResult {id,ok,v|e}
//! Node -> Rust:  result {id,ok,v|e} | emit {w,p} | host {id,op,a}

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;

use crate::order::Order;

type Pending = Mutex<HashMap<u64, oneshot::Sender<Result<String, String>>>>;

pub struct Bridge {
    tx: mpsc::Sender<String>,
    order: Order,
    pending: Pending,
    next_id: AtomicU64,
    child: Mutex<Option<Child>>,
    pub quitting: AtomicBool,
    pub app_root: PathBuf,
    pub dev_url: Option<String>,
}

static BRIDGE: OnceLock<Arc<Bridge>> = OnceLock::new();

pub fn get() -> Option<&'static Arc<Bridge>> {
    BRIDGE.get()
}

/// Sends one message to Node (queued until the sidecar has connected).
pub fn notify(_app: &AppHandle, msg: Value) {
    if let Some(b) = get() {
        b.send(msg);
    }
}

impl Bridge {
    pub fn send(&self, msg: Value) {
        let _ = self.tx.send(msg.to_string());
    }
    /// A message of a page, behind the ones it sent before (order.rs).
    fn in_order(&self, window: &str, page: Option<String>, n: Option<u64>, msg: Value) {
        match (page, n) {
            (Some(page), Some(n)) => self.order.take(window, &page, n, msg),
            _ => self.send(msg),
        }
    }
    fn register(&self) -> (u64, oneshot::Receiver<Result<String, String>>) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        (id, rx)
    }
    pub fn kill_sidecar(&self) {
        let mut guard = self.child.lock().unwrap();
        if let Some(child) = guard.as_mut() {
            // The socket is closed first (the process is exiting), which lets Node run its quit handlers.
            let deadline = Instant::now() + Duration::from_millis(2500);
            while Instant::now() < deadline {
                if let Ok(Some(_)) = child.try_wait() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        *guard = None;
    }
}

fn random_token() -> String {
    let mut buf = [0u8; 32];
    getrandom::getrandom(&mut buf).expect("no system randomness");
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Where the app's own files are (electron/, dist/, src-tauri/sidecar/, node_modules/). Only a development build lets
/// the environment name another place: an installed app runs its own, sealed files (seal.rs).
/// Never a guess: without its resources the app does not start, or it would run what lies in the folder it was started in.
fn locate_app_root(app: &AppHandle) -> Result<PathBuf, String> {
    if tauri::is_dev() {
        if let Ok(p) = std::env::var("AKRON_APP_ROOT") {
            return Ok(PathBuf::from(p));
        }
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."));
    }
    app_in(app.path().resource_dir().map_err(|e| e.to_string()))
}

/// The back end inside the app's resources, as a full path that exists.
fn app_in(resources: Result<PathBuf, String>) -> Result<PathBuf, String> {
    let dir = resources.map_err(|e| format!("the app's resources were not found: {e}"))?.join("app");
    dir.canonicalize().map(plain).map_err(|e| format!("{}: {e}", dir.display()))
}

/// Windows writes a full path that was looked up as `\\?\C:\…`. Node does not start a script from such a path, and the
/// back end compares paths as text; so it gets the usual form. A path that has no usual form, and every path elsewhere,
/// stays as it is.
pub fn plain(p: PathBuf) -> PathBuf {
    if !cfg!(windows) {
        return p;
    }
    let short = match p.to_str().and_then(|t| t.strip_prefix(r"\\?\")) {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => Some(PathBuf::from(rest)),
        Some(rest) => rest.strip_prefix(r"UNC\").map(|r| PathBuf::from(format!(r"\\{r}"))),
        None => None,
    };
    short.unwrap_or(p)
}

/// The folder of the app's resources, in the form the back end can use.
pub fn resources(app: &AppHandle) -> Option<PathBuf> {
    app.path().resource_dir().ok().map(plain)
}

/// Whether this processor adds signed weights rightly (VNNI): without it the Precise speech model is written another way before its first use (electron/voice/unsigned.js).
fn vnni() -> bool {
    #[cfg(target_arch = "x86_64")]
    return is_x86_feature_detected!("avx512vnni") || is_x86_feature_detected!("avxvnni");
    #[cfg(not(target_arch = "x86_64"))]
    true
}

/// The Node that runs the back end: the one next to the app binary. A development build also takes AKRON_NODE or `node`.
fn locate_node() -> PathBuf {
    if tauri::is_dev() {
        if let Ok(p) = std::env::var("AKRON_NODE") {
            return PathBuf::from(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let name = if cfg!(windows) { "akron-node.exe" } else { "akron-node" };
            let candidate = dir.join(name);
            if candidate.exists() {
                return candidate;
            }
        }
    }
    PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" })
}

/// With AKRON_START_TRACE=1 one line for each step of the start and the moment it was reached; scripts/perf/packaged-start.js
/// makes a table of them.
pub fn mark(step: &str) {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *ON.get_or_init(|| std::env::var_os("AKRON_START_TRACE").is_some()) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        println!("AKRON_MARK {now} {step}");
    }
}

pub fn start(app: AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    mark("the window system is there");
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let token = random_token();
    let app_root = locate_app_root(&app)?;
    let app_root = app_root.canonicalize().map(plain).unwrap_or(app_root);
    let dev_url = if tauri::is_dev() {
        app.config().build.dev_url.as_ref().map(|u| u.to_string().trim_end_matches('/').to_string())
    } else {
        None
    };

    let (tx, rx) = mpsc::channel::<String>();
    let bridge = Arc::new(Bridge {
        order: Order::new({
            let tx = tx.clone();
            move |m| {
                let _ = tx.send(m.to_string());
            }
        }),
        tx,
        pending: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
        child: Mutex::new(None),
        quitting: AtomicBool::new(false),
        app_root: app_root.clone(),
        dev_url: dev_url.clone(),
    });
    let _ = BRIDGE.set(bridge.clone());

    let node = locate_node();
    let boot = app_root.join("src-tauri").join("sidecar").join("boot.js");
    let packaged = !tauri::is_dev();
    let sealed = packaged.then(|| {
        let (root, res) = (app_root.clone(), app.path().resource_dir().unwrap_or_default());
        std::thread::spawn(move || {
            let r = crate::seal::verify(&root, &res);
            mark("the app's files are checked");
            r
        })
    });
    let mut cmd = Command::new(&node);
    #[cfg(target_os = "linux")]
    crate::linux::clean(&mut cmd);
    if packaged {
        // What Electron's fuses switch off in the installed app: the variables that load other code into Node, and the
        // signal that opens its debugger. The user's own values go back into the environment that terminals and tools
        // inherit (sidecar/boot.js).
        cmd.arg("--disable-sigusr1");
        for k in ["NODE_OPTIONS", "NODE_PATH"] {
            if let Some(v) = std::env::var_os(k) {
                cmd.env_remove(k).env(format!("AKRON_USER_{k}"), v);
            }
        }
    }
    // The installed app keeps the folder it was started in, as Electron does. In the app's own folder a relative path
    // would be written into the sealed app.
    if tauri::is_dev() {
        cmd.current_dir(&app_root);
    }
    cmd.arg(&boot)
        .env("AKRON_BRIDGE", format!("{}:{}", port, token))
        .env("AKRON_TAURI", "1")
        .env("AKRON_APP_ROOT", &app_root)
        .env("AKRON_APP_VERSION", app.package_info().version.to_string())
        .env("AKRON_IS_PACKAGED", if tauri::is_dev() { "0" } else { "1" })
        .env("AKRON_VNNI", if vnni() { "1" } else { "0" });
    if cfg!(feature = "drive") {
        // A test build may run as from source, where the licence gate rests, as `npm start` does with Electron.
        if std::env::var_os("AKRON_DRIVE_UNPACKAGED").is_some() {
            cmd.env("AKRON_IS_PACKAGED", "0");
        }
        if crate::host::unseen() {
            cmd.env("AKRON_UNSEEN", "1"); // the back end holds dialogs, notifications and the tray back (sidecar/drive.js)
        }
    } else {
        cmd.env_remove("AKRON_DRIVE").env_remove("AKRON_UNSEEN").env_remove("AKRON_DRIVE_UNPACKAGED");
    }
    if let Ok(exe) = std::env::current_exe() {
        cmd.env("AKRON_EXEC_PATH", exe);
    }
    if let Some(res) = resources(&app) {
        cmd.env("AKRON_RESOURCES", res);
    }
    if let Some(u) = &dev_url {
        cmd.env("VITE_DEV_SERVER_URL", u);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = cmd.spawn().map_err(|e| format!("could not start the Akron back end ({}): {}", node.display(), e))?;
    *bridge.child.lock().unwrap() = Some(child);
    mark("Node is started");

    let app_for_conn = app.clone();
    std::thread::Builder::new().name("akron-bridge".into()).spawn(move || {
        let stream = match accept_sidecar(listener, &token, child_ended) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[akron-tauri] back end did not connect: {}", e);
                app_for_conn.exit(1);
                return;
            }
        };
        mark("Node has connected");
        if let Some(Err(why)) = sealed.map(|h| h.join().unwrap_or_else(|_| Err("the check of the app's files failed".into()))) {
            refuse(&app_for_conn, &why);
            return;
        }
        // Writer: everything queued for Node, in order.
        let mut wstream = stream.try_clone().expect("socket clone");
        std::thread::spawn(move || {
            let mut out = std::io::BufWriter::new(&mut wstream);
            while let Ok(first) = rx.recv() {
                let mut line = first;
                loop {
                    if out.write_all(line.as_bytes()).is_err() || out.write_all(b"\n").is_err() {
                        return;
                    }
                    match rx.try_recv() {
                        Ok(next) => line = next,
                        Err(_) => break,
                    }
                }
                if out.flush().is_err() {
                    return;
                }
            }
        });
        // The first message tells Node about the displays and the theme it cannot ask for synchronously.
        if let Some(b) = get() {
            b.send(crate::host::hello(&app_for_conn));
        }
        read_loop(app_for_conn, stream);
    })?;
    Ok(())
}

/// The app's files are not the ones this build was made with: say so and end, before the back end has heard anything.
pub fn refuse(app: &AppHandle, why: &str) {
    eprintln!("[akron-tauri] not started: {why}");
    if std::env::var("AKRON_NO_DIALOG").map(|v| v != "1").unwrap_or(true) {
        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
        app.dialog()
            .message(format!("The files of Akron Code are not as they were delivered ({why}). Please install it again from akroncode.dev."))
            .title("Akron Code")
            .kind(MessageDialogKind::Error)
            .blocking_show();
    }
    if let Some(b) = get() {
        b.quitting.store(true, Ordering::SeqCst);
        if let Some(child) = b.child.lock().unwrap().as_mut() {
            let _ = child.kill();
        }
    }
    app.exit(1);
}

/// How the back end's process ended, or None while it runs.
fn child_ended() -> Option<String> {
    let status = get()?.child.lock().unwrap().as_mut()?.try_wait().ok()??;
    Some(status.to_string())
}

/// `ended` says how the back end's process ended, if it has.
fn accept_sidecar(listener: TcpListener, token: &str, ended: impl Fn() -> Option<String>) -> Result<TcpStream, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        match listener.accept() {
            Ok((mut s, addr)) => {
                if !addr.ip().is_loopback() {
                    continue;
                }
                s.set_nonblocking(false).map_err(|e| e.to_string())?;
                s.set_read_timeout(Some(Duration::from_secs(5))).ok();
                let mut got = Vec::with_capacity(token.len() + 1);
                let mut byte = [0u8; 1];
                while got.len() <= token.len() {
                    match s.read(&mut byte) {
                        Ok(1) if byte[0] == b'\n' => break,
                        Ok(1) => got.push(byte[0]),
                        _ => break,
                    }
                }
                if got == token.as_bytes() {
                    s.set_read_timeout(None).ok();
                    s.set_nodelay(true).ok();
                    return Ok(s); // the listener is dropped here: nobody else can connect
                }
                // Wrong or missing token: drop that connection and keep waiting for the real sidecar.
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if let Some(end) = ended() {
                    return Err(format!("it ended at once ({end})"));
                }
                if Instant::now() > deadline {
                    return Err("timed out after 60 s".into());
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

fn read_loop(app: AppHandle, stream: TcpStream) {
    let reader = BufReader::with_capacity(1 << 20, stream);
    for line in reader.lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("[akron-tauri] bad message from back end: {}", e);
                continue;
            }
        };
        match msg.get("t").and_then(|t| t.as_str()).unwrap_or("") {
            "result" => {
                let id = msg.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                let ok = msg.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                let tx = get().and_then(|b| b.pending.lock().unwrap().remove(&id));
                if let Some(tx) = tx {
                    let r = if ok {
                        Ok(msg.get("v").and_then(|v| v.as_str()).unwrap_or("[]").to_string())
                    } else {
                        Err(msg.get("e").and_then(|v| v.as_str()).unwrap_or("error").to_string())
                    };
                    let _ = tx.send(r);
                }
            }
            "emit" => crate::host::deliver(&app, &msg),
            "host" => {
                let app2 = app.clone();
                crate::host::run_host_op(app2, msg);
            }
            other => eprintln!("[akron-tauri] unknown message type from back end: {}", other),
        }
    }
    // The back end is gone. Unless we are quitting anyway, the app cannot work without it.
    let quitting = get().map(|b| b.quitting.load(Ordering::SeqCst)).unwrap_or(true);
    if !quitting {
        eprintln!("[akron-tauri] the back end stopped; closing Akron Code");
        app.exit(1);
    }
}

/// `ipcRenderer.invoke(channel, ...args)` from a window. `args` is the JS codec's string; so is the answer.
/// The window's URL is read here, never taken from the page, so the back end's sender checks stay sound.
#[tauri::command]
pub async fn ipc_invoke(window: WebviewWindow, channel: String, args: String, page: Option<String>, n: Option<u64>) -> Result<String, String> {
    if !app_window(window.label()) {
        return Err("This page has no bridge".into());
    }
    let b = get().ok_or("Akron back end not started")?;
    let url = window.url().map(|u| u.to_string()).unwrap_or_default();
    let (id, rx) = b.register();
    b.in_order(window.label(), page, n, json!({ "t": "invoke", "id": id, "w": window.label(), "u": url, "c": channel, "a": args }));
    match rx.await {
        Ok(r) => r,
        Err(_) => Err("The Akron back end stopped".into()),
    }
}

/// `ipcRenderer.send(channel, ...args)`: fire and forget.
#[tauri::command]
pub fn ipc_send(window: WebviewWindow, channel: String, args: String, page: Option<String>, n: Option<u64>) {
    if !app_window(window.label()) {
        return;
    }
    if let Some(b) = get() {
        let url = window.url().map(|u| u.to_string()).unwrap_or_default();
        b.in_order(window.label(), page, n, json!({ "t": "send", "w": window.label(), "u": url, "c": channel, "a": args }));
    }
}

/// Window dragging from CSS drag regions (`-webkit-app-region: drag` in the UI's stylesheets). WKWebView and
/// WebKitGTK ignore that property, so the WebView bundle (src-tauri/bridge/drag-region.js) finds the regions itself
/// and asks for the native drag here. Handled in Rust: the drag has to start while the mouse button is still down.
#[tauri::command]
pub fn window_drag(window: WebviewWindow, op: String) -> Result<(), String> {
    match op.as_str() {
        "start" => window.start_dragging().map_err(|e| e.to_string()),
        "toggle-maximize" => {
            let max = window.is_maximized().unwrap_or(false);
            if max { window.unmaximize() } else { window.maximize() }.map_err(|e| e.to_string())
        }
        _ => Err(format!("unknown drag op {op}")),
    }
}

/// Only the app's own windows (`w<number>`, given in window.rs) reach the back end; any other label, a guest page's
/// first of all, is refused, whatever it asks for.
fn app_window(label: &str) -> bool {
    label.strip_prefix('w').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_windows_of_the_app_have_the_bridge() {
        assert!(app_window("w1") && app_window("w42"));
        for l in ["", "w", "guest-1", "g1", "w1-guest", "w1 ", "W1", "w-1", "w\u{661}", "main"] {
            assert!(!app_window(l), "{l:?} got the bridge");
        }
    }

    #[test]
    fn without_its_resources_the_app_never_runs_another_folder() {
        assert!(app_in(Err("unknown path".into())).unwrap_err().contains("resources were not found"));
        let empty = std::env::temp_dir().join(format!("akron-no-resources-{}", std::process::id()));
        std::fs::create_dir_all(&empty).unwrap();
        assert!(app_in(Ok(empty.clone())).is_err()); // a resources folder without the app in it
        std::fs::create_dir_all(empty.join("app")).unwrap();
        assert!(app_in(Ok(empty.clone())).unwrap().is_absolute());
        std::fs::remove_dir(empty.join("app")).unwrap();
        std::fs::remove_dir(&empty).unwrap();
    }

    #[test]
    fn the_back_end_gets_paths_in_the_usual_form() {
        let p = |s: &str| plain(PathBuf::from(s)).to_string_lossy().to_string();
        if cfg!(windows) {
            assert_eq!(p(r"\\?\C:\Program Files\Akron\app"), r"C:\Program Files\Akron\app");
            assert_eq!(p(r"\\?\UNC\server\share\app"), r"\\server\share\app");
            assert_eq!(p(r"\\?\Volume{1}\app"), r"\\?\Volume{1}\app"); // has no usual form
            let here = std::env::temp_dir().canonicalize().map(plain).unwrap();
            assert!(here.is_dir() && !here.to_string_lossy().starts_with(r"\\?\"), "{}", here.display());
        }
        assert_eq!(p("/usr/lib/akron"), "/usr/lib/akron");
    }

    #[test]
    fn a_back_end_that_has_ended_is_noticed_at_once() {
        let started = Instant::now();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let why = accept_sidecar(listener, "token", || Some("exit status: 1".into())).unwrap_err();
        assert!(why.contains("exit status: 1"), "{why}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn only_the_right_token_connects() {
        use std::io::Write;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = listener.local_addr().unwrap();
        let clients = std::thread::spawn(move || {
            let mut wrong = TcpStream::connect(at).unwrap();
            wrong.write_all(b"nekot\n").unwrap();
            let mut right = TcpStream::connect(at).unwrap();
            right.write_all(b"token\n").unwrap();
            (right.local_addr().unwrap(), wrong, right)
        });
        let got = accept_sidecar(listener, "token", || None).unwrap();
        assert_eq!(got.peer_addr().unwrap(), clients.join().unwrap().0);
    }
}
