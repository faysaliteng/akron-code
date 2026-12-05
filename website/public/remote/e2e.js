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

export async function seal(key, obj) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify({ ...obj, ts: Date.now() }))));
  return JSON.stringify({ v: 1, iv: bytesToB64(iv), c: bytesToB64(ct) });
}

/** Decrypts a frame; null for anything that is not ours, tampered or older than 10 minutes. */
export async function open(key, text, { maxAgeMs = 10 * 60 * 1000 } = {}) {
  try {
    const f = JSON.parse(text);
    if (!f || f.v !== 1 || !f.iv || !f.c) return null;
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(f.iv) }, key, b64ToBytes(f.c));
    const msg = JSON.parse(td.decode(pt));
    if (!msg || typeof msg !== 'object') return null;
    if (typeof msg.ts === 'number' && Math.abs(Date.now() - msg.ts) > maxAgeMs) return null;
    return msg;
  } catch (_) {
    return null;
  }
}
