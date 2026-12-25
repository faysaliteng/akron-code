// Attachment helpers: image downscale/re-encode (smaller, EXIF/GPS stripped), the model payload
// (images only on the newest picture message), and per-chat composer attachments.
import { useState, useRef, useCallback } from 'react';
import { summarizeTrace, stripEchoedTrace } from './traceSummary.js';
import { summarizeTeam } from './teamSummary.js';

export const MAX_IMAGE_SIDE = 1568;
export const KEEP_PNG_BELOW = 1024 * 1024; // small screenshots stay lossless
export const MAX_ANIMATED_BYTES = 2 * 1024 * 1024; // GIF/SVG kept as is up to this size
export const MAX_IMAGE_INPUT = 25 * 1024 * 1024;

// Pure: the size a picture is scaled to (long side <= max, never enlarged, never 0).
export function targetDimensions(w, h, max = MAX_IMAGE_SIDE) {
  w = Math.max(1, Math.round(Number(w) || 0)); h = Math.max(1, Math.round(Number(h) || 0));
  const long = Math.max(w, h);
  if (long <= max) return { width: w, height: h, scaled: false };
  const k = max / long;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)), scaled: true };
}

// Pure: what to do with a picture. keep = send as is, reject = too big and cannot be re-encoded,
// png/jpeg = re-encode to that type.
export function imageDecision({ type = '', size = 0, hasAlpha = false } = {}) {
  const t = String(type).toLowerCase();
  if (t === 'image/gif' || t === 'image/svg+xml') {
    return size <= MAX_ANIMATED_BYTES
      ? { action: 'keep' }
      : { action: 'reject', reason: `${t === 'image/gif' ? 'GIF' : 'SVG'} is larger than ${MAX_ANIMATED_BYTES / 1048576} MB; convert it to PNG or JPEG` };
  }
  if (size > MAX_IMAGE_INPUT) return { action: 'reject', reason: 'image is larger than 25 MB' };
  if (hasAlpha || (t === 'image/png' && size < KEEP_PNG_BELOW)) return { action: 'reencode', type: 'image/png' };
  return { action: 'reencode', type: 'image/jpeg', quality: 0.85 };
}

function blobToDataUrl(blob) { return new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(blob); }); }

// Pure: any pixel not fully opaque? Every pixel of up to ~1 M is checked, else a stride of pixels.
export function canvasHasAlpha(d) {
  const px = d.length >> 2; const step = px > 1048576 ? Math.ceil(px / 1048576) : 1;
  for (let p = 0; p < px; p += step) if (d[p * 4 + 3] < 255) return true;
  return false;
}
async function alphaOf(ctx, w, h) {
  try { return canvasHasAlpha(ctx.getImageData(0, 0, Math.max(1, w), Math.max(1, h)).data); } catch (_) {}
  return false;
}

// File/Blob -> { dataUrl } or { error }. Never throws.
export async function imageToDataUrl(file) {
  const size = file.size || 0; let type = file.type || '';
  if (!type) { const m = /\.(\w+)$/.exec(file.name || ''); type = m ? ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' }[m[1].toLowerCase()] || '') : ''; }
  let dec = imageDecision({ type, size });
  if (dec.action === 'reject') return { error: `${file.name || 'image'}: ${dec.reason}` };
  if (dec.action === 'keep') { const u = await blobToDataUrl(file); return u ? { dataUrl: u } : { error: `${file.name || 'image'}: could not be read` }; }
  try {
    const bmp = await createImageBitmap(file);
    const { width, height } = targetDimensions(bmp.width, bmp.height);
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
    const ctx = cv.getContext('2d'); ctx.drawImage(bmp, 0, 0, width, height);
    if (bmp.close) bmp.close();
    if (dec.type === 'image/jpeg' && await alphaOf(ctx, width, height)) dec = { action: 'reencode', type: 'image/png' };
    const blob = cv.convertToBlob ? await cv.convertToBlob({ type: dec.type, quality: dec.quality }) : await new Promise((r) => cv.toBlob(r, dec.type, dec.quality));
    const u = blob && await blobToDataUrl(blob);
    if (u) return { dataUrl: u };
  } catch (_) { /* fall through to the original */ }
  // A picture this browser cannot decode (TIFF, a broken file) would be refused by the model on every later turn (hunt 61).
  if (!/^image\/(jpe?g|png|gif|webp)$/i.test(type)) return { error: `${file.name || 'image'}: could not be read` };
  if (size > 8 * 1024 * 1024) return { error: `${file.name || 'image'}: could not be resized` };
  const u = await blobToDataUrl(file);
  return u ? { dataUrl: u } : { error: `${file.name || 'image'}: could not be read` };
}

// Messages for the model. Pictures go out only on the newest user message that has any; older
// ones become a plain-text placeholder so a long chat does not re-send every image each turn.
export function buildPayloadMessages(msgs) {
  const hasImg = (m) => m.role === 'user' && (m.attachments || []).some((a) => a.isImage && a.dataUrl);
  let keep = -1; msgs.forEach((m, i) => { if (hasImg(m)) keep = i; });
  // The note of a reply's tool actions goes at the top of the next user message, in Akron's voice, not at
  // the end of the reply: a small model copied it into its own answers (owner, 13 Dec 2026). A reply with
  // no user message after it keeps its note.
  const noteFor = (m) => (m && m.role === 'assistant' ? (Array.isArray(m.tools) && m.tools.length ? summarizeTrace(m.tools) : '') + summarizeTeam(m.subAgents) : '');
  const nextUser = (i) => { for (let j = i + 1; j < msgs.length; j++) if (msgs[j] && msgs[j].role === 'user') return j; return -1; };
  const carried = new Map();
  msgs.forEach((m, i) => {
    const note = noteFor(m);
    const j = note ? nextUser(i) : -1;
    if (j >= 0) carried.set(j, (carried.get(j) || '') + note);
  });
  return msgs.map((m, i) => {
    const atts = m.attachments || [];
    const isImg = (a) => a.isImage && a.dataUrl;
    const images = i === keep || m.role !== 'user' ? atts.filter(isImg) : [];
    const textAtts = atts.filter((a) => !(isImg(a) && (i === keep || m.role !== 'user')));
    let textPart = m.content || '';
    if (m.role === 'assistant') {
      textPart = stripEchoedTrace(textPart);
      if (nextUser(i) < 0) textPart += noteFor(m); // summarizeTrace(m.tools), kept only when nothing follows
    }
    if (carried.has(i)) textPart = carried.get(i).replace(/^\s+/, '') + '\n\n---\n\n' + textPart;
    const old = textAtts.filter(isImg);
    const files = textAtts.filter((a) => !isImg(a));
    if (files.length) {
      textPart += '\n\nAttached files:\n' + files.map((a) => (a.isText && a.content != null
        ? `\n--- FILE: ${a.name} ---\n${a.content}\n--- END FILE: ${a.name} ---`
        : (a.error ? `\n[Attached image not sent: ${a.error}]` : `\n[Attached file: ${a.name} (${a.size} bytes, binary)]`))).join('\n');
    }
    if (old.length) textPart += '\n\n' + old.map((a) => `[image: ${a.name} — sent earlier]`).join('\n');
    if (images.length) {
      const parts = [];
      if (textPart.trim()) parts.push({ type: 'text', text: textPart });
      for (const img of images) parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
      return { role: m.role, content: parts };
    }
    const out = { role: m.role, content: textPart };
    if (m.tool_calls) out.tool_calls = m.tool_calls;
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
    if (m.name) out.name = m.name;
    return out;
  });
}

// Pure: the per-chat map after an update for chat `k` (upd is a list or a function of the old list).
export function applyChatAttachmentUpdate(m, k, upd) {
  const cur = m[k] || [];
  const next = typeof upd === 'function' ? upd(cur) : upd;
  if (!next || !next.length) { if (!(k in m)) return m; const { [k]: _gone, ...rest } = m; return rest; }
  return { ...m, [k]: next };
}
// Pure: the per-chat map without chat `id`'s bucket (a deleted chat).
export function dropChatBucket(m, id) {
  if (!id || !(id in m)) return m;
  const { [id]: _gone, ...rest } = m;
  return rest;
}
// Pure: a setter that always writes to chat `k`, whenever its updater actually runs.
export function makeChatSetter(setByChat, k) {
  return (upd) => setByChat((m) => applyChatAttachmentUpdate(m, k, upd));
}

// Composer attachments kept per chat: a draft survives switching away and back. The chat key is
// captured when the setter is CALLED (not when React runs the updater), so clearing after a send
// in a new chat empties the 'draft' bucket. bindChat() returns a setter fixed to the current chat
// for slow drops/pastes that finish after the user switched chats; bindChat(id) one for chat `id`, for a
// chat that was opened in the same moment and is not the current one yet (a new sub-chat).
export function useChatAttachments(activeId) {
  const key = activeId || 'draft';
  const keyRef = useRef(key); keyRef.current = key;
  const [byChat, setByChat] = useState({});
  const set = useCallback((upd) => { const k = keyRef.current; setByChat((m) => applyChatAttachmentUpdate(m, k, upd)); }, []);
  const bindChat = useCallback((id) => makeChatSetter(setByChat, id || keyRef.current), []);
  const clear = useCallback((id) => setByChat((m) => dropChatBucket(m, id)), []);
  return [byChat[key] || EMPTY, set, bindChat, clear];
}
const EMPTY = [];

// Hunt 44. Pure: does this composer text run a slash command? Only when its first word looks like
// one ("/goal", "/mcp:srv:prompt"); a pasted path such as "/Users/me/a.js has a bug" is a message.
// Hunt 45: a bare top-level folder ("/tmp", "/etc is full") is a path, not a command, unless `knownCommands`
// (names with or without the slash) lists it.
const ROOT_FOLDER_RE = /^\/(tmp|etc|usr|var|users|home|opt|private|volumes|bin|sbin|dev|proc|mnt)$/i;
export function isSlashCommandText(text, knownCommands) {
  const t = String(text == null ? '' : text).trim();
  if (!t.startsWith('/')) return false;
  if (t === '/') return true; // opens the command list
  const first = t.split(/\s/)[0];
  if (!/^\/[a-z][\w:.-]*$/i.test(first)) return false;
  if (knownCommands) {
    const list = knownCommands instanceof Set ? [...knownCommands] : (Array.isArray(knownCommands) ? knownCommands : []);
    const name = first.slice(1).toLowerCase();
    if (list.some((c) => String(c || '').replace(/^\//, '').toLowerCase() === name)) return true;
  }
  return !ROOT_FOLDER_RE.test(first);
}

// Hunt 44. Pure: the live thinking text with a new piece added, capped to its newest part.
export const THINKING_CAP = 12000;
export function appendThinking(prev, t, cap = THINKING_CAP) {
  const merged = String(prev || '') + String(t || '');
  return merged.length > cap ? merged.slice(-cap) : merged;
}

// Hunt 44. Pure: waiting streamed text is kept per run AND chat, and only text of a run that is still
// live is applied (a stopped run's leftover never lands in the next run of the same chat).
export function pendingTextAdd(map, chatKey, runId, text) {
  const k = String(chatKey) + '\u0001' + String(runId || '');
  const cur = map.get(k);
  map.set(k, { chatKey, runId: runId || null, text: (cur ? cur.text : '') + text });
}
export function pendingTextDrain(map, isLive) {
  const out = [];
  for (const e of map.values()) {
    if (e.runId && typeof isLive === 'function' && !isLive(e.runId)) continue;
    out.push(e);
  }
  map.clear();
  return out;
}
