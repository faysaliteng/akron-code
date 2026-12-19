'use strict';
// Plan item 29 (study 02 §9.6): a per-project memory store with one writer for preferences.
//   <project>/.akron/context/preferences.md  the user's standing preferences for this project
//   <project>/.akron/context/notes.md        ongoing work (short, factual)
//   <project>/.akron/context/docs/*.md       lasting project context (listed, read on demand)
// preferences.md is loaded into every main-agent turn like CLAUDE.md; only the main agent writes
// it, after asking "just this time or always?"; team workers never save preferences; the chat shows
// "Memory updated" when a file here changes.

const fs = require('fs');
const path = require('path');

const PREFS_CAP = 6000;
const NOTES_TAIL = 3000;

function contextDir(cwd) { return cwd ? path.join(String(cwd), '.akron', 'context') : ''; }

function readCapped(file, cap, tail = false) {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (!t) return '';
    if (t.length <= cap) return t;
    return tail ? '…' + t.slice(-cap) : t.slice(0, cap) + '\n…';
  } catch (_) { return ''; }
}

/** The block for the main agent's prompt: the rule, then the project's preferences and notes. */
function loadProjectContext(cwd) {
  const dir = contextDir(cwd);
  const hint = 'Standing preferences for this project go in .akron/context/preferences.md: only you (the main agent) write it, short and factual, and before saving one ask the user whether it applies just this time or always. Team workers never save preferences.';
  if (!dir || !fs.existsSync(dir)) return hint;
  const prefs = readCapped(path.join(dir, 'preferences.md'), PREFS_CAP);
  const notes = readCapped(path.join(dir, 'notes.md'), NOTES_TAIL, true);
  let docs = [];
  try { docs = fs.readdirSync(path.join(dir, 'docs')).filter((n) => /\.md$/i.test(n)).slice(0, 30); } catch (_) {}
  return [
    hint + ' Ongoing work goes in notes.md; re-read a file before rewriting it.',
    prefs ? `preferences.md:\n${prefs}` : '',
    notes ? `notes.md (latest part):\n${notes}` : '',
    docs.length ? `docs/: ${docs.join(', ')} (read one when it matters)` : '',
  ].filter(Boolean).join('\n\n');
}

function isContextPath(p, cwd) {
  if (!p) return false;
  const dir = contextDir(cwd);
  const abs = path.resolve(String(cwd || '.'), String(p));
  if (dir && (abs === dir || abs.startsWith(dir + path.sep))) return true;
  return /(^|[\\/])\.akron[\\/]context[\\/]/.test(String(p));
}

function isPreferencesPath(p, cwd) {
  return isContextPath(p, cwd) && /(^|[\\/])preferences\.md$/i.test(String(p));
}

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'mcp__workspace__write_file', 'mcp__workspace__edit_file']);
function editedPath(name, args = {}) {
  if (!EDIT_TOOLS.has(String(name || ''))) return '';
  return String(args.file_path || args.path || args.filePath || '');
}

module.exports = { contextDir, loadProjectContext, isContextPath, isPreferencesPath, editedPath, EDIT_TOOLS };
