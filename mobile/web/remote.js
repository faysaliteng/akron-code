// Akron Remote: the phone side of Akron's phone link (item 9).
// One WebSocket to the relay; every frame end-to-end encrypted (e2e.js).
import { deriveRoom, seal, open, createReplayGuard, SESSION_ID } from './e2e.js?v=e8845c5241';
import { newKeyPair, commitOf, sasCode, openSealed, browserLabel } from './signin.js?v=6c2753af27';
import { inviteFromLink, redeemInvite } from './invite.js?v=dda13a791a';

const $ = (id) => document.getElementById(id);
// An older Akron Code on the computer does not know a newer request (settings from the phone).
const OLD_DESKTOP = 'Update Akron Code on your computer to do this from the phone.';
// Hunt 53 (2): one limit for a message, shared with the computer (electron/phone-link.js PHONE_TEXT_MAX), which refuses a
// longer one instead of cutting it silently at 20000 while the phone showed it all. The relay closes the socket (1009)
// above 256 KiB; a sealed frame is held under the desktop's PHONE_FRAME_MAX so that never happens from here.
export const MESSAGE_MAX = 20000;
export const FRAME_MAX = 200 * 1024;
export const TOO_LONG = `That message is too long to send (at most ${MESSAGE_MAX.toLocaleString('en')} characters). Shorten it, or send it in parts.`;

// Akron Remote's icons (owner, 3 Dec 15:07: "in phone app all icons must be visible"). Drawn for
// this app as simple 24 px line shapes in the text colour, so they show in light and dark themes.
const ICON_PATHS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  more: '<circle cx="12" cy="5" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.7" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="6.8"/><path d="M12 2.6v2.6M12 18.8v2.6M21.4 12h-2.6M5.2 12H2.6M18.6 5.4l-1.8 1.8M7.2 16.8l-1.8 1.8M18.6 18.6l-1.8-1.8M7.2 7.2L5.4 5.4"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4.5V11h-6.5"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  chat: '<path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/>',
  folder: '<path d="M3.5 7a1.5 1.5 0 0 1 1.5-1.5h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
  appearance: '<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="7.5" cy="11" r="1.2"/><circle cx="10" cy="7.3" r="1.2"/><circle cx="14.6" cy="7.3" r="1.2"/>',
  notifications: '<path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  models: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  agents: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.4"/><path d="M15.6 14.3A4.6 4.6 0 0 1 21 18.5"/>',
  security: '<path d="M12 3l7 3v5.5c0 4.3-2.9 7.9-7 9.5-4.1-1.6-7-5.2-7-9.5V6z"/><path d="M9 12l2 2 4-4"/>',
  browser: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  memory: '<path d="M7 3h10a1 1 0 0 1 1 1v17l-6-4-6 4V4a1 1 0 0 1 1-1z"/>',
  skills: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  git: '<circle cx="6" cy="5.5" r="2.2"/><circle cx="6" cy="18.5" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.7v8.6M18 10.2c0 4-4 4.5-10.2 7"/>',
  updates: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
  system: '<rect x="3" y="4.5" width="18" height="12" rx="1.5"/><path d="M9 20h6M12 16.5V20"/>',
  user: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/>',
};
export function icon(name, cls = 'ic') {
  const p = ICON_PATHS[name] || ICON_PATHS.gear;
  return `<svg class="${cls}" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${p}</svg>`;
}
// Model logos (owner, 3 Dec 15:14: "all models logo also"): the same marks as the desktop's
// model picker (src/assets/brands, copied to brands/), drawn inline so marks that use the text
// colour show in light and dark. The computer names the brand (resolveModelBrand); a brand without
// a mark gets the chip icon.
const BRAND_FILES = new Set(['antigravity', 'claude', 'codex', 'cohere', 'copilot', 'cursor', 'deepseek', 'flux', 'gemini', 'glm', 'grok', 'huggingface', 'kimi', 'lmstudio', 'meta', 'microsoft', 'minimax', 'mistral', 'nvidia', 'ollama', 'openai', 'openrouter', 'perplexity', 'qwen']);
const brandCache = new Map();
export function brandMark(brand) {
  const span = document.createElement('span');
  span.className = 'brand'; span.setAttribute('aria-hidden', 'true');
  const b = String(brand || '');
  if (!BRAND_FILES.has(b)) { span.innerHTML = icon(b === 'auto' ? 'skills' : 'models'); return span; }
  let p = brandCache.get(b);
  if (!p) { p = fetch(`brands/${b}.svg?v=3`).then((r) => (r.ok ? r.text() : '')).catch(() => ''); brandCache.set(b, p); }
  p.then((svg) => { span.innerHTML = /^\s*<svg[\s>]/.test(svg) && !/<script|\son\w+=/i.test(svg) ? svg : icon('models'); });
  return span;
}
function fillIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => { if (!el.querySelector('svg')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon)); });
}
fillIcons();

const STORE = 'akron-remote-pairing';
// The Android and iPhone app (mobile/, item 9b) runs this same file and sets
// window.AkronNative first: the relay address, secure storage for the pairing, a QR
// scanner, notifications and the Face ID / fingerprint lock. In a browser it is absent.
const NATIVE = (typeof window !== 'undefined' && window.AkronNative) || null;
const storeGet = async () => { try { return NATIVE ? await NATIVE.store.get(STORE) : localStorage.getItem(STORE); } catch (_) { return null; } };
const storeSet = async (v) => { try { if (NATIVE) await NATIVE.store.set(STORE, v); else localStorage.setItem(STORE, v); } catch (_) {} };

// Hunt 43: the replay guard's memory (the highest counter taken from each computer session) outlives the page, in
// the same storage as the pairing, per pairing room. Without it a frame recorded before a reload passed again.
const REPLAY_STORE = 'akron-remote-replay';
async function replayLoad(roomId) {
  try {
    const j = JSON.parse((NATIVE ? await NATIVE.store.get(REPLAY_STORE) : localStorage.getItem(REPLAY_STORE)) || 'null');
    return j && j.room === roomId && Array.isArray(j.sessions) ? j.sessions : [];
  } catch (_) { return []; }
}
let replayFlush = () => {};
/** The guard's persist object: the browser writes at once; the app (secure storage) at most every 300 ms and when hidden. */
export function replayPersist(roomId, loaded, { native = NATIVE, local = (typeof localStorage !== 'undefined' ? localStorage : null) } = {}) {
  let pending = null; let timer = null;
  const write = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!pending) return;
    const v = JSON.stringify({ room: roomId, sessions: pending }); pending = null;
    try { if (native) Promise.resolve(native.store.set(REPLAY_STORE, v)).catch(() => {}); else if (local) local.setItem(REPLAY_STORE, v); } catch (_) {}
  };
  write.discard = () => { pending = null; if (timer) { clearTimeout(timer); timer = null; } }; // hunt 53 (5): nothing is written after Forget
  replayFlush = write;
  return {
    load: () => loaded,
    save: (entries) => { pending = entries; if (!native) write(); else if (!timer) timer = setTimeout(write, 300); },
    flush: write,
  };
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => replayFlush());
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.hidden) replayFlush(); });

/** { roomId, secret } from a pairing link's #fragment (r = room, k = secret), or null. */
export function pairingFromLink(link) {
  const at = String(link || '').indexOf('#');
  if (at < 0) return null;
  const h = new URLSearchParams(String(link).slice(at + 1));
  if (h.has('i')) return null; // hunt 46: a link with both #r= and &i= is neither (an invite could carry a lasting pairing in)
  if (/^[0-9a-f]{32}$/.test(h.get('r') || '') && (h.get('k') || '').length >= 40) return { roomId: h.get('r'), secret: h.get('k'), at: Date.now() };
  return null;
}
/** A lasting pairing link or a one-time invite. */
export function isPairingText(text) { return Boolean(pairingFromLink(text) || inviteFromLink(text)); }
const relayBase = () => (NATIVE && NATIVE.relayOrigin ? NATIVE.relayOrigin : `${location.protocol === 'http:' ? 'ws' : 'wss'}://${location.host}`);
/** The pairing a scanned code or link stands for (an invite is redeemed first), or null after a toast. */
async function pairingFromText(text) {
  const p = pairingFromLink(text);
  if (p) return p;
  const inv = inviteFromLink(text);
  if (!inv) return null;
  if ($('sub')) $('sub').textContent = 'Asking your computer…';
  try { return await redeemInvite(inv, { base: relayBase() }); } catch (e) {
    toast((e && e.message) || 'That code did not work. Scan the new one.');
    // F4: the status line went back to what it was (still connected, or not connected).
    if ($('sub')) { if (state.room) setDot(); else $('sub').textContent = 'Not connected'; }
    return null;
  }
}
const RELAY_PROTOCOL = 'akron-relay.v1';
const state = { stableTimer: null, wantChat: null, pushOn: false, failed: 0, room: null, key: null, auth: null, ws: null, up: false, hostUp: false, nextId: 1, pending: new Map(), view: 'chats', convId: null, chats: [], live: null, retry: 1000, retryTimer: null, guard: null, locked: Boolean(NATIVE && NATIVE.unlock), deepUrl: '', perms: new Map(), asks: new Map() };

// ---------- pairing ----------
async function storedPairing() {
  try { const p = JSON.parse((await storeGet()) || 'null'); if (p && p.roomId && p.secret) return p; } catch (_) {}
  return null;
}
/** Hunt 46: a pairing is checked before it is kept: a damaged secret must never replace a good pairing. */
export async function pairingUsable(p) {
  if (!p || !/^[0-9a-f]{32}$/.test(String(p.roomId || ''))) return false;
  try { await deriveRoom(p.secret); return true; } catch (_) { return false; }
}
export const REPLACE_PAIRING_Q = 'Pair with a new computer? The current pairing will be replaced.';
/** Hunt 46: a link never replaces the pairing silently; with one kept, the owner is asked first, in the page (as the
 *  app's deep links are: a WebView may not show the browser's own dialog). */
async function mayReplacePairing(next = null) {
  const cur = await storedPairing();
  if (!cur || (next && cur.roomId === next.roomId && cur.secret === next.secret)) return true;
  return askInPage(REPLACE_PAIRING_Q, 'Pair');
}
function askInPage(question, yesLabel) {
  return new Promise((resolve) => {
    const old = document.getElementById('replaceConfirm'); if (old) old.remove();
    const back = document.createElement('div'); back.id = 'replaceConfirm'; back.className = 'sheet-back';
    const box = document.createElement('div'); box.className = 'sheet'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    const head = document.createElement('div'); head.className = 'sheet-head';
    const title = document.createElement('b'); title.textContent = question;
    head.appendChild(title);
    const body = document.createElement('div'); body.className = 'sheet-body';
    const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'primary'; yes.textContent = yesLabel;
    const no = document.createElement('button'); no.type = 'button'; no.className = 'sheet-close'; no.textContent = 'Cancel';
    body.append(yes, no);
    box.append(head, body); back.appendChild(box); document.body.appendChild(back);
    const done = (v) => { back.remove(); resolve(v); };
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
  });
}
async function readPairing() {
  // The link's #fragment carries the room and secret; it never reaches a server.
  const fromLink = pairingFromLink(location.href);
  if (fromLink) {
    history.replaceState(null, '', location.pathname); // keep the secret out of history and screenshots
    if (!(await pairingUsable(fromLink))) toast('That pairing link is damaged. Scan the code again.');
    else if (await mayReplacePairing(fromLink)) { await storeSet(JSON.stringify(fromLink)); return fromLink; }
  } else if (inviteFromLink(location.href)) {
    // Item 87: a one-time invite in the address is swapped for the pairing, then kept like one.
    const link = location.href;
    history.replaceState(null, '', location.pathname);
    if (await mayReplacePairing()) {
      const p = await pairingFromText(link);
      if (p && await pairingUsable(p)) { await storeSet(JSON.stringify(p)); return p; }
    }
  }
  return storedPairing();
}

// ---------- connection ----------
function setDot() {
  const d = $('dot');
  d.className = 'dot' + (state.up && state.hostUp ? ' on' : state.up ? ' wait' : '');
  $('sub').textContent = !state.up ? 'Connecting…' : state.hostUp ? (state.host ? `Connected to ${state.host}` : 'Connected') : 'Your computer is offline or Akron is closed';
}

// Hunt 53 (1): the retry delay went back to 1 s the moment a socket opened, so one the relay closes right after it opens
// (1009 oversize, 4008 rate limit) reconnected every second for ever, running pushRegister and onHostUp each time. As on
// the desktop (hunt 43), the delay is reset only once a socket has stayed open STABLE_MS; otherwise it keeps doubling to
// RETRY_MAX, and the relay's rate limit gets at least RATE_LIMIT_WAIT.
export const RETRY_MIN = 1000, RETRY_MAX = 30000, STABLE_MS = 30000, RATE_LIMIT_WAIT = 5000;
/** So long an answer to a new connection is waited for; twice and four times as long after one and two failures. */
export const CONNECT_MS = 10000;
/** After a close with `code`: the { delay } before the next connect and the { retry } that follows it. */
export function retryAfterClose(retry, code) {
  let delay = Math.min(RETRY_MAX, Math.max(RETRY_MIN, Number(retry) || RETRY_MIN));
  if (code === 4008) delay = Math.max(delay, RATE_LIMIT_WAIT);
  return { delay, retry: Math.min(RETRY_MAX, delay * 2) };
}
/** What a request still waiting hears when the socket closes with `code`. */
export function closeReason(code) {
  if (code === 1009) return TOO_LONG;
  if (code === 4008) return 'Too many messages at once. Wait a moment, then try again.';
  return 'The connection dropped before your computer answered. Try again.';
}
/** Hunt 53 (7): requests still waiting fail at once when the socket closes, not after the 20 s timer. */
function failPending(why) {
  for (const p of state.pending.values()) { clearTimeout(p.t); p.reject(new Error(why)); }
  state.pending.clear();
}

function connect() {
  state.retryTimer = null;
  if (!state.room || !state.key) return;
  if (state.ws && state.ws.readyState <= 1) return; // already open or opening: a late retry timer must not open a second socket
  const base = relayBase();
  // Hunt 43: the auth goes in the Sec-WebSocket-Protocol header, out of URLs that proxies and the CDN may log.
  // Hunt 53 (3): never in the URL. The app's fallback to ?auth= after two failed opens fired whenever the computer was
  // merely offline (a WebSocket cannot tell a 404 from a refused header), and the relay has taken the header since hunt 43.
  const ws = state.room.demo ? new NATIVE.demo.Socket() : new WebSocket(`${base}/v1/relay?room=${state.room.roomId}&role=phone`, [RELAY_PROTOCOL, `auth.${state.auth}`]);
  state.ws = ws;
  ws.onopen = () => { state.up = true; state.failed = 0; turnsOver.clear(); /* what began while this page was away was not heard */ setDot(); pushRegister(ws); clearTimeout(state.stableTimer); state.stableTimer = setTimeout(() => { state.stableTimer = null; if (state.ws === ws && state.up) state.retry = RETRY_MIN; }, STABLE_MS); };
  // Item 82 F45: each frame's opening was awaited on its own, so live events could be handled out of
  // order (text pieces swapped, a "✗" before its row). Frames are opened one after another.
  let openChain = Promise.resolve();
  const guard = state.guard;
  ws.onmessage = (e) => {
    const text = String(e.data);
    if (text.startsWith('{"t":"push"')) { try { state.pushOn = Boolean(JSON.parse(text).enabled); } catch (_) {} return; }
    if (text.startsWith('{"t":"peer"')) {
      try { const p = JSON.parse(text); const was = state.hostUp; state.hostUp = Boolean(p.host); setDot(); if (state.hostUp && !was) onHostUp(); if (!p.host) onHostGone(); } catch (_) {}
      return;
    }
    openChain = openChain.then(() => open(state.key, text, { guard })).then((msg) => {
      if (!msg) return;
      if (msg.re && state.pending.has(msg.re)) { const p = state.pending.get(msg.re); state.pending.delete(msg.re); clearTimeout(p.t); msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error === 'unknown request' ? OLD_DESKTOP : (msg.error || 'failed'))); return; }
      if (msg.ev) { noteTurn(msg); onEvent(msg); }
    }).catch(() => {});
  };
  ws.onclose = (e) => {
    if (state.ws !== ws) return; // a socket that was replaced (new pairing) must not touch the live state or retry
    const opened = state.up;
    const code = e && e.code;
    state.up = false; state.hostUp = false; state.ws = null; setDot();
    clearTimeout(state.stableTimer); state.stableTimer = null;
    failPending(closeReason(code));
    if (code === 1009) state.sendTry = null; // that frame never reached the computer: the next Send is a new request, not a retry of it
    // The relay refuses a pairing that was replaced on the computer before the
    // socket opens, so repeated failures to connect get a hint.
    if (!opened && ++state.failed === 4) toast('Cannot reach your computer. If you made a new pairing there, scan the new code.');
    const next = retryAfterClose(state.retry, code);
    state.retry = next.delay; // this wait (the back-off, or the rate limit's longer one), then the doubled one for the next
    clearTimeout(state.retryTimer); state.retryTimer = setTimeout(connect, state.retry); state.retry = next.retry;
  };
  ws.onerror = () => {};
  // A phone that wakes or changes its network can begin a connection that nobody ever answers: neither "open" nor "close" comes,
  // and the page stood at "Connecting…". It is given up; each time it gets longer, so a slow network is not shut out.
  setTimeout(() => {
    if (state.ws !== ws || ws.readyState !== 0) return;
    const closed = ws.onclose; ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(); } catch (_) {}
    closed({ code: 1006 });
  }, CONNECT_MS * 2 ** Math.min(2, state.failed || 0));
}

// Coming back to the app, or the phone changing networks: a phone freezes an app it does not show and drops its connection,
// often without a word. The page then waited for the rest of its back-off (up to 30 s), or went on with a socket that only
// looked open until a request ran out after 20 s. Now a missing connection is made at once, and an open one has to answer
// within WAKE_MS or is replaced. A living one is kept, and nothing is drawn again.
export const WAKE_MS = 4000;
let waking = false;
function renewSocket() {
  const ws = state.ws;
  if (ws) { ws.onclose = null; ws.onmessage = null; try { ws.close(); } catch (_) {} state.ws = null; }
  state.up = false; state.hostUp = false; setDot();
  clearTimeout(state.stableTimer); state.stableTimer = null;
  failPending(closeReason(0));
  clearTimeout(state.retryTimer); state.retryTimer = null; state.retry = RETRY_MIN;
  connect();
}
async function wake() {
  if (waking || !state.room || !state.key) return;
  const ws = state.ws;
  if (!ws || ws.readyState > 1 || (ws.readyState === 1 && !state.hostUp)) { renewSocket(); return; } // without the computer nobody can answer a question
  waking = true;
  try {
    const late = new Promise((r) => { setTimeout(() => r(false), WAKE_MS); });
    const alive = ws.readyState === 1 ? await Promise.race([request('hello').then(() => true, () => false), late]) : (await late, ws.readyState === 1);
    if (!alive && state.ws === ws) renewSocket();
  } finally { waking = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
window.addEventListener('online', () => wake());
if (NATIVE) window.addEventListener('akron-app-state', (ev) => { if (ev.detail && ev.detail.active) wake(); });

// Phone push (roadmap Phase 8): the app gives the relay its push token after each connect, and
// says when it leaves the screen and comes back. akroncode.dev then sends "Akron finished" or
// "Akron needs your answer" (nothing else) to a phone that is not looking; the chat stays
// end-to-end encrypted. While pushes are on, the app's own background notices stay quiet so
// nothing shows twice. A browser has no token and keeps working as before.
function pushRegister(ws) {
  sendVisibility();
  if (!(NATIVE && NATIVE.pushToken)) return;
  NATIVE.pushToken().then((p) => {
    if (p && p.token && state.ws === ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'push-register', platform: p.platform, token: p.token }));
  }).catch(() => {});
}
function sendVisibility() {
  try { if (state.ws && state.ws.readyState === 1) state.ws.send(document.hidden ? '{"t":"bg"}' : '{"t":"fg"}'); } catch (_) {}
}
document.addEventListener('visibilitychange', sendVisibility);
if (NATIVE) window.addEventListener('akron-app-state', sendVisibility);
/** A notice from the app itself, unless a push from akroncode.dev already says it. */
function localNotify(title, body, extra) {
  if (NATIVE && NATIVE.notify && document.hidden && !state.pushOn) NATIVE.notify(title, body, extra);
}

// Hunt 46: a message sent again after "Your computer did not answer" carries the same request id, so the computer
// runs it once and answers the retry with the first one's result (a slow relay no longer sends it twice).
// Hunt 47: the rid belongs to that one send attempt (state.sendTry, cleared when it succeeds): only pressing Send
// again on the same unsent text in the same box is a retry. Typing in the box (even the same "yes" again) starts a
// new send with a new rid, so a deliberate repeat is never swallowed as a duplicate.
function sendRid(scope, text, field = null) {
  const t = state.sendTry;
  if (t && t.scope === scope && t.text === text && t.field === field && Date.now() - t.at < 9 * 60000) { t.again = true; return t.rid; }
  if (t) t.again = false;
  const rid = `${SESSION_ID}.s${state.nextId++}`;
  const attempt = { scope, text, rid, at: Date.now(), field };
  state.sendTry = attempt;
  if (field && typeof field.addEventListener === 'function') {
    field.addEventListener('input', () => { if (state.sendTry === attempt) state.sendTry = null; }, { once: true });
  }
  return rid;
}
async function request(op, extra = {}) {
  if (!state.ws || !state.up) throw new Error('not connected');
  if (state.hostUp === false) throw new Error('Your computer is offline or Akron is closed. Nothing was sent.'); // the relay has nobody to give it to: this took 20 s to say
  if (op === 'send' && typeof extra.text === 'string' && extra.text.length > MESSAGE_MAX) throw new Error(TOO_LONG); // hunt 53 (2): the computer would refuse it
  // The iPhone app asks once before what is typed here goes on to the AI service (App Store rule 5.1.2; mobile/src/privacy-ui.mjs).
  if (NATIVE && NATIVE.allowSend && !(state.room && state.room.demo) && (op === 'send' || (op === 'question' && extra.answers)) && !(await NATIVE.allowSend())) throw new Error('Not sent. Your permission is needed first.');
  const id = `${SESSION_ID}.${state.nextId++}`; // unique per page load: a replayed answer to an old request cannot resolve a new one
  const frame = await seal(state.key, { id, op, ...extra });
  if (frame.length > FRAME_MAX) throw new Error(TOO_LONG); // the relay would close the socket (1009) instead of passing it on
  const ws = state.ws; // hunt 53 (7): the socket may have closed while the frame was sealed (it threw a TypeError before)
  if (!ws || !state.up || ws.readyState !== 1) throw new Error('not connected');
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { state.pending.delete(id); reject(new Error('Your computer did not answer')); wake(); }, 20000);
    state.pending.set(id, { resolve, reject, t });
    try { ws.send(frame); } catch (_) { clearTimeout(t); state.pending.delete(id); reject(new Error('not connected')); }
  });
}

// Hunt 43: the relay says the computer left (closed, asleep, offline). Its questions and approvals died with it, and
// nothing is running any more: the cards go (tapping them could only fail), the working state ends, and the chat
// list loses its "working" and "needs you" badges. When the computer is back, onHostUp draws what it has now.
function onHostGone() {
  let changed = state.perms.size > 0 || state.asks.size > 0;
  for (const id of [...state.perms.keys()]) dropPerm(id);
  for (const id of [...state.asks.keys()]) dropAsk(id);
  state.live = null;
  setRunning(false);
  for (const c of state.chats) if (c && c.running) { c.running = false; changed = true; }
  if (changed && state.view === 'chats') drawChats();
}

async function onHostUp() {
  checkPageVersion(); // F44: the computer back (a phone waking, Akron restarted after an update) is a moment to ask too
  try { const h = await request('hello'); state.host = h && h.host; setDot(); } catch (_) {}
  await syncPending(); // hunt 46: approvals and questions asked while this phone was away
  let reopen = null; // item 82 F44: Reload on the update bar comes back to the chat that was open
  try { reopen = sessionStorage.getItem('akron-remote-reopen'); sessionStorage.removeItem('akron-remote-reopen'); } catch (_) {}
  if (state.wantChat && !state.locked) { const c = state.wantChat; state.wantChat = null; openChat(c); } // hunt 53 (6): the notification tapped before the page was ready
  else if (reopen) openChat(reopen);
  else if (state.view === 'chat' && state.convId) openChat(state.convId);
  else if (state.view === 'settings') openSettings(state.setSection || null);
  else loadChats();
}

// ---------- rendering ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Small and safe: everything is escaped first, then fences, headings, lists, inline code,
// bold, italics and http(s) links are drawn (3 Dec: "## Cause" and "- " showed as typed).
// Item 82 F51 (hand test 4 Dec, 16:36): a table cell with two lines ("Exit code 1<br>cat: …", the only
// way a markdown table holds a line break) showed "<br>" as text; the computer draws it as a break. That
// one tag, with no attributes, is drawn as a break outside inline code; every other tag stays text.
function inline(t) {
  return t.replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/(<code>[^<]*<\/code>)|&lt;br\s*\/?&gt;/gi, (m, code) => code || '<br>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, '$1<i>$2</i>')
    .replace(/(<code>[^<]*<\/code>)|!\[([^\]\n]*)\]\(([^)\n]*)\)/g, (m, code, alt, to) => code || (/^https?:\/\/[^\s"]+$/.test(to) ? `[Picture${alt ? `: ${alt}` : ''}](${to})` : `<i>Picture${alt ? `: ${alt}` : ''} (on your computer)</i>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s"]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}
// Item 82 F46 (hand test 4 Dec, by 13:29): a reply's table ("| File | Model | Lines |", "|---|---|---|")
// showed as its raw lines, pipes and dashes. A header row, a dash row with as many cells, then the
// rows that follow are drawn as a table that scrolls sideways inside the reply. "\|" is a pipe.
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const cells = (ln) => ln.replace(/\\\|/g, '\u0002').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim().replace(/\u0002/g, '|'));
function table(lines, i) {
  const sep = lines[i + 1] || '';
  if (!lines[i].includes('|') || !sep.includes('|') || !TABLE_SEP.test(sep)) return null;
  const head = cells(lines[i]);
  const align = cells(sep).map((c) => (/^:-+:$/.test(c) ? ' class="al-c"' : /-:$/.test(c) ? ' class="al-r"' : ''));
  if (head.length !== align.length) return null;
  const row = (tag, cs) => `<tr>${align.map((a, k) => `<${tag}${a}>${inline(cs[k] || '')}</${tag}>`).join('')}</tr>`;
  let html = `<div class="md-table"><table><thead>${row('th', head)}</thead><tbody>`;
  let j = i + 2;
  for (; j < lines.length && lines[j].includes('|') && lines[j].trim(); j++) html += row('td', cells(lines[j]));
  return { html: `${html}</tbody></table></div>`, next: j };
}
function blocks(text) {
  let out = ''; let list = null;
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  const lines = esc(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    let m;
    const t = table(lines, i);
    if (t) { close(); out += t.html; i = t.next - 1; continue; }
    if ((m = /^\s*(#{1,4})\s+(.+)$/.exec(ln))) { close(); const h = Math.min(6, m[1].length + 2); out += `<h${h}>${inline(m[2])}</h${h}>`; continue; }
    // Item 100 (4 Dec 23:47): "- [x] Mould waxed" read as "[x] Mould waxed" with a dot; a task item gets a box, no dot.
    if ((m = /^\s*[-*•]\s+(.+)$/.exec(ln))) {
      if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; }
      const task = /^\[([ xX])\]\s+(.*)$/.exec(m[1]);
      out += task ? `<li class="task"><input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'} aria-label="${task[1] === ' ' ? 'Not done' : 'Done'}"> ${inline(task[2])}</li>` : `<li>${inline(m[1])}</li>`;
      continue;
    }
    if ((m = /^\s*\d+[.)]\s+(.+)$/.exec(ln))) { if (list !== 'ol') { close(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; continue; }
    close();
    if (ln.trim()) out += `<p>${inline(ln)}</p>`;
  }
  close();
  return out;
}
// Maths in replies (3 Dec: the phone showed "$7 \times 9$" as typed). The desktop draws it with
// KaTeX; the phone turns TeX into plain symbols (×, ·, ≤, √, π, x², a/b), found by the desktop's
// own rule (src/utils/mathRender.js): $$…$$, \[…\], \(…\), and $…$ only when it reads as maths,
// so "$2 a month or $22 once" stays money. Code is never touched.
const TEX = { times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', propto: '∝', infty: '∞', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', iff: '⇔', implies: '⇒', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', forall: '∀', exists: '∃', neg: '¬', lnot: '¬', land: '∧', lor: '∨', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇', ldots: '…', cdots: '⋯', dots: '…', mid: '∣', circ: '∘', angle: '∠', perp: '⊥', parallel: '∥', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', blacksquare: '∎', qed: '∎', square: '□', Box: '□', checkmark: '✓', star: '⋆', ast: '∗', bullet: '•', ell: 'ℓ', hbar: 'ℏ', emptyset: '∅', varnothing: '∅', setminus: '∖', oplus: '⊕', otimes: '⊗', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', vee: '∨', wedge: '∧', top: '⊤', bot: '⊥', uparrow: '↑', downarrow: '↓', mapsto: '↦', gets: '←', longrightarrow: '⟶', Longrightarrow: '⟹', Longleftrightarrow: '⟺', cong: '≅', simeq: '≃', ll: '≪', gg: '≫', prime: '′', quad: ' ', qquad: ' ', ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ', '{': '{', '}': '}', '%': '%', '$': '$' };
const SUPS = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', k: 'ᵏ', x: 'ˣ' };
const SUBS = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', n: 'ₙ', m: 'ₘ', x: 'ₓ' };
const tight = (x) => (x.length > 1 && /[^\w.]/.test(x) ? `(${x})` : x);
const script = (x, map, mark) => ([...x].every((ch) => map[ch]) ? [...x].map((ch) => map[ch]).join('') : `${mark}${tight(x)}`);
export function texToText(t) {
  let s = String(t);
  // Aligned blocks: one line per \\, the & alignment marks dropped.
  s = s.replace(/\\(?:begin|end)\{[^}]*\}/g, '').replace(/\\\\/g, '\n').replace(/&/g, '');
  s = s.replace(/\\(?:text|mathrm|mathit|textbf|mathbf|operatorname|textit)\{([^{}]*)\}/g, '$1');
  s = s.replace(/\\mathbb\{([A-Z])\}/g, (_, c) => ({ N: 'ℕ', Z: 'ℤ', Q: 'ℚ', R: 'ℝ', C: 'ℂ' }[c] || c));
  for (let k = 0; k < 3; k++) s = s.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a, b) => `${tight(a)}/${tight(b)}`);
  s = s.replace(/\\sqrt\{([^{}]*)\}/g, (_, a) => `√${tight(a)}`);
  s = s.replace(/\\pmod\{([^{}]*)\}/g, ' (mod $1)').replace(/\\bmod\b/g, ' mod ');
  s = s.replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, '');
  s = s.replace(/\\([A-Za-z]+|[,;:! {}%$])/g, (m, name) => (Object.prototype.hasOwnProperty.call(TEX, name) ? TEX[name] : name));
  s = s.replace(/\^\{([^{}]*)\}|\^([^\s{}])/g, (_, a, b) => script(a != null ? a : b, SUPS, '^'));
  s = s.replace(/_\{([^{}]*)\}|_([^\s{}])/g, (_, a, b) => script(a != null ? a : b, SUBS, '_'));
  return s.replace(/[{}]/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n\s*/g, '\n').trim();
}
function looksMath(t) {
  if (/^\s|\s$/.test(t)) return false;
  if (/^\d+(?:[.,]\d+)?$/.test(t)) return true;
  if (/^[\d.,\s]+$/.test(t)) return false;
  return /[\\^_{}=+\-*/<>|a-zA-Z]/.test(t);
}
function protectMath(src, slots) {
  const put = (tex, display) => { slots.push({ tex, display }); return (display ? '\n\n' : '') + `\u0001${slots.length - 1}\u0001` + (display ? '\n\n' : ''); };
  return String(src).split(/(`[^`\n]*`)/g).map((p, i) => (i % 2 ? p : p
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => put(t, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => put(t, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => put(t, false))
    .replace(/(^|[^\\$\w])\$([^$\n]+?)\$(?![\w$])/g, (m, pre, t) => (looksMath(t) ? pre + put(t, false) : m)))).join('');
}
export function md(text) {
  const parts = String(text || '').split(/```[\w-]*\n?/);
  return parts.map((p, i) => {
    if (i % 2) return `<pre><code>${esc(p.replace(/\n$/, ''))}</code></pre>`;
    const slots = [];
    const html = blocks(protectMath(p, slots));
    if (!slots.length) return html;
    const draw = (n) => { const m = slots[Number(n)]; return m ? `<span class="math">${esc(texToText(m.tex)).replace(/\n/g, '<br>')}</span>` : ''; };
    return html.replace(/<p>\u0001(\d+)\u0001<\/p>/g, (_, n) => `<div class="math-block">${draw(n)}</div>`).replace(/\u0001(\d+)\u0001/g, (_, n) => draw(n));
  }).join('');
}
const ago = (ts) => { if (!ts) return ''; const s = Math.max(0, (Date.now() - ts) / 1000); return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 86400)} d`; };

function show(view) {
  // Each screen keeps its own place: coming back from a chat (scrolled to its end) used to leave
  // the chat list scrolled far down, so a tap meant for "Settings" opened a chat.
  const m = $('main');
  if (state.view && state.view !== view) (state.scrollPos || (state.scrollPos = {}))[state.view] = m.scrollTop;
  const changed = state.view !== view;
  state.view = view; if (view !== 'chat') state.drawn = null;
  $('unpaired').hidden = view !== 'unpaired';
  $('chats').hidden = view !== 'chats';
  $('chat').hidden = view !== 'chat';
  $('settings').hidden = view !== 'settings';
  $('composer').hidden = view !== 'chat';
  $('back').hidden = view !== 'chat' && view !== 'settings';
  if (view !== 'chat') $('title').textContent = view === 'settings' ? 'Settings' : 'Akron';
  if (changed && view === 'chats') m.scrollTop = (state.scrollPos && state.scrollPos.chats) || 0; // after the panels switch
  if (view === 'chat') requestAnimationFrame(() => fitPlaceholder());
}

async function loadChats() {
  show('chats');
  try {
    state.chats = await request('list') || [];
    drawChats();
  } catch (e) { toast(e.message); }
}
/** The chat list from what the page already has (no request: also used when the computer has just gone). */
function drawChats() {
  const ul = $('chatList');
  ul.innerHTML = '';
  if (!state.chats.length) { ul.innerHTML = '<li class="muted">No chats yet. Start one here or on your computer.</li>'; return; }
  for (const c of state.chats) {
    const li = document.createElement('li');
    const asks = [...state.perms.values(), ...state.asks.values()].some((p) => p.convId === c.id);
    li.innerHTML = `<button type="button"><span class="t">${esc(c.title)}</span><span class="m">${c.running && !turnsOver.has(c.id) ? '<span class="badge">working</span>' : ''}${asks ? '<span class="badge ask">needs you</span>' : ''}${esc(ago(c.updatedAt))} · ${c.messages} messages</span></button>`;
    li.firstChild.onclick = () => openChat(c.id);
    ul.appendChild(li);
  }
}

function renderMsg(m) {
  const d = document.createElement('div');
  d.className = 'msg ' + (m.role === 'user' ? 'user' : 'assistant');
  if (m.role === 'user') d.dataset.text = String(m.text || '').trim();
  d.innerHTML = md(m.text);
  for (const f of m.files || []) { const p = document.createElement('div'); p.className = 'muted'; p.textContent = `${/\.(?:png|jpe?g|gif|webp|heic|svg|bmp)$/i.test(f) ? 'Picture' : 'File'}: ${f} (on your computer)`; d.appendChild(p); }
  if (m.cut) { const p = document.createElement('div'); p.className = 'muted'; p.textContent = '… The whole message is on your computer.'; d.appendChild(p); }
  if (m.role !== 'user' && m.stopped && !m.model) { const p = document.createElement('div'); p.className = 'muted'; p.textContent = 'stopped by you'; d.appendChild(p); }
  if (m.role !== 'user' && m.model) { // who answered, with its logo (as under a reply on the desktop)
    const f = document.createElement('div'); f.className = 'msg-foot';
    f.appendChild(brandMark(m.brand));
    const t = document.createElement('span'); t.textContent = (m.ms ? `${m.model} · ${m.ms < 60000 ? Math.max(1, Math.round(m.ms / 1000)) + ' s' : Math.round(m.ms / 60000) + ' min'}` : m.model) + (m.stopped ? ' · stopped by you' : ''); // item 82 F43
    f.appendChild(t); d.appendChild(f);
  }
  return d;
}

// Item 82 F49 (hand test 4 Dec, 15:46): when a turn ended, the page asked the computer for the chat at
// once and drew what came back. The computer adds the answer to the chat a moment after its "done", and
// after a turn with a helper and an Allow card it had not yet: the answer the page had shown live went
// away and the chat ended at the question. A copy taken right after a turn now counts only when it has
// the answer; until then the page keeps what it showed and asks again, a few times.
export const ANSWER_WAITS = [300, 700, 1500, 3000];
// The chats whose turn is over, as the computer said. It says "done" a moment before it has put the turn away: its copy (and its
// list) still reads "running" then, without the question and the answer. Drawn, that stood at "Akron is working…" for good.
const turnsOver = new Set();
function noteTurn(e) { if (e.ev === 'done' || e.ev === 'error') turnsOver.add(e.convId); else if (e.ev === 'user' || e.ev === 'delta' || e.ev === 'tool') turnsOver.delete(e.convId); }
/** Whether the computer's copy of a chat has the end of its last turn (the newest message is not the question). */
export function answerKept(c) {
  if (!c || c.running) return true; // a turn running again: draw it as it is
  const list = Array.isArray(c.messages) ? c.messages : [];
  return !list.length || list[list.length - 1].role !== 'user';
}

async function openChat(convId, { afterTurn = 0 } = {}) {
  // The person moved on, or a new turn started here (its live words must stay): stop asking.
  const movedOn = () => state.view !== 'chat' || state.convId !== convId || Boolean(state.live) || !$('stopBtn').hidden;
  if (afterTurn > 1 && movedOn()) return;
  if (afterTurn <= 1) { state.convId = convId; state.settings = null; showSetting(null); show('chat'); }
  try {
    const c = await request('open', { convId });
    if (c && c.error) throw new Error(c.error);
    // Another chat (or the list) was opened while this one was on its way: it must not be drawn over it.
    if (state.view !== 'chat' || state.convId !== convId) return;
    if (afterTurn && movedOn()) return;
    const early = Boolean(c.running) && turnsOver.has(convId); // the finished turn is not put away yet: asked again until it is, less and less often
    if (early || (afterTurn && afterTurn <= ANSWER_WAITS.length && !answerKept(c))) {
      const k = Math.max(1, afterTurn); setTimeout(() => openChat(convId, { afterTurn: k + 1 }), ANSWER_WAITS[k - 1] || Math.min(30000, 3000 * 2 ** (k - ANSWER_WAITS.length)));
      if (afterTurn) return;
    }
    $('title').textContent = c.title;
    const box = $('msgs');
    const stay = state.drawn === convId && state.atEnd === false ? $('main').scrollTop : null; // the same chat drawn again under a reader
    state.drawn = convId;
    box.innerHTML = '';
    // Hunt 43: a chat too big for one relay frame comes without its oldest messages (or with long ones cut).
    if (c.truncated) { const n = document.createElement('div'); n.className = 'muted cut-note'; n.textContent = 'Older messages are on your computer (this chat is too long to show in full here).'; box.appendChild(n); }
    else if (c.older) { const n = document.createElement('div'); n.className = 'muted cut-note'; n.textContent = `${c.older} older message${c.older === 1 ? ' is' : 's are'} on your computer.`; box.appendChild(n); }
    for (const m of c.messages) {
      for (const tl of (m.tools || []).filter((x) => !OWN_LIST.test(x.name || ''))) box.appendChild(toolRow(tl.name, tl.arg, '', tl.failed, tl.declined));
      if (m.text || (m.files || []).length || m.stopped) box.appendChild(renderMsg(m));
    }
    // An order of this phone that waits for its turn is not in the copy yet: it is drawn when its turn begins.
    if (state.ownSend) { const last = c.messages.filter((m) => m.role === 'user').pop(); state.ownSend.drawn = Boolean(last) && sameUserText(last.text, state.ownSend.text); }
    state.live = null;
    setRunning(Boolean(c.running) && !early);
    refreshSetLabel();
    for (const p of state.perms.values()) if (p.convId === convId) showPerm(p);
    for (const q of state.asks.values()) if (q.convId === convId) showAsk(q);
    if (stay === null) scrollDown(); else { $('main').scrollTop = stay; state.atEnd = false; }
  } catch (e) { if (state.convId === convId) toast(e.message); return; }
  if (!afterTurn) syncPending(convId); // hunt 46: and any the computer still waits on that this page never heard of
}

// Hunt 46: approvals and questions asked while no phone was connected never reached this page (the computer drops
// live events with nobody there), and onHostGone drops the cards. The computer is asked what still waits, on
// connect and on opening a chat; cards are matched by id, and ones it no longer has go.
/** Merges a 'pending' answer into the maps; returns what was added and which ids went (in scope only). */
// Hunt 47: `known` is what the page had when it sent the 'pending' request ({ perms, asks }: Sets of ids). A card
// that a live event added while the request was on its way is not in it and is never dropped as gone.
export function mergePending(perms, asks, r, convId = null, known = null) {
  const inScope = (x) => !convId || (x && x.convId === convId);
  const knewP = (id) => !known || !known.perms || known.perms.has(id);
  const knewQ = (id) => !known || !known.asks || known.asks.has(id);
  const added = []; const gone = [];
  const seenP = new Set(); const seenQ = new Set();
  for (const p of (r && Array.isArray(r.permissions) ? r.permissions : [])) {
    if (!p || typeof p.permId !== 'string' || !p.permId || !inScope(p)) continue;
    seenP.add(p.permId);
    if (perms.has(p.permId)) continue;
    const e = { ev: 'permission', convId: p.convId || null, permId: p.permId, tool: String(p.tool || ''), summary: String(p.summary || '') };
    perms.set(p.permId, e); added.push(e);
  }
  for (const q of (r && Array.isArray(r.questions) ? r.questions : [])) {
    if (!q || typeof q.qId !== 'string' || !q.qId || !inScope(q)) continue;
    seenQ.add(q.qId);
    if (asks.has(q.qId)) continue;
    const e = { ev: 'question', convId: q.convId || null, qId: q.qId, questions: Array.isArray(q.questions) ? q.questions : [] };
    asks.set(q.qId, e); added.push(e);
  }
  for (const [id, p] of perms) if (inScope(p) && !seenP.has(id) && knewP(id)) gone.push({ ev: 'permission', id });
  for (const [id, q] of asks) if (inScope(q) && !seenQ.has(id) && knewQ(id)) gone.push({ ev: 'question', id });
  return { added, gone };
}
async function syncPending(convId = null) {
  let r;
  const known = { perms: new Set(state.perms.keys()), asks: new Set(state.asks.keys()), at: Date.now() }; // hunt 47: as the request leaves
  try { r = await request('pending', convId ? { convId } : {}); } catch (_) { return; } // an older computer, or offline
  if (!r || (!Array.isArray(r.permissions) && !Array.isArray(r.questions))) return;
  const { added, gone } = mergePending(state.perms, state.asks, r, convId, known);
  for (const g of gone) { if (g.ev === 'permission') dropPerm(g.id); else dropAsk(g.id); }
  for (const e of added) {
    if (state.view !== 'chat' || e.convId !== state.convId) continue;
    if (e.ev === 'permission') showPerm(e); else showAsk(e);
  }
  if ((added.length || gone.length) && state.view === 'chats') drawChats();
}

function setRunning(on) {
  $('composer').classList.toggle('running', Boolean(on)); // the settings button drops its words so the message box keeps room
  $('stopBtn').hidden = !on;
  let w = document.querySelector('.working');
  if (on && !w) { w = document.createElement('div'); w.className = 'working'; w.textContent = 'Akron is working…'; $('msgs').appendChild(w); }
  if (!on && w) w.remove();
}
function scrollDown() { const m = $('main'); m.scrollTop = m.scrollHeight; state.atEnd = true; }
// A growing answer takes the page along only for somebody who is at its end: who scrolled up to read stays there.
$('main').addEventListener('scroll', () => { const m = $('main'); state.atEnd = m.scrollHeight - m.scrollTop - m.clientHeight < 80; }, { passive: true });
function follow() { if (state.atEnd !== false) scrollDown(); }
// An iPhone, and a phone's browser, lay the keyboard over the page and push the page up so that the box is seen: the chat's
// name, the connection and the menu were gone while typing. So the page ends where the keyboard starts (--above and --below in
// remote.css: what is out of sight at the top and at the bottom). The Android app's page gets smaller by itself: both are 0 there.
function fitKeyboard() {
  const v = window.visualViewport; const root = document.documentElement; const body = document.body;
  if (v) {
    const hidden = Math.round(root.clientHeight - v.height * v.scale); const open = hidden > 2; const was = body.classList.contains('keyboard');
    if (was || open) { if (v.offsetTop > 0 || (was && !open)) window.scrollTo(0, 0); }
    const above = open && v.scale < 1.01 ? Math.min(hidden, Math.max(0, Math.round(v.offsetTop))) : 0;
    root.style.setProperty('--above', `${above}px`); root.style.setProperty('--below', `${open ? hidden - above : 0}px`); body.classList.toggle('keyboard', open);
  }
  if (state.view === 'chat') follow();
}
if (window.visualViewport) for (const k of ['resize', 'scroll']) window.visualViewport.addEventListener(k, fitKeyboard);
window.addEventListener('resize', fitKeyboard);

function liveBubble() {
  if (!state.live) {
    state.live = { el: renderMsg({ role: 'assistant', text: '' }), text: '' };
    const w = document.querySelector('.working');
    $('msgs').insertBefore(state.live.el, w || null);
  }
  return state.live;
}

// A declined or failed call says so, as on the computer: "Not written …", "Not edited …", or
// "✗ Bash failed …" (item 82 F41: a Write declined on the phone read "Write …" like a done one).
const NOT_DONE = { Write: 'Not written', Edit: 'Not edited', MultiEdit: 'Not edited', StrReplace: 'Not edited', NotebookEdit: 'Not edited', Create: 'Not created', write_to_file: 'Not written', replace_file_content: 'Not edited' };
// A declined call never ran (item 82 F42): "✗ Not run date > …", not "Bash failed".
const NOT_RUN = { Bash: 'Not run', run_command: 'Not run', run_terminal_cmd: 'Not run', exec_command: 'Not run', shell: 'Not run', Read: 'Not read', ReadFile: 'Not read', view_file: 'Not read', AskUserQuestion: 'Skipped' };
// Item 95: a question reads as on the computer, "Asked Which …?" / "✗ Skipped Which …?".
const DONE_NAME = { AskUserQuestion: 'Asked' };
// F4 (20:32): a question closed by a stop read "AskUserQuestion failed".
const NOT_ANSWERED = { AskUserQuestion: 'Not answered' };
function toolLabel(name, failed, declined) {
  if (!failed) return `<b>${esc(DONE_NAME[name] || name)}</b>`;
  const word = NOT_DONE[name] || (declined && (NOT_RUN[name] || `${esc(name)} declined`)) || NOT_ANSWERED[name] || `${esc(name)} failed`;
  return `<span class="x" aria-hidden="true">✗</span> <b>${word}</b>`;
}
// A call of the agent's own list has no row: while the turn runs the list stands as the plan under it (livePlan).
// The names are those of isListCall in src/utils/toolResultText.js; test/natural-output.test.js keeps the two in step.
const OWN_LIST = /^(?:mcp__akron__)?(?:todowrite|todo_write|todoread|todo_read|todo|updatetodos|update_plan|updateplan|task_boundary|taskcreate|taskupdate|tasklist|taskget|settodolist|todolist|write_todos|update_todo)$/i;
function toolRow(name, arg, id, failed, declined) {
  const t = document.createElement('div');
  t.className = 'tool' + (failed ? ' failed' : '');
  if (id) t.dataset.call = id;
  t.dataset.name = name;
  t.dataset.arg = arg || '';
  if (declined) t.dataset.declined = '1';
  t.innerHTML = `${toolLabel(name, failed, declined)} ${esc(arg || '')}`;
  return t;
}
function failTool(id, declined) {
  const row = id ? [...document.querySelectorAll('#msgs .tool')].find((t) => t.dataset.call === id) : null;
  if (!row || row.classList.contains('failed')) return;
  row.classList.add('failed');
  if (declined) row.dataset.declined = '1';
  row.innerHTML = `${toolLabel(row.dataset.name || '', true, declined)} ${esc(row.dataset.arg || '')}`;
}

// A model announces a call twice, first without its argument (hand test of item 82, 4 Dec 06:07:
// a bare "Bash" row stood above "Bash date > …"): the second announcement fills the first row in.
/** The plan of the running turn (owner, 25 Dec 2026: as in the Claude app; no "2/2"): [[state, text]] from the computer. */
export function livePlan(plan) {
  if (!Array.isArray(plan)) return;
  let ol = document.querySelector('#msgs .plan');
  if (plan.length < 2) { if (ol) ol.remove(); return; }
  if (!ol) { ol = document.createElement('ol'); ol.className = 'plan'; ol.setAttribute('aria-label', 'Plan'); }
  ol.innerHTML = plan.map(([s, t]) => `<li class="${['done', 'now', 'left'].includes(s) ? s : 'open'}"><i aria-hidden="true">${s === 'done' ? '✓' : ''}</i><span>${esc(t)}</span></li>`).join('');
  $('msgs').insertBefore(ol, document.querySelector('.working') || null);
}
function liveTool(e) {
  if (OWN_LIST.test(e.name || '')) { livePlan(e.plan); return; }
  const same = e.id ? [...document.querySelectorAll('#msgs .tool')].find((t) => t.dataset.call === e.id) : null;
  if (same) { if (e.arg) { same.dataset.arg = e.arg; same.innerHTML = `${toolLabel(e.name, same.classList.contains('failed'), same.dataset.declined === '1')} ${esc(e.arg)}`; } return; }
  const w = document.querySelector('.working');
  $('msgs').insertBefore(toolRow(e.name, e.arg, e.id), w || null);
}

// Hunt 43: the computer's answer when it no longer knows a card's id (answered there, timed out, its run ended or
// Akron restarted): the card goes instead of staying with buttons that can only fail.
export const GONE_RE = /not found|already|no longer|unknown (?:permission|question|id)|expired/i;
function showPerm(p) {
  if (document.getElementById('perm-' + p.permId)) return;
  const d = document.createElement('div');
  d.className = 'perm'; d.id = 'perm-' + p.permId;
  d.innerHTML = `<div class="q">Allow ${esc(p.tool || 'this action')}?</div><div class="s">${esc(p.summary || '')}</div><div class="row"><button type="button" class="deny">Deny</button><button type="button" class="allow">Allow once</button></div>`;
  const answer = async (allow) => {
    d.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { await request('permission', { permId: p.permId, allow }); state.perms.delete(p.permId); d.remove(); toast(allow ? 'Allowed' : 'Denied'); }
    catch (e) {
      if (GONE_RE.test(e.message || '')) { dropPerm(p.permId); toast('Already answered on the computer'); return; }
      toast(e.message); d.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  };
  d.querySelector('.deny').onclick = () => answer(false);
  d.querySelector('.allow').onclick = () => answer(true);
  $('msgs').appendChild(d);
  scrollDown();
}

// Item 95: a question the agent asks (Claude Code's AskUserQuestion, Akron's own ask): its options to tap,
// an answer to type, or Skip. One question with one pick is sent on the tap; otherwise Send.
// Item 95 F11 (hand test 4 Dec 22:36): on a multi-select, typed text replaced the ticks: Carbon ticked plus
// "and some flax for the inner ply" reached Claude Code as the typed words alone. Ticks and typed text both go.
function askAnswer(multi, pick, typed) {
  if (multi) { const all = [...(pick || []), ...(typed ? [typed] : [])]; return all.length ? all : null; }
  return typed || pick || null;
}
function showAsk(a) {
  if (document.getElementById('ask-' + a.qId)) return;
  const qs = (a.questions || []).slice(0, 4);
  if (!qs.length) return;
  const d = document.createElement('div');
  d.className = 'perm ask'; d.id = 'ask-' + a.qId;
  const picks = {};
  const one = qs.length === 1 && !qs[0].multiSelect;
  d.innerHTML = qs.map((q, i) => `<div class="qa" data-i="${i}"><div class="q">${esc(q.question || 'Your answer?')}</div>`
    + `<div class="opts">${(q.options || []).map((o, k) => `<button type="button" class="opt" data-k="${k}">${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ''}</button>`).join('')}</div>`
    + `<input class="other" type="text" maxlength="400" placeholder="Or type an answer" aria-label="Or type an answer"></div>`).join('')
    + `<div class="row"><button type="button" class="deny">Skip</button>${one ? '' : '<button type="button" class="allow">Send</button>'}${one ? '<button type="button" class="allow send-typed" hidden>Send</button>' : ''}</div>`;
  const answers = () => {
    const out = {};
    qs.forEach((q, i) => {
      const typed = d.querySelector(`.qa[data-i="${i}"] .other`).value.trim();
      const got = askAnswer(q.multiSelect, picks[i], typed);
      if (got) out[q.id || 'q' + i] = got;
    });
    return out;
  };
  const send = async (payload) => {
    d.querySelectorAll('button, input').forEach((b) => { b.disabled = true; });
    try { await request('question', { qId: a.qId, ...payload }); dropAsk(a.qId); toast(payload.skipped ? 'Skipped' : 'Answer sent'); }
    catch (e) {
      if (GONE_RE.test(e.message || '')) { dropAsk(a.qId); toast('Already answered on the computer'); return; }
      toast(e.message); d.querySelectorAll('button, input').forEach((b) => { b.disabled = false; });
    }
  };
  qs.forEach((q, i) => {
    const box = d.querySelector(`.qa[data-i="${i}"]`);
    box.querySelectorAll('.opt').forEach((b) => {
      b.onclick = () => {
        const label = (q.options[Number(b.dataset.k)] || {}).label || '';
        if (q.multiSelect) {
          const cur = new Set(picks[i] || []);
          if (cur.has(label)) cur.delete(label); else cur.add(label);
          picks[i] = [...cur]; b.classList.toggle('on', cur.has(label));
          return;
        }
        picks[i] = label;
        box.querySelectorAll('.opt').forEach((x) => x.classList.toggle('on', x === b));
        if (one) send({ answers: { [q.id || 'q0']: label } });
      };
    });
    if (one) box.querySelector('.other').oninput = (ev) => { d.querySelector('.send-typed').hidden = !ev.target.value.trim(); };
  });
  if (NATIVE && NATIVE.addMic) d.querySelectorAll('.other').forEach((box) => NATIVE.addMic(box));
  d.querySelector('.deny').onclick = () => send({ skipped: true });
  const sendBtn = d.querySelector('.allow');
  if (sendBtn) sendBtn.onclick = () => {
    const ans = answers();
    if (Object.keys(ans).length < qs.length) { toast('Answer each question, or Skip'); return; }
    send({ answers: ans });
  };
  $('msgs').appendChild(d);
  scrollDown();
}
function dropAsk(qId) {
  state.asks.delete(qId);
  const d = document.getElementById('ask-' + qId);
  if (d) d.remove();
}

// A question the computer no longer waits for (answered there or on another phone, timed out,
// or its turn ended) leaves this page too: its Allow button would answer nothing.
function dropPerm(permId) {
  state.perms.delete(permId);
  const d = document.getElementById('perm-' + permId);
  if (d) d.remove();
}

function onEvent(e) {
  const here = state.view === 'chat' && e.convId === state.convId;
  // Item 95 F6 (hand test 4 Dec 20:50): on the chat list a question only raised a toast, "in a chat"; the
  // list was not drawn again, so no "needs you" (or "working") showed. The list now follows those events.
  const relist = () => { if (state.view === 'chats') loadChats(); };
  if (e.ev === 'permissionCleared') { dropPerm(e.permId); relist(); return; }
  if (e.ev === 'questionCleared') { dropAsk(e.qId); relist(); return; }
  if (e.ev === 'done') for (const p of [...state.perms.values()]) if (p.convId === e.convId) dropPerm(p.permId);
  if (e.ev === 'done') for (const q of [...state.asks.values()]) if (q.convId === e.convId) dropAsk(q.qId);
  if (e.ev === 'question') {
    state.asks.set(e.qId, e);
    if (here) showAsk(e); else { toast(`Akron has a question for you in ${chatName(e.convId)}`); relist(); }
    if (navigator.vibrate) navigator.vibrate(120);
    localNotify('Akron needs your answer', 'Open Akron Remote to answer.', { convId: e.convId }); // hunt 46: nothing from the chat on the lock screen
    return;
  }
  if (e.ev === 'permission') {
    state.perms.set(e.permId, e);
    if (here) showPerm(e); else { toast(`Akron needs your answer in ${chatName(e.convId)}`); relist(); }
    if (navigator.vibrate) navigator.vibrate(120);
    localNotify('Akron needs your answer', 'Open Akron Remote to answer.', { convId: e.convId });
    return;
  }
  if (e.ev === 'done' && e.failed) localNotify('Akron stopped', 'A task ended with an error', { convId: e.convId });
  else if (e.ev === 'done') localNotify('Akron finished', 'A task finished', { convId: e.convId });
  if (!here) { if (e.ev === 'done' || e.ev === 'user') relist(); return; }
  // A turn started: the message that started it (hand test of item 82, 4 Dec 06:52: one typed on the
  // computer showed here only when its answer had ended). The phone's own message is drawn by the phone.
  if (e.ev === 'user') {
    const text = String(e.text || '').trim();
    // Hunt 46: the computer sends at most USER_TEXT_MAX characters of it, so both sides are compared at that cut.
    const own = state.ownSend && sameUserText(state.ownSend.text, text) && Date.now() - state.ownSend.at < 60000 ? state.ownSend : null;
    const users = document.querySelectorAll('#msgs .msg.user');
    const lastMsg = [...document.querySelectorAll('#msgs .msg')].pop();
    const shown = lastMsg && lastMsg.classList.contains('user') && users.length && sameUserText(users[users.length - 1].dataset.text, text);
    if (own) state.ownSend = null;
    if (text && (own ? !own.drawn : !shown)) { // one's own, too, when the turn began before the computer's yes to it was here
      state.live = null; if (own) own.drawn = true;
      $('msgs').insertBefore(renderMsg({ role: 'user', text: own ? own.text : text }), document.querySelector('.working'));
    }
    setRunning(true); scrollDown();
    return;
  }
  if (e.ev === 'delta') { const b = liveBubble(); b.text += e.text; b.el.innerHTML = md(b.text); setRunning(true); follow(); }
  else if (e.ev === 'tool') { liveTool(e); setRunning(true); follow(); }
  else if (e.ev === 'toolFailed') failTool(e.id, e.declined);
  else if (e.ev === 'done') { setRunning(false); state.live = null; openChat(state.convId, { afterTurn: 1 }); }
  // An error is the end of a turn. The computer said no "done" after it, so "Akron is working…" and Stop stayed for good.
  else if (e.ev === 'error') { toast(e.message); setRunning(false); state.live = null; openChat(state.convId, { afterTurn: 1 }); }
}

/** The phone link (electron/phone-link.js) cuts a turn's message to 4000 characters; compare both at the cut. */
const USER_TEXT_MAX = 4000;
function sameUserText(a, b) {
  const cut = (s) => String(s == null ? '' : s).replace(/^\s+/, '').slice(0, USER_TEXT_MAX - 100).trimEnd();
  return cut(a) === cut(b);
}

let toastTimer = null;
// The chat's title for a toast ("Akron has a question for you in “Fix the build”"), else "a chat".
function chatName(id) {
  const t = String((state.chats.find((c) => c.id === id) || {}).title || '').replace(/\s+/g, ' ').trim();
  return t ? `“${t.length > 40 ? t.slice(0, 39) + '…' : t}”` : 'a chat';
}
function toast(text) {
  const t = $('toast'); t.textContent = text === 'not connected' ? 'You are not connected right now. Nothing was sent. Try again in a moment.' : text; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

// ---------- chat settings and new chat (item 9b) ----------
// The composer's controls from the phone: mode (Auto, Orchestrator, one model), Swarm,
// permission mode, effort; and a new chat in a chosen project folder. The computer checks
// every change; Full access and keys stay on the computer.
const PERM_LABEL = { ask: 'Ask first', auto: 'Auto', acceptEdits: 'Edits only', plan: 'Plan' };
const EFFORT_LABEL = { auto: 'Auto', low: 'Low', medium: 'Medium', high: 'High' };
const short = (m) => String(m || '').replace(/^claude-/, '').replace(/-(\d)-(\d)$/, ' $1.$2');
// Item 82 F47 (hand test 4 Dec, by 13:29): until a chat's settings arrive the button said "Auto" (or the
// last chat's model) although this chat answers with one model; it now shows only its icon.
function labelFor(st) {
  if (!st) return '';
  const m = st.mode === 'auto' ? 'Auto' : st.mode === 'orchestrator' ? 'Orchestrator' : short(st.model) || 'Model';
  return st.swarm ? `${m} · Swarm` : m;
}
// The composer's button: the mode or model's name, and the model's logo when one model answers.
function showSetting(st) {
  $('setLabel').textContent = labelFor(st);
  const mark = $('setMark');
  if (st && st.mode === 'single' && st.brand) mark.replaceChildren(brandMark(st.brand));
  else mark.innerHTML = icon('sliders');
  fitPlaceholder();
}
// The message box's hint is one line: the longest wording that fits its width (the settings
// button grows with a model's name, and the iPhone's text is larger).
function fitPlaceholder() {
  const t = $('input'); if (!t) return;
  const cs = getComputedStyle(t);
  const room = t.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
  if (!(room > 0)) return;
  const c = fitPlaceholder.c || (fitPlaceholder.c = document.createElement('canvas').getContext('2d'));
  c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  t.placeholder = ['Message Akron…', 'Message…', ''].find((w) => c.measureText(w).width <= room - 2) || '';
}
window.addEventListener('resize', () => fitPlaceholder());
async function refreshSetLabel() {
  const id = state.convId;
  try { const st = await request('state', { convId: id }); if (state.convId === id) { state.settings = st; showSetting(st); } } catch (_) {}
}
function openSheet(title, build, kind = '') {
  $('sheet').dataset.kind = kind;
  $('sheetTitle').textContent = title;
  const body = $('sheetBody'); body.innerHTML = '';
  build(body);
  $('sheet').hidden = false; $('sheetBack').hidden = false;
}
function closeSheet() { $('sheet').hidden = true; $('sheetBack').hidden = true; }
// The computer's folders with its home folder as ~, as the computer itself shows them.
function homeShort(p) {
  return String(p || '').replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');
}
function section(body, label) {
  const sec = document.createElement('div'); sec.className = 'sheet-sec';
  const l = document.createElement('div'); l.className = 'lbl'; l.textContent = label; sec.appendChild(l);
  body.appendChild(sec); return sec;
}
function segment(sec, choices, current, onPick) {
  const row = document.createElement('div'); row.className = 'seg'; row.setAttribute('role', 'group');
  for (const [value, text] of choices) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    if (value === current) { b.className = 'on'; b.setAttribute('aria-pressed', 'true'); } else b.setAttribute('aria-pressed', 'false');
    b.onclick = () => onPick(value, b);
    row.appendChild(b);
  }
  sec.appendChild(row); return row;
}
// A change shows on the phone at once (the computer takes a second or two to answer through
// the relay); the computer's own view replaces it when it arrives, and a refusal puts it back.
async function setOne(field, value, patch) {
  const before = state.settings;
  if (patch && before) { state.settings = { ...before, ...patch }; showSetting(state.settings); redrawSettings(); }
  try { await choosing(request('set', { convId: state.convId, field, value })); }
  catch (e) {
    toast(e.message);
    if (patch && before) { state.settings = before; showSetting(before); redrawSettings(); }
    return false;
  }
  confirmSettings();
  return true;
}
// A message sent right after a choice waits for it (the composer's onsubmit): the model shown is the one that answers.
function choosing(asked) {
  const all = Promise.all([state.choosing, asked]); const over = () => { if (state.choosing === all) state.choosing = null; };
  state.choosing = all; all.then(over, over); return asked;
}
// The composer applies a mode or model a moment after it answers, and some changes bring
// others with them (Orchestrator turns Swarm off, as at the computer): ask twice.
let confirmTimers = [];
function confirmSettings() {
  confirmTimers.forEach(clearTimeout);
  const convId = state.convId;
  confirmTimers = [700, 2500].map((ms) => setTimeout(async () => {
    try {
      const st = await request('state', { convId });
      if (state.convId !== convId) return; // another chat is open now: these are not its settings
      state.settings = st; showSetting(st); redrawSettings();
    } catch (_) {}
  }, ms));
}
function settingsOpen() { return !$('sheet').hidden && $('sheet').dataset.kind === 'settings'; }
function redrawSettings() {
  if (!settingsOpen() || !state.settings) return;
  const body = $('sheetBody');
  const search = body.querySelector('.model-search');
  if (search && document.activeElement === search) return; // never wipe what is being typed
  const keep = { top: body.scrollTop, q: search ? search.value : '', single: !body.querySelector('.models-sec[hidden]') && Boolean(body.querySelector('.models-sec')) };
  drawChatSettings(state.settings, keep);
}
function modelList(sec, st, onPick, q0 = '') {
  const search = document.createElement('input'); search.className = 'model-search'; search.type = 'search'; search.placeholder = 'Search models'; search.setAttribute('aria-label', 'Search models');
  search.value = q0;
  const ul = document.createElement('ul'); ul.className = 'model-list';
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    ul.innerHTML = '';
    const list = (st.models || []).filter((m) => !q || `${m.id} ${m.label} ${m.provider}`.toLowerCase().includes(q));
    if (!list.length) { ul.innerHTML = '<li class="muted">No signed-in model matches.</li>'; return; }
    for (const m of list.slice(0, 60)) {
      const li = document.createElement('li'); const b = document.createElement('button'); b.type = 'button';
      if (st.mode === 'single' && m.id === st.model) b.className = 'on';
      b.innerHTML = `<span class="name">${esc(m.label || m.id)}</span><span class="prov">${esc(m.provider || '')}</span>`;
      b.prepend(brandMark(m.brand));
      b.onclick = () => onPick(m);
      li.appendChild(b); ul.appendChild(li);
    }
  };
  search.oninput = draw; draw();
  sec.appendChild(search); sec.appendChild(ul);
}
function drawChatSettings(st, keep = {}) {
  openSheet('Chat settings', (body) => {
    const modeSec = section(body, 'Who answers');
    // "One model" opens the list before a model is picked; picking Auto or Orchestrator closes it
    // (it used to stay marked after Auto was chosen with the list open).
    const single = st.mode === 'single' || (keep.single && state.pickingModel);
    segment(modeSec, [['auto', 'Auto'], ['orchestrator', 'Orchestrator'], ['single', 'One model']], single ? 'single' : st.mode, (v, b) => {
      if (v === 'single') { state.pickingModel = true; models.hidden = false; modeSec.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); return; }
      state.pickingModel = false;
      setOne('mode', v, v === 'orchestrator' ? { mode: v, swarm: false } : { mode: v });
    });
    const models = section(body, 'Model'); models.classList.add('models-sec');
    models.hidden = !single;
    modelList(models, st, async (m) => { state.pickingModel = false; if (await setOne('model', m.id, { mode: 'single', model: m.id, brand: m.brand })) toast(`Model: ${m.label || m.id}`); }, keep.q || '');
    const sw = section(body, 'Team');
    const row = document.createElement('label'); row.className = 'switch-row';
    row.innerHTML = '<span><b>Swarm</b><span class="sub">Big builds with separate parts go to a team</span></span>';
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = Boolean(st.swarm); box.setAttribute('role', 'switch');
    box.onchange = () => setOne('swarm', box.checked, { swarm: box.checked });
    row.appendChild(box); sw.appendChild(row);
    const perm = section(body, 'Permissions');
    segment(perm, (st.permissionChoices || Object.keys(PERM_LABEL)).map((k) => [k, PERM_LABEL[k] || k]), st.permissions, (v) => setOne('permissions', v, { permissions: v }));
    const eff = section(body, 'Effort');
    segment(eff, (st.effortChoices || Object.keys(EFFORT_LABEL)).map((k) => [k, EFFORT_LABEL[k] || k]), st.effort, (v) => setOne('effort', v, { effort: v }));
    if (st.cwd) { const f = section(body, 'Folder'); const p = document.createElement('div'); p.className = 'muted'; p.textContent = homeShort(st.cwd); f.appendChild(p); }
  }, 'settings');
  if (keep.top) $('sheetBody').scrollTop = keep.top;
}
async function openChatSettings() {
  // Shown at once from what the phone last heard, or with a short wait line; the computer's
  // answer fills it in.
  const cached = state.settings && state.settings.convId === state.convId ? state.settings : null;
  if (cached) drawChatSettings(cached);
  else openSheet('Chat settings', (body) => { body.innerHTML = '<div class="muted">Getting the settings from your computer…</div>'; }, 'settings');
  try {
    const st = await request('state', { convId: state.convId });
    state.settings = st; showSetting(st);
    if (settingsOpen()) { if (cached) redrawSettings(); else drawChatSettings(st); }
  } catch (e) { toast(e.message); if (!cached) closeSheet(); }
}
async function openNewChat() {
  openSheet('New chat', (body) => { body.innerHTML = '<div class="muted">Getting your folders and models from the computer…</div>'; }, 'new');
  let st;
  try { st = await request('state', {}); } catch (e) { toast(e.message); closeSheet(); return; }
  if ($('sheet').hidden || $('sheet').dataset.kind !== 'new') return; // closed while waiting
  const pick = { cwd: st.cwd || (st.folders || [])[0] || '', model: '' };
  openSheet('New chat', (body) => {
    // Hand test of item 82, 4 Dec 06:19: the message box and "Start chat" sat under a list of 60
    // models, and the folders showed the computer's full home path. Now: the folder (with ~ for home),
    // the message and Start, then the model, folded away until asked for.
    const fsec = section(body, 'Project folder');
    const ul = document.createElement('ul'); ul.className = 'folder-list';
    for (const d of st.folders || []) {
      const li = document.createElement('li'); const b = document.createElement('button'); b.type = 'button'; b.textContent = homeShort(d);
      if (d === pick.cwd) b.className = 'on';
      b.onclick = () => { pick.cwd = d; ul.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); };
      li.appendChild(b); ul.appendChild(li);
    }
    if (!(st.folders || []).length) ul.innerHTML = '<li class="muted">The chat uses the computer\'s current folder.</li>';
    fsec.appendChild(ul);
    const tsec = section(body, 'Message');
    const ta = document.createElement('textarea'); ta.placeholder = 'What should Akron do?'; ta.setAttribute('aria-label', 'Message'); tsec.appendChild(ta); if (NATIVE && NATIVE.addMic) NATIVE.addMic(ta);
    const go = document.createElement('button'); go.type = 'button'; go.className = 'primary'; go.textContent = 'Start chat';
    go.onclick = async () => {
      const text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      go.disabled = true;
      try {
        const r = await request('send', { newChat: true, text, cwd: pick.cwd, model: pick.model, rid: sendRid(`new:${pick.cwd || ''}:${pick.model || ''}`, text, ta) });
        state.sendTry = null;
        closeSheet();
        if (r && r.convId) openChat(r.convId); else loadChats();
      } catch (e) { toast(e.message); go.disabled = false; }
    };
    ta.addEventListener('keydown', (ev) => { if (enterSends(ev)) { ev.preventDefault(); go.click(); } });
    tsec.appendChild(go);
    const msec = section(body, 'Model (optional)');
    const fold = document.createElement('details'); fold.className = 'model-fold';
    const sum = document.createElement('summary'); sum.textContent = `Same as the computer: ${labelFor(st)}`; fold.appendChild(sum);
    modelList(fold, { ...st, mode: '' }, (m) => { pick.model = m.id; sum.textContent = `Model: ${m.label || m.id}`; fold.open = false; });
    msec.appendChild(fold);
  }, 'new');
}

// ---------- the computer's Settings (owner, 3 Dec: "app must have all kinds of settings remote control") ----------
// The computer sends its Settings as sections of entries (switch, choice, number, text, read-only);
// the phone draws them and sends one change at a time. Keys, sign-ins and anything that lets the
// agent do more without asking are shown locked: those stay at the computer.
async function openSettings(sectionId = null) {
  state.setSection = sectionId;
  show('settings');
  $('main').scrollTop = 0;
  if (state.setList) drawSettings();
  else $('settingsBody').innerHTML = '<div class="muted">Getting the settings from your computer…</div>';
  try {
    const r = await request('settings');
    state.setList = (r && r.sections) || [];
    if (state.view === 'settings') drawSettings();
  } catch (e) {
    toast(e.message);
    if (!state.setList && state.view === 'settings') $('settingsBody').innerHTML = `<div class="muted">${esc(e.message)}</div>`;
  }
}
function drawSettings() {
  const box = $('settingsBody');
  const list = state.setList || [];
  const sec = state.setSection ? list.find((s) => s.id === state.setSection) : null;
  $('title').textContent = sec ? sec.title : 'Settings';
  box.innerHTML = '';
  if (!sec) {
    const ul = document.createElement('ul'); ul.className = 'set-sections';
    for (const s of list) {
      const li = document.createElement('li'); const b = document.createElement('button'); b.type = 'button';
      b.innerHTML = `<span class="set-ic">${icon(s.id)}</span><span class="set-txt"><span class="t">${esc(s.title)}</span><span class="m">${esc(s.sub || '')}</span></span>${icon('back', 'ic chev')}`;
      b.onclick = () => { state.setListTop = $('main').scrollTop; state.setSection = s.id; drawSettings(); $('main').scrollTop = 0; }; // <main> is the page's scroller
      li.appendChild(b); ul.appendChild(li);
    }
    box.appendChild(ul);
    const n = document.createElement('p'); n.className = 'muted set-note';
    n.textContent = 'Keys, sign-ins and Full access stay on the computer. Every change here is the same as making it in Akron Code’s Settings.';
    box.appendChild(n);
    return;
  }
  const wrap = document.createElement('div'); wrap.className = 'set-list';
  let group = '';
  for (const it of sec.items || []) {
    if (it.group && it.group !== group) { group = it.group; const g = document.createElement('div'); g.className = 'set-group'; g.textContent = group; wrap.appendChild(g); }
    wrap.appendChild(settingRow(it));
  }
  if (!(sec.items || []).length) wrap.innerHTML = '<div class="muted">Nothing here can be changed from the phone.</div>';
  box.appendChild(wrap);
}
function settingRow(it) {
  const row = document.createElement('div'); row.className = 'set-row' + (it.locked ? ' locked' : '');
  const label = document.createElement('span'); label.className = 'set-label';
  label.innerHTML = `<b>${esc(it.label)}</b>${it.sub ? `<span class="sub">${esc(it.sub)}</span>` : ''}${it.locked ? `<span class="sub lock">${esc(it.locked)}</span>` : ''}`;
  row.appendChild(label);
  const off = Boolean(it.locked);
  if (it.type === 'toggle') {
    row.classList.add('inline');
    const box = document.createElement('input'); box.type = 'checkbox'; box.setAttribute('role', 'switch'); box.setAttribute('aria-label', it.label);
    box.checked = Boolean(it.value); box.disabled = off;
    box.onchange = () => changeSetting(it, box.checked);
    row.appendChild(box);
  } else if (it.type === 'choice') {
    const choices = it.choices || [];
    if (choices.length <= 4 && choices.every(([, t]) => String(t).length <= 12)) {
      const seg = segment(row, choices, it.value, (v) => changeSetting(it, v));
      seg.querySelectorAll('button').forEach((b) => { b.disabled = off; });
    } else {
      const sel = document.createElement('select'); sel.setAttribute('aria-label', it.label); sel.disabled = off;
      for (const [v, t] of choices) { const o = document.createElement('option'); o.value = String(v); o.textContent = t; if (String(v) === String(it.value)) o.selected = true; sel.appendChild(o); }
      sel.onchange = () => { const hit = choices.find(([v]) => String(v) === sel.value); changeSetting(it, hit ? hit[0] : sel.value); };
      row.appendChild(sel);
    }
  } else if (it.type === 'number') {
    const n = document.createElement('input'); n.type = 'number'; n.inputMode = 'decimal'; n.setAttribute('aria-label', it.label); n.disabled = off;
    if (it.min != null) n.min = it.min; if (it.max != null) n.max = it.max; if (it.step != null) n.step = it.step;
    n.value = it.value == null ? '' : String(it.value);
    n.onchange = () => {
      const v = Number(n.value);
      if (!Number.isFinite(v) || (it.min != null && v < it.min) || (it.max != null && v > it.max)) { toast(`Use a number from ${it.min} to ${it.max}.`); n.value = String(it.value); return; }
      changeSetting(it, v);
    };
    row.appendChild(n);
  } else if (it.type === 'text') {
    const t = document.createElement('input'); t.type = 'text'; t.setAttribute('aria-label', it.label); t.disabled = off;
    t.value = it.value == null ? '' : String(it.value); if (it.placeholder) t.placeholder = it.placeholder;
    t.onchange = () => changeSetting(it, t.value.trim());
    row.appendChild(t);
  } else {
    const v = document.createElement('div'); v.className = 'val'; v.textContent = it.value == null ? '' : String(it.value);
    row.appendChild(v);
  }
  return row;
}
let setRefresh = null;
async function changeSetting(it, value) {
  const before = it.value;
  it.value = value; drawSettings(); // shows at once; the computer's answer confirms it
  try { await request('setting', { settingId: it.id, value }); }
  catch (e) { it.value = before; if (state.view === 'settings') drawSettings(); toast(e.message); return; }
  clearTimeout(setRefresh);
  setRefresh = setTimeout(async () => {
    try {
      const r = await request('settings');
      state.setList = (r && r.sections) || state.setList;
      const typing = document.activeElement && $('settingsBody').contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName) && document.activeElement.type !== 'checkbox';
      if (state.view === 'settings' && !typing) drawSettings();
    } catch (_) {}
  }, 900);
}

// ---------- controls ----------
$('back').onclick = () => {
  if (state.view === 'settings' && state.setSection) { state.setSection = null; drawSettings(); $('main').scrollTop = state.setListTop || 0; return; } // back where you were in the list
  state.convId = null; loadChats();
};
$('settingsBtn').onclick = () => openSettings(null);
$('settingsMenu').onclick = () => { $('menu').hidden = true; openSettings(null); };
$('setBtn').onclick = () => openChatSettings();
$('newChatBtn').onclick = () => openNewChat();
$('sheetClose').onclick = closeSheet;
$('sheetBack').onclick = closeSheet;
$('composer').onsubmit = async (ev) => {
  ev.preventDefault();
  const text = $('input').value.trim();
  const convId = state.convId;
  if (!text || !convId) return;
  if (text.length > MESSAGE_MAX) { toast(TOO_LONG); return; } // hunt 53 (2): refused here, with the counter saying by how much
  $('sendBtn').disabled = true;
  if (state.choosing) try { await state.choosing; } catch (_) { $('sendBtn').disabled = showCount().over; return; } // refused: it said why, the message stays in the box
  const tried = state.sendTry;
  state.ownSend = { text, at: Date.now() }; const own = state.ownSend; // the computer's word that the turn started does not draw it twice
  try {
    await request('send', { convId, text, rid: sendRid(convId, text, $('input')) });
    state.sendTry = null;
    if ($('input').value.trim() === text) { $('input').value = ''; autoGrow(); }
    // Sent before, and the line broke before the yes: the computer may have answered it long ago. The chat as it is there.
    if (tried && tried.again && !own.drawn && state.convId === convId) openChat(convId, { afterTurn: 1 });
    else if (state.convId === convId && !own.drawn) { // (not drawn when its turn began first) another chat may have been opened while this was on its way
      state.live = null; own.drawn = true;
      $('msgs').insertBefore(renderMsg({ role: 'user', text }), document.querySelector('.working'));
      setRunning(true); scrollDown();
    }
  } catch (e) { toast(e.message); }
  $('sendBtn').disabled = showCount().over;
};
$('stopBtn').onclick = async () => { try { await request('stop', { convId: state.convId }); toast('Stopping…'); } catch (e) { toast(e.message); } };
const autoGrow = () => { const i = $('input'); i.style.height = 'auto'; i.style.height = Math.min(140, i.scrollHeight + ((i.offsetHeight - i.clientHeight) || 0)) + 'px'; $('composer').classList.toggle('empty', !i.value.trim()); }; // empty: the app's microphone stands where Send was
// Hunt 53 (2): the composer's counter: from 90 % of MESSAGE_MAX it shows how much is typed; over it, by how much, and Send waits.
export function composerCount(len, max = MESSAGE_MAX) {
  const n = Number(len) || 0;
  const over = n > max;
  const fmt = (x) => x.toLocaleString('en');
  return { over, text: over ? `${fmt(n - max)} over the ${fmt(max)}-character limit` : n >= max * 0.9 ? `${fmt(n)} / ${fmt(max)}` : '' };
}
function showCount() {
  const c = composerCount($('input').value.length);
  const el = $('count');
  if (el) { el.textContent = c.text; el.hidden = !c.text; el.style.color = c.over ? 'var(--warn)' : ''; }
  $('input').setAttribute('aria-invalid', c.over ? 'true' : 'false');
  return c;
}
$('input').addEventListener('input', () => { autoGrow(); $('sendBtn').disabled = showCount().over; });
// Hand test of item 82, 4 Dec 06:23: in a computer's browser, Enter only added a line, so the
// message waited for a click on Send. With a keyboard and mouse Enter now sends and Shift+Enter
// adds a line, as in the app; on a touch phone Return keeps adding a line (its keyboard has Send).
function enterSends(ev) {
  if (ev.key !== 'Enter' || ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.isComposing || ev.keyCode === 229) return false; // an input method is still choosing the word
  try { return window.matchMedia('(pointer: fine)').matches; } catch (_) { return false; }
}
$('input').addEventListener('keydown', (ev) => { if (enterSends(ev)) { ev.preventDefault(); $('sendBtn').click(); } }); // a disabled Send (a message on its way) ignores it
$('menuBtn').onclick = () => { const m = $('menu'); m.hidden = !m.hidden; $('menuBtn').setAttribute('aria-expanded', String(!m.hidden)); };
$('refresh').onclick = () => { $('menu').hidden = true; if (state.view === 'chat') openChat(state.convId); else if (state.view === 'settings') { state.setList = null; openSettings(state.setSection); } else loadChats(); };
let forgetArmed = false;
$('forget').onclick = () => {
  if (!forgetArmed) { forgetArmed = true; $('forgetText').textContent = 'Tap again to forget this computer'; setTimeout(() => { forgetArmed = false; $('forgetText').textContent = 'Forget this computer…'; }, 4000); return; }
  // This phone stops getting pushes for the computer it forgets.
  // An iPhone that Apple gives no push address waits 20 s for one: nothing was ever put on the list then.
  const unpush = NATIVE && NATIVE.pushToken && state.ws && state.ws.readyState === 1
    ? Promise.race([NATIVE.pushToken(), new Promise((r) => setTimeout(r, 1500))]).then((p) => { if (p && p.token && state.ws) state.ws.send(JSON.stringify({ t: 'push-unregister', token: p.token })); }).catch(() => {})
    : Promise.resolve();
  unpush.then(() => forgetAll()).then(() => location.reload());
};
/** Hunt 53 (5): forgetting the computer removes all that belongs to it: the pairing, the replay guard's memory and the synced
 *  chats' key and cache (the app's sync screen, native.js), which "Forget" left in storage before. */
export async function forgetAll({ native = NATIVE, local = (typeof localStorage !== 'undefined' ? localStorage : null), sync = NATIVE && NATIVE.sync, discard = replayFlush.discard } = {}) {
  if (typeof discard === 'function') discard();
  for (const k of [STORE, REPLAY_STORE]) { try { if (native) await native.store.remove(k); else if (local) local.removeItem(k); } catch (_) {} }
  if (sync && typeof sync.forget === 'function') { try { await sync.forget(); } catch (_) {} }
  if (native && typeof native.forgetAllowSend === 'function') await native.forgetAllowSend(); // another computer may use another AI service
}

// ---------- page updates (item 82 F44) ----------
// A page left open, or kept on the home screen, keeps the code it loaded, so it could not show
// what a newer Akron sends (hand test, 4 Dec 09:38: an answer stopped from the other phone lacked
// "stopped by you" on this one). When the page comes back to the front, when the computer comes
// back online, and every half hour, it asks the site which page is current; a newer one gets
// the update bar, whose Reload comes back to the open chat. The phone app carries its own copy
// (no ?v= stamps), so it never asks.
const pageStamps = (html) => (String(html).match(/\/remote\/remote\.(?:css|js)\?v=[0-9a-f]+/g) || []).sort().join(' ');
const LOADED_VER = pageStamps(document.head.innerHTML);
let verAskedAt = 0;
async function checkPageVersion() {
  if (!LOADED_VER || Date.now() - verAskedAt < 5 * 60000) return;
  verAskedAt = Date.now();
  try {
    const r = await fetch('/remote/', { cache: 'no-cache', credentials: 'same-origin' });
    const served = r.ok ? pageStamps(await r.text()) : '';
    if (served && served !== LOADED_VER) $('updateBar').hidden = false;
  } catch (_) {}
}
$('updateReload').onclick = () => {
  try { if (state.view === 'chat' && state.convId) sessionStorage.setItem('akron-remote-reopen', state.convId); } catch (_) {}
  location.reload();
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkPageVersion(); });
setInterval(checkPageVersion, 30 * 60000);
verAskedAt = Date.now(); // just loaded: the first ask comes on the next return to the page

// ---------- start ----------
async function start(p) {
  clearTimeout(state.retryTimer); state.retryTimer = null; state.retry = 1000;
  state.room = p;
  let oldComputer = false;
  const seen = await replayLoad(p.roomId);
  if (state.room !== p) return; // paired again while the guard's memory was read
  state.guard = createReplayGuard({ persist: replayPersist(p.roomId, seen), onReject: (why) => { if (why === 'nocounter' && !oldComputer) { oldComputer = true; toast('Your computer runs an older Akron Code. Update it, then reconnect.'); } } });
  try { const r = await deriveRoom(p.secret); state.key = r.key; state.auth = r.auth; }
  catch (_) { show('unpaired'); toast('That pairing link is damaged. Scan the code again.'); showComputers(); return; }
  show('chats');
  setDot();
  connect();
  if (NATIVE && NATIVE.prepareNotify) NATIVE.prepareNotify();
}

// The app's "Scan the code" button: pair from the QR code without leaving the app.
if (NATIVE && NATIVE.scan && $('scanBtn')) {
  $('scanBtn').hidden = false;
  $('scanBtn').onclick = async () => {
    try {
      const text = await NATIVE.scan();
      if (!text) return; // the scanner was closed
      if (!isPairingText(text)) { toast('That is not an Akron pairing code. Turn on Remote Control on your computer and scan its code.'); return; }
      await pairWith(text);
    } catch (e) { if (e && e.message) toast(e.message); }
  };
}
// A pairing link handed to the app (deep link) pairs it the same way as a scan.
async function pairWith(link, { confirmed = false } = {}) {
  if (!isPairingText(link)) { toast('That pairing link is not valid. Scan the code on your computer again.'); return; }
  // Hunt 46: checked before anything is kept, and a pairing already kept is replaced only once the owner says so.
  const lasting = pairingFromLink(link);
  if (lasting && !(await pairingUsable(lasting))) { toast('That pairing link is damaged. Scan the code on your computer again.'); return; }
  if (!confirmed && !(await mayReplacePairing(lasting))) return;
  const p = await pairingFromText(link);
  if (!p) return;
  if (!(await pairingUsable(p))) { toast('Your computer sent a damaged pairing. Scan the code again.'); return; }
  await storeSet(JSON.stringify(p));
  clearTimeout(state.retryTimer); state.retryTimer = null;
  if (state.ws) { try { state.ws.onclose = null; state.ws.close(); } catch (_) {} state.ws = null; }
  state.up = false; state.hostUp = false;
  start(p);
}
// A link handed to the app from outside (deep link, launch URL) never pairs by itself. Only a one-time
// invite is accepted (a lasting #r=&k= link is taken only from a scan or a paste inside the app), it waits
// until the app is unlocked, and then the owner is asked in the page.
function offerDeepLink(url) {
  url = String(url || '');
  if (!isPairingText(url)) return;
  if (!inviteFromLink(url)) { toast('Open Akron Remote and scan the code (or paste the link) to pair. A link from outside the app is not accepted.'); return; }
  state.deepUrl = url;
  if (!state.locked) showPairConfirm();
}
function showPairConfirm() {
  const url = state.deepUrl;
  if (!url || document.getElementById('pairConfirm')) return;
  const back = document.createElement('div'); back.id = 'pairConfirm'; back.className = 'sheet-back';
  const box = document.createElement('div'); box.className = 'sheet'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
  const head = document.createElement('div'); head.className = 'sheet-head';
  const title = document.createElement('b'); title.textContent = 'Pair this phone with a new computer?';
  head.appendChild(title);
  const body = document.createElement('div'); body.className = 'sheet-body';
  const msg = document.createElement('p'); msg.textContent = state.room ? 'This replaces your current pairing.' : 'Only continue if you opened this link on purpose.';
  const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'primary'; yes.textContent = 'Pair';
  const no = document.createElement('button'); no.type = 'button'; no.className = 'sheet-close'; no.textContent = 'Cancel';
  body.append(msg, yes, no);
  box.append(head, body); back.appendChild(box); document.body.appendChild(back);
  const close = () => { state.deepUrl = ''; back.remove(); };
  no.onclick = close;
  yes.onclick = () => { const u = state.deepUrl; close(); if (u) pairWith(u, { confirmed: true }); };
}
if (NATIVE) window.addEventListener('akron-pair-link', (ev) => { if (ev.detail && ev.detail.url) offerDeepLink(ev.detail.url); });
// Item 87 F3: a code or link opened while this page is already open in the tab only changes the
// #fragment (the browser does not load the page again), so it was ignored. Handle it here too.
window.addEventListener('hashchange', () => {
  const link = location.href;
  if (!isPairingText(link)) return;
  history.replaceState(null, '', location.pathname); // keep the secret out of history and screenshots
  pairWith(link);
});
// Notifications open the chat they are about. Hunt 53 (6): on a cold start the tap came before the unlock and the pairing
// had the key, and the event fired once, so the app opened on the chat list. The chat is kept until the page can show it
// (onHostUp, or the unlock), and one handed over before this page listened (native.js) is taken at start.
function wantChat(convId) {
  const id = String(convId || '');
  if (!id) return;
  if (state.key && state.hostUp && !state.locked) { state.wantChat = null; openChat(id); }
  else state.wantChat = id;
}
if (NATIVE) {
  window.addEventListener('akron-open-chat', (ev) => { if (ev.detail && ev.detail.convId) { NATIVE.pendingOpenChat = null; wantChat(ev.detail.convId); } });
  if (NATIVE.pendingOpenChat) { const c = NATIVE.pendingOpenChat; NATIVE.pendingOpenChat = null; wantChat(c); }
}

// ---------- connect by signing in (item 82) ----------
// The browser, signed in to the same Akron account as the computer, asks that computer for the
// pairing: it sends a fresh public key through akroncode.dev, the computer answers with its own,
// both show the same 6-digit code, the owner clicks Allow on the computer, and the pairing comes
// back sealed with the shared key (signin.js). akroncode.dev passes keys along and never sees it.
const signin = { csrf: '', ask: null, listTimer: null };
async function getJson(url, opts = {}) {
  const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...opts, headers: { accept: 'application/json', ...(opts.headers || {}) } });
  let body = {};
  try { body = (await r.json()) || {}; } catch (_) {}
  return { status: r.status, body };
}
function seenAgo(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return 'not seen yet';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 2) return 'seen just now';
  if (m < 60) return `seen ${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `seen ${h} h ago` : `seen ${Math.round(h / 24)} days ago`;
}
function unpairedView(which) {
  $('signinBox').hidden = which !== 'signin';
  $('computersBox').hidden = which !== 'computers';
  $('sasBox').hidden = which !== 'ask';
  $('codeWays').hidden = which === 'ask';
}
async function showComputers() {
  clearTimeout(signin.listTimer);
  if (NATIVE || $('unpaired').hidden || signin.ask) return; // the phone app pairs by code for now
  let r;
  try { r = await getJson('/app/remote/computers'); } catch (_) { unpairedView('none'); $('codeWays').open = true; return; }
  if (r.status === 401) { unpairedView('signin'); return; }
  if (r.status !== 200) { unpairedView('none'); $('codeWays').open = true; return; }
  signin.csrf = r.body.csrf || '';
  unpairedView('computers');
  $('whoLine').textContent = r.body.user && r.body.user.name ? `Signed in as ${r.body.user.name}` : '';
  const list = $('computerList');
  const comps = Array.isArray(r.body.computers) ? r.body.computers : [];
  // Redrawn only when something shown changed: a redraw every 5 s replaced the Connect button under
  // the pointer or the keyboard focus (hand test of item 82, 4 Dec).
  const sig = JSON.stringify(comps.map((c) => [c.id, c.name, Boolean(c.online), c.online ? '' : seenAgo(c.last_seen_at)]));
  if (sig === signin.listSig && list.childElementCount) { signin.listTimer = setTimeout(showComputers, 5000); return; }
  signin.listSig = sig;
  list.textContent = '';
  if (!comps.length) {
    const li = document.createElement('li'); li.className = 'computer none';
    li.textContent = 'No computers yet. Sign in to Akron Code on your computer with this account.';
    list.append(li);
  }
  for (const c of comps) {
    const li = document.createElement('li');
    li.className = 'computer' + (c.online ? ' on' : '');
    li.insertAdjacentHTML('afterbegin', icon('system'));
    const who = document.createElement('div'); who.className = 'who';
    const b = document.createElement('b'); b.textContent = c.name || 'Computer';
    const sub = document.createElement('span'); sub.textContent = c.online ? 'Remote Control is on' : `Remote Control is off · ${seenAgo(c.last_seen_at)}`;
    who.append(b, sub);
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Connect'; btn.disabled = !c.online;
    btn.onclick = () => askComputer(c);
    li.append(who, btn);
    list.append(li);
  }
  $('offlineHint').hidden = comps.some((c) => c.online);
  // A computer that turns Remote Control on shows up here within seconds.
  signin.listTimer = setTimeout(showComputers, 5000);
}
function endAsk(msg) {
  const ask = signin.ask;
  if (ask && ask.timer) clearTimeout(ask.timer);
  signin.ask = null;
  if (msg === 'signin') { unpairedView('signin'); return; }
  if (msg) toast(msg);
  showComputers();
}
async function askComputer(c) {
  clearTimeout(signin.listTimer);
  const ask = { name: c.name || 'your computer', id: '', kp: null, pub: '', code: '', started: Date.now(), timer: null };
  signin.ask = ask;
  unpairedView('ask');
  $('sasCode').hidden = true;
  $('sasLead').textContent = `Asking ${ask.name}…`;
  $('sasHint').textContent = 'Akron Code on that computer will ask whether to let this browser in.';
  try {
    const k = await newKeyPair();
    ask.kp = k.kp; ask.pub = k.pub;
    const r = await getJson('/app/remote/requests', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': signin.csrf }, body: JSON.stringify({ computer: c.id, commit: await commitOf(k.pub), label: browserLabel() }) });
    if (signin.ask !== ask) return;
    if (r.status === 401) return endAsk('signin');
    if (r.status === 409) return endAsk(`${ask.name} is not connected now. Open Akron Code there and turn on Remote Control.`);
    if (r.status === 429) return endAsk('Too many requests at once. Wait a minute, then try again.');
    if (r.status !== 201 || !r.body.id) return endAsk('That did not work. Try again.');
    ask.id = r.body.id;
    pollAsk(ask);
  } catch (_) { if (signin.ask === ask) endAsk('That did not work. Check the connection and try again.'); }
}
async function pollAsk(ask) {
  if (signin.ask !== ask) return;
  if (Date.now() - ask.started > 5 * 60 * 1000) { withdraw(ask); return endAsk('Nobody answered on the computer for 5 minutes. Try again.'); }
  let r = null;
  try { r = await getJson(`/app/remote/requests/${encodeURIComponent(ask.id)}`); } catch (_) {}
  if (signin.ask !== ask) return;
  if (r && r.status === 401) return endAsk('signin');
  if (r && r.status === 404) return endAsk('The request ran out. Try again.');
  if (r && r.status === 200) {
    const v = r.body;
    if (!v.desktop_pub && !ask.slowHint && Date.now() - ask.started > 30000) {
      ask.slowHint = true;
      $('sasHint').textContent = 'Still waiting. If nothing shows on the computer, update Akron Code there to 1.8.15 or later.';
    }
    if (v.desktop_pub && !ask.code) {
      // Reveal this browser's key only now that the computer's key is fixed (see lib/remote-signin.js).
      let rv = null;
      try { rv = await getJson(`/app/remote/requests/${encodeURIComponent(ask.id)}/reveal`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': signin.csrf }, body: JSON.stringify({ pub: ask.pub }) }); } catch (_) {}
      if (signin.ask !== ask) return;
      if (!rv || rv.status !== 200) { withdraw(ask); return endAsk('That did not work. Try again.'); }
      ask.desktopPub = v.desktop_pub; // hunt 46: the code is for this key; a different one later is refused
      ask.code = await sasCode(ask.pub, v.desktop_pub);
      $('sasLead').textContent = `Check that ${ask.name} shows this code, then click Allow there.`;
      $('sasCode').textContent = `${ask.code.slice(0, 3)} ${ask.code.slice(3)}`;
      $('sasCode').hidden = false;
      $('sasHint').textContent = 'If the code there is different, click Deny: someone may be in between.';
    }
    if (ask.desktopPub && v.desktop_pub && v.desktop_pub !== ask.desktopPub) { withdraw(ask); return endAsk('The computer\'s key changed after the code was shown, so this was stopped. Try again.'); }
    if (v.status === 'denied') return endAsk(`${ask.name} said no.`);
    if (v.status === 'allowed' && v.sealed && ask.code && ask.desktopPub) {
      try {
        const out = await openSealed({ kp: ask.kp, webPub: ask.pub, desktopPub: ask.desktopPub, requestId: ask.id, sealed: v.sealed });
        const p = { roomId: out.r, secret: out.k, at: Date.now() };
        signin.ask = null;
        await storeSet(JSON.stringify(p));
        toast(`Connected to ${ask.name}`);
        start(p);
      } catch (_) { endAsk('The answer could not be opened. Try again.'); }
      return;
    }
  }
  ask.timer = setTimeout(() => pollAsk(ask), 1500);
}
// Tells the server the request is withdrawn, so the computer's question closes too (hand test of
// item 82, 4 Dec: after Cancel the computer still asked about a request nobody waited for).
function withdraw(ask) {
  if (!ask || !ask.id) return;
  getJson(`/app/remote/requests/${encodeURIComponent(ask.id)}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': signin.csrf }, body: '{}' }).catch(() => {});
}
$('sasCancel').onclick = () => { withdraw(signin.ask); endAsk(''); };
// "Pair with a code instead": a pasted pairing link works like a scanned one.
$('pasteForm').onsubmit = (e) => {
  e.preventDefault();
  const v = $('pasteInput').value.trim();
  if (!isPairingText(v)) { toast('That is not an Akron pairing link. Copy it from Remote Control on your computer.'); return; }
  $('pasteInput').value = '';
  clearTimeout(signin.listTimer);
  pairWith(v);
};

// The app lock (Face ID, Touch ID, fingerprint or the phone's passcode). A failed or cancelled
// unlock shows the lock screen with an Unlock button, never a blank page (iPhone simulator, 3 Dec:
// the passcode sheet timed out and the app stayed white).
async function unlockGate() {
  if (!(NATIVE && NATIVE.unlock)) return;
  if (state.unlocking) return; // asked already: a second question would stand behind the first
  state.locked = true; state.unlocking = true;
  for (;;) {
    try { await NATIVE.unlock(); state.unlocking = false; $('lock').hidden = true; document.body.classList.remove('locked'); state.locked = false; if (state.deepUrl) showPairConfirm(); if (state.wantChat) wantChat(state.wantChat); return; }
    catch (_) {
      document.body.classList.add('locked'); $('lock').hidden = false;
      await new Promise((r) => { $('unlockBtn').onclick = r; });
    }
  }
}
// Coming back after five minutes away asks again (native.js).
if (NATIVE) window.addEventListener('akron-lock', () => { document.body.classList.add('locked'); state.locked = true; const c = document.getElementById('pairConfirm'); if (c) c.remove(); unlockGate(); }); // an open pairing question waits for the unlock

// The app's own words (speech-ui.mjs), its demo (demo.mjs), and Android's Back: closes what is open, then goes back to the
// chats; true when there was nothing to close, and the app goes to the background.
if (NATIVE) {
  window.addEventListener('akron-say', (ev) => { if (ev.detail && ev.detail.text) toast(ev.detail.text); });
  window.addEventListener('akron-demo', () => { if (!state.room && NATIVE.demo) start(NATIVE.demo.pairing); });
  window.addEventListener('akron-back', (ev) => { if (goBack()) ev.preventDefault(); });
}
function goBack() {
  if (state.locked || document.getElementById('firstStart')) return false;
  const asking = [...document.querySelectorAll('body > .sheet-back .sheet-close')].pop(); // a question or screen the app laid over the page: its Cancel or Done
  if (asking) { asking.click(); return true; }
  if (!$('sheet').hidden) { closeSheet(); return true; }
  if (!$('menu').hidden) { $('menuBtn').click(); return true; }
  const synced = $('syncView');
  if (synced && !synced.hidden) { ($('syncBack').hidden ? $('syncClose') : $('syncBack')).click(); return true; }
  if (!$('back').hidden) { $('back').click(); return true; }
  return false;
}

(async () => {
  if (NATIVE && NATIVE.firstStart) { try { await NATIVE.firstStart(); } catch (_) {} } // everything the phone asks for, in one go
  await unlockGate();
  const launch = NATIVE && NATIVE.launchUrl ? await NATIVE.launchUrl() : '';
  if (launch && isPairingText(launch)) offerDeepLink(launch); // asked in the page, never paired silently
  const p = await readPairing();
  if (!p) { show('unpaired'); $('sub').textContent = 'Not connected'; showComputers(); return; }
  start(p);
})();
