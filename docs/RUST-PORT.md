# Akron Code on Rust: the Tauri port

Owner decision, 19 Dec 2026: Akron Code moves from Electron to Rust. The agreed path is **Tauri first**:

- a Tauri 2 shell written in Rust;
- the system WebView (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux) showing the same React UI;
- the existing Node back end running unchanged as a sidecar;
- the back end then moves to Rust one module at a time.

This document covers phase 1 (the shell and the bridge) and plans phase 2. The Electron build still works side by side and is still what ships.

- Branch: `claude/rust-tauri-port-8e409f`.
- Commands:
  - `npm run tauri:dev` runs the Tauri build against the Vite dev server.
  - `npm run tauri:build` makes the macOS `.app` and `.dmg`.
  - `npm run tauri:build:win` and `npm run tauri:build:linux` make the Windows and Linux packages.
  - `npm run tauri:msix` makes the Microsoft Store package.

## 1. Architecture

```
┌──────────── Akron Code (Tauri shell, Rust, src-tauri/src) ────────────┐
│ windows · menus · tray · dialogs · notifications · shortcuts · shell  │
│                                                                        │
│  WebView (React UI from dist/)          Node sidecar (akron-node)      │
│  ┌──────────────────────────┐           ┌───────────────────────────┐  │
│  │ electron/preload.js      │  invoke   │ electron/main.js, as is   │  │
│  │  (bundled, unchanged)    │ ────────► │  require('electron') ──►  │  │
│  │ window.autobot.*         │           │  src-tauri/sidecar/       │  │
│  │ renderer-electron.js     │ ◄──────── │   electron-shim/          │  │
│  └──────────────────────────┘   events  └───────────────────────────┘  │
│        ▲ Tauri IPC (ipc_invoke / ipc_send)        ▲ loopback TCP,      │
│        └──────────── Rust bridge (bridge.rs) ─────┘ token, NDJSON      │
└────────────────────────────────────────────────────────────────────────┘
```

### Pieces

**Rust shell** (`src-tauri/src`, about 1,400 lines):

- `bridge.rs`: starts the sidecar and carries messages.
- `host.rs`: everything only the shell can do for the back end. That covers windows, dialogs, notifications, opening files and links, the tray, global shortcuts and quitting, plus window, page and app events.
- `menu.rs`: builds native menus from Electron menu templates.

**Sidecar** (`src-tauri/sidecar`):

- `boot.js` runs `electron/main.js` under plain Node. `require('electron')` resolves to `electron-shim/`.
- The shim covers `app`, `BrowserWindow`/`webContents`, `ipcMain`, `dialog`, `shell`, `clipboard`, `Menu`/`MenuItem`/`Tray`, `nativeImage`, `nativeTheme`, `screen`, `Notification`, `globalShortcut`, `powerSaveBlocker` and `utilityProcess`.
- Other names (`session`, `protocol`, `net`, `systemPreferences`, `desktopCapturer`, …) are stand-ins: they do the safe thing, or say "not yet in the Tauri build".
- Methods the shim does not know become logged no-ops, so a rarely used Electron call cannot crash the back end.

**WebView half** (`src-tauri/bridge`):

- `electron/preload.js` is bundled with esbuild (`scripts/tauri/prep.js`). Its `require('electron')` resolves to `renderer-electron.js`.
- The bundle is injected into every app window before the page's own scripts. The UI therefore gets the same `window.autobot` with about 690 invoke channels, with no change to `src/`.

### Back-end code changed

Three files in `electron/` changed:

- `electron/ipc/ipc-runtimes.js` and `electron/cli-runner.js` now ask `electron/app-host.js` whether they run in the app's main process. Before, they checked `process.versions.electron`.
- `electron/updater.js` keeps the in-app updater off in the Tauri build (see the parity table).

`electron/main.js` (1,502 lines) and `src/App.jsx` are untouched.

### The licence gate and brand seal

These are unchanged and still enforced:

- `electron/license.js`, `license-guard.js` and `scripts/protect-license.js` run in the sidecar exactly as in Electron.
- The release staging copies the **protected** `license.js`/`license-guard.js` from `build/protected/electron`, as electron-builder does. It refuses to stage without them.
- `app.isPackaged` is true in the packaged Tauri app, so the gate is on there.

## 2. The bridge

Every `window.autobot` call takes this path:

1. The page calls `ipcRenderer.invoke(channel, ...args)`. The shim encodes the arguments with `src-tauri/bridge/codec.js`. This is tagged JSON that keeps what Electron's structured clone keeps: `Buffer`/`Uint8Array` as base64, `ArrayBuffer`, `Date`, `RegExp`, `Map`, `Set`, `Error` (with code), `BigInt`, `NaN`/`±Infinity` and `undefined`.
2. `window.__TAURI_INTERNALS__.invoke('ipc_invoke', {channel, args})` goes to Rust.
3. Rust adds the **window label** and the **window's real URL**, which Rust reads itself and the page cannot forge. It writes one line to the sidecar: `{t:'invoke', id, w, u, c, a}`.
4. The sidecar fakes `event.sender`/`senderFrame` from that label and URL and calls the `ipcMain.handle` handler. The URL is translated back to the form the Electron code expects:
   - `tauri://localhost/…` becomes `file://<app>/dist/…`;
   - `akronfile://localhost/…` becomes `file://<app>/…`.

   So `electron/window-security.js` (the sender checks of item 46v) works unchanged and rejects other origins.
5. The result goes back as `{t:'result', id, ok, v|e}`. A rejection reads `Error invoking remote method '<channel>': Error: <message>`, like Electron's.
6. Main-to-renderer messages (`webContents.send`) go Node → Rust as `{t:'emit', w, p}`. Rust calls `window.__akronDeliver(...)` in that window (or in every window). `ipcRenderer.on` listeners fire as before.
7. `webContents.executeJavaScript` is the same path in reverse. Its answer comes back on the reserved channel `__akron:evalResult`. While the page loads the script waits in the sidecar, as in Electron; sent at once it would reach nobody and never be answered.

**Transport security.**

- Rust binds `127.0.0.1:0` and starts the sidecar with `AKRON_BRIDGE=<port>:<64-hex token>`. The sidecar deletes that variable at once, so child processes never see it.
- Rust accepts one connection, and only if its first line is the token. Then it drops the listener.
- If the sidecar dies, the app exits rather than running headless.

**Ordering.** Each window has its own queue of host operations, so `create → loadURL → show → setBounds` cannot overtake each other. Synchronous getters (`getBounds`, `isFocused`, `isVisible`, `getURL`, …) read a state mirror that Rust keeps current from window events.

**Closing** works as in Electron:

1. A close request is held by Rust.
2. The sidecar emits `close`, and a handler may `preventDefault()`.
3. Only then does Rust destroy the window.

Quitting runs `before-quit → close each window → will-quit → quit`. When the last window closes, `window-all-closed` fires, and the app quits if nothing listens.

**Drag regions.** WKWebView and WebKitGTK ignore `-webkit-app-region`. `src-tauri/bridge/drag-region.js` handles it instead:

- It reads the stylesheets as text and collects the `drag`/`no-drag` selectors.
- It picks up lazy-loaded stylesheets and Vite's `<style>` tags as they arrive.
- On a press it lets the nearest matching ancestor decide. A drag calls the Rust `window_drag` command, and a double-click toggles maximize.

**Same-document navigation.** A tiny script in every window reports `hashchange`/`popstate`. That gives the back end Electron's `did-navigate-in-page`, which the Computer Use HUD's Stop button relies on.

## 2b. How the back end calls Rust

There are two places for Rust code, and one question decides between them: does it need a window or a page?

| | Functions in Rust | Functions in the shell |
|---|---|---|
| For | terminals, files, search, SQLite, keys: work without windows | pages, browser pane, permissions, login item |
| Rust | `src-tauri/native/src/areas/<area>.rs` | `src-tauri/src/ops/<area>.rs` |
| Node | `electron/native/<area>.js` | `src-tauri/sidecar/electron-shim/areas/<area>.js` |
| Runs in | the Node process itself (an addon) | the shell, over the bridge |
| Calls | synchronous and asynchronous, events, bytes | asynchronous, events, JSON |
| Tests | plain `node --test`, no app needed | the fake shell in `test/tauri-bridge.test.js`, then the app |
| Lists | `areas/mod.rs`, a feature in `native/Cargo.toml` | `ops/mod.rs`, `areas/index.js` |

An area is one file on each side, so that several people never write in the same file. These are registered already, empty: `pty`, `files`, `db`, `secrets` in Rust; `page`, `guest`, `system` in the shell. Their crates stand in `native/Cargo.toml` with exact versions, and the lock file has them all. Who adds a crate or an area tells the person who merges.

### Functions in Rust

The library is in the Node process because Node's modules call their databases synchronously, because the existing tests must run without an app, and because a synchronous call is not possible over a socket. Measured on a busy Mac on 26 Dec: 6 µs for a small synchronous call, 65 µs for an asynchronous one. So one call that carries much beats many small ones. When a channel needs no more JavaScript at all, the shell links the same library (without its feature `node`) and answers it alone; whatever stays open (a terminal, a database) then has to move as a whole, because it lives in one process.

The smallest example is the area `example` (`areas/example.rs`, run by `test/tauri-native.test.js`):

```rust
pub const OPS: &[Op] = &[("upper", upper), ("tick", tick)];

fn upper(i: &In, _: &Out) -> Reply {
    Ok(json!({ "text": i.str("text")?.to_uppercase() }).into())   // an Err(text) becomes a JavaScript Error
}
fn tick(i: &In, out: &Out) -> Reply {
    let out = out.clone();                                        // keep it, send events from any thread
    std::thread::spawn(move || out.event("tick", json!({ "n": 1 })));
    Ok(json!({ "id": 1 }).into())
}
```

```js
const ex = require('./native').area('example');   // null without the library: go on in JavaScript
ex.callSync('upper', { text: 'a' });              // { text: 'A' }, on this thread
await ex.call('upper', { text: 'a' }, buffer);    // on a thread of its own; bytes are optional
ex.on('tick', (value, bytes) => {});
```

- Bytes: `i.bytes`, `Ok(vec.into())` for an answer that is a `Buffer`, `Answer { value, bytes }` for both, `out.event_bytes`.
- Whatever stays open has a number, given by the operation that opens it and passed to all others. Nothing may stay open for ever: closing takes it out of the map and ends its threads.
- Asynchronous calls run on up to 16 threads, in no order. Where the order matters (a database), use `callSync`, or one thread for each open thing.
- Events come one by one on Node's main thread. Whoever sends many (terminal output) collects them for a few milliseconds first and stops reading while Node is behind.
- A panic is an error for its caller. `unsafe` needs a comment that says why it is right.
- An existing module keeps its name, its exports and its channels. It asks `require('./native/<area>')` once and goes on in JavaScript when that says null: the Electron version ships without the library.

```sh
node scripts/tauri/native.js --areas pty            # build (only this area), puts electron/native/akron-native.node
node scripts/tauri/native.js --areas pty --test     # the Rust tests
node scripts/tauri/both-sides.js test/pty.test.js   # the existing tests with JavaScript and with Rust, compared
AKRON_NATIVE=0 | AKRON_NATIVE=1 | AKRON_NATIVE_OFF=pty,db   # off | must be there | single areas off (not in an installed app)
```

An area is finished when `both-sides.js` passes for every existing test of the modules it touches, new tests cover what those do not, the numbers before and after are in section 6, and its lines in the parity list are right. What is not clearly equal stays in JavaScript.

### Functions in the shell

`<area>.<operation>` goes over the bridge to `ops/<area>.rs`:

```rust
pub fn run(app: &AppHandle, name: &str, a: &Value) -> Result<Value, String> {
    match name { "webview" => Ok(json!({ "version": tauri::webview_version().map_err(|e| e.to_string())? })), _ => … }
}
// crate::ops::event("system", "idle", json!({ … }));
```

```js
const area = require('../../channel').area('system');
const { version } = await area.call('webview');
area.on('idle', (v) => {});
function install(electron, hello) {}   // puts the area's methods into the finished stand-in for `electron`
const parity = { api: { 'WebContents.capturePage': null }, features: { 'Right-click menus': null } };
```

- Operations run on a thread of their own. What the system wants on the main thread goes through `app.run_on_main_thread` and a channel to wait for it; never wait on the main thread for the back end.
- What Electron answers synchronously and only the shell knows is sent along beforehand: in `hello` (`host.rs`) or as an event that keeps a copy current.
- `parity` takes a gap out of `gaps.js` (null) or replaces its entry, so that nobody edits `gaps.js`. `node scripts/tauri/parity.js --write` makes `docs/RUST-PARITY.md` again.

## 2c. Briefs per area

For every area: work in a clone of its own, write only in the files named here, merge the branch `rust` before starting and before handing over. Hand over a commit, the output of `both-sides.js` or of the driven run, and what was *not* tried. A gap counts as closed only when it was seen working on a running app; then the area's `parity` says so. "Written, not tried" is a state of its own and is said.

### page: right-click, dialogs, pictures, PDF, printing

- Files: `src-tauri/src/ops/page.rs`, `electron-shim/areas/page.js`, a new `src-tauri/bridge/page-*.js` if the page has to help. Dialogs are in `host.rs` (`dialog_open`, `dialog_save`, `dialog_message`): changes there go through the person who merges.
- To carry out: `webContents.capturePage(rect)` (callers `verify-ui.js`, `media-gen.js`, `browser.js`), `printToPDF(options)` (`doc-studio.js`, `ipc/ipc-windows-extensions.js`), the event `context-menu` with Electron's `params` (`main.js`), `copyImageAt` and `downloadURL` (`ctx-image-items.js`), `console-message` (`verify-ui.js`, `main.js`), `did-fail-load`, `before-input-event` (`main.js`, `ipc/ipc-windows-extensions.js`).
- Means: macOS `WKWebView takeSnapshot` and `createPDF`, reached with `with_webview` on the main thread; Windows `CapturePreview` and `PrintToPdf` of WebView2; Linux `webkit_web_view_get_snapshot` and a print operation to a file. `eval_with_callback` of Tauri for the page's own answers. `capturePage` gives a `nativeImage` in points times scale, as Electron does.
- Proof: a page of known colours and size comes back pixel for pixel; a PDF with known text has that text and page count; the menu shows the items `main.js` builds for a link, an image, a selection and a misspelt word. Existing tests: `verify-ui*.test.js`, `hunt53-ipc.test.js`.

### guest: the browser pane and live preview

- Files: `src-tauri/src/ops/guest.rs`, `electron-shim/areas/guest.js`, a new `src-tauri/bridge/webview-tag.js` (one line in `preload-entry.js` loads it). `src/` and `electron/` stay as they are.
- To carry out: an element `<webview>` for `BrowserPaneView.jsx` and `LivePreviewPane.jsx`, each a child WebView over the element's place (follow size, scrolling, hiding, tabs, and stand under the app's own menus and dialogs), with the methods and events those two files use; on the Node side a `webContents` with `getType() === 'webview'` and `hostWebContents`, so that the ownership checks in `browser.js` hold; the partition as a data store of its own; `will-attach-webview`, `will-navigate`, `will-redirect` and the permission rules of `window-security.js` **before** a page loads; the parts of the debugger protocol that `ide/preview-net.js` uses, as far as the system's WebView has them.
- Never: the bridge or `window.autobot` inside a guest page. `ipc_invoke` must refuse every label that is a guest's, and a test must try it.
- Known limits, to be said and not hidden: Chrome extensions, device emulation and the full debugger protocol need Chromium.
- Proof: the agent's browser tools on a local test site (open, read, click, type, picture, two tabs, back and forward); a guest page that calls `ipc_invoke` is refused; a page from outside cannot reach the app's files. Existing tests: `browser-hunt.test.js`, `live-preview.test.js`, `webview-perms-deeplink.test.js`.

### Windows and Linux builds

- Files: a new workflow of its own in `.github/workflows/`, `scripts/tauri/`, `src-tauri/release.conf.json` (new), `cfg(windows)` and `cfg(target_os = "linux")` parts of `ops/system.rs`. `build-desktop.yml`, which makes the version that ships, stays untouched.
- To carry out: build, pack and self-test on the runner; nothing is published, the packages are only kept as artifacts of the run. Starting a run needs a push, and that is decided by the owner's side, not by the helper. The licence files must be the protected ones, the native library must load (`native.js` checks it), the seal must be refused after one changed byte.
- Traps: `process.execPath` is `akron-node`, not the app, so `app-system.js` (start at login, start again, links on Linux) must get `AKRON_EXEC_PATH`; Windows needs the Run key, `akron://` in the registry, toasts with the app's own id, a title bar without a second one above it; crashed pages (`ProcessFailed`, `web-process-terminated`) are reported on macOS only so far.
- Proof: `AKRON_COLD_BOOT_CHECK=1` ends with 0 on the runner, then `scripts/tauri/smoke.js` there, and only then a person on a real computer.

### The walk through the pages

- Files: a new `scripts/tauri/walk.js` on top of `drive.js`, and `docs/rust-parity-tried.json`. Faults are reported to the owner of the area, not repaired here.
- To carry out: every page and view of `docs/RUST-PARITY.md`, opened as a person does (click, type), on a test build **and** on the Electron version of the same number, so that a fault that both have is not counted against Rust. For each: it draws, no error in the console, its main button does its work.
- Always with `drive.js`, unseen, in its sealed home. Nothing is signed in, nothing is sent; an AI is always the made-up one of `smoke.js`.
- Proof: one line per page with date, system, what was done and a picture. What needs a person or an account is listed as "not tried", never as "works".

### Driving a test build

```js
const app = await require('./scripts/tauri/drive').launch({ bin });   // built with the cargo feature "drive"
await app.until("document.querySelector('textarea[aria-label=Message]')");
await app.click('Settings');                       // by what a person reads
await app.page("__t.type(__t.all('input')[0], 'text')");
await app.node("return electron.BrowserWindow.getAllWindows().length");
await app.held();                                  // dialogs, notifications, links that were held back
app.shot('/path/picture.png');  await app.quit();
```

Outside a bundle the program finds its resources only in `../Resources`, or beside it when the build folder is called `target`. So a test run uses a copy with `Contents/MacOS` and `Contents/Resources`; that way a new build never changes a running test either.

## 3. Parity: what runs in the Tauri build

| Area | Tauri build | Notes |
|---|---|---|
| Sign-in, account, licence gate, brand seal | **Same code** | Hand-tested against the local dev account server (§7) |
| Chats, agent loop, models, providers, queue | **Same code** | A model turn ran through the Antigravity CLI (§7) |
| Terminals | Rust on macOS (`areas/pty.rs`), the old code elsewhere | See §6.1. Python helper and node-pty stay as the way without the library |
| IDE (Monaco, explorer, git, search, LSP) | **Same code** | Opened, edited and saved a file (§7) |
| Settings, customizations, projects, MCP, connectors | **Same code** | Not every page was opened by hand |
| Native menus, accelerators, tray, dock badge | Rust (`menu.rs`, `host.rs`) | The app's own templates are rebuilt as native menus |
| Dialogs, notifications, open/reveal/trash | Rust plugins | Notification clicks are not wired yet |
| Window dragging | `drag-region.js` + Rust | See §2 |
| Clipboard | Sidecar (pbcopy/pbpaste, PowerShell, wl-clipboard/xclip) | Images on macOS go through osascript |
| Single instance, `open-url`, second-instance | Rust plugin. Beside an Electron version: before any data is opened, `src-tauri/sidecar/alone.js` takes the lock that Electron apps keep in the data folder (`SingletonLock`, area `instance`). If an Electron version has it, a message asks to close that one; an Electron version started later finds the lock and ends by itself. Tried with a real Electron 43 on macOS in both orders | Deep-link registration (`akron://`) is not added yet. Windows has a hidden window instead of that lock: written and compiled for it, not tried |
| Auto-update | Off | `electron/updater.js` treats the Tauri sidecar like a Store copy: no check, no download, no install. Every release asset is an Electron app and would replace the Tauri one. Settings says so. The Tauri updater plugin is phase 2 |

### Features that depend on Chromium

| Feature | Why it needs Chromium | Tauri build now | Plan |
|---|---|---|---|
| **Browser pane** (`<webview>` tag, `BrowserView`/`WebContentsView`) | Embedded guest pages with their own session, devtools protocol and input events | Stubbed: creating one throws *"not yet in the Tauri build"*. The pane shows that message | Phase 2. A child WebView per tab (Tauri `Webview` on a window, `add_child`), with navigation and console events over the bridge. Automation goes through WebDriver/WebKit remote inspector instead of CDP. The biggest single item |
| **Browser Bot extension loading** (`session.loadExtension`) | Chrome extensions only run in Chromium | Rejects with *"not yet in the Tauri build"* | Keep Browser Bot on the user's real Chrome, through the existing native-messaging host, which is not Electron-bound. Drop in-app extension loading |
| **Hidden verify-UI window** (`capturePage`, `printToPDF`, offscreen render) | Chromium page capture | `capturePage`/`printToPDF` not supported; verify-UI falls back to its no-screenshot path | Phase 2: WKWebView `takeSnapshot`/`createPDF` on macOS, WebView2 `CapturePreview` on Windows, behind a `host` op |
| **Computer Use / Deepdive HUD overlays** (transparent, click-through, always-on-top, content-protected) | Not Chromium-specific | **Implemented.** Transparent windows (macOS private API, as Electron uses), click-through, always on top, content protection, Stop via `did-navigate-in-page` | Check the HUD by hand in the next round |
| **Content protection** (`setContentProtection`) | — | **Implemented** in Rust | — |
| **Screen capture** (`desktopCapturer`) | Chromium's capturer | Returns no sources; computer use already falls back to `screencapture` | Phase 2: ScreenCaptureKit in Rust if needed |
| Console messages / renderer crash events | Chromium devtools hooks | `console-message` never fires; WebView crashes are not reported | Phase 2: forward `console.*` from the page shim; watch the WebContent process |
| Custom right-click menu event | `context-menu` event | The WebView's native menu is used | Phase 2: page-side `contextmenu` → `Menu.popup` |
| `safeStorage` | Chromium's OS keychain wrapper | The same keys and format in Rust (area `secrets`, `src-tauri/native/src/seal`, from SwoopDive's crate `seal`): each version opens what the other sealed. Tried with a real Electron 43 on macOS with the mock keychain, which the app uses without a Team ID. Windows (DPAPI, `Local State`) is compiled, not tried in this app; Linux does without a keyring, as the Electron version does | Try it on Windows: `master.key.dpapi` of an existing user must open |
| Accessibility trust check (`systemPreferences.isTrustedAccessibilityClient`) | Electron API | Returns false | Phase 2: `AXIsProcessTrusted` from Rust |
| Other preloads (artifact preview, extension host) | Separate preload scripts | Windows open without them, and a warning is logged | Bundle each like the main preload |

## 4. Builds

**On GitHub's machines** (`.github/workflows/rust-builds.yml`, by hand or by a push to a branch `rust-…`): one job each for Windows, Linux and macOS. It builds the library and the shell, runs their Rust tests, `test/tauri-*.test.js` and `test/native-*.test.js`, drives a test build with `smoke.js`, then makes the app as a person gets it, packs it, takes it out of the package again and starts it there with `scripts/tauri/self-check.js`: the self-test has to end with 0, and with one byte changed in the licence gate the app has to refuse. The packages (NSIS and MSIX, deb and AppImage, dmg) and the pictures stay with the run for 7 days; nothing is published or signed with a certificate. The last step of a job, "What worked", lists every part with its result.

**macOS** (tested):

- `npm run tauri:build` runs `vite build`, then `tauri:prep --release`, then cargo, then `.app` and `.dmg`.
- The prep step stages `electron/` (with the protected licence files), `resources/`, the icons, the licence texts and the production `node_modules` in `.tauri-stage/app`. That folder becomes `Contents/Resources/app`. `dist/` is not in it: Tauri compiles it into the program and serves the window from there only.
- Git, Python, Node with npm, the video tools and the language servers are not in the package. `electron/parts.js` fetches one into `~/.autobot/parts` when something needs it (`electron/parts.json` names each with its SHA-256). `AKRON_PARTS_INSIDE=1` packs them all, 982 MB more.
- The Node runtime goes next to the shell as `akron-node`, Tauri's `externalBin`. It also runs language servers, an agent's scripts and own tools (`appNode()` in `electron/paths.js`), and stands in for `node` on PATH where the computer has none. It has no npm: `npm` and `npx` fetch the whole Node. On Windows programs look for `node.exe`, so there Node is fetched for scripts too.
- The bundle identifier is `com.akronbot.tauri`, separate from Electron's `com.akronbot.app`, so both can be installed at once.
- `CARGO_TARGET_DIR` can point to the external SSD. Use a folder whose name ends in `.noindex` (for example `/Volumes/MacSSD/akron-rust-port/target.noindex`): Spotlight and Launchpad skip it.
- While the port is a preview, the bundle is called **"Akron Code (Rust test)"** (`productName` in `src-tauri/tauri.conf.json`), so a test build never appears as a second "Akron Code" next to the installed app. The app's own name, window titles and data folders still come from `package.json` ("Akron Code"). Rename the bundle when the Tauri build replaces the Electron one.
- After measuring or testing a build, unregister it with `lsregister -u <app>` (in `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/`) and delete it. The only "Akron Code" on the owner's Mac is the installed one in `/Applications`.

**Windows**:

- `npm run tauri:build:win` makes NSIS and MSI installers.
- WebView2 comes through the download bootstrapper. Windows 11 already has it.
- The title bar is the native one (no overlay), so the UI's `[data-platform="win32"]` padding still applies.

**Microsoft Store (MSIX)**:

- Tauri makes no MSIX. `npm run tauri:msix` (`scripts/tauri/msix.js`) lays out the built shell, `akron-node.exe`, the staged app and the logos with an `AppxManifest.xml`, then packs it with `makeappx`.
- The manifest declares a full-trust desktop app.
- It uses the same Partner Center identity as the Electron Store build (`AKRON_STORE_IDENTITY_NAME`, `AKRON_STORE_PUBLISHER`, `AKRON_STORE_PUBLISHER_DISPLAY`, see `scripts/release/store.js`). Without them it builds the dev identity, which the Store refuses.
- `AKRON_STORE_DISPLAY_NAME` sets the reserved Store name ("Akron Code App") in the manifest, as the Electron Store build does.
- The package is unsigned, because the Store signs it after certification.
- `--no-pack` writes only the layout, on any OS.
- Not yet run on Windows.

**Linux**:

- `npm run tauri:build:linux` makes a `.deb` and an AppImage.
- The deb depends on `libwebkit2gtk-4.1-0`, `libgtk-3-0`, the library for the sign beside the clock and `xdg-utils`. Built, installed and started on GitHub's Ubuntu 22.04.
- The AppImage comes from `scripts/tauri/appimage.js`, not from `--bundles appimage` alone: linuxdeploy writes a library path into every library below `usr/lib`, so the app's own files would no longer match the seal. It gets the shell without the app, and the app goes in afterwards, unchanged and checked against the seal.
- npm installs native packages for glibc and for musl side by side; `scripts/tauri/stage.js` leaves those for musl out.

**Electron** is untouched: `npm run dist`, `dist:store` and the rest work as before.

## 5. Numbers: Electron 1.8.49 and the Tauri build, before and after

All measured on the same Mac (Apple silicon, macOS 26) on 19 Dec 2026, with the same back end and the same UI.

- Cold boot is the app's own `AKRON_COLD_BOOT_CHECK` self-test, and it includes that check's fixed 1,200 ms wait.
- Idle memory was taken 25 s after launch on a fresh profile.
- For Tauri, idle memory includes the WebKit XPC processes, which run under launchd rather than as children of the app. They are counted so the totals compare fairly.

| | Electron 1.8.49 | Tauri phase 1 |
|---|---|---|
| Shell binary | Electron Framework 279 MB | **16 MB** Rust binary |
| App `.app` on disk | 1.4 GB | **482 MB** (see note) |
| DMG | 777 MB | see §5.1 |
| Cold boot, first run | 7,310 ms | **4,271 ms** |
| Cold boot, warm runs | 2,146 / 2,207 ms | **1,987 / 2,023 ms** |
| Idle RSS (resident) | 510–583 MB, 4 processes | **416–437 MB**: 2 app processes (285 MB) + 3 WebKit processes (139 MB) |
| Idle memory footprint (Activity Monitor "Memory") | 194–219 MB | 311–330 MB |

The size comparison is not like for like. The Electron app carries 555 MB of bundled runtimes and 298 MB of language servers. They were not on this Mac's checkout for the Tauri staging, and the Electron build downloads them in its release pipeline. Like for like, the Tauri app saves about 280 MB: Chromium is gone, and a 108 MB Node binary replaces it.

**Honest reading.**

- Disk and download size drop a lot. Cold start is a little faster.
- Resident memory is lower, but **memory footprint is higher in phase 1**. A rough breakdown:

  | Process | Footprint |
  |---|---|
  | Rust shell | 38 MB |
  | Node sidecar | about 125 MB |
  | WKWebView content | 78 MB |
  | WebKit GPU and network | 20 MB |

- The sidecar is the whole Electron main process minus Chromium, and it is the same size as before. The WebView is not smaller than Chromium's renderer for this UI.
- The real memory win comes in phase 2, as back-end modules move into the Rust process and the sidecar shrinks or loads lazily.
- V8 flags (`--max-semi-space-size=1`) barely moved the sidecar (123 MB), so they are not used.

### 5.1 Final build of this phase (1.8.50, after merging main)

| | Tauri 1.8.50 (final) |
|---|---|
| App `.app` | 482 MiB |
| DMG | **168.6 MiB** (Electron 1.8.49: 777 MB) |
| Cold boot, three runs (on the 1.8.49 Tauri build with all fixes) | 2,084 / 2,023 / 1,982 ms |
| Idle RSS | **288–298 MB**: 2 app processes (215–224 MB) + 3 WebKit processes (73 MB) |
| Idle memory footprint | **216–225 MB** |

The back end changed between 1.8.49 and 1.8.50: main removed several modules in the 1.8.50 release. Idle footprint fell from 311–330 MB on the 1.8.49 Tauri build to 216–225 MB, which is level with Electron 1.8.49's 194–219 MB.

No Electron 1.8.50 build was on this Mac, so Electron and Tauri have not yet been measured at the same version. Doing that is the first item for the next round.

### Developer tools and Apple's private calls

Finished builds contain the web view's developer tools (cargo feature `devtools`, on by default), because "Developer mode" in the settings opens them today and has to go on doing so. They are shut in every window. Only the back end opens them, and only while that setting is on (`app.developerToolsAllowed` in `electron/main.js`, `areas/window.js`, op `window.tools`): by Option+Command+I or Ctrl+Shift+I, or from the View menu, where the item is grey otherwise. Turning the setting off closes them again.

- macOS: this takes calls of WebKit that are not public (`developerExtrasEnabled`, `_inspector`). Apple allows that in an app that we sign and hand out ourselves, and refuses it in its store.
- Windows: `AreDevToolsEnabled` stays off, which shuts the user's own ways to them (menu, keys), and the app opens the window of the tools itself.
- Linux: WebKitGTK's `enable-developer-extras`, set at the moment they are opened.

A build for Apple's store has to leave them out (`--no-default-features`), and these as well: `macos-private-api` (see-through windows), `_setPreventsActivation:` (`ops/window/mac.rs`), and the private calls in `ops/page/mac.rs`. No such build exists yet.

## 6. Phase 2 plan

The order follows where the memory and the Chromium dependencies are. Each step keeps the existing tests for that module passing, and each module moves behind the same IPC channel names, so the UI never changes.

1. **File watching** (`electron/ide/fs-watcher.js` → the `notify` crate in Rust). The watcher sends the same `ide:fsChanged` events. It cuts a large share of the sidecar's idle timers.
2. **Search and indexing** (`electron/session-search.js`, `session-index.js` and `ide/codebase-index.js` → the `grep-searcher`/`ignore` crates, plus `tantivy` for the index). The existing tests of those modules must pass unchanged.
3. **Terminals**: done for macOS, see §6.1. The node-pty prebuild folder can only go once Windows and Linux are proven too.
4. **SQLite** (`electron/sqljs.js` and `ide/native-sqlite.js` → `rusqlite`). The existing database tests must pass unchanged, running against the Rust implementation through the bridge.
5. **Secrets**: done for macOS (see §3); the interface's settings come along once from Electron's LevelDB (area `takeover`, `electron-shim/seed.js`). Sign-ins of the browser pane (Electron's cookies) do not come along yet.
6. **Browser pane** as child WebViews (see §3).
7. Then the agent loop and providers. When the sidecar has nothing left to own, Node becomes an optional runtime for user tools only.

**Size trims for the next build:**

- Ship only this platform's node-pty prebuild.
- Ship one sql.js variant.
- Drop the docx/pdf-parse builds that are not used at runtime.
- Expected gain: about 100 MB.

### 6.1 Terminals (26 Dec 2026)

**Who opens a terminal.** Everything goes through `electron/native/pty.js`, which has the functions of node-pty and uses it (or lets the caller use the Python helper) where the library is not there; the log then has one line `[terminal] …`.

| Who | Before, macOS and Linux | Before, Windows | With the library (macOS) |
|---|---|---|---|
| `ide/pty.js` (IDE and chat terminals, `/v1/env/pty` of the remote server) | a Python helper for each terminal, else node-pty in a worker, else a pipe | node-pty in a worker | Rust; `forcePipe`, `forceFallback` and `forceWorker` still get the other ways |
| `ide/pty-host.js` (terminals that outlive the app) | Python helper, else a pipe | node-pty | Rust |
| `ipc/ipc-oauth-models.js` (interactive sign-in of a CLI) | node-pty, else `/usr/bin/script` | node-pty | Rust, else `/usr/bin/script` |

`ide:pty*` channels, options, limits (20 to 400 columns, 5 to 200 rows), batches (16 ms, 64 K characters), the kept 256 K characters of a detached terminal and its 12 hours are as before. Remote terminals (WebSocket, SSH) are not touched, nor are programs that run on pipes: `bg.js`, `shell.js`, `repl.js`, `devserver.js`, MCP, language and debug servers, CLIs. Those have no terminal and Node does them well.

**What Rust does.** One thread reads and writes, one waits for the exit. A read block has at most 64 KB and ends between two characters; output that follows other output is collected for 4 ms. At most 256 KB are on their way: then the thread stops reading and the program waits, as in any terminal. JavaScript gives bytes back after the turn in which it dealt with them. New is the last part of the way: `TerminalPanel.jsx` tells what xterm has drawn (`ide:ptyAck`), and `createOutputFlow` in `ide/pty.js` lets a terminal wait that is more than 512 K characters ahead of the screen. A hidden window whose timers sleep holds nothing up: every 250 ms it gets a part, each twice the one before.

**The end of a terminal.** `kill()` asks everything in it (all descendants and all members of its session, by number and start time) with SIGHUP, SIGTERM and SIGCONT, and kills the rest after 300 ms. A shell that ends by itself leaves its `nohup` jobs alone, as before. When Node ends in whatever way of its own, nothing stays behind; when Node itself is killed, the system hangs the terminals up, as before.

**Different on purpose:** the process number is the shell's own, not a helper's; a child that made its own session is ended too; Backspace at a `cat` or `read` prompt takes a whole Bengali letter or emoji (`iutf8`).

**Numbers** (M-series Mac under load 32 to 35, plain Node 26, medians; Python helper is what macOS uses today):

| | Rust | Python helper | node-pty |
|---|---|---|---|
| First character of `sh -c 'printf x'` | 18 ms | 41 ms | 16 ms |
| zsh prompt (`zsh -f -i`) | 29 ms | 50 ms | 26 ms |
| Opening holds the caller's thread up for | **11 ms** (13 ms at 600 MB) | 2 ms | 3 ms |
| Throughput, 20 MB written in blocks | 61 to 69 MB/s | 43 to 51 MB/s | 70 to 73 MB/s |
| Node's processor time for that | 0.19 s | 0.18 s + the helper | 0.18 s |
| Memory for one more terminal | 0.13 MB | 10.6 MB | 0.09 MB |
| Processor time of 20 idle terminals | 0.04 ms/s | 2.8 ms/s | 0.03 ms/s |

Opening is slower for the thread because it is a fork of the whole Node process. `posix_spawn` would be faster, but on the Mac it cannot make the terminal the session's own; node-pty has a helper program for that. The kept terminals open in the host process, where it holds nothing up.

`yes | head -c 200000000` as it stands took ten minutes with Rust (585 s, at most 23 MB of memory in Node). That is not the terminal: `head` writes to one two bytes at a time, and 4 MB of it took 13.2 s with Rust, 12.5 s with the Python helper and 11.0 s with node-pty. With `| cat` behind it, 200 MB take 4 to 5 s.

To the screen (a hidden Electron window with the same xterm and the same writing code, 60 MB, one run each): Python helper 3.6 s, Rust 1.9 s without and 3.2 s with the window's reports, during which the program waited 76 times. The window was never held up for more than 63 ms and its page had 194 to 218 MB at most in all of them.

**Not proven:** Windows (ConPTY; `cargo check` for `x86_64-pc-windows-msvc` passes) and Linux (its process list is only tested for reading a line of `/proc`). Neither has run, so both keep the old code; `AKRON_NATIVE_PTY=1` tries the new one from source.

### 6.2 The chat database (area `db`, 26 Dec 2026)

`electron/sqljs.js` gives the calls of sql.js on Rust's SQLite (`electron/native/db.js`) when the library is there, else sql.js itself, and the debug log says which. The chat database, the session index and the fallback of the code index use it. File, log and checkpoints keep their format, so both versions can take turns on one file. The database stays in memory as before; Rust never opens the file with SQLite itself.

The old code (sql.js, commit 40db6c1) and the new one in turn, three rounds each, the middle value, on a busy Mac (load 25 to 40), made-up chats:

| | 200,000 messages, 165 MB | | 20,800 long ones, 105 MB | |
| --- | --- | --- | --- | --- |
| | old | Rust | old | Rust |
| Open the database | 55 ms | 36 ms | 60 ms | 19 ms |
| List 1,000 chats | 10.9 ms | 5.5 ms | 3.9 ms | 0.9 ms |
| Open a chat | 0.07 ms | 0.05 ms | 0.09 ms | 0.04 ms |
| Save a chat of 100 messages (as while an answer streams in) | 438 ms | 72 ms | 489 ms | 55 ms |
| Save a chat of 1,000 messages | 340 ms | 92 ms | 1,093 ms | 285 ms |
| Search | 287 ms | 194 ms | 105 ms | 92 ms |
| Window waits for a save in the background | 173 ms | 41 ms | 86 ms | 17 ms |
| Memory of the process afterwards | 939 MB | 229 MB | 666 MB | 188 MB |

- One writer at a time in the Rust version: `akron.db.writer`, held by the kernel: the small file stays, the lock on it ends with the process. The Electron version (sql.js) takes no lock and looks at none, as before. Who opens the file, below.
- A save is safe in the same order on both sides, seen at the system calls of macOS: the new file is synced to the drive (`F_FULLFSYNC`), renamed, its folder synced, and only then the log is emptied.
- `test/native-db.test.js` compares both sides and kills, fills and damages; `DB_OPS`, `DB_KILLS` and `DB_SEED` make it longer.
- Stays in JavaScript: `docs-index.js` and `ide/native-sqlite.js` (Node's own SQLite, already native), `doc-studio.js` (opens files of others, so the WASM sandbox is wanted), and the small JSON stores (settings, memory), where Rust gains nothing and every rule would have to be written twice.
- Run on macOS (arm64) only. For Windows and Linux the Rust code is type-checked, nothing more.

Who opens `akron.db`, and what the lock means for him (26 Dec 2026, from the code; "tried" means beside a process that held the lock):

| Program | How it uses the file | With the lock |
| --- | --- | --- |
| The app (Rust shell, back end in Node) | the only writer | holds it from the first access until it ends |
| A second start of the app | none: the shell passes it to the open one and ends before a back end starts | never asks |
| Start again, an update, a shell that crashed | the old back end saves and ends (0.3 s after the shell is gone) | the new one waits up to 10 s, then tries again with every save; tried, closed and killed |
| `akron` (prompt, `--continue`, `--resume`, terminal agent, doctor) | read-only (`bin/akron.js`); its chats go into `cli-inbox/`, which the app imports | never asks; tried, same output |
| `akron daemon`, its scheduled jobs, `akron server`, the server image | the same `bin/akron.js`, so read-only | never asks; the daemon's start tried, its jobs not |
| Scheduled jobs in the app, Remote Control, cloud sync, search, mentions of chats | inside the app's back end | the same process, one hold |
| Worker threads and helpers (terminals, voice, file search) | none | never ask |
| `AKRON_COLD_BOOT_CHECK=1` beside an open app | Electron: starts beside the open app and may write, as today. Rust: the shell ends it first | never asks |
| A drive without locks (some network drives) | the app writes | goes on without, and the log says so |

The Electron version and the Rust version on one history: the Electron version knows nothing of `akron.db.writer`, so this lock does not keep the two apart; with both open, the one that saves last would undo the chats of the other. Area `instance` (`src-tauri/sidecar/alone.js`) is there to prevent that before any data is opened; on a system where it is missing or not tried, a person must not have both open.

## 7. Hand-test log (19 Dec 2026)

The release `.app` was run from the build folder with:

- an isolated profile (`AUTOBOT_HOME` and `AKRON_USER_DATA_DIR` on the external disk);
- `AKRON_ACCOUNT_API` pointing at the **local dev account server** on `127.0.0.1:8787`, using its test account. Production was never touched.

Driven with mouse and keyboard through macOS accessibility (background input), plus real keystrokes for one check.

| # | What was tried | Result |
|---|---|---|
| 1 | Launch the release `.app` | Sign-in screen in about 2 s. The back end was ready before the first paint. No brand-guard failure |
| 2 | Sign in with the dev account (email + password, Sign in) | Signed in. The licence came from the local server. The onboarding wizard opened |
| 3 | Onboarding: "Set up later" → "Skip" | Main window: sidebar, chat, Environment panel, plan usage for the detected CLIs |
| 4 | Type "Reply with just the word pong." and press Return | A chat folder was created and the turn ran on **gemini-helium-high via the Antigravity CLI**. The reply was "pong" (6 s, 19.6k tokens in). The title, tokens and cost updated live |
| 5 | Open Terminal → "Your terminal" | A pty shell started. The chat's agent CLI launched in it on its own, as designed. It was cleared with Esc and left with `/exit` |
| 6 | In the shell: `echo pty-ok-$((6*7)); uname -m; tput cols` | `pty-ok-42`, `arm64`, `48`: input, output and resize all reach node-pty. Shell-integration timing badges were shown |
| 7 | Switch to IDE | Explorer, welcome screen, a second integrated terminal (zsh #1) and the chat dock all loaded |
| 8 | Create `hello.js` from the IDE terminal, refresh the explorer, double-click it | The file appeared and opened in Monaco with JavaScript highlighting. The status bar showed language, encoding and line endings |
| 9 | Type into Monaco with **background** input | No text appeared. Re-tested with real keystrokes (window in front) → typed text appeared and Cmd+S saved it to disk (checked with `cat`). It is a limit of background input into Monaco's hidden textarea, not of the port |
| 10 | File menu | The app's own items (New Window ⌘N, Quick Entry, Close Window ⇧⌘W) came through as a native menu |
| 11 | Drag the window by the title bar | **Bug:** the drag selected page text instead of moving the window, because WKWebView ignores `-webkit-app-region`. **Fixed** with `drag-region.js` (§2). Re-tested on the final build (below) |
| 12 | Traffic lights | **Bug:** drawn at y=2 instead of Electron's 12, because wry places the buttons differently. **Fixed** with an offset in `host.rs`. Re-tested on the final build (below) |
| 13 | Quit through an Apple Event (as the Dock's Quit does) | The shell and the sidecar both exited within 4 s. The FreeLLM port (3003) was freed |

Final build (after the fixes), same profile:

| # | What was tried | Result |
|---|---|---|
| 14 | Relaunch | The session came back as it was: the chat, the IDE view and the edited `hello.js`. The second-launch Quick Start guide opened and closed normally |
| 15 | Traffic lights | Close, minimize and zoom at y=12, centred on the 40 px title row, as in Electron |
| 16 | Real mouse drag on an empty part of the title bar | The window followed the pointer |
| 17 | Double-click the title bar | The window maximized |
| 18 | Click "Agent" inside the title bar (a `no-drag` button) | It switched views instead of dragging |
| 19 | Quit (Apple Event) | Both processes exited cleanly |

Notes from the hand test:

- The chat folder of a new conversation goes to `~/Akron Bot/<chat>` even with an isolated `AUTOBOT_HOME`. That is the app's default workspace root, the same as in Electron. The test folder was moved to the Trash afterwards.
- AppKit logs "Window move completed without beginning" when a title-bar press ends without a move. This is harmless.

## 8. Test suite

The full `npm test` on this branch after merging main at 1.8.50 ran 5,828 tests: 5,774 pass, 50 skipped and 4 failed.

- 1 failure was a source-text check in `test/cli-and-importer.test.js` that pinned the old `process.versions.electron` guard in `cli-runner.js`. It was updated to accept `inAppMain()`, and it now also checks that plain Node is not the app.
- 3 failures are in `mobile/test/` (`build-www`, `fcmReady`, sync screen): `mobile/node_modules` (Capacitor) is not installed in this worktree. They have nothing to do with the port.

The Tauri tests are `test/tauri-bridge.test.js` (7 tests) and `test/tauri-msix.test.js` (2 tests).

