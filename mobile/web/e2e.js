// End-to-end encryption for Akron's phone link (item 9). The same code runs in
// the phone's browser and, as a copy in electron/phone-link.js, in the desktop
// app (test/phone-link.test.js checks they agree in both directions).
//
//   secret  32 random bytes, base64url, only ever in the pairing link's #fragment
//   key     HKDF-SHA256(secret, salt "akron-relay-v1", info "e2e") -> AES-256-GCM
//   auth    HMAC-SHA256(secret, "akron-relay-auth"), hex: proves the room to the relay
//   frame   {"v":1,"iv":<12 bytes b64>,"c":<ciphertext+tag b64>}
const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export function bytesToB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64ToBytes(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function b64urlToBytes(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  return b64ToBytes(t + '==='.slice((t.length + 3) % 4));
}
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export async function deriveRoom(secretB64url) {
  const secret = b64urlToBytes(secretB64url);
  if (secret.length !== 32) throw new Error('bad pairing secret');
  const ikm = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('akron-relay-v1'), info: te.encode('e2e') }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const hk = await subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const auth = hex(await subtle.sign('HMAC', hk, te.encode('akron-relay-auth')));
  return { key, auth };
}

// Replay defence: every sealed frame carries the sender's session id (random per page load) and a
// strictly increasing counter. A receiver with a guard (createReplayGuard) drops a frame whose counter
// is not higher than the last one it took from that session, and a frame whose IV it already saw
// (defence in depth, bounded). electron/phone-link.js has the same code.
const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
export const SESSION_ID = bytesToB64(rand(12)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let counter = 0;
let sealChain = Promise.resolve();

/** Seals one frame; frames leave in counter order even when several are sealed at once. */
export function seal(key, obj) {
  const run = async () => {
    const n = ++counter;
    const iv = rand(12);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify({ ...obj, ts: Date.now(), _sid: SESSION_ID, _n: n }))));
    return JSON.stringify({ v: 1, iv: bytesToB64(iv), c: bytesToB64(ct) });
  };
  const p = sealChain.then(run, run);
  sealChain = p.catch(() => {});
  return p;
}

/**
 * Remembers, per sender session, the last counter taken, and the IVs seen in the freshness window.
 * check(msg, iv) is true for a frame that is new. onReject(reason) hears 'nocounter' (an older app that
 * sends no counter), 'replay' (counter not higher) or 'iv' (same IV twice).
 */
// Hunt 43: `persist` ({ load() -> [[sid, n]], save([[sid, n]]) }) keeps the highest counter per sender session across
// page loads (the desktop keeps its own on disk), so a frame recorded earlier cannot be replayed into a reloaded page.
export function createReplayGuard({ windowMs = 10 * 60 * 1000, maxIvs = 4096, maxSessions = 64, now = () => Date.now(), onReject = null, persist = null } = {}) {
  const last = new Map(); // sender session id -> last counter
  if (persist && typeof persist.load === 'function') {
    try { for (const e of (persist.load() || []).slice(-maxSessions)) if (Array.isArray(e) && typeof e[0] === 'string' && Number.isSafeInteger(e[1])) last.set(e[0], e[1]); } catch (_) {}
  }
  const ivs = new Map(); // iv -> when seen
  const no = (why) => { try { if (onReject) onReject(why); } catch (_) {} return false; };
  return {
    check(msg, iv) {
      if (!msg || typeof msg._sid !== 'string' || msg._sid.length < 8 || msg._sid.length > 64 || !Number.isSafeInteger(msg._n) || msg._n < 1) return no('nocounter');
      const t = now();
      for (const [k, at] of ivs) { if (t - at > windowMs) ivs.delete(k); else break; }
      if (ivs.has(iv)) return no('iv');
      const prev = last.get(msg._sid);
      if (prev !== undefined && msg._n <= prev) return no('replay');
      last.delete(msg._sid); last.set(msg._sid, msg._n);
      if (last.size > maxSessions) last.delete(last.keys().next().value);
      ivs.set(iv, t);
      if (ivs.size > maxIvs) ivs.delete(ivs.keys().next().value);
      if (persist && typeof persist.save === 'function') { try { persist.save([...last]); } catch (_) {} }
      return true;
    },
  };
}

/** Decrypts a frame; null for anything that is not ours, tampered, older than 10 minutes or (with a guard) replayed. */
export async function open(key, text, { maxAgeMs = 10 * 60 * 1000, guard = null } = {}) {
  try {
    const f = JSON.parse(text);
    if (!f || f.v !== 1 || !f.iv || !f.c) return null;
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(f.iv) }, key, b64ToBytes(f.c));
    const msg = JSON.parse(td.decode(pt));
    if (!msg || typeof msg !== 'object') return null;
    if (typeof msg.ts === 'number' && Math.abs(Date.now() - msg.ts) > maxAgeMs) return null;
    if (guard && !guard.check(msg, f.iv)) return null;
    return msg;
  } catch (_) {
    return null;
  }
}
