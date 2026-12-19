// Clickable file paths in the IDE terminal: compiler errors, stack traces and test
// failures ("src/app.ts:12:5", "./lib/x.py(3,1)", 'File "main.py", line 7') open the
// file at that line. URLs are left to the web-links addon.

const PATH = String.raw`((?:[A-Za-z]:[\\/]|(?<![^\s"'(\x60])\\\\[\w.$@+-]+\\[\w.$@+-]+\\|~?\.{0,2}[\\/])?(?:[\w.@+-]+[\\/])*[\w.@+-]*\.[A-Za-z][A-Za-z0-9]{0,7})`;
const WITH_POS = new RegExp(PATH + String.raw`(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\))?`, 'g');
// Regex backtracking on a long run without a dot is quadratic: only the first MAX_SCAN characters of a line are scanned.
const MAX_SCAN = 2000;
const PY = /File "([^"]+)", line (\d+)/g;

/** Every file reference in one terminal line: [{ start, end, text, path, line, col }] (end exclusive). */
export function findFileLinks(text) {
  const s = String(text || '').slice(0, MAX_SCAN);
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
    let p = m[1];
    let start = m.index;
    const end = start + full.length;
    if (overlaps(start, end)) continue;
    const before = s.slice(Math.max(0, start - 3), start);
    if (/:\/\/?$|[\w@]$/.test(before) && !/\s$/.test(before)) continue; // part of a URL or a longer word
    if (/^\d+(\.\d+)+$/.test(p.replace(/^v/, ''))) continue; // version numbers
    // A printed escape ("\\n", "\\t") right before a path: the n/r/t belongs to the escape, not the path.
    let shown = full;
    const esc = /\\+[nrt](?=[\w.@+-]*\/)/.exec(p);
    if (esc) { const cut = esc.index + esc[0].length; p = p.slice(cut); shown = full.slice(cut); start += cut; }
    const line = Number(m[2] || m[4] || 0) || null;
    const col = Number(m[3] || m[5] || 0) || null;
    const hasDir = /[\\/]/.test(p);
    // A bare "name.ext" is only a link with a line number (cuts noise like "Node.js").
    if (!hasDir && !line) continue;
    out.push({ start, end, text: shown, path: p, line, col });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Absolute path for a reference, resolved against the workspace folder. */
export function resolveTerminalPath(p, cwd, home = '') {
  const s = String(p || '');
  if (/^([A-Za-z]:[\\/]|\/|\\\\[^\\/])/.test(s)) return s; // drive, POSIX root, or UNC (\\server\share)
  if (home && /^~[\\/]/.test(s)) {
    const h = String(home).replace(/[\\/]+$/, '');
    const hw = /^[A-Za-z]:|^\\\\/.test(h) || (h.includes('\\') && !h.includes('/'));
    const tail = s.slice(2);
    return h + (hw ? '\\' + tail.replace(/\//g, '\\') : '/' + tail);
  }
  const raw = String(cwd || '');
  const win = /^[A-Za-z]:|^\\\\/.test(raw) || (raw.includes('\\') && !raw.includes('/'));
  const sep = win ? '\\' : '/';
  const base = raw.replace(/[\\/]+$/, '');
  // Keep a drive letter / UNC server share / leading slash as the root; the rest are walkable segments.
  let root = '';
  let rest = base;
  let m;
  if ((m = /^([A-Za-z]:)(?:[\\/]|$)/.exec(base))) { root = m[1] + sep; rest = base.slice(m[0].length); }
  else if ((m = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(base)) && win) { root = sep + sep + m[1] + sep + m[2] + sep; rest = base.slice(m[0].length); }
  else if (/^[\\/]/.test(raw)) { root = sep; rest = base.replace(/^[\\/]+/, ''); }
  let parts = rest ? rest.split(/[\\/]+/).filter(Boolean) : [];
  // On Windows "\a\b.js" is relative to the drive (or share) root of the folder, not to the folder itself.
  if (win && root && s.startsWith('\\')) parts = [];
  for (const seg of s.split(/[\\/]/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  return root + parts.join(sep);
}
