'use strict';
// macOS notarization (docs/ROADMAP-10.md Phase 1). electron-builder's afterSign hook for a Developer ID
// build (scripts/release/signing.js adds it only then): zips the signed app, submits it with
// `xcrun notarytool submit --wait`, then `xcrun stapler staple` + `stapler validate`, so Gatekeeper
// accepts the app offline. scripts/inject-mac-ext-folder.js uses notarizeFile() for the .dmg too.
//
// Login, in this order: App Store Connect API key (APPLE_API_KEY = path to the .p8 or the key text,
// APPLE_API_KEY_ID, APPLE_API_ISSUER), Apple ID (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID), or a
// notarytool keychain profile (APPLE_KEYCHAIN_PROFILE, on a Mac where `notarytool store-credentials` ran).
// AKRON_REQUIRE_NOTARIZE=1 fails a Developer ID build that has no notarization login.
//
// Every command goes through an injectable exec, so test/release-signing.test.js checks the exact calls
// without contacting Apple.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { macSigningPlan } = require('./signing');

function defaultExec(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Hunt 53: a failed `xcrun notarytool … --password <pw>` throws an error whose text is the whole command line, so a
 * local build log showed the app-specific password. notarytool reads the password only from the command line or
 * a keychain profile (its 1.1.4 binary knows no `@env:`/`@keychain:` form), so: with APPLE_KEYCHAIN_PROFILE set the
 * profile is used even when the Apple ID values are there too, and every secret value is blanked out of an error
 * before it is rethrown.
 */
function redactSecrets(err, env) {
  const secrets = [env.APPLE_APP_SPECIFIC_PASSWORD].filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim());
  if (!secrets.length) return err;
  const scrub = (v) => (typeof v === 'string' ? secrets.reduce((t, s) => t.split(s).join('[redacted]'), v) : v);
  const e = err instanceof Error ? err : new Error(String(err));
  e.message = scrub(e.message);
  for (const k of ['stderr', 'stdout', 'cmd']) if (typeof e[k] === 'string') e[k] = scrub(e[k]);
  if (typeof e.stack === 'string') e.stack = scrub(e.stack);
  return e;
}

/** notarytool login arguments, and a cleanup for a key written to a temp file. */
function notaryAuth(method, env, { tmpdir = os.tmpdir() } = {}) {
  if (method === 'apple-id' && typeof env.APPLE_KEYCHAIN_PROFILE === 'string' && env.APPLE_KEYCHAIN_PROFILE.trim()) method = 'keychain-profile';

  if (method === 'api-key') {
    let keyPath = env.APPLE_API_KEY.trim();
    let cleanup = () => {};
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(keyPath)) {
      // The secret holds the key itself: write it where only this user can read it, delete it afterwards.
      const dir = fs.mkdtempSync(path.join(tmpdir, 'akron-notary-'));
      const file = path.join(dir, `AuthKey_${env.APPLE_API_KEY_ID.trim()}.p8`);
      fs.writeFileSync(file, keyPath.endsWith('\n') ? keyPath : `${keyPath}\n`, { mode: 0o600 });
      keyPath = file;
      cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
    }
    return { args: ['--key', keyPath, '--key-id', env.APPLE_API_KEY_ID.trim(), '--issuer', env.APPLE_API_ISSUER.trim()], cleanup };
  }
  if (method === 'apple-id') {
    return { args: ['--apple-id', env.APPLE_ID.trim(), '--password', env.APPLE_APP_SPECIFIC_PASSWORD.trim(), '--team-id', env.APPLE_TEAM_ID.trim()], cleanup: () => {} };
  }
  if (method === 'keychain-profile') {
    return { args: ['--keychain-profile', env.APPLE_KEYCHAIN_PROFILE.trim(), ...(env.APPLE_KEYCHAIN ? ['--keychain', env.APPLE_KEYCHAIN.trim()] : [])], cleanup: () => {} };
  }
  throw new Error(`no notarytool login (${method})`);
}

/** Submit one file (.zip, .dmg, .pkg) and wait for Apple's answer. Throws, with Apple's log, unless Accepted. */
function notarizeFile(file, env = process.env, { exec = defaultExec, tmpdir, log = console.log } = {}) {
  const method = macSigningPlan(env).notarize;
  const auth = notaryAuth(method, env, { tmpdir });
  try {
    log(`[notarize] submitting ${path.basename(file)} (${method})`);
    let out;
    try { out = exec('xcrun', ['notarytool', 'submit', file, ...auth.args, '--wait', '--output-format', 'json']); } catch (e) { throw redactSecrets(e, env); }

    let res = {};
    try { res = JSON.parse(String(out).trim().split('\n').pop()); } catch (_) { res = {}; }
    if (res.status !== 'Accepted') {
      let detail = '';
      if (res.id) { try { detail = exec('xcrun', ['notarytool', 'log', res.id, ...auth.args]); } catch (_) {} }
      throw redactSecrets(new Error(`notarization of ${path.basename(file)} ended "${res.status || 'unknown'}"${res.id ? ` (submission ${res.id})` : ''}${detail ? `\n${String(detail).slice(0, 4000)}` : ''}`), env);

    }
    log(`[notarize] ${path.basename(file)} accepted (submission ${res.id})`);
    return res;
  } finally {
    auth.cleanup();
  }
}

/** Notarize and staple a signed .app. */
function notarizeApp(appPath, env = process.env, { exec = defaultExec, tmpdir = os.tmpdir(), log = console.log } = {}) {
  const dir = fs.mkdtempSync(path.join(tmpdir, 'akron-notarize-'));
  const zip = path.join(dir, `${path.basename(appPath, '.app')}.zip`);
  try {
    // ditto keeps the bundle's symlinks, extended attributes and signature intact; --keepParent zips "X.app/".
    exec('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zip]);
    const res = notarizeFile(zip, env, { exec, tmpdir, log });
    exec('xcrun', ['stapler', 'staple', appPath]);
    exec('xcrun', ['stapler', 'validate', appPath]);
    log(`[notarize] stapled ${path.basename(appPath)}`);
    return res;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Staple a notarized .dmg (after notarizeFile). */
function stapleFile(file, { exec = defaultExec } = {}) {
  exec('xcrun', ['stapler', 'staple', file]);
  exec('xcrun', ['stapler', 'validate', file]);
}

/** What afterSign should do for this build: 'skip' (not macOS / not Developer ID), 'warn' (no login), or 'notarize'. */
function afterSignAction(platformName, env = process.env) {
  if (platformName !== 'darwin' && platformName !== 'mas') return { action: 'skip', reason: 'not a macOS build' };
  const plan = macSigningPlan(env);
  if (plan.mode !== 'developer-id') return { action: 'skip', reason: 'not signed with a Developer ID' };
  if (!plan.notarize) {
    if (env.AKRON_REQUIRE_NOTARIZE === '1') return { action: 'fail', reason: plan.warnings.join('; ') };
    return { action: 'warn', reason: plan.warnings.join('; ') };
  }
  return { action: 'notarize', method: plan.notarize };
}

exports.default = async function afterSign(context, deps = {}) {
  const env = deps.env || process.env;
  const step = afterSignAction(context.electronPlatformName, env);
  if (step.action === 'skip') return;
  if (step.action === 'fail') throw new Error(`[notarize] ${step.reason}`);
  if (step.action === 'warn') { console.warn(`[notarize] ${step.reason}`); return; }
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  notarizeApp(appPath, env, deps);
};

module.exports.notaryAuth = notaryAuth;
module.exports.redactSecrets = redactSecrets;

module.exports.notarizeFile = notarizeFile;
module.exports.notarizeApp = notarizeApp;
module.exports.stapleFile = stapleFile;
module.exports.afterSignAction = afterSignAction;
