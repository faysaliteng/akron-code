// Breakpoints and watch expressions, persisted per workspace in
// localStorage. Breakpoints are kept as a flat [{ file, line, condition? }]
// list, which is what MonacoPane's gutter decorations read.

const BP_KEY = 'akron.ide.breakpoints.v1:';
const WATCH_KEY = 'akron.ide.watches.v1:';

function readJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (_) {
    return fallback;
  }
}

function writeJson(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}

export function sanitizeBreakpoints(list) {
  const seen = new Set();
  const out = [];
  for (const bp of Array.isArray(list) ? list : []) {
    if (!bp || typeof bp.file !== 'string' || !bp.file) continue;
    const line = Number(bp.line);
    if (!Number.isInteger(line) || line < 1) continue;
    const key = `${bp.file}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: bp.file, line, ...(bp.condition ? { condition: String(bp.condition) } : {}) });
  }
  return out;
}

export function loadBreakpoints(cwd) {
  return sanitizeBreakpoints(readJson(BP_KEY + (cwd || ''), []));
}

export function saveBreakpoints(cwd, list) {
  writeJson(BP_KEY + (cwd || ''), sanitizeBreakpoints(list));
}

export function loadWatches(cwd) {
  const v = readJson(WATCH_KEY + (cwd || ''), []);
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : [];
}

export function saveWatches(cwd, list) {
  writeJson(WATCH_KEY + (cwd || ''), Array.isArray(list) ? list : []);
}

export function toggleBreakpointIn(list, file, line) {
  const exists = list.some((bp) => bp.file === file && bp.line === line);
  return exists ? list.filter((bp) => !(bp.file === file && bp.line === line)) : [...list, { file, line }];
}

export function breakpointsForFile(list, file) {
  return list.filter((bp) => bp.file === file).sort((a, b) => a.line - b.line);
}
