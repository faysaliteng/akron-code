// akron:// and helio:// links: pure parsing, no side effects. A link can come from any web page or file, so a
// malformed one must never throw, and "open" only ever yields a confirm action (the user decides in the app).
export function safeDecode(s) {
  const str = String(s == null ? '' : s);
  try { return decodeURIComponent(str); } catch (_) { return str; }
}

export function parseDeepLink(raw) {
  let u = null;
  try { u = new URL(String(raw || '')); } catch (_) { return { action: 'none' }; }
  try {
    const parts = u.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
    const route = safeDecode(u.hostname || parts.shift() || '').toLowerCase();
    const rest = parts[0] ? safeDecode(parts[0]) : '';
    const q = (k) => { try { return u.searchParams.get(k) || ''; } catch (_) { return ''; } };
    if (route === 'new' || route === 'chat') return rest ? { action: 'chat', id: rest } : { action: 'newChat' };
    if (route === 'search') return { action: 'search' };
    if (route === 'settings') return { action: 'settings' };
    if (route === 'open') {
      const dir = q('path') || q('folder');
      if (/^(\/|[A-Za-z]:[\\/])/.test(dir)) return { action: 'confirm', dir };
      return { action: 'none' };
    }
    if (route === 'ask') return { action: 'ask', q: q('q') || q('prompt') };
  } catch (_) { /* fall through */ }
  return { action: 'none' };
}
