'use strict';
/**
 * The user's own words in a user message, without the note Akron carries in front of them.
 *
 * The renderer puts the previous reply's tool actions at the top of the next user message
 * ("[Tool actions taken in your previous turn …]\n- browser_navigate(http://localhost:8822) → …\n\n---\n\n"
 * then the user's text; src/utils/imageAttach.js, buildPayloadMessages). Routing read that whole text:
 * hand test 18 Dec 2026 (1.8.45, FableAI Opus 5.5) — every turn after one that used the browser matched
 * SOLO_SKIP_RE on "browser" in the NOTE, so a plain "write the README" turn got the full ~49K-character
 * prompt instead of the compact one (T6 used 1.5M tokens), and three of those four turns came back as a
 * narrated fake with no tool calls (narration-guard.js). Routing decisions go by what the user wrote.
 */
const CARRIED_NOTE_RE = /^\s*\[(?:Tool actions taken in (?:your|my|the) previous turn|Swarm tasks from your previous turn)[^\]\n]*\][\s\S]*?\n\n---\n\n/;

function userWordsOnly(text) {
  const s = typeof text === 'string' ? text : '';
  return CARRIED_NOTE_RE.test(s) ? s.replace(CARRIED_NOTE_RE, '') : s;
}

// A text that leaves for Akron's own server (Akron Tiny, Auto's choice on Pro, a shared example) starts from what the
// person wrote or said, which the window hands over by itself (`words`), not from the message: a command's text with a
// file in it, a skill, an agent's report, a hook's words and an event are messages too, and nobody can list all of them.
// Without `words` nothing is sent. plainWords() goes over it once more. (`typed` is narrower, for SwoopDive: no speech.)

// What the window adds behind them: the text of attached files, and the names of pictures sent earlier (buildPayloadMessages).
const FILES_RE = /(?:^|\n\n)Attached files:\n(?=\s*(?:--- FILE: |\[Attached (?:file|image)\b))[\s\S]*$/;
const OLD_PICTURES_RE = /(?:\n\n)?(?:^|\n)\[image: [^\n]* — sent earlier\](?=\n|$)/g;
// The same note without its closing line (cut off), or at the end of a reply: it goes up to the end.
const NOTE_RE = /\s*\[(?:Tool actions taken in (?:your|my|the) previous turn|Swarm tasks from your previous turn)[^\]\n]*\][\s\S]*$/;

/**
 * Only what was said, for a text that leaves for Akron's own server (Akron Tiny, Auto's choice on Pro, a shared
 * example): without the note, the files and the picture names, in a user message or in a reply. The privacy policy
 * promises this, so every such text goes through here. '' when nothing was said.
 */
function plainWords(text) {
  return userWordsOnly(text).replace(NOTE_RE, '').replace(FILES_RE, '').replace(OLD_PICTURES_RE, '').trim();
}

/** Does this message carry the text of attached files? */
const carriesFiles = (text) => FILES_RE.test(userWordsOnly(text));

module.exports = { userWordsOnly, plainWords, carriesFiles };
