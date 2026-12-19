#!/usr/bin/env node
'use strict';
// Linux install trust (docs/ROADMAP-10.md Phase 1): GPG signatures for every Linux download and signed
// apt / rpm repositories for akroncode.dev/apt and akroncode.dev/rpm (docs/LINUX-PACKAGES.md).
//
//   node scripts/release/linux-repo.js sign <dir>            detached <file>.asc for each .AppImage .tar.gz .deb .rpm
//                                                            (and rpmsign inside each .rpm when rpmsign is installed)
//   node scripts/release/linux-repo.js repo <in-dir> <out>   <out>/apt (dists/stable, pool/main), <out>/rpm (repodata),
//                                                            akron-code.asc + akron-code.gpg, akron-code.repo, README.txt
//
// The key comes from AKRON_GPG_PRIVATE_KEY (armored private key text), its passphrase from
// AKRON_GPG_PASSPHRASE (optional), the key to use from AKRON_GPG_KEY_ID (optional, else the first secret key).
// The key is imported into a fresh temporary GNUPGHOME that is deleted afterwards; key and passphrase go to
// gpg on stdin, never on a command line. No key: `sign` skips with a notice and `repo` builds unsigned
// metadata marked UNSIGNED (apt and dnf refuse it, so it is never published by mistake).
//
// Tools: gpg; dpkg-scanpackages (dpkg-dev) or apt-ftparchive (apt-utils) for apt; createrepo_c or createrepo
// for rpm. A missing tool skips that repository with a notice. Every command goes through an injectable
// exec (test/linux-repo.test.js runs the whole flow with fakes).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { linuxGpgPlan } = require('./signing');

const SITE = 'https://akroncode.dev';
const SIGNABLE = /\.(AppImage|tar\.gz|deb|rpm)$/;

function defaultExec(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', input: opts.input, cwd: opts.cwd, stdio: [opts.input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}
function defaultWhich(name) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return null;
}

/** Files in dir that get a detached signature (sorted, plain names). */
function signableFiles(dir) {
  return fs.readdirSync(dir).filter((f) => SIGNABLE.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
}

/** The key to sign with: AKRON_GPG_KEY_ID, else the fingerprint of the first secret key in a --with-colons listing. */
function pickFingerprint(listing, keyId) {
  if (keyId) return keyId;
  const lines = String(listing).split('\n');
  const sec = lines.findIndex((l) => l.startsWith('sec:'));
  if (sec < 0) return null;
  const fpr = lines.slice(sec + 1).find((l) => l.startsWith('fpr:'));
  return fpr ? fpr.split(':')[9] || null : null;
}

/** A GPG session on a throwaway home: import, sign, export, close. */
function gpgSession(env, { exec = defaultExec, tmpdir = os.tmpdir() } = {}) {
  const plan = linuxGpgPlan(env);
  if (!plan.sign) throw new Error('no AKRON_GPG_PRIVATE_KEY');
  const home = fs.mkdtempSync(path.join(tmpdir, 'akron-gpg-'));
  fs.chmodSync(home, 0o700);
  const base = ['--batch', '--homedir', home];
  const pass = plan.passphrase ? env.AKRON_GPG_PASSPHRASE : null;
  const passArgs = ['--pinentry-mode', 'loopback', ...(pass != null ? ['--passphrase-fd', '0'] : [])];
  exec('gpg', [...base, '--import'], { input: env.AKRON_GPG_PRIVATE_KEY });
  const fpr = pickFingerprint(exec('gpg', [...base, '--with-colons', '--list-secret-keys']), plan.keyId);
  if (!fpr) { fs.rmSync(home, { recursive: true, force: true }); throw new Error('AKRON_GPG_PRIVATE_KEY holds no secret key'); }
  const sign = (mode, file, out) => exec('gpg', [...base, '--yes', ...passArgs, '--local-user', fpr, ...mode, '--output', out, file], pass != null ? { input: pass } : {});
  return {
    home, fpr,
    detachSign: (file, out = `${file}.asc`) => sign(['--armor', '--detach-sign'], file, out),
    clearSign: (file, out) => sign(['--clearsign'], file, out),
    exportPublic(outAsc, outBin) {
      exec('gpg', [...base, '--yes', '--armor', '--output', outAsc, '--export', fpr]);
      exec('gpg', [...base, '--yes', '--output', outBin, '--export', fpr]);
    },
    rpmSign(file) {
      // rpmsign drives gpg itself; the passphrase reaches it through a file inside the private home.
      let extra = '--batch --pinentry-mode loopback';
      if (pass != null) {
        const pf = path.join(home, 'passphrase');
        fs.writeFileSync(pf, pass, { mode: 0o600 });
        extra += ` --passphrase-file ${pf}`;
      }
      exec('rpmsign', ['--addsign', '--define', `_gpg_name ${fpr}`, '--define', `_gpg_path ${home}`, '--define', `_gpg_sign_cmd_extra_args ${extra}`, file]);
    },
    close() {
      try { exec('gpgconf', ['--homedir', home, '--kill', 'gpg-agent']); } catch (_) {}
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

/** `sign <dir>`: rpmsign (when present) then a detached .asc for every Linux download. */
function signDir(dir, env = process.env, { exec = defaultExec, which = defaultWhich, tmpdir, log = console.log } = {}) {
  const plan = linuxGpgPlan(env);
  const files = signableFiles(dir);
  if (!plan.sign) { log(`[linux-sign] AKRON_GPG_PRIVATE_KEY not set: ${files.length} Linux package(s) left unsigned (signing skipped)`); return { signed: [], skipped: files }; }
  const g = gpgSession(env, { exec, tmpdir });
  try {
    const rpmsign = which('rpmsign');
    for (const f of files.filter((x) => x.endsWith('.rpm'))) {
      if (rpmsign) g.rpmSign(path.join(dir, f));
      else log(`[linux-sign] rpmsign not installed: ${f} is covered by its .asc and the signed repository metadata only`);
    }
    for (const f of files) g.detachSign(path.join(dir, f));
    log(`[linux-sign] signed ${files.length} file(s) with ${g.fpr.slice(-16)}`);
    return { signed: files, skipped: [], rpmSigned: !!rpmsign, fpr: g.fpr };
  } finally {
    g.close();
  }
}

/** Splits dpkg-scanpackages / apt-ftparchive output into one Packages text per Architecture. */
function splitPackagesByArch(text) {
  const out = {};
  for (const stanza of String(text).split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    const m = stanza.match(/^Architecture:\s*(\S+)/m);
    const arch = m ? m[1] : 'all';
    out[arch] = (out[arch] || '') + stanza + '\n\n';
  }
  return out;
}

/** The apt Release file for dists/stable (hashes of every index under it). */
function releaseFile({ indexes, date = new Date(), suite = 'stable' }) {
  const archs = [...new Set(indexes.map((i) => (i.name.match(/binary-([^/]+)\//) || [])[1]).filter(Boolean))].sort();
  const row = (k) => indexes.map((i) => ` ${i[k]} ${String(i.size).padStart(10)} ${i.name}`).join('\n');
  return [
    'Origin: Akron Code',
    'Label: Akron Code',
    `Suite: ${suite}`,
    `Codename: ${suite}`,
    `Date: ${date.toUTCString()}`,
    `Architectures: ${archs.join(' ')}`,
    'Components: main',
    `Description: Akron Code packages from ${SITE.replace('https://', '')}`,
    'MD5Sum:', row('md5'),
    'SHA256:', row('sha256'),
    '',
  ].join('\n');
}

function hashes(buf) {
  return { size: buf.length, md5: crypto.createHash('md5').update(buf).digest('hex'), sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

/** True when `rpm -K` reports a signature on the package (unsigned packages report digests only). */
function rpmIsSigned(file, exec = defaultExec) {
  try { return /signatures/i.test(String(exec('rpm', ['-K', file]))); } catch (e) { return /signatures/i.test(String((e && e.stdout) || '')); }
}

/** The dnf/yum repository file users drop into /etc/yum.repos.d/. */
function rpmRepoFile({ packagesSigned }) {
  return [
    '[akron-code]',
    'name=Akron Code',
    `baseurl=${SITE}/rpm`,
    'enabled=1',
    `gpgcheck=${packagesSigned ? 1 : 0}`,
    'repo_gpgcheck=1',
    `gpgkey=${SITE}/akron-code.asc`,
    '',
  ].join('\n');
}

/** The apt sources line (deb822 would also work; one line is easiest to copy). */
function aptSourcesLine() {
  return `deb [signed-by=/usr/share/keyrings/akron-code.gpg] ${SITE}/apt stable main`;
}

function readme({ signed }) {
  return [
    'Akron Code Linux repositories',
    '',
    signed ? '' : 'UNSIGNED BUILD: this copy has no GPG signatures and must not be published.\n',
    'Debian, Ubuntu, Kali (apt):',
    `  curl -fsSL ${SITE}/akron-code.gpg | sudo tee /usr/share/keyrings/akron-code.gpg >/dev/null`,
    `  echo "${aptSourcesLine()}" | sudo tee /etc/apt/sources.list.d/akron-code.list`,
    '  sudo apt update && sudo apt install akronbot',
    '',
    'Fedora, RHEL, openSUSE (dnf / zypper):',
    `  sudo rpm --import ${SITE}/akron-code.asc`,
    `  sudo curl -fsSL -o /etc/yum.repos.d/akron-code.repo ${SITE}/rpm/akron-code.repo`,
    '  sudo dnf install akronbot',
    '',
    'Check a download by hand:',
    `  curl -fsSL ${SITE}/akron-code.asc | gpg --import`,
    `  curl -fsSLO ${SITE}/linux/signatures/AkronCode-<version>-linux-<arch>.AppImage.asc`,
    '  gpg --verify AkronCode-<version>-linux-<arch>.AppImage.asc AkronCode-<version>-linux-<arch>.AppImage',
    '',
  ].join('\n');
}

/** `repo <in> <out>`: the apt and rpm repositories, signed when the key is present. */
function makeRepo(inDir, outDir, env = process.env, { exec = defaultExec, which = defaultWhich, tmpdir, log = console.log, date } = {}) {
  const plan = linuxGpgPlan(env);
  const debs = fs.readdirSync(inDir).filter((f) => f.endsWith('.deb')).sort();
  const rpms = fs.readdirSync(inDir).filter((f) => f.endsWith('.rpm')).sort();
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const g = plan.sign ? gpgSession(env, { exec, tmpdir }) : null;
  const result = { signed: !!g, apt: false, rpm: false, notes: [] };
  const note = (m) => { result.notes.push(m); log(`[linux-repo] ${m}`); };
  if (!g) note('AKRON_GPG_PRIVATE_KEY not set: repository metadata is UNSIGNED (do not publish it)');
  try {
    // ---- apt
    const scan = which('dpkg-scanpackages') ? ['dpkg-scanpackages', ['--multiversion', 'pool', '/dev/null']]
      : which('apt-ftparchive') ? ['apt-ftparchive', ['packages', 'pool']] : null;
    if (!debs.length) note('no .deb files: apt repository skipped');
    else if (!scan) note('neither dpkg-scanpackages nor apt-ftparchive is installed: apt repository skipped');
    else {
      const apt = path.join(outDir, 'apt');
      const pool = path.join(apt, 'pool', 'main');
      fs.mkdirSync(pool, { recursive: true });
      for (const f of debs) fs.copyFileSync(path.join(inDir, f), path.join(pool, f));
      // Paths in Packages are relative to the repository root (Filename: pool/main/…).
      const text = exec(scan[0], scan[1].map((a) => (a === 'pool' ? 'pool/main' : a)), { cwd: apt });
      const byArch = splitPackagesByArch(text);
      const indexes = [];
      for (const [arch, body] of Object.entries(byArch)) {
        const rel = `main/binary-${arch}`;
        const dir = path.join(apt, 'dists', 'stable', rel);
        fs.mkdirSync(dir, { recursive: true });
        const plain = Buffer.from(body);
        const gz = require('zlib').gzipSync(plain, { level: 9 });
        fs.writeFileSync(path.join(dir, 'Packages'), plain);
        fs.writeFileSync(path.join(dir, 'Packages.gz'), gz);
        indexes.push({ name: `${rel}/Packages`, ...hashes(plain) }, { name: `${rel}/Packages.gz`, ...hashes(gz) });
      }
      const dists = path.join(apt, 'dists', 'stable');
      fs.writeFileSync(path.join(dists, 'Release'), releaseFile({ indexes, date }));
      if (g) {
        g.clearSign(path.join(dists, 'Release'), path.join(dists, 'InRelease'));
        g.detachSign(path.join(dists, 'Release'), path.join(dists, 'Release.gpg'));
      }
      result.apt = { archs: Object.keys(byArch).sort(), packages: debs.length };
      note(`apt: ${debs.length} package(s) for ${Object.keys(byArch).sort().join(', ')}${g ? ', Release signed' : ''}`);
    }
    // ---- rpm
    const createrepo = which('createrepo_c') ? 'createrepo_c' : which('createrepo') ? 'createrepo' : null;
    if (!rpms.length) note('no .rpm files: rpm repository skipped');
    else if (!createrepo) note('neither createrepo_c nor createrepo is installed: rpm repository skipped');
    else {
      const rpmDir = path.join(outDir, 'rpm');
      fs.mkdirSync(rpmDir, { recursive: true });
      for (const f of rpms) fs.copyFileSync(path.join(inDir, f), path.join(rpmDir, f));
      exec(createrepo, [rpmDir]);
      if (g) g.detachSign(path.join(rpmDir, 'repodata', 'repomd.xml'), path.join(rpmDir, 'repodata', 'repomd.xml.asc'));
      // gpgcheck=1 only when every package carries its own signature (rpmsign ran in the sign step);
      // otherwise dnf checks the signed repomd.xml, whose checksums cover each package.
      const packagesSigned = !!g && !!which('rpm') && rpms.every((f) => rpmIsSigned(path.join(rpmDir, f), exec));
      fs.writeFileSync(path.join(rpmDir, 'akron-code.repo'), rpmRepoFile({ packagesSigned }));
      result.rpm = { packages: rpms.length, packagesSigned };
      note(`rpm: ${rpms.length} package(s)${g ? ', repomd.xml signed' : ''}`);
    }
    // The detached signatures of the AppImage / tar.gz / deb / rpm downloads (made by `sign`), served next to the repositories.
    const sigs = fs.readdirSync(inDir).filter((f) => f.endsWith('.asc') && SIGNABLE.test(f.slice(0, -4))).sort();
    if (sigs.length) {
      fs.mkdirSync(path.join(outDir, 'signatures'), { recursive: true });
      for (const f of sigs) fs.copyFileSync(path.join(inDir, f), path.join(outDir, 'signatures', f));
      result.signatures = sigs.length;
    }
    if (g) g.exportPublic(path.join(outDir, 'akron-code.asc'), path.join(outDir, 'akron-code.gpg'));
    else fs.writeFileSync(path.join(outDir, 'UNSIGNED'), 'Built without AKRON_GPG_PRIVATE_KEY. Do not publish.\n');
    fs.writeFileSync(path.join(outDir, 'README.txt'), readme({ signed: !!g }));
    return result;
  } finally {
    if (g) g.close();
  }
}

module.exports = { rpmIsSigned, signableFiles, pickFingerprint, gpgSession, signDir, splitPackagesByArch, releaseFile, rpmRepoFile, aptSourcesLine, makeRepo, readme };

if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'sign' && a) signDir(path.resolve(a));
    else if (cmd === 'repo' && a && b) makeRepo(path.resolve(a), path.resolve(b));
    else { console.error('usage: linux-repo.js sign <dir> | repo <in-dir> <out-dir>'); process.exit(2); }
  } catch (e) {
    // Never echo the environment: messages name variables only.
    console.error(`[linux-repo] ${e.message}`);
    process.exit(1);
  }
}
