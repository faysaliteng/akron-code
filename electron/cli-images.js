'use strict';
// Plan item 45 (as in Cloudroom): pictures reach the CLI agents as files. A picture pasted into a chat
// used to be dropped on the way to Claude Code, Codex and the other CLIs; they got only the text.
// Now each picture is saved once per chat under ~/.autobot/attachments/<chat>/, named by its content
// so the same picture is the same file on every turn, and its place in the message becomes one line
// with the path. The model opens it with its own tool (Claude Code's Read, Codex's image viewer);
// Codex's app-server also gets the newest message's pictures as pictures. A picture is therefore not
// sent again with every later turn: after its first use the chat carries only its path.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/heic': 'heic', 'image/heif': 'heif', 'image/tiff': 'tiff' };
const MAX_BYTES = 25 * 1024 * 1024; // a pasted picture larger than this is not written to disk

/** The picture's real type from its first bytes ('' when unknown): the file's name must match what it holds. */
function sniffExt(buf) {
  if (!buf || buf.length < 4) return '';
  const b = buf;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.slice(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (b.length >= 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a)) return 'tiff';
  if (b.length >= 12 && b.slice(4, 8).toString('latin1') === 'ftyp') {
    const brand = b.slice(8, 12).toString('latin1');
    if (/^avi[fs]$/.test(brand)) return 'avif';
    if (/^(heic|heix|hevc|hevx|heim|heis)$/.test(brand)) return 'heic';
    if (/^(mif1|msf1)$/.test(brand)) return 'heif';
  }
  const head = b.slice(0, 512).toString('utf8').trimStart();
  if (/^(<\?xml[\s\S]*?)?<svg[\s>]/i.test(head) || /^<svg[\s>]/i.test(head)) return 'svg';
  return '';
}

function baseDir() {
  // A test without its own AUTOBOT_HOME never writes into the real ~/.autobot.
  if (process.env.NODE_TEST_CONTEXT && !process.env.AUTOBOT_HOME) return path.join(os.tmpdir(), 'akron-test-attachments');
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'attachments');
}

// Same folder names as compaction-archive's safeId: `..`/`.`/a leading dot never name a folder above.
function safeId(id) {
  // The hashed name (re-hunt 43): `cli:abc` and `cli_abc` no longer share a pictures folder, so deleting one chat
  // never removes the other's pictures. Pictures already saved keep their old paths (the chat text names them).
  return require('./compaction-archive').safeId(id);
}

/** Saves a data: URL picture for this chat; returns its path, or '' when it is not a picture. */
function saveDataUrl(url, convId) {
  const m = /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/i.exec(String(url || ''));
  if (!m) return '';
  try {
    // Size first, from the text, before decoding: base64 is 4 characters for every 3 bytes.
    if (Math.floor(m[2].replace(/\s+/g, '').length * 3 / 4) > MAX_BYTES + 3) return '';
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > MAX_BYTES) return '';
    const ext = sniffExt(buf) || EXT[m[1].toLowerCase()] || (m[1].toLowerCase().split('/')[1] || '').replace(/[^a-z0-9]/g, '').slice(0, 8) || 'img';
    const name = `img-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}.${ext}`;
    const dir = path.join(baseDir(), safeId(convId));
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, buf, { mode: 0o600 });
    }
    return file;
  } catch (_) {
    return '';
  }
}

/** Removes a chat's saved pictures (call it when the chat is deleted). Returns true when a folder was removed. */
function removeChat(convId) {
  if (convId == null || convId === '') return false;
  try {
    const root = baseDir();
    const dir = path.join(root, safeId(convId));
    if (path.dirname(dir) !== root || !fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch (_) { return false; }
}

/** The line that stands for a picture in the text a CLI gets (the same on every turn). */
function imageLine(where) {
  return /^https?:/i.test(where)
    ? `[Image: ${where}]`
    : `[Image: ${where} (open it with your file-reading or image tool to see it)]`;
}

function urlOf(part) {
  if (!part || typeof part !== 'object') return '';
  if (part.type === 'image_url') return String((part.image_url && (part.image_url.url || part.image_url)) || '');
  if (part.type === 'image') {
    const src = part.source || {};
    if (src.type === 'base64' && src.data) return `data:${src.media_type || 'image/png'};base64,${src.data}`;
    return String(src.url || part.url || '');
  }
  return '';
}

/**
 * Pictures in the chat become files and path lines. Returns { messages, latestImages }: the messages
 * with every picture replaced by its line (text otherwise unchanged), and the files of the newest
 * user message's pictures.
 */
function materializeImages(messages, convId) {
  const list = Array.isArray(messages) ? messages : [];
  let lastUser = -1;
  list.forEach((m, i) => { if (m && m.role === 'user') lastUser = i; });
  const latestImages = [];
  let changed = false;
  const out = list.map((m, i) => {
    if (!m || !Array.isArray(m.content) || !m.content.some((p) => urlOf(p))) return m;
    changed = true;
    const parts = m.content.map((p) => {
      const url = urlOf(p);
      if (!url) return p;
      const file = /^data:/i.test(url) ? saveDataUrl(url, convId) : '';
      const where = file || (/^https?:/i.test(url) ? url : '');
      if (!where) return { type: 'text', text: '[Image: could not be saved]' };
      if (file && i === lastUser) latestImages.push(file);
      return { type: 'text', text: imageLine(where) };
    });
    return { ...m, content: parts };
  });
  return { messages: changed ? out : list, latestImages };
}

module.exports = { materializeImages, saveDataUrl, imageLine, baseDir, safeId, removeChat, sniffExt, MAX_BYTES };
