// Reuse an image or file from any earlier message in a new message: copy it
// (images go to the system clipboard as real images) or drag it into the
// composer. Files travel through a small in-app clipboard keyed by a marker
// line, so pasting that marker in the composer re-attaches the whole file.

const KEY = 'autobot:attachClipboard';
const MARK_PREFIX = '[Akron attachment] ';

export const AKRON_ATTACHMENT_MIME = 'text/akron-attachment';

function slim(att) {
  if (!att) return null;
  const { name, size, isImage, isText, mimeType, dataUrl, content, path } = att;
  return { name, size, isImage, isText, mimeType, dataUrl, content, path };
}

export async function copyAttachment(att) {
  const a = slim(att);
  if (!a) return false;
  try { localStorage.setItem(KEY, JSON.stringify(a)); } catch (_) {}
  const api = typeof window !== 'undefined' ? window.autobot : null;
  if (a.isImage && a.dataUrl && api && api.clipboardWriteImage) {
    const r = await api.clipboardWriteImage(a.dataUrl).catch(() => null);
    if (r && r.ok) return true;
  }
  const marker = MARK_PREFIX + (a.name || 'file');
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
  try {
    const a = JSON.parse(localStorage.getItem(KEY) || 'null');
    return a && t === MARK_PREFIX + (a.name || 'file') ? a : null;
  } catch (_) {
    return null;
  }
}

export function startAttachmentDrag(e, att) {
  try {
    e.dataTransfer.setData(AKRON_ATTACHMENT_MIME, JSON.stringify(slim(att)));
    e.dataTransfer.effectAllowed = 'copy';
  } catch (_) {}
}
