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
