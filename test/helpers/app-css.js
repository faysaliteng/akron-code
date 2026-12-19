'use strict';
// The app stylesheet as one text: src/styles.css is a list of @imports since the
// 2 Dec 2026 split (audit claim 12), and tests that check CSS rules read it whole.
const fs = require('fs');
const path = require('path');

function expand(file, seen = new Set()) {
  if (seen.has(file)) return '';
  seen.add(file);
  const text = fs.readFileSync(file, 'utf8');
  return text.replace(/^@import\s+['"]([^'"]+)['"];\s*$/gm, (m, rel) => expand(path.resolve(path.dirname(file), rel), seen));
}

function readAppCss() {
  return expand(path.join(__dirname, '..', '..', 'src', 'styles.css'));
}

module.exports = { readAppCss };
