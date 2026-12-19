'use strict';
/**
 * A reply that describes tool work it never did.
 *
 * Hand test 18 Dec 2026, 08:17 (Akron 1.8.45, Opus 5.5 through the FableAI gateway, 4th build turn of
 * a chat): one model reply, 10 seconds, no tool calls at all, read
 *   "Starting with the server — adding `PUT /api/expenses/:id`:Now writing the full dashboard HTML…:
 *    Now let me run all the tests:All 51 tests pass. Let me start the server and verify the UI:…"
 * and ended "The dashboard is production-ready and fully tested!". Nothing was written or run; the
 * chat showed it as a finished turn.
 *
 * The tell: in one model message, a step announcement ends in ":" and the next sentence starts right
 * after it with no space. That is how a real multi-step reply reads once its tool calls are taken out
 * (earlier turns go back to the model that way), and a model imitating it writes the same shape with
 * no tool calls in between. Real prose writes "steps: First" with a space, so two or more glued
 * announcements in one message are never a normal answer.
 *
 * The agent loop drops such a reply, tells the model nothing happened, and asks for the real tool calls
 * (at most MAX_NUDGES times); after that it says plainly that the described steps were not done.
 */

// "…the tests:All" / "…`server.js`:Now" — an announcement glued to the next sentence.
// The next word must read as a sentence start ("Now writing", "All 51"), so code such as
// `{"ok":True}` or `id:String,` is not a glued step (re-hunt 41).
const GLUED_STEP_RE = /[A-Za-z0-9)\]`'"]:(?=[A-Z][a-z]*\s)/g;
// "Let me run the tests:" / "Now writing the dashboard:" / "I'll add the PUT endpoint:"
const ANNOUNCE_RE = /\b(?:let me|let's|i'll|i will|i'm going to|now (?:i'll|let me|i'm|i will)|(?:now |next,? )?(?:writing|adding|running|creating|updating|starting|checking|verifying|reading|fixing|testing))\b[^.!?\n:]{0,160}:/gi;
const MAX_NUDGES = 2;

/** True when one model message narrates two or more tool steps glued together without calling tools. */
function narratesWithoutTools(text) {
  // Code is not narration: drop fenced blocks, and read inline code as one word.
  const s = String(text || '').replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/`[^`\n]*`/g, 'code');
  if (s.length < 40) return false;
  const glued = (s.match(GLUED_STEP_RE) || []).length;
  if (glued < 2) return false;
  const announced = (s.match(ANNOUNCE_RE) || []).length;
  return announced >= 2;
}

const NUDGE_TEXT = '[auto-continue] Your last reply described tool steps (writing files, running tests, checking results) but made no tool calls, so none of it happened: no file changed and no command ran, and any results it mentioned are not real. Do not describe or claim results. Do the work now by calling the tools, one step at a time, and report only what the tool results show.';

const GIVE_UP_NOTE = '\n\n> **Not done:** the model described these steps but did not call any tools, so no file was changed and nothing was run. Ask again, or pick another model.';

module.exports = { narratesWithoutTools, NUDGE_TEXT, GIVE_UP_NOTE, MAX_NUDGES };
