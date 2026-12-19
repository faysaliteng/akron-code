import { linkPreference, linkTarget, askLinkPreference } from './linkOpen.js';
// Pure helpers for clickable file chips, bare domain linkification, and path resolution.

const FILE_EXT_RE = /\.(?:md|markdown|mdx|txt|json|ya?ml|toml|js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|c|cpp|h|hpp|cs|rb|php|sh|zsh|bash|css|scss|less|html?|xml|svg|csv|sql|env|log|ini|conf|lock)(?::(\d+))?$/i;

// Hunt 43: a path on another machine — "//host/share/x.md", "\\host\share\x.md" or file://host/… —
// is never opened from a chip or link: reading it would make Windows connect to that host over SMB
// (and send the user's NTLM hash). file:///… and file://localhost/… are local.
export function isNetworkPath(raw) {
  const s = String(raw == null ? '' : raw).replace(/[\x00-\x20\x7f-\x9f]+/g, '');
  if (/^[\\/]{2}/.test(s)) return true;
  if (!/^file:/i.test(s)) return false;
  if (/^file:[\\/]{4,}/i.test(s)) return true;
  const two = /^file:[\\/]{2}([^\\/?#]*)/i.exec(s);
  if (two && two[1] && two[1].toLowerCase() !== 'localhost') return true;
  try {
    const u = new URL(s);
    if (u.hostname && u.hostname.toLowerCase() !== 'localhost') return true;
    return /^[\\/]{2}/.test(decodeURIComponent(u.pathname));
  } catch (_) { return true; }
}

export function parseFileToken(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 260 || /[\r\n]/.test(s)) return null;
  if (isNetworkPath(s)) return null;
  if (/^(?:https?|mailto|tel|ftp|session|data):/i.test(s)) return null;
  if (s.startsWith('-') || s.startsWith('@') || s.includes('://')) return null;
  if (/\s/.test(s) && !/^(?:\/|\.{1,2}\/|~\/|[A-Za-z]:\\)/.test(s)) return null;

  const lineMatch = FILE_EXT_RE.exec(s);
  if (!lineMatch) return null;
  // `!= null`, not truthiness: "a.js:0" has a line part too (hunt 59 r4, item 15).
  const line = lineMatch[1] != null ? Number(lineMatch[1]) : null;
  const cleanPath = line != null ? s.slice(0, -lineMatch[1].length - 1) : s;
  if (!cleanPath || /^\.\.?$/.test(cleanPath)) return null;
  return { path: cleanPath, line };
}

export function isMarkdownPath(fp) {
  return /\.(?:md|markdown|mdx)$/i.test(String(fp || '').trim());
}

export function isHtmlPath(fp) {
  return /\.(?:html?|htm)$/i.test(String(fp || '').trim());
}

export function resolveAgainstCwd(fp, cwd) {
  let p = String(fp || '').trim();
  if (!p) return '';
  if (/^file:\/\//i.test(p)) {
    try { p = decodeURIComponent(new URL(p).pathname).replace(/^\/(?=[A-Za-z]:)/, ''); } catch (_) { p = p.replace(/^file:\/\//i, ''); }
  }
  if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('~/')) return p;
  const base = String(cwd || '').replace(/[\\/]+$/, '');
  if (!base) return p;
  const clean = p.replace(/^\.[\\/]/, '');
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  return base + sep + clean;
}

const BARE_DOMAIN_PATH_RE = /(^|[\s(])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|ai|app|dev|co|edu|gov|me|gg|xyz|tv|sh|cloud|tools|live|news|blog)(?:\/[^\s<>)"'`\]]*)?)/gi;

// Spans that must never be re-linkified: code, reference definitions `[x]: url "t"`, inline links
// (with optional title), HTML tags, and URLs. Every quantifier is capped and bracket classes exclude
// the opener, so a long run of `[` or `<` fails in one step per position (linear).
const MD_PROTECT_RE = new RegExp('(' + [
  '`[^`\\n]+`',
  '^[ \\t]{0,3}\\[[^\\][\\n]{1,500}\\]:[ \\t]*(?:<[^<>\\n]{1,2000}>|[^\\s<]{1,2000})(?:[ \\t]+(?:"[^"\\n]{0,500}"|\'[^\'\\n]{0,500}\'|\\([^()\\n]{0,500}\\)))?[ \\t]*$',
  '\\[[^\\][\\n]{1,500}\\]\\((?:<[^<>\\n]{1,2000}>|[^)\\s]{1,2000})(?:[ \\t]+(?:"[^"\\n]{0,500}"|\'[^\'\\n]{0,500}\'))?[ \\t]*\\)',
  '<[^<>\\n]{1,300}>',
  'https?:\\/\\/[^\\s<>"\'`)\\]]+',
].join('|') + ')', 'gim');

function linkifyPlainSegment(seg) {
  return seg.replace(BARE_DOMAIN_PATH_RE, (full, prefix, rawHostPath, offset, src) => {
    const preChar = offset > 0 ? src[offset - 1] : '';
    if (preChar === '/' || preChar === '@' || preChar === ':') return full;
    // Only linkify bare hosts without a path if they don't collide with filenames
    // and have at least one subdomain or explicit path segment.
    const clean = rawHostPath.replace(/[.,;:!?*_~]+$/, '');
    const trailing = rawHostPath.slice(clean.length);
    const hasPath = clean.includes('/');
    const dotCount = (clean.split('/')[0].match(/\./g) || []).length;
    if (!hasPath && dotCount < 2) return full;
    if (/\.(?:js|jsx|ts|tsx|md|json|html?|css|py|sh|svg|png|jpe?g|webp|txt|log)$/i.test(clean)) {
      return full;
    }
    return `${prefix}[${clean}](https://${clean})${trailing}`;
  });
}

/**
 * Convert bare domain/path URLs (`community.lovable.app/events`, `luma.com/lovable`)
 * in markdown prose into explicit `[text](https://...)` links while skipping
 * fenced code blocks, inline code spans, and existing markdown/HTML links.
 */
export function linkifyBareDomains(md) {
  const src = String(md || '');
  if (!src) return '';
  // Split out fenced code blocks first so we never rewrite code examples. A fence still being
  // streamed (no closing fence yet) is code too (hunt 59 r4, item 15), as in protectMath.
  const fenceParts = src.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g);
  return fenceParts.map((part, idx) => {
    if (idx % 2 === 1) return part;
    // Protect inline code spans, markdown links `[label](url)`, and HTML tags `<...>`.
    // Bounded so a long run of unclosed `[` or `<` stays linear; a huge segment is left as it is.
    if (part.length > 100000) return part;
    const inlineParts = part.split(MD_PROTECT_RE);
    return inlineParts.map((chunk, j) => {
      if (j % 2 === 1) return chunk;
      return linkifyPlainSegment(chunk);
    }).join('');
  }).join('');
}

// The line a file link points at: file:///a/b.js#L2, #L2C25 or #L2-L9 (null when there is none).
export function fileLinkLine(href) {
  const m = /#L(\d+)/i.exec(String(href || ''));
  return m ? Number(m[1]) || null : null;
}

export function attachDocumentLinkRouter({ openSessionDeepLink, openDocPreview, openInIde, openPreview, openExternal }) {
  const onClick = (e) => {
    // Inside the IDE the preview pane is not on screen (it lives in the Agent view), so a file link
    // clicked there opens in the IDE's editor at its line (item 92 F3, 5 Dec: the docked agent's
    // "report.js" link did nothing).
    const inIde = !!(e.target && e.target.closest && e.target.closest('.ide-workbench'));
    const chip = e.target && e.target.closest ? e.target.closest('[data-akron-file]') : null;
    if (chip) {
      e.preventDefault();
      e.stopPropagation();
      const fp = chip.getAttribute('data-akron-file') || '';
      const ln = Number(chip.getAttribute('data-akron-line')) || null;
      if (!fp || isNetworkPath(fp)) return;
      if (e.altKey || inIde) openInIde(fp, { line: ln });
      else openDocPreview(fp, ln);
      return;
    }
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    const href = String(a.getAttribute('href') || '').trim();
    if (!href) return;
    if (href.startsWith('session://')) {
      e.preventDefault();
      openSessionDeepLink(href);
      return;
    }
    if (/^file:/i.test(href) || /^[\\/]{2}/.test(href)) {
      e.preventDefault();
      if (isNetworkPath(href)) { e.stopPropagation(); return; }
      const ln = fileLinkLine(href);
      if (e.altKey || inIde) openInIde(href, { line: ln });
      else openDocPreview(href, ln);
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      const externalOnly = a.dataset.external === 'true' || !!a.closest('.settings-modal, .prov-manual, .modal');
      if (externalOnly && !e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      const go = (pref) => {
        if (!pref) return;
        if (linkTarget(pref, e) === 'browser' && openExternal) openExternal(href);
        else openPreview(href, { newTab: true });
      };
      // Asked once, on the first link click; the answer is remembered.
      const pref = linkPreference();
      if (pref) go(pref);
      else askLinkPreference().then(go);
    }
  };
  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
}

