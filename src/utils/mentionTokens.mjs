// @-mention tokens in the composer and in sent messages (Cursor parity, 11 Dec 2026).
// Same grammar as electron/mention-tokens.js, which reads them in the main process and attaches the
// context; test/mention-tokens.test.js keeps the two in step. See that file for the token list.

const TOKEN_RE = /(^|\s)@(git:(?:diff|log|branch:[^\s@]+|[0-9a-fA-F]{7,40})|chat:[A-Za-z0-9_-]{3,80}|docs:[A-Za-z0-9._-]{1,60}|notepad:[A-Za-z0-9._-]{1,60}|rule:[^\s@]{1,160}|web(?=[,;:!?)\]}'".]*(?:\s|$))|[^\s@]+)/g;
const TRAIL_PUNCT = /[,;:!?)\]}'"]+$/;

// `@web` followed by punctuation ("look it up @web, then …", "search @web.") is still @web
// (hunt 59 r4, item 4): the token stops before the punctuation, as it does for a file at a sentence end.
function classify(body) {
  if (body === 'web') return { kind: 'web', value: '' };
  if (body.startsWith('git:')) {
    const v = body.slice(4);
    if (v === 'diff' || v === 'log') return { kind: 'git', sub: v, value: v };
    if (v.startsWith('branch:')) return v.length > 7 ? { kind: 'git', sub: 'branch', value: v.slice(7) } : null;
    return /^[0-9a-fA-F]{7,40}$/.test(v) ? { kind: 'git', sub: 'commit', value: v.toLowerCase() } : null;
  }
  if (body.startsWith('chat:')) return /^[A-Za-z0-9_-]{3,80}$/.test(body.slice(5)) ? { kind: 'chat', value: body.slice(5) } : null;
  if (body.startsWith('docs:')) { const v = body.slice(5).replace(/\.+$/, ''); return /^[A-Za-z0-9._-]{1,60}$/.test(v) ? { kind: 'docs', value: v.toLowerCase() } : null; }
  if (body.startsWith('notepad:')) { const v = body.slice(8).replace(/\.+$/, ''); return /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,59}$/.test(v) ? { kind: 'notepad', value: v } : null; }
  if (body.startsWith('rule:')) { const v = body.slice(5).replace(TRAIL_PUNCT, '').replace(/\.+$/, ''); return v ? { kind: 'rule', value: v } : null; }
  let p = body.replace(TRAIL_PUNCT, '');
  if (p.endsWith('/') && p.length > 1) return { kind: 'folder', value: p };
  p = p.replace(/\.+$/, '');
  if (!p) return null;
  if (p.includes('/') || p.includes('.')) return { kind: 'file', value: p };
  return { kind: 'agent', value: p };
}

/** Every mention token in `text`, in order: [{ kind, sub?, value, token, index }]. Duplicates are dropped. */
export function parseMentions(text) {
  const s = String(text == null ? '' : text);
  const out = [];
  const seen = new Set();
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(s))) {
    const c = classify(m[2]);
    if (!c) continue;
    const key = c.kind + ':' + (c.sub || '') + ':' + c.value;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...c, token: '@' + m[2], index: m.index + m[1].length });
  }
  return out;
}

// Labels picked in the mention list ("@chat:k3x9" → the chat's title), so the sent message's chips
// read well. Kept for this window only; the message stores the labels it used (mentionsForText).
const LABELS = new Map();
export function rememberMentionLabel(token, label) {
  if (!token || !label) return;
  LABELS.set(String(token).trim(), String(label).slice(0, 120));
  if (LABELS.size > 400) LABELS.delete(LABELS.keys().next().value);
}

/** Default chip text for a parsed mention. */
export function mentionLabel(m) {
  if (!m) return '';
  const known = LABELS.get(m.token);
  if (known) return known;
  if (m.kind === 'git') {
    if (m.sub === 'diff') return 'git: working changes';
    if (m.sub === 'log') return 'git: recent commits';
    if (m.sub === 'branch') return 'git: ' + m.value;
    return 'git: ' + m.value.slice(0, 7);
  }
  if (m.kind === 'chat') return 'chat: ' + m.value.slice(0, 8);
  if (m.kind === 'docs') return 'docs: ' + m.value;
  if (m.kind === 'rule') return 'rule: ' + m.value;
  if (m.kind === 'notepad') return 'notepad: ' + m.value;
  if (m.kind === 'web') return 'web';
  return m.value;
}

/** The mentions a message carries, with the labels to show (agents are left out: they are not context). */
export function mentionsForText(text) {
  return parseMentions(text)
    .filter((m) => m.kind !== 'agent')
    .slice(0, 24)
    .map((m) => ({ kind: m.kind, sub: m.sub || '', token: m.token, label: mentionLabel(m) }));
}

export const MENTION_ICONS = { folder: 'Folder', file: 'File', git: 'GitBranch', chat: 'Chat', docs: 'BookText', rule: 'Book', notepad: 'Note', web: 'Globe', agent: 'Agent' };
