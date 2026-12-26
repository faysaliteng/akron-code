'use strict';

const fs = require('fs');
const path = require('path');

const APP_USER_MODEL_ID = 'com.akronbot.app';

// Characters XML 1.0 does not allow at all (C0 controls other than tab/LF/CR, lone surrogates, U+FFFE/U+FFFF): one
// of them in agent output made the whole Windows toast XML invalid and the notification was lost (hunt 58).
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function escapeXml(str) {
  return String(str == null ? '' : str)
    .replace(XML_INVALID, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toFileUri(filePath) {
  if (!filePath) return '';
  let norm = String(filePath).replace(/\\/g, '/');
  if (!norm.startsWith('/')) norm = '/' + norm;
  const encoded = norm.split('/').map((seg, i) => (i === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg))).join('/');
  return 'file://' + encoded;
}

function resolveNotificationIconPath({
  isPackaged = false,
  resourcesPath = process.resourcesPath,
  appRoot = path.join(__dirname, '..'),
  fsMod = fs,
} = {}) {
  const candidates = [];
  if (isPackaged && resourcesPath) {
    candidates.push(path.join(resourcesPath, 'icon.png'));
  }
  if (appRoot) {
    candidates.push(path.join(appRoot, 'build', 'icon.png'));
  }
  for (const candidate of candidates) {
    if (!candidate || candidate.includes('.asar')) continue;
    try {
      if (fsMod.existsSync(candidate)) return candidate;
    } catch (_) {}
  }
  return null;
}

function resolveAppIconPath({
  platform = process.platform,
  isPackaged = false,
  resourcesPath = process.resourcesPath,
  appRoot = path.join(__dirname, '..'),
  fsMod = fs,
} = {}) {
  if (platform === 'win32') {
    const icoCandidates = [];
    if (isPackaged && resourcesPath) {
      icoCandidates.push(path.join(resourcesPath, 'icon.ico'));
    }
    if (appRoot) {
      icoCandidates.push(path.join(appRoot, 'build', 'icon.ico'));
    }
    for (const candidate of icoCandidates) {
      if (!candidate || candidate.includes('.asar')) continue;
      try {
        if (fsMod.existsSync(candidate)) return candidate;
      } catch (_) {}
    }
  }
  return resolveNotificationIconPath({ isPackaged, resourcesPath, appRoot, fsMod });
}

function buildWindowsToastXml({ title = 'Akron Code', subtitle = '', body = '', iconPath = null, sound = false } = {}) {
  const logoTag = iconPath
    ? `<image placement="appLogoOverride" src="${escapeXml(toFileUri(iconPath))}"/>`
    : '';
  const subTag = subtitle ? `<text>${escapeXml(subtitle)}</text>` : '';
  const bodyTag = body ? `<text>${escapeXml(body)}</text>` : '';
  const audioTag = sound ? '' : '<audio silent="true"/>';
  return (
    `<toast>` +
      `<visual>` +
        `<binding template="ToastGeneric">` +
          logoTag +
          `<text>${escapeXml(title || 'Akron Code')}</text>` +
          subTag +
          bodyTag +
        `</binding>` +
      `</visual>` +
      audioTag +
    `</toast>`
  );
}

function buildNotificationOptions({
  title = 'Akron Code',
  subtitle = '',
  body = '',
  platform = process.platform,
  iconPath = null,
  sound = false,
} = {}) {
  const cleanTitle = String(title || 'Akron Code').slice(0, 120);
  const cleanSubtitle = String(subtitle || '').slice(0, 120);
  const cleanBody = String(body || '').slice(0, 240);
  const silent = !sound;

  if (platform === 'win32') {
    const opts = {
      title: cleanTitle,
      body: cleanBody,
      silent,
    };
    if (iconPath) {
      opts.icon = iconPath;
      opts.toastXml = buildWindowsToastXml({
        title: cleanTitle,
        subtitle: cleanSubtitle,
        body: cleanBody,
        iconPath,
        sound: !!sound,
      });
    }
    return opts;
  }

  if (platform === 'linux') {
    const opts = {
      title: cleanTitle,
      body: cleanBody,
      silent,
    };
    if (iconPath) opts.icon = iconPath;
    return opts;
  }

  const darwinOpts = {
    title: cleanTitle,
    body: cleanBody,
    silent,
  };
  if (cleanSubtitle) darwinOpts.subtitle = cleanSubtitle;
  return darwinOpts;
}

function isAnyWindowFocused(wins) {
  for (const w of wins) {
    if (!w) continue;
    try {
      if (typeof w.isDestroyed === 'function' && w.isDestroyed()) continue;
      const visible = typeof w.isVisible === 'function' ? w.isVisible() : true;
      const minimized = typeof w.isMinimized === 'function' ? w.isMinimized() : false;
      const focused = typeof w.isFocused === 'function' ? w.isFocused() : false;
      if (visible && !minimized && focused) return true;
    } catch (_) {}
  }
  return false;
}

/** A test run or an app that nobody sees: nothing of it may reach the notification centre of the person at this computer. */
const testRun = (env = process.env) => !env.GITHUB_ACTIONS && (Boolean(env.NODE_TEST_CONTEXT) || env.AKRON_TEST === '1' || env.AKRON_UNSEEN === '1');

function createNotificationService({
  platform = process.platform,
  env = process.env,
  isPackaged = () => false,
  resourcesPath = () => process.resourcesPath,
  appRoot = path.join(__dirname, '..'),
  fsMod = fs,
  NotificationClass = null,
  appMod = null,
  getWindows = null,
  getMainWindow = () => null,
  focusMainWindow = () => null,
  // Hunt 47: called after a click reached a window's renderer (at once, or later once a parked click is delivered);
  // the update service opens Settings from here.
  onClickDelivered = null,
  execFileFn = null,
} = {}) {
  let unreadCount = 0;
  let pendingClick = null; // a notification click that arrived while no window existed
  let waitTimer = null;
  const MAX_ACTIVE_NOTIFICATIONS = 50;
  const WINDOW_WAIT_MS = 30000;
  const AFTER_LOAD_MS = 1500; // the renderer subscribes to autobot:event shortly after the page loads

  function sendClick(win, click) {
    if (!win || !win.webContents || typeof win.webContents.send !== 'function') return false;
    try { win.webContents.send('autobot:event', click); return true; } catch (_) { return false; }
  }

  function delivered(win, click) {
    if (typeof onClickDelivered !== 'function') return;
    try { onClickDelivered(win, click); } catch (_) {}
  }

  // Hunt 47: a window that is still loading has no renderer listening yet (a click sent now is lost), so it
  // counts as no window.
  function windowReady(w) {
    if (!w) return false;
    try { if (typeof w.isDestroyed === 'function' && w.isDestroyed()) return false; } catch (_) { return false; }
    try { if (w.webContents && typeof w.webContents.isLoading === 'function' && w.webContents.isLoading()) return false; } catch (_) { return false; }
    return true;
  }

  /** Deliver a parked click to `win` (main.js can call this once its renderer is ready). Returns true if one was sent. */
  function deliverPendingClick(win) {
    if (!pendingClick) return false;
    const click = pendingClick;
    if (win && typeof win.isDestroyed === 'function' && win.isDestroyed()) return false;
    if (!sendClick(win, click)) return false;
    pendingClick = null;
    if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
    delivered(win, click);
    return true;
  }

  function waitForWindow() {
    if (waitTimer) return;
    const started = Date.now();
    const tick = () => {
      waitTimer = null;
      if (!pendingClick) return;
      const w = typeof getMainWindow === 'function' ? getMainWindow() : null;
      const alive = w && !(typeof w.isDestroyed === 'function' && w.isDestroyed());
      const loading = alive && w.webContents && typeof w.webContents.isLoading === 'function' ? w.webContents.isLoading() : false;
      if (alive && !loading) {
        // Loaded: give the renderer a moment to subscribe, then send; a click that finds no window stays parked.
        waitTimer = setTimeout(() => { waitTimer = null; deliverPendingClick(w); }, AFTER_LOAD_MS);
        if (waitTimer.unref) waitTimer.unref();
        return;
      }
      if (Date.now() - started > WINDOW_WAIT_MS) { pendingClick = null; return; }
      waitTimer = setTimeout(tick, 250);
      if (waitTimer.unref) waitTimer.unref();
    };
    waitTimer = setTimeout(tick, 250);
    if (waitTimer.unref) waitTimer.unref();
  }

  // Electron 42+ shows macOS notifications through UNNotification, which refuses an
  // app that is not signed with a developer certificate: the Notification emits
  // 'failed' and nothing appears. Then the same title and text go out through
  // macOS's own `display notification`, so the user still sees it.
  function fallbackMac(opts, error) {
    if (platform !== 'darwin') return false;
    if (!execFileFn && testRun()) return false;
    const run = execFileFn || require('child_process').execFile;
    const title = String((opts && opts.title) || 'Akron Code').slice(0, 120);
    const body = String((opts && opts.body) || '').slice(0, 400);
    const subtitle = String((opts && opts.subtitle) || '').slice(0, 120);
    try {
      // Text goes in as arguments, never into the script, so quotes in it cannot break out.
      run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv)', '-e', 'end run', title, body, subtitle], { timeout: 8000 }, () => {});
      lastFallback = { at: Date.now(), error: String(error || '') };
      try { require('./debug-logger').record('info', 'notify', 'mac-fallback', { error: String(error || '').slice(0, 200) }); } catch (_) {}
      return true;
    } catch (_) { return false; }
  }
  let lastFallback = null;
  const activeNotifications = new Set();

  function getElectronBindings() {
    let Notif = NotificationClass;
    let appObj = appMod;
    if (!Notif || !appObj) {
      try {
        const electron = require('electron');
        if (!Notif) Notif = electron.Notification;
        if (!appObj) appObj = electron.app;
      } catch (_) {}
    }
    return { Notification: Notif, app: appObj };
  }

  function listWindows() {
    if (typeof getWindows === 'function') {
      const res = getWindows();
      if (Array.isArray(res)) return res;
    }
    const w = typeof getMainWindow === 'function' ? getMainWindow() : null;
    return w ? [w] : [];
  }

  function clearAttention(win = null) {
    unreadCount = 0;
    const { app } = getElectronBindings();
    if (platform === 'darwin' && app && app.dock && typeof app.dock.setBadge === 'function') {
      try { app.dock.setBadge(''); } catch (_) {}
    }
    const target = win || (typeof getMainWindow === 'function' ? getMainWindow() : null);
    const seen = new Set();
    for (const w of [target, ...listWindows()]) {
      if (!w || seen.has(w)) continue;
      seen.add(w);
      if (platform === 'win32' && typeof w.flashFrame === 'function') {
        try { w.flashFrame(false); } catch (_) {}
      }
    }
  }

  function notify(payload = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const { Notification, app } = getElectronBindings();

    const focused = isAnyWindowFocused(listWindows());
    if (focused && !p.force && !p.notifyWhenFocused) {
      return { ok: true, shown: false, reason: 'focused' };
    }

    if (platform === 'linux' && (!env || (!env.DISPLAY && !env.WAYLAND_DISPLAY))) {
      return { ok: false, shown: false, reason: 'headless_linux' };
    }

    if (!Notification || (typeof Notification.isSupported === 'function' && !Notification.isSupported())) {
      return { ok: false, shown: false, reason: 'unsupported' };
    }

    const packaged = typeof isPackaged === 'function' ? !!isPackaged() : !!isPackaged;
    const resPath = typeof resourcesPath === 'function' ? resourcesPath() : resourcesPath;
    const iconPath = resolveNotificationIconPath({
      isPackaged: packaged,
      resourcesPath: resPath,
      appRoot,
      fsMod,
    });

    const opts = buildNotificationOptions({
      title: p.title || 'Akron Code',
      subtitle: p.subtitle || '',
      body: p.body || '',
      platform,
      iconPath,
      sound: !!p.sound,
    });

    let notif;
    try {
      notif = new Notification(opts);
    } catch (err) {
      return { ok: false, shown: false, reason: 'construct_failed', error: String((err && err.message) || err) };
    }

    // Keep the Notification referenced until it closes (a garbage-collected one never fires 'click').
    // A hard cap bounds the set for platforms that never emit 'close'.
    activeNotifications.add(notif);
    if (activeNotifications.size > MAX_ACTIVE_NOTIFICATIONS) {
      const oldest = activeNotifications.values().next().value;
      if (oldest !== notif) activeNotifications.delete(oldest);
    }

    const release = () => {
      activeNotifications.delete(notif);
    };

    if (typeof notif.on === 'function') {
      notif.on('close', release);
      notif.on('failed', (_e, error) => { release(); fallbackMac(opts, error); });
      notif.on('click', () => {
        release();
        const click = { type: 'notificationClick', convId: p.convId || null, kind: p.kind || 'agent' };
        const focusedWin = (typeof focusMainWindow === 'function' ? focusMainWindow() : null)
          || (typeof getMainWindow === 'function' ? getMainWindow() : null);
        clearAttention(focusedWin);
        // No window yet (focusMainWindow just created one and returned null), or one still loading (its renderer
        // is not subscribed): keep the click and deliver it once the window has loaded (or when main.js reports
        // the renderer ready), instead of losing the conversation.
        if (!windowReady(focusedWin)) { pendingClick = click; waitForWindow(); return; }
        if (sendClick(focusedWin, click)) delivered(focusedWin, click);
      });
    }

    if (!focused) {
      const mainWin = typeof getMainWindow === 'function' ? getMainWindow() : null;
      if (platform === 'win32' && mainWin && typeof mainWin.flashFrame === 'function') {
        try { mainWin.flashFrame(true); } catch (_) {}
      }
      if (platform === 'darwin' && app && app.dock) {
        unreadCount += 1;
        if (typeof app.dock.bounce === 'function') {
          try { app.dock.bounce('informational'); } catch (_) {}
        }
        if (typeof app.dock.setBadge === 'function') {
          try { app.dock.setBadge(String(unreadCount)); } catch (_) {}
        }
      }
    }

    if (typeof notif.show === 'function') notif.show();
    return { ok: true, shown: true, iconPath, options: opts };
  }

  return {
    notify,
    clearAttention,
    getUnreadCount: () => unreadCount,
    deliverPendingClick,
    _pendingClick: () => pendingClick,
    _lastFallback: () => lastFallback,
    _activeCount: () => activeNotifications.size,
  };
}

module.exports = {
  APP_USER_MODEL_ID,
  escapeXml,
  toFileUri,
  resolveNotificationIconPath,
  resolveAppIconPath,
  buildWindowsToastXml,
  buildNotificationOptions,
  createNotificationService,
};
