// Clickable file paths in the IDE terminal: compiler errors, stack traces and test
// failures ("src/app.ts:12:5", "./lib/x.py(3,1)", 'File "main.py", line 7') open the
// file at that line. URLs are left to the web-links addon.

const PATH = String.raw`((?:[A-Za-z]:[\\/]|~?\.{0,2}[\\/])?(?:[\w.@+-]+[\\/])*[\w.@+-]*\.[A-Za-z][A-Za-z0-9]{0,7})`;
const WITH_POS = new RegExp(PATH + String.raw`(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\))?`, 'g');
const PY = /File "([^"]+)", line (\d+)/g;

/** Every file reference in one terminal line: [{ start, end, text, path, line, col }] (end exclusive). */
export function findFileLinks(text) {
  const s = String(text || '');
  const out = [];
  const taken = [];
  const overlaps = (a, b) => taken.some(([x, y]) => a < y && b > x);
  for (const m of s.matchAll(PY)) {
    const start = m.index + m[0].indexOf('"') + 1;
    const end = start + m[1].length;
    out.push({ start, end, text: m[1], path: m[1], line: Number(m[2]), col: 1 });
    taken.push([m.index, m.index + m[0].length]);
  }
  for (const m of s.matchAll(WITH_POS)) {
    const full = m[0];
    const p = m[1];
    const start = m.index;
    const end = start + full.length;
    if (overlaps(start, end)) continue;
    const before = s.slice(Math.max(0, start - 3), start);
    if (/:\/\/?$|[\w@]$/.test(before) && !/\s$/.test(before)) continue; // part of a URL or a longer word
    if (/^\d+(\.\d+)+$/.test(p.replace(/^v/, ''))) continue; // version numbers
    const line = Number(m[2] || m[4] || 0) || null;
    const col = Number(m[3] || m[5] || 0) || null;
    const hasDir = /[\\/]/.test(p);
    // A bare "name.ext" is only a link with a line number (cuts noise like "Node.js").
    if (!hasDir && !line) continue;
    out.push({ start, end, text: full, path: p, line, col });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Absolute path for a reference, resolved against the workspace folder. */
export function resolveTerminalPath(p, cwd, home = '') {
  const s = String(p || '');
  if (/^([A-Za-z]:[\\/]|\/)/.test(s)) return s;
  if (s.startsWith('~/') && home) return home.replace(/\/$/, '') + s.slice(1);
  const base = String(cwd || '').replace(/[\\/]+$/, '');
  const parts = (base ? base.split('/') : []);
  for (const seg of s.split(/[\\/]/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  return (base.startsWith('/') && !parts.join('/').startsWith('/') ? '/' : '') + parts.join('/');
}
