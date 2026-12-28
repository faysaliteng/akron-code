//! Akron Code on Tauri 2 (phase 1 of the Rust port, docs/RUST-PORT.md).
//!
//! The React UI runs in the system WebView. The whole Node back end (`electron/`) runs unchanged in a
//! sidecar Node process that believes it is Electron's main process: `src-tauri/sidecar/` gives it a
//! stand-in `electron` module whose windows, dialogs, menus and so on are carried out here, in Rust.
//! The WebView gets the same `window.autobot` API as under Electron: the original `electron/preload.js`
//! runs on top of a small shim (`src-tauri/bridge/`) that forwards invoke/send/on through this process.
//!
//!   WebView --invoke--> Rust (bridge.rs) --loopback socket, random token--> Node (ipcMain handlers)
//!   WebView <--event--- Rust <--------------------------------------------- Node (webContents.send)

mod bridge;
mod host;
#[cfg(target_os = "linux")]
mod linux;
mod menu;
#[cfg(target_os = "macos")]
mod older;
mod ops;
mod order;
mod seal;
#[cfg(target_os = "macos")]
mod typed;
#[cfg(target_os = "macos")]
mod unseen;

pub fn run() {
    #[cfg(target_os = "macos")]
    if older::stop() {
        return;
    }
    bridge::mark("the program runs");
    #[cfg(target_os = "linux")]
    linux::early();
    // Before anything else: a test run that can be seen ends at once.
    #[cfg(all(target_os = "macos", feature = "drive"))]
    if host::unseen() {
        unseen::guard::start();
    }
    #[cfg(target_os = "macos")]
    typed::as_typed();
    let builder = tauri::Builder::default();
    // A page whose process has ended stays white; the back end writes it down and loads it again (electron/renderer-recovery.js).
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|w| host::page_gone(w.label()));
    // An unseen test run must not take the keyboard from the person at the computer; without this the app does so at its start.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!host::unseen());
    // Microphone, camera and the like: the same rule as in electron/main.js, the app's own pages and nobody else.
    let builder = builder.on_permission_request(host::permission);
    // One copy at a time. A test run has a home and data of its own, so several may stand beside each other, as with Electron.
    let builder = if cfg!(feature = "drive") && std::env::var_os("AKRON_DRIVE").is_some() && std::env::var_os("AKRON_DRIVE_SINGLE").is_none() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            bridge::notify(app, serde_json::json!({ "t": "app", "e": "second-instance", "argv": argv, "cwd": cwd }));
        }))
    };
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .register_uri_scheme_protocol("akronfile", host::serve_app_file)
        .register_asynchronous_uri_scheme_protocol("akronask", ops::window::question)
        .invoke_handler(tauri::generate_handler![bridge::ipc_invoke, bridge::ipc_send, bridge::window_drag])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if host::unseen() {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            if let Err(why) = bridge::start(app.handle().clone()) {
                let (app, why) = (app.handle().clone(), why.to_string());
                std::thread::spawn(move || bridge::refuse(&app, &why)); // its dialog must not wait on this thread
            }
            Ok(())
        })
        .on_window_event(host::window_event)
        .on_page_load(host::page_load)
        .on_menu_event(menu::on_menu_event)
        .build(tauri::generate_context!())
        .expect("Akron Code could not start its window system");
    app.run(host::run_event);
}
