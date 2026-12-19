// Plan item 40: asking in plain words for best-of-N ("Use the best-of-n preset with two models
// for this: …") starts it the way `/best-of-n` does. In a Claude Code chat the model cannot call
// Akron's Swarm tool, so it improvised two attempts in Claude Code's own worktrees inside the
// user's repository and left them there (3 Dec hand test). A question about best-of-N, or a
// mention of it, starts nothing.

const WORDS = { two: 2, three: 3, four: 4 };
const num = (s) => (/^[2-4]$/.test(String(s)) ? Number(s) : WORDS[String(s || '').toLowerCase()] || 0);

/** { goal, n? } when the message asks to run best-of-N on a task, else null. */
export function bestOfNFromText(text) {
  const t = String(text || '').trim();
  if (t.length < 30 || t.startsWith('/') || /\?\s*$/.test(t)) return null;
  const m = /\b(?:use|run|start|do|try)\b[^.?!\n]{0,60}?\bbest[- ]of[- ](n|[2-4]|two|three|four)\b/i.exec(t);
  if (!m) return null;
  // Only a request: the verb opens its sentence (after "please", "now", "let's"… at most), and the
  // sentence is not a question. "Should I use best-of-n for small fixes…? One short paragraph."
  // started a run in the hand test (3 Dec).
  const sentStart = Math.max(t.lastIndexOf('.', m.index), t.lastIndexOf('?', m.index), t.lastIndexOf('!', m.index), t.lastIndexOf('\n', m.index)) + 1;
  const lead = t.slice(sentStart, m.index);
  if (!/^\s*(?:(?:please|now|ok(?:ay)?|then|so|and|kindly|let'?s)[,\s]+)*$/i.test(lead)) return null;
  const after = t.slice(m.index + m[0].length);
  const stop = /[.?!\n]/.exec(after);
  if (stop && stop[0] === '?' && !/:/.test(after.slice(0, stop.index))) return null;
  let n = num(m[1]);
  if (!n) {
    const k = /\b([2-4]|two|three|four)\s+(?:models|candidates|attempts|tries)\b/i.exec(t);
    if (k) n = num(k[1]);
  }
  // The task is what follows the colon after the request; without one, the whole message.
  const end = m.index + m[0].length;
  const colon = t.indexOf(':', end);
  const goal = colon >= 0 && colon - end < 80 ? t.slice(colon + 1).trim() : t;
  if (goal.length < 10) return null;
  return { goal, ...(n ? { n } : {}) };
}
