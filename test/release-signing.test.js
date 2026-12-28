require('./helpers/seal-home');
// Phase 1 install trust: macOS Developer ID + hardened runtime + notarization, Windows signing (Azure Trusted
// Signing or a certificate file), all decided from which secrets exist. With no secrets every build must stay
// exactly as before. Apple and Microsoft are never contacted: notarytool, stapler and codesign go through fakes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const signing = require('../scripts/release/signing');
const notarize = require('../scripts/release/notarize');
const base = JSON.parse(read('package.json')).build;

const MAC_CERT = { CSC_LINK: 'base64-p12', CSC_KEY_PASSWORD: 'pw', APPLE_TEAM_ID: 'TEAM123456' };
const MAC_API = { APPLE_API_KEY: '/keys/AuthKey_ABC.p8', APPLE_API_KEY_ID: 'ABC', APPLE_API_ISSUER: 'issuer-uuid' };
const MAC_APPLE_ID = { APPLE_ID: 'dev@example.test', APPLE_APP_SPECIFIC_PASSWORD: 'abcd-efgh-ijkl-mnop', APPLE_TEAM_ID: 'TEAM123456' };
const AZURE = {
  AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's', AZURE_TRUSTED_SIGNING_ENDPOINT: 'https://weu.codesigning.azure.net',
  AZURE_TRUSTED_SIGNING_ACCOUNT: 'akron', AZURE_TRUSTED_SIGNING_PROFILE: 'akron-public', AZURE_TRUSTED_SIGNING_PUBLISHER: 'Akron Logic',
};

test('no secrets: every platform keeps today\'s build (ad-hoc Mac, unsigned Windows, unsigned Linux)', () => {
  assert.deepStrictEqual(signing.macSigningPlan({}), { platform: 'mac', mode: 'adhoc', notarize: null, warnings: [] });
  assert.strictEqual(signing.winSigningPlan({}).mode, 'none');
  assert.strictEqual(signing.linuxGpgPlan({}).sign, false);
  // The CI config file is package.json "build", unchanged.
  assert.deepStrictEqual(signing.buildConfig(base, {}), base);
  assert.notStrictEqual(signing.buildConfig(base, {}), base, 'a copy, never the package.json object itself');
  assert.strictEqual(base.mac.identity, null, 'package.json keeps the ad-hoc Mac build for local npm run dist');
  // Empty values (GitHub passes unset secrets as "") count as absent.
  assert.deepStrictEqual(signing.buildConfig(base, { CSC_LINK: '', WIN_CSC_LINK: '  ', AKRON_GPG_PRIVATE_KEY: '' }), base);
  // CI's old --config.compression=normal now comes from AKRON_BUILD_COMPRESSION, and nothing else changes.
  const normal = signing.buildConfig(base, { AKRON_BUILD_COMPRESSION: 'normal' });
  assert.deepStrictEqual({ ...normal, compression: base.compression }, base);
  assert.strictEqual(normal.compression, 'normal');
});

test('build/electron-builder.signed.cjs is package.json "build" plus the signing the environment allows', () => {
  const cfgPath = require.resolve('../build/electron-builder.signed.cjs');
  delete require.cache[cfgPath];
  const saved = { ...process.env };
  try {
    for (const k of [...signing.WIN_AZURE, 'CSC_LINK', 'CSC_NAME', 'WIN_CSC_LINK', 'AKRON_BUILD_COMPRESSION']) delete process.env[k];
    assert.deepStrictEqual(require(cfgPath), base);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    delete require.cache[cfgPath];
  }
});

test('macOS: a Developer ID certificate turns on hardened runtime, entitlements and the notarize hook', () => {
  const env = { ...MAC_CERT, ...MAC_API };
  const plan = signing.macSigningPlan(env);
  assert.deepStrictEqual(plan, { platform: 'mac', mode: 'developer-id', notarize: 'api-key', warnings: [] });
  const cfg = signing.buildConfig(base, env);
  assert.strictEqual(cfg.mac.identity, 'TEAM123456', 'the team id picks the Developer ID out of the imported p12');
  assert.strictEqual(cfg.mac.hardenedRuntime, true);
  assert.strictEqual(cfg.mac.notarize, false, 'notarize.js runs notarytool itself');
  assert.strictEqual(cfg.mac.gatekeeperAssess, false);
  assert.strictEqual(cfg.mac.entitlements, 'build/entitlements.mac.plist');
  assert.strictEqual(cfg.mac.entitlementsInherit, 'build/entitlements.mac.inherit.plist');
  assert.strictEqual(cfg.afterSign, 'scripts/release/notarize.js');
  for (const k of ['NSMicrophoneUsageDescription', 'NSCameraUsageDescription', 'NSAppleEventsUsageDescription']) assert.ok(cfg.mac.extendInfo[k], k);
  // Everything else about the Mac build is untouched.
  assert.deepStrictEqual(cfg.mac.extraResources, base.mac.extraResources);
  assert.strictEqual(cfg.mac.artifactName, base.mac.artifactName);
  assert.deepStrictEqual(cfg.win, base.win);
  for (const f of [cfg.mac.entitlements, cfg.mac.entitlementsInherit, cfg.afterSign]) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
});

test('macOS: the notarytool login is chosen API key first, then Apple ID, then a keychain profile', () => {
  assert.strictEqual(signing.macNotaryMethod({ ...MAC_API, ...MAC_APPLE_ID }), 'api-key');
  assert.strictEqual(signing.macNotaryMethod(MAC_APPLE_ID), 'apple-id');
  assert.strictEqual(signing.macNotaryMethod({ APPLE_KEYCHAIN_PROFILE: 'akron' }), 'keychain-profile');
  assert.strictEqual(signing.macNotaryMethod({ APPLE_ID: 'x' }), null, 'a partial Apple ID login is no login');
  // A certificate without a login signs but warns, naming what is missing (and never a value).
  const p = signing.macSigningPlan({ ...MAC_CERT, APPLE_ID: 'dev@example.test' });
  assert.strictEqual(p.mode, 'developer-id');
  assert.strictEqual(p.notarize, null);
  assert.match(p.warnings[0], /NOT notarized: add APPLE_API_KEY \+ APPLE_API_KEY_ID \+ APPLE_API_ISSUER/);
  assert.match(p.warnings[0], /only APPLE_ID, APPLE_TEAM_ID set/);
  assert.doesNotMatch(p.warnings.join(' '), /dev@example\.test/);
  // A login without a certificate stays ad-hoc.
  const q = signing.macSigningPlan(MAC_API);
  assert.strictEqual(q.mode, 'adhoc');
  assert.match(q.warnings[0], /no Developer ID certificate/);
});

test('macOS: CSC_NAME (a Developer ID already in a Mac\'s keychain) works without CSC_LINK, prefix removed', () => {
  const cfg = signing.buildConfig(base, { CSC_NAME: 'Developer ID Application: Akron Logic (TEAM123456)' });
  assert.strictEqual(cfg.mac.identity, 'Akron Logic (TEAM123456)');
  assert.strictEqual(signing.buildConfig(base, { CSC_LINK: 'x' }).mac.identity, 'Developer ID Application');
});

test('AKRON_SIGNING_DISABLE=1 forces the unsigned path with secrets present', () => {
  const env = { ...MAC_CERT, ...MAC_API, ...AZURE, AKRON_GPG_PRIVATE_KEY: 'k', AKRON_SIGNING_DISABLE: '1' };
  assert.deepStrictEqual(signing.buildConfig(base, env), base);
  assert.strictEqual(signing.linuxGpgPlan(env).sign, false);
});

test('Windows: Azure Trusted Signing when all seven settings exist, else a PFX, else unsigned', () => {
  const az = signing.buildConfig(base, AZURE);
  assert.deepStrictEqual(az.win.azureSignOptions, { publisherName: 'Akron Logic', endpoint: 'https://weu.codesigning.azure.net', codeSigningAccountName: 'akron', certificateProfileName: 'akron-public' });
  assert.strictEqual(az.win.forceCodeSigning, true, 'a configured signer that fails stops the build');
  assert.deepStrictEqual(az.win.target, base.win.target);
  assert.deepStrictEqual(az.mac, base.mac);
  assert.ok(!('signtoolOptions' in az.win));

  const pfx = signing.buildConfig(base, { WIN_CSC_LINK: 'base64-pfx', WIN_CSC_KEY_PASSWORD: 'pw' });
  assert.deepStrictEqual(pfx.win.signtoolOptions, { signingHashAlgorithms: ['sha256'], rfc3161TimeStampServer: 'http://timestamp.digicert.com' });
  assert.strictEqual(pfx.win.forceCodeSigning, true);
  assert.strictEqual(signing.buildConfig(base, { WIN_CSC_LINK: 'x', WIN_PUBLISHER_NAME: 'Akron Logic' }).win.signtoolOptions.publisherName, 'Akron Logic');
  assert.ok(!JSON.stringify(pfx).includes('base64-pfx'), 'electron-builder reads WIN_CSC_LINK itself; it is never copied into the config');

  const half = { ...AZURE }; delete half.AZURE_CLIENT_SECRET;
  const p = signing.winSigningPlan({ ...half, WIN_CSC_LINK: 'x' });
  assert.strictEqual(p.mode, 'pfx');
  assert.match(p.warnings[0], /missing: AZURE_CLIENT_SECRET/);
  assert.strictEqual(signing.winSigningPlan(half).mode, 'none');
});

test('the signing summary names the mode per platform and never prints a secret', () => {
  const env = { ...MAC_CERT, ...MAC_APPLE_ID, ...AZURE, AKRON_GPG_PRIVATE_KEY: '-----BEGIN PGP PRIVATE KEY BLOCK-----x' };
  const lines = signing.summary(env).join('\n');
  assert.match(lines, /macOS: +Developer ID \+ hardened runtime, notarized \(apple-id\) and stapled/);
  assert.match(lines, /Windows: Azure Trusted Signing/);
  assert.match(lines, /Linux: +GPG detached signatures/);
  for (const v of ['base64-p12', 'abcd-efgh-ijkl-mnop', 'PGP PRIVATE', 'dev@example.test']) assert.ok(!lines.includes(v), v);
  assert.match(signing.summary({}).join('\n'), /ad-hoc \(no Developer ID secrets\)[\s\S]*unsigned \(no signing secrets\)[\s\S]*signing skipped/);
});

// ---------------------------------------------------------------- notarization (fake xcrun)
function fakeExec(answers = {}) {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'xcrun' && args[0] === 'notarytool' && args[1] === 'submit') return answers.submit || '{"id":"sub-1","status":"Accepted"}';
    if (cmd === 'xcrun' && args[0] === 'notarytool' && args[1] === 'log') return answers.log || '{"issues":[{"message":"The binary is not signed with a valid Developer ID certificate."}]}';
    return '';
  };
  return { exec, calls };
}
const quiet = () => {};

test('notarize: the app is zipped, submitted with --wait, stapled and validated (API key file)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notary-'));
  const { exec, calls } = fakeExec();
  const res = notarize.notarizeApp('/out/mac-arm64/Akron Code.app', { ...MAC_CERT, ...MAC_API }, { exec, tmpdir: tmp, log: quiet });
  assert.strictEqual(res.status, 'Accepted');
  assert.deepStrictEqual(calls.map((c) => c.slice(0, 3).join(' ')), ['ditto -c -k', 'xcrun notarytool submit', 'xcrun stapler staple', 'xcrun stapler validate']);
  assert.deepStrictEqual(calls[0].slice(3), ['--sequesterRsrc', '--keepParent', '/out/mac-arm64/Akron Code.app', calls[1][3]]);
  assert.deepStrictEqual(calls[1].slice(4), ['--key', '/keys/AuthKey_ABC.p8', '--key-id', 'ABC', '--issuer', 'issuer-uuid', '--wait', '--output-format', 'json']);
  assert.deepStrictEqual(calls[2], ['xcrun', 'stapler', 'staple', '/out/mac-arm64/Akron Code.app']);
  assert.deepStrictEqual(fs.readdirSync(tmp), [], 'the temporary zip folder is removed');
});

test('notarize: an API key given as text is written 0600 for notarytool and deleted afterwards', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notary-'));
  let seen = null;
  const exec = (cmd, args) => {
    if (args[1] === 'submit') {
      const keyFile = args[args.indexOf('--key') + 1];
      seen = { keyFile, body: fs.readFileSync(keyFile, 'utf8'), mode: fs.statSync(keyFile).mode & 0o777 };
      return '{"id":"s","status":"Accepted"}';
    }
    return '';
  };
  const key = '-----BEGIN PRIVATE KEY-----\nTESTONLY\n-----END PRIVATE KEY-----';
  notarize.notarizeFile('/out/x.dmg', { ...MAC_CERT, ...MAC_API, APPLE_API_KEY: key }, { exec, tmpdir: tmp, log: quiet });
  assert.match(seen.keyFile, /AuthKey_ABC\.p8$/);
  assert.strictEqual(seen.body, key + '\n');
  if (process.platform !== 'win32') assert.strictEqual(seen.mode, 0o600);
  assert.ok(!fs.existsSync(seen.keyFile));
  assert.deepStrictEqual(fs.readdirSync(tmp), []);
});

test('notarize: Apple ID login, and a rejected submission fails with Apple\'s log', () => {
  const { exec, calls } = fakeExec({ submit: '{"id":"sub-9","status":"Invalid"}' });
  assert.throws(() => notarize.notarizeFile('/out/a.zip', { ...MAC_CERT, ...MAC_APPLE_ID }, { exec, log: quiet }), /ended "Invalid" \(submission sub-9\)[\s\S]*not signed with a valid Developer ID/);
  assert.deepStrictEqual(calls[0].slice(4, 10), ['--apple-id', 'dev@example.test', '--password', 'abcd-efgh-ijkl-mnop', '--team-id', 'TEAM123456']);
  assert.deepStrictEqual(calls[1].slice(0, 4), ['xcrun', 'notarytool', 'log', 'sub-9']);
});

test('afterSign: skips Windows/Linux and ad-hoc builds, warns without a login, fails under AKRON_REQUIRE_NOTARIZE', async () => {
  assert.strictEqual(notarize.afterSignAction('win32', { ...MAC_CERT, ...MAC_API }).action, 'skip');
  assert.strictEqual(notarize.afterSignAction('darwin', {}).action, 'skip');
  assert.strictEqual(notarize.afterSignAction('darwin', MAC_CERT).action, 'warn');
  assert.strictEqual(notarize.afterSignAction('darwin', { ...MAC_CERT, AKRON_REQUIRE_NOTARIZE: '1' }).action, 'fail');
  assert.deepStrictEqual(notarize.afterSignAction('darwin', { ...MAC_CERT, ...MAC_API }), { action: 'notarize', method: 'api-key' });

  const { exec, calls } = fakeExec();
  const ctx = { electronPlatformName: 'darwin', appOutDir: '/out/mac-arm64', packager: { appInfo: { productFilename: 'Akron Code' } } };
  await notarize.default(ctx, { env: { ...MAC_CERT, ...MAC_API }, exec, log: quiet });
  assert.ok(calls.some((c) => c.join(' ') === 'xcrun stapler staple /out/mac-arm64/Akron Code.app'));
  await assert.rejects(notarize.default(ctx, { env: { ...MAC_CERT, AKRON_REQUIRE_NOTARIZE: '1' } }), /NOT notarized/);
  const none = fakeExec();
  await notarize.default({ ...ctx, electronPlatformName: 'linux' }, { env: { ...MAC_CERT, ...MAC_API }, exec: none.exec });
  assert.strictEqual(none.calls.length, 0);
});

test('the dmg is notarized and stapled only for a Developer ID build with a login; a failure only warns', () => {
  const { notarizeDmgIfConfigured } = require('../scripts/inject-mac-ext-folder.js');
  const a = fakeExec();
  assert.strictEqual(notarizeDmgIfConfigured('/r/A.dmg', {}, { exec: a.exec, log: quiet }), false);
  assert.strictEqual(notarizeDmgIfConfigured('/r/A.dmg', MAC_CERT, { exec: a.exec, log: quiet }), false);
  assert.strictEqual(notarizeDmgIfConfigured('/r/A.dmg', { ...MAC_CERT, ...MAC_API, AKRON_NOTARIZE_DMG: '0' }, { exec: a.exec, log: quiet }), false);
  assert.strictEqual(a.calls.length, 0);
  assert.strictEqual(notarizeDmgIfConfigured('/r/A.dmg', { ...MAC_CERT, ...MAC_API }, { exec: a.exec, log: quiet }), true);
  assert.deepStrictEqual(a.calls.map((c) => c.slice(0, 3).join(' ')), ['xcrun notarytool submit', 'xcrun stapler staple', 'xcrun stapler validate']);
  const bad = fakeExec({ submit: '{"status":"Invalid"}' });
  const warn = console.warn; console.warn = quiet;
  try { assert.strictEqual(notarizeDmgIfConfigured('/r/A.dmg', { ...MAC_CERT, ...MAC_API }, { exec: bad.exec, log: quiet }), false); } finally { console.warn = warn; }
  // The stapled dmg's checksum is what latest-mac.yml records: notarization runs before it is written.
  const src = read('scripts', 'inject-mac-ext-folder.js');
  assert.ok(src.indexOf('notarizeDmgIfConfigured(dmgOut)') > 0 && src.indexOf('notarizeDmgIfConfigured(dmgOut)') < src.indexOf('writeLatest(outDir, zipName, dmgName);'));
});

test('the disk image is packed with LZMA, which every Mac the app runs on can open', () => {
  const src = read('scripts', 'inject-mac-ext-folder.js');
  assert.match(src, /'-format', 'ULMO',/); // 386 MB for the 1.8.71 that has 803 MB as UDZO
  assert.ok(!/'UDZO'/.test(src));
  assert.match(read('docs', 'SYSTEM-REQUIREMENTS.md'), /macOS 13\.3 or later/); // ULMO needs 10.15
});

test('harden-fuses: Developer ID builds are left for electron-builder to sign; otherwise local identity or ad-hoc as before', () => {
  const { macSignStep } = require('../scripts/harden-fuses.js');
  assert.deepStrictEqual(macSignStep({ CSC_LINK: 'x' }, ''), { mode: 'developer-id', identity: null });
  assert.deepStrictEqual(macSignStep({}, '  1) ABC "Akron Code Local Signing"\n'), { mode: 'local', identity: 'Akron Code Local Signing' });
  assert.deepStrictEqual(macSignStep({ AKRON_SIGN_IDENTITY: 'Mine' }, '1) X "Mine"'), { mode: 'local', identity: 'Mine' });
  assert.deepStrictEqual(macSignStep({}, ''), { mode: 'adhoc', identity: '-' });
  const src = read('scripts', 'harden-fuses.js');
  // The ad-hoc / local path is unchanged: no hardened runtime, no timestamp there.
  const local = src.slice(src.indexOf("} else if (platform === 'darwin') {"), src.indexOf("console.log('[harden-fuses] Completed.')"));
  assert.doesNotMatch(local, /--options|--timestamp/);
  assert.match(local, /execFileSync\('codesign', \['--force', '--deep', '--sign', signAs, targetPath\]/);
});

test('entitlements: the main app and the inherited set are valid and hold exactly what Electron and the features need', () => {
  const keys = (f) => [...read('build', f).matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]).sort();
  assert.deepStrictEqual(keys('entitlements.mac.plist'), [
    'com.apple.security.automation.apple-events', 'com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation', 'com.apple.security.device.audio-input', 'com.apple.security.device.camera',
  ]);
  assert.deepStrictEqual(keys('entitlements.mac.inherit.plist'), [
    'com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory', 'com.apple.security.cs.disable-library-validation',
  ]);
  for (const f of ['entitlements.mac.plist', 'entitlements.mac.inherit.plist']) {
    const s = read('build', f);
    assert.doesNotMatch(s, /get-task-allow|com\.apple\.security\.app-sandbox/, `${f}: no debugger entitlement, no sandbox`);
    assert.strictEqual((s.match(/<true\/>/g) || []).length, keys(f).length);
  }
});

const ciFiles = [['.github', 'workflows', 'build-desktop.yml'], ['.github', 'release-runner', 'build.yml']].filter((p) => fs.existsSync(path.join(ROOT, ...p)));
test('CI packages with the signed config, and each platform only sees its own signing secrets', () => {
  for (const f of ciFiles) {
    const wf = read(...f);
    const name = f.join('/');
    assert.doesNotMatch(wf, /--config\.compression=normal/, `${name}: a config file cannot be mixed with --config.* overrides`);
    assert.strictEqual((wf.match(/npx electron-builder --config build\/electron-builder\.signed\.cjs/g) || []).length, 4, name);
    assert.match(wf, /AKRON_BUILD_COMPRESSION: normal/);
    assert.match(wf, /node scripts\/release\/signing\.js summary/);
    // Apple secrets only on the Mac job (electron-builder would try CSC_LINK on Windows too), Windows secrets only on Windows.
    for (const k of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_API_KEY', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
      assert.match(wf, new RegExp(`${k}: \\$\\{\\{ matrix\\.platform == 'mac' && secrets\\.${k} \\|\\| '' \\}\\}`), `${name} ${k}`);
    }
    for (const k of ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', ...signing.WIN_AZURE]) {
      assert.match(wf, new RegExp(`${k}: \\$\\{\\{ matrix\\.platform == 'win' && secrets\\.${k} \\|\\| '' \\}\\}`), `${name} ${k}`);
    }
    assert.doesNotMatch(wf, /CSC_LINK: \$\{\{ secrets\.CSC_LINK \}\}/, 'never unscoped');
    // A Developer ID build is checked for the hardened runtime and, when notarized, Gatekeeper.
    assert.match(wf, /grep -q 'flags=\.\*runtime'/);
    assert.match(wf, /xcrun stapler validate "\$APP_PATH" && spctl --assess --type execute -vv "\$APP_PATH"/);
  }
});

test('docs/SIGNING.md names every secret the code reads (names only)', () => {
  const md = read('docs', 'SIGNING.md');
  const names = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_NAME', ...signing.MAC_API_KEY, ...signing.MAC_APPLE_ID, 'WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'WIN_PUBLISHER_NAME',
    ...signing.WIN_AZURE, 'AKRON_GPG_PRIVATE_KEY', 'AKRON_GPG_PASSPHRASE', 'AKRON_GPG_KEY_ID', 'E2E_GATE', 'E2E_AI', 'AKRON_REQUIRE_NOTARIZE', 'AKRON_SIGNING_DISABLE'];
  for (const n of names) assert.ok(md.includes(`\`${n}\``), n);
  assert.doesNotMatch(md, /-----BEGIN/, 'no key material');
});
