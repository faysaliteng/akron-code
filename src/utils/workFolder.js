// Which folder a conversation's work is really in, from the files it wrote.

// A CLI's own scratch and temp files are never where the user's project is. Hand test 3 Dec 00:05:
// Claude wrote a helper script in its scratchpad (/private/tmp/claude-501/…/scratchpad/make.js) and the
// .docx with that script, so the only "written" path was the scratch one and the guard moved the chat
// into the temp folder (the IDE, the Environment tab and the next turn would all have worked there).
const SCRATCH_PATH = /[\\/](scratchpad|\.claude|\.codex|\.gemini|\.cursor|\.autobot[\\/]tmp)[\\/]|^(\/private)?\/tmp\/(claude|codex|gemini|agy|cursor|kimi|grok|copilot)[-\w]*\/|^\/var\/folders\/|[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i;
export function isScratchPath(p) { return SCRATCH_PATH.test(String(p || '')); }

// Absolute paths of the files a conversation wrote or edited.
export function writtenPaths(messages) {
  const out = [];
  for (const m of messages || []) {
    for (const t of (m && Array.isArray(m.tools)) ? m.tools : []) {
      if (!t || !/^(write|edit|multiedit|create_file|str_replace|apply_patch|notebookedit|update_file)/i.test(String(t.name || ''))) continue;
      const a = t.args || {};
      const p = a.file_path || a.path || a.filePath || a.filename;
      if (typeof p === 'string' && /^(\/|~\/|[A-Za-z]:[\\/])/.test(p) && !isScratchPath(p)) out.push(p);
    }
  }
  return out;
}

/**
 * A conversation can start a new project inside its folder ("make a small
 * website" -> it writes small-website/index.html). The IDE should then show that
 * project, not the folder around it. Returns that subfolder when the latest turn
 * that wrote files put every one of them inside one new first-level folder of
 * `cwd` (one no earlier turn wrote into); '' otherwise.
 */
export function newProjectFolder(messages, cwd) {
  const list = Array.isArray(messages) ? messages : [];
  const base = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!base) return '';
  let idx = -1;
  let last = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const p = writtenPaths([list[i]]).filter((x) => x.startsWith('/') || /^[A-Za-z]:/.test(x));
    if (p.length) { idx = i; last = p.map((x) => x.replace(/\\/g, '/')); break; }
  }
  if (!last.length) return '';
  const rel = last.map((p) => (p.startsWith(base + '/') ? p.slice(base.length + 1) : null));
  if (rel.some((r) => r === null || !r.includes('/'))) return ''; // outside the folder, or a file directly in it
  const firsts = new Set(rel.map((r) => r.split('/')[0]));
  if (firsts.size !== 1) return '';
  const first = [...firsts][0];
  if (!first || first.startsWith('.') || /^(node_modules|dist|build|src|lib|test|tests|public|docs)$/i.test(first)) return '';
  const inside = base + '/' + first + '/';
  if (writtenPaths(list.slice(0, idx)).some((p) => p.replace(/\\/g, '/').startsWith(inside))) return '';
  return { dir: base + '/' + first, turn: idx };
}
