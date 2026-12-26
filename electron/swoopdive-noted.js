'use strict';
/**
 * "No, always the blue one": after a SwoopDive job that ended well, is there something in the user's corrections that holds
 * for the next jobs as well? One short question to a small model beside the chat, about the words the user typed and
 * nothing else (swoopdive/src/corrections.js has the question, and the rules for what may be kept: never a permission, a
 * password, an order to send, pay or delete, and nothing the user did not say). What comes of it goes into SwoopDive's
 * memory and the window says so. Nobody waits for it, and when it does not work nothing is kept.
 */
const corrections = require('../swoopdive/src/corrections');

const NEAR = 15 * 60000; // orders that belong together
const MOST = 4;

/**
 * @param {object} o
 *   memory      SwoopDive's (swoopdive/src/memory.js)
 *   learns()    is the memory on?
 *   ask({ rules, question, rows })   → the model's answer as text; `rows`: the models of the job
 *   hide(text)  covers what is secret
 *   tell(event) to the window
 */
function createNoted({ memory, learns, ask, hide = (t) => t, tell = () => {}, now = Date.now }) {
  const weighed = new WeakSet(); let last = null; let era = 0;
  /** The newest jobs of a chat as orders of the user, each looked at once. A message nobody typed (the report of a background agent, a command's text) ends the row, and all jobs of one message are one order. */
  function near(talk) {
    const l = []; for (const x of [...talk].reverse()) { if (!x.typed || weighed.has(x) || now() - x.at > NEAR) break; l.unshift(x); }
    const jobs = []; for (const x of l) { const p = jobs[jobs.length - 1]; if (p && p.turn === x.turn) { p.words.push(...x.notes); p.said = x.said; } else jobs.push({ turn: x.turn, task: x.typed, words: [...x.notes], said: x.said }); }
    return jobs.slice(-MOST);
  }
  /**
   * A job has ended well. `talk`: the chat's last jobs, the newest last: `{ at, turn, typed, notes, said }`, where `typed` is the message the user typed and `notes` what they typed while it was done.
   * `kept`: the AI that did the job has written a note about the user by itself. → the note, or null.
   */
  async function after(talk, { kept = false, rows = [], convId = '' } = {}) {
    if (!learns()) return null; const seen = () => { for (const x of talk) weighed.add(x); }; if (kept) { seen(); return null; }
    const jobs = near(talk); if (!rows.length || !corrections.worth(jobs)) return null;
    seen(); const mine = era; const said = jobs.flatMap((j) => [j.task, ...j.words]).join('\n');
    try {
      const note = hide(corrections.read(await ask({ rules: corrections.RULES, question: corrections.question(jobs), rows })));
      if (!note || corrections.why(note, said) || mine !== era || !learns()) return null;
      const before = memory.list().facts; if (before.some((f) => f.text === note)) return null;
      const r = memory.add(note, { by: 'job' }); if (!r.ok) return null; const left = memory.list().facts;
      last = { id: r.item.id, gone: before.filter((f) => !left.some((x) => x.id === f.id && x.text === f.text)) };
      tell({ kind: 'noted', convId, id: r.item.id, text: r.item.text }); return r.item;
    } catch (_) { return null; }
  }
  /** One entry goes. When it is the last note from a correction, what it had taken the place of is there again. */
  function drop(id) {
    if (!memory.drop(id)) return false; const l = last; if (!l || l.id !== id) return true;
    last = null; for (const f of [...l.gone].reverse()) memory.add(f.text, { app: f.app, by: f.by }); return true;
  }
  return { after, drop, /** The memory was cleared: an answer that is still on its way is not kept. */ forget() { era++; last = null; } };
}
module.exports = { createNoted };
