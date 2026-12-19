'use strict';
// Verified completion (roadmap Phase 4): before a coding turn that changed files may
// end, Akron runs the project's own checks (typecheck script or tsc --noEmit, the lint
// script, a syntax scan) and hands the model the problems that are in the files it
// changed this turn. Problems elsewhere in the project are not its doing and are left
// out, so the model never chases pre-existing errors.

const CODE_EXT = /\.(m?[jt]sx?|cjs|cts|mts|py|go|rs|json|vue|svelte|css|scss|html?)$/i;

function isCodeFile(p) { return CODE_EXT.test(String(p || '')); }

/** "1 changed code file" / "2 changed code files": the checks cover code files only, so a turn
 *  that also changed notes.txt must not read as if one file changed (hand test 5 Dec 01:05). */
function changedCodeFiles(n) { return `${n} changed code file${n === 1 ? '' : 's'}`; }

// Tools print paths their own way (tsc and eslint use forward slashes on Windows too), so both sides
// are compared with forward slashes.
const slashes = (s) => String(s || '').replace(/\\/g, '/');
const NAME_CHAR = /[\w.@+-]/;
/** Whether `line` names the path `needle` as a whole path (not `a.js` inside `data.js` or `a.json`). */
function namesPath(line, needle) {
  if (!needle) return false;
  const ln = slashes(line);
  for (let i = ln.indexOf(needle); i >= 0; i = ln.indexOf(needle, i + 1)) {
    const before = i > 0 ? ln[i - 1] : '';
    const after = ln[i + needle.length] || '';
    if ((before === '' || !NAME_CHAR.test(before)) && (after === '' || !/[\w]/.test(after)) && !(after === '.' && /^\.\w/.test(ln.slice(i + needle.length)))) return true;
  }
  return false;
}

/** Lines of failed checks that name one of the changed files (pure; tested). */
function problemsInChangedFiles(res, changedAbs, cwd, { maxLines = 40 } = {}) {
  if (!res || res.ok || !Array.isArray(res.checks)) return '';
  const base = slashes(cwd).replace(/\/+$/, '');
  const needles = [];
  for (const f of changedAbs || []) {
    const abs = slashes(f);
    if (!abs) continue;
    needles.push(abs);
    if (base && abs.startsWith(base + '/')) needles.push(abs.slice(base.length + 1));
  }
  if (!needles.length) return '';
  const hasNeedle = (ln) => needles.some((n) => namesPath(ln, n));
  const out = [];
  for (const c of res.checks) {
    if (!c || c.ok) continue;
    const lines = String(c.output || '').split(/\r?\n/);
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (hasNeedle(ln)) {
        hits.push(ln.trimEnd());
        // tsc / eslint put the message on the same line; python/node often on the next one or two.
        // Only continuation lines (indented, or "SomethingError: …"), never another file's diagnostic.
        for (let j = 1; j <= 3 && i + j < lines.length; j++) {
          const nx = lines[i + j];
          if (hasNeedle(nx) || !(/^\s+\S/.test(nx) || /^\w*(Error|Exception)\b/.test(nx))) break;
          hits.push('    ' + nx.trim());
        }
      }
    }
    if (hits.length) out.push(`[${c.name}]`, ...hits);
    if (out.length >= maxLines) break;
  }
  return out.slice(0, maxLines).join('\n');
}

module.exports = { problemsInChangedFiles, isCodeFile, changedCodeFiles, namesPath };
