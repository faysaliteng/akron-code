'use strict';
// ---- Limit ledger: which accounts are spent, and when they come back ----------
//
// provider-gate keeps cooldowns in memory, so a restart forgot that Claude's
// weekly limit was hit and the first turn tried it again. The ledger is the
// durable copy: one small JSON file with, per account, why it is unavailable,
// when the provider says it resets, and when Akron last checked.
//
//   ~/.autobot/limit-ledger.json   { "<billing key>": { label, model, why, scope, resetAtMs, checkedAt } }
//
// An entry never blocks an account past RECHECK_MS without a fresh look: an
// upgrade or bought credit is noticed within half an hour, and a re-check costs
// about a second.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('./provider-gate');

const RECHECK_MS = 30 * 60000;
// Hunt 53: an entry whose provider gave no reset time used to stay in the ledger (and the UI list) for ever.
// It now expires DEFAULT_HOLD_MS after the last check.
const DEFAULT_HOLD_MS = 6 * 3600000;

// When an entry stops counting: the provider's reset, or the default hold after the last check. A
// checkedAt in the future (clock jumped back) counts as now, so a backward jump cannot lengthen the hold.
function checkedAtOf(entry, t) {
  return Math.min(Number(entry.checkedAt) || 0, t);
}
function expiresAt(entry, t) {
  return Number(entry.resetAtMs) > 0 ? Number(entry.resetAtMs) : checkedAtOf(entry, t) + DEFAULT_HOLD_MS;
}
let cache = null;
let restored = false;

function file() {
  const base = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
  return path.join(base, 'limit-ledger.json');
}

function read() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch (_) { cache = {}; }
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {};
  return cache;
}

function write() {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file(), JSON.stringify(cache || {}, null, 2), { mode: 0o600 });
  } catch (_) {}
}

// How long to keep the account aside from `now`: until the reset, but never
// longer than RECHECK_MS after the last check.
function holdMs(entry, now) {
  const t = Number(now) || Date.now();
  const until = Math.min(expiresAt(entry, t), checkedAtOf(entry, t) + RECHECK_MS);
  return Math.max(0, until - t);
}

function record(p, info, now) {
  const key = gate.billingKeyOf(p);
  if (!key) return null;
  const t = Number(now) || Date.now();
  const i = info || {};
  const entry = {
    label: String(p.oauthProvider || p.baseURL || '').slice(0, 120),
    model: String(p.model || '').slice(0, 80),
    why: String(i.why || 'usage limit reached').slice(0, 200),
    scope: i.scope === 'family' ? 'family' : 'account',
    resetAtMs: Number(i.resetAtMs) > t ? Number(i.resetAtMs) : 0,
    checkedAt: t,
  };
  // A model-family limit is kept per model, an account limit per account. The family entry also keeps
  // the exact gate key of the row, so restore() re-arms the key the gate consults (hunt 53).
  if (entry.scope === 'family') entry.gateKey = gate.keyOf(p);
  const k = entry.scope === 'family' ? `${key}|${entry.model}` : key;
  read()[k] = entry;
  write();
  return entry;
}

// The account answered: whatever was recorded for it is over.
function clear(p) {
  const key = gate.billingKeyOf(p);
  if (!key) return false;
  const led = read();
  const hits = Object.keys(led).filter((k) => k === key || k === `${key}|${String(p.model || '')}`);
  if (!hits.length) return false;
  for (const k of hits) delete led[k];
  write();
  return true;
}

// On the first turn after a start: put still-valid entries back into the gate
// and drop the ones whose reset has passed.
function restore(now) {
  if (restored) return 0;
  restored = true;
  const t = Number(now) || Date.now();
  const led = read();
  let applied = 0;
  let changed = false;
  for (const [k, e] of Object.entries(led)) {
    if (!e || typeof e !== 'object') { delete led[k]; changed = true; continue; }
    if (expiresAt(e, t) <= t) { delete led[k]; changed = true; continue; }
    const ms = holdMs(e, t);
    if (ms <= 0) continue; // due for a fresh check; the entry stays for display until then
    if (e.scope === 'family') {
      // Hunt 53: this used to pass `bill|<baseURL>|<keytail>` as an oauthProvider, marking an `oauth|…` key
      // no row ever has, so a model-level limit was forgotten at every restart. Use the row's own gate key
      // (saved since hunt 53), or rebuild it from the billing key for older entries.
      const cut = k.lastIndexOf('|');
      const gk = e.gateKey || gate.gateKeyForBilling(k.slice(0, cut), e.model || k.slice(cut + 1));
      gate.markDeadKey(gk, e.why, ms);
    } else {
      gate.markBillingDead(k, e.why, ms);
    }
    applied += 1;
  }
  if (changed) write();
  return applied;
}

// For the UI: every account currently set aside, soonest reset first.
function list(now) {
  const t = Number(now) || Date.now();
  return Object.entries(read())
    .filter(([, e]) => e && typeof e === 'object' && expiresAt(e, t) > t)
    .map(([key, e]) => ({ key, ...e, resetsInMs: Number(e.resetAtMs) > t ? Number(e.resetAtMs) - t : 0 }))
    .sort((a, b) => (a.resetAtMs || Infinity) - (b.resetAtMs || Infinity));
}

function _resetForTests() { cache = null; restored = false; }

module.exports = { record, clear, restore, list, holdMs, expiresAt, RECHECK_MS, DEFAULT_HOLD_MS, file, _resetForTests };
