'use strict';
// Plan item 27, part 1 (study: docs/teardown/cursor-grok-build/02 §8): a note the user sends while a
// team works now reaches every running worker at its next step, and the user is told where it went:
// queued → "reached @api at step 4" → or, if no worker took it before the team finished, "the
// Supervisor's answer takes it in" (swarm.js already gives the Supervisor every note). Before, a note
// only went to the team board, which a worker reads only when it chooses to.

function createSteerHub({ emit = () => {} } = {}) {
  const notes = []; // { id, text, at, reached: Map(worker -> step) }
  const cursors = new Map(); // worker -> index of the next note it has not had
  const active = new Set();

  const say = (evt, text) => {
    try { emit({ type: 'steer_receipt', ...evt }); } catch (_) {}
    if (text) { try { emit({ type: 'notice', text }); } catch (_) {} }
  };

  return {
    /**
     * A note from the user; returns its record. With `to` (item 81: typed into one agent's
     * terminal) it reaches that worker only; without it, every worker.
     */
    add(text, { to = '', key = '' } = {}) {
      const t = String(text || '').trim();
      if (!t) return null;
      const target = String(to || '').trim();
      const termKey = String(key || '').trim(); // the worker's id in the window, for its card and terminal
      const n = { id: notes.length + 1, text: t, to: target, at: Date.now(), reached: new Map() };
      notes.push(n);
      if (target) {
        say({ id: n.id, state: 'queued', workers: [target], to: target, ...(termKey ? { key: termKey } : {}), text: t.slice(0, 300) },
          active.has(target)
            ? `Your note for @${target} is queued: it reaches @${target} at its next step.`
            : `Your note for @${target} is queued: it reaches @${target} when it starts, and the Supervisor's answer takes it in.`);
        return n;
      }
      const who = [...active];
      say({ id: n.id, state: 'queued', workers: who, text: t.slice(0, 300) },
        who.length
          ? `Your note is queued for the team: it reaches ${who.length === 1 ? '@' + who[0] : `each of ${who.length} workers`} at the next step.`
          : 'Your note is queued: it reaches each worker as it starts, and the Supervisor\'s answer takes it in.');
      return n;
    },
    /** The pause-controller shape runAgent drains once per step, for one worker. */
    controllerFor(worker, key = '') {
      const name = String(worker || 'worker');
      const termKey = String(key || ''); // the worker's id in the window (its terminal and card)
      active.add(name);
      if (!cursors.has(name)) cursors.set(name, 0);
      let step = 0;
      return {
        isPaused: () => false,
        pause: () => false,
        waitIfPaused: async () => {},
        resume: () => true,
        onSteer: () => () => {},
        drainSteering() {
          step += 1;
          const from = cursors.get(name) || 0;
          const fresh = notes.slice(from).filter((n) => !n.to || n.to === name);
          cursors.set(name, notes.length);
          for (const n of fresh) {
            n.reached.set(name, step);
            say({ id: n.id, state: 'delivered', worker: name, ...(termKey ? { key: termKey } : {}), step, text: n.text.slice(0, 300) }, `Your note reached @${name} at step ${step}.`);
          }
          return fresh.map((n) => n.text);
        },
      };
    },
    leave(worker) { active.delete(String(worker || 'worker')); },
    /** End of the team run: notes no worker took are still in the Supervisor's answer. */
    finish() {
      const missed = notes.filter((n) => n.reached.size === 0);
      for (const n of missed) say({ id: n.id, state: 'final' }, 'Your note had not reached a worker before they finished; the Supervisor\'s answer takes it in.');
      return { notes: notes.length, missed: missed.length };
    },
    receipts() {
      return notes.map((n) => ({ id: n.id, text: n.text, ...(n.to ? { to: n.to } : {}), reached: Object.fromEntries(n.reached) }));
    },
  };
}

module.exports = { createSteerHub };
