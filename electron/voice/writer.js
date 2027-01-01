'use strict';
/**
 * Speech becomes text while it is spoken. Built on SwoopDive's createPieces (lib/hear.js): a piece ends where the speaker
 * takes a breath, and a piece that still goes on is read again and again, so its words stand there within a moment. What
 * was written stays; only the last piece can still change. Runs in the speech process and counts time in samples.
 */
const { createPieces } = require('./lib/hear'); const { hangs, isStop } = require('./call');
const RATE = 16000;
const NO_SPACE = /[\u3040-\u30ff\u4e00-\u9fff]$/;
/** Two pieces of text as one. */
const join = (a, b) => (!a || !b ? a || b : NO_SPACE.test(a) && /^[\u3040-\u30ff\u4e00-\u9fff]/.test(b) ? a + b : `${a} ${b}`);

/** How a piece is cut. A model that needs longer for a sentence gets shorter ones, so that the words still keep up. */
const CUTS = { quick: { breath: 0.8, short: 0.4, long: 9, least: 0.6, most: 15 }, precise: { breath: 0.7, short: 0.35, long: 6, least: 0.6, most: 10 } };
const SOON = 250; // ms of new speech after which the words are looked at again

/**
 * @param {object} o { vad: { accept(samples) → speaks?, reset() }, write: async (samples) → text, emit, cuts: CUTS.quick, endAfter: ms of silence that end it (0: only finish() does) }
 * emit gets { kind: 'text', done, now } (done stays as it is, now may still change), { kind: 'speech' } and once { kind: 'final', text }.
 */
function createWriter({ vad, write, emit, cuts = CUTS.quick, endAfter = 0 }) {
  let done = ''; let live = ''; let at = 0; let last = -1; let over = false; let busy = false; let told = '\u0000';
  const tell = () => { const key = `${done}\u0000${live}`; if (over || key === told) return; told = key; emit({ kind: 'text', done, now: live }); };
  const pieces = createPieces({
    ...cuts, soon: SOON, write,
    vad: { accept: (s) => { const on = vad.accept(s); if (on) last = at; return on; }, reset: () => vad.reset() },
    emit: (m) => {
      if (over) return;
      if (m.kind === 'speech') { busy = true; emit({ kind: 'speech' }); } else if (m.kind === 'partial') { live = m.text; tell(); } else if (m.kind === 'piece') { done = join(done, m.text); live = ''; tell(); } else if (m.kind === 'still') { busy = false; if (live) { live = ''; tell(); } } else if (m.kind === 'error') emit(m);
    },
  });
  const end = (why) => { if (over) return; over = true; vad.reset(); emit({ kind: 'final', text: join(done, live), why }); };
  return {
    hear(samples) {
      if (over) return false; at += samples.length; pieces.hear(samples);
      const pause = isStop(done) ? Math.min(endAfter, 400) : hangs(done) ? endAfter * 1.75 : endAfter; // "stop" counts at once; "write to Anna and" is not finished
      if (endAfter && done && !busy && last >= 0 && ((at - last) * 1000) / RATE >= pause) end('silence');
      return true;
    },
    /** Nothing more comes: what was begun is still written down, then the end is told. */
    async finish() { if (over) return; await pieces.finish(); end('finished'); },
    drop() { over = true; vad.reset(); },
    over: () => over,
  };
}
module.exports = { createWriter, join, CUTS, RATE };
