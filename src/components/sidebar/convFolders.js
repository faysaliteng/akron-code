// Folders the user makes for conversations in Recents (item 18). A conversation
// keeps its folder name in `folder` (saved with the conversation); the list of
// folders, including empty ones, is kept in this window's storage so a new folder
// stays until it is deleted.
const KEY = 'autobot:convFolders';

export function cleanFolderName(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

export function loadFolders(storage) {
  try {
    const st = storage || window.localStorage;
    const a = JSON.parse(st.getItem(KEY) || '[]');
    return Array.isArray(a) ? [...new Set(a.map(cleanFolderName).filter(Boolean))] : [];
  } catch (_) {
    return [];
  }
}

export function saveFolders(list, storage) {
  try { (storage || window.localStorage).setItem(KEY, JSON.stringify([...new Set((list || []).map(cleanFolderName).filter(Boolean))])); } catch (_) {}
}

/** Every folder to show: the saved order first, then any a conversation names. */
export function folderList(saved, convs) {
  const out = [...(saved || [])];
  for (const c of convs || []) {
    const f = c && cleanFolderName(c.folder);
    if (f && !out.includes(f)) out.push(f);
  }
  return out;
}

/** Rename a folder: the list and every conversation in it. */
export function renameFolder(saved, convs, from, to) {
  const a = cleanFolderName(from);
  const b = cleanFolderName(to);
  if (!a || !b || a === b) return { folders: saved, convs };
  const folders = [...new Set((saved || []).map((f) => (f === a ? b : f)))];
  if (!folders.includes(b)) folders.push(b);
  // A chat's folder is compared cleaned, as folderList shows it ("Work  " is the folder "Work").
  return { folders, convs: (convs || []).map((c) => (c && cleanFolderName(c.folder) === a ? { ...c, folder: b } : c)) };
}

/** Delete a folder: its conversations go back to their project groups. */
export function deleteFolder(saved, convs, name) {
  const a = cleanFolderName(name);
  return { folders: (saved || []).filter((f) => cleanFolderName(f) !== a), convs: (convs || []).map((c) => (c && cleanFolderName(c.folder) === a ? { ...c, folder: undefined } : c)) };
}
