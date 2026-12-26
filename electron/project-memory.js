'use strict';
// Item 46e: what Akron remembers about one project, for the Memory page. Only these files, all
// inside the project folder, are listed, read and written:
//   .akron/context/preferences.md  standing preferences (loaded into every main-agent turn)
//   .akron/context/notes.md        ongoing work notes
//   .akron/MEMORY.md               facts the agent saved with the remember tool (scope project)
//   AGENTS.md                      project instructions for every agent
//   CLAUDE.md                      project instructions read by Claude Code and Akron
// A file that does not exist yet is listed (exists: false) so it can be started from the page.

const fs = require('fs');
const path = require('path');

const FILES = [
  { key: 'preferences', rel: path.join('.akron', 'context', 'preferences.md'), label: 'Preferences', hint: 'Standing preferences for this project. Every chat here reads them.' },
  { key: 'notes', rel: path.join('.akron', 'context', 'notes.md'), label: 'Work notes', hint: 'Short notes on ongoing work.' },
  { key: 'memory', rel: path.join('.akron', 'MEMORY.md'), label: 'Remembered facts', hint: 'What the agent saved for this project with its remember tool.' },
  { key: 'agents', rel: 'AGENTS.md', label: 'AGENTS.md', hint: 'Project instructions every agent follows.' },
  { key: 'claude', rel: 'CLAUDE.md', label: 'CLAUDE.md', hint: 'Project instructions Claude Code and Akron read.' },
];
const MAX_BYTES = 256 * 1024;

// A cloned repo must not turn these files into links: `.akron -> ~/.autobot`, `CLAUDE.md -> ~/.ssh/id_rsa`.
function allowed(p, base) {
  try {
    const cc = require('./claudeconfig');
    try { fs.lstatSync(p); } catch (_) {
      // Not there yet: the nearest existing parent must still lead inside the project.
      // realpath of the nearest existing ancestor + the missing tail (realOrResolved only handles one level).
      let anc = path.resolve(p); const tail = [];
      for (;;) {
        try { fs.lstatSync(anc); break; } catch (_) {}
        const up = path.dirname(anc);
        if (up === anc) break;
        tail.unshift(path.basename(anc)); anc = up;
      }
      const real = path.join(cc.realOrResolved(anc), ...tail);
      return cc.isInsideDir(real, cc.realOrResolved(base)) && !cc.isCredentialPath(real);
    }
    return cc.projectFileAllowed(p, base);
  } catch (_) { return false; }
}
function hasLinkBelow(base, p) {
  // Any symlink between the project folder and the file (the file itself included) blocks a write.
  const rel = path.relative(base, p);
  // The project folder itself may be a link (a project opened through /tmp or a linked folder): memory_add already
  // requires a model-chosen folder to resolve inside the chat's real workspace, so ws/link -> /outside is refused there.
  let cur = base;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    try { if (fs.lstatSync(cur).isSymbolicLink()) return true; } catch (_) { return false; }
  }
  return false;
}

function root(cwd) {
  const r = String(cwd || '').trim();
  if (!r) throw new Error('Open a project folder in this chat first.');
  return path.resolve(r);
}

function fileFor(cwd, key) {
  const f = FILES.find((x) => x.key === key);
  if (!f) throw new Error('Not a project memory file.');
  const base = root(cwd);
  const p = path.join(base, f.rel);
  if (!path.resolve(p).startsWith(base + path.sep)) throw new Error('Outside the project.');
  return { ...f, path: p };
}

/** Bullet lines ("- …", "* …", "1. …") with their line numbers, for one-by-one delete. */
function bullets(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((ln, i) => {
    const m = ln.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (m && !/^\[[ xX]\]\s/.test(m[1])) out.push({ line: i, text: m[1].trim() });
  });
  return out;
}

function list(cwd) {
  const base = root(cwd);
  const files = FILES.map((f) => {
    const p = path.join(base, f.rel);
    let st = null;
    if (!allowed(p, base)) return { key: f.key, label: f.label, hint: f.hint, rel: f.rel.replace(/\\/g, '/'), path: p, exists: false, bytes: 0, updatedAt: 0, content: '', bullets: [], blocked: true };
    try { st = fs.statSync(p); } catch (_) {}
    let content = '';
    if (st && st.isFile()) { try { content = fs.readFileSync(p, 'utf8').slice(0, MAX_BYTES); } catch (_) {} }
    return { key: f.key, label: f.label, hint: f.hint, rel: f.rel.replace(/\\/g, '/'), path: p, exists: Boolean(st && st.isFile()), bytes: st ? st.size : 0, updatedAt: st ? st.mtimeMs : 0, content, bullets: bullets(content) };
  });
  return { ok: true, root: base, files };
}

function write(cwd, key, text) {
  const f = fileFor(cwd, key);
  const body = String(text == null ? '' : text);
  if (Buffer.byteLength(body) > MAX_BYTES) return { ok: false, error: 'That is too long for a memory file (256 KB).' };
  const base = root(cwd);
  if (!allowed(f.path, base) || hasLinkBelow(base, f.path)) return { ok: false, error: 'Not saved: that file or its folder is a link, so nothing was written through it.' };
  fs.mkdirSync(path.dirname(f.path), { recursive: true });
  if (!allowed(f.path, base) || hasLinkBelow(base, f.path)) return { ok: false, error: 'Not saved: that file or its folder is a link, so nothing was written through it.' };
  // The page shows at most MAX_BYTES of a file: saving that text back would cut off the rest (hunt 61).
  let shown = 0;
  try { shown = fs.readFileSync(f.path, 'utf8').length; } catch (_) { /* a new file */ }
  if (shown > MAX_BYTES) return { ok: false, error: 'Not saved: this file is longer than 256 KB and only its start is shown here. Edit it in an editor.' };
  fs.writeFileSync(f.path, body, 'utf8');
  return { ok: true, path: f.path };
}

/** Delete one bullet line, but only if it still says what the page showed. */
function removeLine(cwd, key, line, expectText) {
  const f = fileFor(cwd, key);
  const base = root(cwd);
  if (!allowed(f.path, base) || hasLinkBelow(base, f.path)) return { ok: false, error: 'Not changed: that file or its folder is a link.' };
  let text;
  try { text = fs.readFileSync(f.path, 'utf8'); } catch (_) { return { ok: false, error: 'That file is gone.' }; }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const i = Number(line);
  const b = bullets(text).find((x) => x.line === i);
  if (!b) return { ok: false, error: 'That line is not a note.' };
  if (expectText != null && b.text !== String(expectText).trim()) return { ok: false, error: 'The file changed; look again before deleting.' };
  lines.splice(i, 1);
  fs.writeFileSync(f.path, lines.join(eol), 'utf8');
  return { ok: true };
}

module.exports = { FILES, list, write, removeLine, bullets, fileFor, allowed, hasLinkBelow };
