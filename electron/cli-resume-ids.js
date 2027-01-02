'use strict';
// Item 63 (owner, 2 Dec 20:07: "Orca has CLI and chat mode"): "Continue in terminal" opens the
// agent's own command-line screen on the same session the chat used. Akron already keeps each
// chat's CLI session for its own next turn:
//   Claude Code  ~/.autobot/claude-sessions.json   (electron/claude-resume.js)    claude --resume <id>
//   Codex        ~/.autobot/codex-threads.json     (electron/codex-app-server.js) codex resume <id>
//   OpenCode     ~/.autobot/opencode-sessions.json (electron/opencode-cli.js)     opencode --session <id>
// This only reads those files (never writes), so the terminal can resume where the chat stopped.
// The id must look like an id (no spaces, no quotes), because it is typed into a shell.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { lastSlot } = require('./claude-resume');
const { missedBy } = require('./cli-session-history');

const SOURCES = {
  // A chat has up to two sessions of Claude Code: the one that had the last turn goes on.
  claude: { file: 'claude-sessions.json', pick: (j, id) => { const e = j && j.entries && j.entries[lastSlot(j.entries, id)]; return e && { sessionId: e.sessionId, cwd: e.cwd, at: e.at, history: e.history }; } },
  // Hunt 44: the chat's folder (cwd was always '', so the terminal opened in the wrong place). Saved since
  // hunt 44; older entries carry it as the second part of their settings key (codex-app-server keyOf).
  chatgpt: { file: 'codex-threads.json', pick: (j, id) => j && j[id] && { sessionId: j[id].threadId, cwd: j[id].cwd || String(j[id].key || '').split('|')[1] || '', at: j[id].at, history: j[id].history } },
  opencode: { file: 'opencode-sessions.json', pick: (j, id) => j && j.entries && j.entries[id] && { sessionId: j.entries[id].sessionId, cwd: j.entries[id].cwd, at: j.entries[id].at, history: j.entries[id].history } },
};
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$/;

function home() {
  return process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
}

/**
 * The CLI session this chat used with this agent, or { ok:false, reason }.
 * agentId is the first-run tile id: claude, chatgpt (Codex), opencode.
 * said: the chat's messages. Where the session missed some of them (or there is none), `behind` says how many and `before` holds them for the
 * next message (cli-session-history.js, missedBy).
 */
function resumeIdFor(convId, agentId, { dir = home(), said = null } = {}) {
  const id = String(convId || '');
  const src = SOURCES[String(agentId || '')];
  if (!id || id === 'draft') return { ok: false, reason: 'no_chat' };
  const all = Array.isArray(said) && said.length ? missedBy(null, said) : {}; // for a new session: the whole chat
  if (!src) return { ok: false, reason: 'not_supported', ...all };
  let j = null;
  try { j = JSON.parse(fs.readFileSync(path.join(dir, src.file), 'utf8')); } catch (_) { return { ok: false, reason: 'no_session', ...all }; }
  const e = src.pick(j, id);
  if (!e || !e.sessionId) return { ok: false, reason: 'no_session', ...all };
  const sessionId = String(e.sessionId);
  if (!SAFE_ID.test(sessionId)) return { ok: false, reason: 'bad_id' };
  const cwd = e.cwd && path.isAbsolute(String(e.cwd)) ? String(e.cwd) : '';
  const missed = Array.isArray(said) ? missedBy(e.history, said) : { behind: 0 };
  return { ok: true, agent: String(agentId), sessionId, cwd, at: Number(e.at) || 0, ...(missed.behind ? missed : {}) };
}

module.exports = { resumeIdFor, SOURCES, SAFE_ID };
