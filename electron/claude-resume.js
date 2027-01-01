'use strict';
// Plan item 38: Claude conversations survive a restart. Each conversation keeps a live Claude
// process for up to 60 idle minutes; when that process is gone (Akron restarted, the session was
// evicted, the process died) the next turn used to start a fresh process and re-send the whole
// history as flattened text. Now Akron remembers each conversation's Claude session id; while
// the prompt cache is still warm (5 minutes by default) and the conversation is unchanged, the new
// process starts with `--resume <id>` and gets only the new message. When the cache is cold the
// flattened text is cheaper than re-reading a full session, so that path stays.
//
// Kept in ~/.autobot/claude-sessions.json: per conversation the session id, the settings key, the
// time and a compact copy of the history (the first and last 160 characters of each message, which
// is what cli-session-history.sameMessage compares). The ids Akron created are also listed so the
// "Import your Claude Code conversations" scan does not offer Akron's own chats back.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { planSessionTurn } = require('./cli-session-history');

const WARM_MS = Number(process.env.AKRON_CLAUDE_RESUME_WARM_MS) || 5 * 60 * 1000;
const MAX_ENTRIES = 200;
const MAX_OWNED = 5000;
// An ordinary coding turn has a session of its own beside the chat's full one; it is kept under `<chat>#solo` (cli-runner.js).
const SOLO_SLOT = '#solo';

function file() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'claude-sessions.json');
}

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { entries: (j && j.entries && typeof j.entries === 'object') ? j.entries : {}, owned: (j && j.owned && typeof j.owned === 'object') ? j.owned : {} };
  } catch (_) { return { entries: {}, owned: {} }; }
}

function save(db) {
  try {
    const ids = Object.keys(db.entries).sort((a, b) => (db.entries[b].at || 0) - (db.entries[a].at || 0));
    for (const id of ids.slice(MAX_ENTRIES)) delete db.entries[id];
    const owned = Object.keys(db.owned).sort((a, b) => (db.owned[b] || 0) - (db.owned[a] || 0));
    for (const id of owned.slice(MAX_OWNED)) delete db.owned[id];
    const f = file();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    // The app and `akron -p` both write this file: a reader must never see it half-written (load() would
    // then return empty and forget every session), so write a temporary file and rename it into place.
    const tmp = `${f}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
      fs.renameSync(tmp, f);
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} throw e; }
  } catch (_) {}
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** The part of each message sameMessage() looks at: all of a short one, both ends of a long one. */
function compact(history) {
  return (Array.isArray(history) ? history : []).map((m) => {
    const t = norm(m && m.content);
    return { role: m && m.role, content: t.length <= 320 ? t : `${t.slice(0, 160)} ${t.slice(-160)}` };
  });
}

/** After a successful turn: remember this conversation's Claude session. */
function record(convId, { sessionId, key, history, cwd = '', now = Date.now() } = {}) {
  if (!convId || !sessionId) return false;
  const db = load();
  db.entries[String(convId)] = { sessionId: String(sessionId), key: String(key || ''), at: now, cwd: String(cwd || ''), history: compact(history) };
  db.owned[String(sessionId)] = now;
  save(db);
  return true;
}

/**
 * Can this conversation's next turn resume its Claude session?
 * Returns { ok:true, sessionId, text } or { ok:false, reason }.
 */
function planResume(convId, { key, incoming, now = Date.now(), warmMs = WARM_MS } = {}) {
  const e = load().entries[String(convId || '')];
  if (!e || !e.sessionId) return { ok: false, reason: 'no_session' };
  if (e.key !== String(key || '')) return { ok: false, reason: 'config_changed' };
  if (now - (e.at || 0) > warmMs) return { ok: false, reason: 'cache_cold' };
  const plan = planSessionTurn(e.history, incoming);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  return { ok: true, sessionId: e.sessionId, text: plan.text };
}

function forget(convId) {
  const db = load();
  if (!db.entries[String(convId || '')]) return false;
  delete db.entries[String(convId)];
  save(db);
  return true;
}

/**
 * Under which name this chat's last session is kept: of the chat's two (full, solo) the one that had the last turn,
 * which knows all that was said in the chat. '' when neither is kept.
 */
function lastSlot(entries, convId) {
  const id = String(convId || '');
  const kept = [id, id + SOLO_SLOT].filter((k) => id && entries && entries[k] && entries[k].sessionId);
  return kept.sort((a, b) => (entries[b].at || 0) - (entries[a].at || 0))[0] || '';
}

/** A deleted chat: both of its sessions. */
function forgetChat(convId) {
  const id = String(convId || '');
  return [id, id + SOLO_SLOT].map((k) => forget(k)).some(Boolean);
}

/** Was this Claude session made by Akron? (the importer skips those) */
function isOwned(sessionId) {
  return Boolean(sessionId && load().owned[String(sessionId)]);
}

/**
 * A warm Claude worker keeps its session on disk (so a conversation can resume it). When a turn
 * with no conversation used one, the session file that process just wrote is removed again, so
 * one-off turns never appear in the user's Claude Code history. Only `<sessionId>.jsonl` files whose
 * lines carry that same session id are removed.
 */
function removeEphemeralSession(sessionId, { claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude') } = {}) {
  const sid = String(sessionId || '');
  if (!/^[0-9a-f-]{16,}$/i.test(sid)) return false;
  const root = path.join(claudeHome, 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return false; }
  for (const d of dirs) {
    const f = path.join(root, d.name, `${sid}.jsonl`);
    try {
      const head = fs.readFileSync(f, 'utf8').slice(0, 4000);
      if (!head.includes(`"sessionId":"${sid}"`)) continue;
      fs.unlinkSync(f);
      return true;
    } catch (_) {}
  }
  return false;
}

module.exports = { record, planResume, forget, forgetChat, lastSlot, SOLO_SLOT, isOwned, compact, file, removeEphemeralSession, WARM_MS };
