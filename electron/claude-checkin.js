'use strict';
// Item 92 F20 (5 Dec 2026, round 27 on Sonnet 5.5): partway through a Claude Code turn the CLI itself sends the model
// "The user hasn't heard from you in a while — say in a few words what you're doing, then continue." The model
// answered with one status line ("I'm writing up the result now"), the CLI took that reply as the end of the turn,
// and the answer the user asked for never came. Claude Code writes that check-in to its session log as a system
// message just before the model's reply, so after a turn ends Akron reads the log tail, and when the turn's last
// reply was only the answer to that check-in it sends one "go on" message in the same live session.
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHECKIN_RE = /hasn['’]t heard from you in a while/i;
const CONTINUE_TEXT = 'Go on: finish the task and give me your full answer now. (Your last message answered the CLI\'s check-in; it was not the end of the task.)';

function blocksOf(content) {
  if (Array.isArray(content)) return content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return [];
}

function textOf(content) {
  return blocksOf(content).filter((b) => b && b.type === 'text').map((b) => String(b.text || '')).join('\n');
}

// rows: parsed session-log lines, oldest first. True when the last assistant reply has text and no tool call,
// and the nearest message before it is the CLI's check-in (not the user's prompt or a tool result).
function endedOnCheckInReply(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let i = list.length - 1;
  while (i >= 0 && !(list[i] && list[i].type === 'assistant' && list[i].message)) i -= 1;
  if (i < 0) return false;
  const blocks = blocksOf(list[i].message.content);
  if (blocks.some((b) => b && b.type === 'tool_use')) return false;
  if (!textOf(list[i].message.content).trim()) return false;
  for (let j = i - 1; j >= 0; j -= 1) {
    const r = list[j];
    if (!r || typeof r !== 'object') continue;
    if (r.type === 'api-request-blob' && r.message && r.message.role === 'system') {
      if (CHECKIN_RE.test(textOf(r.message.content))) return true;
      continue;
    }
    if (r.type === 'user' || r.type === 'assistant') return false;
  }
  return false;
}

function projectSlug(cwd) {
  return path.resolve(String(cwd || '')).replace(/[^A-Za-z0-9]/g, '-');
}

function sessionLogPath(sessionId, cwd, { env = process.env, homeDir = os.homedir(), fsMod = fs } = {}) {
  if (!sessionId || !/^[A-Za-z0-9-]+$/.test(String(sessionId))) return '';
  const base = path.join(env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude'), 'projects');
  const direct = path.join(base, projectSlug(cwd), `${sessionId}.jsonl`);
  if (fsMod.existsSync(direct)) return direct;
  try {
    for (const d of fsMod.readdirSync(base)) {
      const p = path.join(base, d, `${sessionId}.jsonl`);
      if (fsMod.existsSync(p)) return p;
    }
  } catch (_) {}
  return '';
}

function readTail(file, bytes = 256 * 1024, fsMod = fs) {
  const fd = fsMod.openSync(file, 'r');
  try {
    const size = fsMod.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fsMod.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    return size > len ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { fsMod.closeSync(fd); }
}

function readRows(sessionId, cwd, opts = {}) {
  const file = sessionLogPath(sessionId, cwd, opts);
  if (!file) return null;
  const rows = [];
  for (const line of readTail(file, opts.bytes, opts.fsMod).split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch (_) {}
  }
  return rows;
}

// Never throws: any doubt means "no".
function turnEndedOnCheckIn(sessionId, cwd, opts = {}) {
  try {
    const rows = readRows(sessionId, cwd, opts);
    return rows ? endedOnCheckInReply(rows) : false;
  } catch (_) { return false; }
}

// The check-in asks for "a few words". A reply that also carries the answer (round 28: a status line and then the
// values in a table) is a real ending, so only a short single paragraph counts.
function looksLikeCheckInReply(text) {
  const t = String(text || '').trim();
  return t.length > 0 && t.length <= 400 && !/\n\s*\n/.test(t) && !/```|\|[^\n]*\|/.test(t);
}

function lastAssistantText(rows) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const r = rows[i];
    if (r && r.type === 'assistant' && r.message) return textOf(r.message.content);
  }
  return '';
}

// Claude Code may write its log a moment after it streams the reply, so wait (briefly) until the log's last reply
// is the one Akron just received before deciding. Resolves false on any doubt or after timeoutMs.
async function waitTurnEndedOnCheckIn(sessionId, cwd, finalText, opts = {}) {
  const want = String(finalText || '').trim().slice(0, 60);
  if (!want || !looksLikeCheckInReply(finalText)) return false;
  const until = Date.now() + (opts.timeoutMs || 1500);
  for (;;) {
    try {
      const rows = readRows(sessionId, cwd, opts);
      if (rows && lastAssistantText(rows).trim().slice(0, 60) === want) return endedOnCheckInReply(rows);
    } catch (_) { return false; }
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, opts.pollMs || 100));
  }
}

module.exports = {
  CHECKIN_RE, CONTINUE_TEXT, endedOnCheckInReply, sessionLogPath, projectSlug, turnEndedOnCheckIn,
  looksLikeCheckInReply, waitTurnEndedOnCheckIn,
};
