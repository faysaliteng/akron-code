// Chats imported from Claude Code before 1.7.41 could carry Akron's own
// instruction block as their title and first message ("<system_instructions>…",
// owner's screenshot of 3 Dec 12:03). They are repaired once when the list loads:
// the title becomes the first thing the user typed, the block leaves the message.
// Nothing is deleted.

const WRAPPER_BLOCK_RE = /^\s*<system_instructions>[\s\S]*?<\/system_instructions>\s*/;

export function cleanImportedTitle(text, cwd = '') {
  let t = String(text || '');
  for (let i = 0; i < 8; i++) {
    const m = /^\s*<([A-Za-z][\w-]*)>[\s\S]*?<\/\1>\s*/.exec(t);
    if (!m) break;
    t = t.slice(m[0].length);
  }
  t = t.replace(/\s+/g, ' ').trim();
  if (!t || t.startsWith('<')) {
    const base = String(cwd || '').split(/[\\/]/).filter(Boolean).pop() || '';
    return base ? `Claude Code in ${base}` : 'Claude Code conversation';
  }
  return t.length > 80 ? t.slice(0, 79).trimEnd() + '…' : t;
}

/** The same list, with broken imported chats repaired (unchanged objects are kept as they are). */
export function repairImportedChats(convs) {
  if (!Array.isArray(convs)) return [];
  let changed = false;
  const out = convs.map((c) => {
    if (!c || !c.importedFrom || c.importedFrom.tool !== 'claude-code') return c;
    const badTitle = typeof c.title === 'string' && c.title.trim().startsWith('<');
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    const firstUser = msgs.find((m) => m && m.role === 'user');
    const badFirst = Boolean(firstUser && typeof firstUser.content === 'string' && WRAPPER_BLOCK_RE.test(firstUser.content));
    if (!badTitle && !badFirst) return c;
    changed = true;
    const messages = badFirst
      ? msgs.map((m) => (m === firstUser ? { ...m, content: m.content.replace(WRAPPER_BLOCK_RE, '').trim() || m.content } : m))
      : msgs;
    const source = badFirst ? messages.find((m) => m && m.role === 'user').content : (firstUser ? firstUser.content : '');
    return { ...c, messages, title: badTitle ? cleanImportedTitle(source, c.cwd) : c.title };
  });
  return changed ? out : convs;
}
