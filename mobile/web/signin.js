// Akron Remote, sign in instead of scanning (plan item 82): the browser half of the key exchange.
// The computer half is electron/remote-signin.js; the server (website/app/lib/remote-signin.js)
// only passes the public keys and the sealed answer, so it never sees the pairing secret.
const enc = new TextEncoder();
const INFO = 'akron-remote-signin-v1';

export function b64u(buf) {
  let s = '';
  for (const x of new Uint8Array(buf)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64u(text) {
  const s = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** A fresh key pair for one request; the private half never leaves this page. */
export async function newKeyPair() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  return { kp, pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
}

/** SHA-256 of the public key: sent first, so the key can't be swapped after the computer's key is seen. */
export async function commitOf(pub) {
  return b64u(await crypto.subtle.digest('SHA-256', fromB64u(pub)));
}

/** The 6-digit code both screens show; it comes from both public keys, so a swapped key shows another code. */
export async function sasCode(webPub, desktopPub) {
  const a = fromB64u(webPub); const b = fromB64u(desktopPub);
  const both = new Uint8Array(a.length + b.length); both.set(a); both.set(b, a.length);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', both));
  const n = (h[0] * 2 ** 24) + (h[1] << 16) + (h[2] << 8) + h[3];
  return String(n % 1000000).padStart(6, '0');
}

/** Opens the computer's sealed answer: { r: room id, k: pairing secret, host }. */
export async function openSealed({ kp, webPub, desktopPub, requestId, sealed }) {
  const peer = await crypto.subtle.importKey('raw', fromB64u(desktopPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, kp.privateKey, 256);
  const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(requestId), info: enc.encode(INFO) }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const all = fromB64u(sealed);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: enc.encode(`${webPub}.${desktopPub}`) }, key, all.slice(12));
  const out = JSON.parse(new TextDecoder().decode(plain));
  if (!out || !/^[0-9a-f]{32}$/.test(out.r) || !/^[A-Za-z0-9_-]{20,}$/.test(out.k)) throw new Error('The answer did not hold a pairing.');
  return out;
}

/** "Chrome on a Mac" for the computer's Allow card; no addresses or names. */
export function browserLabel(ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser';
  const os = /iPhone|iPad/.test(ua) ? 'an iPhone or iPad' : /Android/.test(ua) ? 'an Android phone' : /Mac OS X|Macintosh/.test(ua) ? 'a Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${b} on ${os}` : b;
}
