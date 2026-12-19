// Marketplace ratings (roadmap Phase 11): a plugin's review key, the same rule as reviewKey in
// electron/plugin-reviews.js (test/plugin-reviews.test.js checks the two agree).
const KEY_RE = /^[a-z0-9][a-z0-9._~:/@#+-]{2,199}$/;
// Same steps as the main process (hunt 59 r4, item 18: `git@github.com:2fa/x` kept its colon here, so
// the SSH and HTTPS forms of one marketplace had two rating buckets).
export function reviewKey(marketplaceUrl, name) {
  const raw = String(marketplaceUrl || '').trim().replace(/^git\+/, '');
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  let u = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const hadUser = /^[^@/]+@/.test(u);
  u = u.replace(/^[^@/]+@/, '');
  // scp form `git@host:owner/repo` is https://host/owner/repo whatever the owner starts with; with a scheme the colon is a port.
  if (!hasScheme) u = hadUser ? u.replace(/^([\w.-]+):\/?/, '$1/') : u.replace(/^([\w.-]+):(?!\d+(\/|$))\/?/, '$1/');
  u = u.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (!u || !n) return '';
  const key = `${u}#${n}`;
  return KEY_RE.test(key) ? key : '';
}
