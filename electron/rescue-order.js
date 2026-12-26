'use strict';
// Which model answers when the chosen one cannot (out of credit, suspended, signed out).
// Hand test 2 Dec 21:29: a message sent to a FREE model (FreeLLMAPI → airforce/gemini-3.8-flash)
// came back from claude-fable-5-2 on the Claude plan (25.9k tokens), because the rescue list is the
// Orchestrator team in its saved order and Fable is its first row. The debug log shows the same
// jump all day (glm, kimi, airforce → Fable). Rule now: rescue with a model that costs no more
// than the one that failed when one can answer — the most capable within that bound — and only
// then the cheapest of the rest. A free model's rescue is another free model first.

/** A URL on this machine itself: the host is exactly localhost / 127.0.0.1 / [::1], no user:password. A remote
 *  paid gateway on :3001 or :11434 is not local (an unanchored regex ranked it free). */
function isLoopbackBase(base) {
  let u;
  try { const t = String(base || '').trim(); u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : 'http://' + t); } catch (_) { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

/** Free: Akron's local routers / local models, or a ":free" model id. */
function isFreeRow(r) {
  if (!r) return false;
  const base = String(r.baseURL || '');
  return isLoopbackBase(base) || /:free\b/i.test(String(r.model || ''));
}

/** Rough price tier by model name: 1 small/fast, 2 standard, 3 top (Opus, Fable, Pro, Ultra). */
function tierOf(model) {
  const m = String(model || '').toLowerCase();
  if (/fable|opus|ultra|o3-pro|-pro\b|\bpro\b|max\b/.test(m)) return 3;
  if (/haiku|flash|(?<!ge)mini|nano|lite|small|\bfast\b|-fast|turbo/.test(m)) return 1;
  return 2;
}

/** 0 free, then the tier. */
function costRank(r) { return isFreeRow(r) ? 0 : tierOf(r && r.model); }

/** Rescue rows ordered for a dead row: within its cost, most capable first; over it, cheapest first. */
function orderRescue(rows, dead) {
  const limit = costRank(dead);
  return (Array.isArray(rows) ? rows.slice() : []).sort((a, b) => {
    const ra = costRank(a);
    const rb = costRank(b);
    const okA = ra <= limit;
    const okB = rb <= limit;
    if (okA !== okB) return okA ? -1 : 1;
    return okA ? rb - ra : ra - rb;
  });
}

/** The notice for a rescue; says plainly when a free turn moves onto a paid plan. */
function rescueNotice(dead, to, why) {
  const from = (dead && dead.model) || 'This model';
  const onto = (to && to.model) || 'another model';
  if (isFreeRow(dead) && !isFreeRow(to)) {
    return `${from} (free) can't answer (${why}). No other free model could, so ${onto} answers on another account: this one counts against that plan.`;
  }
  return `${from} can't answer (${why}). Continuing on ${onto} from another account.`;
}

module.exports = { isFreeRow, tierOf, costRank, orderRescue, rescueNotice };
