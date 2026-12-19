'use strict';
// Item 79c: the protected core. In the light build some main-process modules (electron/core-modules.json)
// are not in the installer: they arrive after sign-in as signed, encrypted packages (electron/pkg-crypto.js)
// and run only here, in memory, after
//   1. the package signature checks out against the pinned package keys,
//   2. the device grant is signed, issued for THIS computer and this package file, and unexpired,
//   3. the grant's key unwraps with this computer's X25519 key from the secret store.
// The plain code is compiled from memory (Module#_compile) and never written to disk.
//
// Until the core is unlocked, a require() of a protected module gets late-binding stand-ins: each exported
// function forwards to the real one once the core is unlocked, and before that throws
// ProtectedCoreMissingError. So the shell starts (sign-in, setup screen) without the core, and the core
// modules must export only functions (checked by test/protected-core.test.js).
//
// Honest limit (docs/plans/protected-light-install.md): code that runs on a user's computer can in the end be
// read by a determined expert; this raises the cost of copying, the most valuable logic stays on the server.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const pc = require('./pkg-crypto');

// The release package-signing PUBLIC key is written into a copy of this file at light-build time
// (scripts/light/pin-package-key.js, from AKRON_PACKAGE_SIGNING_PUBKEY; never committed, never a private
// key). A source checkout has none and trusts only test/dev keys.
const PROD_PACKAGE_KEY = '__AKRON_PACKAGE_PUBLIC_KEY__';
const ELECTRON_DIR = __dirname;

class ProtectedCoreMissingError extends Error {
  constructor(name) { super(`This part of Akron Code (${name}) is downloaded after sign-in. Open Akron Code and finish "Setting up Akron".`); this.code = 'PROTECTED_CORE_MISSING'; }
}

let deps = { isPackaged: false, apiBase: () => String(process.env.AKRON_ACCOUNT_API || 'https://akroncode.dev'), testKeys: [] };
function configure(d = {}) { deps = { ...deps, ...d }; }

function trustedKeys() {
  const keys = [];
  if (/^[A-Za-z0-9+/=]{40,}$/.test(PROD_PACKAGE_KEY)) keys.push(PROD_PACKAGE_KEY);
  if (!deps.isPackaged) {
    for (const k of deps.testKeys || []) keys.push(k);
    // Local development server only (loopback), public key from the environment.
    if (process.env.AKRON_PACKAGE_DEV_KEY && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(deps.apiBase().replace(/\/$/, ''))) keys.push(process.env.AKRON_PACKAGE_DEV_KEY);
  }
  return keys;
}

// name ("agent-loop-parts") -> { exports (real, once unlocked), stub }
const modules = new Map();
let protectedNames = new Set();
let hooked = false;
let lastError = '';

function stubFor(name) {
  const entry = modules.get(name) || {};
  if (entry.stub) return entry.stub;
  const fns = new Map();
  const stub = new Proxy({}, {
    get(_t, prop) {
      if (prop === '__esModule') return false;
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      const real = modules.get(name) && modules.get(name).exports;
      if (real) return real[prop];
      if (!fns.has(prop)) {
        fns.set(prop, function protectedForward() {
          const r = modules.get(name) && modules.get(name).exports;
          if (!r || typeof r[prop] !== 'function') throw new ProtectedCoreMissingError(name);
          return r[prop].apply(this, arguments);
        });
      }
      return fns.get(prop);
    },
    has(_t, prop) { const r = modules.get(name) && modules.get(name).exports; return r ? prop in r : true; },
    ownKeys() { const r = modules.get(name) && modules.get(name).exports; return r ? Reflect.ownKeys(r) : []; },
    getOwnPropertyDescriptor(_t, prop) {
      const r = modules.get(name) && modules.get(name).exports;
      return r && prop in r ? { value: r[prop], enumerable: true, configurable: true, writable: false } : undefined;
    },
  });
  modules.set(name, { ...entry, stub });
  return stub;
}

/** Which protected module a require() names, or ''. */
function protectedNameFor(request, parent) {
  if (!protectedNames.size || typeof request !== 'string' || !request.startsWith('.')) return '';
  const from = parent && parent.filename ? path.dirname(parent.filename) : '';
  if (!from) return '';
  const abs = path.resolve(from, request).replace(/\.js$/, '');
  if (path.dirname(abs) !== ELECTRON_DIR) return '';
  const name = path.basename(abs);
  return protectedNames.has(name) ? name : '';
}

/** Installs the require() hook for the protected module names (light build only). */
function install(names) {
  protectedNames = new Set((names || []).map(String));
  if (hooked) return;
  hooked = true;
  const load = Module._load;
  Module._load = function akronProtectedLoad(request, parent) {
    const name = protectedNameFor(request, parent);
    if (name) {
      const e = modules.get(name);
      return e && e.exports ? e.exports : stubFor(name);
    }
    return load.apply(this, arguments);
  };
}

/**
 * The same late-binding stand-in for a protected module that is not loaded yet, so the shell runs and says
 * what is missing until a signed-in app that unlocks the core fills it in. The public repository ships the
 * core as real code (19 Dec 2026); this is kept for a build whose core bundle is absent.
 */
function placeholder(name) { return stubFor(String(name)); }

/** Compiles a bundle's files in memory as electron/<file>. Returns the names loaded. */
function loadBundle(plain) {
  let bundle;
  try { bundle = JSON.parse(plain.toString('utf8')); } catch (_) { throw new Error('package: core bundle is not readable'); }
  if (!bundle || bundle.format !== 'akron-core-bundle-v1' || !bundle.files || typeof bundle.files !== 'object') throw new Error('package: not a core bundle');
  const loaded = [];
  for (const [file, src] of Object.entries(bundle.files)) {
    if (!/^[a-z0-9][a-z0-9._-]*\.js$/.test(file)) throw new Error('package: bad module name');
    const name = file.replace(/\.js$/, '');
    const filename = path.join(ELECTRON_DIR, file);
    const m = new Module(filename, module);
    m.filename = filename;
    m.paths = Module._nodeModulePaths(ELECTRON_DIR);
    m._compile(String(src), filename);
    modules.set(name, { ...(modules.get(name) || {}), exports: m.exports });
    loaded.push(name);
  }
  return loaded;
}

/**
 * Unlocks one installed core package: verify, check the grant, unwrap the key, decrypt, load in memory.
 * `unwrap(wrap, ctx)` is device-keys.unwrap (injected so tests can use throwaway device keys).
 */
function unlock({ file, grant, did, unwrap, keys = trustedKeys(), now = Date.now() }) {
  const buf = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  const header = pc.verifyPackage(buf, keys);
  const g = pc.checkGrant(grant, { keys, did, id: header.id, version: header.version, fileSha256: pc.sha256(buf), now });
  const key = unwrap(g.wrap, { did, uid: g.uid, id: g.id, version: g.version });
  const { plain } = pc.openPackage(buf, key, keys);
  key.fill(0);
  return { id: header.id, version: header.version, modules: loadBundle(plain) };
}

/** Unlocks every installed core package listed in the setup state; never throws. */
function unlockInstalled({ installed = [], did, unwrap, keys } = {}) {
  const out = { ok: true, unlocked: [], errors: [] };
  for (const p of installed) {
    try {
      const grant = fs.readFileSync(p.grantFile, 'utf8').trim();
      out.unlocked.push(unlock({ file: p.file, grant, did, unwrap, keys }));
    } catch (e) { out.ok = false; out.errors.push(`${p.id}: ${e.message}`); }
  }
  lastError = out.errors.join('; ');
  return out;
}

/** Every protected module is loaded (the gate's core check). */
function ready() {
  if (!protectedNames.size) return false;
  for (const n of protectedNames) { const e = modules.get(n); if (!e || !e.exports) return false; }
  return true;
}
function status() {
  return { names: [...protectedNames], loaded: [...protectedNames].filter((n) => modules.get(n) && modules.get(n).exports), ready: ready(), error: lastError };
}
function _reset() { modules.clear(); protectedNames = new Set(); lastError = ''; }

module.exports = { configure, trustedKeys, install, placeholder, PROD_PACKAGE_KEY, unlock, unlockInstalled, loadBundle, ready, status, protectedNameFor, ProtectedCoreMissingError, _reset };
