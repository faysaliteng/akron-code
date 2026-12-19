'use strict';
// Microsoft Store build of Akron Code (owner decision, 19 Dec 2026): the Store signs MSIX/AppX packages itself
// after certification, so a Store listing needs no code-signing certificate of ours. This module is the pure
// part: the electron-builder configuration for `npm run dist:store` / build/electron-builder.store.cjs, built
// from package.json "build" with the Windows targets replaced by AppX and every signing setting removed (the
// package is uploaded unsigned; Partner Center refuses a package whose identity differs from the reserved one).
//
// Partner Center → the app → Product management → Product identity gives the three values:
//   AKRON_STORE_IDENTITY_NAME      Package/Identity/Name            e.g. AkronLogic.AkronCode
//   AKRON_STORE_PUBLISHER          Package/Identity/Publisher       e.g. CN=12345678-90ab-cdef-1234-567890abcdef
//   AKRON_STORE_PUBLISHER_DISPLAY  Package/Properties/PublisherDisplayName
//   AKRON_STORE_DISPLAY_NAME       optional: the Store name reserved in Partner Center (default "Akron Code")
// Without them a DEV package with a placeholder identity is built: it can be installed on a test machine after
// signing it with a self-signed certificate (docs/SIGNING.md), but the Store will not take it.
//
// Inside the app, a Store copy is recognised by Electron's `process.windowsStore` (electron/updater.js): the
// in-app updater is off there, because updates come from the Store.

const STORE_ENV = ['AKRON_STORE_IDENTITY_NAME', 'AKRON_STORE_PUBLISHER', 'AKRON_STORE_PUBLISHER_DISPLAY'];
const DEV_IDENTITY = Object.freeze({
  identityName: 'AkronLogic.AkronCodeDev',
  publisher: 'CN=AkronLogic Dev',
  publisherDisplayName: 'AkronLogic (dev build)',
});
const STORE_ARTIFACT = 'AkronCode-${version}-store-${arch}.${ext}'; // eslint-disable-line no-template-curly-in-string

const has = (env, k) => typeof env[k] === 'string' && env[k].trim() !== '';

/**
 * Hunt 53: with AKRON_STORE_REQUIRE_IDENTITY=1 (the release runner's Store step sets it) the identity must be
 * complete; a pipeline with one unset secret used to build and upload a package named AkronLogic.AkronCodeDev with
 * only a warning in the log. The gate is the build step's explicit opt-in, not GITHUB_ACTIONS: the config module is
 * also loaded by the test suite, and the public CI (which never builds the Store package) failed 1.8.49's build on it.
 * The dev fallback stays for every other build, where it says so loudly.
 */
const identityRequired = (env) => env.AKRON_STORE_REQUIRE_IDENTITY === '1';

/** The package identity for this build: the Partner Center values, or the dev placeholder with a warning. */
function storeIdentity(env = process.env) {
  const missing = STORE_ENV.filter((k) => !has(env, k));
  if (missing.length) {
    if (identityRequired(env)) {
      throw new Error(`Microsoft Store identity incomplete: ${missing.join(', ')} not set. A Store package with the dev placeholder identity (${DEV_IDENTITY.identityName}) is never built on a build server; set the three AKRON_STORE_* secrets (docs/SIGNING.md) or build without the Store step.`);
    }
    return {
      ready: false,
      missing,
      ...DEV_IDENTITY,
      warnings: [`DEV BUILD: Microsoft Store identity not set (${missing.join(', ')}): a dev package with the placeholder identity ${DEV_IDENTITY.identityName} is built; Partner Center will refuse it`],
    };
  }

  const publisher = env.AKRON_STORE_PUBLISHER.trim();
  const warnings = [];
  if (!/^CN=/.test(publisher)) warnings.push('AKRON_STORE_PUBLISHER should be the whole Package/Identity/Publisher value from Partner Center, which starts with CN=');
  return {
    ready: true,
    missing: [],
    identityName: env.AKRON_STORE_IDENTITY_NAME.trim(),
    publisher,
    publisherDisplayName: env.AKRON_STORE_PUBLISHER_DISPLAY.trim(),
    warnings,
  };
}

// electron-builder `win` keys that only make sense for a signed NSIS/portable build.
const WIN_SIGNING_KEYS = ['sign', 'signtoolOptions', 'azureSignOptions', 'certificateFile', 'certificatePassword', 'certificateSubjectName', 'certificateSha1', 'publisherName', 'signingHashAlgorithms', 'rfc3161TimeStampServer', 'timeStampServer', 'verifyUpdateCodeSignature', 'signAndEditExecutable', 'signDlls'];

/** package.json "build" turned into the Store build: AppX for x64 and arm64, unsigned, Partner Center identity. */
function storeBuildConfig(base, env = process.env) {
  const cfg = JSON.parse(JSON.stringify(base && typeof base === 'object' ? base : {}));
  const id = storeIdentity(env);
  if (has(env, 'AKRON_BUILD_COMPRESSION')) cfg.compression = env.AKRON_BUILD_COMPRESSION.trim();
  const win = { ...(cfg.win || {}) };
  for (const k of WIN_SIGNING_KEYS) delete win[k];
  win.target = [{ target: 'appx', arch: ['x64', 'arm64'] }];
  win.artifactName = STORE_ARTIFACT;
  cfg.win = win;
  delete cfg.nsis;
  delete cfg.portable;
  cfg.forceCodeSigning = false; // the Store signs after certification
  // Its own output folder: the website bundle collects release/*, and the .appx must never land there.
  cfg.directories = { ...(cfg.directories || {}), output: 'release-store' };
  cfg.appx = {
    identityName: id.identityName,
    publisher: id.publisher,
    publisherDisplayName: id.publisherDisplayName,
    applicationId: 'AkronCode',
    // Must equal a name reserved in Partner Center (the Store refuses the package otherwise). "Akron Code" was taken,
    // so the listing is "Akron Code App" (19 Dec 2026); the app's own window title stays "Akron Code".
    displayName: has(env, 'AKRON_STORE_DISPLAY_NAME') ? env.AKRON_STORE_DISPLAY_NAME.trim() : 'Akron Code',
    backgroundColor: '#0f1115',
    languages: ['en-US'],
    showNameOnTiles: true,
    electronUpdaterAware: false, // updates come from the Store, never from electron-updater
    setBuildNumber: false,
    artifactName: STORE_ARTIFACT,
  };
  return cfg;
}

/** Lines for the build log. */
function describeStorePlan(env = process.env) {
  const id = storeIdentity(env);
  const lines = [`Microsoft Store package: ${id.ready ? `identity ${id.identityName} (${id.publisherDisplayName})` : 'DEV identity (Partner Center values not set): NOT for Partner Center'}; unsigned, the Store signs it after certification`];
  for (const w of id.warnings) lines.push(`WARNING: ${w}`);

  return lines;
}

module.exports = { STORE_ENV, DEV_IDENTITY, STORE_ARTIFACT, WIN_SIGNING_KEYS, identityRequired, storeIdentity, storeBuildConfig, describeStorePlan };

