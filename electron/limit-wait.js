'use strict';
// Wait or pay at a subscription limit (item 37; Orca and Cloudroom send
// "continue" by themselves when a plan's limit resets, docs/teardown/orca/05 #3,
// cloudroom/05 #9).
//
// When every account in a turn is spent, the turn used to end with an error and
// the user had to come back later and remember to type "continue". Now the turn
// says when the earliest plan resets, and the chat offers to continue then by
// itself (src/components/chat/LimitWaitBar.jsx), for free, instead of the user
// switching to a pay-per-token key right away.

const MAX_WAIT_MS = 7 * 24 * 3600 * 1000; // a weekly limit at most

/** Absolute time (ms) the first row of `list` can answer again, or 0 if unknown. */
function resetAt(list, gate, now = Date.now()) {
  let best = Infinity;
  for (const p of list || []) {
    let at = 0;
    try {
      if (gate.isDead(p)) at = typeof gate.deadUntilOf === 'function' ? gate.deadUntilOf(p) : 0;
      else {
        const ms = typeof gate.coolingFor === 'function' ? gate.coolingFor(p) : 0;
        at = ms > 0 ? now + ms : 0;
      }
    } catch (_) { at = 0; }
    if (at > now && at - now <= MAX_WAIT_MS) best = Math.min(best, at);
  }
  return best === Infinity ? 0 : best;
}

/** "14:20" today, "Thu 09:05" later this week. */
function clock(at, now = Date.now()) {
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? hm : `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${hm}`;
}

/** The event the chat turns into the wait bar. */
function event(at, now = Date.now()) {
  if (!at || at <= now) return null;
  const mins = Math.max(1, Math.round((at - now) / 60000));
  const inText = mins < 90 ? `${mins} min` : `${Math.round(mins / 60)} h`;
  return { type: 'limit-wait', untilMs: at, text: `Every plan in this turn is at its limit until ${clock(at, now)} (in ${inText}).` };
}

module.exports = { resetAt, clock, event, MAX_WAIT_MS };
