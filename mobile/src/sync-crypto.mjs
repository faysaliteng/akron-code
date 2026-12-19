// Akron Remote: the crypto of end-to-end encrypted session sync, on the phone (roadmap Phase 7, part 5).
//
// Byte for byte the format of electron/cloud-crypto.js and electron/sync-engine.js, written for the
// phone's WebCrypto (no Node, no dependencies), so a phone can join the same sync group as a Mac:
//
//   keys          X25519, exchanged as base64 DER (public: SPKI, private: PKCS#8), as Node exports them
//   fingerprint   SHA-256 of the public key's DER, 16 hex groups of 4
//   sealed box    { v: 1, epk, iv, tag, ct }: X25519 (ephemeral) + HKDF-SHA256 (salt = epk DER || recipient
//                 DER, info = "akron-seal-v1:" + purpose) + AES-256-GCM with AAD = purpose
//   record        "v1.<iv>.<tag>.<ct>" (base64 parts): AES-256-GCM under the 32-byte group key, AAD "sync:<logId>"
//   log id        HMAC-SHA256(groupKey, "akron-sync-log:" + chatId), hex, first 40 characters
//
// X25519 runs in WebCrypto where the web view has it (Safari 17+, Chrome 133+); an exact RFC 7748
// implementation on BigInt takes over where it does not. Both are checked against Node's in
// mobile/test/sync.test.mjs.

const subtle = () => {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('This device has no WebCrypto.');
  return c.subtle;
};
const te = new TextEncoder();
const td = new TextDecoder();

// ---- bytes and base64 ----
export function b64(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function unb64(s) {
  const bin = atob(String(s || '').replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function fromB64url(s) {
  const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  return td.decode(unb64(t + '='.repeat((4 - (t.length % 4)) % 4)));
}
export function toB64url(text) { return b64(te.encode(String(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---- DER wrapping of raw X25519 keys (what Node's export({ format: 'der' }) produces) ----
const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00]);
const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
export const spkiFromRaw = (raw) => concat(SPKI_PREFIX, raw);
export const pkcs8FromRaw = (raw) => concat(PKCS8_PREFIX, raw);
export function rawFromSpki(der) {
  if (der.length !== 44 || !sameBytes(der.subarray(0, 12), SPKI_PREFIX)) throw new Error('That is not an X25519 public key.');
  return der.slice(12);
}
export function rawFromPkcs8(der) {
  if (der.length !== 48 || !sameBytes(der.subarray(0, 16), PKCS8_PREFIX)) throw new Error('That is not an X25519 private key.');
  return der.slice(16);
}

// ---- X25519 (RFC 7748) on BigInt: the fallback ----
const P = (1n << 255n) - 19n;
const A24 = 121665n;
const mod = (a) => { const r = a % P; return r < 0n ? r + P : r; };
function powMod(b, e) {
  let r = 1n; let x = mod(b); let k = e;
  while (k > 0n) { if (k & 1n) r = (r * x) % P; x = (x * x) % P; k >>= 1n; }
  return r;
}
const leToBig = (u) => { let n = 0n; for (let i = u.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(u[i]); return n; };
const bigToLe = (n) => { const out = new Uint8Array(32); let x = n; for (let i = 0; i < 32; i++) { out[i] = Number(x & 0xffn); x >>= 8n; } return out; };

export function x25519Pure(scalar, u) {
  const k = Uint8Array.from(scalar);
  k[0] &= 248; k[31] &= 127; k[31] |= 64;
  const kn = leToBig(k);
  const uu = Uint8Array.from(u); uu[31] &= 127;
  const x1 = mod(leToBig(uu));
  let x2 = 1n; let z2 = 0n; let x3 = x1; let z3 = 1n; let swap = 0n;
  for (let t = 254n; t >= 0n; t--) {
    const kt = (kn >> t) & 1n;
    if (swap ^ kt) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
    swap = kt;
    const A = mod(x2 + z2); const AA = (A * A) % P;
    const B = mod(x2 - z2); const BB = (B * B) % P;
    const E = mod(AA - BB);
    const C = mod(x3 + z3); const D = mod(x3 - z3);
    const DA = (D * A) % P; const CB = (C * B) % P;
    x3 = mod((DA + CB) * (DA + CB));
    z3 = mod(x1 * mod((DA - CB) * (DA - CB)));
    x2 = (AA * BB) % P;
    z2 = mod(E * mod(AA + A24 * E));
  }
  if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
  return bigToLe((x2 * powMod(z2, P - 2n)) % P);
}

const BASE_POINT = (() => { const b = new Uint8Array(32); b[0] = 9; return b; })();
async function x25519Native(scalar, u) {
  const s = subtle();
  const priv = await s.importKey('pkcs8', pkcs8FromRaw(scalar), { name: 'X25519' }, false, ['deriveBits']);
  const pub = await s.importKey('raw', u, { name: 'X25519' }, false, []);
  return new Uint8Array(await s.deriveBits({ name: 'X25519', public: pub }, priv, 256));
}

// Whether this web view does X25519 itself: probed once with a known answer (RFC 7748 section 6.1, Alice).
let nativeProbe = null;
const ALICE_PRIV = '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a';
const ALICE_PUB = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a';
const fromHex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
function hasNativeX25519() {
  if (!nativeProbe) {
    nativeProbe = x25519Native(fromHex(ALICE_PRIV), BASE_POINT)
      .then((out) => hex(out) === ALICE_PUB)
      .catch(() => false);
  }
  return nativeProbe;
}

/** X25519(scalar, u): WebCrypto where the web view has it, else the RFC 7748 ladder above. */
export async function x25519(scalar, u, { forcePure = false } = {}) {
  if (!forcePure && await hasNativeX25519()) return x25519Native(scalar, u);
  const out = x25519Pure(scalar, u);
  if (out.every((b) => b === 0)) throw new Error('Bad X25519 public key.');
  return out;
}

// ---- keys and fingerprints ----
/** A new device key pair as base64 DER, like cloud-crypto generateKeyPair(): { publicKey, privateKey }. */
export async function generateKeyPair(opts = {}) {
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const pub = await x25519(raw, BASE_POINT, opts);
  return { publicKey: b64(spkiFromRaw(pub)), privateKey: b64(pkcs8FromRaw(raw)) };
}
export async function publicKeyOf(privB64, opts = {}) {
  return b64(spkiFromRaw(await x25519(rawFromPkcs8(unb64(privB64)), BASE_POINT, opts)));
}
export async function sha256Hex(textOrBytes) {
  const data = typeof textOrBytes === 'string' ? te.encode(textOrBytes) : textOrBytes;
  return hex(new Uint8Array(await subtle().digest('SHA-256', data)));
}
/** "ab12 cd34 …": what the Mac shows next to each sync device. */
export async function fingerprint(pubB64) { return (await sha256Hex(unb64(pubB64))).match(/.{4}/g).join(' '); }
export function sameFingerprint(a, b) {
  const x = String(a || '').replace(/\s+/g, '').toLowerCase();
  const y = String(b || '').replace(/\s+/g, '').toLowerCase();
  if (x.length !== 64 || x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

// ---- sealed boxes ----
async function sealKey(shared, epkDer, rcptDer, purpose) {
  const s = subtle();
  const ikm = await s.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  const bits = await s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: concat(epkDer, rcptDer), info: te.encode('akron-seal-v1:' + purpose) }, ikm, 256);
  return s.importKey('raw', new Uint8Array(bits), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Open a box sealed to this device (cloud-crypto open()). Throws on the wrong key or any change. */
export async function openSealed(box, recipientPrivB64, purpose = 'keys', opts = {}) {
  if (!box || box.v !== 1 || !box.epk || !box.iv || !box.tag || !box.ct) throw new Error('not a sealed box');
  try {
    const priv = rawFromPkcs8(unb64(recipientPrivB64));
    const rcptDer = spkiFromRaw(await x25519(priv, BASE_POINT, opts));
    const epkDer = unb64(box.epk);
    const shared = await x25519(priv, rawFromSpki(epkDer), opts);
    const key = await sealKey(shared, epkDer, rcptDer, purpose);
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(box.iv), additionalData: te.encode(purpose), tagLength: 128 }, key, concat(unb64(box.ct), unb64(box.tag)));
    return JSON.parse(td.decode(new Uint8Array(pt)));
  } catch (_) {
    throw new Error('the sealed box could not be opened (wrong device key or changed in transit)');
  }
}

/** Seal a JSON value to a public key (cloud-crypto seal()). The phone does not send boxes today; kept for the format check. */
export async function seal(value, recipientPubB64, purpose = 'keys', opts = {}) {
  const rcptDer = unb64(recipientPubB64);
  const rcpt = rawFromSpki(rcptDer);
  const eph = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const epkDer = spkiFromRaw(await x25519(eph, BASE_POINT, opts));
  const key = await sealKey(await x25519(eph, rcpt, opts), epkDer, rcptDer, purpose);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const out = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(purpose), tagLength: 128 }, key, te.encode(JSON.stringify(value))));
  return { v: 1, epk: b64(epkDer), iv: b64(iv), tag: b64(out.slice(out.length - 16)), ct: b64(out.slice(0, out.length - 16)) };
}

// ---- group-key records ----
async function aesKey(keyBytes) {
  if (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 32) throw new Error('need a 32-byte key');
  return subtle().importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
const gcm = (iv, aad) => (aad ? { name: 'AES-GCM', iv, additionalData: te.encode(String(aad)), tagLength: 128 } : { name: 'AES-GCM', iv, tagLength: 128 });

/** cloud-crypto decryptWith(): "v1.<iv>.<tag>.<ct>" → text. Throws when it does not open. */
export async function decryptWith(keyBytes, sealed, aad = '') {
  const parts = String(sealed || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('not an encrypted record');
  const pt = await subtle().decrypt(gcm(unb64(parts[1]), aad), await aesKey(keyBytes), concat(unb64(parts[3]), unb64(parts[2])));
  return td.decode(new Uint8Array(pt));
}
/** cloud-crypto encryptWith(). The phone only reads today; kept for the format check. */
export async function encryptWith(keyBytes, plaintext, aad = '') {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const out = new Uint8Array(await subtle().encrypt(gcm(iv, aad), await aesKey(keyBytes), te.encode(String(plaintext))));
  return ['v1', b64(iv), b64(out.slice(out.length - 16)), b64(out.slice(0, out.length - 16))].join('.');
}

/** cloud-crypto opaqueId(): the log id of a chat inside a sync group. */
export async function opaqueId(keyBytes, chatId) {
  const k = await subtle().importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await subtle().sign('HMAC', k, te.encode('akron-sync-log:' + String(chatId))))).slice(0, 40);
}

/** sync-engine decryptEvent(): one event of a chat's log, or null when it does not open. */
export async function decryptEvent(keyBytes, logId, ct) {
  try { return JSON.parse(await decryptWith(keyBytes, ct, 'sync:' + logId)); } catch (_) { return null; }
}
/** sync-engine openGroupKey(): the group key (base64) from the box the Mac sealed to this device. */
export async function openGroupKey(box, devicePrivB64, opts = {}) {
  const v = await openSealed(box, devicePrivB64, 'sync-key', opts);
  if (!v || !v.groupKey || unb64(v.groupKey).length !== 32) throw new Error('No sync key in the box.');
  return v.groupKey;
}
