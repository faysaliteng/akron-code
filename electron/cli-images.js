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

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg' };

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
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length) return '';
    const name = `img-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}.${EXT[m[1].toLowerCase()] || 'png'}`;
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

module.exports = { materializeImages, saveDataUrl, imageLine, baseDir, safeId };
