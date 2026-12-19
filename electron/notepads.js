'use strict';
// Notepads (Cursor parity, 11 Dec 2026): reusable markdown notes kept by Akron, per project and
// global. Made, renamed, edited, deleted and searched in the Notepads panel
// (src/components/notepads/NotepadsPage.jsx); attached to a message with @notepad:<name>
// (turn-mentions.js); read by the agent with the read-only NotepadRead tool (tools.js).
//
// Stored under Akron's data folder (AUTOBOT_HOME, default ~/.autobot):
//   notepads/global/<name>.md
//   notepads/projects/<sha256(project folder) first 16 hex>/<name>.md  (+ project.json naming the folder)
// A name is 1-60 characters of letters, digits, dot, dash and underscore, so it is also the
// @notepad:<name> token and the file name. Lookups ignore case; a project notepad hides a global
// one of the same name.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,59}$/;
const MAX_CHARS = 200000; // one notepad
const MAX_PER_SCOPE = 500;
const SCOPES = ['project', 'global'];

function dataDir() { return process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'); }
function root() { return path.join(dataDir(), 'notepads'); }

// Windows device names cannot be files, with or without an extension (con, con.txt, COM1.md ...).
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
function cleanName(name) {
  const n = String(name == null ? '' : name).trim().replace(/\.md$/i, '');
  if (!NAME_RE.test(n) || n.endsWith('.') || n.endsWith(' ') || n.includes('..') || WIN_RESERVED_RE.test(n)) return '';
  return n;
}
/** A name for typed text: spaces to dashes, other characters dropped ("Release checklist" -> "Release-checklist"). */
function suggestName(text) {
  return String(text || '').trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '').replace(/^[.]+/, '').replace(/\.{2,}/g, '.').replace(/\.+$/, '').slice(0, 60);
}

function projectKey(cwd) { return crypto.createHash('sha256').update(path.resolve(String(cwd))).digest('hex').slice(0, 16); }

function scopeDir(scope, cwd) {
  if (scope === 'global') return path.join(root(), 'global');
  if (scope === 'project') {
    if (!cwd || !path.isAbsolute(String(cwd))) return '';
    return path.join(root(), 'projects', projectKey(cwd));
  }
  return '';
}

function ensureScopeDir(scope, cwd) {
  const dir = scopeDir(scope, cwd);
  if (!dir) throw new Error(scope === 'project' ? 'Open a project folder to keep project notepads.' : 'Unknown notepad scope.');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (scope === 'project') {
    const meta = path.join(dir, 'project.json');
    if (!fs.existsSync(meta)) { try { fs.writeFileSync(meta, JSON.stringify({ cwd: path.resolve(cwd) }) + '\n', { mode: 0o600 }); } catch (_) {} }
  }
  return dir;
}

function entries(scope, cwd) {
  const dir = scopeDir(scope, cwd);
  if (!dir) return [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.md')); } catch (_) { return []; }
  const out = [];
  for (const f of names) {
    const name = cleanName(f);
    if (!name) continue;
    const file = path.join(dir, f);
    let st;
    try { st = fs.lstatSync(file); } catch (_) { continue; }
    if (!st.isFile()) continue; // never follow a symlink out of Akron's folder
    out.push({ name, scope, file, size: st.size, updatedAt: st.mtimeMs });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The entry for `name` in `scope` (case ignored), or null. */
function find(name, scope, cwd) {
  const n = cleanName(name);
  if (!n) return null;
  return entries(scope, cwd).find((e) => e.name.toLowerCase() === n.toLowerCase()) || null;
}

function readFile(e) {
  try { return fs.readFileSync(e.file, 'utf8'); } catch (_) { return ''; }
}

const preview = (text) => String(text || '').replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, 140);

/** Every notepad for this project and the global ones: [{ name, scope, size, updatedAt, preview }]. */
function list({ cwd = '' } = {}) {
  const out = [];
  for (const scope of SCOPES) {
    for (const e of entries(scope, cwd)) out.push({ name: e.name, scope, size: e.size, updatedAt: e.updatedAt, preview: preview(readFile(e).slice(0, 2000)) });
  }
  return out;
}

/** Notepads whose name or text contains every word of `query`, with a short snippet. */
function search({ cwd = '', query = '' } = {}) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return list({ cwd });
  const out = [];
  for (const scope of SCOPES) {
    for (const e of entries(scope, cwd)) {
      const text = readFile(e);
      const hay = (e.name + '\n' + text).toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
      const at = text.toLowerCase().indexOf(words[0]);
      const snippet = at >= 0 ? text.slice(Math.max(0, at - 50), at + 90).replace(/\s+/g, ' ').trim() : preview(text);
      out.push({ name: e.name, scope, size: e.size, updatedAt: e.updatedAt, preview: preview(text.slice(0, 2000)), snippet });
    }
  }
  return out;
}

function read({ name, scope, cwd = '' } = {}) {
  const e = scope ? find(name, scope, cwd) : resolve(name, cwd);
  if (!e) return { ok: false, error: `No notepad named ${cleanName(name) || String(name || '')}.` };
  return { ok: true, name: e.name, scope: e.scope, content: readFile(e), updatedAt: e.updatedAt };
}

function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function checkContent(content) {
  const c = String(content == null ? '' : content);
  if (c.length > MAX_CHARS) throw new Error(`A notepad holds up to ${MAX_CHARS.toLocaleString('en-US')} characters.`);
  return c;
}

function create({ name, scope = 'project', cwd = '', content = '' } = {}) {
  const n = cleanName(name);
  if (!n) return { ok: false, error: 'A name is 1 to 60 letters, digits, dots, dashes or underscores.' };
  if (!SCOPES.includes(scope)) return { ok: false, error: 'Unknown notepad scope.' };
  const dir = ensureScopeDir(scope, cwd);
  if (find(n, scope, cwd)) return { ok: false, error: `A notepad named ${n} already exists here.` };
  if (entries(scope, cwd).length >= MAX_PER_SCOPE) return { ok: false, error: `There are already ${MAX_PER_SCOPE} notepads here.` };
  writeAtomic(path.join(dir, n + '.md'), checkContent(content));
  return { ok: true, name: n, scope };
}

function save({ name, scope = 'project', cwd = '', content = '' } = {}) {
  const e = find(name, scope, cwd);
  if (!e) return { ok: false, error: `No notepad named ${cleanName(name) || String(name || '')}.` };
  writeAtomic(e.file, checkContent(content));
  return { ok: true, name: e.name, scope, updatedAt: Date.now() };
}

function rename({ name, scope = 'project', cwd = '', newName } = {}) {
  const e = find(name, scope, cwd);
  if (!e) return { ok: false, error: `No notepad named ${cleanName(name) || String(name || '')}.` };
  const n = cleanName(newName);
  if (!n) return { ok: false, error: 'A name is 1 to 60 letters, digits, dots, dashes or underscores.' };
  const other = find(n, scope, cwd);
  if (other && other.file !== e.file) return { ok: false, error: `A notepad named ${n} already exists here.` };
  const target = path.join(path.dirname(e.file), n + '.md');
  if (target !== e.file) {
    // A change of case only: through a temporary name (case-insensitive file systems).
    const tmp = `${e.file}.${Date.now()}.renaming`;
    fs.renameSync(e.file, tmp);
    fs.renameSync(tmp, target);
  }
  return { ok: true, name: n, scope };
}

function remove({ name, scope = 'project', cwd = '' } = {}) {
  const e = find(name, scope, cwd);
  if (!e) return { ok: false, error: `No notepad named ${cleanName(name) || String(name || '')}.` };
  fs.unlinkSync(e.file);
  return { ok: true };
}

/** `name` for a turn: this project's notepad first, then the global one. */
function resolve(name, cwd = '') {
  return find(name, 'project', cwd) || find(name, 'global', cwd);
}

/** What @notepad:<name> attaches: { ok, text }. */
function contextFor(name, cwd = '', { maxChars = 8000 } = {}) {
  const e = resolve(name, cwd);
  if (!e) {
    const names = list({ cwd }).map((x) => x.name).slice(0, 20);
    return { ok: false, text: `No notepad named ${cleanName(name) || name}.${names.length ? ' Notepads: ' + names.join(', ') : ' There are no notepads yet.'}` };
  }
  let text = readFile(e);
  if (text.length > maxChars) text = text.slice(0, Math.max(0, maxChars - 60)) + `\n…[cut at ${maxChars} characters; NotepadRead reads the rest]`;
  return { ok: true, text: `Notepad "${e.name}" (${e.scope === 'project' ? 'this project' : 'global'}):\n${text || '(empty)'}` };
}

/** The NotepadRead tool: no name lists the notepads (or searches with query); a name returns its text. */
function toolRead(args = {}, { cwd = '' } = {}) {
  const a = args && typeof args === 'object' ? args : {};
  const name = String(a.name || '').trim();
  if (!name) {
    const rows = a.query ? search({ cwd, query: String(a.query) }) : list({ cwd });
    if (!rows.length) return a.query ? `No notepad matches "${String(a.query).slice(0, 80)}".` : 'There are no notepads yet. The user makes them in the Notepads panel.';
    return `Notepads (${rows.length}):\n` + rows.slice(0, 100).map((r) => `- ${r.name} (${r.scope}, ${r.size} bytes)${r.snippet ? ': …' + r.snippet + '…' : r.preview ? ': ' + r.preview : ''}`).join('\n')
      + '\nRead one with NotepadRead { name }.';
  }
  const offset = Math.max(0, Math.floor(Number(a.offset) || 0));
  const limit = Math.min(50000, Math.max(1000, Math.floor(Number(a.limit) || 20000)));
  const r = read({ name, scope: a.scope === 'global' || a.scope === 'project' ? a.scope : undefined, cwd });
  if (!r.ok) return r.error + ' Call NotepadRead with no name to list them.';
  const part = r.content.slice(offset, offset + limit);
  const more = offset + limit < r.content.length ? `\n…[${r.content.length - offset - limit} more characters; call again with offset ${offset + limit}]` : '';
  return `Notepad "${r.name}" (${r.scope}):\n${part || '(empty)'}${more}`;
}

module.exports = { list, search, read, create, save, rename, remove, resolve, contextFor, toolRead, cleanName, suggestName, projectKey, NAME_RE, MAX_CHARS, MAX_PER_SCOPE, SCOPES };
