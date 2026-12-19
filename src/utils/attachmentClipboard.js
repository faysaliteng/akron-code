// Reuse an image or file from any earlier message in a new message: copy it
// (images go to the system clipboard as real images) or drag it into the
// composer. Files travel through a small in-app clipboard keyed by a marker
// line, so pasting that marker in the composer re-attaches the whole file.
//
// Hunt 53 item 7: the stored copy is capped (a multi-MB image used to compete with the
// chats' localStorage quota), a failed save removes the stale entry instead of leaving an
// older file under the same name, and a paste only attaches the entry whose id and time match
// the marker that was copied.

const KEY = 'autobot:attachClipboard';
const MARK_PREFIX = '[Akron attachment] ';
export const MAX_STORED_BYTES = 256 * 1024;

export const AKRON_ATTACHMENT_MIME = 'text/akron-attachment';

let memClip = null; // the last copy of this window (also the only copy when it was too big to store)

function slim(att) {
  if (!att) return null;
  const { name, size, isImage, isText, mimeType, dataUrl, content, path } = att;
  return { name, size, isImage, isText, mimeType, dataUrl, content, path };
}

const ls = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (_) { return null; } };

/** The clipboard entry for an attachment: its slim copy plus an id and the copy time (pure). */
export function clipboardEntry(att, now = Date.now(), rand = Math.random()) {
  const a = slim(att);
  if (!a) return null;
  return { ...a, copyId: now.toString(36) + '-' + rand.toString(36).slice(2, 8), copiedAt: now };
}

/** The marker line put on the system clipboard for an entry: its name and id (pure). */
export function markerFor(entry) {
  return MARK_PREFIX + ((entry && entry.name) || 'file') + ' #' + ((entry && entry.copyId) || '');
}

/**
 * Keep an entry in storage when it fits; above the cap (or when the save fails) the old entry is
 * removed so a stale file with the same name cannot come back. Returns 'stored' or 'memory'.
 */
export function storeClipboardEntry(storage, entry) {
  if (!storage || !entry) return 'memory';
  let json = '';
  try { json = JSON.stringify(entry); } catch (_) { json = ''; }
  if (!json || json.length > MAX_STORED_BYTES) {
    try { storage.removeItem(KEY); } catch (_) {}
    return 'memory';
  }
  try { storage.setItem(KEY, json); return 'stored'; } catch (_) {
    try { storage.removeItem(KEY); } catch (_) {}
    return 'memory';
  }
}

/** The entry when the pasted text is exactly its marker (name and id), else null (pure). */
export function pasteMatch(text, entry) {
  if (!entry || !entry.copyId || !entry.copiedAt) return null;
  return String(text || '').trim() === markerFor(entry) ? entry : null;
}

function readStored(storage) {
  try {
    const a = JSON.parse((storage && storage.getItem(KEY)) || 'null');
    return a && typeof a === 'object' ? a : null;
  } catch (_) { return null; }
}

export async function copyAttachment(att) {
  const entry = clipboardEntry(att);
  if (!entry) return false;
  memClip = entry;
  storeClipboardEntry(ls(), entry);
  const api = typeof window !== 'undefined' ? window.autobot : null;
  if (entry.isImage && entry.dataUrl && api && api.clipboardWriteImage) {
    const r = await api.clipboardWriteImage(entry.dataUrl).catch(() => null);
    if (r && r.ok) return true;
  }
  const marker = markerFor(entry);
  try {
    if (api && api.clipboardWrite) await api.clipboardWrite(marker);
    else await navigator.clipboard.writeText(marker);
  } catch (_) {}
  return true;
}

/** The attachment a pasted marker line refers to, or null. */
export function attachmentForPaste(text) {
  const t = String(text || '').trim();
  if (!t.startsWith(MARK_PREFIX)) return null;
  const hit = pasteMatch(t, memClip) || pasteMatch(t, readStored(ls()));
  return hit ? slim(hit) : null;
}

export function startAttachmentDrag(e, att) {
  try {
    e.dataTransfer.setData(AKRON_ATTACHMENT_MIME, JSON.stringify(slim(att)));
    e.dataTransfer.effectAllowed = 'copy';
  } catch (_) {}
}
