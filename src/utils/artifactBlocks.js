// Artifacts page (hand test 3 Dec 00:00, installed 1.7.40): "Make a small stopwatch as one HTML file…
// and show it to me as an artifact" wrote stopwatch.html, yet the Artifacts page listed one "text"
// artifact: the one-line `open "…/stopwatch.html"` command copied from the answer. Two rules now:
// 1. A short shell command or a one- or two-line note is not an artifact.
// 2. The pages, drawings and documents the agent wrote in this chat are artifacts, shown first.

const SHELL_LANGS = new Set(['sh', 'bash', 'zsh', 'shell', 'console', 'terminal', 'ps', 'ps1', 'powershell', 'pwsh', 'cmd', 'bat', 'batch', 'fish']);

/** Is this fenced block worth an artifact tab? */
export function isArtifactBlock(block) {
  if (!block || typeof block.code !== 'string') return false;
  const lang = String(block.lang || 'text').toLowerCase().trim();
  const lines = block.code.split('\n').filter((l) => l.trim()).length;
  if (!lines) return false;
  if (SHELL_LANGS.has(lang) && lines <= 2) return false;
  if ((lang === 'text' || lang === 'txt' || lang === 'plaintext') && lines <= 2) return false;
  return true;
}

// Files the agent writes that read well as an artifact (preview + code).
const FILE_LANG = { html: 'html', htm: 'html', svg: 'svg', md: 'markdown', markdown: 'markdown', mmd: 'mermaid', mermaid: 'mermaid' };
// The CLIs' own scratch files are never the user's work.
const INTERNAL = /\/(\.claude|\.codex|\.gemini|\.cursor)\/|\/scratchpad\/|\/(private\/)?tmp\/claude-/i;

/** Paths of web pages, SVGs and Markdown files written or edited in this chat, newest last, at most `max`. */
export function fileArtifactPaths(tools = [], max = 8) {
  const seen = new Map();
  for (const t of Array.isArray(tools) ? tools : []) {
    if (!t) continue;
    const nm = String(t.name || '');
    if (!/^(Write|Edit|MultiEdit|StrReplace|write_file|edit_file)$/.test(nm)) continue;
    if (t.isError === true || t.status === 'error') continue;
    const p = String((t.args && (t.args.file_path || t.args.path)) || '').trim();
    if (!p || INTERNAL.test(p.replace(/\\/g, '/'))) continue; // Windows paths too (hunt 59 r4, item 9)
    const ext = (p.split('.').pop() || '').toLowerCase();
    if (!FILE_LANG[ext]) continue;
    seen.delete(p);
    seen.set(p, FILE_LANG[ext]);
  }
  return [...seen.entries()].slice(-max).map(([path, lang]) => ({ path, lang, label: path.replace(/\\/g, '/').split('/').pop() }));
}

/** The Artifacts page's list: written files first, then artifacts the agent opened, then real code blocks. */
export function artifactList({ files = [], explicit = [], blocks = [] } = {}) {
  const out = [];
  for (const f of files) if (f && typeof f.code === 'string' && f.code) out.push({ lang: f.lang, code: f.code, label: f.label, path: f.path });
  for (const a of explicit) if (a) out.push({ lang: a.language || 'text', code: a.content, label: a.name });
  const fileCodes = new Set(out.map((b) => b.code.trim()));
  for (const b of blocks) if (isArtifactBlock(b) && !fileCodes.has(String(b.code).trim())) out.push(b);
  return out;
}
