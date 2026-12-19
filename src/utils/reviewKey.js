// Marketplace ratings (roadmap Phase 11): a plugin's review key, the same rule as reviewKey in
// electron/plugin-reviews.js (test/plugin-reviews.test.js checks the two agree).
const KEY_RE = /^[a-z0-9][a-z0-9._~:/@#+-]{2,199}$/;
export function reviewKey(marketplaceUrl, name) {
  const u = String(marketplaceUrl || '').trim().replace(/^git\+/, '').replace(/^[a-z]+:\/\//i, '').replace(/^[^@/]+@/, '')
    .replace(/:(?!\d)/, '/').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (!u || !n) return '';
  const key = `${u}#${n}`;
  return KEY_RE.test(key) ? key : '';
}
