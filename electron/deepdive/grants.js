'use strict';
/**
 * Deepdive per-app grants. Computer Use's tiers are global ("may Akron use the screen?");
 * Deepdive adds "which app?": every app the agent wants to work in needs its own grant,
 * `full` (click, type, keys) or `read` (look only). Session grants live in memory; a
 * remembered grant is written to <AUTOBOT_HOME>/deepdive/grants.json (0600). An app is
 * keyed by bundle id when known, else by its name, case-insensitively.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TIERS = ['read', 'full'];

function defaultFile() { return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'deepdive', 'grants.json'); }
function keyOf(app) {
  if (!app) return '';
  if (typeof app === 'string') return app.trim().toLowerCase();
  return String(app.bundleId || app.name || '').trim().toLowerCase();
}
function satisfies(have, want) { return TIERS.indexOf(have) >= TIERS.indexOf(want) && TIERS.includes(have); }

function createGrants({ file, now = Date.now } = {}) {
  const fp = file || defaultFile();
  const session = new Map();
  let remembered = null;
  function load() {
    if (remembered) return remembered;
    try { const raw = JSON.parse(fs.readFileSync(fp, 'utf8')); remembered = new Map(Object.entries(raw && typeof raw === 'object' ? raw : {})); }
    catch (_) { remembered = new Map(); }
    return remembered;
  }
  function save() {
    fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
    fs.writeFileSync(fp, JSON.stringify(Object.fromEntries(load()), null, 2), { mode: 0o600 });
  }
  /**
   * `{ tier, remembered }` or null. An app is found by its bundle id or by its name (a grant made for
   * "Notes" before the bundle id was known still holds for com.apple.Notes, and the other way round).
   */
  function get(app) {
    const k = keyOf(app);
    if (!k) return null;
    const names = new Set([k]);
    if (app && typeof app === 'object') { for (const v of [app.bundleId, app.name]) if (v) names.add(String(v).trim().toLowerCase()); }
    const match = (key, rec) => names.has(key) || (rec && ((rec.name && names.has(String(rec.name).trim().toLowerCase())) || (rec.bundleId && names.has(String(rec.bundleId).trim().toLowerCase()))));
    for (const [key, rec] of session) if (match(key, rec)) return { ...rec, remembered: false };
    for (const [key, rec] of load()) if (match(key, rec)) return { ...rec, remembered: true };
    return null;
  }
  function allows(app, tier = 'full') { const g = get(app); return Boolean(g && satisfies(g.tier, tier)); }
  function grant(app, tier = 'full', { remember = false } = {}) {
    const k = keyOf(app);
    if (!k) throw new Error('grant needs an app');
    if (!TIERS.includes(tier)) throw new Error(`unknown tier ${tier}`);
    const rec = { tier, at: now(), name: typeof app === 'string' ? app : String(app.name || ''), bundleId: typeof app === 'string' ? '' : String(app.bundleId || '') };
    if (remember) { load().set(k, rec); save(); session.delete(k); }
    else session.set(k, rec);
    return { ...rec, remembered: remember };
  }
  function revoke(app) {
    const k = keyOf(app);
    session.delete(k);
    if (load().has(k)) { load().delete(k); save(); }
  }
  function list() {
    const out = [];
    for (const [k, v] of load()) out.push({ key: k, ...v, remembered: true });
    for (const [k, v] of session) out.push({ key: k, ...v, remembered: false });
    return out;
  }
  function clearSession() { session.clear(); }
  return { file: fp, get, allows, grant, revoke, list, clearSession, keyOf };
}

module.exports = { createGrants, keyOf, satisfies, TIERS };
