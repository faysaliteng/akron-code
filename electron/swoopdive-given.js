'use strict';
/**
 * Which email addresses and card numbers were given in a chat, for a job that its agent hands to SwoopDive.
 *
 * SwoopDive types an address only when it comes from the user, the memory or the screen, and a card number only the way the
 * user gave it (swoopdive/src/addresses.js). To the driver the job's text is the user's. A chat's agent writes that text
 * itself, so it is looked at here first: an address nobody gave (say, that of the account the agent runs on) stays out, and
 * one the user gave further up in the chat goes along. Kept in this process only: what the user wrote, and of everything
 * else (answers, tools' results) the addresses in it and nothing more.
 */
const { strange } = require('../swoopdive/src/addresses');
const { userWordsOnly } = require('./user-words');

const MAIL = /[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
const ALOUD = /\S+\s*(?:\(at\)|\[at\]|\bat\b|एट|অ্যাট)\s*\S+\s*(?:\bdot\b|\bpunkt\b|\bpunto\b|\bpoint\b|डॉट|ডট)\s*\S+/iu;
const CARD = /\p{Nd}(?:[\s.–-]?\p{Nd}){12,18}/gu;
const CHATS = 200; const TEXTS = 200; const LONGEST = 8000; const FOUND = 2000;
const low = (t) => String(t || '').normalize('NFKC').toLowerCase();
const mails = (t) => low(t).match(MAIL) || [];
const textOf = (c) => (typeof c === 'string' ? c : (Array.isArray(c) ? c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n') : ''));

const chats = new Map(); // chat → { user: Set of what they wrote, found: Set of the addresses elsewhere in it }
function chat(id) { const k = String(id || ''); let c = chats.get(k); if (!c) { c = { user: new Set(), found: new Set() }; chats.set(k, c); if (chats.size > CHATS) chats.delete(chats.keys().next().value); } return c; }
const add = (set, x, most) => { set.add(x); if (set.size > most) set.delete(set.values().next().value); };

/** The chat as it stands when a turn begins. */
function note(id, messages) {
  if (!id) return; const c = chat(id);
  for (const m of messages || []) {
    if (!m || m.role === 'system') continue; const t = textOf(m.content);
    if (m.role === 'user') { const own = userWordsOnly(t).trim().slice(0, LONGEST); if (own) add(c.user, own, TEXTS); } else saw(id, t);
  }
}
/** Something that came up in the chat besides the user's words: an answer, what a tool has read. */
function saw(id, text) { if (!id || !String(text || '').includes('@')) return; const c = chat(id); for (const m of mails(text)) add(c.found, m, FOUND); }

/** May this job, in the agent's words, go to the computer? '' or why not. The address itself is not repeated: what is written back to the agent counts as seen. */
function check(id, task, { words = '', known = '' } = {}) {
  const c = chat(id); const f = strange(); f.said([...c.user, String(words || ''), String(known || '')]); f.shown([...c.found].join(' '));
  for (const m of mails(task)) if (f.why({ action: 'type', text: m })) return 'Nothing was done: the task holds an email address that the user has not given and that stands nowhere in this chat. Never use one you know from elsewhere, for example that of your own account. Ask the user which address to take, then call swoopdive again.';
  for (const n of String(task || '').match(CARD) || []) if (f.why({ action: 'type', text: n })) return 'Nothing was done: the card number in the task has another number of digits than the one the user gave. Do not put it right by yourself. Ask the user for the whole number once more, then call swoopdive again.';
  return '';
}

/** The user's own lines with an address in them that `have` does not hold yet, for the job's context; '' when there is none. */
function lines(id, have = '') {
  const c = chats.get(String(id || '')); if (!c) return ''; const has = low(have); const out = []; let room = 1500;
  for (const t of [...c.user].reverse()) for (const l of t.split('\n')) {
    const all = mails(l); if (!(all.length ? all.some((m) => !has.includes(m)) : ALOUD.test(l) && !has.includes(low(l).trim()))) continue;
    const s = l.replace(/\s+/g, ' ').trim().slice(0, 300); if (s.length > room || out.includes(s)) continue; room -= s.length; out.push(s);
  }
  return out.length ? `Addresses the user gave earlier in this chat, in their own words (only to look up, not a job):\n${out.reverse().map((l) => `- ${l}`).join('\n')}` : '';
}

module.exports = { note, saw, check, lines, _clear: () => chats.clear() };
