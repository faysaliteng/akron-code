'use strict';
/**
 * SwoopDive audit journal: one JSON line per look or action, under the host's data folder
 * (AUTOBOT_HOME, default ~/.autobot/swoopdive). It records what was seen (app, element count) and
 * what was done (element, how, where), never typed text or screen pixels. 0700 folder, 0600 file,
 * rotated once at `maxBytes`.
 *
 * Privacy: entries expire — anything older than `ttlDays`
 * is dropped the first time the journal is touched in a process, and once an hour from then on (`ttlDays` may be a function,
 * when the user can change it) — and a host may pass a `cipher`
 * (`{ encrypt(text) → text, decrypt(text) → text }`, e.g. the OS keychain-backed string encryption) so the
 * lines rest encrypted on disk. Without a cipher the lines are plain JSON.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

function defaultDir() { return require('./home').folder(); }

function createJournal({ dir, maxBytes = 5 * 1024 * 1024, ttlDays = 7, cipher = null, now = Date.now } = {}) {
  const folder = dir || defaultDir();
  const file = path.join(folder, 'journal.jsonl');
  const enc = cipher && typeof cipher.encrypt === 'function' ? (s) => 'enc:' + cipher.encrypt(s) : (s) => s;
  const dec = (line) => {
    if (!line.startsWith('enc:')) return line;
    if (!cipher || typeof cipher.decrypt !== 'function') return '';
    try { return cipher.decrypt(line.slice(4)); } catch (_) { return ''; }
  };
  let looked = -Infinity; const lasts = () => Number(typeof ttlDays === 'function' ? ttlDays() : ttlDays) || 0;
  /** Drop entries older than the TTL, and lines before them that cannot be read. They stand in the order of their time, so the first one that stays ends it: a long journal costs nothing. */
  function expire(due = true) {
    if (!due && now() - looked < 3600000) return;
    const first = looked === -Infinity; looked = now(); const days = lasts();
    if (!(days > 0)) return;
    if (first) { try { fs.rmSync(`${file}.1`, { force: true }); } catch (_) {} } // the rotated half is old by definition
    for (const f of first ? [file] : [file, `${file}.1`]) drop(f, now() - days * 86400000);
  }
  function drop(file, cutoff) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return; }
    const keep = [];
    let dropped = 0; const lines = text.split('\n');
    for (const [i, line] of lines.entries()) {
      if (!line) continue;
      const plain = dec(line);
      let at = 0;
      try { const e = JSON.parse(plain); at = Number(e && (e.at || e.t)) || 0; } catch (_) { dropped++; continue; }
      if (at && at < cutoff) { dropped++; continue; }
      keep.push(...lines.slice(i).filter(Boolean)); break;
    }
    if (dropped) { try { fs.writeFileSync(file, keep.length ? keep.join('\n') + '\n' : '', { mode: 0o600 }); } catch (_) {} }
  }
  function append(entry) {
    let line; try { line = enc(JSON.stringify(entry)); } catch (_) { return; } // the user refused the Keychain: nothing is kept, rather than in the open
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    expire(false);
    try { const st = fs.statSync(file); if (st.size > maxBytes) fs.renameSync(file, `${file}.1`); } catch (_) {}
    fs.appendFileSync(file, `${line}\n`, { mode: 0o600 });
  }
  function tail(limit = 100) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return []; }
    const lines = text.split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, limit)).map((l) => { try { return JSON.parse(dec(l)); } catch (_) { return null; } }).filter(Boolean);
  }
  return { file, append, tail, expire, encrypted: !!(cipher && typeof cipher.encrypt === 'function'), get ttlDays() { return lasts(); } };
}

module.exports = { createJournal, defaultDir };
