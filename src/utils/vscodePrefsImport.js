// Item 46h: VS Code editor settings -> Akron's typography settings (the same `settings.typography`
// the Settings page writes). A value the user already changed in Akron is never overwritten;
// keys Akron has no place for are reported as not used.
import { DEFAULT_TYPOGRAPHY, normalizeTypography, EDITOR_WORD_WRAP, EDITOR_LINE_NUMBERS } from '../typography.js';

const bool = (v) => (typeof v === 'boolean' ? v : null);

// VS Code key -> the typography fields it sets (null when the value cannot be used).
export const VSCODE_EDITOR_MAP = {
  'editor.fontFamily': (v) => (typeof v === 'string' && v.trim() ? { monoPreset: 'custom', monoCustomFont: v.trim() } : null),
  'editor.fontSize': (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? { monoSize: Number(v) } : null),
  // VS Code also takes a font-feature string here ("'ss01'"), which means ligatures on.
  'editor.fontLigatures': (v) => (typeof v === 'string' ? { ligatures: v.trim() !== '' && v.trim() !== 'false' } : (bool(v) === null ? null : { ligatures: v })),
  'editor.tabSize': (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 16 ? { editorTabSize: Number(v) } : null),
  'editor.wordWrap': (v) => (EDITOR_WORD_WRAP.includes(v) ? { editorWordWrap: v } : null),
  'editor.lineNumbers': (v) => (EDITOR_LINE_NUMBERS.includes(v) ? { editorLineNumbers: v } : null),
  'editor.minimap.enabled': (v) => (bool(v) === null ? null : { editorMinimap: v }),
};

/**
 * prefs: { 'editor.fontSize': 15, ... } as read from VS Code's settings.json.
 * Returns { typography, changed, added: [key], skipped: [{ name, reason }] }.
 */
export function applyVsCodeEditorPrefs(currentTypography, prefs) {
  const cur = normalizeTypography(currentTypography);
  const next = { ...cur };
  const added = [];
  const skipped = [];
  for (const [key, value] of Object.entries(prefs && typeof prefs === 'object' ? prefs : {})) {
    const convert = VSCODE_EDITOR_MAP[key];
    if (!convert) { skipped.push({ name: key, reason: 'not used by Akron' }); continue; }
    const patch = convert(value);
    if (!patch) { skipped.push({ name: key, reason: 'value not understood' }); continue; }
    const want = normalizeTypography({ ...cur, ...patch });
    const fields = Object.keys(patch);
    if (fields.every((f) => cur[f] === want[f])) { skipped.push({ name: key, reason: 'already the same in Akron' }); continue; }
    if (fields.some((f) => cur[f] !== DEFAULT_TYPOGRAPHY[f])) { skipped.push({ name: key, reason: 'you already changed it in Akron' }); continue; }
    for (const f of fields) next[f] = want[f];
    added.push(key);
  }
  return { typography: normalizeTypography(next), changed: added.length > 0, added, skipped };
}

/**
 * Finish an Import & Migrate result: apply each pending VS Code row to the typography settings and
 * fill in that row's added / skipped. Returns { result, typography, changed }.
 */
export function finishPrefsImport(result, currentTypography) {
  if (!result || !Array.isArray(result.summary)) return { result, typography: currentTypography, changed: false };
  let typography = currentTypography;
  let changed = false;
  let addedCount = Number(result.addedCount) || 0;
  let skippedCount = Number(result.skippedCount) || 0;
  const summary = result.summary.map((row) => {
    if (!row || !row.pending) return row;
    const r = applyVsCodeEditorPrefs(typography, row.prefs);
    typography = r.typography;
    changed = changed || r.changed;
    addedCount += r.added.length;
    skippedCount += r.skipped.length;
    const { pending, prefs, ...rest } = row;
    return { ...rest, added: [...row.added, ...r.added], skipped: [...r.skipped, ...row.skipped] };
  });
  return { result: { ...result, summary, addedCount, skippedCount }, typography, changed };
}
