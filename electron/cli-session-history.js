'use strict';

// Decides whether a live per-conversation CLI process (see cli-runner.js
// "Persistent per-conversation CLI sessions") still holds the same history the
// app is about to send, so only the new user message has to be written to it.
//
// The CLI keeps its own copy of the conversation in-process. That copy is only
// valid while the app's history is the CLI's history plus new user text at the
// end. Anything else (an edited or deleted message, a retry, a fork, a
// compaction summary) means the CLI remembers a conversation the user no
// longer sees, so the caller must start a fresh process with the full history.

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
  }
  return '';
}

// The same user/assistant view formatMessagesPrompt() builds for the CLI.
function flattenConvo(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const content = textOf(m.content);
    if (!content.trim()) continue;
    out.push({ role: m.role, content });
  }
  return out;
}

function norm(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

// The app may decorate a message after the CLI saw it (an attachment note on
// the user turn, a stripped <akron-swarm> block on the reply), so "the same
// message" is: equal, or one contains a distinctive slice of the other.
function sameMessage(stored, incoming) {
  const a = norm(stored);
  const b = norm(incoming);
  if (a === b) return true;
  if (!a || !b) return false;
  const probe = (x) => (x.length > 160 ? [x.slice(0, 160), x.slice(-160)] : [x]);
  const shorter = a.length <= b.length ? a : b;
  const longer = shorter === a ? b : a;
  if (shorter.length < 24) return false;
  return probe(shorter).some((p) => longer.includes(p));
}

/**
 * @param {Array<{role:string,content:string}>} stored  what the CLI process has seen, replies included
 * @param {Array<{role:string,content:string}>} incoming flattenConvo() of the turn the app is sending
 * @returns {{ok:true,text:string}|{ok:false,reason:string}}
 */
const RECAP_MAX = 24000;
function planSessionTurn(stored, incoming) {
  const s = Array.isArray(stored) ? stored : [];
  const inc = Array.isArray(incoming) ? incoming : [];
  if (!s.length) return { ok: false, reason: 'empty_session' };
  if (inc.length <= s.length) return { ok: false, reason: 'history_shrank' };
  for (let i = 0; i < s.length; i++) {
    if (s[i].role !== inc[i].role) return { ok: false, reason: 'history_diverged' };
    if (!sameMessage(s[i].content, inc[i].content)) return { ok: false, reason: 'history_edited' };
  }
  const extra = inc.slice(s.length);
  if (!extra.some((m) => m.role !== 'user')) {
    const text = extra.map((m) => m.content).join('\n\n');
    if (!text.trim()) return { ok: false, reason: 'no_new_user_text' };
    return { ok: true, text };
  }
  // Turns this process never saw (a quick turn ran on a small process, item 38): they go along as a
  // short recap with the new message, so the session and its cache carry on. A reply with no
  // question before it, a turn that does not end with the user, or a long gap still starts fresh.
  if (extra[0].role !== 'user' || extra[extra.length - 1].role !== 'user') return { ok: false, reason: 'foreign_assistant_message' };
  let k = extra.length;
  while (k > 0 && extra[k - 1].role === 'user') k -= 1;
  const missed = extra.slice(0, k);
  const now = extra.slice(k).map((m) => m.content).join('\n\n');
  const recap = missed.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n');
  if (recap.length > RECAP_MAX) return { ok: false, reason: 'too_much_missed' };
  if (!now.trim()) return { ok: false, reason: 'no_new_user_text' };
  return { ok: true, text: `(Turns from this chat that ran outside this session, for context:)\n${recap}\n\n(Now the user says:)\n${now}`, recapped: missed.length };
}

module.exports = { flattenConvo, planSessionTurn, sameMessage };
