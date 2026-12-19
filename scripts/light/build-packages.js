#!/usr/bin/env node
'use strict';
// Item 79c/79d: builds the package set the light build downloads, in the server's PACKAGES_DIR layout:
//   <out>/<channel>/<platform>-<arch>/index.json   { seq, packages: [{ id, kind, version, size, sha256, file, protected, install }] }
//   <out>/<channel>/<platform>-<arch>/<file>
// The protected core (electron/core-modules.json) becomes one signed, encrypted .akpkg; every other package
// (runtimes, CLIs, language servers, skills, plugins, Akron Tiny, defaults) is a zip of a folder, listed with
// its SHA-256 (the signed manifest carries the hash, so a changed file is refused).
//
// Keys come only from the environment, are never printed and never written: AKRON_PACKAGE_SIGNING_KEY
// (Ed25519 PKCS#8, base64) and AKRON_PACKAGE_MASTER_KEY (>= 32 bytes, base64), the same values the server has
// as PACKAGE_SIGNING_KEY / PACKAGE_MASTER_KEY. The owner keeps them; nothing here makes release keys.
//
// Usage: node scripts/light/build-packages.js --out <dir> --platform darwin --arch arm64 --seq 1754
//          [--channel stable] [--version 1.7.54] [--zip id:kind:folder ...] [--defaults defaults.json]
const fs = require('fs');
const path = require('path');
const pc = require('../../electron/pkg-crypto');

const ROOT = path.join(__dirname, '..', '..');

function zipFolder(dir) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip();
  z.addLocalFolder(dir);
  return z.toBuffer();
}

/** The core bundle: the protected modules' sources, by file name. */
function coreBundle(modules, electronDir = path.join(ROOT, 'electron')) {
  const files = {};
  for (const m of modules) files[`${m}.js`] = fs.readFileSync(path.join(electronDir, `${m}.js`), 'utf8');
  return Buffer.from(JSON.stringify({ format: 'akron-core-bundle-v1', files }));
}

function buildPackages({ out, channel = 'stable', platform, arch, seq, version, signKey, masterKey, zips = [], coreModules, electronDir, defaults }) {
  if (!out || !platform || !arch) throw new Error('build-packages: --out, --platform and --arch are needed');
  if (!signKey || !masterKey) throw new Error('build-packages: AKRON_PACKAGE_SIGNING_KEY and AKRON_PACKAGE_MASTER_KEY must be set');
  if (!/^[a-z0-9_-]{1,20}$/.test(channel) || !/^[a-z0-9_-]{1,20}$/.test(platform) || !/^[a-z0-9_-]{1,20}$/.test(arch)) throw new Error('build-packages: bad channel/platform/arch');
  const ver = String(version || require('../../package.json').version);
  const dir = path.join(out, channel, `${platform}-${arch}`);
  fs.mkdirSync(dir, { recursive: true });
  const packages = [];
  const add = (entry, buf) => {
    fs.writeFileSync(path.join(dir, entry.file), buf);
    packages.push({ ...entry, size: buf.length, sha256: pc.sha256(buf) });
  };
  const core = coreModules || require('../../electron/core-modules.json');
  if (core && core.modules && core.modules.length) {
    const id = core.package || 'akron-core';
    const plain = coreBundle(core.modules, electronDir);
    const buf = pc.sealPackage({ plain, meta: { id, version: ver, kind: 'core', platform: 'any', arch: 'any' }, contentKey: pc.contentKey(masterKey, id, ver), signKey });
    add({ id, kind: 'core', version: ver, file: `${id}-${ver}.akpkg`, protected: true, install: { type: 'core' }, label: 'Akron core' }, buf);
  }
  for (const z of zips) {
    const [id, kind, folder] = String(z).split(':');
    if (!pc.ID_RE.test(id || '') || !kind || !folder) throw new Error(`build-packages: bad --zip ${z} (id:kind:folder)`);
    add({ id, kind, version: ver, file: `${id}-${ver}.zip`, protected: false, install: { type: 'zip' }, label: id }, zipFolder(folder));
  }
  if (defaults) {
    // The best default settings (scripts/light/export-defaults.js output), listed with its hash like the rest.
    const buf = fs.readFileSync(defaults);
    const doc = JSON.parse(buf.toString('utf8'));
    if (!doc || doc.format !== 'akron-defaults-v1') throw new Error('build-packages: --defaults is not an export-defaults.js file');
    add({ id: 'akron-defaults', kind: 'defaults', version: ver, file: `akron-defaults-${ver}.json`, protected: false, install: { type: 'file', name: 'defaults.json' }, label: 'Default settings' }, buf);
  }
  const index = { seq: Number(seq) || 0, version: ver, builtAt: new Date().toISOString(), packages };
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2));
  return { dir, index };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
  const zips = args.flatMap((a, i) => (a === '--zip' ? [args[i + 1]] : []));
  try {
    const r = buildPackages({
      out: opt('out'), channel: opt('channel'), platform: opt('platform'), arch: opt('arch'), seq: opt('seq'), version: opt('version'),
      signKey: process.env.AKRON_PACKAGE_SIGNING_KEY, masterKey: process.env.AKRON_PACKAGE_MASTER_KEY, zips, defaults: opt('defaults'),
    });
    console.log(`[build-packages] ${r.index.packages.length} package(s) → ${r.dir}`);
  } catch (e) { console.error(String(e.message || e)); process.exit(1); }
}

module.exports = { buildPackages, coreBundle };
