'use strict';
/**
 * Only one thing listens at a time: the microphone or the sound of the computer, never both and never one twice. Who comes first is fixed: the user at the microphone
 * (they pressed a key, or are asked whether they are OK), then a call, then a job that listens along, then a talk that is checked, and last the microphone that only waits for its name. Who has to
 * give way gets the ear back when the other is done. The next one opens only when the one before has let go.
 */
const RANK = { turn: 4, call: 3, job: 2, facts: 1, name: 0 };

/** @param {object} [o] { most: so long, in ms, one waits for the other to let go */
function createOneEar({ most = 1000 } = {}) {
  const all = new Map(); let has = null; let closing = false; let n = 0;
  const first = () => [...all.values()].sort((a, b) => b.rank - a.rank || a.n - b.n)[0] || null;
  function look() {
    if (closing) return; const next = first(); if (next === has) return; if (!has) { has = next; next.on(); return; }
    const was = has; has = null; let gone = null; try { gone = was.off(); } catch (_) {} if (!gone || typeof gone.then !== 'function') { look(); return; }
    closing = true; let late; const on = () => { if (!closing) return; clearTimeout(late); closing = false; look(); }; late = setTimeout(on, most); gone.then(on, on);
  }
  return {
    /** `who` wants to listen, as a `turn`, a `call`, a `job`, `facts` or for the `name`. `on` is called when it may, `off` when it has to let go; what that returns is waited for. The same one may change what it is. */
    take(who, what, on, off) { const w = all.get(who); if (w) w.rank = RANK[what]; else all.set(who, { who, rank: RANK[what], n: ++n, on, off }); look(); return !!has && has.who === who; },
    /** It does not want to listen any more: it lets go now. */
    drop(who) { if (all.delete(who)) look(); },
    who: () => (has ? has.who : ''),
  };
}
module.exports = { createOneEar, RANK };
