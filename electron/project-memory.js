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
  fs.mkdirSync(path.dirname(f.path), { recursive: true });
  fs.writeFileSync(f.path, body, 'utf8');
  return { ok: true, path: f.path };
}

/** Delete one bullet line, but only if it still says what the page showed. */
function removeLine(cwd, key, line, expectText) {
  const f = fileFor(cwd, key);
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

module.exports = { FILES, list, write, removeLine, bullets, fileFor };
