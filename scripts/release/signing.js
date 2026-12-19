'use strict';
// Install trust (docs/ROADMAP-10.md Phase 1): which signing each platform gets, decided only from which
// secrets are present in the environment. No secret, no change: the macOS build stays ad-hoc (or the local
// "Akron Code Local Signing" identity, scripts/harden-fuses.js), Windows stays unsigned, Linux packages get no
// .asc. docs/SIGNING.md lists the secret names and what each one unlocks.
//
//   macOS    CSC_LINK (+ CSC_KEY_PASSWORD), or CSC_NAME for a Developer ID already in the keychain
//            notarization: APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (preferred), or
//                          APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, or APPLE_KEYCHAIN_PROFILE
//   Windows  Azure Trusted Signing: AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET,
//            AZURE_TRUSTED_SIGNING_ENDPOINT, AZURE_TRUSTED_SIGNING_ACCOUNT, AZURE_TRUSTED_SIGNING_PROFILE,
//            AZURE_TRUSTED_SIGNING_PUBLISHER; or a certificate file: WIN_CSC_LINK (+ WIN_CSC_KEY_PASSWORD)
//   Linux    AKRON_GPG_PRIVATE_KEY (+ AKRON_GPG_PASSPHRASE, AKRON_GPG_KEY_ID)
//
// AKRON_SIGNING_DISABLE=1 forces the unsigned path even when secrets are set (a quick test build).
// Nothing here prints or returns a secret's value: plans name variables only.

const has = (env, k) => typeof env[k] === 'string' && env[k].trim() !== '';
const missingOf = (env, keys) => keys.filter((k) => !has(env, k));

const MAC_API_KEY = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];
const MAC_APPLE_ID = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
const WIN_AZURE = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT',
  'AZURE_TRUSTED_SIGNING_ACCOUNT', 'AZURE_TRUSTED_SIGNING_PROFILE', 'AZURE_TRUSTED_SIGNING_PUBLISHER'];

const ENTITLEMENTS = 'build/entitlements.mac.plist';
const ENTITLEMENTS_INHERIT = 'build/entitlements.mac.inherit.plist';

// The hardened runtime refuses camera, microphone and Apple Events unless Info.plist says why
// (voice dictation, video calls in the browser panel, Computer Use's AppleScript).
const MAC_USAGE = {
  NSMicrophoneUsageDescription: 'Akron Code uses the microphone for voice dictation when you turn it on.',
  NSCameraUsageDescription: 'Akron Code uses the camera only when a page or tool you open asks for it.',
  NSAppleEventsUsageDescription: 'Akron Code controls other apps only when you ask it to use your computer.',
};

const disabled = (env) => env.AKRON_SIGNING_DISABLE === '1';

/** How notarytool signs in: 'api-key', 'apple-id', 'keychain-profile', or null. */
function macNotaryMethod(env) {
  if (!missingOf(env, MAC_API_KEY).length) return 'api-key';
  if (!missingOf(env, MAC_APPLE_ID).length) return 'apple-id';
  if (has(env, 'APPLE_KEYCHAIN_PROFILE')) return 'keychain-profile';
  return null;
}

/**
 * macOS: 'developer-id' when a Developer ID certificate is available (CSC_LINK in CI, CSC_NAME on a Mac
 * that has it in the keychain), else 'adhoc' (today's path; harden-fuses.js may still use the local
 * identity for stable TCC grants). notarize names the notarytool login, or null.
 */
function macSigningPlan(env = process.env) {
  const warnings = [];
  const method = macNotaryMethod(env);
  if (disabled(env)) return { platform: 'mac', mode: 'adhoc', notarize: null, warnings: ['AKRON_SIGNING_DISABLE=1: signing turned off'] };
  const cert = has(env, 'CSC_LINK') || has(env, 'CSC_NAME');
  if (!cert) {
    if (method) warnings.push('notarization secrets are set but there is no Developer ID certificate (CSC_LINK): the build stays ad-hoc');
    return { platform: 'mac', mode: 'adhoc', notarize: null, warnings };
  }
  if (!method) {
    const partial = [...MAC_API_KEY, ...MAC_APPLE_ID].filter((k) => has(env, k));
    warnings.push(`signed with Developer ID but NOT notarized: add ${MAC_API_KEY.join(' + ')} (or ${MAC_APPLE_ID.join(' + ')})${partial.length ? `; only ${partial.join(', ')} set` : ''}`);
  }
  return { platform: 'mac', mode: 'developer-id', notarize: method, warnings };
}

/** Windows: 'azure' (Trusted Signing), 'pfx' (WIN_CSC_LINK) or 'none'. */
function winSigningPlan(env = process.env) {
  const warnings = [];
  if (disabled(env)) return { platform: 'win', mode: 'none', warnings: ['AKRON_SIGNING_DISABLE=1: signing turned off'] };
  const azureMissing = missingOf(env, WIN_AZURE);
  if (!azureMissing.length) return { platform: 'win', mode: 'azure', warnings };
  if (azureMissing.length < WIN_AZURE.length) warnings.push(`Azure Trusted Signing is half set up, missing: ${azureMissing.join(', ')}`);
  if (has(env, 'WIN_CSC_LINK')) return { platform: 'win', mode: 'pfx', warnings };
  return { platform: 'win', mode: 'none', warnings };
}

/** Linux: detached GPG signatures and signed repository metadata when a private key is present. */
function linuxGpgPlan(env = process.env) {
  if (disabled(env)) return { platform: 'linux', sign: false, warnings: ['AKRON_SIGNING_DISABLE=1: signing turned off'] };
  const sign = has(env, 'AKRON_GPG_PRIVATE_KEY');
  return { platform: 'linux', sign, keyId: sign && has(env, 'AKRON_GPG_KEY_ID') ? env.AKRON_GPG_KEY_ID.trim() : null, passphrase: sign && has(env, 'AKRON_GPG_PASSPHRASE'), warnings: [] };
}

/** electron-builder `mac` settings for a Developer ID build; {} keeps today's ad-hoc build. */
function macBuilderOverrides(plan, env = process.env) {
  if (plan.mode !== 'developer-id') return {};
  return {
    // electron-builder finds "Developer ID Application: … (TEAM)" by this qualifier in the keychain it makes from CSC_LINK.
    // (electron-builder refuses the "Developer ID Application:" prefix in the name, so it is taken off.)
    identity: has(env, 'CSC_NAME') ? env.CSC_NAME.trim().replace(/^Developer ID Application:\s*/, '')
      : (has(env, 'APPLE_TEAM_ID') ? env.APPLE_TEAM_ID.trim() : 'Developer ID Application'),
    hardenedRuntime: true, // codesign --options runtime on every binary; @electron/osx-sign adds --timestamp
    gatekeeperAssess: false,
    entitlements: ENTITLEMENTS,
    entitlementsInherit: ENTITLEMENTS_INHERIT,
    // scripts/release/notarize.js (afterSign) runs notarytool and stapler itself.
    notarize: false,
  };
}

/** electron-builder `win` settings; {} keeps today's unsigned build. */
function winBuilderOverrides(plan, env = process.env) {
  if (plan.mode === 'azure') {
    return {
      azureSignOptions: {
        publisherName: env.AZURE_TRUSTED_SIGNING_PUBLISHER.trim(),
        endpoint: env.AZURE_TRUSTED_SIGNING_ENDPOINT.trim(),
        codeSigningAccountName: env.AZURE_TRUSTED_SIGNING_ACCOUNT.trim(),
        certificateProfileName: env.AZURE_TRUSTED_SIGNING_PROFILE.trim(),
      },
      forceCodeSigning: true, // a configured signer that fails must stop the build, not ship unsigned
    };
  }
  if (plan.mode === 'pfx') {
    // electron-builder reads WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD from the environment itself.
    return {
      signtoolOptions: {
        signingHashAlgorithms: ['sha256'],
        rfc3161TimeStampServer: 'http://timestamp.digicert.com',
        ...(has(env, 'WIN_PUBLISHER_NAME') ? { publisherName: env.WIN_PUBLISHER_NAME.trim() } : {}),
      },
      forceCodeSigning: true,
    };
  }
  return {};
}

const clone = (o) => JSON.parse(JSON.stringify(o));

/**
 * The full electron-builder configuration for this environment: package.json "build" plus the signing
 * settings the present secrets allow. With no secrets it equals package.json "build" (only
 * AKRON_BUILD_COMPRESSION, which CI sets to "normal", may change the compression).
 */
function buildConfig(base, env = process.env) {
  const cfg = clone(base);
  if (has(env, 'AKRON_BUILD_COMPRESSION')) cfg.compression = env.AKRON_BUILD_COMPRESSION.trim();
  const mac = macSigningPlan(env);
  const macO = macBuilderOverrides(mac, env);
  if (Object.keys(macO).length) {
    cfg.mac = { ...cfg.mac, ...macO, extendInfo: { ...MAC_USAGE, ...((cfg.mac && cfg.mac.extendInfo) || {}) } };
    cfg.afterSign = 'scripts/release/notarize.js';
  }
  const winO = winBuilderOverrides(winSigningPlan(env), env);
  if (Object.keys(winO).length) cfg.win = { ...cfg.win, ...winO };
  return cfg;
}

/** One line per platform for the CI log: names only, never values. */
function summary(env = process.env) {
  const mac = macSigningPlan(env);
  const win = winSigningPlan(env);
  const lin = linuxGpgPlan(env);
  const lines = [
    `macOS:   ${mac.mode === 'developer-id' ? `Developer ID + hardened runtime${mac.notarize ? `, notarized (${mac.notarize}) and stapled` : ', not notarized'}` : 'ad-hoc (no Developer ID secrets)'}`,
    `Windows: ${win.mode === 'azure' ? 'Azure Trusted Signing' : win.mode === 'pfx' ? 'certificate file (WIN_CSC_LINK)' : 'unsigned (no signing secrets)'}`,
    `Linux:   ${lin.sign ? 'GPG detached signatures + signed apt/rpm metadata' : 'unsigned packages (no AKRON_GPG_PRIVATE_KEY): signing skipped'}`,
  ];
  for (const w of [...mac.warnings, ...win.warnings, ...lin.warnings]) lines.push(`warning: ${w}`);
  return lines;
}

module.exports = {
  macSigningPlan, winSigningPlan, linuxGpgPlan, macNotaryMethod,
  macBuilderOverrides, winBuilderOverrides, buildConfig, summary,
  MAC_API_KEY, MAC_APPLE_ID, WIN_AZURE, MAC_USAGE, ENTITLEMENTS, ENTITLEMENTS_INHERIT,
};

if (require.main === module) {
  const cmd = process.argv[2] || 'summary';
  if (cmd === 'summary') {
    for (const l of summary(process.env)) console.log(l);
    // AKRON_REQUIRE_SIGNING=mac|win|linux (comma list) makes a release fail instead of shipping unsigned.
    // In CI each job checks only its own platform (AKRON_SIGNING_PLATFORM).
    const here = process.env.AKRON_SIGNING_PLATFORM;
    const need = String(process.env.AKRON_REQUIRE_SIGNING || '').split(',').map((s) => s.trim()).filter((p) => p && (!here || p === here));
    const bad = need.filter((p) => (p === 'mac' && !(macSigningPlan().mode === 'developer-id' && macSigningPlan().notarize))
      || (p === 'win' && winSigningPlan().mode === 'none') || (p === 'linux' && !linuxGpgPlan().sign));
    if (bad.length) { console.error(`signing required but not configured for: ${bad.join(', ')} (docs/SIGNING.md)`); process.exit(1); }
  } else {
    console.error('usage: node scripts/release/signing.js summary');
    process.exit(2);
  }
}
