'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 53, release machinery (19 Dec 2026): the CI publish step that could never pass the receiver is gone, the
// mirror verifies the signed checksum list with the pinned key, dist:store vendors the runtimes, a build server
// never ships the Store placeholder identity, the tag must match package.json, the updater never takes the .sig
// for the checksum list, notarytool's password never reaches a build log, and AKRON_TEST=1 alone no longer makes a
// directly run test trust the real home. Nothing here contacts Apple, GitHub or akroncode.dev.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
// The runner workflow copy lives in the website folder of the real home (read only; the test home is sealed).
const RUNNER = path.join(require('./helpers/seal-home').realHomeDir(), 'akron-website', '.github', 'release-runner', 'build.yml');

const hasRunner = fs.existsSync(RUNNER);
const wf = read('.github', 'workflows', 'build-desktop.yml');
const mirror = read('.github', 'workflows', 'mirror-latest.yml');

/** The text of one job in a workflow file. */
function jobBlock(text, name) {
  const at = text.indexOf(`\n  ${name}:\n`);
  assert.ok(at > 0, `job ${name}`);
  const body = text.slice(at + 1);
  const next = body.slice(1).search(/\n  [a-z-]+:\n/);
  return next >= 0 ? body.slice(0, next + 1) : body;
}

// ---------------------------------------------------------------- 1+2. the CI publish step is gone

test('1+2. the app workflow never publishes: no receiver login, no unsigned upload, only the bundle artifact', () => {
  const rel = jobBlock(wf, 'release');
  assert.doesNotMatch(wf, /AKRONCODE_RELEASE_HOST|AKRON_RELEASE_SSH_KEY|release_key|"publish \$\{GITHUB_REF_NAME\}"/);
  assert.doesNotMatch(wf, /gh workflow run mirror-latest\.yml|gh release create|softprops\/action-gh-release/);
  // Hunt 57 (20): every action is pinned to a commit SHA with its tag in a comment.
  assert.match(rel, /uses: actions\/upload-artifact@[0-9a-f]{40} # v4\n\s+with:\n\s+name: release-bundle-\$\{\{ github\.ref_name \}\}\n\s+retention-days: 1\n\s+path: artifacts\/\n\s+if-no-files-found: error/);
  assert.match(rel, /publishing happens from their machine, never here/);
  // the checksum list and release.json are still made for the bundle (the publish script adds latest*.yml and signs)
  assert.match(rel, /sha256sum \*\.dmg \*\.zip \*\.exe \*\.AppImage \*\.tar\.gz \*\.crx \*\.blockmap > SHA256SUMS\.txt/);
  assert.match(rel, /artifacts\/release\.json/);
  const perms = /\n    permissions:\n((?:      [^\n]*\n)+)/.exec(rel);
  assert.ok(perms, 'own permissions block');
  assert.match(perms[1], /contents: read/);
  assert.doesNotMatch(perms[1], /write/);
});

// ---------------------------------------------------------------- 3. the mirror verifies the signed list

function makeSignedRelease(dir, files, { privateKey, extraUnlisted = [], tamper = null } = {}) {
  const lines = [];
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body);
    lines.push(`${crypto.createHash('sha256').update(body).digest('hex')}  ${name}`);
  }
  for (const name of extraUnlisted) fs.writeFileSync(path.join(dir, name), 'unlisted');
  const sums = lines.join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt'), sums);
  fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt.sig'), crypto.sign(null, Buffer.from(sums), privateKey).toString('base64') + '\n');
  if (tamper) tamper(dir);
}

test('3. verify-sums.js: a throwaway Ed25519 pair signs a folder; the wrong key, a changed file, an unlisted file or a substring-only match is refused', () => {
  const vs = require('../scripts/release/verify-sums');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const other = crypto.generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const files = { 'AkronCode-9.9.9-arm64.zip': 'zip-bytes', 'AkronCode-9.9.9-arm64.zip.blockmap': 'map', 'latest-mac.yml': 'version: 9.9.9\n' };

  const good = tmp('vs-good-');
  makeSignedRelease(good, files, { privateKey });
  let r = vs.verifyReleaseDir(good, { publicKeyPem: pem });
  assert.deepEqual(r, { ok: true, problems: [], listed: Object.keys(files) });

  // the CLI, with the key from a file, exits 0; the pinned key refuses a list signed by the throwaway pair
  const keyFile = path.join(good, '..', `vs-key-${process.pid}.pem`);
  fs.writeFileSync(keyFile, pem);
  let p = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'release', 'verify-sums.js'), good, '--key', keyFile], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /signed by the release key; 3 listed files/);
  p = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'release', 'verify-sums.js'), good], { encoding: 'utf8' });
  assert.equal(p.status, 1);
  assert.match(p.stderr, /not signed by the release key/);
  fs.rmSync(keyFile, { force: true });

  // wrong key
  const wrong = tmp('vs-wrong-');
  makeSignedRelease(wrong, files, { privateKey: other.privateKey });
  r = vs.verifyReleaseDir(wrong, { publicKeyPem: pem });
  assert.equal(r.ok, false); assert.match(r.problems[0], /not signed by the release key/);

  // a file changed after signing
  const changed = tmp('vs-changed-');
  makeSignedRelease(changed, files, { privateKey, tamper: (d) => fs.writeFileSync(path.join(d, 'latest-mac.yml'), 'version: 1.0.0\n') });
  r = vs.verifyReleaseDir(changed, { publicKeyPem: pem });
  assert.deepEqual(r.problems, ['latest-mac.yml does not match SHA256SUMS.txt']);

  // an unlisted file in the folder (and the old substring bug: "X.zip" is NOT covered by "X.zip.blockmap")
  const unlisted = tmp('vs-unlisted-');
  makeSignedRelease(unlisted, { 'AkronCode-9.9.9-x64.zip.blockmap': 'map' }, { privateKey, extraUnlisted: ['AkronCode-9.9.9-x64.zip'] });
  r = vs.verifyReleaseDir(unlisted, { publicKeyPem: pem });
  assert.deepEqual(r.problems, ['AkronCode-9.9.9-x64.zip is not in the signed SHA256SUMS.txt']);
  assert.equal(vs.verifyReleaseDir(unlisted, { publicKeyPem: pem, allowUnlisted: ['AkronCode-9.9.9-x64.zip'] }).ok, true);

  // no signature at all, a missing list, a list that is not base64
  const unsigned = tmp('vs-unsigned-');
  makeSignedRelease(unsigned, files, { privateKey, tamper: (d) => fs.rmSync(path.join(d, 'SHA256SUMS.txt.sig')) });
  assert.match(vs.verifyReleaseDir(unsigned, { publicKeyPem: pem }).problems[0], /\.sig missing: the release is not signed/);
  assert.match(vs.verifyReleaseDir(tmp('vs-empty-'), { publicKeyPem: pem }).problems[0], /SHA256SUMS\.txt missing/);
  assert.equal(vs.verifySignature('x', '%%%not-base64', pem), false);
  assert.equal(vs.verifySignature('x', '', pem), false);
  // the default key is the one the app pins
  assert.equal(vs.verifyReleaseDir(good).ok, false);
  for (const d of [good, wrong, changed, unlisted, unsigned]) fs.rmSync(d, { recursive: true, force: true });
});

test('3. mirror-latest.yml: downloads and mirrors the .sig, runs verify-sums.js with the pinned key, and no longer matches names as substrings', () => {
  assert.match(mirror, /sparse-checkout: \|\n\s+scripts\/release\/verify-sums\.js\n\s+electron\/release-key\.js/);
  assert.match(mirror, /persist-credentials: false/);
  // The names it takes: the checksum list and its signature by their exact names, the macOS and Linux builds, and
  // nothing for Windows (owner, 24 Dec 2026: Windows comes from the Microsoft Store, no exe is handed out).
  const re = new RegExp(/\bre='([^']+)'/.exec(mirror)[1]);
  for (const name of ['SHA256SUMS.txt', 'SHA256SUMS.txt.sig', 'AkronCode-1.8.64-arm64.dmg', 'AkronCode-1.8.64-arm64.zip', 'AkronCode-1.8.64-arm64.dmg.blockmap',
    'AkronCode-1.8.64-linux-x86_64.AppImage', 'latest-mac.yml', 'latest-linux.yml', 'latest-linux-arm64.yml']) assert.ok(re.test(name), name);
  for (const name of ['AkronCode-1.8.64-win-setup-x64.exe', 'AkronCode-1.8.64-win-setup-arm64.exe', 'AkronCode-1.8.64-win-portable-x64.exe',
    'AkronCode-1.8.64-win-setup-x64.exe.blockmap', 'latest.yml', 'old-SHA256SUMS.txt', 'SHA256SUMS.txt.bak']) assert.ok(!re.test(name), name);
  assert.match(mirror, /grep -qx 'SHA256SUMS\.txt' want\.txt && grep -qx 'SHA256SUMS\.txt\.sig' want\.txt \|\|/);
  assert.match(mirror, /node "\$GITHUB_WORKSPACE\/scripts\/release\/verify-sums\.js" \./);
  assert.doesNotMatch(mirror, /grep -qF " \$f"|sha256sum --ignore-missing/);
  // the verification runs after every download and before the release is created
  const verify = mirror.indexOf('verify-sums.js" .');
  assert.ok(mirror.indexOf('fetch "$u"; done') < verify && verify < mirror.indexOf('gh release create'));
  assert.match(mirror, /fetch\(\) \{/, 'the download retry helper stays');
  // verify-sums.js reads the same key the updater pins
  assert.match(read('scripts', 'release', 'verify-sums.js'), /require\('\.\.\/\.\.\/electron\/release-key'\)\.RELEASE_PUBLIC_KEY_PEM/);
});

// ---------------------------------------------------------------- 4. dist:store vendors the runtimes

test('4. dist:store runs the same Windows vendor steps as dist:win before building', () => {
  const { scripts } = JSON.parse(read('package.json'));
  assert.equal(scripts['predist:store'], scripts['predist:win']);
  assert.match(scripts['predist:store'], /vendor-node\.js && node scripts\/vendor-git\.js && node scripts\/vendor-python\.js && node scripts\/vendor-ffmpeg\.js && node scripts\/vendor-lsp\.js/);
  assert.match(scripts['dist:store'], /^npm run build && electron-builder --win --config build\/electron-builder\.store\.cjs --publish never$/);
});

// ---------------------------------------------------------------- 5. a build server never ships the dev identity

test('5. store identity: AKRON_STORE_REQUIRE_IDENTITY=1 fails an incomplete identity; GITHUB_ACTIONS alone (tests, the public CI) and local builds keep the loud dev fallback', () => {
  const store = require('../scripts/release/store');
  const full = { AKRON_STORE_IDENTITY_NAME: 'AkronLogic.AkronCode', AKRON_STORE_PUBLISHER: 'CN=abc', AKRON_STORE_PUBLISHER_DISPLAY: 'AkronLogic' };
  for (const env of [{ AKRON_STORE_REQUIRE_IDENTITY: '1' }, { GITHUB_ACTIONS: 'true', AKRON_STORE_REQUIRE_IDENTITY: '1', AKRON_STORE_IDENTITY_NAME: 'AkronLogic.AkronCode' }]) {
    assert.throws(() => store.storeIdentity(env), /Microsoft Store identity incomplete: .*not set\. A Store package with the dev placeholder identity \(AkronLogic\.AkronCodeDev\) is never built on a build server/);
    assert.throws(() => store.storeBuildConfig({ win: {} }, env), /identity incomplete/);
    assert.throws(() => store.describeStorePlan(env), /identity incomplete/);
  }
  assert.equal(store.storeIdentity({ GITHUB_ACTIONS: 'true', ...full }).ready, true);
  assert.equal(store.storeBuildConfig({ win: {} }, { AKRON_STORE_REQUIRE_IDENTITY: '1', ...full }).appx.identityName, 'AkronLogic.AkronCode');
  const dev = store.storeIdentity({});
  assert.equal(dev.ready, false);
  assert.match(dev.warnings[0], /^DEV BUILD: /);
  assert.match(store.describeStorePlan({}).join('\n'), /NOT for Partner Center[\s\S]*WARNING: DEV BUILD/);
  assert.equal(store.identityRequired({}), false);
  assert.equal(store.identityRequired({ GITHUB_ACTIONS: 'true' }), false, 'a test run on a build server is not a Store build');
  assert.equal(store.storeIdentity({ GITHUB_ACTIONS: 'true' }).ready, false);
  assert.equal(store.identityRequired({ AKRON_STORE_REQUIRE_IDENTITY: '1' }), true);
});

test('5. the release runner sets AKRON_STORE_REQUIRE_IDENTITY in the Store step', { skip: !hasRunner && 'runner workflow copy not on this machine' }, () => {
  const runner = fs.readFileSync(RUNNER, 'utf8');
  const step = runner.slice(runner.indexOf('- name: Package Microsoft Store (AppX)'), runner.indexOf('ls -la release-store/*.appx'));
  assert.match(step, /AKRON_STORE_REQUIRE_IDENTITY: '1'/);
  assert.match(step, /electron-builder --win --config build\/electron-builder\.store\.cjs --publish never/);
});

// ---------------------------------------------------------------- 6. the tag must be package.json's version

const TAG_CHECK = /- name: The tag must be package\.json's version\n(?:\s+if: startsWith\(github\.ref, 'refs\/tags\/v'\)\n)?\s+shell: bash\n\s+env:\n\s+TAG: \$\{\{ (github\.ref_name|inputs\.tag) \}\}\n\s+run: \|\n\s+v="v\$\(node -p "require\('\.\/package\.json'\)\.version"\)"\n\s+\[ "\$v" = "\$TAG" \] \|\| \{ echo "::error::tag \$TAG does not match package\.json version \$v[^"]*"; exit 1; \}/;

test('6. both workflows stop early when the tag is not v + package.json version', () => {
  const t = jobBlock(wf, 'test');
  const m = TAG_CHECK.exec(t);
  assert.ok(m, 'app workflow has the tag check in the test job');
  assert.equal(m[1], 'github.ref_name');
  assert.match(t, /if: startsWith\(github\.ref, 'refs\/tags\/v'\)\n\s+shell: bash\n\s+env:\n\s+TAG:/, 'only on tag builds');
  assert.ok(t.indexOf('uses: actions/checkout@') < t.indexOf('The tag must be') && t.indexOf('The tag must be') < t.indexOf('npm ci'), 'right after the checkout, before any install');
  if (hasRunner) {
    const rt = jobBlock(fs.readFileSync(RUNNER, 'utf8'), 'test');
    const rm = TAG_CHECK.exec(rt);
    assert.ok(rm, 'runner workflow has the tag check');
    assert.equal(rm[1], 'inputs.tag');
    assert.ok(rt.indexOf('The tag must be') < rt.indexOf('npm ci'));
  }
  // the shell line itself does what it says
  const dir = tmp('tagchk-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.8.48' }));
  const line = 'v="v$(node -p "require(\'./package.json\').version")"; [ "$v" = "$TAG" ] || { echo "tag $TAG does not match package.json version $v"; exit 1; }; echo ok';
  const ok = spawnSync('bash', ['-c', line], { cwd: dir, env: { ...process.env, TAG: 'v1.8.48' }, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr); assert.equal(ok.stdout.trim(), 'ok');
  const bad = spawnSync('bash', ['-c', line], { cwd: dir, env: { ...process.env, TAG: 'v1.8.49' }, encoding: 'utf8' });
  assert.equal(bad.status, 1); assert.match(bad.stdout, /tag v1\.8\.49 does not match package\.json version v1\.8\.48/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 7. the updater never takes the .sig as the list

test('7. selectAssetForPlatform picks SHA256SUMS.txt, never SHA256SUMS.txt.sig, whatever the feed order', () => {
  const updater = require('../electron/updater');
  const mk = (names) => names.map((name) => ({ name, browser_download_url: `https://akroncode.dev/releases/download/v9.9.9/${name}` }));
  const sigFirst = mk(['SHA256SUMS.txt.sig', 'AkronCode-9.9.9-arm64.dmg', 'AkronCode-9.9.9-win-setup-x64.exe', 'AkronCode-9.9.9-linux-x86_64.AppImage', 'SHA256SUMS.txt']);
  for (const [platform, arch] of [['darwin', 'arm64'], ['win32', 'x64'], ['linux', 'x64']]) {
    const r = updater.selectAssetForPlatform(sigFirst, platform, arch);
    assert.ok(r.installer, `${platform} installer`);
    assert.equal(r.sumsAsset.name, 'SHA256SUMS.txt', `${platform}: the list, not its signature`);
  }
  // only the .sig in the feed: no list is better than the signature as the list
  const onlySig = mk(['SHA256SUMS.txt.sig', 'AkronCode-9.9.9-arm64.dmg']);
  assert.equal(updater.selectAssetForPlatform(onlySig, 'darwin', 'arm64').sumsAsset, null);
  // an oddly named list (other case / prefix) is still found when there is no exact one
  const odd = mk(['SHA256SUMS.txt.sig', 'sha256sums-release.txt', 'AkronCode-9.9.9-arm64.dmg']);
  assert.equal(updater.selectAssetForPlatform(odd, 'darwin', 'arm64').sumsAsset.name, 'sha256sums-release.txt');
  // the emulated-x64 fallback keeps the exact list too
  const emu = mk(['SHA256SUMS.txt.sig', 'AkronCode-9.9.9-win-setup-x64.exe', 'SHA256SUMS.txt']);
  const w = updater.selectAssetForPlatform(emu, 'win32', 'arm64');
  assert.equal(w.emulated, true); assert.equal(w.sumsAsset.name, 'SHA256SUMS.txt');
});

// ---------------------------------------------------------------- 8. notarytool's password never reaches a log

test('8. notarize: a keychain profile wins over the Apple ID password, and a failing command never shows the password', () => {
  const notarize = require('../scripts/release/notarize');
  const PW = 'abcd-efgh-ijkl-mnop';
  const appleId = { CSC_LINK: 'x', APPLE_ID: 'dev@example.test', APPLE_APP_SPECIFIC_PASSWORD: PW, APPLE_TEAM_ID: 'TEAM123456' };
  // keychain profile preferred when set
  const a = notarize.notaryAuth('apple-id', { ...appleId, APPLE_KEYCHAIN_PROFILE: 'akron-notary' });
  assert.deepEqual(a.args, ['--keychain-profile', 'akron-notary']);
  assert.deepEqual(notarize.notaryAuth('apple-id', { ...appleId, APPLE_KEYCHAIN_PROFILE: '  ' }).args, ['--apple-id', 'dev@example.test', '--password', PW, '--team-id', 'TEAM123456']);
  // a thrown exec error (execFileSync's "Command failed: <whole command line>") is redacted before it leaves notarizeFile
  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    const e = new Error(`Command failed: ${cmd} ${args.join(' ')}\nError: HTTP status code: 401`);
    e.cmd = `${cmd} ${args.join(' ')}`; e.stderr = `bad password ${PW}`; e.stdout = '';
    throw e;
  };
  let caught = null;
  try { notarize.notarizeFile('/out/a.zip', appleId, { exec, log: () => {} }); } catch (e) { caught = e; }
  assert.ok(caught, 'throws');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes(PW), 'the command itself still carries the password (notarytool has no other way to take it)');
  for (const k of ['message', 'stack', 'cmd', 'stderr']) assert.ok(!String(caught[k]).includes(PW), `${k} is redacted`);
  assert.match(caught.message, /--password \[redacted\] --team-id/);
  assert.match(caught.message, /HTTP status code: 401/, 'the rest of the error stays');
  // a rejected submission whose Apple log quotes the password is redacted too
  const exec2 = (cmd, args) => (args[1] === 'submit' ? '{"id":"sub-9","status":"Invalid"}' : `{"issues":[{"message":"password ${PW} rejected"}]}`);
  assert.throws(() => notarize.notarizeFile('/out/a.zip', appleId, { exec: exec2, log: () => {} }), (e) => /ended "Invalid" \(submission sub-9\)/.test(e.message) && !e.message.includes(PW) && e.message.includes('[redacted]'));
  // redactSecrets leaves an error alone when there is no password, and accepts non-Error values
  const plain = new Error('x'); assert.equal(notarize.redactSecrets(plain, {}), plain);
  assert.equal(notarize.redactSecrets('oops ' + PW, appleId).message, 'oops [redacted]');
});

// ---------------------------------------------------------------- 9. AKRON_TEST=1 alone is not a sealed home

const PROBE = "require('./test/helpers/seal-home'); const os = require('os'); console.log(JSON.stringify({ home: os.homedir(), data: process.env.AUTOBOT_HOME, seal: process.env.AKRON_TEST_SEAL || '' }))";
const probe = (env) => {
  const r = spawnSync(process.execPath, ['-e', PROBE], { cwd: ROOT, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim());
};

test('9. seal-home: AKRON_TEST=1 exported in a shell (no marker) still seals a directly run test', () => {
  const fakeReal = fs.realpathSync(tmp('akron-fake-real-'));
  try {
    fs.mkdirSync(path.join(fakeReal, '.autobot'), { recursive: true });
    const base = { ...process.env, AKRON_TEST: '1', HOME: fakeReal, USERPROFILE: fakeReal, AUTOBOT_HOME: path.join(fakeReal, '.autobot') };
    delete base.AKRON_TEST_SEAL;
    let got = probe(base);
    assert.ok(!path.resolve(got.home).startsWith(fakeReal) && got.home.includes('akron-test-direct-'), `home re-sealed (${got.home})`);
    assert.ok(!path.resolve(got.data).startsWith(fakeReal) && got.data.includes('akron-test-direct-'), `data re-sealed (${got.data})`);
    assert.ok(got.seal.endsWith('akron-test-sealed.json'), 'the direct seal leaves its own marker for child processes');
    // AKRON_TEST_KEEP_HOME=1 without a marker: sealed too
    got = probe({ ...base, AKRON_TEST_KEEP_HOME: '1' });
    assert.ok(got.data.includes('akron-test-direct-'), `keep-home without a marker is re-sealed (${got.data})`);
    // a marker that points nowhere, or has the wrong name: sealed
    got = probe({ ...base, AKRON_TEST_SEAL: path.join(fakeReal, 'akron-test-sealed.json') });
    assert.ok(got.data.includes('akron-test-direct-'), 'missing marker file');
    fs.writeFileSync(path.join(fakeReal, 'other.json'), '{}');
    got = probe({ ...base, AKRON_TEST_SEAL: path.join(fakeReal, 'other.json') });
    assert.ok(got.data.includes('akron-test-direct-'), 'wrong marker name');
    // a marker exists but the data folder is the real ~/.autobot (as the OS sees the real home): sealed
    const real = require('../test/helpers/seal-home').realHomeDir();
    fs.writeFileSync(path.join(fakeReal, 'akron-test-sealed.json'), '{}');
    got = probe({ ...base, AKRON_TEST_SEAL: path.join(fakeReal, 'akron-test-sealed.json'), AUTOBOT_HOME: path.join(real, '.autobot') });
    assert.ok(got.data.includes('akron-test-direct-'), 'real ~/.autobot is never trusted');
    // a marker exists, the data folder is elsewhere, but HOME is the real home: sealed
    got = probe({ ...base, AKRON_TEST_SEAL: path.join(fakeReal, 'akron-test-sealed.json'), HOME: real, USERPROFILE: real });
    assert.ok(got.data.includes('akron-test-direct-') && got.home !== real, 'the real HOME is never trusted');
  } finally { fs.rmSync(fakeReal, { recursive: true, force: true }); }
});

test('9. seal-home: the runner\'s marker (and only that) proves the seal; isSealed() states the rule', () => {
  const { isSealed, MARKER } = require('../test/helpers/seal-home');
  const root = fs.realpathSync(tmp('akron-marker-'));
  try {
    const marker = path.join(root, MARKER);
    fs.writeFileSync(marker, '{}');
    const realHome = path.join(root, 'real');
    const home = path.join(root, 'home');
    const ok = { AKRON_TEST: '1', AKRON_TEST_SEAL: marker, HOME: home, USERPROFILE: home, AUTOBOT_HOME: path.join(home, '.autobot') };
    assert.equal(isSealed(ok, realHome), true);
    assert.equal(isSealed({ ...ok, AKRON_TEST: '' }, realHome), false);
    assert.equal(isSealed({ ...ok, AKRON_TEST: 'yes' }, realHome), false, 'only the exact value the runner sets');
    assert.equal(isSealed({ ...ok, AKRON_TEST_SEAL: '' }, realHome), false);
    assert.equal(isSealed({ ...ok, AKRON_TEST_SEAL: path.join(root, 'nope', MARKER) }, realHome), false);
    assert.equal(isSealed({ ...ok, AKRON_TEST_SEAL: 'relative/' + MARKER }, realHome), false);
    assert.equal(isSealed({ ...ok, AUTOBOT_HOME: '' }, realHome), false);
    assert.equal(isSealed({ ...ok, AUTOBOT_HOME: path.join(realHome, '.autobot') }, realHome), false);
    assert.equal(isSealed({ ...ok, AUTOBOT_HOME: realHome }, realHome), false);
    assert.equal(isSealed({ ...ok, HOME: realHome, USERPROFILE: realHome }, realHome), false);
    assert.equal(isSealed({ ...ok, HOME: '', USERPROFILE: '' }, realHome), false);
    // keep-home: the real HOME is allowed on purpose, the data folder still has to be moved
    assert.equal(isSealed({ ...ok, AKRON_TEST_KEEP_HOME: '1', HOME: realHome, USERPROFILE: realHome }, realHome), true);
    assert.equal(isSealed({ ...ok, AKRON_TEST_KEEP_HOME: '1', HOME: realHome, USERPROFILE: realHome, AUTOBOT_HOME: path.join(realHome, '.autobot') }, realHome), false);
    // this very process, run through npm test, is sealed by the runner's marker (or sealed itself when run directly)
    assert.equal(isSealed(), true);
    assert.ok(fs.existsSync(process.env.AKRON_TEST_SEAL), 'the marker exists');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('9. scripts/run-tests.js writes the marker next to the temp home and passes it as AKRON_TEST_SEAL', () => {
  const src = read('scripts', 'run-tests.js');
  assert.match(src, /const MARKER = 'akron-test-sealed\.json';/);
  assert.match(src, /env\.AKRON_TEST_SEAL = marker;/);
  assert.match(src, /fs\.writeFileSync\(marker, [^\n]*\{ mode: 0o600 \}\)/);
  assert.match(read('test', 'helpers', 'seal-home.js'), /const MARKER = 'akron-test-sealed\.json';/);
  assert.doesNotMatch(read('test', 'helpers', 'seal-home.js'), /if \(process\.env\.AKRON_TEST\) return '';/);
});
