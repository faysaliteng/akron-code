'use strict';
const path = require('path');
const fs = require('fs');

/**
 * Validate renderer IPC sender origin and attach webview security hardening.
 * Kept in its own module so electron/main.js stays compact.
 */
function isTrustedRendererEvent(event) {
  try {
    // A real Electron IPC event always carries `sender` (a WebContents): it must also pass the 46v sender
    // check (top-level frame of the app's own files, an artifact or extension page, or the dev server).
    // Without it any file:// page outside the app, a subframe or a torn-down frame counted as trusted.
    const realEvent = !!(event && event.sender && typeof event.sender.getURL === 'function');
    if (realEvent && !isAllowedIpcSender(event)) return false;
    const urlStr = event && event.senderFrame && event.senderFrame.url
      ? String(event.senderFrame.url)
      : (event && event.sender && typeof event.sender.getURL === 'function' ? String(event.sender.getURL()) : '');
    if (!urlStr) return true; // test mocks / synthetic IPC without frame URL
    if (urlStr.startsWith('file://')) return true;
    const u = new URL(urlStr);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

function attachWindowHardening(win, { workspace } = {}) {
  if (!win || !win.webContents || typeof win.webContents.on !== 'function') return;
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    try {
      // Strip any injected preload scripts and force isolated untrusted guest execution.
      delete webPreferences.preload;
      delete webPreferences.preloadURL;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInWorker = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;

      const src = String((params && params.src) || '').trim();
      if (!src) return;
      if (/^(?:javascript|vbscript|data:text\/html):/i.test(src)) {
        event.preventDefault();
        return;
      }
      if (/^file:\/\//i.test(src) && workspace && typeof workspace.isAllowedPreviewUrl === 'function') {
        if (!workspace.isAllowedPreviewUrl(src)) {
          // Only block clearly sensitive paths (e.g. ~/.ssh, ~/.autobot/secrets.json);
          // regular workspace / artifact file previews remain allowed.
          // A malformed escape ("…/.ssh/id_rsa?%") made decodeURIComponent throw, and the catch let the attach
          // through (hunt 58): each valid %XX run is decoded on its own, the rest is kept as written.
          const decoded = safeDecodeUri(src.replace(/^file:\/\//i, ''));
          if (/[/\\](?:\.ssh|\.gnupg|\.aws|\.autobot[/\\](?:secrets|oauth))/i.test(decoded)) {
            event.preventDefault();
          }
        }
      }
    } catch (_) {
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      try { event.preventDefault(); } catch (_) {} // a guest that could not be checked is not attached
    }
  });
}

/** decodeURIComponent that never throws: a malformed sequence stays as written, the valid ones around it decode. */
function safeDecodeUri(s) {
  const str = String(s == null ? '' : s);
  try { return decodeURIComponent(str); } catch (_) {}
  return str.replace(/(?:%[0-9a-f]{2})+/gi, (m) => {
    try { return decodeURIComponent(m); } catch (_) {
      // an invalid UTF-8 run: decode the ASCII escapes in it one by one
      return m.replace(/%([0-7][0-9a-f])/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
    }
  });
}

// Exact origin match (scheme, host and port), so "http://localhost:5173@evil.example" or "…:51730" never pass.
function sameOrigin(a, b) {
  try { const x = new URL(String(a)); const y = new URL(String(b)); return /^https?:$/.test(x.protocol) && x.origin === y.origin; } catch (_) { return false; }
}

// 46v: windows that carry the app's full preload (window.autobot) may only show the app's own files. Any other
// page that reached such a window (a local HTML file the agent wrote, a link in rendered markdown) would get the
// whole API, so navigation to it is refused. `roots` are directories, `files` exact files.
function isAllowedAppNavigation(targetUrl, { roots = [], files = [], devUrl = '' } = {}) {
  try {
    const s = String(targetUrl || '');
    if (devUrl && sameOrigin(s, devUrl)) return true;
    if (!/^file:\/\//i.test(s)) return false;
    const p = path.resolve(require('url').fileURLToPath(s.split('#')[0].split('?')[0]));
    if (files.some((f) => path.resolve(f) === p)) return true;
    return roots.some((r) => {
      const root = path.resolve(r);
      return p === root || p.startsWith(root + path.sep);
    });
  } catch (_) {
    return false;
  }
}

// 46v: what may be handed to the operating system's opener. `file:`, `smb:`, custom schemes and the like can run
// programs, so only web pages and mail links leave the app.
function isSafeExternalUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:';
  } catch (_) {
    return false;
  }
}

// 46v: who may call the app's IPC at all. Only top-level documents of our own windows hold a preload: the app's
// own files (file: inside the app bundle), artifact windows (data:), hosted extension pages (helio-extension:,
// chrome-extension:), and in development the Vite server itself (same origin). A subframe, a remote page, a local
// HTML file outside the app, or a live sender whose frame is already gone is refused before the handler runs.
const IPC_SCHEMES = new Set(['data:', 'helio-extension:', 'chrome-extension:', 'devtools:']);
const APP_ROOT = path.resolve(__dirname, '..');
function isAllowedIpcSender(event, { devServer = process.env.VITE_DEV_SERVER_URL || '', appRoot = APP_ROOT } = {}) {
  try {
    const f = event && event.senderFrame;
    // A real Electron event always has `sender` (a WebContents); a null frame there means the frame was torn down.
    // Calls made inside the main process (tests, the phone bridge) carry neither and are allowed.
    if (!f) return !(event && event.sender && typeof event.sender.getURL === 'function');
    if (f.parent) return false;
    const u = String(f.url || '');
    if (!u) return !(event && event.sender && typeof event.sender.getURL === 'function');
    const proto = (u.match(/^[a-z][a-z0-9+.-]*:/i) || [''])[0].toLowerCase();
    if (proto === 'file:') return isAllowedAppNavigation(u, { roots: [appRoot] });
    if (IPC_SCHEMES.has(proto)) return true;
    if ((proto === 'http:' || proto === 'https:') && devServer) return sameOrigin(u, devServer);
    return false;
  } catch (_) {
    return false;
  }
}

// 46v: the schemes the app itself opens on purpose (web, mail, macOS System Settings panes, "open in VS Code /
// Cursor"). Everything else — file:, smb:, afp:, ftp:, custom app schemes — is refused for every caller.
const APP_EXTERNAL_SCHEMES = new Set(['https:', 'http:', 'mailto:', 'x-apple.systempreferences:', 'vscode:', 'cursor:']);
function isAppExternalUrl(url) {
  try { return APP_EXTERNAL_SCHEMES.has(new URL(String(url || '')).protocol); } catch (_) { return false; }
}

/** Wraps shell.openExternal once, so no code path can hand a dangerous scheme to the OS. */
function guardShellOpenExternal(shell, log = null) {
  if (!shell || typeof shell.openExternal !== 'function' || shell.openExternal.__akronGuarded) return;
  const original = shell.openExternal.bind(shell);
  const guarded = function openExternal(url, options) {
    if (!isAppExternalUrl(url)) {
      try { if (log) log(String(url || '').slice(0, 80)); } catch (_) {}
      // Still a rejection for callers that await it, but marked handled so a caller that does not never
      // leaves an unhandled rejection in the main process.
      const refused = Promise.reject(new Error('Blocked: this link type cannot be opened from Akron Code'));
      refused.catch(() => {});
      return refused;
    }
    return original(url, options);
  };
  guarded.__akronGuarded = true;
  try { shell.openExternal = guarded; } catch (_) {}
}

/** Refuses navigation away from the app's own files and sends pop-ups to the browser (web pages only). */
function lockAppWindow(win, opts = {}, shell = null) {
  if (!win || !win.webContents || typeof win.webContents.on !== 'function') return;
  const guard = (ev, url) => {
    if (!isAllowedAppNavigation(url, opts)) { try { ev.preventDefault(); } catch (_) {} }
  };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);
  if (typeof win.webContents.setWindowOpenHandler === 'function') {
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (shell && /^https?:\/\//i.test(String(url || ''))) Promise.resolve(shell.openExternal(url)).catch(() => {});
      return { action: 'deny' };
    });
  }
}

/**
 * 46v: a window that shows content Akron did not write (an artifact, an extension page) keeps to that content: it
 * may move within `origin` (an extension's own pages) and nowhere else; a web or mail link it follows goes to the
 * browser instead. Its pop-ups are refused the same way.
 */
function lockContentWindow(win, { origin = '' } = {}, shell = null) {
  if (!win || !win.webContents || typeof win.webContents.on !== 'function') return;
  const within = (url) => {
    if (!origin) return false;
    try { const u = new URL(String(url)); return `${u.protocol}//${u.host}` === origin; } catch (_) { return false; }
  };
  const toBrowser = (url) => { if (shell && isSafeExternalUrl(url)) Promise.resolve(shell.openExternal(url)).catch(() => {}); };
  const guard = (ev, url) => {
    if (within(url)) return;
    try { ev.preventDefault(); } catch (_) {}
    toBrowser(url);
  };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', (ev, url) => { if (!within(url)) { try { ev.preventDefault(); } catch (_) {} } });
  if (typeof win.webContents.setWindowOpenHandler === 'function') {
    win.webContents.setWindowOpenHandler(({ url }) => { toBrowser(url); return { action: 'deny' }; });
  }
}

/**
 * 46v: a backstop for every window the app makes: unless that window sets its own rule, a pop-up never becomes a
 * new Electron window (with default settings); web and mail links go to the browser. Embedded web views (the
 * in-app browser) keep their own handling.
 */
function installPopupBackstop(app, shell) {
  if (!app || typeof app.on !== 'function' || app.__akronPopupBackstop) return;
  app.__akronPopupBackstop = true;
  app.on('web-contents-created', (_e, contents) => {
    try {
      if (typeof contents.getType === 'function' && contents.getType() !== 'window') return;
      if (typeof contents.setWindowOpenHandler !== 'function') return;
      contents.setWindowOpenHandler(({ url }) => {
        if (shell && isSafeExternalUrl(url)) Promise.resolve(shell.openExternal(url)).catch(() => {});
        return { action: 'deny' };
      });
    } catch (_) {}
  });
}

function isBlockedCredentialTarget(targetPath, sandbox) {
  try {
    if (!targetPath) return false;
    // The full check lives in the sandbox (links resolved, ~/.ssh keys, the updates folder and more).
    const sb = sandbox || require('./sandbox');
    if (typeof sb.isProtectedCredentialPath === 'function') return sb.isProtectedCredentialPath(String(targetPath));
    // Only if no sandbox check is reachable: refuse the key store by name, links resolved.
    let real = path.resolve(String(targetPath));
    try { real = fs.realpathSync(real); } catch (_) { /* a missing file is judged by its name */ }
    return [path.resolve(String(targetPath)), real].some((t) => {
      const norm = t.replace(/\\/g, '/').toLowerCase();
      const base = path.basename(norm);
      return norm.includes('/.autobot/') && (base === 'secrets.json' || base === 'master.key' || base === 'oauth.json');
    });
  } catch (_) {
    return true; // when in doubt, refuse
  }
}

// 46v, 4 Dec: the in-app browser and the live preview could open any file: address, typed by the user, followed from a
// page or asked for by the agent, which reads those pages. So a key-store file the agent's own tools refuse could be
// read there (a JSON secret shows as text) or downloaded. Every file: load in those sessions (top page, frame, fetch,
// download) now goes through the same credential check; other local files still open as before. The app's own
// window uses the default session, which is never touched.
const WEBVIEW_PARTITIONS = ['persist:autobot', 'persist:autobot-isolated', 'persist:akron-live-preview'];
const guardedSessions = new WeakSet();
// (filePath) => null | refusal text. Set by browser.js (hunt 42); null = credential check only, as before.
let fileLoadPolicy = null;
function setFileLoadPolicy(fn) { fileLoadPolicy = typeof fn === 'function' ? fn : null; }
function fileRefusal(status, text) {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
function guardSessionFileLoads(ses, net, sandbox) {
  if (!ses || guardedSessions.has(ses) || !ses.protocol || typeof ses.protocol.handle !== 'function') return false;
  guardedSessions.add(ses);
  ses.protocol.handle('file', (request) => {
    let p = '';
    try { p = require('url').fileURLToPath(request.url); } catch (_) {
      return fileRefusal(400, 'Akron Code cannot open this file address.');
    }
    if (isBlockedCredentialTarget(p, sandbox)) {
      return fileRefusal(403, 'Akron Code keeps this file private: it holds a key, a token or a password.');
    }
    // Hunt 42: once the agent drives the built-in browser, a file load must also pass the agent's local-file check
    // (browser.js fileLoadPolicy: read rules + project/artifact folders). A policy that throws refuses.
    if (fileLoadPolicy) {
      let why = null;
      try { why = fileLoadPolicy(p); } catch (_) { why = 'Akron Code could not check this file.'; }
      if (why) return fileRefusal(403, String(why));
    }
    return net.fetch(request.url, { bypassCustomProtocolHandlers: true });
  });
  return true;
}
// Web pages in the in-app browser and the live preview get no camera, microphone, location, clipboard read,
// notifications, MIDI or device (HID/serial/USB) access: Electron grants everything to a session with no handler.
const WEBVIEW_ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);
function guardSessionPermissions(ses) {
  if (!ses || typeof ses.setPermissionRequestHandler !== 'function') return false;
  const allow = (perm) => WEBVIEW_ALLOWED_PERMISSIONS.has(String(perm));
  try { ses.setPermissionRequestHandler((_wc, perm, cb) => { try { cb(allow(perm)); } catch (_) {} }); } catch (_) {}
  try { if (typeof ses.setPermissionCheckHandler === 'function') ses.setPermissionCheckHandler((_wc, perm) => allow(perm)); } catch (_) {}
  try { if (typeof ses.setDevicePermissionHandler === 'function') ses.setDevicePermissionHandler(() => false); } catch (_) {}
  for (const k of ['select-hid-device', 'select-serial-port', 'select-usb-device']) {
    try { if (typeof ses.on === 'function') ses.on(k, (event, _details, cb) => { try { event.preventDefault(); } catch (_) {} if (typeof cb === 'function') cb(''); }); } catch (_) {}
  }
  return true;
}
function installWebviewFileGuard(app, { session, net, sandbox } = {}) {
  if (!app || !session || !net) return;
  const known = () => { for (const part of WEBVIEW_PARTITIONS) { try { guardSessionFileLoads(session.fromPartition(part), net, sandbox); guardSessionPermissions(session.fromPartition(part)); } catch (_) { /* next */ } } };
  if (typeof app.isReady === 'function' && app.isReady()) known(); else app.once('ready', known);
  // Any other web view gets the guard too, as soon as it is made (never the app's own default session).
  app.on('web-contents-created', (_e, wc) => {
    try {
      if (!wc || typeof wc.getType !== 'function' || wc.getType() !== 'webview') return;
      if (!wc.session || wc.session === session.defaultSession) return;
      guardSessionFileLoads(wc.session, net, sandbox);
      guardSessionPermissions(wc.session);
    } catch (_) { /* never break a web view over this */ }
  });
}

module.exports = {
  isTrustedRendererEvent,
  isAllowedAppNavigation,
  isAllowedIpcSender,
  isSafeExternalUrl,
  isAppExternalUrl,
  guardShellOpenExternal,
  lockAppWindow,
  lockContentWindow,
  installPopupBackstop,
  sameOrigin,
  attachWindowHardening,
  safeDecodeUri,
  isBlockedCredentialTarget,
  installWebviewFileGuard,
  guardSessionFileLoads,
  setFileLoadPolicy,
  guardSessionPermissions,
  WEBVIEW_ALLOWED_PERMISSIONS,
  WEBVIEW_PARTITIONS,
};
