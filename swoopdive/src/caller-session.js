'use strict';
/**
 * A live session whose model is whoever calls it: the loop's pictures wait here until the caller (Claude, through
 * the MCP server) asks for the next step, and its step goes into the loop as the command a realtime model would
 * have sent. Everything else stays the loop's: stale pictures, the gate, the cards, the user's hand.
 */
function createCallerSession() {
  let onEvent = null; let open = false; let latest = null; let seen = null; let shown = 0;
  let results = []; let notes = []; let waiter = null; let pending = false; let ready = null; let n = 0;
  const deliver = () => {
    if (!pending) return; // a picture nobody asked for: the next step brings a fresh one
    pending = false;
    shown = latest ? latest.frameId : 0; seen = latest;
    ready = { frame: latest, results, notes };
    results = []; notes = [];
    if (waiter) { const w = waiter; waiter = null; const r = ready; ready = null; w(r); }
  };
  const session = {
    backend: 'caller', model: '', coords: 'px', grid: false, patient: true, looked: true, pictureFirst: true, closer: false,
    isOpen: () => open, inFlight: () => false, setHandler: (f) => { onEvent = f; },
    sendFrame: (jpeg, meta = {}) => { latest = { ...meta, jpeg }; },
    sendText: (t, { respond = true } = {}) => { if (!/^Task: /.test(t)) notes.push(String(t)); if (respond) deliver(); },
    sendToolResults: (list, { respond = true } = {}) => {
      results.push(...list); if (respond) deliver();
      const r = list.length ? list[list.length - 1].result : null;
      if (r && r.unseen) shown = r.newest_frame; // a planned step without a picture of its own
    },
    sendToolResult: (x, o) => session.sendToolResults([x], o),
    respond: deliver, sendAudio: () => {}, commitAudio: () => {}, interrupt: () => {}, close: () => { open = false; },
  };
  return {
    /** What createAgent takes as `realtime`. */
    realtime: { backend: 'caller', model: '', coords: 'px', available: () => true, open: async (o = {}) => { onEvent = o.onEvent; open = true; return session; } },
    /** Before a run: nothing of the last one is left, and the first picture is what is waited for. */
    reset() { latest = null; seen = null; shown = 0; results = []; notes = []; ready = null; waiter = null; pending = true; },
    pending: () => pending || !!ready,
    /** The picture the next command will be based on. */
    view: () => seen,
    /** The newest picture, asked for or not. */
    newest: () => latest,
    /** Hand the loop one command, based on the picture the caller was last shown. */
    command(name, args = {}) {
      if (!onEvent || !open) return false;
      results = []; notes = []; pending = true;
      onEvent({ kind: 'toolCall', id: `c${++n}`, name, args: { ...args, frame_id: shown } });
      return true;
    },
    /** The next `{ frame, results, notes }`, or null after `ms` (the step goes on; wait again). */
    turn(ms) {
      if (ready) { const r = ready; ready = null; return Promise.resolve(r); }
      return new Promise((res) => {
        const t = setTimeout(() => { if (waiter === w) waiter = null; res(null); }, ms);
        if (t.unref) t.unref(); // a job that has ended leaves this wait behind
        const w = (r) => { clearTimeout(t); res(r); };
        waiter = w;
      });
    },
  };
}
module.exports = { createCallerSession };
