'use strict';
// The public copy of this repository (scripts/release/export-public.sh) leaves out the website's
// server (website/app), its deploy scripts (website/deploy) and the release publish script. A test of
// those parts skips there, naming the missing file, and runs in full in the private repository.
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..', '..');
module.exports = function privatePart(...rel) {
  const missing = rel.find((r) => !fs.existsSync(path.join(ROOT, r)));
  return missing ? `not in the public copy: ${missing}` : false;
};

// Item 79b: in the public copy the protected core modules (electron/core-modules.json) are placeholders
// (scripts/release/public-core-stubs.js). A test of one of them skips there, and runs in full here.
module.exports.core = function protectedCore(...names) {
  // No names: any of the protected modules (for tests that run the agent loop, Swarm or reviews end to end).
  for (const n of names.length ? names : require('../../electron/core-modules.json').modules) {
    let src = '';
    try { src = fs.readFileSync(path.join(ROOT, 'electron', `${n}.js`), 'utf8'); } catch (_) { return `not in the public copy: electron/${n}.js`; }
    if (src.includes('akron-public-core-placeholder')) return `protected core, a placeholder in the public copy: electron/${n}.js`;
  }
  return false;
};
