// VS Code file icon theme lookup (pure; tested in node).
// Order, as in VS Code: file name > file extension (longest first) > language id > default.
// Folders: folder name (expanded variant when open) > folder / folderExpanded.
// Light themes use the theme's `light` associations first, then the base ones.

/** Language id for a file name, from Monaco-style language definitions. */
export function languageIdFor(name, languages) {
  const nm = String(name || '').toLowerCase();
  if (!nm) return '';
  let best = '';
  let bestLen = 0;
  for (const l of languages || []) {
    if (!l || !l.id) continue;
    for (const f of l.filenames || []) if (String(f).toLowerCase() === nm) return l.id;
    for (const e of l.extensions || []) {
      const ext = String(e).toLowerCase();
      if (ext && nm.endsWith(ext) && ext.length > bestLen) { best = l.id; bestLen = ext.length; }
    }
  }
  return best;
}

/** "a.test.ts" -> ["test.ts", "ts"]; ".eslintrc.json" -> ["eslintrc.json", "json"]. */
export function extensionCandidates(name) {
  const nm = String(name || '').toLowerCase();
  const out = [];
  for (let i = nm.indexOf('.'); i >= 0; i = nm.indexOf('.', i + 1)) {
    const ext = nm.slice(i + 1);
    if (ext) out.push(ext);
  }
  return out;
}

function sections(theme, { light, highContrast }) {
  const out = [];
  if (highContrast && theme.highContrast) out.push(theme.highContrast);
  if (light && theme.light) out.push(theme.light);
  out.push(theme);
  return out;
}

/** Definition id for a file or folder, or '' when the theme has none. */
export function resolveIconId(theme, { name = '', isDir = false, expanded = false, isRoot = false, languageId = '', light = false, highContrast = false } = {}) {
  if (!theme) return '';
  const secs = sections(theme, { light, highContrast });
  const inMap = (key, k) => { for (const s of secs) { const m = s[key]; if (m && typeof m === 'object' && typeof m[k] === 'string') return m[k]; } return ''; };
  const plain = (key) => { for (const s of secs) if (typeof s[key] === 'string' && s[key]) return s[key]; return ''; };
  const nm = String(name || '').toLowerCase();
  if (isDir) {
    if (isRoot) {
      const r = (expanded && inMap('rootFolderNamesExpanded', nm)) || inMap('rootFolderNames', nm) || (expanded && plain('rootFolderExpanded')) || plain('rootFolder');
      if (r) return r;
    }
    return (expanded && inMap('folderNamesExpanded', nm)) || inMap('folderNames', nm) || (expanded && plain('folderExpanded')) || plain('folder');
  }
  const byName = inMap('fileNames', nm);
  if (byName) return byName;
  for (const ext of extensionCandidates(nm)) { const id = inMap('fileExtensions', ext); if (id) return id; }
  if (languageId) { const id = inMap('languageIds', String(languageId).toLowerCase()); if (id) return id; }
  return plain('file');
}
