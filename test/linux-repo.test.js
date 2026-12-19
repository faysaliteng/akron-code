require('./helpers/seal-home');
// Phase 1 Linux install trust: deb + rpm packages, detached GPG signatures, signed apt / rpm repository metadata.
// gpg, dpkg-scanpackages, createrepo_c, rpmsign and rpm are fakes here: the flow and the exact commands are
// checked, no key is ever created and nothing leaves the temp folder.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const repo = require('../scripts/release/linux-repo');

const KEY = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nTESTONLY\n-----END PGP PRIVATE KEY BLOCK-----';
const FPR = '0123456789ABCDEF0123456789ABCDEF01234567';
const quiet = () => {};
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `lrepo-${n}-`));

function packages(dir) {
  for (const f of ['AkronCode-1.7.86-linux-x86_64.AppImage', 'AkronCode-1.7.86-linux-x64.tar.gz', 'AkronCode-1.7.86-linux-amd64.deb', 'AkronCode-1.7.86-linux-arm64.deb',
    'AkronCode-1.7.86-linux-x86_64.rpm', 'AkronCode-1.7.86-linux-aarch64.rpm', 'latest-linux.yml', 'AkronCode-1.7.86-linux-x86_64.AppImage.blockmap']) {
    fs.writeFileSync(path.join(dir, f), crypto.randomBytes(64));
  }
  return dir;
}

const SCAN = [
  'Package: akronbot\nVersion: 1.7.86\nArchitecture: amd64\nFilename: pool/main/AkronCode-1.7.86-linux-amd64.deb\nSize: 64\nSHA256: aa',
  'Package: akronbot\nVersion: 1.7.86\nArchitecture: arm64\nFilename: pool/main/AkronCode-1.7.86-linux-arm64.deb\nSize: 64\nSHA256: bb',
].join('\n\n') + '\n';

function fakeTools({ tools = ['gpg', 'dpkg-scanpackages', 'createrepo_c', 'rpmsign', 'rpm'], rpmSigned = true } = {}) {
  const calls = [];
  const exec = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input, cwd: opts.cwd });
    const out = args.includes('--output') ? args[args.indexOf('--output') + 1] : null;
    if (cmd === 'gpg' && args.includes('--list-secret-keys')) return `sec:u:255:22:89ABCDEF01234567:1700000000:::u:::scESC:\nfpr:::::::::${FPR}:\nuid:u::::::::Akron Code Release <release@example.test>:\n`;
    if (cmd === 'gpg' && out) { fs.writeFileSync(out, `FAKE-${args.includes('--clearsign') ? 'CLEARSIGN' : args.includes('--detach-sign') ? 'SIG' : 'KEY'}`); return ''; }
    if (cmd === 'dpkg-scanpackages' || cmd === 'apt-ftparchive') return SCAN;
    if (cmd === 'createrepo_c' || cmd === 'createrepo') { fs.mkdirSync(path.join(args[0], 'repodata'), { recursive: true }); fs.writeFileSync(path.join(args[0], 'repodata', 'repomd.xml'), '<repomd/>'); return ''; }
    if (cmd === 'rpm') return `${args[1]}: digests ${rpmSigned ? 'signatures ' : ''}OK`;
    return '';
  };
  const which = (n) => (tools.includes(n) ? `/usr/bin/${n}` : null);
  return { exec, which, calls };
}

test('no key: sign skips loudly and touches nothing', () => {
  const dir = packages(tmp('nokey'));
  const { exec, which, calls } = fakeTools();
  const logs = [];
  const r = repo.signDir(dir, {}, { exec, which, log: (m) => logs.push(m) });
  assert.deepStrictEqual(r.signed, []);
  assert.strictEqual(r.skipped.length, 6);
  assert.strictEqual(calls.length, 0);
  assert.match(logs[0], /AKRON_GPG_PRIVATE_KEY not set: 6 Linux package\(s\) left unsigned \(signing skipped\)/);
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.asc')));
});

test('sign: key imported on stdin into a throwaway home, rpmsign first, then a .asc for every Linux download', () => {
  const dir = packages(tmp('sign'));
  const home = tmp('gnupg-parent');
  const { exec, which, calls } = fakeTools();
  const r = repo.signDir(dir, { AKRON_GPG_PRIVATE_KEY: KEY, AKRON_GPG_PASSPHRASE: 'test-pass' }, { exec, which, tmpdir: home, log: quiet });
  assert.deepStrictEqual(r.signed, repo.signableFiles(dir).filter((f) => !f.endsWith('.asc')));
  assert.strictEqual(r.fpr, FPR);
  // Import: the key arrives on stdin, never as an argument.
  assert.strictEqual(calls[0].cmd, 'gpg');
  assert.ok(calls[0].args.includes('--import'));
  assert.strictEqual(calls[0].input, KEY);
  for (const c of calls) assert.ok(!c.args.some((a) => a.includes('TESTONLY') || a === 'test-pass'), `${c.cmd} ${c.args.join(' ')}`);
  // rpmsign runs before the detached signatures (it changes the .rpm).
  const firstRpmsign = calls.findIndex((c) => c.cmd === 'rpmsign');
  const firstDetach = calls.findIndex((c) => c.args.includes('--detach-sign'));
  assert.ok(firstRpmsign > 0 && firstRpmsign < firstDetach);
  assert.strictEqual(calls.filter((c) => c.cmd === 'rpmsign').length, 2);
  const rs = calls.find((c) => c.cmd === 'rpmsign');
  assert.ok(rs.args.includes(`_gpg_name ${FPR}`));
  assert.ok(rs.args.some((a) => /^_gpg_sign_cmd_extra_args --batch --pinentry-mode loopback --passphrase-file /.test(a)));
  // The passphrase goes to gpg on stdin for each signature.
  const sigs = calls.filter((c) => c.args.includes('--detach-sign'));
  assert.strictEqual(sigs.length, 6);
  for (const s of sigs) {
    assert.strictEqual(s.input, 'test-pass');
    assert.ok(s.args.includes('--passphrase-fd') && s.args.includes('--armor') && s.args.includes('--local-user'));
  }
  for (const f of r.signed) assert.ok(fs.existsSync(path.join(dir, `${f}.asc`)), f);
  assert.ok(!fs.existsSync(path.join(dir, 'latest-linux.yml.asc')));
  // The temporary GNUPGHOME is gone.
  assert.deepStrictEqual(fs.readdirSync(home), []);
});

test('sign without rpmsign: the .rpm keeps only its .asc and the repository signature, and says so', () => {
  const dir = packages(tmp('norpmsign'));
  const { exec, which, calls } = fakeTools({ tools: ['gpg'] });
  const logs = [];
  repo.signDir(dir, { AKRON_GPG_PRIVATE_KEY: KEY }, { exec, which, tmpdir: tmp('h'), log: (m) => logs.push(m) });
  assert.ok(!calls.some((c) => c.cmd === 'rpmsign'));
  assert.ok(logs.some((l) => /rpmsign not installed/.test(l)));
  // No passphrase: no --passphrase-fd, nothing on stdin.
  const s = calls.find((c) => c.args.includes('--detach-sign'));
  assert.ok(!s.args.includes('--passphrase-fd'));
  assert.strictEqual(s.input, undefined);
});

test('pickFingerprint: AKRON_GPG_KEY_ID wins, else the first secret key\'s fingerprint', () => {
  const listing = `sec:u:255:22:AAAA:1::\nfpr:::::::::${FPR}:\nssb:u:255:18:BBBB:1::\nfpr:::::::::FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF:\n`;
  assert.strictEqual(repo.pickFingerprint(listing, null), FPR);
  assert.strictEqual(repo.pickFingerprint(listing, 'MYKEY'), 'MYKEY');
  assert.strictEqual(repo.pickFingerprint('pub:only', null), null);
});

test('repo with a key: apt dists per architecture with a hashed, signed Release; rpm repodata signed; public key exported', () => {
  const inDir = packages(tmp('in'));
  fs.writeFileSync(path.join(inDir, 'AkronCode-1.7.86-linux-amd64.deb.asc'), 'SIG');
  const out = path.join(tmp('out'), 'linux-repo');
  const { exec, which, calls } = fakeTools();
  const r = repo.makeRepo(inDir, out, { AKRON_GPG_PRIVATE_KEY: KEY }, { exec, which, tmpdir: tmp('h'), log: quiet, date: new Date('2026-12-11T10:00:00Z') });
  assert.strictEqual(r.signed, true);
  assert.deepStrictEqual(r.apt, { archs: ['amd64', 'arm64'], packages: 2 });
  assert.deepStrictEqual(r.rpm, { packages: 2, packagesSigned: true });
  assert.strictEqual(r.signatures, 1);

  // Pool and per-arch indexes.
  assert.deepStrictEqual(fs.readdirSync(path.join(out, 'apt', 'pool', 'main')).sort(), ['AkronCode-1.7.86-linux-amd64.deb', 'AkronCode-1.7.86-linux-arm64.deb']);
  const scan = calls.find((c) => c.cmd === 'dpkg-scanpackages');
  assert.deepStrictEqual(scan.args, ['--multiversion', 'pool/main', '/dev/null']);
  assert.strictEqual(scan.cwd, path.join(out, 'apt'), 'Filename: paths are relative to the repository root');
  for (const arch of ['amd64', 'arm64']) {
    const d = path.join(out, 'apt', 'dists', 'stable', 'main', `binary-${arch}`);
    const plain = fs.readFileSync(path.join(d, 'Packages'), 'utf8');
    assert.match(plain, new RegExp(`Architecture: ${arch}`));
    assert.doesNotMatch(plain, new RegExp(`Architecture: ${arch === 'amd64' ? 'arm64' : 'amd64'}`));
    assert.strictEqual(zlib.gunzipSync(fs.readFileSync(path.join(d, 'Packages.gz'))).toString(), plain);
  }
  // Release lists every index with its real size and hashes.
  const release = fs.readFileSync(path.join(out, 'apt', 'dists', 'stable', 'Release'), 'utf8');
  assert.match(release, /^Origin: Akron Code$/m);
  assert.match(release, /^Suite: stable$/m);
  assert.match(release, /^Architectures: amd64 arm64$/m);
  assert.match(release, /^Components: main$/m);
  assert.match(release, /^Date: Fri, 11 Dec 2026 10:00:00 GMT$/m);
  const pk = fs.readFileSync(path.join(out, 'apt', 'dists', 'stable', 'main', 'binary-amd64', 'Packages'));
  const sha = crypto.createHash('sha256').update(pk).digest('hex');
  assert.match(release, new RegExp(`^ ${sha} +${pk.length} main/binary-amd64/Packages$`, 'm'));
  assert.strictEqual((release.match(/main\/binary-[a-z0-9]+\/Packages(\.gz)?$/gm) || []).length, 8, '4 indexes in MD5Sum and SHA256');
  // Signed: InRelease (clearsigned) + Release.gpg (detached), repomd.xml.asc, public keys.
  assert.strictEqual(fs.readFileSync(path.join(out, 'apt', 'dists', 'stable', 'InRelease'), 'utf8'), 'FAKE-CLEARSIGN');
  assert.strictEqual(fs.readFileSync(path.join(out, 'apt', 'dists', 'stable', 'Release.gpg'), 'utf8'), 'FAKE-SIG');
  assert.ok(fs.existsSync(path.join(out, 'rpm', 'repodata', 'repomd.xml.asc')));
  assert.ok(fs.existsSync(path.join(out, 'akron-code.asc')) && fs.existsSync(path.join(out, 'akron-code.gpg')));
  assert.ok(!fs.existsSync(path.join(out, 'UNSIGNED')));
  assert.deepStrictEqual(fs.readdirSync(path.join(out, 'signatures')), ['AkronCode-1.7.86-linux-amd64.deb.asc']);
  // dnf file: packages are signed (rpm -K says so) → gpgcheck=1, metadata signed → repo_gpgcheck=1.
  const repoFile = fs.readFileSync(path.join(out, 'rpm', 'akron-code.repo'), 'utf8');
  assert.match(repoFile, /^baseurl=https:\/\/akroncode\.dev\/rpm$/m);
  assert.match(repoFile, /^gpgcheck=1$/m);
  assert.match(repoFile, /^repo_gpgcheck=1$/m);
  assert.match(repoFile, /^gpgkey=https:\/\/akroncode\.dev\/akron-code\.asc$/m);
  assert.match(fs.readFileSync(path.join(out, 'README.txt'), 'utf8'), /signed-by=\/usr\/share\/keyrings\/akron-code\.gpg\] https:\/\/akroncode\.dev\/apt stable main/);
});

test('repo: unsigned rpms get gpgcheck=0 (the signed repomd.xml still covers them)', () => {
  const inDir = packages(tmp('in2'));
  const out = path.join(tmp('out2'), 'r');
  const { exec, which } = fakeTools({ rpmSigned: false });
  const r = repo.makeRepo(inDir, out, { AKRON_GPG_PRIVATE_KEY: KEY }, { exec, which, tmpdir: tmp('h'), log: quiet });
  assert.strictEqual(r.rpm.packagesSigned, false);
  assert.match(fs.readFileSync(path.join(out, 'rpm', 'akron-code.repo'), 'utf8'), /^gpgcheck=0$/m);
});

test('repo without a key: same layout, no signatures, an UNSIGNED marker and a warning', () => {
  const inDir = packages(tmp('in3'));
  const out = path.join(tmp('out3'), 'r');
  const { exec, which, calls } = fakeTools();
  const r = repo.makeRepo(inDir, out, {}, { exec, which, log: quiet });
  assert.strictEqual(r.signed, false);
  assert.ok(!calls.some((c) => c.cmd === 'gpg'));
  assert.ok(fs.existsSync(path.join(out, 'UNSIGNED')));
  assert.ok(fs.existsSync(path.join(out, 'apt', 'dists', 'stable', 'Release')));
  assert.ok(!fs.existsSync(path.join(out, 'apt', 'dists', 'stable', 'InRelease')));
  assert.ok(!fs.existsSync(path.join(out, 'rpm', 'repodata', 'repomd.xml.asc')));
  assert.match(fs.readFileSync(path.join(out, 'rpm', 'akron-code.repo'), 'utf8'), /^gpgcheck=0$/m);
  assert.match(fs.readFileSync(path.join(out, 'README.txt'), 'utf8'), /UNSIGNED BUILD/);
  assert.ok(r.notes.some((n) => /UNSIGNED \(do not publish it\)/.test(n)));
});

test('repo: missing tools skip that repository with a notice; apt-ftparchive works when dpkg-scanpackages is absent', () => {
  const inDir = packages(tmp('in4'));
  const out = path.join(tmp('out4'), 'r');
  const none = fakeTools({ tools: [] });
  const r = repo.makeRepo(inDir, out, {}, { exec: none.exec, which: none.which, log: quiet });
  assert.strictEqual(r.apt, false);
  assert.strictEqual(r.rpm, false);
  assert.ok(r.notes.some((n) => /dpkg-scanpackages nor apt-ftparchive/.test(n)));
  assert.ok(r.notes.some((n) => /createrepo_c nor createrepo/.test(n)));
  const ftp = fakeTools({ tools: ['apt-ftparchive', 'createrepo'] });
  const r2 = repo.makeRepo(inDir, out, {}, { exec: ftp.exec, which: ftp.which, log: quiet });
  assert.deepStrictEqual(ftp.calls.find((c) => c.cmd === 'apt-ftparchive').args, ['packages', 'pool/main']);
  assert.deepStrictEqual(r2.apt.archs, ['amd64', 'arm64']);
  assert.strictEqual(r2.rpm.packages, 2);
});

test('splitPackagesByArch and releaseFile are plain text transforms', () => {
  const by = repo.splitPackagesByArch(SCAN + '\nPackage: x\nArchitecture: all\n');
  assert.deepStrictEqual(Object.keys(by).sort(), ['all', 'amd64', 'arm64']);
  assert.ok(by.amd64.endsWith('\n\n'));
  const rel = repo.releaseFile({ indexes: [{ name: 'main/binary-arm64/Packages', size: 3, md5: 'm', sha256: 's' }], date: new Date(0) });
  assert.match(rel, /^Architectures: arm64$/m);
  assert.match(rel, /^MD5Sum:\n m +3 main\/binary-arm64\/Packages$/m);
});

test('package.json builds deb and rpm next to AppImage and tar.gz; CI builds, signs and publishes them as an artifact', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.deepStrictEqual(pkg.build.linux.target, ['AppImage', 'tar.gz', 'deb', 'rpm']);
  assert.ok(pkg.build.linux.maintainer, 'deb needs a maintainer');
  assert.ok(pkg.build.rpm.fpm.includes('--rpm-rpmbuild-define=_build_id_links none'), 'no /usr/lib/.build-id clash with other Electron apps');
  const ciFiles = [['.github', 'workflows', 'build-desktop.yml'], ['.github', 'release-runner', 'build.yml']].filter((p) => fs.existsSync(path.join(ROOT, ...p)));
  for (const f of ciFiles) {
    const wf = read(...f);
    assert.match(wf, /--linux AppImage tar\.gz deb rpm --x64/);
    assert.match(wf, /--linux AppImage tar\.gz deb rpm --arm64/);
    assert.match(wf, /sudo apt-get install -y rpm/);
    assert.match(wf, /USE_SYSTEM_FPM=true/);
    assert.match(wf, /run: node scripts\/release\/linux-repo\.js sign release/);
    assert.match(wf, /AKRON_GPG_PRIVATE_KEY: \$\{\{ secrets\.AKRON_GPG_PRIVATE_KEY \}\}/);
    for (const g of ['release/*.deb', 'release/*.rpm', 'release/*.asc']) assert.ok(wf.includes(`            ${g}\n`), g);
    assert.match(wf, /run: node scripts\/release\/linux-repo\.js repo linux-packages linux-repo/);
    assert.match(wf, /pattern: akron-code-linux-\*/);
    assert.match(wf, /sudo apt-get install -y dpkg-dev createrepo-c rpm gnupg/);
    // Signing happens before the blockmaps (rpmsign changes the .rpm).
    assert.ok(wf.indexOf('linux-repo.js sign release') < wf.indexOf('make-blockmaps.js release'));
  }
});

test('akroncode.dev routes /apt, /rpm, the signatures and the public key to a static folder', { skip: fs.existsSync(path.join(ROOT, 'website', 'deploy', 'Caddyfile')) ? false : 'not in the public copy: website/deploy/Caddyfile' }, () => {
  const caddy = read('website', 'deploy', 'Caddyfile');
  assert.match(caddy, /handle_path \/apt\/\* \{\n\t\troot \* \/srv\/akroncode-linux\/apt/);
  assert.match(caddy, /handle_path \/rpm\/\* \{\n\t\troot \* \/srv\/akroncode-linux\/rpm/);
  assert.match(caddy, /handle_path \/linux\/signatures\/\* \{\n\t\troot \* \/srv\/akroncode-linux\/signatures/);
  assert.match(caddy, /@linux_key path \/akron-code\.asc \/akron-code\.gpg/);
  // Before the app proxy, so the static files win.
  assert.ok(caddy.indexOf('handle_path /apt/*') < caddy.lastIndexOf('reverse_proxy 127.0.0.1:8787'), 'before the catch-all app proxy');
  const docs = read('docs', 'LINUX-PACKAGES.md');
  for (const s of ['https://akroncode.dev/apt', 'https://akroncode.dev/rpm', '/srv/akroncode-linux', 'akron-linux-repo', 'UNSIGNED']) assert.ok(docs.includes(s), s);
});
