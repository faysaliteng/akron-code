'use strict';
/**
 * Computer Use 2.0 — Cross-platform macOS, Windows 11/10 & Linux OS control.
 *
 * One place for the whole screen (mouse, keyboard, zoom), for one app at a time
 * (app_*, ax_find, menu), for several actions in a row (batch) and for the lock
 * that lets one chat at a time use the computer, without native C++ (`node-gyp`)
 * addons:
 *   - macOS (`darwin`):  JXA + CoreGraphics CGEventPost + System Events + screencapture + sips 1x normalization
 *   - Windows (`win32`): PowerShell + user32.dll + System.Drawing + UIAutomationClient (computer-win-linux.js)
 *   - Linux (`linux`):   xdotool/ydotool + wmctrl + scrot/import/grim + xclip/wl-copy (computer-win-linux.js)
 */

const { exec, execFile, execFileSync, spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const winLinux = require('./computer-win-linux');
const hud = require('./computer-hud');
const helperClient = require('./computer-helper');

// The native helper (native/computer-helper) drives macOS when its binary is
// present; every call below falls back to the JXA path when it is not.
let helperOverride = null;
function helper() { return helperOverride || helperClient.getHelper(); }

let enabled = true;
let lastShot = null;
let activeDisplayIndex = 0;
let lastCursorPos = null;
let lastCaptureMeta = null;

function setEnabled(v) { enabled = !!v; return enabled; }
function isEnabled() { return enabled; }
function gate() {
  if (!enabled) throw new Error('Computer control is disabled. Enable it in Settings → Permissions & Privacy.');
  hud.assertNotStopped();
}
hud.onStop(() => { try { releaseLock(); } catch (_) {} });

// ── Single-session physical input lock (prevents multi-agent cursor wars) ──
function lockFilePath() {
  return path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'computer.lock');
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) return false;
  try { process.kill(n, 0); return true; } catch (_) { return false; }
}

function acquireLock(ownerId = 'default', ttlMs = 15000) {
  const fp = lockFilePath();
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
    if (fs.existsSync(fp)) {
      const cur = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const age = Date.now() - (Number(cur.updatedAt) || 0);
      if (cur.ownerId !== ownerId && age < ttlMs && isPidAlive(cur.pid)) {
        return {
          ok: false,
          holder: cur.ownerId,
          error: `Another session (${cur.ownerId}, pid=${cur.pid}) currently holds the computer input lock. Use app_* tools or wait for it to release.`,
        };
      }
    }
    fs.writeFileSync(fp, JSON.stringify({ ownerId, pid: process.pid, updatedAt: Date.now() }), { mode: 0o600 });
    return { ok: true };
  } catch (_) {
    return { ok: true };
  }
}

// SwoopDive and a chat turn's Computer Use share one helper and both post input: each would read the
// other's events as the user's, and both would type into the same app. A SwoopDive run claims the input for
// its whole length; Computer Use input refuses meanwhile, and a run does not start while Computer Use has
// posted input in the last few seconds or holds the batch lock.
let inputClaim = null; // { owner, at }
let lastCuInputAt = 0;
const CU_RECENT_MS = 4000;
function claimInput(owner = 'swoopdive') {
  if (inputClaim && inputClaim.owner !== owner) return { ok: false, holder: inputClaim.owner, error: `${inputClaim.owner} is using the mouse and keyboard.` };
  if (Date.now() - lastCuInputAt < CU_RECENT_MS) return { ok: false, holder: 'computer-use', error: 'Computer Use is acting in a chat right now. Wait for it to finish, or stop it first.' };
  const lk = acquireLock(owner);
  if (!lk.ok) return { ok: false, holder: lk.holder, error: lk.error };
  inputClaim = { owner, at: Date.now() };
  return { ok: true };
}
function releaseInput(owner = 'swoopdive') {
  if (inputClaim && inputClaim.owner === owner) { inputClaim = null; releaseLock(owner); }
  return { ok: true };
}
function inputClaimedBy() { return inputClaim ? inputClaim.owner : null; }

function releaseLock(ownerId = 'default') {
  const fp = lockFilePath();
  try {
    if (!fs.existsSync(fp)) return { ok: true };
    const cur = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (!ownerId || cur.ownerId === ownerId || !isPidAlive(cur.pid)) {
      fs.rmSync(fp, { force: true });
    }
  } catch (_) {}
  return { ok: true };
}

function execP(cmd, opts = {}) {
  return new Promise((resolve) => {
    const child = exec(cmd, { timeout: opts.timeout || 15000, maxBuffer: 16 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
    if (opts.input != null && child.stdin) {
      // The child may exit before reading (e.g. missing xdotool on Linux): an
      // unhandled EPIPE here would crash the whole app.
      child.stdin.on('error', () => {});
      child.stdin.write(String(opts.input));
      child.stdin.end();
    }
  });
}

// Unit tests must never move the real mouse, press real keys or raise real
// apps on the developer's screen (a stray click opened another app's About box).
// Under `node --test`, anything that would post input or activate an app is
// refused unless a test opts in with AKRON_TEST_REAL_INPUT=1.
const REAL_INPUT_RE = /CGEventPost|keystroke|key code|\bclick\b|\bactivate\b|set visible|perform action|AXPress/i;
function guardRealInput(src) {
  if (!process.env.NODE_TEST_CONTEXT || process.env.AKRON_TEST_REAL_INPUT === '1') return;
  if (!REAL_INPUT_RE.test(String(src || ''))) return;
  if (process.env.AKRON_INPUT_TRACE) {
    try { fs.appendFileSync(process.env.AKRON_INPUT_TRACE, `${new Error('real input').stack}\n--- ${String(src).slice(0, 200)}\n\n`); } catch (_) {}
  }
  throw new Error('Real input is blocked under tests (set AKRON_TEST_REAL_INPUT=1 to allow).');
}

// A hung app answers no Apple Event: `open` and AppleScript both fail with
// -1712 (errAETimeout). Say so plainly — every other route hits the same 2–20 s
// timeout, and a model that is not told why keeps retrying (45 calls, once).
const APP_TIMEOUT_RE = /-1712|AppleEvent timed out|errAETimeout/i;
function appTimeoutError(msg, app) {
  if (!APP_TIMEOUT_RE.test(String(msg || ''))) return null;
  return new Error(`${app || 'The app'} is not responding to macOS (Apple Events timeout -1712), so Akron cannot open it, bring it forward or use its menus. It is probably hung: quit it (Force Quit if needed), reopen it, then retry. Retrying another way will hit the same timeout.`);
}

async function osascript(script) {
  guardRealInput(script);
  const file = path.join(os.tmpdir(), `autobot-osa-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.scpt`);
  fs.writeFileSync(file, String(script || ''), 'utf8');
  try {
    const { err, stdout, stderr } = await execP(`/usr/bin/osascript "${file}"`, { timeout: 20000 });
    if (err) {
      const msg = (stderr || err.message || '').trim();
      if (/assistive access|not allowed/i.test(msg)) {
        throw new Error('Accessibility permission missing: open System Settings › Privacy & Security › Accessibility and enable Akron Code.');
      }
      const target = [...String(script || '').matchAll(/tell (?:application|process) "([^"]+)"/g)].map((m) => m[1]).filter((n) => n !== 'System Events').pop();
      throw appTimeoutError(msg, target) || new Error(msg || 'osascript failed');
    }
    return stdout.trim();
  } finally {
    try { fs.unlinkSync(file); } catch (_) {}
  }
}

async function jxa(src) {
  guardRealInput(src);
  const file = path.join(os.tmpdir(), `autobot-jxa-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.js`);
  fs.writeFileSync(file, src, 'utf8');
  try {
    const { err, stdout, stderr } = await execP(`/usr/bin/osascript -l JavaScript "${file}"`, { timeout: 20000 });
    if (err) throw new Error((stderr || err.message || '').trim() || 'JXA failed');
    return stdout.trim();
  } finally {
    try { fs.unlinkSync(file); } catch (_) {}
  }
}

const JXA_MOUSE = (ops) => `
ObjC.import('CoreGraphics');
function post(t, x, y, btn, clicks) {
  const p = $.CGPointMake(x, y);
  const e = $.CGEventCreateMouseEvent(null, t, p, btn);
  if (e && (typeof e.isNil !== 'function' || !e.isNil())) {
    $.CGEventSetFlags(e, 0); // never inherit a latched Shift/Cmd: that is a Shift-click
    if (clicks) $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, clicks);
    $.CGEventPost($.kCGHIDEventTap, e);
  }
}
${ops}
`;

function mapMouseButton(button) {
  const b = String(button || 'left').toLowerCase().trim();
  if (b === 'right' || b === '2') return 1;
  if (b === 'middle' || b === '3') return 2;
  return 0;
}

function buildMacMouseOps(kind, opts = {}) {
  const x = Math.round(Number(opts.x) || 0);
  const y = Math.round(Number(opts.y) || 0);
  const x2 = Math.round(Number(opts.x2 != null ? opts.x2 : x));
  const y2 = Math.round(Number(opts.y2 != null ? opts.y2 : y));
  const btn = mapMouseButton(opts.button);
  const down = btn === 1 ? '$.kCGEventRightMouseDown' : btn === 2 ? '$.kCGEventOtherMouseDown' : '$.kCGEventLeftMouseDown';
  const up = btn === 1 ? '$.kCGEventRightMouseUp' : btn === 2 ? '$.kCGEventOtherMouseUp' : '$.kCGEventLeftMouseUp';
  const dragEvt = btn === 1 ? '$.kCGEventRightMouseDragged' : btn === 2 ? '$.kCGEventOtherMouseDragged' : '$.kCGEventLeftMouseDragged';

  const glideOps = (opts.glideFrom && (kind === 'move' || kind === 'click'))
    ? winLinux.computeGlidePoints(opts.glideFrom.x, opts.glideFrom.y, x, y, { maxSteps: 12 })
      .slice(0, -1)
      .map((pt) => `post($.kCGEventMouseMoved, ${pt.x}, ${pt.y}, 0, 0);\n  delay(0.011);`)
      .join('\n  ')
    : '';

  if (kind === 'move') return `${glideOps ? glideOps + '\n  ' : ''}post($.kCGEventMouseMoved, ${x}, ${y}, 0, 0);`;
  if (kind === 'down') return `post(${down}, ${x}, ${y}, ${btn}, 1);`;
  if (kind === 'up') return `post(${up}, ${x}, ${y}, ${btn}, 1);`;
  if (kind === 'drag') {
    const startGlide = opts.glideFrom
      ? winLinux.computeGlidePoints(opts.glideFrom.x, opts.glideFrom.y, x, y, { maxSteps: 8 })
        .slice(0, -1)
        .map((pt) => `post($.kCGEventMouseMoved, ${pt.x}, ${pt.y}, 0, 0);\n  delay(0.010);`)
        .join('\n  ')
      : '';
    const dragSteps = winLinux.computeGlidePoints(x, y, x2, y2, { maxSteps: 12 })
      .map((pt) => `post(${dragEvt}, ${pt.x}, ${pt.y}, ${btn}, 1);\n  delay(0.012);`)
      .join('\n  ');
    return `${startGlide ? startGlide + '\n  ' : ''}post($.kCGEventMouseMoved, ${x}, ${y}, 0, 0);\n  post(${down}, ${x}, ${y}, ${btn}, 1);\n  delay(0.025);\n  ${dragSteps}\n  post(${up}, ${x2}, ${y2}, ${btn}, 1);`;
  }
  // Like a person: arrive on the target, settle, press ~50 ms, release. A 0 ms
  // down/up with no move onto the point was dropped by some apps (Calculator
  // lost "3" and "+" in a live run).
  const clicks = opts.triple ? 3 : (opts.double ? 2 : 1);
  const lines = glideOps ? [glideOps] : [];
  lines.push(`post($.kCGEventMouseMoved, ${x}, ${y}, 0, 0);`);
  lines.push('delay(0.03);');
  for (let c = 1; c <= clicks; c++) {
    lines.push(`post(${down}, ${x}, ${y}, ${btn}, ${c});`);
    lines.push(c === clicks && clicks === 1 ? 'delay(0.05);' : 'delay(0.03);');
    lines.push(`post(${up}, ${x}, ${y}, ${btn}, ${c});`);
    if (c < clicks) lines.push('delay(0.03);');
  }
  return lines.join('\n  ');
}

/** The helper request for a mouse action: the same glide and click count as the JXA ops (pure; tested). */
function macHelperMouseArgs(kind, opts = {}) {
  const x = Math.round(Number(opts.x) || 0);
  const y = Math.round(Number(opts.y) || 0);
  const b = mapMouseButton(opts.button);
  const args = { x, y, button: b === 1 ? 'right' : (b === 2 ? 'middle' : 'left') };
  if (kind === 'drag') { args.x2 = Math.round(Number(opts.x2 != null ? opts.x2 : x)); args.y2 = Math.round(Number(opts.y2 != null ? opts.y2 : y)); }
  if (kind === 'click') args.clicks = opts.triple ? 3 : (opts.double ? 2 : 1);
  if (opts.glideFrom && (kind === 'move' || kind === 'click' || kind === 'drag')) {
    args.path = winLinux.computeGlidePoints(opts.glideFrom.x, opts.glideFrom.y, x, y, { maxSteps: kind === 'drag' ? 8 : 12 }).slice(0, -1).map((p) => [p.x, p.y]);
  }
  return args;
}

function resolvePoint(rawX, rawY, meta = lastCaptureMeta) {
  let x = Math.round(Number(rawX) || 0);
  let y = Math.round(Number(rawY) || 0);
  if (meta && (meta.originX || meta.originY)) {
    const ox = Number(meta.originX) || 0;
    const oy = Number(meta.originY) || 0;
    const w = Number(meta.width) || 0;
    const h = Number(meta.height) || 0;
    if (x >= 0 && y >= 0 && (!w || x <= w) && (!h || y <= h)) {
      x += ox;
      y += oy;
    }
  }
  return { x, y };
}

function resolveZoomBox({ x1 = 0, y1 = 0, x2 = 400, y2 = 300 } = {}, meta = lastCaptureMeta) {
  const p1 = resolvePoint(x1, y1, meta);
  const p2 = resolvePoint(x2, y2, meta);
  return {
    rx: Math.round(Math.min(p1.x, p2.x)),
    ry: Math.round(Math.min(p1.y, p2.y)),
    rw: Math.max(16, Math.round(Math.abs(p2.x - p1.x))),
    rh: Math.max(16, Math.round(Math.abs(p2.y - p1.y))),
  };
}

/** Mouse move/click/drag/down/up in 1x logical screen points across macOS, Windows, and Linux. */
// macOS silently drops synthetic mouse/keyboard events from an app that is not
// trusted for Accessibility (CGEventPost returns no error), so the tools used to
// report "Typed." while nothing happened. Check first and say how to fix it.
// A dev build signed without a Team ID loses this grant on every reinstall.
let axTrustCache = { at: 0, ok: true };
async function assertCanPostInput(platform = process.platform) {
  if (inputClaim) throw new Error(`Computer Use input is paused: ${inputClaim.owner === 'swoopdive' ? 'SwoopDive' : inputClaim.owner} is using the mouse and keyboard. Stop it first, or wait for it to finish.`);
  lastCuInputAt = Date.now();
  if (platform !== 'darwin' || process.env.NODE_TEST_CONTEXT) return;
  if (Date.now() - axTrustCache.at > 5000) {
    const r = await execFileP('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("ApplicationServices"); JSON.stringify($.AXIsProcessTrusted())'], { timeout: 6000 });
    // Only an explicit "false" blocks; a probe that could not run never does.
    axTrustCache = { at: Date.now(), ok: !/^\s*false\s*$/.test(String(r.stdout || '')) };
  }
  if (!axTrustCache.ok) {
    throw new Error('macOS has not given Akron Code Accessibility permission, so mouse and keyboard input is ignored. Turn on Akron Code in System Settings › Privacy & Security › Accessibility (if it is already listed, remove it with − and add it again), then retry.');
  }
}

// The same silence for Screen Recording: without the grant the capture still
// "succeeds", but holds only the wallpaper and menu bar — every app window is
// left out — so the model would act on a screen that is not there.
let screenTrustCache = { at: 0, status: 'granted', forced: false };
async function assertCanCaptureScreen(platform = process.platform) {
  if (platform !== 'darwin') return;
  if (process.env.NODE_TEST_CONTEXT && !screenTrustCache.forced) return;
  if (!screenTrustCache.forced && Date.now() - screenTrustCache.at > 5000) {
    let status = 'unknown';
    try { status = require('./computeruse').screenRecordingStatus(); } catch (_) {}
    screenTrustCache = { at: Date.now(), status, forced: false };
  }
  // 'not-determined' is left to the capture itself: it is what raises the macOS prompt.
  if (screenTrustCache.status === 'denied' || screenTrustCache.status === 'restricted') {
    throw new Error('macOS has not given Akron Code Screen Recording permission, so a screenshot would show only the desktop wallpaper with every app window hidden. Turn on Akron Code in System Settings › Privacy & Security › Screen & System Audio Recording (if it is already listed, remove it with − and add it again), then quit and reopen Akron Code.');
  }
}

async function mouse(kind, opts = {}, platform = process.platform) {
  gate();
  await assertCanPostInput(platform);
  const p1 = resolvePoint(opts.x, opts.y);
  const p2 = opts.x2 != null || opts.y2 != null ? resolvePoint(opts.x2 != null ? opts.x2 : opts.x, opts.y2 != null ? opts.y2 : opts.y) : p1;
  const x = p1.x;
  const y = p1.y;
  const x2 = p2.x;
  const y2 = p2.y;
  if (platform === 'darwin' && (kind === 'click' || kind === 'down') && !opts.noFocusGuard) await ensureTargetInFront(x, y);
  const btn = mapMouseButton(opts.button);
  const glideFrom = opts.noGlide ? null : (lastCursorPos || null);
  const hudLabel = kind === 'drag' ? 'Dragging' : (kind === 'move' ? 'Moving' : (opts.double ? 'Double-click' : (opts.button === 'right' ? 'Right-click' : 'Clicking')));
  await hud.showAction({ displayIndex: activeDisplayIndex, x: kind === 'drag' ? x2 : x, y: kind === 'drag' ? y2 : y, label: hudLabel, ripple: kind === 'click' || kind === 'drag' }).catch(() => {});

  if (platform === 'win32') {
    winLinux.runPS(winLinux.buildWinMousePs(kind, { ...opts, x, y, x2, y2, btn, glideFrom }));
    lastCursorPos = { x: kind === 'drag' ? x2 : x, y: kind === 'drag' ? y2 : y };
    return { ok: true, kind, x, y, button: btn === 1 ? 'right' : btn === 2 ? 'middle' : 'left', platform };
  }
  if (platform === 'linux') {
    winLinux.linuxMouse(kind, { ...opts, x, y, x2, y2, btn, glideFrom });
    lastCursorPos = { x: kind === 'drag' ? x2 : x, y: kind === 'drag' ? y2 : y };
    return { ok: true, kind, x, y, button: btn === 1 ? 'right' : btn === 2 ? 'middle' : 'left', platform };
  }
  const viaHelper = await helper().tryCall(kind, macHelperMouseArgs(kind, { ...opts, x, y, x2, y2, glideFrom }));
  if (!viaHelper) {
    const ops = buildMacMouseOps(kind, { ...opts, x, y, x2, y2, glideFrom });
    await jxa(JXA_MOUSE(ops));
  }
  lastCursorPos = { x: kind === 'drag' ? x2 : x, y: kind === 'drag' ? y2 : y };
  return { ok: true, kind, x, y, button: btn === 1 ? 'right' : btn === 2 ? 'middle' : 'left', platform };
}

// ---- Focus guard ---------------------------------------------------------------
// The app the agent opened or activated last. If another app comes to the front
// (a notification, the Claude app, Akron itself) and the agent then clicks inside
// the target app's window, the click would land in the app on top instead (seen in a
// test: a Calculator click switched a conversation in another app's sidebar). Bring the
// target back first. Clicks outside the target's windows are left alone.
let focusTarget = null; // { name, bundleId, at }
const FOCUS_TTL_MS = 15 * 60 * 1000;

async function frontmostName() {
  if (process.platform !== 'darwin') return '';
  const asn = String((await execFileP('/usr/bin/lsappinfo', ['front'], { timeout: 3000 })).stdout || '').trim();
  if (!asn) return '';
  const info = await execFileP('/usr/bin/lsappinfo', ['info', '-only', 'name', asn], { timeout: 3000 });
  return parseLsappinfoName(info.stdout);
}

// `lsappinfo info -only name` prints `"TextEdit" ASN:0x0-…` (older macOS: `"LSDisplayName"="TextEdit"`).
function parseLsappinfoName(out) {
  const t = String(out || '');
  const kv = /"(?:LSDisplayName|name)"\s*=\s*"([^"]+)"/i.exec(t);
  if (kv) return kv[1];
  const lead = /^\s*"([^"]+)"/.exec(t);
  return lead ? lead[1] : '';
}

async function rememberFocusTarget() {
  if (process.platform !== 'darwin') return;
  try {
    const [bundleId, name] = await Promise.all([frontmostBundleId(), frontmostName()]);
    if (bundleId && !/^com\.akronbot\./i.test(bundleId)) focusTarget = { name, bundleId, at: Date.now() };
  } catch (_) {}
}

/** Pure: is (x, y) inside one of `app`'s windows? (tested) */
function pointInAppWindow(windows, appName, x, y) {
  const n = String(appName || '').toLowerCase();
  return (Array.isArray(windows) ? windows : []).some((w) => w && String(w.app || '').toLowerCase() === n
    && x >= w.x && x <= w.x + w.width && y >= w.y && y <= w.y + w.height);
}

async function ensureTargetInFront(x, y) {
  const t = focusTarget;
  if (!t || !t.bundleId || Date.now() - t.at > FOCUS_TTL_MS) return;
  let front = null;
  try { front = await frontmostBundleId(); } catch (_) { return; }
  if (!front || front === t.bundleId) return;
  let wins = [];
  try { wins = await listWindowsStructured(); } catch (_) { return; }
  if (!pointInAppWindow(wins, t.name, x, y)) return;
  try {
    await execFileP('/usr/bin/open', ['-b', t.bundleId], { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 300));
  } catch (_) {}
}

async function click(x, y, button = 'left', double = false, opts = {}) {
  return mouse('click', { x, y, button, double, triple: !!(opts && opts.triple) });
}
async function move(x, y) { return mouse('move', { x, y }); }
async function drag(x1, y1, x2, y2, button = 'left') { return mouse('drag', { x: x1, y: y1, x2, y2, button }); }
async function mouseDown(x, y, button = 'left') { return mouse('down', { x, y, button }); }
async function mouseUp(x, y, button = 'left') { return mouse('up', { x, y, button }); }

async function cursorPosition(platform = process.platform) {
  gate();
  let pos = null;
  if (platform === 'win32') {
    const out = winLinux.runPS(`${winLinux.WIN_USER32_PREAMBLE || ''}\n[AkronWin32]::EnableDpi() | Out-Null\n$p = New-Object AkronWin32+POINT\n[AkronWin32]::GetCursorPos([ref]$p) | Out-Null\nConvertTo-Json @{ x = $p.X; y = $p.Y } -Compress`);
    pos = JSON.parse(out);
  } else if (platform === 'linux') {
    if (winLinux.linuxHas('xdotool')) {
      const out = winLinux.linuxExec('xdotool', ['getmouselocation', '--shell']);
      const mx = /X=(\d+)/.exec(out);
      const my = /Y=(\d+)/.exec(out);
      pos = { x: mx ? Number(mx[1]) : 0, y: my ? Number(my[1]) : 0 };
    } else {
      try {
        const el = require('electron');
        if (el && el.screen && el.screen.getCursorScreenPoint) pos = el.screen.getCursorScreenPoint();
      } catch (_) {}
      pos = pos || { x: 0, y: 0 };
    }
  } else {
    const out = await jxa(`ObjC.import('CoreGraphics'); const ev = $.CGEventCreate(null); const p = $.CGEventGetLocation(ev); JSON.stringify({ x: Math.round(p.x), y: Math.round(p.y) });`);
    pos = JSON.parse(out);
  }
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) lastCursorPos = { x: pos.x, y: pos.y };
  return pos;
}

async function scroll(direction = 'down', amount = 3, opts = {}) {
  gate();
  await assertCanPostInput();
  const dir = { up: 1, down: -1, left: -1, right: 1 };
  const d = dir[direction] != null ? dir[direction] : -1;
  const n = Math.max(1, Math.min(Number(amount) || 3, 60));
  const vertical = direction === 'up' || direction === 'down';
  if (opts && opts.x != null && opts.y != null) {
    await move(opts.x, opts.y);
  }
  await hud.showAction({ displayIndex: activeDisplayIndex, x: lastCursorPos?.x, y: lastCursorPos?.y, label: `Scrolling ${direction}` }).catch(() => {});
  if (process.platform === 'win32') {
    const delta = d * n * 120; // wheel up / HWHEEL right are positive
    const flag = vertical ? '0x0800' : '0x01000';
    winLinux.runPS(`${winLinux.WIN_USER32_PREAMBLE || ''}\n[AkronWin32]::EnableDpi() | Out-Null\n[AkronWin32]::mouse_event(${flag}, 0, 0, ${delta}, [UIntPtr]::Zero)\n"ok"`);
    return { ok: true, direction, amount: n };
  }
  if (process.platform === 'linux') {
    winLinux.linuxScroll(direction, n);
    return { ok: true, direction, amount: n };
  }
  const dy = vertical ? d * n : 0;
  const dx = vertical ? 0 : d * n;
  if (await helper().tryCall('scroll', { dy, dx })) return { ok: true, direction, amount: n };
  await jxa(`ObjC.import('CoreGraphics');\nconst e = $.CGEventCreateScrollWheelEvent(null, 1, 2, ${dy}, ${dx});\n$.CGEventSetFlags(e, 0);\n$.CGEventPost($.kCGHIDEventTap, e);\n'ok';`);
  return { ok: true, direction, amount: n };
}

// ── Keyboard ──────────────────────────────────────────────────────────────────

const KEYCODES = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11,
  q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, '1': 18, '2': 19, '3': 20, '4': 21,
  '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29,
  ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40,
  ';': 41, '\\': 42, ',': 43, '/': 44, n: 45, m: 46, '.': 47, '`': 50,
  return: 36, enter: 36, tab: 48, space: 49, delete: 51, backspace: 51,
  escape: 53, esc: 53, cmd: 55, command: 55, meta: 55, shift: 56, capslock: 57,
  alt: 58, option: 58, ctrl: 59, control: 59,
  left: 123, right: 124, down: 125, up: 126,
  home: 115, end: 119, pageup: 116, pagedown: 121, forwarddelete: 117,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100,
  f9: 101, f10: 109, f11: 103, f12: 111, f13: 105, f14: 107, f15: 113,
};

// US ANSI key codes for typed characters: [keycode, shift].
const US_KEYS = (() => {
  const t = {};
  const base = { a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
    1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, 9: 25, 7: 26, 8: 28, 0: 29,
    '=': 24, '-': 27, ']': 30, '[': 33, "'": 39, ';': 41, '\\': 42, ',': 43, '/': 44, '.': 47, '`': 50, ' ': 49, '\t': 48, '\n': 36 };
  for (const [ch, code] of Object.entries(base)) {
    t[ch] = [code, 0];
    if (/^[a-z]$/.test(ch)) t[ch.toUpperCase()] = [code, 1];
  }
  const shifted = { '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
    _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`' };
  for (const [ch, of] of Object.entries(shifted)) t[ch] = [base[of], 1];
  return t;
})();

function macTypeScript(s) {
  return `
ObjC.import('CoreGraphics');
// One character per key event: apps that read keys one at a time (Calculator,
// terminals, games) took only part of a 16-character event, so "9*8" became "9×".
// Each character also carries its real (US layout) key code and Shift, because
// some apps act on the physical key, not the text: Calculator ignored "*" and "="
// sent under keycode 0 and showed "98" for "9*8=".
// Every event sets its flags outright: a null-source event copies the session's
// current modifiers, so after one Shift+8 for "*" every later key came out
// shifted ("25*4=" typed as "25+", "5" as "%").
const KC = ${JSON.stringify(US_KEYS)};
const chars = Array.from(${JSON.stringify(s)});
let usedShift = false;
for (const ch of chars) {
  const k = KC[ch];
  const code = k ? k[0] : 0;
  const shift = k ? k[1] : 0;
  if (shift) usedShift = true;
  const down = $.CGEventCreateKeyboardEvent(null, code, true);
  $.CGEventSetFlags(down, shift ? 0x020000 : 0);
  $.CGEventKeyboardSetUnicodeString(down, ch.length, ch);
  $.CGEventPost($.kCGHIDEventTap, down);
  delay(0.012); // a real key is held briefly; instant down/up pairs were dropped
  const up = $.CGEventCreateKeyboardEvent(null, code, false);
  $.CGEventSetFlags(up, shift ? 0x020000 : 0);
  $.CGEventKeyboardSetUnicodeString(up, ch.length, ch);
  $.CGEventPost($.kCGHIDEventTap, up);
  delay(0.03); // human-like pace: at 6 ms apart Calculator lost random keys
}
if (usedShift) { const r = $.CGEventCreateKeyboardEvent(null, 56, false); $.CGEventSetFlags(r, 0); $.CGEventPost($.kCGHIDEventTap, r); }
'typed';
`;
}

async function macCgType(text) {
  const s = String(text);
  if (!s) return 'typed';
  // The helper maps each character through the CURRENT keyboard layout (AZERTY,
  // QWERTZ, Dvorak…); the JXA script below only knows the US key codes.
  if (await helper().tryCall('type', { text: s })) return 'typed';
  await jxa(macTypeScript(s));
  return 'typed';
}

// A chord posts no modifier key events, only flags; release the modifiers it
// used so a Cmd or Shift is never left latched for the next key or click.
const MOD_KEYCODES = [[0x100000, 55], [0x020000, 56], [0x080000, 58], [0x040000, 59]]; // cmd, shift, option, control
function jxaReleaseModifiers(flags) {
  return MOD_KEYCODES.filter(([bit]) => flags & bit)
    .map(([, kc]) => `{ const r = $.CGEventCreateKeyboardEvent(null, ${kc}, false); $.CGEventSetFlags(r, 0); $.CGEventPost($.kCGHIDEventTap, r); }`)
    .join('\n');
}

async function macCgKey(keys, holdMs = 0) {
  const parts = String(keys || '').toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  let flags = 0;
  let main = null;
  for (const p of parts) {
    if (['cmd', 'command', 'meta'].includes(p)) flags |= 0x100000; // kCGEventFlagMaskCommand
    else if (['shift'].includes(p)) flags |= 0x020000;            // kCGEventFlagMaskShift
    else if (['alt', 'option'].includes(p)) flags |= 0x080000;     // kCGEventFlagMaskAlternate
    else if (['ctrl', 'control'].includes(p)) flags |= 0x040000;   // kCGEventFlagMaskControl
    else main = p;
  }
  if (!main) main = parts[parts.length - 1] || 'return';
  if (await helper().tryCall('key', { combo: String(keys || ''), holdMs })) return 'ok';
  const kc = KEYCODES[main] != null ? KEYCODES[main] : null;
  const delaySec = holdMs > 0 ? (holdMs / 1000).toFixed(3) : '0';
  if (kc != null) {
    await jxa(`
ObjC.import('CoreGraphics');
const down = $.CGEventCreateKeyboardEvent(null, ${kc}, true);
$.CGEventSetFlags(down, ${flags});
$.CGEventPost($.kCGHIDEventTap, down);
delay(${Number(delaySec) > 0 ? delaySec : '0.012'}); // hold the key briefly, like a person
const up = $.CGEventCreateKeyboardEvent(null, ${kc}, false);
$.CGEventSetFlags(up, ${flags});
$.CGEventPost($.kCGHIDEventTap, up);
${jxaReleaseModifiers(flags)}
'ok';
`);
    return 'ok';
  }
  if (main.length === 1 && !flags) {
    await macCgType(main);
    return 'ok';
  }
  await jxa(`
ObjC.import('CoreGraphics');
const ch = ${JSON.stringify(main)};
const down = $.CGEventCreateKeyboardEvent(null, 0, true);
$.CGEventSetFlags(down, ${flags});
$.CGEventKeyboardSetUnicodeString(down, ch.length, ch);
$.CGEventPost($.kCGHIDEventTap, down);
if (${Number(delaySec) > 0}) delay(${delaySec});
const up = $.CGEventCreateKeyboardEvent(null, 0, false);
$.CGEventSetFlags(up, ${flags});
$.CGEventPost($.kCGHIDEventTap, up);
${jxaReleaseModifiers(flags)}
'ok';
`);
  return 'ok';
}

async function typeViaClipboard(text, platform = process.platform) {
  let saved = null;
  try { saved = await clipboardRead(); } catch (_) { saved = null; }
  await clipboardWrite(text);
  try {
    await wait(25);
    await key(platform === 'darwin' ? 'command+v' : 'ctrl+v', platform);
    await wait(90);
    return 'pasted';
  } finally {
    if (typeof saved === 'string') {
      try { await clipboardWrite(saved); } catch (_) {}
    }
  }
}

async function type(text, platform = process.platform, opts = {}) {
  gate();
  await assertCanPostInput(platform);
  const s = String(text);
  if (!s) return 'typed';
  await hud.showAction({ displayIndex: activeDisplayIndex, x: lastCursorPos?.x, y: lastCursorPos?.y, label: 'Typing' }).catch(() => {});
  const usePaste = opts.viaClipboard === true || (opts.viaClipboard !== false && (s.includes('\n') || s.length > 120));
  if (usePaste) {
    try { return await typeViaClipboard(s, platform); } catch (_) {}
  }
  if (platform === 'win32') {
    winLinux.runPS(winLinux.buildWinUnicodeTypePs(), { input: s });
    return 'typed';
  }
  if (platform === 'linux') {
    winLinux.linuxType(s);
    return 'typed';
  }
  return macCgType(s);
}

// "ctrl++" (zoom in) splits at every `+` and lost its key: only Ctrl was pressed. The plus key is `=` (hunt 61).
function plusKey(keys) {
  return String(keys || '').trim().replace(/^\+$/, 'shift+=').replace(/\+\s*\+$/, '+=');
}

async function key(keys, platform = process.platform) {
  gate();
  keys = plusKey(keys);
  await assertCanPostInput(platform);
  await hud.showAction({ displayIndex: activeDisplayIndex, x: lastCursorPos?.x, y: lastCursorPos?.y, label: `Key ${keys}` }).catch(() => {});
  const sendKey = async () => {
    if (platform === 'win32') {
      winLinux.runPS(winLinux.buildWinKeyPs(keys, 0));
      return 'ok';
    }
    if (platform === 'linux') {
      winLinux.linuxKey(keys, 0);
      return 'ok';
    }
    return macCgKey(keys, 0);
  };
  if (/\besc(ape)?\b/i.test(String(keys || ''))) {
    return hud.withSuspendedShortcut(sendKey);
  }
  return sendKey();
}

async function holdKey(keys, durationMs = 500) {
  gate();
  keys = plusKey(keys);
  await assertCanPostInput();
  const ms = Math.min(Math.max(50, Number(durationMs) || 500), 10000);
  await hud.showAction({ displayIndex: activeDisplayIndex, x: lastCursorPos?.x, y: lastCursorPos?.y, label: `Hold ${keys}` }).catch(() => {});
  const sendHold = async () => {
    if (process.platform === 'win32') {
      winLinux.runPS(winLinux.buildWinKeyPs(keys, ms));
      return { ok: true, keys, durationMs: ms };
    }
    if (process.platform === 'linux') {
      winLinux.linuxKey(keys, ms);
      return { ok: true, keys, durationMs: ms };
    }
    await macCgKey(keys, ms);
    return { ok: true, keys, durationMs: ms };
  };
  if (/\besc(ape)?\b/i.test(String(keys || ''))) {
    return hud.withSuspendedShortcut(sendHold);
  }
  return sendHold();
}

async function wait(ms = 1000) {
  const clamped = Math.min(Math.max(10, Number(ms) || 1000), 30000);
  await new Promise((r) => setTimeout(r, clamped));
  return { ok: true, waitedMs: clamped };
}

// ── Apps / Windows / Clipboard ────────────────────────────────────────────────

async function openApp(nameOrPath) {
  gate();
  const target = String(nameOrPath).trim();
  if (process.platform === 'win32') {
    winLinux.runPS('Start-Process -FilePath $env:AKRON_TARGET', { env: { AKRON_TARGET: target } });
    return { ok: true, opened: target };
  }
  if (process.platform === 'linux') {
    const { spawn } = require('child_process');
    const { cmd, args } = winLinux.linuxOpenCommand(target);
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return { ok: true, opened: target };
  }
  guardRealInput('activate');
  const { err, stderr } = await execFileP('/usr/bin/open', openAppArgs(target), { timeout: 15000 });
  if (err) {
    const msg = String(stderr || err.message).trim();
    throw appTimeoutError(msg, target) || new Error('open failed: ' + msg);
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) { await new Promise((r) => setTimeout(r, 400)); await rememberFocusTarget(); }
  return { ok: true, opened: target };
}

// `open "Calculator"` looks for a FILE named Calculator; an app name needs -a,
// a bundle id needs -b, and only a path or URL is opened as-is. Arguments go to
// execFile (never a shell), so a name can never inject a command.
function openAppArgs(target) {
  const t = String(target || '').trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || t.startsWith('/') || t.startsWith('~')) return [t.replace(/^~(?=\/)/, os.homedir())];
  if (/^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(t) && !/\.app$/i.test(t)) return ['-b', t];
  return ['-a', t];
}

async function activateApp(name) {
  gate();
  const target = String(name || '').trim();
  if (process.platform === 'win32') {
    const wins = winLinux.winListWindows();
    const hit = wins.find((w) => w.app.toLowerCase().includes(target.toLowerCase()) || w.title.toLowerCase().includes(target.toLowerCase()));
    if (!hit) throw new Error(`Window/app not found: ${target}`);
    winLinux.runPS(`${winLinux.WIN_USER32_PREAMBLE || ''}\nAdd-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Act { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); }' -ErrorAction SilentlyContinue\n[Act]::SetForegroundWindow([IntPtr]::new(${hit.windowId})) | Out-Null`);
    return `Activated ${hit.app}: ${hit.title}`;
  }
  if (process.platform === 'linux') {
    if (winLinux.linuxHas('wmctrl')) {
      winLinux.linuxExec('wmctrl', ['-a', target]);
      return `Activated ${target}`;
    }
    winLinux.linuxExec('xdotool', ['search', '--name', target, 'windowactivate']);
    return `Activated ${target}`;
  }
  // macOS: LaunchServices (`open -a` / `open -b`) brings the app forward without
  // an Apple Events "Akron wants to control <app>" prompt, which hid behind the
  // window and stalled the call for 20 s. AppleScript stays as the fallback.
  guardRealInput('activate');
  // A running app comes forward through the helper with no LaunchServices round
  // trip; macOS may refuse that from a background process, then `open` does it.
  try {
    if (await helper().tryCall('activate', { app: target })) { await rememberFocusTarget(); return `Activated ${target}`; }
  } catch (e) {
    if (!['not_running', 'not_front'].includes(e && e.code)) throw e;
  }
  const byBundle = /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(target);
  const { err, stderr } = await execFileP('/usr/bin/open', [byBundle ? '-b' : '-a', target], { timeout: 10000 });
  if (!err) { await new Promise((r) => setTimeout(r, 250)); await rememberFocusTarget(); return `Activated ${target}`; }
  // `open` can report a timeout (-1712) from a slow app that did come forward;
  // trust what is actually frontmost before falling back to a 20 s AppleScript.
  try {
    const front = await frontmostBundleId();
    const nameOut = await execFileP('/usr/bin/lsappinfo', ['info', '-only', 'name', String((await execFileP('/usr/bin/lsappinfo', ['front'], { timeout: 3000 })).stdout || '').trim()], { timeout: 3000 });
    const frontName = parseLsappinfoName(nameOut.stdout);
    if ((byBundle && front === target) || (frontName && frontName.toLowerCase() === target.toLowerCase().replace(/\.app$/, ''))) {
      return `Activated ${target} (it was slow to answer; check it is responding)`;
    }
  } catch (_) {}
  // Not frontmost after a -1712: the app is hung, and the AppleScript fallback
  // would only wait 20 s for the same timeout.
  const hung = appTimeoutError(String(stderr || err.message || ''), target);
  if (hung) throw hung;
  return osascript(`tell application ${JSON.stringify(target)} to activate`);
}

// Bundle id of the frontmost app via LaunchServices (no Apple Events prompt).
async function frontmostBundleId() {
  if (process.platform !== 'darwin') return null;
  const front = await execFileP('/usr/bin/lsappinfo', ['front'], { timeout: 3000 });
  const asn = String(front.stdout || '').trim();
  if (!asn) return null;
  const info = await execFileP('/usr/bin/lsappinfo', ['info', '-only', 'bundleid', asn], { timeout: 3000 });
  const m = /=\s*"([^"]+)"/.exec(String(info.stdout || ''));
  return m ? m[1] : null;
}

async function frontmostApp() {
  if (process.platform === 'win32') {
    const out = winLinux.runPS(`Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class FG { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); }' -ErrorAction SilentlyContinue\n$h = [FG]::GetForegroundWindow(); [uint32]$p = 0; [void][FG]::GetWindowThreadProcessId($h, [ref]$p); (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName`);
    return out || 'unknown';
  }
  if (process.platform === 'linux') {
    if (winLinux.linuxHas('xdotool')) {
      return winLinux.linuxExec('xdotool', ['getactivewindow', 'getwindowname']);
    }
    return 'unknown';
  }
  return osascript('tell application "System Events" to get name of first application process whose frontmost is true');
}

async function listWindowsStructured() {
  if (process.platform === 'win32') return winLinux.winListWindows();
  if (process.platform === 'linux') return winLinux.linuxListWindows();
  const out = await jxa(`
ObjC.import('CoreGraphics');
const cf = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);
const ns = ObjC.castRefToObject(cf);
const count = ns ? Number(ns.count) || 0 : 0;
const rows = [];
for (let i = 0; i < count; i++) {
  const d = ns.objectAtIndex(i);
  const layer = Number(ObjC.unwrap(d.objectForKey('kCGWindowLayer')) || 0);
  const alphaRaw = ObjC.unwrap(d.objectForKey('kCGWindowAlpha'));
  const alpha = alphaRaw == null ? 1 : Number(alphaRaw);
  if (layer !== 0 || alpha === 0) continue;
  const b = ObjC.deepUnwrap(d.objectForKey('kCGWindowBounds')) || {};
  if ((b.Width || 0) < 20 || (b.Height || 0) < 20) continue;
  rows.push({
    windowId: Number(ObjC.unwrap(d.objectForKey('kCGWindowNumber')) || 0),
    app: String(ObjC.unwrap(d.objectForKey('kCGWindowOwnerName')) || ''),
    title: String(ObjC.unwrap(d.objectForKey('kCGWindowName')) || ''),
    x: Math.round(b.X || 0),
    y: Math.round(b.Y || 0),
    width: Math.round(b.Width || 0),
    height: Math.round(b.Height || 0),
  });
}
JSON.stringify(rows.slice(0, 60));
`);
  return out ? JSON.parse(out) : [];
}

async function listWindows() {
  const rows = await listWindowsStructured();
  if (!rows.length) return '(no visible windows)';
  return rows.map((w) => `[${w.windowId}] ${w.app} | ${w.title || '(untitled)'} | pos=${w.x},${w.y} | size=${w.width}x${w.height}`).join('\n');
}

async function clipboardRead() {
  if (process.platform === 'win32') return winLinux.runPS('Get-Clipboard -Raw');
  if (process.platform === 'linux') {
    if (process.env.WAYLAND_DISPLAY && winLinux.linuxHas('wl-paste')) return winLinux.linuxExec('wl-paste', []);
    if (winLinux.linuxHas('xclip')) return winLinux.linuxExec('xclip', ['-o', '-selection', 'clipboard']);
    if (winLinux.linuxHas('xsel')) return winLinux.linuxExec('xsel', ['--clipboard', '--output']);
    return '';
  }
  return (await execP('/usr/bin/pbpaste', { timeout: 5000 })).stdout;
}

async function clipboardWrite(text) {
  const str = String(text == null ? '' : text);
  if (process.platform === 'win32') {
    winLinux.runPS('Set-Clipboard -Value ([Console]::In.ReadToEnd())', { input: str });
    return { ok: true };
  }
  if (process.platform === 'linux') {
    if (process.env.WAYLAND_DISPLAY && winLinux.linuxHas('wl-copy')) {
      winLinux.linuxExec('wl-copy', [], { input: str, noOutput: true });
      return { ok: true };
    }
    if (winLinux.linuxHas('xclip')) {
      winLinux.linuxExec('xclip', ['-i', '-selection', 'clipboard'], { input: str, noOutput: true });
      return { ok: true };
    }
    if (winLinux.linuxHas('xsel')) {
      winLinux.linuxExec('xsel', ['--clipboard', '--input'], { input: str, noOutput: true });
      return { ok: true };
    }
  }
  await execP('/usr/bin/pbcopy', { input: str, timeout: 5000 });
  return { ok: true };
}

// ── Screenshots, Retina 1x Scaling, Zoom & App-Scoped Capture ──────────────────

function screenPointsSync(displayIdx = activeDisplayIndex) {
  try {
    const el = require('electron');
    if (el && el.screen && el.app && el.app.isReady && el.app.isReady()) {
      const all = el.screen.getAllDisplays();
      if (Array.isArray(all) && all.length) {
        const idx = Math.max(0, Math.min(Number(displayIdx) || 0, all.length - 1));
        const d = all[idx] || el.screen.getPrimaryDisplay();
        const b = d.bounds || { x: 0, y: 0, width: 1280, height: 800 };
        return {
          width: Math.round(b.width),
          height: Math.round(b.height),
          originX: Math.round(b.x || 0),
          originY: Math.round(b.y || 0),
          scale: Math.round((d.scaleFactor || 1) * 100) / 100,
          displayCount: all.length,
          displayIndex: idx,
        };
      }
    }
  } catch (_) {}
  if (process.platform === 'win32') return winLinux.winScreenPointsSync(displayIdx);
  if (process.platform === 'linux') return winLinux.linuxScreenPointsSync();
  try {
    const r = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
      `ObjC.import('CoreGraphics');
       let id = $.CGMainDisplayID();
       const b = $.CGDisplayBounds(id);
       const s = $.CGDisplayPixelsWide(id) / (b.size.width || 1);
       JSON.stringify({ width: b.size.width, height: b.size.height, originX: b.origin.x || 0, originY: b.origin.y || 0, scale: Math.round(s * 100) / 100, displayCount: (() => { try { ObjC.import('AppKit'); return Number($.NSScreen.screens.count) || 1; } catch (e) { return 1; } })() });`],
      { timeout: 10000 });
    const out = String(r.stdout || '').trim();
    if (out) {
      const o = JSON.parse(out);
      return { width: Math.round(o.width), height: Math.round(o.height), originX: Math.round(o.originX || 0), originY: Math.round(o.originY || 0), scale: o.scale || 1, displayCount: o.displayCount || 1, displayIndex: displayIdx };
    }
  } catch (_) {}
  return { width: 1280, height: 800, originX: 0, originY: 0, scale: 1, displayCount: 1, displayIndex: displayIdx };
}

async function screenSize() {
  gate();
  return screenPointsSync(activeDisplayIndex);
}

async function switchDisplay(displayIndex = 0) {
  gate();
  const idx = Math.max(0, Math.floor(Number(displayIndex) || 0));
  // An index past the last display used to be stored anyway and answered
  // ok:true, so every later screenshot aimed at a screen that is not there.
  const count = Number(screenPointsSync(0).displayCount) || 1;
  if (idx >= count) {
    throw new Error(`There is no display ${idx}: ${count} display${count === 1 ? ' is' : 's are'} connected (valid index${count === 1 ? ' 0' : `es 0–${count - 1}`}). Still on display ${activeDisplayIndex}.`);
  }
  activeDisplayIndex = idx;
  return { ok: true, ...screenPointsSync(idx), displayIndex: idx };
}

function normalizePngToLogicalWidth(file, targetWidth) {
  if (process.platform !== 'darwin' || !targetWidth || targetWidth <= 0) return;
  try {
    execFileSync('/usr/bin/sips', ['--resampleWidth', String(Math.round(targetWidth)), file], { stdio: 'ignore', timeout: 8000 });
  } catch (_) {}
}

async function captureDisplayViaElectron(displayIdx = activeDisplayIndex) {
  let el = null;
  try { el = require('electron'); } catch (_) { el = null; }
  if (!el || !el.desktopCapturer || !el.nativeImage) {
    return { ok: false, error: 'desktopCapturer unavailable (not in Electron main process)' };
  }
  try {
    const pts = screenPointsSync(displayIdx);
    const scale = Math.max(1, pts.scale || 1);
    const sources = await el.desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.max(1, Math.round(pts.width * scale)),
        height: Math.max(1, Math.round(pts.height * scale)),
      },
    });
    const src = sources[displayIdx] || sources[0];
    if (!src || !src.thumbnail || src.thumbnail.isEmpty()) {
      return { ok: false, error: 'no screen source / empty pixels from desktopCapturer' };
    }
    return { ok: true, image: src.thumbnail, pts, scale };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function sanitizeScreenshotDir(rawDir, fallbackSubdir = 'autobot-computer') {
  if (!rawDir) return path.join(os.tmpdir(), fallbackSubdir);
  const resolved = path.resolve(String(rawDir));
  try {
    const winSec = require('./window-security');
    if (winSec && typeof winSec.isBlockedCredentialTarget === 'function' && winSec.isBlockedCredentialTarget(resolved)) {
      throw new Error(`screenshot dir "${rawDir}" points inside a protected credential location`);
    }
  } catch (e) {
    if (e && /protected credential/i.test(e.message)) throw e;
  }
  if (/^\/(?:etc|System|usr|bin|sbin|private\/etc)(?:\/|$)/i.test(resolved)) {
    throw new Error(`screenshot dir "${rawDir}" targets a restricted system directory`);
  }
  return resolved;
}

// Default screenshot dir hygiene: private dir (0700), private files (0600),
// only the single latest default-dir file is kept, stale ones swept on first use.
let defaultShotFile = null;
let defaultShotSwept = false;
function isDefaultShotDir(rawDir) { return !rawDir; }
function prepareShotDir(rawDir) {
  const dir = sanitizeScreenshotDir(rawDir);
  const isDefault = isDefaultShotDir(rawDir);
  if (!isDefault) { fs.mkdirSync(dir, { recursive: true }); return { dir, isDefault }; }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || (typeof process.getuid === 'function' && st.uid !== process.getuid())) {
      throw new Error(`screenshot dir "${dir}" is not owned by this user`);
    }
    if (process.platform !== 'win32' && (st.mode & 0o077)) fs.chmodSync(dir, 0o700);
  } catch (e) {
    if (e && /not owned/.test(e.message)) throw e;
  }
  if (!defaultShotSwept) {
    defaultShotSwept = true;
    try {
      const cutoff = Date.now() - 3600 * 1000;
      for (const f of fs.readdirSync(dir)) {
        if (!/^(?:shot|zoom|app)-\d+\.png$/.test(f)) continue;
        const fp = path.join(dir, f);
        try { if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp); } catch (_) {}
      }
    } catch (_) {}
  }
  return { dir, isDefault };
}
function shotFinalize(file, isDefault) {
  if (!isDefault) return;
  try { fs.chmodSync(file, 0o600); } catch (_) {}
}
function shotRotate(file, isDefault) {
  if (!isDefault) return;
  if (defaultShotFile && defaultShotFile !== file) { try { fs.unlinkSync(defaultShotFile); } catch (_) {} }
  defaultShotFile = file;
}

function execFileP(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, opts, (err, stdout, stderr) => {
      resolve({ err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

async function screenshot(opts = {}) {
  gate();
  await assertCanCaptureScreen();
  const { dir, isDefault } = prepareShotDir(opts.dir);
  const file = path.join(dir, `shot-${Date.now()}.png`);
  const dispIdx = opts.displayIndex != null ? Number(opts.displayIndex) : activeDisplayIndex;
  const size = screenPointsSync(dispIdx);

  await hud.withHiddenForCapture(async () => {
    if (process.platform === 'win32') {
      try {
        const dim = winLinux.winScreenshot(file, null, dispIdx);
        size.width = dim.width || size.width;
        size.height = dim.height || size.height;
        size.originX = dim.originX != null ? dim.originX : (size.originX || 0);
        size.originY = dim.originY != null ? dim.originY : (size.originY || 0);
      } catch (winErr) {
        const viaEl = await captureDisplayViaElectron(dispIdx);
        if (!viaEl.ok) throw winErr;
        fs.writeFileSync(file, viaEl.image.toPNG(), { mode: 0o600 });
      }
      return;
    }
    if (process.platform === 'linux') {
      try {
        winLinux.linuxScreenshot(file, null, null);
      } catch (linErr) {
        const viaEl = await captureDisplayViaElectron(dispIdx);
        if (!viaEl.ok) throw linErr;
        fs.writeFileSync(file, viaEl.image.toPNG(), { mode: 0o600 });
      }
      return;
    }

    const capArgs = [];
    if (dispIdx > 0) capArgs.push('-D', String(dispIdx + 1));
    capArgs.push('-x', file);
    const { err } = await execFileP('/usr/sbin/screencapture', capArgs, { timeout: 20000 });
    let haveShot = !err && fs.existsSync(file) && fs.statSync(file).size > 0;
    if (!haveShot) {
      const viaEl = await captureDisplayViaElectron(dispIdx);
      if (!viaEl.ok) {
        throw new Error(`screenshot failed: screencapture (${err ? err.message : 'empty file'}); desktopCapturer fallback (${viaEl.error || 'failed'}) — grant Screen Recording permission to Akron Code.`);
      }
      const png = viaEl.image.toPNG();
      if (!png || !png.length) {
        throw new Error(`screenshot failed: screencapture (${err ? err.message : 'empty file'}); desktopCapturer fallback (empty PNG).`);
      }
      fs.writeFileSync(file, png, { mode: 0o600 });
    }
    if (opts.normalizeToLogical !== false && size.scale > 1 && size.width > 0) {
      normalizePngToLogicalWidth(file, size.width);
    }
  });

  shotFinalize(file, isDefault);
  const buf = fs.readFileSync(file);
  shotRotate(file, isDefault);
  lastShot = file;
  lastCaptureMeta = {
    displayIndex: dispIdx,
    originX: size.originX || 0,
    originY: size.originY || 0,
    width: size.width,
    height: size.height,
    scale: size.scale || 1,
  };
  await hud.showAction({ displayIndex: dispIdx, x: lastCursorPos?.x, y: lastCursorPos?.y, label: 'Viewing Screen' }).catch(() => {});
  return {
    path: file,
    size: buf.length,
    width: size.width,
    height: size.height,
    originX: size.originX || 0,
    originY: size.originY || 0,
    scale: 1,
    nativeScale: size.scale,
    displayIndex: dispIdx,
    b64: buf.toString('base64'),
  };
}

function lastScreenshot() { return lastShot; }

async function zoom({ x1 = 0, y1 = 0, x2 = 400, y2 = 300, dir } = {}) {
  gate();
  await assertCanCaptureScreen();
  const { rx, ry, rw, rh } = resolveZoomBox({ x1, y1, x2, y2 });
  const { dir: outDir, isDefault } = prepareShotDir(dir);
  const file = path.join(outDir, `zoom-${Date.now()}.png`);

  await hud.withHiddenForCapture(async () => {
    const cropViaElectron = async (origErrMsg) => {
      const viaEl = await captureDisplayViaElectron(activeDisplayIndex);
      if (!viaEl.ok) {
        throw new Error(`zoom failed: ${origErrMsg}; desktopCapturer fallback (${viaEl.error || 'failed'}).`);
      }
      const imgSize = viaEl.image.getSize();
      const ox = (viaEl.pts && viaEl.pts.originX) || 0;
      const oy = (viaEl.pts && viaEl.pts.originY) || 0;
      const s = viaEl.pts && viaEl.pts.width ? (imgSize.width / viaEl.pts.width) : (viaEl.scale || 1);
      const cx = Math.max(0, Math.min(imgSize.width - 1, Math.round((rx - ox) * s)));
      const cy = Math.max(0, Math.min(imgSize.height - 1, Math.round((ry - oy) * s)));
      const cw = Math.max(1, Math.min(imgSize.width - cx, Math.round(rw * s)));
      const ch = Math.max(1, Math.min(imgSize.height - cy, Math.round(rh * s)));
      const cropped = viaEl.image.crop({ x: cx, y: cy, width: cw, height: ch });
      const png = cropped && !cropped.isEmpty() ? cropped.toPNG() : viaEl.image.toPNG();
      if (!png || !png.length) throw new Error(`zoom failed: ${origErrMsg}; empty cropped PNG.`);
      fs.writeFileSync(file, png, { mode: 0o600 });
    };

    if (process.platform === 'win32') {
      try { winLinux.winScreenshot(file, { x: rx, y: ry, w: rw, h: rh }, activeDisplayIndex); }
      catch (e) { await cropViaElectron(e.message); }
    } else if (process.platform === 'linux') {
      try { winLinux.linuxScreenshot(file, { x: rx, y: ry, w: rw, h: rh }, null); }
      catch (e) { await cropViaElectron(e.message); }
    } else {
      const { err } = await execFileP('/usr/sbin/screencapture', ['-x', '-R', `${rx},${ry},${rw},${rh}`, file], { timeout: 20000 });
      const haveShot = !err && fs.existsSync(file) && fs.statSync(file).size > 0;
      if (!haveShot) await cropViaElectron(`screencapture (${err ? err.message : 'empty file'})`);
    }
  });
  shotFinalize(file, isDefault);
  const buf = fs.readFileSync(file);
  shotRotate(file, isDefault);
  lastShot = file;
  return { path: file, size: buf.length, region: { x: rx, y: ry, width: rw, height: rh }, b64: buf.toString('base64') };
}

// Capture a single window through Electron's desktopCapturer (uses the app's
// own Screen Recording grant) and write it to `file`. Returns {ok,error}.
async function appScreenshotViaElectron(target, file) {
  let el = null;
  try { el = require('electron'); } catch (_) { el = null; }
  if (!el || !el.desktopCapturer || !el.nativeImage) {
    return { ok: false, error: 'desktopCapturer unavailable (not in Electron main process)' };
  }
  try {
    const sources = await el.desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: Math.max(1, (target.width || 800) * 2), height: Math.max(1, (target.height || 600) * 2) },
    });
    // Exact window id only: a title/app-name guess could capture another app's window.
    const wid = target.windowId != null && target.windowId !== '' ? String(target.windowId) : '';
    const src = wid ? sources.find((s) => { const id = String(s.id || ''); return id.split(':')[1] === wid; }) : null;
    if (!src) return { ok: false, error: `no exact window match for id "${wid}" (refusing to capture a different window)` };
    let png = src && src.thumbnail && !src.thumbnail.isEmpty() ? src.thumbnail.toPNG() : null;
    if ((!png || !png.length) && target.width > 0 && target.height > 0) {
      const screenFb = await captureDisplayViaElectron(activeDisplayIndex);
      if (screenFb.ok && screenFb.image) {
        const imgSize = screenFb.image.getSize();
        const s = screenFb.pts && screenFb.pts.width ? (imgSize.width / screenFb.pts.width) : (screenFb.scale || 1);
        const cx = Math.max(0, Math.min(imgSize.width - 1, Math.round((target.x || 0) * s)));
        const cy = Math.max(0, Math.min(imgSize.height - 1, Math.round((target.y || 0) * s)));
        const cw = Math.max(1, Math.min(imgSize.width - cx, Math.round(target.width * s)));
        const ch = Math.max(1, Math.min(imgSize.height - cy, Math.round(target.height * s)));
        const cropped = screenFb.image.crop({ x: cx, y: cy, width: cw, height: ch });
        if (cropped && !cropped.isEmpty()) png = cropped.toPNG();
      } else if (!src || !src.thumbnail || src.thumbnail.isEmpty()) {
        return { ok: false, error: `no matching window source; screen crop fallback (${screenFb.error || 'empty'})` };
      }
    }
    if (!png || !png.length) return { ok: false, error: 'no matching window source / empty PNG from desktopCapturer' };
    fs.writeFileSync(file, png, { mode: 0o600 });
    if (target.width > 0) { try { normalizePngToLogicalWidth(file, target.width); } catch (_) {} }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

async function appScreenshot({ app = '', windowId = null, title = '', dir } = {}) {
  gate();
  await assertCanCaptureScreen();
  const wins = await listWindowsStructured();
  const target = wins.find((w) => {
    if (windowId && String(w.windowId) === String(windowId)) return true;
    if (app && w.app.toLowerCase().includes(String(app).toLowerCase())) {
      if (!title || w.title.toLowerCase().includes(String(title).toLowerCase())) return true;
    }
    if (title && w.title.toLowerCase().includes(String(title).toLowerCase())) return true;
    return false;
  });
  if (!target) throw new Error(`No visible window matched app="${app}" windowId="${windowId || ''}" title="${title}"`);

  const { dir: outDir, isDefault } = prepareShotDir(dir);
  const file = path.join(outDir, `app-${Date.now()}.png`);

  await hud.withHiddenForCapture(async () => {
    if (process.platform === 'win32') {
      winLinux.winScreenshot(file, { x: target.x, y: target.y, w: target.width, h: target.height }, activeDisplayIndex);
    } else if (process.platform === 'linux') {
      winLinux.linuxScreenshot(file, null, target.windowId);
    } else {
      // Primary: screencapture window-id capture. Falls back to Electron's
      // desktopCapturer when the CLI subprocess is denied Screen Recording TCC
      // (which inherits a different grant than the Electron main process).
      const { err } = await execFileP('/usr/sbin/screencapture', ['-x', '-o', '-l', String(target.windowId), file], { timeout: 20000 });
      let haveShot = !err && fs.existsSync(file) && fs.statSync(file).size > 0;
      if (haveShot && target.width > 0) {
        try { normalizePngToLogicalWidth(file, target.width); } catch (_) {}
      }
      if (!haveShot) {
        const viaElectron = await appScreenshotViaElectron(target, file);
        if (!viaElectron.ok) {
          const scMsg = err ? err.message : 'screencapture returned empty image';
          const fbMsg = viaElectron.error || 'could not create image from window';
          throw new Error(`app screenshot failed: screencapture (${scMsg}); desktopCapturer fallback (${fbMsg}) — grant Screen Recording to Akron Code in System Settings › Privacy & Security.`);
        }
        haveShot = true;
      }
    }
  });
  shotFinalize(file, isDefault);
  const buf = fs.readFileSync(file);
  shotRotate(file, isDefault);
  lastShot = file;
  return {
    path: file,
    size: buf.length,
    window: target,
    b64: buf.toString('base64'),
  };
}

// ── Native Desktop Accessibility Tree & Menu Actions ──────────────────────────

let _askedAccessibilityOnce = false;

async function axFindInAkronWindows({ app = '', query = '', role = '', maxResults = 40 } = {}) {
  let el = null;
  try { el = require('electron'); } catch (_) { el = null; }
  if (!el || !el.BrowserWindow) return null;
  const wins = el.BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed() && w.isVisible());
  if (!wins.length) return null;
  const wantApp = String(app || '').trim().toLowerCase();
  if (wantApp && !/akron|electron/.test(wantApp)) {
    const titleMatch = wins.some((w) => String(w.getTitle() || '').toLowerCase().includes(wantApp));
    if (!titleMatch) return null;
  }
  const win = wins.find((w) => w.isFocused()) || wins[0];
  const bounds = win.getContentBounds ? win.getContentBounds() : win.getBounds();
  const qLower = String(query || '').toLowerCase();
  const rLower = String(role || '').toLowerCase();
  const cap = Math.min(Math.max(1, Number(maxResults) || 40), 100);
  try {
    const items = await win.webContents.executeJavaScript(`(() => {
      const q = ${JSON.stringify(qLower)};
      const wantRole = ${JSON.stringify(rLower)};
      const cap = ${cap};
      const bx = ${Math.round(bounds.x || 0)};
      const by = ${Math.round(bounds.y || 0)};
      const els = Array.from(document.querySelectorAll('button, a, input, textarea, select, [role], [aria-label], [data-testid], h1, h2, h3'));
      const out = [];
      for (const node of els) {
        if (out.length >= cap) break;
        const rect = node.getBoundingClientRect();
        if (!rect || rect.width <= 1 || rect.height <= 1) continue;
        const r = node.getAttribute('role') || node.tagName.toLowerCase();
        const title = String(node.getAttribute('aria-label') || node.innerText || node.getAttribute('placeholder') || node.getAttribute('title') || node.getAttribute('data-testid') || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
        const val = String(node.value || '').slice(0, 80);
        if (wantRole && !r.toLowerCase().includes(wantRole)) continue;
        if (q && !(title.toLowerCase().includes(q) || val.toLowerCase().includes(q))) continue;
        const x = Math.round(bx + rect.left);
        const y = Math.round(by + rect.top);
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        out.push({ role: r, title, value: val, x, y, width: w, height: h, centerX: Math.round(x + w / 2), centerY: Math.round(y + h / 2), source: 'akron-dom-ax' });
      }
      return out;
    })()`);
    return Array.isArray(items) ? items : [];
  } catch (_) {
    return null;
  }
}

/** The names an accessibility item is known by: title, value, identifier, description, help. */
function axNames(i) {
  return [i.title, i.value, i.identifier, i.description, i.help, i.placeholder];
}

/** The best accessibility match for a control name: exact name/value first, then contains (pure; tested). */
function pickAxMatch(items, query, nth = 0) {
  const list = Array.isArray(items) ? items.filter((i) => i && Number(i.width) > 0 && Number(i.height) > 0) : [];
  const q = String(query || '').trim().toLowerCase();
  const exact = q ? list.filter((i) => axNames(i).some((v) => String(v || '').trim().toLowerCase() === q)) : [];
  const contains = q ? list.filter((i) => axNames(i).some((v) => String(v || '').toLowerCase().includes(q))) : list;
  const pool = exact.length ? exact : (contains.length || !q ? contains : list.filter((i) => !i.title && !i.value));
  return pool[Math.max(0, Number(nth) || 0)] || null;
}

const AX_BUDGET_MS = 3000;
function clampBudget(ms, def = AX_BUDGET_MS) { return Math.min(15000, Math.max(200, Number(ms) || def)); }

/**
 * JXA fallback for ax_find / ax_click when the native helper is missing. Bounded
 * by a time budget and a generous node cap (was 400 nodes / 60 children / depth 10,
 * so controls past ~200 elements were unreachable), walks every window, and pages
 * with `offset`. With `pressNth` set it presses that match with AXPress when the
 * element offers it and reports whether it did. Returns JSON text (tested).
 */
function buildMacAxScript({ app = '', query = '', role = '', cap = 40, offset = 0, budgetMs = AX_BUDGET_MS, maxNodes = 5000, maxKids = 400, pressNth = null, double = false } = {}) {
  const press = pressNth != null;
  return `
const se = Application('System Events');
const targetApp = ${JSON.stringify(String(app || '').toLowerCase())};
const q = ${JSON.stringify(String(query || '').trim().toLowerCase())};
const wantRole = ${JSON.stringify(String(role || '').toLowerCase().replace(/^ax/, ''))};
const want = ${press ? 400 : Math.max(1, Number(offset) || 0) + Math.max(1, Number(cap) || 40) + 1};
const deadline = Date.now() + ${clampBudget(budgetMs)};
let proc = null;
if (targetApp) {
  // Exact name first: asking every running process for its name is one Apple
  // Event each and made every ax_find take ~6 s.
  try { const p = se.processes.byName(${JSON.stringify(String(app || ''))}); p.name(); proc = p; } catch (_) {}
}
if (targetApp && !proc) {
  for (const p of se.processes.whose({ backgroundOnly: false })()) {
    try {
      if (String(p.name() || '').toLowerCase().includes(targetApp)) { proc = p; break; }
    } catch (_) {}
  }
}
if (!proc) proc = se.processes.whose({ frontmost: true })()[0];
const results = [];
const nodes = [];
let inspected = 0;
let timedOut = false;
let exhausted = false;
if (proc) {
  let wins = [];
  try { wins = proc.windows(); } catch (_) {}
  const queue = wins.map((w) => ({ node: w, depth: 0 }));
  let head = 0;
  while (head < queue.length && results.length < want) {
    if (inspected >= ${Math.max(100, Number(maxNodes) || 5000)} || Date.now() > deadline) { timedOut = true; break; }
    const { node, depth } = queue[head++];
    inspected++;
    // Children first, and each attribute read on its own: a group has no
    // value and many parts have no title, and one throwing read used to skip
    // the element *and everything under it* — Calculator's keypad never showed.
    if (depth < 40) {
      let kids = [];
      try { kids = node.uiElements ? node.uiElements() : []; } catch (_) {}
      for (let k = 0; k < Math.min(kids.length, ${Math.max(10, Number(maxKids) || 400)}); k++) {
        queue.push({ node: kids[k], depth: depth + 1 });
      }
    }
    if (depth > 0) {
      // Every read is one Apple Event, so read only what the decision needs:
      // role, then names, then geometry for a match.
      const get = (fn) => { try { const v = fn(); return v == null ? '' : v; } catch (_) { return ''; } };
      const ax = (name) => String(get(() => node.attributes.byName(name).value()));
      const r = String(get(() => node.role()));
      if (!wantRole || r.toLowerCase().includes(wantRole)) {
        // Many apps name a control only in AXIdentifier / AXHelp (Calculator's keypad:
        // title null, description "button"); the role description is a last resort.
        let title = String(get(() => node.title()) || ax('AXDescription'));
        let val = '';
        let ident = '';
        let hit = !q || title.toLowerCase().includes(q);
        if (!hit || !title) {
          ident = ax('AXIdentifier');
          if (!title) title = String(ident || get(() => node.name()) || get(() => node.description()) || '');
          val = String(get(() => node.value())).slice(0, 80);
          hit = hit || [title, val, ident, ax('AXHelp')].some((s) => s.toLowerCase().includes(q));
        }
        if (hit) {
          const pos = get(() => node.position()) || [0, 0];
          const sz = get(() => node.size()) || [0, 0];
          const x = Math.round(pos[0] || 0); const y = Math.round(pos[1] || 0);
          const w = Math.round(sz[0] || 0); const h = Math.round(sz[1] || 0);
          if (w > 0 && h > 0) {
            const item = { role: r, title, value: val, x, y, width: w, height: h, centerX: Math.round(x + w / 2), centerY: Math.round(y + h / 2) };
            if (ident) item.identifier = ident;
            results.push(item);
            nodes.push(node);
            ${press && !pressNth ? "if (q && [title, val, ident].some((v) => String(v || '').trim().toLowerCase() === q)) break; // the exact control: press it now" : ''}
          }
        }
      }
    }
  }
  if (head >= queue.length && !timedOut) exhausted = true;
}
const out = { inspected, timedOut, exhausted, total: results.length };
${press ? `const exactIdx = results.map((_, i) => i).filter((i) => [results[i].title, results[i].value, results[i].identifier].some((v) => String(v || '').trim().toLowerCase() === q));
const pool = q && exactIdx.length ? exactIdx : results.map((_, i) => i);
const pick = pool[${Math.max(0, Number(pressNth) || 0)}];
out.items = [];
if (pick != null) {
  out.item = results[pick];
  out.pressed = false;
  if (!${double ? 'true' : 'false'}) {
    try {
      const names = nodes[pick].actions.name();
      if (names.indexOf('AXPress') >= 0) {
        const act = nodes[pick].actions.byName('AXPress');
        try { act.perform(); } catch (_) { se.perform(act); }
        out.pressed = true;
      }
    } catch (_) {}
  }
}` : `out.items = results.slice(${Math.max(0, Number(offset) || 0)}, ${Math.max(0, Number(offset) || 0) + Math.max(1, Number(cap) || 40)});`}
JSON.stringify(out);
`;
}

function axPermissionError(e) {
  if (e && e.code === 'not_trusted') return new Error('macOS has not given Akron Code Accessibility permission, so it cannot read or press controls. Turn on Akron Code in System Settings › Privacy & Security › Accessibility, then retry.');
  return e;
}

/**
 * Element-based click (roadmap Phase 3): find the control in the app's live
 * accessibility tree at action time — by its name ("Equals", "Save", "AllClear") and
 * optional role — and PRESS it through Accessibility (macOS AXPress, Windows UIA
 * Invoke/Toggle/Select, Linux AT-SPI action). Only an element with no press action
 * gets a pixel click at its centre. The result's `via` says which path ran.
 */
async function axClick({ app = '', query = '', role = '', nth = 0, double = false } = {}) {
  gate();
  if (!String(query || '').trim() && !String(role || '').trim()) throw new Error('ax_click needs the control\'s name (query) and/or its role.');
  const notFound = () => new Error(`No control named "${query || role}" was found in ${app || 'the front app'} — call ax_find to list what is there.`);
  const asResult = (m, via, extra = {}) => ({ ok: true, via, pressed: { role: m.role, title: m.title || m.description || m.identifier, value: m.value, x: m.centerX, y: m.centerY }, ...extra });

  if (process.platform === 'win32' || process.platform === 'linux') {
    const r = process.platform === 'win32'
      ? winLinux.winAxPress({ app, query, role, nth, double })
      : winLinux.linuxAxPress({ app, query, role, nth, double });
    if (!r || !r.item) throw notFound();
    if (r.via && r.via !== 'none') return asResult(r.item, r.via, { action: r.action, matches: r.matches || 1 });
    await click(r.item.centerX, r.item.centerY, 'left', !!double);
    return asResult(r.item, 'pixel', { matches: r.matches || 1 });
  }

  // Akron's own window: its DOM is the accessibility tree; click the element's centre.
  if (app && /akron/i.test(String(app))) {
    const items = await axFind({ app, query, role, maxResults: 40 });
    const m = pickAxMatch(items, query, nth);
    if (!m) throw notFound();
    await click(m.centerX, m.centerY, 'left', !!double);
    return asResult(m, 'pixel', { matches: items.length });
  }

  await assertCanPostInput();
  // Bring the app forward first even though AXPress does not need it: the next
  // step (typing, a key) goes to the front app.
  if (app) { try { await activateApp(app); } catch (_) {} }
  let r = null;
  try {
    r = await helper().tryCall('ax_press', { app, query, role, nth: Math.max(0, Number(nth) || 0), double: !!double, budgetMs: 4000 });
  } catch (e) {
    if (e && e.code === 'not_found') throw notFound();
    throw axPermissionError(e);
  }
  if (r && r.item) {
    if (r.via === 'pixel') lastCursorPos = { x: r.item.centerX, y: r.item.centerY };
    return asResult(r.item, r.via, { action: r.action, matches: r.matches || 1 });
  }

  // No helper: the JXA walk presses with AXPress when the element offers it.
  const out = await jxa(buildMacAxScript({ app, query, role, budgetMs: 5000, pressNth: Math.max(0, Number(nth) || 0), double: !!double }));
  const parsed = out ? JSON.parse(out) : {};
  if (!parsed.item) throw notFound();
  if (parsed.pressed) return asResult(parsed.item, 'ax-press', { action: 'AXPress', matches: parsed.total || 1 });
  await click(parsed.item.centerX, parsed.item.centerY, 'left', !!double);
  return asResult(parsed.item, 'pixel', { matches: parsed.total || 1 });
}

async function axFind(opts = {}) {
  return (await axFindPage(opts)).items;
}

/**
 * One page of matching controls: { items, truncated, nextOffset, inspected, via }.
 * `offset` skips matches already seen and `budgetMs` bounds the walk, so a control
 * deep in a big tree (a long list, a settings pane) is reachable page by page.
 */
async function axFindPage({ app = '', query = '', role = '', maxResults = 40, offset = 0, budgetMs } = {}) {
  gate();
  const cap = Math.min(Math.max(1, Number(maxResults) || 40), 200);
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const pageOf = (all, via, extra = {}) => {
    const list = Array.isArray(all) ? all : [];
    const items = list.slice(0, cap);
    const truncated = list.length > cap || !!extra.truncated;
    return { items, truncated, nextOffset: truncated ? off + items.length : null, via, ...extra, truncated };
  };
  if (process.platform === 'win32') {
    return pageOf(winLinux.winAxFind({ app, query, role, maxResults: cap + 1, offset: off, budgetMs }), 'uia');
  }
  if (process.platform === 'linux') {
    return pageOf(winLinux.linuxAxFind({ app, query, role, maxResults: cap + 1, offset: off, budgetMs }), 'atspi');
  }
  // If targeting Akron Code itself, read its live DOM/ARIA accessibility tree directly without requiring macOS assistive access.
  if (app && /akron/i.test(String(app))) {
    const selfItems = await axFindInAkronWindows({ app, query, role, maxResults: off + cap + 1 });
    if (selfItems) return pageOf(selfItems.slice(off), 'akron-dom');
  }
  if (!_askedAccessibilityOnce && process.env.AKRON_NO_DIALOG !== '1') {
    try {
      const el = require('electron');
      if (el && el.systemPreferences && typeof el.systemPreferences.isTrustedAccessibilityClient === 'function') {
        if (!el.systemPreferences.isTrustedAccessibilityClient(false)) {
          _askedAccessibilityOnce = true;
          el.systemPreferences.isTrustedAccessibilityClient(true);
        }
      }
    } catch (_) {}
  }
  let r = null;
  try {
    r = await helper().tryCall('ax_find', { app, query, role, max: cap, offset: off, budgetMs: clampBudget(budgetMs) });
  } catch (e) {
    throw axPermissionError(e);
  }
  if (r) {
    return { items: r.items || [], truncated: !!r.truncated, nextOffset: r.truncated ? r.nextOffset : null, inspected: r.inspected, timedOut: !!r.timedOut, via: 'helper' };
  }
  try {
    const out = await jxa(buildMacAxScript({ app, query, role, cap, offset: off, budgetMs: clampBudget(budgetMs, 6000) }));
    const parsed = out ? JSON.parse(out) : {};
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    const truncated = parsed.total > off + items.length || (!!parsed.timedOut && !parsed.exhausted);
    return { items, truncated, nextOffset: truncated ? off + items.length : null, inspected: parsed.inspected, timedOut: !!parsed.timedOut, via: 'jxa' };
  } catch (e) {
    if (!app || /akron/i.test(String(app))) {
      const selfItems = await axFindInAkronWindows({ app, query, role, maxResults: off + cap + 1 });
      if (selfItems && selfItems.length) return pageOf(selfItems.slice(off), 'akron-dom');
    }
    throw e;
  }
}

/**
 * A cheap state signal for see → act → check (electron/computer-verify.js):
 * front app, focused window title and the focused field's value hash, from the
 * native helper on macOS. null when there is no helper (the check then uses
 * the window list and a screen thumbnail).
 */
async function helperSignal({ app = '' } = {}) {
  if (process.platform !== 'darwin') return null;
  try { return await helper().tryCall('signal', { app }); } catch (_) { return null; }
}

const asStr = (v) => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
// ["File","Open Recent","a.txt"] -> menu item "a.txt" of menu 1 of menu item "Open Recent" of menu 1 of menu bar item "File" of menu bar 1
function buildMacMenuScript(app, segments) {
  const appExpr = app ? `process ${asStr(app)}` : 'first application process whose frontmost is true';
  let ref = `menu bar item ${asStr(segments[0])} of menu bar 1`;
  for (let i = 1; i < segments.length; i++) {
    ref = `menu item ${asStr(segments[i])} of menu 1 of ${ref}`;
  }
  return `tell application "System Events"
  tell ${appExpr}
    click ${ref}
  end tell
end tell`;
}

async function appMenu({ app = '', menuPath = [] } = {}) {
  gate();
  const segments = Array.isArray(menuPath) ? menuPath.map(String).filter(Boolean) : String(menuPath || '').split('>').map((s) => s.trim()).filter(Boolean);
  if (segments.length < 2) throw new Error('appMenu requires menuPath with at least [menuName, itemName], e.g. ["File", "Save"]');
  if (process.platform === 'win32') {
    return winLinux.winAppMenu({ app, menuPath: segments });
  }
  if (process.platform !== 'darwin') {
    throw new Error('Native app menu traversal is supported on macOS & Windows; use keyboard shortcuts via `mcp__computer__key` on Linux.');
  }
  return osascript(buildMacMenuScript(app, segments));
}

/** Execute a sequence of micro-actions atomically under the session computer lock (Claude app_batch + n8n pattern). */
async function batch({ actions = [], screenshotAfter = false, dir, ownerId = 'batch' } = {}) {
  gate();
  if (!Array.isArray(actions) || !actions.length) throw new Error('batch requires a non-empty actions array');
  const lk = acquireLock(ownerId);
  if (!lk.ok) throw new Error(lk.error);
  const log = [];
  try {
    for (let i = 0; i < Math.min(actions.length, 30); i++) {
      const a = actions[i] || {};
      const act = String(a.action || a.type || '').toLowerCase();
      if (act === 'move' || act === 'mouse_move') await move(a.x, a.y);
      else if (act === 'click' || act === 'left_click') await click(a.x, a.y, a.button || 'left', !!a.double, { triple: !!a.triple });
      else if (act === 'double_click') await click(a.x, a.y, a.button || 'left', true);
      else if (act === 'triple_click') await click(a.x, a.y, a.button || 'left', false, { triple: true });
      else if (act === 'right_click') await click(a.x, a.y, 'right', false);
      else if (act === 'middle_click') await click(a.x, a.y, 'middle', false);
      else if (act === 'mouse_down' || act === 'left_mouse_down') await mouseDown(a.x, a.y, a.button || 'left');
      else if (act === 'mouse_up' || act === 'left_mouse_up') await mouseUp(a.x, a.y, a.button || 'left');
      else if (act === 'drag' || act === 'left_click_drag') await drag(a.x1 ?? a.x, a.y1 ?? a.y, a.x2, a.y2, a.button || 'left');
      else if (act === 'scroll') await scroll(a.direction || 'down', a.amount || 3, a);
      else if (act === 'type') await type(a.text || '');
      else if (act === 'key') await key(a.keys || a.key || '');
      else if (act === 'hold_key') await holdKey(a.keys || a.key || '', a.durationMs || 500);
      else if (act === 'wait') await wait(a.ms || a.durationMs || 500);
      else if (act === 'open_app') await openApp(a.app || a.name || '');
      else if (act === 'activate_app') await activateApp(a.app || a.name || '');
      else throw new Error(`Unknown batch action #${i + 1}: ${act}`);
      log.push(`${i + 1}:${act}`);
    }
    let shot = null;
    if (screenshotAfter) shot = await screenshot({ dir });
    return { ok: true, executed: log, screenshot: shot };
  } finally {
    releaseLock(ownerId);
  }
}

async function permission(prompt) {
  if (process.platform === 'win32' || process.platform === 'linux') {
    return { granted: true, status: 'granted', platform: process.platform };
  }
  const j = 'ObjC.import(\'ApplicationServices\'); $.AXIsProcessTrusted() ? \'granted\' : \'denied\';';
  const status = await jxa(j);
  if (status === 'denied' && prompt) {
    try {
      spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import(\'ApplicationServices\'); $.AXIsProcessTrustedWithOptions($.NSDictionary.dictionaryWithObjectForKey(true, \'AXTrustedCheckOptionPrompt\'));'], { timeout: 3000, stdio: 'ignore' });
    } catch (_) {}
  }
  return { granted: status === 'granted', status };
}

async function doctor() {
  const screen = screenPointsSync(activeDisplayIndex);
  if (process.platform === 'darwin') {
    // Ask macOS for both grants: a desktopCapturer frame is non-empty even when
    // Screen Recording is denied (it is just the wallpaper), so it proves nothing.
    const cu = require('./computeruse');
    const screenRecording = cu.screenRecordingStatus();
    const probe = cu.parsePermissionProbe({ screenRecording: screenRecording === 'granted', accessibility: cu.accessibilityTrusted() });
    return {
      ok: true,
      platform: 'darwin',
      // Clicking needs Accessibility and seeing needs Screen Recording; either alone is not usable.
      ready: probe.ok,
      permissions: { accessibility: probe.accessibility, screenCapture: probe.screenRecording, screenRecordingStatus: screenRecording },
      missing: probe.missing,
      hint: cu.permissionHint(probe.missing),
      screen,
      hud: hud.status(),
      drivers: (() => {
        const h = helper().status();
        return {
          input: h.available ? 'native helper (CGEventPost, layout-aware typing) + 60Hz cubic glide' : 'CoreGraphics CGEventPost via JXA + 60Hz cubic glide',
          capture: 'screencapture + Electron desktopCapturer (1x logical)',
          accessibility: h.available ? 'native helper AX (AXPress first, time-budgeted paged walk) + Akron DOM AX' : 'System Events AX + Akron DOM AX',
          helper: { available: h.available, path: h.binPath ? path.basename(h.binPath) : null, disabled: h.disabled, lastError: h.lastError || null },
        };
      })(),
    };
  }
  const plat = winLinux.probeWinLinuxCapabilities(process.platform);
  return { ok: true, ...plat, screen, hud: hud.status() };
}

async function previewHud(durationMs = 1800) {
  return hud.previewHud(durationMs);
}

module.exports = {
  setEnabled, isEnabled, acquireLock, releaseLock, claimInput, releaseInput, inputClaimedBy,
  screenshot, lastScreenshot, screenSize, screenPointsSync, switchDisplay, zoom, appScreenshot,
  click, move, drag, mouseDown, mouseUp, cursorPosition, scroll, type, key, holdKey, plusKey, wait,
  macTypeScript, US_KEYS, assertCanPostInput, axFindPage, helperSignal, helper, _setHelper: (h) => { helperOverride = h || null; }, _setAxTrust: (ok) => { axTrustCache = { at: Date.now(), ok: !!ok }; }, assertCanCaptureScreen, _setScreenTrust: (status) => { screenTrustCache = status == null ? { at: 0, status: 'granted', forced: false } : { at: Date.now(), status: String(status), forced: true }; }, openApp, openAppArgs, activateApp, frontmostApp, frontmostBundleId, pointInAppWindow, parseLsappinfoName, pickAxMatch, axClick, listWindows, listWindowsStructured, axFind, appMenu, batch,
  clipboardRead, clipboardWrite, permission, doctor, previewHud, hud,
  jxa, // read-only accessibility reads for the desktop recorder (item 46j); guardRealInput still applies
  _internal: { buildMacMenuScript, appTimeoutError, jxaReleaseModifiers, JXA_MOUSE, mapMouseButton, buildMacMouseOps, macHelperMouseArgs, buildMacAxScript, axNames, computeGlidePoints: winLinux.computeGlidePoints, resolvePoint, resolveZoomBox },
};
