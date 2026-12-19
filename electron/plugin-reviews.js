'use strict';
// Marketplace ratings and reviews (roadmap Phase 11): the stars, count and reviews of each plugin
// in Customizations → Plugin marketplaces come from akroncode.dev (website/app/routes/reviews.js),
// and a signed-in Akron account can rate a plugin 1–5 with a short review, edit or delete it.
// Reading needs no account; writing uses this device's Akron sign-in. "Plugin ratings and reviews"
// in Settings › Permissions & Privacy (net-policy.js) turns all of it off.
//
// A plugin's key is its marketplace's repository plus its name, lower-cased, so the same plugin
// in the same marketplace has the same reviews on every computer:
//   https://github.com/Owner/Repo.git + "Code-Review"  →  github.com/owner/repo#code-review

const MAX_REVIEW = 1000;
const KEY_RE = /^[a-z0-9][a-z0-9._~:/@#+-]{2,199}$/;

let deps = null;
function configure(d) { deps = { ...(deps || {}), ...d }; }
function D() {
  if (deps && deps.call) return deps;
  const lic = require('./license');
  return { call: lic.publicCall, authedCall: lic.authedCall, signedIn: lic.signedIn, allowed: () => require('./net-policy').allowed('pluginReviews'), ...(deps || {}) };
}

/** The server key for a plugin of a marketplace, or '' when it cannot have one. */
function reviewKey(marketplaceUrl, name) {
  const raw = String(marketplaceUrl || '').trim().replace(/^git\+/, '');
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  let u = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const hadUser = /^[^@/]+@/.test(u);
  u = u.replace(/^[^@/]+@/, '');
  // scp form `git@host:owner/repo` names the same repository as https://host/owner/repo, whatever the owner
  // starts with (`git@github.com:1password/x`). With a scheme the colon is a port and stays.
  if (!hasScheme) u = hadUser ? u.replace(/^([\w.-]+):\/?/, '$1/') : u.replace(/^([\w.-]+):(?!\d+(\/|$))\/?/, '$1/');
  u = u.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (!u || !n) return '';
  const key = `${u}#${n}`;
  return KEY_RE.test(key) ? key : '';
}

const off = () => ({ ok: false, off: true, error: 'Plugin ratings are turned off in Settings › Permissions & Privacy.' });
const kindOf = (k) => (k === 'skill' ? 'skill' : 'plugin');
const fail = (e) => ({ ok: false, error: String((e && e.message) || e || 'Could not reach akroncode.dev'), status: (e && e.status) || 0 });

/** { ok, items: { key: { average, count } } } for up to 100 keys. */
async function summary(kind, keys) {
  const d = D();
  if (!d.allowed()) return off();
  const list = [...new Set((Array.isArray(keys) ? keys : []).map(String).filter((k) => KEY_RE.test(k)))].slice(0, 100);
  if (!list.length) return { ok: true, items: {} };
  try {
    const j = await d.call('GET', `/api/app/reviews/summary?kind=${kindOf(kind)}&keys=${encodeURIComponent(list.join(','))}`);
    return { ok: true, items: (j && j.items) || {} };
  } catch (e) { return fail(e); }
}

/** One item's average, count, reviews (newest first) and, when signed in, your own. */
async function list(kind, key, page = 1) {
  const d = D();
  if (!d.allowed()) return off();
  if (!KEY_RE.test(String(key || ''))) return { ok: false, error: 'This plugin cannot be rated.' };
  try {
    const j = await d.call('GET', `/api/app/reviews?kind=${kindOf(kind)}&key=${encodeURIComponent(key)}&page=${Math.max(1, Number(page) || 1)}`);
    return { ok: true, ...j, signedIn: d.signedIn() };
  } catch (e) { return fail(e); }
}

async function save(kind, key, rating, body) {
  const d = D();
  if (!d.allowed()) return off();
  if (!d.signedIn()) return { ok: false, needsSignIn: true, error: 'Sign in to your Akron account (Settings › Account) to rate plugins.' };
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) return { ok: false, error: 'Pick 1 to 5 stars.' };
  const text = String(body == null ? '' : body).trim();
  if (text.length > MAX_REVIEW) return { ok: false, error: `Keep the review under ${MAX_REVIEW} characters.` };
  if (!KEY_RE.test(String(key || ''))) return { ok: false, error: 'This plugin cannot be rated.' };
  try {
    const j = await d.authedCall('PUT', '/api/app/reviews', { kind: kindOf(kind), key, rating: r, body: text });
    return { ok: true, review: j && j.review };
  } catch (e) { return fail(e); }
}

async function remove(kind, key) {
  const d = D();
  if (!d.allowed()) return off();
  if (!d.signedIn()) return { ok: false, needsSignIn: true, error: 'Sign in to your Akron account first.' };
  try {
    const j = await d.authedCall('DELETE', `/api/app/reviews?kind=${kindOf(kind)}&key=${encodeURIComponent(String(key || ''))}`);
    return { ok: true, deleted: Boolean(j && j.deleted) };
  } catch (e) { return fail(e); }
}

module.exports = { configure, reviewKey, summary, list, save, remove, MAX_REVIEW };
