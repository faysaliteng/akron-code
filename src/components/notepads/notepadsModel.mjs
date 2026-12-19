// Pure helpers for the Notepads panel (test/notepads.test.js checks them). The name rule is the same
// as electron/notepads.js NAME_RE and the @notepad:<name> token in electron/mention-tokens.js.

const NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,59}$/;

/** A notepad name from typed text ("Release checklist" -> "Release-checklist"), or '' when nothing usable is left. */
export function notepadNameFrom(text) {
  const n = String(text || '').trim().replace(/\.md$/i, '').replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^\.+/, '').replace(/\.{2,}/g, '.').replace(/\.+$/, '').slice(0, 60);
  return NAME_RE.test(n) ? n : '';
}

export const notepadKey = (n) => (n ? `${n.scope}:${String(n.name).toLowerCase()}` : '');

/** The rows to show for a scope tab ('all' | 'project' | 'global') and a name filter. */
export function filterNotepads(list, { scope = 'all', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return (Array.isArray(list) ? list : [])
    .filter((n) => n && (scope === 'all' || n.scope === scope))
    .filter((n) => !q || String(n.name).toLowerCase().includes(q) || String(n.preview || '').toLowerCase().includes(q));
}
