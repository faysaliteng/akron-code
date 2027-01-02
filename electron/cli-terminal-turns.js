'use strict';
// Item 63 (owner, 2 Dec 20:07: "Orca has CLI and chat mode"): "Continue in chat". After working in
// an agent's own command-line screen (the Terminal surface), the chat takes over where the terminal
// stopped:
//   1. the turns typed and answered in the terminal since it opened are read from the CLI's own
//      session file and added to the chat, so the chat shows them;
//   2. the chat's next turn continues that same CLI session (the record Akron keeps for resuming,
//      claude-resume.js / codex-threads.json, now points at the terminal's session, and the chat's
//      own idle process is closed), so the agent remembers the files it read and the tools it ran.
// If the resume window has passed, the chat sends its history as usual, which now holds the
// terminal turns too, so nothing is lost either way.
//
// Claude Code: ~/.claude/projects/<folder>/<session>.jsonl (CLAUDE_CONFIG_DIR moves it).
// Codex:       ~/.codex/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl (CODEX_HOME moves it).
// Read only, except the two resume records above, which are Akron's own.

const fs = require('fs');
const os = require('os');
const path = require('path');

const SUPPORTED = new Set(['claude', 'chatgpt']);
const MAX_FILES = 40;
const MAX_CODEX_TEXT = 20000;
const { withoutRecap } = require('./cli-session-history'); // what Akron put in front of the first message is no part of it
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$/;

const normDir = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const tsOf = (v) => { const n = Date.parse(v || ''); return Number.isFinite(n) ? n : 0; };

function claudeRoot(env = process.env) {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude'), 'projects');
}
function codexRoot(env = process.env) {
  return path.join(env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex'), 'sessions');
}

/** .jsonl files under root changed since `since` (newest first), at most `depth` folders down. */
function recentFiles(root, since, depth) {
  const out = [];
  const walk = (dir, d) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (d > 0) walk(full, d - 1); continue; }
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      let st;
      try { st = fs.statSync(full); } catch (_) { continue; }
      if (st.mtimeMs < since - 2000) continue;
      out.push({ file: full, name: e.name, mtimeMs: st.mtimeMs });
    }
  };
  walk(root, depth);
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_FILES);
}

/**
 * Pick the session: the one the terminal resumed, by id only (hunt 58: falling back to the newest session in the
 * folder let a chat adopt another chat's or another terminal's thread). A terminal that started a new session
 * (no id) takes the one session in this folder with new turns; when there are several, it is not guessed.
 */
function pickSession(cands, sessionId, cwd) {
  const withTurns = cands.filter((c) => c && c.turns.length);
  if (sessionId) return withTurns.find((c) => c.sessionId === sessionId) || null;
  const here = withTurns.filter((c) => cwd && normDir(c.cwd) === normDir(cwd));
  if (here.length > 1) return { ambiguous: true };
  return here[0] || null;
}

function claudeSessions({ since, after = 0, env }) {
  const { parseSession } = require('./claude-import');
  return recentFiles(claudeRoot(env), since, 1).map((f) => {
    const s = parseSession(f.file);
    if (!s) return null;
    const sessionId = (s.importedFrom && s.importedFrom.sessionId) || path.basename(f.name, '.jsonl');
    const turns = s.messages
      .filter((m) => m.ts && m.ts >= since - 1000 && (!after || m.ts > after) && (m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({ role: m.role, content: m.role === 'user' ? withoutRecap(m.content) : m.content, ...(m.tools && m.tools.length ? { tools: m.tools } : {}), ts: m.ts, ...(m.model ? { model: m.model } : {}) }));
    return { sessionId, cwd: s.cwd, turns };
  }).filter(Boolean);
}

function codexSession(file, since, after = 0) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
  let sessionId = ''; let cwd = '';
  const turns = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch (_) { continue; }
    const p = (e && e.payload) || {};
    if (e.type === 'session_meta') { sessionId = String(p.id || sessionId); cwd = String(p.cwd || cwd); continue; }
    if (e.type !== 'event_msg') continue;
    const ts = tsOf(e.timestamp);
    if (!ts || ts < since - 1000 || (after && ts <= after)) continue;
    const msg = typeof p.message === 'string' ? p.message.trim() : '';
    if (!msg) continue;
    if (p.type === 'user_message') turns.push({ role: 'user', content: withoutRecap(msg).slice(0, MAX_CODEX_TEXT), ts });
    else if (p.type === 'agent_message') {
      const last = turns[turns.length - 1];
      if (last && last.role === 'assistant') last.content = `${last.content}\n\n${msg}`.slice(0, MAX_CODEX_TEXT);
      else turns.push({ role: 'assistant', content: msg.slice(0, MAX_CODEX_TEXT), ts });
    }
  }
  if (!sessionId) { const m = path.basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i); sessionId = m ? m[1] : ''; }
  return { sessionId, cwd, turns };
}

function codexSessions({ since, after = 0, env }) {
  return recentFiles(codexRoot(env), Math.max(since, after), 4).map((f) => codexSession(f.file, since, after)).filter(Boolean);
}

/**
 * The turns from the agent's terminal since it opened.
 * agentId: claude (Claude Code) or chatgpt (Codex). sessionId: the session the terminal resumed ('' for a new one).
 * since: when the terminal opened (a second of clock slack is allowed there). after: the time of the last
 * turn already brought into the chat; anything at or before it is never taken again (no slack).
 * Returns { ok:true, agent, sessionId, cwd, messages } or { ok:false, reason }.
 */
function terminalTurns({ agentId, sessionId = '', cwd = '', since = 0, after = 0, env = process.env } = {}) {
  const agent = String(agentId || '');
  if (!SUPPORTED.has(agent)) return { ok: false, reason: 'not_supported' };
  const from = Number(since) || 0;
  if (!from) return { ok: false, reason: 'no_terminal' };
  const last = Number(after) || 0;
  const cands = agent === 'claude' ? claudeSessions({ since: from, after: last, env }) : codexSessions({ since: from, after: last, env });
  const s = pickSession(cands, String(sessionId || ''), cwd);
  if (!s) return { ok: false, reason: 'nothing_new' };
  if (s.ambiguous) return { ok: false, reason: 'ambiguous', error: 'more than one session in this folder has new turns, so Akron cannot tell which one the terminal used. Reopen the terminal from this chat and try again.' };
  // Start on a user turn (a reply cut from its question would confuse the chat).
  let turns = s.turns;
  while (turns.length && turns[0].role !== 'user') turns = turns.slice(1);
  if (!turns.length) return { ok: false, reason: 'nothing_new' };
  return { ok: true, agent, sessionId: SAFE_ID.test(s.sessionId) ? s.sessionId : '', cwd: s.cwd || cwd, messages: turns };
}

/**
 * Point the chat's resume record at the terminal's session, with the chat's history as it now is
 * (terminal turns included), so its next turn continues that session with only the new message.
 * Only when the chat already has a record (its settings key is needed); otherwise the next turn
 * sends the history as usual. Returns true when the record was changed.
 */
function adoptSession(convId, { agentId, sessionId, history = [], now = Date.now() } = {}) {
  const id = String(convId || '');
  if (!id || id === 'draft' || !SAFE_ID.test(String(sessionId || ''))) return false;
  const { flattenConvo } = require('./cli-session-history');
  const flat = flattenConvo(history);
  if (!flat.length) return false;
  const dir = process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  if (agentId === 'claude') {
    const resume = require('./claude-resume');
    let db = null;
    try { db = JSON.parse(fs.readFileSync(path.join(dir, 'claude-sessions.json'), 'utf8')); } catch (_) { return false; }
    const slot = resume.lastSlot(db && db.entries, id); // the one that the terminal went on with
    const e = slot && db.entries[slot];
    if (!e || e.key == null) return false;
    return resume.record(slot, { sessionId: String(sessionId), key: e.key, history: flat, cwd: e.cwd || '', now });
  }
  if (agentId === 'chatgpt') {
    const file = path.join(dir, 'codex-threads.json');
    let all = null;
    try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return false; }
    const r = all && all[id];
    if (!r || r.key == null) return false;
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const compact = flat.map((m) => { const t = norm(m.content); return { role: m.role, content: t.length <= 320 ? t : `${t.slice(0, 160)} ${t.slice(-160)}` }; });
    all[id] = { ...r, threadId: String(sessionId), at: now, history: compact };
    // Hunt 58: written whole to a temp file and renamed in, so a reader or a crash never sees half a file.
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
      fs.renameSync(tmp, file);
      return true;
    } catch (_) {
      try { fs.rmSync(tmp, { force: true }); } catch (__) {}
      return false;
    }
  }
  return false;
}

module.exports = { terminalTurns, adoptSession, claudeRoot, codexRoot, SUPPORTED };
