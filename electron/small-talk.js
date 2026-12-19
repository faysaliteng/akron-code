'use strict';
// Item 115 (owner, 6 Dec 04:46): small talk later in a chat ("hi", "thanks", "how are you?") costs
// nothing or almost nothing. A bare "ok", "sure", "sounds good" or "yes" usually answers the
// assistant's offer ("Want me to fix it?"), so it is a go-ahead, not small talk. "ok thanks" is a
// goodbye. Shared by llm.js (lean turns) and task-router.js (Auto's model choice).
const GO_AHEAD_RE = /^\s*(?:ok(?:ay)?|yes|yep|yeah|yup|sure|great|cool|nice|awesome|perfect|got\s+it|sounds\s+good|go(?:\s+ahead)?|do\s+it|please|test|ping)\b(?![\s\S]*\b(?:thanks?|thank\s+you|thx|bye|goodbye)\b)/i;

function isGoAhead(text) { return GO_AHEAD_RE.test(String(text || '')); }

// Small talk that is not a go-ahead (swarm.js decides what small talk is).
function isPlainSmallTalk(text) {
  try { return require('./swarm').isTrivialConversationalPrompt(text) && !isGoAhead(text); } catch (_) { return false; }
}

module.exports = { GO_AHEAD_RE, isGoAhead, isPlainSmallTalk };
