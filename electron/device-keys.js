'use strict';
// Item 79c/79e: this computer's own key pairs. X25519 unwraps the package keys akroncode.dev wraps for this
// device; Ed25519 signs every package request. The private halves live only in the secret store
// (Keychain / DPAPI / libsecret through electron/secretstore.js) and never leave the computer; the public
// halves are registered with the account server (POST /api/app/device-keys) after sign-in.
const pc = require('./pkg-crypto');

const KEY_NAME = 'akron:device-keys-v1';
let deps = { secretstore: null };
function configure(d = {}) { deps = { ...deps, ...d }; }
function store() { return deps.secretstore || require('./secretstore'); }

/** The key pairs, made once per computer. { x25519: {publicKey, privateKey}, ed25519: {...} } */
// New keys are made ONLY when nothing is stored. A read that fails (a Keychain / DPAPI hiccup, a locked
// login keychain, a record that cannot be decrypted right now) throws instead: overwriting would replace the
// keys already registered with the server, and the device could then never unwrap its grants again.
function getOrCreate() {
  const ss = store();
  const raw = ss.get(KEY_NAME); // a throwing store throws to the caller
  if (raw) {
    let k = null;
    try { k = JSON.parse(raw); } catch (_) { k = null; }
    if (k && k.x25519 && k.x25519.privateKey && k.ed25519 && k.ed25519.privateKey) return k;
    throw new Error('The device keys stored on this computer could not be read, so they were left as they are.');
  }
  // secretstore.get answers null both for "no record" and for "a record it could not decrypt": tell them apart.
  let exists = false;
  try { exists = typeof ss.has === 'function' ? Boolean(ss.has(KEY_NAME)) : false; } catch (_) { exists = true; }
  if (exists) throw new Error('The device keys stored on this computer could not be read right now, so they were left as they are.');
  const k = { x25519: pc.generateKeyPair('x25519'), ed25519: pc.generateKeyPair('ed25519'), createdAt: Date.now() };
  ss.set(KEY_NAME, JSON.stringify(k));
  return k;
}

const publicKeys = () => { const k = getOrCreate(); return { x25519: k.x25519.publicKey, ed25519: k.ed25519.publicKey }; };

/** Headers for a signed device request (79e). `path` includes the query string. */
function signedHeaders({ method = 'GET', path, body }) {
  const k = getOrCreate();
  return { 'x-akron-device-sig': pc.signRequest({ method, path, body, privateKey: k.ed25519.privateKey }) };
}

/** The content key in a grant, unwrapped with this computer's X25519 key. */
function unwrap(wrap, ctx) { return pc.unwrapForDevice(wrap, { ...ctx, devicePrivateKey: getOrCreate().x25519.privateKey }); }

module.exports = { configure, getOrCreate, publicKeys, signedHeaders, unwrap, KEY_NAME };
