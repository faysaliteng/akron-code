#!/usr/bin/env node
'use strict';
// Item 79d: the "best default settings" package. Reads Akron's settings files from a data folder (the owner
// runs it on this Mac's ~/.autobot) and writes only the choices: Auto routing, routing source, Swarm rules,
// looks, permissions and the like. Everything personal is removed:
//   - keys about accounts, e-mails, names, tokens, passwords, API keys, cookies, sessions, devices, hosts,
//     folders, paths, projects, workspaces, recent items and history,
//   - string values holding an e-mail address, a path in a home folder (/Users/x, /home/x, C:\Users\x, ~/),
//     a URL with a user name or password, or anything that looks like a token or key.
// Values are never printed; the report gives only how many entries were removed.
// Usage: node scripts/light/export-defaults.js --from <data folder> --out <defaults.json>
const fs = require('fs');
const path = require('path');

const FILES = ['settings.json', 'features.json', 'orchestrator.json'];
const SENSITIVE_KEY = /(token|secret|passw|api[-_]?key|apikey|private|credential|cookie|session|auth|bearer|e-?mail|account|login|user_?name|username|owner|full_?name|display_?name|^name$|nick|phone|address|ssh|host|device|machine|serial|cwd|workspace|project|folder|dir$|dirs$|path$|paths$|file$|files$|recent|history|last_?opened|signature|license|licence|webhook|endpoint|^key$|keys$)/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const HOME_PATH = /(^|[\s"'=:(])(~[\\/]|\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)/;
const URL_USERINFO = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+(:[^/\s@]*)?@/i;
const TOKENISH = /(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|akc_[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|xox[baprs]-|nvapi-|eyJ[A-Za-z0-9_-]{10,}\.|-----BEGIN)/;

function looksSecret(s) {
  // Keys, hashes and ids: one long run of key characters with letters and digits, or a UUID. Model ids such
  // as "claude-opus-4-1-20250805" have hyphens between words and stay.
  const t = s.trim();
  if (/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(t)) return true;
  return /^[A-Za-z0-9_+/=]{32,}$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t);
}
function personalString(s) {
  return EMAIL.test(s) || HOME_PATH.test(s) || URL_USERINFO.test(s) || TOKENISH.test(s) || looksSecret(s);
}

/** Returns a copy of `v` with every personal entry removed; counts removals in `stats.removed`. (tested) */
function scrub(v, stats = { removed: 0 }) {
  if (Array.isArray(v)) {
    const out = [];
    for (const x of v) {
      const y = scrub(x, stats);
      if (y === undefined) continue;
      out.push(y);
    }
    return out;
  }
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (SENSITIVE_KEY.test(k)) { stats.removed++; continue; }
      const y = scrub(x, stats);
      if (y === undefined) continue;
      if (y && typeof y === 'object' && !Array.isArray(y) && !Object.keys(y).length && Object.keys(x || {}).length) continue;
      out[k] = y;
    }
    return out;
  }
  if (typeof v === 'string') {
    if (personalString(v)) { stats.removed++; return undefined; }
    return v;
  }
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  return undefined;
}

/** Reads the settings files of `fromDir` and returns { defaults, removed }. */
function exportDefaults(fromDir) {
  const stats = { removed: 0 };
  const files = {};
  for (const f of FILES) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(fromDir, f), 'utf8')); } catch (_) { continue; }
    files[f] = scrub(j, stats);
  }
  return { defaults: { format: 'akron-defaults-v1', files }, removed: stats.removed };
}

// Applying lives in the app (electron/light-defaults.js): it fills only the settings the user has not set.
const { applyDefaults } = require('../../electron/light-defaults');

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
  const from = opt('from');
  const out = opt('out');
  if (!from || !out) { console.error('usage: export-defaults.js --from <data folder, e.g. ~/.autobot> --out <defaults.json>'); process.exit(1); }
  const r = exportDefaults(path.resolve(from));
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(path.resolve(out), JSON.stringify(r.defaults, null, 2) + '\n');
  console.log(`[export-defaults] ${Object.keys(r.defaults.files).join(', ') || 'no settings files'} → ${out}; ${r.removed} personal entr${r.removed === 1 ? 'y' : 'ies'} removed`);
}

module.exports = { scrub, exportDefaults, applyDefaults, personalString, SENSITIVE_KEY, FILES };
