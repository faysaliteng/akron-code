'use strict';
require('./helpers/seal-home');
// Apple's signature (scripts/mac-sign.js, scripts/mac-sign-notarize.sh, docs/SIGNING.md), without Apple and without a
// certificate: small made-up apps, signed ad hoc. For the whole way `security`, `xcrun` and `spctl` are stand-ins, and
// `codesign` is the real one behind a stand-in that says a certificate where there is none. No keychain is touched,
// nothing is sent. The signer itself is the same file as in SwoopDive, whose tests go through every fault it can find.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const ROOT = path.join(__dirname, '..');
const signer = require('../scripts/mac-sign');
const config = require('../scripts/mac-sign.config');
const seal = require('../scripts/tauri/seal');
const VERSION = require('../package.json').version;
const clang = process.platform === 'darwin' && cp.spawnSync('/usr/bin/xcrun', ['--find', 'clang'], { stdio: 'ignore' }).status === 0;
const mac = { skip: clang ? false : 'a Mac with its command line tools only' };
const SHA = 'A'.repeat(40);
const NAME = 'Developer ID Application: A Made-up Name (TEAM123456)';
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const folder = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron sign '))); made.push(d); return d; };
const quiet = { log() {} };

let built = null; // one program and one library, made once
function program() {
  if (built) return built;
  const d = folder();
  const make = (...args) => cp.execFileSync('/usr/bin/xcrun', ['clang', ...args], { cwd: d, stdio: 'ignore' });
  fs.writeFileSync(path.join(d, 'l.c'), 'int f(void){return 7;}\n');
  fs.writeFileSync(path.join(d, 'm.c'), 'int main(void){return 0;}\n');
  make('-o', 'm', 'm.c');
  make('-dynamiclib', '-o', 'l.dylib', 'l.c');
  built = { m: path.join(d, 'm'), l: path.join(d, 'l.dylib') };
  return built;
}
/** The program of the app, with the digest of its files in it, as src-tauri/build.rs puts it there. */
function shell(digest, to) {
  const d = folder(); fs.writeFileSync(path.join(d, 's.c'), `#include <stdio.h>\nint main(void){puts("${digest}");return 0;}\n`);
  cp.execFileSync('/usr/bin/xcrun', ['clang', '-o', to, 's.c'], { cwd: d, stdio: 'ignore' });
}
const PROGRAMS = ['Contents/MacOS/Akron Code', 'Contents/MacOS/akron-node', 'Contents/Resources/runtimes/node/bin/node',
  'Contents/Resources/runtimes/python/bin/python3.12', 'Contents/Resources/runtimes/git/bin/git', 'Contents/Resources/runtimes/git/libexec/git-core/git-credential-manager', 'Contents/Resources/computer-helper/akron-computer-helper'];
/** An app with the programs of the real one at the same places. Nothing in it is signed by us. */
function app(at, version = VERSION) {
  const { m, l } = program();
  const put = (from, to) => { fs.mkdirSync(path.dirname(path.join(at, to)), { recursive: true }); fs.copyFileSync(from, path.join(at, to)); };
  const info = (dir, name, id) => fs.writeFileSync(path.join(at, dir, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>${name}</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`);
  for (const p of PROGRAMS) put(m, p);
  put(l, 'Contents/Resources/app/node_modules/node-pty/build/Release/pty.node');
  put(m, 'Contents/Resources/app/node_modules/node-pty/build/Release/spawn-helper');
  fs.writeFileSync(path.join(at, 'Contents/Resources/app/main.js'), 'the back end');
  info('Contents', 'Akron Code', 'dev.akroncode.signtest');
  fs.symlinkSync('python3.12', path.join(at, 'Contents/Resources/runtimes/python/bin/python3'));
  fs.writeFileSync(path.join(at, 'Contents/Resources/version.txt'), version);
  shell(seal.write(path.join(at, 'Contents/Resources/app'), path.join(at, 'Contents/Resources/app.seal'), path.join(folder(), 'seal.txt')).digest, path.join(at, 'Contents/MacOS/Akron Code'));
  return at;
}
/** All of a folder in one number: names, contents, rights, links. Two that are equal have the same signatures, down to the last byte. */
function all(dir) {
  const h = crypto.createHash('sha256');
  const go = (rel) => {
    for (const n of fs.readdirSync(path.join(dir, rel)).sort()) {
      const p = path.join(rel, n); const f = path.join(dir, p); const s = fs.lstatSync(f);
      h.update(`${p}\0${s.mode}\0`);
      if (s.isSymbolicLink()) h.update(fs.readlinkSync(f)); else if (s.isDirectory()) go(p); else h.update(fs.readFileSync(f));
    }
  };
  go('');
  return h.digest('hex');
}
const faults = (a) => signer.check(a, { adhoc: true }).bad.map((x) => `${x.file}: ${x.why}`);

test('each program may do what it needs and no more, with the reason beside it', { skip: process.platform !== 'darwin' && 'plutil is a Mac\'s' }, () => {
  const p = (rel, type = 2) => Object.keys(signer.rights({ rel, type })).map((k) => k.replace('com.apple.security.', '')).sort();
  const T = 'Contents/Resources/runtimes';
  assert.deepStrictEqual(p(''), ['automation.apple-events', 'device.audio-input']);
  assert.deepStrictEqual(p('Contents/MacOS/akron-node'), ['cs.allow-jit'], 'the back end');
  assert.deepStrictEqual(p(`${T}/node/bin/node`), ['cs.allow-jit', 'cs.disable-library-validation'], 'native modules of the user\'s projects');
  assert.deepStrictEqual(p(`${T}/python/bin/python3.12`), ['cs.disable-library-validation'], 'what the user installs with pip');
  assert.deepStrictEqual(p(`${T}/git/libexec/git-core/git-credential-manager`), ['cs.allow-jit'], 'a .NET program');
  for (const none of [`${T}/git/bin/git`, `${T}/git/libexec/git-core/git-lfs`, 'Contents/Resources/computer-helper/akron-computer-helper', 'Contents/Resources/app/node_modules/node-pty/build/Release/spawn-helper']) assert.deepStrictEqual(p(none), [], none);
  assert.deepStrictEqual(p('', 6), [], 'a library has none of its own');
  for (const [, f] of config.entitlements) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(t, /get-task-allow|[^\x00-\x7f]/); // eslint-disable-line no-control-regex
    assert.strictEqual((t.match(/<key>/g) || []).length, (t.match(/-->\s*<key>/g) || []).length, `${f}: a reason above each`);
  }
  assert.deepStrictEqual(Object.keys(config.usage), ['NSMicrophoneUsageDescription', 'NSAppleEventsUsageDescription']);
});

test('a signature changes program files of the sealed app part: the seal is renewed with it, and for nothing else', mac, () => {
  const a = app(path.join(folder(), 'Akron Code.app')); const at = (n) => path.join(a, 'Contents', n); const digest = () => cp.execFileSync(at('MacOS/Akron Code'), { encoding: 'utf8' }).trim();
  const before = digest(); assert.deepStrictEqual(seal.faults(a), []);
  // Signed by hand, without the renewal, the app would not start: this is what the check has to see.
  cp.execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', at('Resources/app/node_modules/node-pty/build/Release/pty.node')], { stdio: 'ignore' });
  assert.deepStrictEqual(seal.faults(a), ['node_modules/node-pty/build/Release/pty.node is not the file in app.seal: the app would not start']);
  signer.sign(a, '-', quiet);
  assert.deepStrictEqual(seal.faults(a), []); assert.deepStrictEqual(faults(a), []); assert.notStrictEqual(digest(), before);
  assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(at('Resources/app.seal'))).digest('hex'), digest(), 'the program and its list belong together');
  for (const [change, name] of [[() => fs.appendFileSync(at('Resources/app/main.js'), '!'), 'main.js'], [() => fs.writeFileSync(at('Resources/app/more.js'), 'x'), 'more.js']]) {
    change(); assert.ok(faults(a).some((f) => f.includes(`${name} `) && /would not start/.test(f)));
    const was = fs.readFileSync(at('Resources/app.seal'), 'utf8'); assert.throws(() => signer.sign(a, '-', quiet), new RegExp(`changed after it was built.*${name}`)); assert.strictEqual(fs.readFileSync(at('Resources/app.seal'), 'utf8'), was, 'nothing is sealed that was changed');
  }
});

test('a made-up Akron Code is signed from the inside out; a renamed or unsigned program is named', mac, () => {
  const a = app(path.join(folder(), 'Akron Code.app'));
  assert.ok(faults(a).length > 7);
  signer.sign(a, '-', quiet);
  assert.deepStrictEqual(faults(a), []);
  assert.strictEqual(signer.parts(a).at(-1).rel, '');
  const node = path.join(a, 'Contents/Resources/runtimes/node/bin/node');
  cp.execFileSync('/usr/bin/codesign', ['--remove-signature', node]);
  assert.ok(faults(a).some((f) => /runtimes\/node\/bin\/node: .*not signed/.test(f)));
  fs.renameSync(node, `${node}22`);
  assert.ok(faults(a).some((f) => /build\/apple\/node\.plist: no program in the app fits its rule/.test(f)));
});

test('a tool that the app fetches when it is needed may be missing in the package; no other may', mac, () => {
  const rule = (id) => require('../scripts/mac-sign.config').entitlements.find(([, file]) => file === `build/apple/${id}.plist`)[2];
  const a = app(path.join(folder(), 'Akron Code.app')); const list = path.join(a, 'Contents/Resources/app/electron/parts.json'); const tool = path.join(a, 'Contents/Resources/runtimes/node');
  const arch = cp.execFileSync('lipo', ['-archs', path.join(a, 'Contents/MacOS/Akron Code')], { encoding: 'utf8' }).trim() === 'arm64' ? 'arm64' : 'x64';
  const say = (parts) => { fs.mkdirSync(path.dirname(list), { recursive: true }); fs.writeFileSync(list, JSON.stringify({ parts })); };
  assert.equal(rule('node')(a), false, 'no list');
  say({ node: { [`darwin-${arch}`]: { file: 'x' } } }); assert.equal(rule('node')(a), false, 'packed all the same: then it has to fit its rule');
  fs.renameSync(tool, `${tool}-away`); assert.equal(rule('node')(a), true); assert.equal(rule('python')(a), false);
  say({ node: { 'win32-x64': { file: 'x' } } }); assert.equal(rule('node')(a), false, 'no download for a Mac');
  assert.equal(require('../scripts/mac-sign.config').entitlements.find(([, file]) => file === 'build/apple/backend.plist')[2], undefined, 'the back end is always in the app');
});

test('the bundled Python comes with compiled files that it never writes anew inside the app', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/vendor-python.js'), 'utf8');
  assert.match(src, /'--invalidation-mode', 'unchecked-hash'/);
  assert.ok(src.indexOf('compileOnce(stage, t)') > src.indexOf("'pip', 'install'"), 'after the packages are in');
  assert.match(src, /if \(ready\(t\)\) \{ if \(native\) compileOnce\(DEST, t\);/, 'also a folder that an earlier version of the script made');
});

/** Stand-ins at the front of PATH; what they are called with is written down. */
function standins(dir) {
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin); const calls = path.join(dir, 'calls'); fs.writeFileSync(calls, '');
  const tool = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\nprintf '%s\\n' "${name} $*" >> '${calls}'\n${body}\n`, { mode: 0o755 });
  return { bin, tool, calls: () => fs.readFileSync(calls, 'utf8').trim().split('\n') };
}
// The real codesign, ad hoc; asked for what it sees, it says that the made-up certificate did it.
const AS_APPLE = `a=(); for x; do case "$x" in ${SHA}) x=- ;; --timestamp) x=--timestamp=none ;; esac; a+=("$x"); done; case "$1" in -dvv*) /usr/bin/codesign "\${a[@]}" 2> >(sed -e 's/^Signature=adhoc$/Authority=${NAME}\\nTimestamp=26 Dec 2026/' -e 's/^TeamIdentifier=not set$/TeamIdentifier=TEAM123456/' >&2); r=$?; sleep 0.05; exit $r ;; esac; exec /usr/bin/codesign "\${a[@]}"`;

test('the whole way with stand-ins for Apple: latest-mac.yml has the checksums of the files as they are handed out', mac, () => {
  const dir = folder(); const a = app(path.join(dir, 'Akron Code.app')); const was = all(a); const out = path.join(dir, 'done');
  const s = standins(dir);
  s.tool('security', `echo '  1) ${SHA} "${NAME}"'`);
  s.tool('codesign', AS_APPLE);
  s.tool('spctl', 'echo "accepted" >&2; echo "source=Notarized Developer ID" >&2');
  s.tool('xcrun', 'for last; do :; done; case "$1 $2" in "notarytool submit") echo \'{"id":"0-1","status":"Accepted"}\' ;; "notarytool log") echo \'{"status":"Accepted","issues":null}\' > "$last" ;; "stapler staple") if [ -d "$last" ]; then echo ticket > "$last/Contents/CodeResources"; else echo ticket > "$last.ticket"; fi ;; esac');
  const env = { ...process.env, PATH: `${s.bin}:${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin` };
  for (const k of ['NOTARY_PROFILE', 'MAC_SIGN_TEAM', 'NODE_TEST_CONTEXT']) delete env[k];
  const r = cp.spawnSync('/bin/bash', [path.join(ROOT, 'scripts/mac-sign-notarize.sh'), a, '--out', out], { encoding: 'utf8', timeout: 200000, env });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(all(a), was, 'what it was given stays as it was');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const files = [`AkronCode-${VERSION}-${arch}.dmg`, `AkronCode-${VERSION}-${arch}.zip`];
  assert.deepStrictEqual(fs.readdirSync(out).filter((f) => !/^notary-/.test(f)).sort(), [...files, 'latest-mac.yml']);
  const yml = fs.readFileSync(path.join(out, 'latest-mac.yml'), 'utf8');
  for (const f of files) assert.ok(yml.includes(crypto.createHash('sha512').update(fs.readFileSync(path.join(out, f))).digest('base64')), f);
  const got = path.join(dir, 'got'); fs.mkdirSync(got); cp.execFileSync('/usr/bin/ditto', ['-x', '-k', path.join(out, files[1]), got]);
  assert.ok(fs.existsSync(path.join(got, 'Akron Browser Bot', 'manifest.json')) && fs.existsSync(path.join(got, 'Akron Code.app/Contents/CodeResources')), 'the extension beside the app, the ticket in it');
  cp.execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path.join(got, 'Akron Code.app')]);
  assert.match(fs.readFileSync(path.join(got, 'Akron Code.app/Contents/Info.plist'), 'utf8'), /NSAppleEventsUsageDescription/);
  assert.doesNotMatch(s.calls().join('\n'), /--password|--apple-id|--key /);
});

// The updater of the version that is running puts the new app in place. AKRON_TEST_UPDATER: the electron/updater.js of a
// published version, to see that it takes a signed one (1.8.70 was tried so on 26 Dec 2026).
function update(zip, target, tools) {
  const file = require.resolve(process.env.AKRON_TEST_UPDATER ? path.resolve(process.env.AKRON_TEST_UPDATER) : '../electron/updater');
  const real = cp.spawn; let job = null;
  cp.spawn = (...x) => { job = x; return { unref() {}, on() { return this; } }; };
  delete require.cache[file];
  try {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
    assert.strictEqual(require(file).applyUpdate(zip, { platform: 'darwin', appBundlePath: target, expectSha256: sha, pid: 999999 }).strategy, 'mac-zip-swap');
  } finally { cp.spawn = real; delete require.cache[file]; }
  return cp.spawnSync(job[0], job[1], { encoding: 'utf8', timeout: 60000, env: { ...process.env, PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin` } });
}

for (const [name, keys] of [['on any Mac', 'echo "     0 identities found"'], ['on a Mac with the builder\'s own key', 'echo \'  1) CE0B "Akron Code Local Signing"\'']]) {
  test(`${name} the updater puts an Apple-signed version over an unsigned one, and the next over that, and changes no byte`, { ...mac, skip: mac.skip || (process.env.AKRON_TEST_UPDATER && /own key/.test(name) && 'a published updater knows no own key') }, () => {
    const dir = folder(); const target = path.join(dir, 'Applications', 'Akron Code.app');
    app(target, '1.0.0'); cp.execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', target], { stdio: 'ignore' }); // as every release so far
    const s = standins(dir); s.tool('security', keys); s.tool('codesign', AS_APPLE); s.tool('open', ':');
    for (const to of ['2.0.0', '3.0.0']) {
      const box = path.join(dir, to); const fresh = app(path.join(box, 'Akron Code.app'), to);
      signer.sign(fresh, '-', quiet); fs.writeFileSync(path.join(fresh, 'Contents/CodeResources'), `the place of Apple's ticket ${to}`);
      const zip = path.join(dir, `AkronCode-${to}-arm64.zip`); cp.execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', box, zip]);
      const want = all(fresh); const r = update(zip, target, s.bin);
      assert.strictEqual(r.status, 0, r.stderr);
      assert.deepStrictEqual(fs.readdirSync(path.dirname(target)), ['Akron Code.app'], 'no copy of the old one is left');
      assert.strictEqual(all(target), want, to);
      assert.deepStrictEqual(faults(target), []);
    }
    assert.ok(!s.calls().some((c) => /codesign .*--sign/.test(c)));
    assert.strictEqual(s.calls().filter((c) => c === `open ${target}`).length, 2, 'the new app is opened each time');
  });
}
