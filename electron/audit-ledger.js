'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// AKRON_AUDIT_DIR lets tests keep their decisions out of the user's real ledger.
const DATA_DIR = process.env.AKRON_AUDIT_DIR || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
const DEFAULT_LEDGER_PATH = path.join(DATA_DIR, 'audit-ledger.jsonl');
const DEFAULT_SIDE_EFFECTS_PATH = path.join(DATA_DIR, 'side-effects.json');
const GENESIS_HASH = '0'.repeat(64);

function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s || ''), 'utf8').digest('hex');
}

function ensurePrivateDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (_) {}
}

// Hunt 58: the tail of the chain is kept in memory per ledger (checked against the file's size and mtime), so an
// append no longer re-reads the whole file. A torn last line (a crash in the middle of an append) used to make the
// next entry link to GENESIS with seq = line count, which broke verifyAuditLedger for good. The torn bytes are now
// moved aside to <ledger>.torn-<time> and the file is cut back to the last whole entry before the next append.
const tailCache = new Map(); // resolved path -> { size, mtimeMs, seq, prevHash }

function readTailState(ledgerPath) {
  let st = null;
  try { st = fs.statSync(ledgerPath); } catch (_) { st = null; }
  if (!st) { tailCache.delete(ledgerPath); return { seq: 0, prevHash: GENESIS_HASH }; }
  const hit = tailCache.get(ledgerPath);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return { seq: hit.seq, prevHash: hit.prevHash };
  const buf = fs.readFileSync(ledgerPath);
  const text = buf.toString('utf8');
  // Walk back from the end to the last line that is a whole entry.
  let end = text.length;
  let keepTo = 0; // character offset just past the last whole entry's newline
  let tail = null;
  let wholeLines = 0;
  while (end > 0) {
    const nl = text.lastIndexOf('\n', end - 1);
    const lineStart = nl + 1;
    const line = text.slice(lineStart, end);
    if (line.trim()) {
      let rec = null;
      try { rec = JSON.parse(line); } catch (_) { rec = null; }
      if (rec && typeof rec === 'object' && typeof rec.hash === 'string' && /^[0-9a-f]{64}$/.test(rec.hash)) {
        const hasNewline = end < text.length && text[end] === '\n';
        tail = rec;
        keepTo = hasNewline ? end + 1 : end;
        wholeLines = text.slice(0, lineStart).split('\n').filter((l) => l.trim()).length + 1;
        break;
      }
    }
    if (nl < 0) break;
    end = nl;
  }
  const torn = text.slice(keepTo);
  if (torn.trim()) {
    // Keep the torn bytes next to the ledger (nothing is thrown away), then cut the ledger back.
    try { fs.writeFileSync(`${ledgerPath}.torn-${Date.now()}`, torn, { encoding: 'utf8', mode: 0o600 }); } catch (_) {}
    try { fs.truncateSync(ledgerPath, Buffer.byteLength(text.slice(0, keepTo), 'utf8')); } catch (_) {}
  }
  if (tail && keepTo > 0 && text[keepTo - 1] !== '\n') {
    // The last whole entry lost only its newline: restore it so the next entry starts on its own line.
    try { fs.appendFileSync(ledgerPath, '\n', 'utf8'); } catch (_) {}
  }
  const state = tail
    ? { seq: Number(tail.seq) || wholeLines, prevHash: String(tail.hash) }
    : { seq: 0, prevHash: GENESIS_HASH };
  try { const st2 = fs.statSync(ledgerPath); tailCache.set(ledgerPath, { size: st2.size, mtimeMs: st2.mtimeMs, ...state }); } catch (_) {}
  return state;
}

/**
 * Append a tamper-evident hash-chained entry to ~/.autobot/audit-ledger.jsonl.
 */
function appendAuditEntry(event, { ledgerPath = DEFAULT_LEDGER_PATH, now = new Date() } = {}) {
  const fp = path.resolve(ledgerPath);
  ensurePrivateDir(path.dirname(fp));
  const { seq: prevSeq, prevHash } = readTailState(fp);
  const body = {
    seq: prevSeq + 1,
    ts: (now instanceof Date ? now : new Date(now)).toISOString(),
    prevHash,
    event: event && typeof event === 'object' ? event : { message: String(event || '') },
  };
  const hash = sha256Hex(prevHash + '\n' + JSON.stringify(body));
  const record = { ...body, hash };
  fs.appendFileSync(fp, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(fp, 0o600); } catch (_) {}
  try { const st = fs.statSync(fp); tailCache.set(fp, { size: st.size, mtimeMs: st.mtimeMs, seq: record.seq, prevHash: hash }); } catch (_) { tailCache.delete(fp); }
  return record;
}

function verifyAuditLedger({ ledgerPath = DEFAULT_LEDGER_PATH } = {}) {
  const fp = path.resolve(ledgerPath);
  if (!fs.existsSync(fp)) {
    return { ok: true, entries: 0, headHash: GENESIS_HASH, brokenAt: null };
  }
  const raw = fs.readFileSync(fp, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  let expectedPrev = GENESIS_HASH;

  for (let i = 0; i < lines.length; i++) {
    let rec;
    try {
      rec = JSON.parse(lines[i]);
    } catch (err) {
      return {
        ok: false,
        entries: lines.length,
        headHash: expectedPrev,
        brokenAt: i + 1,
        error: `Malformed JSON on line ${i + 1}: ${err.message}`,
      };
    }
    if (rec.prevHash !== expectedPrev) {
      return {
        ok: false,
        entries: lines.length,
        headHash: expectedPrev,
        brokenAt: i + 1,
        error: `Hash link mismatch at entry #${i + 1} (expected prevHash ${expectedPrev.slice(0, 12)}, got ${String(rec.prevHash || '').slice(0, 12)})`,
      };
    }
    const { hash, ...body } = rec;
    const recomputed = sha256Hex(rec.prevHash + '\n' + JSON.stringify(body));
    if (hash !== recomputed) {
      return {
        ok: false,
        entries: lines.length,
        headHash: expectedPrev,
        brokenAt: i + 1,
        error: `Tampered payload detected at entry #${i + 1}`,
      };
    }
    expectedPrev = hash;
  }

  return { ok: true, entries: lines.length, headHash: expectedPrev, brokenAt: null };
}

function listAuditEntries({ ledgerPath = DEFAULT_LEDGER_PATH, limit = 40 } = {}) {
  const fp = path.resolve(ledgerPath);
  if (!fs.existsSync(fp)) return [];
  const lines = fs.readFileSync(fp, 'utf8').split('\n').filter((l) => l.trim().length > 0);
  return lines.slice(-Math.max(1, limit)).reverse().map((l) => {
    try { return JSON.parse(l); } catch (_) { return { corrupt: true, raw: l }; }
  });
}

/**
 * Execute-once idempotency guard for external side-effecting calls (Jira/Linear/POST webhooks).
 * Records executing -> completed | uncertain so crash recovery never replays a side effect twice.
 */
function createIdempotencyGuard(storePath = DEFAULT_SIDE_EFFECTS_PATH) {
  const fp = path.resolve(storePath);

  const load = () => {
    try {
      if (fs.existsSync(fp)) return JSON.parse(fs.readFileSync(fp, 'utf8')) || {};
    } catch (_) {}
    return {};
  };

  const save = (map) => {
    ensurePrivateDir(path.dirname(fp));
    const tmp = `${fp}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, fp);
    try { fs.chmodSync(fp, 0o600); } catch (_) {}
  };

  return {
    beginExecution(key, meta = {}) {
      if (!key) return { allowed: true };
      const k = String(key);
      const map = load();
      const existing = map[k];
      if (existing && (existing.state === 'completed' || existing.state === 'executing' || existing.state === 'uncertain')) {
        return { allowed: false, state: existing.state, record: existing };
      }
      map[k] = {
        key: k,
        state: 'executing',
        startedAt: Date.now(),
        meta,
      };
      // Prune oldest records if store exceeds 1000 entries
      const keys = Object.keys(map);
      if (keys.length > 1000) {
        keys.sort((a, b) => (map[a].startedAt || 0) - (map[b].startedAt || 0));
        for (const old of keys.slice(0, keys.length - 1000)) delete map[old];
      }
      save(map);
      return { allowed: true };
    },

    finishExecution(key, status = 'completed', summary = '') {
      if (!key) return null;
      const k = String(key);
      const map = load();
      const prev = map[k] || { key: k, startedAt: Date.now() };
      const cleanStatus = status === 'uncertain' || status === 'completed' ? status : 'uncertain';
      map[k] = {
        ...prev,
        state: cleanStatus,
        finishedAt: Date.now(),
        summary: String(summary || '').slice(0, 500),
      };
      save(map);
      return map[k];
    },

    getState(key) {
      const map = load();
      return map[String(key)] || null;
    },
  };
}

module.exports = {
  DEFAULT_LEDGER_PATH,
  DEFAULT_SIDE_EFFECTS_PATH,
  GENESIS_HASH,
  appendAuditEntry,
  verifyAuditLedger,
  listAuditEntries,
  createIdempotencyGuard,
};
