'use strict';
// From Akron Code's verified-completion gate (electron/verify-gate.js).
const path = require('path');

/** Lines of failed checks that name one of the changed files. */
function problemsInChangedFiles(res, changedAbs, cwd, { maxLines = 40 } = {}) {
  if (!res || !Array.isArray(res.checks)) return '';
  const needles = (changedAbs || []).map((f) => String(f));
  if (!needles.length) return '';
  const out = [];
  for (const c of res.checks) {
    if (!c) continue;
    const lines = String(c.output || '').split(/\r?\n/);
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (needles.some((n) => ln.includes(n))) {
        hits.push(ln.trimEnd());
        for (let j = 1; j <= 3 && i + j < lines.length; j++) {
          hits.push('    ' + lines[i + j].trim());
        }
      }
    }
    if (hits.length) out.push(`[${c.name}]`, ...hits);
  }
  return out.join('\n');
}

module.exports = { problemsInChangedFiles };
