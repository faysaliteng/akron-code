'use strict';
/**
 * Deepdive audit journal: one JSON line per look or action, under Akron's data folder
 * (AUTOBOT_HOME, default ~/.autobot). It records what was seen (app, element count) and
 * what was done (element, how, where), never typed text or screen pixels. 0700 folder,
 * 0600 file, rotated once at `maxBytes`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

function defaultDir() { return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'deepdive'); }

function createJournal({ dir, maxBytes = 5 * 1024 * 1024 } = {}) {
  const folder = dir || defaultDir();
  const file = path.join(folder, 'journal.jsonl');
  function append(entry) {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    try { const st = fs.statSync(file); if (st.size > maxBytes) fs.renameSync(file, `${file}.1`); } catch (_) {}
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  }
  function tail(limit = 100) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return []; }
    const lines = text.split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, limit)).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  }
  return { file, append, tail };
}

module.exports = { createJournal, defaultDir };
