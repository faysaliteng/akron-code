'use strict';
/**
 * SwoopDive works underneath Akron Code, as it does underneath the floating box of its own app.
 *
 * While a job runs, Akron's windows stay where they are, also over the very form that is being filled in:
 *  - They are not in the AI's picture. On a Mac the capture leaves the whole app out (`excludeBundle`); on Windows each
 *    window is protected for as long as the job lasts, so sharing the screen shows Akron again right after it.
 *  - Where SwoopDive is about to look, click, drag or scroll under one of them, that window turns see-through and lets the
 *    mouse through, and is solid again a moment later. A point that is not under a window changes nothing.
 *  - The app that lies under Akron is the one in front when a job begins: "this form" is the form, not the chat.
 *  - The person goes on using Akron. On a Mac SwoopDive has a keyboard of its own; on Windows there is only one, so its hands
 *    rest while somebody writes in Akron, and the app it works in has the keyboard again when they have sent it.
 *
 * One of these for the app (ipc/ipc-swoopdive.js); every way a job starts goes through `begin` and `end`.
 */
const NEAR = 14; // the pointer is wider than its point
const SEEN = 0.3; // how solid a window is that makes way
const FADED_MS = 900; // the click is seen for this long
const DRAG_MS = 5000;
const SETTLE_MS = 40; // until the system knows that the mouse goes through
const AFTER = { hit: 60, clickAt: 400, drag: 400, scroll: 400 }; // a busy app fetches its click late, and Windows asks again then what lies at that point
const HAND_MS = 1200; // the longest wait for an arrow that is just crossing the window, on its way to Stop perhaps
const WRITES_MS = 10000; // nothing typed for so long: they do not write any more
const MODIFIER = /^(?:Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn|Dead|Process|Unidentified)$/;

function createUnderneath({ platform = process.platform, electron = null, rest = () => {}, paused = () => false, now = Date.now, wait = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); }) } = {}) {
  const win = platform === 'win32'; const mac = platform === 'darwin';
  const el = electron || {}; const app = el.app || {};
  const all = () => { try { return el.BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed() && !w.akronPasses); } catch (_) { return []; } }; // the sign's overlay (computer-hud.js) lets the mouse through at all times
  const there = () => all().filter((w) => { try { return w.isVisible() && !w.isMinimized(); } catch (_) { return false; } });
  const focused = () => { try { return el.BrowserWindow.getFocusedWindow() || null; } catch (_) { return null; } };
  const later = (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; };

  let jobs = 0;
  const ways = new Map(); // window → { opacity, faded, passes }
  let doing = 0; let passing = null; let fading = null;

  /** Windows: SwoopDive counts real pixels, Electron's windows count scaled ones, on every display by its own scale. */
  function rectOf(w) {
    const b = w.getBounds(); if (!win || !el.screen || !el.screen.dipToScreenRect) return { ...b, near: NEAR };
    const r = el.screen.dipToScreenRect(w, b); return { ...r, near: NEAR * (r.width / (b.width || 1)) };
  }
  /** The windows that lie over one of these points. */
  const over = (points) => there().filter((w) => { try { const r = rectOf(w); return points.some((p) => p.x > r.x - r.near && p.x < r.x + r.width + r.near && p.y > r.y - r.near && p.y < r.y + r.height + r.near); } catch (_) { return false; } });
  const good = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
  /** A pull goes over what lies between its two ends as well. */
  function wayOf(a) {
    const ends = [a, ...(Array.isArray(a.through) ? a.through.map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : p)) : []), { x: a.x2, y: a.y2 }].filter(good); const out = [];
    ends.forEach((p, i) => { out.push({ x: p.x, y: p.y }); const q = ends[i + 1]; if (q) for (let k = 1; k < 20; k++) out.push({ x: p.x + (q.x - p.x) * k / 20, y: p.y + (q.y - p.y) * k / 20 }); });
    return out;
  }

  /** The person's arrow is moving over the window: whoever is on the way to Stop finds a window that takes the click. */
  async function hand(list) {
    const at = () => { try { return el.screen.getCursorScreenPoint(); } catch (_) { return null; } };
    const on = (p) => !!p && list.some((w) => { try { const b = w.getBounds(); return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height; } catch (_) { return false; } });
    let p = at(); if (!on(p)) return;
    for (const end = now() + HAND_MS; now() < end;) { await wait(50); const q = at(); if (!on(q) || (q.x === p.x && q.y === p.y)) return; p = q; }
  }

  function noPass() {
    clearTimeout(passing); passing = null; if (doing > 0) { passing = later(noPass, FADED_MS); return; }
    for (const [w, s] of ways) if (s.passes) { s.passes = false; try { if (!w.isDestroyed()) w.setIgnoreMouseEvents(false); } catch (_) {} }
  }
  /** Every window is as it was. */
  function solid() {
    clearTimeout(passing); clearTimeout(fading); passing = fading = null;
    for (const [w, s] of ways) {
      try { if (w.isDestroyed()) continue; } catch (_) { continue; }
      if (s.faded) try { w.setOpacity(s.opacity); } catch (_) {}
      if (s.passes) try { w.setIgnoreMouseEvents(false); } catch (_) {}
    }
    ways.clear();
  }
  const fadeOut = () => { if (doing > 0) { fading = later(fadeOut, FADED_MS); return; } solid(); };
  const arm = (pass, fade) => { clearTimeout(passing); clearTimeout(fading); passing = later(noPass, pass); fading = later(fadeOut, Math.max(pass, fade)); };

  /**
   * The windows over these points turn see-through; with `real` they let the mouse through as well. On a Mac a click goes to its app
   * and not to the place, so only a pull needs that. Resolves when the way is free.
   */
  async function makeWay(points, { real = !mac } = {}) {
    const at = (Array.isArray(points) ? points : []).filter(good); if (!jobs || !at.length) return 0;
    let list = over(at); if (!list.length) return 0;
    const shut = (w) => { const s = ways.get(w); return !(s && s.passes); };
    if (real && list.some(shut)) { await hand(list); if (!jobs) return 0; list = over(at); }
    let fresh = false;
    for (const w of list) {
      let s = ways.get(w); if (!s) { let opacity = 1; try { opacity = w.getOpacity(); } catch (_) {} s = { opacity, faded: false, passes: false }; ways.set(w, s); }
      try { if (!s.faded) { s.faded = true; w.setOpacity(Math.min(s.opacity, SEEN)); } } catch (_) {}
      try { if (real && !s.passes) { s.passes = fresh = true; w.setIgnoreMouseEvents(true); } } catch (_) {}
    }
    arm(at.length > 1 ? DRAG_MS : FADED_MS, FADED_MS); if (fresh) await wait(SETTLE_MS);
    return list.length;
  }
  /** One look, click, pull or turn of the wheel of the helper, with the way free for just as long as it takes. */
  async function through(kind, a, run) {
    if (!jobs || !a || (mac && kind === 'hit')) return run(); // the Mac helper looks past Akron's windows by itself
    let made = 0; try { made = await makeWay(kind === 'drag' ? wayOf(a) : [a], { real: !mac || kind === 'drag' || !!a.real }); } catch (_) {}
    if (!made) return run();
    doing++;
    try { return await run(); } finally { doing--; if (ways.size) arm(AFTER[kind] || FADED_MS, FADED_MS); }
  }

  // ---- not in the picture (Windows) ----
  const guarded = new Set();
  function guard(w) {
    if (!win) return;
    try { if (w.isDestroyed() || w.akronPasses || guarded.has(w) || (w.isContentProtected && w.isContentProtected())) return; w.setContentProtection(true); guarded.add(w); } catch (_) {}
  }
  function unguard() { for (const w of guarded) { try { if (!w.isDestroyed()) w.setContentProtection(false); } catch (_) {} } guarded.clear(); }

  // ---- the person writes in Akron ----
  let key = { at: -1e9, sent: true }; let held = false; let watching = null; const gave = new Set();
  const writes = (ms) => !key.sent && now() - key.at < ms;
  const letGo = () => { if (!held) return; held = false; if (!paused()) try { Promise.resolve(rest(false)).catch(() => {}); } catch (_) {} };
  function typed(input) {
    if (!input || input.type !== 'keyDown' || MODIFIER.test(String(input.key || ''))) return;
    const sent = /^(?:Enter|Escape)$/.test(input.key) && !input.shift && !input.isComposing;
    key = { at: now(), sent }; if (sent || !jobs || !win || held) return;
    held = true; try { Promise.resolve(rest(true)).catch(() => {}); } catch (_) {}
  }
  const idle = () => { try { return el.powerMonitor.getSystemIdleTime() * 1000; } catch (_) { return 1e9; } };
  /** Windows: the keyboard goes back to the app underneath when nobody writes or clicks in Akron any more. */
  function look() {
    if (!focused()) { gave.clear(); letGo(); return; }
    if (paused() || (held && writes(WRITES_MS)) || idle() < 1000) return;
    giveFront(); letGo();
  }

  /** The app the person was in before they came to Akron is in front again; Akron's windows stay to be seen. */
  async function giveFront() {
    try {
      if (win) {
        // Windows passes the keyboard on only when a window is minimized: one that is hidden keeps it, unseen. Quite clear for that moment, nobody sees it go and come.
        for (let w = focused(); w && !gave.has(w); w = focused()) { gave.add(w); const o = w.getOpacity(); w.setOpacity(0); try { w.minimize(); w.showInactive(); } finally { w.setOpacity(o); } }
        return !focused();
      }
      if (!mac || !app.isActive || !app.isActive()) return false;
      const top = focused(); const seen = there().sort((a, b) => (a === top) - (b === top)); if (seen.some((w) => w.isFullScreen())) return false; // that one has a desktop of its own
      app.hide(); for (let i = 0; i < 40 && !(app.isHidden() && !app.isActive()); i++) await wait(10);
      for (const w of seen) if (!w.isDestroyed()) w.showInactive();
      return true;
    } catch (_) { return false; }
  }

  /** A job begins. `front: false`: a single action of the panel, for which nothing has to change its place. */
  async function begin({ front = true } = {}) {
    if (++jobs > 1) return;
    gave.clear(); all().forEach(guard); if (!front) return;
    for (let i = 0; i < 15 && writes(700); i++) await wait(100); // still writing: their letters are not sent elsewhere
    if (jobs && !writes(700)) await giveFront();
    if (win && jobs && !watching) { watching = setInterval(look, 100); if (watching.unref) watching.unref(); }
  }
  /** The job is over, however it ended. */
  function end() {
    if (!jobs || --jobs) return;
    clearInterval(watching); watching = null; doing = 0; solid(); unguard(); letGo();
  }

  if (typeof app.on === 'function') {
    app.on('browser-window-created', (_e, w) => { if (jobs) guard(w); });
    app.on('web-contents-created', (_e, wc) => { try { wc.on('before-input-event', (_ev, input) => typed(input)); } catch (_) {} });
  }
  return { begin, end, makeWay, through, solid, giveFront, typed, look, status: () => ({ jobs, made: ways.size, guarded: guarded.size, held }) };
}

module.exports = { createUnderneath, NEAR, SEEN, FADED_MS, WRITES_MS };
