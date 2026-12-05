'use strict';
// Enforcement in the main process. The sign-in screen is only the face of the gate: the
// main process itself refuses to run agents or answer the renderer's requests until a
// valid signed license (electron/license.js) is on this device. Patching or skipping the
// renderer therefore unlocks nothing.

const lic = require('./license');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Release builds: scripts/protect-license.js writes the SHA-256 of the shipped (obfuscated)
// license.js here. A modified license.js never unlocks the app.
const LICENSE_SHA256 = '__LICENSE_SHA256__';
let intact = null;
function licenseIntact() {
  if (intact !== null) return intact;
  if (!/^[0-9a-f]{64}$/.test(LICENSE_SHA256)) { intact = true; return intact; } // source checkout (dev, tests)
  try { intact = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'license.js'))).digest('hex') === LICENSE_SHA256; } catch (_) { intact = false; }
  return intact;
}

// Channels the sign-in screen needs before a license exists.
const OPEN = new Set([
  'autobot:licenseStatus', 'autobot:licenseRefresh', 'autobot:licenseStart', 'autobot:licenseVerify',
  'autobot:licensePassword', 'autobot:licenseSignOut', 'autobot:openExternal', 'autobot:getVersion',
  'autobot:appVersion', 'autobot:getAppearance', 'autobot:getTheme', 'autobot:windowControl',
]);

let cache = { at: 0, ok: false };
function licensed() {
  if (!licenseIntact()) return false;
  if (!lic.gateEnabled()) return true;
  const t = Date.now();
  if (t - cache.at < 15000) return cache.ok;
  let ok = false;
  try { ok = Boolean(lic.status().allowed); } catch (_) { ok = false; }
  cache = { at: t, ok };
  return ok;
}
function invalidate() { cache = { at: 0, ok: false }; }

// Plans v2 (item 46u): on Free, channels that start a feature only Akron has refuse with an upgrade
// message (or answer null when the renderer calls them in the background). entitlements.js holds the
// list; loaded lazily so the protected build's self-test, which has only this pair, still runs.
let ent = null;
function entitlementsModule() {
  if (ent) return ent;
  try { ent = require('./entitlements'); } catch (_) { ent = null; }
  return ent;
}
function lockedFor(channel) {
  const m = entitlementsModule();
  if (!m) return null;
  try { return m.lockedChannel(channel); } catch (_) { return null; }
}

class LicenseRequiredError extends Error {
  constructor() { super('Sign in to Akron Code to continue (akroncode.dev account required).'); this.code = 'LICENSE_REQUIRED'; }
}
function assertLicensed() { if (!licensed()) throw new LicenseRequiredError(); }

function senderAllowed(event) {
  try { return require('./window-security').isAllowedIpcSender(event); } catch (_) { return false; }
}

/** Wraps ipcMain.handle / ipcMain.on so every channel except the sign-in ones needs a license. */
function install(ipcMain, app = null) {
  if (!ipcMain || ipcMain.__akronGuard) return;
  if (app) lic.configure({ isPackaged: Boolean(app.isPackaged), version: app.getVersion() });
  const handle = ipcMain.handle.bind(ipcMain);
  const on = ipcMain.on.bind(ipcMain);
  // Plain functions + apply(arguments): forwards every argument unchanged, and survives the
  // release obfuscator (scripts/protect-license.js checks this on the shipped file).
  ipcMain.handle = function guardedHandle(channel, fn) {
    return handle(channel, function guardedInvoke() {
      // 46v: a subframe or remote page never reaches a handler, whatever the channel.
      if (!senderAllowed(arguments[0])) return Promise.reject(new Error('Untrusted IPC sender'));
      if (String(channel).startsWith('autobot:license')) { invalidate(); const m = entitlementsModule(); if (m) m.invalidate(); }
      if (!OPEN.has(channel) && !licensed()) return Promise.reject(new LicenseRequiredError());
      const lock = lockedFor(channel);
      if (lock) return lock.quiet ? Promise.resolve(null) : Promise.reject(new (entitlementsModule().UpgradeRequiredError)(lock.feature));
      return fn.apply(this, arguments);
    });
  };
  ipcMain.on = function guardedOn(channel, fn) {
    return on(channel, function guardedListener() {
      if (!senderAllowed(arguments[0])) return undefined;
      if (!OPEN.has(channel) && !licensed()) return undefined;
      if (lockedFor(channel)) return undefined;
      return fn.apply(this, arguments);
    });
  };
  Object.defineProperty(ipcMain, '__akronGuard', { value: true });
}

module.exports = { install, licensed, assertLicensed, invalidate, LicenseRequiredError, OPEN };
