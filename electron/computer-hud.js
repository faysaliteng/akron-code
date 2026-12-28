'use strict';
/**
 * Cross-platform Computer Use HUD (Claude-parity Halo + Phantom Cursor + Stop/Esc Pill).
 *
 * Renders:
 *   1. Non-activating click-through full-display overlay (`overlayWin`) with an
 *      Emerald `#10b981` pulsing inset perimeter glow, smooth phantom cursor +
 *      "Akron" badge + action label, and click ripples.
 *   2. Floating top-center pill (`pillWin`) with a clickable `Stop (Esc)` button
 *      and a temporary global `Escape` shortcut so a user can halt Computer Use
 *      immediately at any point.
 *
 * Both windows enable `setContentProtection(true)` and are hidden cleanly around
 * screenshots via `withHiddenForCapture(fn)` so the model sees only real pixels.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

let hudEnabled = true;
let overlayWin = null;
let pillWin = null;
let currentDisplayId = null;
let hudVisible = false;
let idleTimer = null;
let escRegistered = false;
let quitHooked = false;
let stoppedUntilMs = 0;
let stopReason = '';
let lastLabel = 'Computer Use';
let hudHtmlPath = '';
let pillHtmlPath = '';
const stopListeners = new Set();
const sessionEndListeners = new Set(); // window-modes.js: a finished run gives the window back soon
const activityListeners = new Set(); // window-modes.js: compact the app while the agent acts

const IDLE_HIDE_MS = 4500;
// SwoopDive: while a run is live the HUD (and its Stop) stays up between labels: a long `type`, a settle or the
// model thinking used to outlast the 4.5 s idle timer and take Stop and Esc away. In Background mode the
// keyboard is the user's, so bare Escape is left to their apps and the stop key is Cmd/Ctrl+Shift+Esc only.
let session = { active: false, bareEscape: true };
let sessionBeat = null; // while a run is live the "Using your computer" badge is kept up between actions
const STOP_COOLDOWN_MS = 2500;

function getElectron() {
  try {
    const el = require('electron');
    if (el && el.BrowserWindow && el.screen && el.app) return el;
  } catch (_) {}
  return null;
}

function isHeadlessOrTest() {
  return process.env.AKRON_NO_DIALOG === '1'
    || !!process.env.NODE_TEST_CONTEXT
    || !hudEnabled;
}

function setHudEnabled(v) {
  hudEnabled = !!v;
  if (!hudEnabled) hideHud();
  return hudEnabled;
}

function isHudEnabled() { return hudEnabled; }

function onActivity(fn) {
  if (typeof fn === 'function') activityListeners.add(fn);
  return () => activityListeners.delete(fn);
}

function onStop(fn) {
  if (typeof fn !== 'function') return () => {};
  stopListeners.add(fn);
  return () => stopListeners.delete(fn);
}

/** `fn` runs when a SwoopDive run ends (its session goes from live to over). */
function onSessionEnd(fn) {
  if (typeof fn !== 'function') return () => {};
  sessionEndListeners.add(fn);
  return () => sessionEndListeners.delete(fn);
}

function isStopped() {
  return Date.now() < stoppedUntilMs;
}

function assertNotStopped() {
  if (isStopped()) {
    throw new Error(`Computer Use stopped by user (${stopReason || 'Esc / Stop button'}).`);
  }
}

function clearStop() {
  stoppedUntilMs = 0;
  stopReason = '';
}

function triggerEmergencyStop(reason = 'Escape / Stop', cooldownMs = STOP_COOLDOWN_MS) {
  stoppedUntilMs = Date.now() + Math.max(200, Number(cooldownMs) || STOP_COOLDOWN_MS);
  stopReason = String(reason || 'Escape / Stop');
  hideHud();
  for (const fn of stopListeners) {
    try { fn(stopReason); } catch (_) {}
  }
  return { ok: true, stoppedUntilMs, reason: stopReason };
}

function buildOverlayHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: transparent; overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  #glow {
    position: fixed; inset: 0; pointer-events: none;
    box-shadow:
      inset 0 0 0 2px rgba(16, 185, 129, 0.72),
      inset 0 0 36px rgba(16, 185, 129, 0.34),
      inset 0 0 88px rgba(16, 185, 129, 0.16);
    animation: glowPulse 2.2s ease-in-out infinite;
  }
  @keyframes glowPulse {
    0%, 100% { opacity: 0.78; }
    50% { opacity: 1; }
  }
  #marks { position: fixed; inset: 0; pointer-events: none; }
  .mk {
    position: absolute; pointer-events: none;
    border: 1.5px solid rgba(16, 185, 129, 0.85);
    border-radius: 4px;
    box-shadow: 0 0 0 1px rgba(6, 40, 30, 0.45);
  }
  .mk > b {
    position: absolute; left: -1px; top: -16px;
    font: 700 10px/14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: #06281e; background: #a7f3d0; border: 1px solid #10b981;
    border-radius: 3px; padding: 0 3px; white-space: nowrap;
  }
  .mk.focus { border-color: #fbbf24; }
  .mk.focus > b { background: #fde68a; border-color: #fbbf24; }
  .mk.secure { border-style: dashed; border-color: #f87171; }
  .mk.secure > b { background: #fecaca; border-color: #f87171; }
  .mk.hit { border-width: 3px; border-color: #34d399; }
  /* SwoopDive guide: circles, arrows and a step card drawn over the screen (Background mode shows where
     the agent acts while the real pointer stays the user's). */
  #guide { position: fixed; inset: 0; pointer-events: none; }
  #guide svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  #guide .gc { fill: rgba(16, 185, 129, 0.10); stroke: #10b981; stroke-width: 2.5; }
  #guide .ga { stroke: #10b981; stroke-width: 2.5; fill: none; stroke-linecap: round; }
  #guide .gl { font: 600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #06281e; }
  #guide .glbg { fill: #a7f3d0; stroke: #10b981; stroke-width: 1; rx: 3; }
  #card {
    position: fixed; left: 50%; bottom: 72px; transform: translateX(-50%);
    max-width: 440px; padding: 8px 12px; border-radius: 10px;
    background: rgba(11, 20, 17, 0.94); border: 1px solid rgba(16, 185, 129, 0.65); color: #ecfdf5;
    font-size: 12px; line-height: 1.35; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4); display: none; pointer-events: none;
  }
  #card b { color: #a7f3d0; font-weight: 700; }
  #card .step { display: inline-block; margin-right: 8px; padding: 0 6px; border-radius: 999px; background: #10b981; color: #06281e; font-weight: 700; font-size: 11px; }
  #cursor-wrap {
    position: fixed; left: 0; top: 0; pointer-events: none;
    transform: translate3d(-999px, -999px, 0);
    transition: transform 95ms cubic-bezier(0.22, 1, 0.36, 1);
    display: flex; align-items: flex-start; gap: 6px;
    will-change: transform;
  }
  #pointer {
    width: 22px; height: 22px;
    filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.55));
  }
  #tag {
    margin-top: 12px;
    background: rgba(11, 20, 17, 0.92);
    border: 1px solid rgba(16, 185, 129, 0.65);
    color: #ecfdf5;
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.01em;
    white-space: nowrap;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
    display: flex; align-items: center; gap: 5px;
  }
  #tag .dot {
    width: 6px; height: 6px; border-radius: 50%; background: #10b981;
  }
  #tag .act { color: #a7f3d0; font-weight: 500; }
  #ripple {
    position: fixed; left: 0; top: 0; width: 28px; height: 28px;
    margin-left: -14px; margin-top: -14px;
    border-radius: 50%;
    border: 2px solid #10b981;
    background: rgba(16, 185, 129, 0.22);
    pointer-events: none;
    opacity: 0;
    transform: translate3d(-999px, -999px, 0) scale(0.35);
  }
  #ripple.pop {
    animation: ripplePop 380ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
  }
  @keyframes ripplePop {
    0% { opacity: 0.95; transform: translate3d(var(--rx), var(--ry), 0) scale(0.35); }
    100% { opacity: 0; transform: translate3d(var(--rx), var(--ry), 0) scale(1.75); }
  }
</style>
</head>
<body>
  <div id="glow"></div>
  <div id="marks"></div>
  <div id="guide"><svg xmlns="http://www.w3.org/2000/svg"><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#10b981"/></marker></defs><g id="gg"></g></svg></div>
  <div id="card"></div>
  <div id="ripple"></div>
  <div id="cursor-wrap">
    <svg id="pointer" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 2.5L20 12.2L12.7 14.1L9.6 21.2Z" fill="#10b981" stroke="#06281e" stroke-width="1.6" stroke-linejoin="round" />
    </svg>
    <div id="tag"><span class="dot"></span><span>Akron</span><span class="act" id="act">Working</span></div>
  </div>
  <script>
    // SwoopDive element marks: [{ id, x, y, w, h, focused, secure }] in overlay-local points.
    window.__akronSetMarks = (marks, hitId) => {
      const box = document.getElementById('marks');
      if (!box) return;
      box.textContent = '';
      for (const m of (Array.isArray(marks) ? marks : [])) {
        if (!m || !Number.isFinite(m.x) || !Number.isFinite(m.y)) continue;
        const d = document.createElement('div');
        d.className = 'mk' + (m.focused ? ' focus' : '') + (m.secure ? ' secure' : '') + (hitId && m.id === hitId ? ' hit' : '');
        d.style.left = Math.round(m.x) + 'px'; d.style.top = Math.round(m.y) + 'px';
        d.style.width = Math.max(4, Math.round(m.w || 0)) + 'px'; d.style.height = Math.max(4, Math.round(m.h || 0)) + 'px';
        const b = document.createElement('b'); b.textContent = String(m.id || ''); d.appendChild(b);
        box.appendChild(d);
      }
    };
    // SwoopDive guide: { circles: [{x,y,r,label}], arrows: [{x1,y1,x2,y2,label}], card: {step, of, title, text} } in overlay-local points.
    window.__akronSetGuide = (g) => {
      const gg = document.getElementById('gg');
      const card = document.getElementById('card');
      if (!gg || !card) return;
      gg.textContent = '';
      const NS = 'http://www.w3.org/2000/svg';
      const mk = (tag, attrs) => { const el = document.createElementNS(NS, tag); for (const k of Object.keys(attrs || {})) el.setAttribute(k, String(attrs[k])); return el; };
      const label = (x, y, text) => { if (!text) return; const t = String(text).slice(0, 40); const w = t.length * 6.4 + 8; gg.appendChild(mk('rect', { class: 'glbg', x: x - w / 2, y: y - 7, width: w, height: 15 })); const tx = mk('text', { class: 'gl', x: x, y: y + 4, 'text-anchor': 'middle' }); tx.textContent = t; gg.appendChild(tx); };
      for (const c of (g && Array.isArray(g.circles) ? g.circles : [])) { if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) continue; const r = Math.max(10, Number(c.r) || 22); gg.appendChild(mk('circle', { class: 'gc', cx: c.x, cy: c.y, r })); label(c.x, c.y - r - 10, c.label); }
      for (const a of (g && Array.isArray(g.arrows) ? g.arrows : [])) { if (![a.x1, a.y1, a.x2, a.y2].every(Number.isFinite)) continue; gg.appendChild(mk('path', { class: 'ga', d: 'M' + a.x1 + ',' + a.y1 + ' L' + a.x2 + ',' + a.y2, 'marker-end': 'url(#ah)' })); label((a.x1 + a.x2) / 2, (a.y1 + a.y2) / 2 - 10, a.label); }
      const k = g && g.card;
      if (k && (k.title || k.text)) { card.textContent = ''; if (k.step) { const st = document.createElement('span'); st.className = 'step'; st.textContent = k.of ? (k.step + ' / ' + k.of) : String(k.step); card.appendChild(st); } if (k.title) { const b = document.createElement('b'); b.textContent = String(k.title).slice(0, 80); card.appendChild(b); } if (k.text) { const t = document.createElement('div'); t.textContent = String(k.text).slice(0, 240); card.appendChild(t); } card.style.display = 'block'; }
      else card.style.display = 'none';
    };
    window.__akronMoveCursor = (x, y, label, ripple) => {
      const wrap = document.getElementById('cursor-wrap');
      const act = document.getElementById('act');
      if (act && label) act.textContent = label;
      if (wrap && Number.isFinite(x) && Number.isFinite(y)) {
        wrap.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
      }
      if (ripple && Number.isFinite(x) && Number.isFinite(y)) {
        const rp = document.getElementById('ripple');
        if (rp) {
          rp.classList.remove('pop');
          rp.style.setProperty('--rx', Math.round(x) + 'px');
          rp.style.setProperty('--ry', Math.round(y) + 'px');
          void rp.offsetWidth;
          rp.classList.add('pop');
        }
      }
    };
  </script>
</body>
</html>`;
}

function buildPillHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: transparent; overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    display: flex; align-items: center; justify-content: center;
  }
  .pill {
    display: flex; align-items: center; gap: 9px;
    padding: 6px 8px 6px 12px;
    background: rgba(11, 18, 16, 0.94);
    border: 1px solid rgba(16, 185, 129, 0.55);
    border-radius: 999px;
    color: #ecfdf5;
    font-size: 12px; font-weight: 600;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    user-select: none;
  }
  .dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: #10b981;
    box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22);
    animation: p 1.6s ease-in-out infinite;
  }
  @keyframes p { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
  .txt { white-space: nowrap; }
  .act { color: #a7f3d0; font-weight: 500; max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button {
    border: 1px solid rgba(239, 68, 68, 0.48);
    background: rgba(239, 68, 68, 0.16);
    color: #fecaca;
    border-radius: 999px;
    padding: 3px 10px;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  button:hover { background: rgba(239, 68, 68, 0.30); color: #fff; }
</style>
</head>
<body>
  <div class="pill">
    <span class="dot"></span>
    <span class="txt">Akron is working</span>
    <span class="act" id="act">Screen</span>
    <button id="stop" type="button">Stop (Esc)</button>
  </div>
  <script>
    window.__akronSetLabel = (lbl) => {
      const el = document.getElementById('act');
      if (el && lbl) el.textContent = lbl;
    };
    document.getElementById('stop').addEventListener('click', () => {
      window.location.hash = 'stop-' + Date.now();
    });
  </script>
</body>
</html>`;
}

function ensureHtmlFiles() {
  const dir = path.join(os.tmpdir(), 'autobot-hud');
  fs.mkdirSync(dir, { recursive: true });
  if (!hudHtmlPath || !fs.existsSync(hudHtmlPath)) {
    hudHtmlPath = path.join(dir, 'cu-overlay.html');
    fs.writeFileSync(hudHtmlPath, buildOverlayHtml(), 'utf8');
  }
  if (!pillHtmlPath || !fs.existsSync(pillHtmlPath)) {
    pillHtmlPath = path.join(dir, 'cu-pill.html');
    fs.writeFileSync(pillHtmlPath, buildPillHtml(), 'utf8');
  }
}

function resolveDisplay(el, displayIndex = 0) {
  const all = el.screen.getAllDisplays();
  if (!all.length) return el.screen.getPrimaryDisplay();
  const idx = Math.max(0, Math.min(Number(displayIndex) || 0, all.length - 1));
  return all[idx] || el.screen.getPrimaryDisplay();
}

function registerEscapeShortcut(el) {
  if (escRegistered || !el || !el.globalShortcut) return;
  try {
    let okHotkey = false;
    try { okHotkey = !!el.globalShortcut.register('CommandOrControl+Shift+Escape', () => triggerEmergencyStop('Hotkey Stop')); } catch (_) {}
    const okPrimary = session.bareEscape ? el.globalShortcut.register('Escape', () => triggerEmergencyStop('Escape key')) : okHotkey;
    escRegistered = !!okPrimary;
  } catch (_) {
    escRegistered = false;
  }
}

/**
 * SwoopDive run lifetime: `{ active: true, bareEscape }` keeps the HUD up (no idle hide) until
 * `{ active: false }`; `bareEscape: false` leaves Escape to the user's apps. `ownSign`: SwoopDive shows its own
 * sign and pointer (swoopdive/src/badge.js), so the pill and the overlay stay away; the window still hears of the activity.
 */
function setSession({ active = false, bareEscape = true, ownSign = false } = {}) {
  const el = getElectron();
  const wasRegistered = escRegistered;
  const wasActive = !!session.active;
  session = { active: !!active, bareEscape: active ? bareEscape !== false : true, ownSign: !!active && !!ownSign };
  if (wasRegistered && el) { unregisterEscapeShortcut(el); registerEscapeShortcut(el); }
  if (sessionBeat) { clearInterval(sessionBeat); sessionBeat = null; }
  if (session.active) {
    sessionBeat = setInterval(() => { for (const fn of activityListeners) { try { fn(lastLabel); } catch (_) {} } }, 1000);
    if (sessionBeat.unref) sessionBeat.unref();
  }
  if (hudVisible) resetIdleTimer();
  if (wasActive && !session.active) for (const fn of sessionEndListeners) { try { fn(); } catch (_) {} }
  return { ...session };
}

function unregisterEscapeShortcut(el) {
  if (!el || !el.globalShortcut) return;
  try { el.globalShortcut.unregister('Escape'); } catch (_) {}
  try { el.globalShortcut.unregister('CommandOrControl+Shift+Escape'); } catch (_) {}
  escRegistered = false;
}

async function withSuspendedShortcut(fn) {
  const el = getElectron();
  const wasRegistered = escRegistered;
  if (wasRegistered && el) unregisterEscapeShortcut(el);
  try {
    return await fn();
  } finally {
    if (wasRegistered && hudVisible && !isStopped() && el) {
      await new Promise((r) => setTimeout(r, 80));
      if (hudVisible && !isStopped()) registerEscapeShortcut(el);
    }
  }
}

function applyClickThrough(win) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setIgnoreMouseEvents(true, { forward: true });
  } catch (_) {
    try { win.setIgnoreMouseEvents(true); } catch (_) {}
  }
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (session.active) return; // a live SwoopDive run keeps the HUD and its Stop
  idleTimer = setTimeout(() => hideHud(), IDLE_HIDE_MS);
}

async function ensureWindows(displayIndex = 0) {
  if (isHeadlessOrTest()) return false;
  const el = getElectron();
  if (!el || !el.app.isReady()) return false;
  if (!quitHooked) {
    quitHooked = true;
    el.app.once('will-quit', () => hideHud());
  }
  ensureHtmlFiles();
  const disp = resolveDisplay(el, displayIndex);
  const b = disp.bounds || { x: 0, y: 0, width: 1280, height: 800 };
  const winTypeOpt = process.platform === 'darwin'
    ? { type: 'panel' }
    : (process.platform === 'linux' ? { type: 'toolbar' } : {});

  if (!overlayWin || overlayWin.isDestroyed()) {
    overlayWin = new el.BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height,
      transparent: true,
      frame: false,
      roundedCorners: false,
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      movable: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      enableLargerThanScreen: true,
      ...winTypeOpt,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    overlayWin.akronPasses = true; // the mouse goes through it at all times: swoopdive-underneath.js leaves it alone
    overlayWin.setAlwaysOnTop(true, 'screen-saver');
    overlayWin.setFullScreenable(false);
    applyClickThrough(overlayWin);
    try { overlayWin.setContentProtection(true); } catch (_) {}
    if (process.platform === 'darwin') {
      try { overlayWin.setHiddenInMissionControl(true); } catch (_) {}
    }
    overlayWin.on('closed', () => { overlayWin = null; });
    await overlayWin.loadFile(hudHtmlPath).catch(() => {});
  } else if (currentDisplayId !== disp.id) {
    try { overlayWin.setBounds(b); } catch (_) {}
  }

  const pillW = 340;
  const pillH = 44;
  const px = Math.round(b.x + (b.width - pillW) / 2);
  const py = Math.round(b.y + 10);

  if (!pillWin || pillWin.isDestroyed()) {
    pillWin = new el.BrowserWindow({
      x: px, y: py, width: pillW, height: pillH,
      transparent: true,
      frame: false,
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      movable: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      ...winTypeOpt,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    pillWin.setAlwaysOnTop(true, 'screen-saver');
    pillWin.setFullScreenable(false);
    try { pillWin.setContentProtection(true); } catch (_) {}
    if (process.platform === 'darwin') {
      try { pillWin.setHiddenInMissionControl(true); } catch (_) {}
    }
    pillWin.webContents.on('did-navigate-in-page', (_e, url) => {
      if (String(url || '').includes('#stop')) triggerEmergencyStop('HUD Stop button');
    });
    pillWin.on('closed', () => { pillWin = null; });
    await pillWin.loadFile(pillHtmlPath).catch(() => {});
  } else if (currentDisplayId !== disp.id) {
    try { pillWin.setBounds({ x: px, y: py, width: pillW, height: pillH }); } catch (_) {}
  }

  currentDisplayId = disp.id;
  return true;
}

async function showAction({ displayIndex = 0, x = null, y = null, label = 'Computer Use', ripple = false } = {}) {
  lastLabel = label || 'Computer Use';
  if (session.ownSign) { for (const fn of activityListeners) { try { fn(lastLabel); } catch (_) {} } return true; }
  if (isHeadlessOrTest()) return false;
  const ok = await ensureWindows(displayIndex);
  if (!ok) return false;
  const el = getElectron();
  if (!el) return false;
  const disp = resolveDisplay(el, displayIndex);
  const b = disp.bounds || { x: 0, y: 0 };

  if (overlayWin && !overlayWin.isDestroyed()) {
    if (!overlayWin.isVisible()) overlayWin.showInactive();
    applyClickThrough(overlayWin);
    if (x != null && y != null) {
      const lx = Math.round(Number(x) - b.x);
      const ly = Math.round(Number(y) - b.y);
      overlayWin.webContents.executeJavaScript(
        `window.__akronMoveCursor && window.__akronMoveCursor(${lx}, ${ly}, ${JSON.stringify(lastLabel)}, ${!!ripple});`
      ).catch(() => {});
    }
  }
  if (pillWin && !pillWin.isDestroyed()) {
    if (!pillWin.isVisible()) pillWin.showInactive();
    pillWin.webContents.executeJavaScript(
      `window.__akronSetLabel && window.__akronSetLabel(${JSON.stringify(lastLabel)});`
    ).catch(() => {});
  }
  hudVisible = true;
  registerEscapeShortcut(el);
  resetIdleTimer();
  for (const fn of activityListeners) { try { fn(lastLabel); } catch (_) {} }
  stayOver();
  return true;
}

let overTimer = null;
/**
 * Windows and Linux know one level "on top", where the last one that came up lies highest. While SwoopDive works, the app's
 * own window is small and on top as well (window-modes.js), so the sign and its Stop come up again after it.
 */
function stayOver() {
  if (process.platform === 'darwin') return;
  const up = () => { for (const w of [overlayWin, pillWin]) { try { if (w && !w.isDestroyed() && w.isVisible()) w.moveTop(); } catch (_) {} } };
  up();
  if (overTimer) clearTimeout(overTimer);
  overTimer = setTimeout(up, 300); if (overTimer.unref) overTimer.unref();
}

function hideHud() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const el = getElectron();
  unregisterEscapeShortcut(el);
  hudVisible = false;
  if (overlayWin && !overlayWin.isDestroyed()) {
    clearMarks();
    try { overlayWin.hide(); } catch (_) {}
  }
  if (pillWin && !pillWin.isDestroyed()) {
    try { pillWin.hide(); } catch (_) {}
  }
}

async function withHiddenForCapture(fn) {
  if (isHeadlessOrTest() || (!overlayWin && !pillWin)) return fn();
  const wasOverlayVisible = !!(overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible());
  const wasPillVisible = !!(pillWin && !pillWin.isDestroyed() && pillWin.isVisible());
  if (wasOverlayVisible) { try { overlayWin.hide(); } catch (_) {} }
  if (wasPillVisible) { try { pillWin.hide(); } catch (_) {} }
  if (wasOverlayVisible || wasPillVisible) {
    await new Promise((r) => setTimeout(r, 65));
  }
  try {
    return await fn();
  } finally {
    if (hudVisible && !isStopped()) {
      if (wasOverlayVisible && overlayWin && !overlayWin.isDestroyed()) {
        try { overlayWin.showInactive(); } catch (_) {}
      }
      if (wasPillVisible && pillWin && !pillWin.isDestroyed()) {
        try { pillWin.showInactive(); } catch (_) {}
      }
    }
  }
}

async function previewHud(durationMs = 1800) {
  clearStop();
  const el = getElectron();
  if (!el || isHeadlessOrTest()) return { ok: true, previewed: false, reason: 'headless_or_test' };
  const disp = resolveDisplay(el, 0);
  const b = disp.bounds || { x: 0, y: 0, width: 1280, height: 800 };
  const cx = Math.round(b.x + b.width / 2);
  const cy = Math.round(b.y + b.height / 2);
  await showAction({ displayIndex: 0, x: cx, y: cy, label: 'HUD Preview', ripple: true });
  setTimeout(() => { hideHud(); }, Math.min(Math.max(500, Number(durationMs) || 1800), 6000));
  return { ok: true, previewed: true };
}

/**
 * SwoopDive: draw numbered element marks on the overlay (screen points → overlay-local).
 * `hitId` highlights the element about to be acted on. Shows the HUD if needed.
 */
async function showMarks({ displayIndex = 0, marks = [], hitId = null, label = 'SwoopDive' } = {}) {
  if (!hudEnabled || isStopped() || isHeadlessOrTest()) return false;
  const el = getElectron();
  if (!el) return false;
  const ok = await ensureWindows(displayIndex);
  if (!ok || !overlayWin || overlayWin.isDestroyed()) return false;
  const disp = resolveDisplay(el, displayIndex);
  const b = disp.bounds || { x: 0, y: 0 };
  const local = (Array.isArray(marks) ? marks : []).slice(0, 400).map((m) => ({
    id: String(m.id || ''), x: Number(m.x) - b.x, y: Number(m.y) - b.y, w: Number(m.w) || 0, h: Number(m.h) || 0, focused: !!m.focused, secure: !!m.secure,
  }));
  try {
    await overlayWin.webContents.executeJavaScript(`window.__akronSetMarks && window.__akronSetMarks(${JSON.stringify(local)}, ${JSON.stringify(hitId)});`);
  } catch (_) { return false; }
  await showAction({ displayIndex, label }).catch(() => {});
  return true;
}

function clearMarks() {
  if (overlayWin && !overlayWin.isDestroyed()) {
    try { overlayWin.webContents.executeJavaScript('window.__akronSetMarks && window.__akronSetMarks([], null); window.__akronSetGuide && window.__akronSetGuide(null);').catch(() => {}); } catch (_) {}
  }
}

/**
 * SwoopDive guide drawings: circles around targets, arrows between points and one step card, in screen
 * points (converted to the overlay's display). `{ circles: [{x,y,r,label}], arrows: [{x1,y1,x2,y2,label}], card: {step, of, title, text} }`.
 */
async function showGuide({ displayIndex = 0, circles = [], arrows = [], card = null } = {}) {
  if (!hudEnabled || isStopped() || isHeadlessOrTest()) return false;
  const el = getElectron();
  if (!el) return false;
  const ok = await ensureWindows(displayIndex);
  if (!ok || !overlayWin || overlayWin.isDestroyed()) return false;
  const b = (resolveDisplay(el, displayIndex).bounds) || { x: 0, y: 0 };
  const g = {
    circles: (Array.isArray(circles) ? circles : []).slice(0, 40).map((c) => ({ x: Number(c.x) - b.x, y: Number(c.y) - b.y, r: Number(c.r) || 22, label: c.label ? String(c.label).slice(0, 40) : '' })),
    arrows: (Array.isArray(arrows) ? arrows : []).slice(0, 40).map((a) => ({ x1: Number(a.x1) - b.x, y1: Number(a.y1) - b.y, x2: Number(a.x2) - b.x, y2: Number(a.y2) - b.y, label: a.label ? String(a.label).slice(0, 40) : '' })),
    card: card && typeof card === 'object' ? { step: card.step, of: card.of, title: card.title ? String(card.title).slice(0, 80) : '', text: card.text ? String(card.text).slice(0, 240) : '' } : null,
  };
  try { await overlayWin.webContents.executeJavaScript(`window.__akronSetGuide && window.__akronSetGuide(${JSON.stringify(g)});`); } catch (_) { return false; }
  return true;
}
function clearGuide() {
  if (overlayWin && !overlayWin.isDestroyed()) { try { overlayWin.webContents.executeJavaScript('window.__akronSetGuide && window.__akronSetGuide(null);').catch(() => {}); } catch (_) {} }
}

function status() {
  return {
    hudEnabled,
    hudVisible,
    escRegistered,
    session: { ...session },
    stopped: isStopped(),
    stoppedUntilMs,
    stopReason,
  };
}

module.exports = {
  showGuide, clearGuide,
  onActivity,
  setHudEnabled,
  isHudEnabled,
  onStop,
  onSessionEnd,
  isStopped,
  assertNotStopped,
  clearStop,
  triggerEmergencyStop,
  showAction,
  showMarks,
  clearMarks,
  hideHud,
  setSession,
  // Tests: the shortcut and idle-timer internals the SwoopDive session changes.
  _test: { registerEscapeShortcut: (el) => registerEscapeShortcut(el), resetIdleTimer: () => resetIdleTimer(), idleArmed: () => !!idleTimer, setVisible: (v) => { hudVisible = !!v; } },
  withHiddenForCapture,
  withSuspendedShortcut,
  previewHud,
  status,
};
