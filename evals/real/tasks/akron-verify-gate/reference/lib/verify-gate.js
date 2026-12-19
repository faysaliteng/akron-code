'use strict';
// From Akron Code's verified-completion gate (electron/verify-gate.js).
const path = require('path');

/** Lines of failed checks that name one of the changed files. */
function problemsInChangedFiles(res, changedAbs, cwd, { maxLines = 40 } = {}) {
  if (!res || res.ok || !Array.isArray(res.checks)) return '';
  const base = String(cwd || '');
  const needles = [];
  for (const f of changedAbs || []) {
    const abs = String(f);
    needles.push(abs);
    if (base && abs.startsWith(base + path.sep)) needles.push(abs.slice(base.length + 1));
  }
  if (!needles.length) return '';
  const out = [];
  for (const c of res.checks) {
    if (!c || c.ok) continue;
    const lines = String(c.output || '').split(/\r?\n/);
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (needles.some((n) => ln.includes(n))) {
        hits.push(ln.trimEnd());
        for (let j = 1; j <= 3 && i + j < lines.length; j++) {
          const nx = lines[i + j];
          if (needles.some((n) => nx.includes(n)) || !(/^\s+\S/.test(nx) || /^\w*(Error|Exception)\b/.test(nx))) break;
          hits.push('    ' + nx.trim());
        }
      }
    }
    if (hits.length) out.push(`[${c.name}]`, ...hits);
    if (out.length >= maxLines) break;
  }
  return out.slice(0, maxLines).join('\n');
}

module.exports = { problemsInChangedFiles };
