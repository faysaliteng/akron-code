#!/usr/bin/env node
'use strict';
// Item 79d: the light installer must stay under 250 MB on every platform. Run after electron-builder by the
// dist:light:* scripts: looks at this version's installers in release-light/ (dmg, zip, exe, AppImage,
// tar.gz, deb, rpm) and fails if any is over the limit, or if none was found.
// Usage: node scripts/light/size-check.js [folder] [--max-mb 250]
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const MAX_MB = 250;
const MB = 1024 * 1024;
const INSTALLER = /\.(dmg|zip|exe|AppImage|tar\.gz|deb|rpm|msi)$/;

/** { ok, files: [{ name, mb }], tooBig: [...], message } for the installers of `version` in `dir`. */
function checkSizes(dir, { version, maxMb = MAX_MB } = {}) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { names = []; }
  const files = names
    .filter((n) => INSTALLER.test(n) && /-light/.test(n) && (!version || n.includes(version)))
    .map((n) => ({ name: n, mb: Math.round((fs.statSync(path.join(dir, n)).size / MB) * 10) / 10 }));
  const tooBig = files.filter((f) => f.mb > maxMb);
  const ok = files.length > 0 && tooBig.length === 0;
  const message = !files.length
    ? `No light installer found in ${dir}.`
    : tooBig.length
      ? `Light installer over ${maxMb} MB: ${tooBig.map((f) => `${f.name} ${f.mb} MB`).join(', ')}`
      : `Light installers under ${maxMb} MB: ${files.map((f) => `${f.name} ${f.mb} MB`).join(', ')}`;
  return { ok, files, tooBig, message };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--max-mb');
  const maxMb = i >= 0 ? Number(args[i + 1]) || MAX_MB : MAX_MB;
  const dir = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : path.join(ROOT, 'release-light');
  const r = checkSizes(dir, { version: require('../../package.json').version, maxMb });
  (r.ok ? console.log : console.error)(`[size-check] ${r.message}`);
  process.exit(r.ok ? 0 : 1);
}

module.exports = { checkSizes, MAX_MB };
