'use strict';
/**
 * The user begins to speak while an answer is read aloud: then it falls silent. The microphone may also hear the reading
 * itself (a loudspeaker nobody's echo filter knows of), so loudness alone says nothing. What is heard is written down
 * after a third of a second, and only words that are not being read out at the moment count.
 */
const { flat, sound, apart, hasStop } = require('./lib/words');
const RATE = 16000; const WINDOW = 512; const ms = (n) => Math.round((n * RATE) / 1000);
const FIRST = 320; const AGAIN = 350; const BEFORE = 320; const MOST = 6000;

/** The words in `text` that are not in what is being read (`own`), also not in a similar spelling. */
function foreignWords(text, own) {
  const said = flat(own).split(' ').filter(Boolean); const known = new Set(said); const sounds = [...new Set(said.map(sound))].filter(Boolean);
  return flat(text).split(' ').filter((w) => { if (!w || known.has(w)) return false; const s = sound(w); return !s || !sounds.some((o) => apart(s, o) <= Math.max(0.5, Math.min(s.length, o.length) * 0.34)); });
}
/** Is that the user? Two words that are not ours, or a stop word that is not ours. */
const isUser = (text, own) => (hasStop(text) && !hasStop(own)) || foreignWords(text, own).length >= 2;

/** @param {object} o { vad, write, own: () → what is being read, onUser: (frames) → the user speaks; the sound from its beginning on } */
function createCutIn({ vad, write, own, onUser }) {
  let ring = []; let frames = null; let spoke = 0; let quiet = 0; let looked = 0; let busy = false; let rest = new Float32Array(0); let life = 0;
  const all = () => { const l = frames; const x = new Float32Array(l.length * WINDOW); l.forEach((f, i) => x.set(f, i * WINDOW)); return x; };
  const clear = () => { frames = null; spoke = 0; quiet = 0; looked = 0; };
  async function look() {
    if (busy) return; busy = true; looked = spoke; const mine = life; const heard = frames; let text = '';
    try { text = String((await write(all())) || ''); } catch (_) { /* the next look may work */ }
    busy = false; if (mine !== life || frames !== heard || !text) return;
    if (isUser(text, own())) { const got = all(); const r = rest; reset(); onUser(got, r, text); }
  }
  function frame(f) {
    const on = vad.accept(f);
    if (!frames) { ring.push(f); if (ring.length > Math.ceil(ms(BEFORE) / WINDOW)) ring.shift(); if (!on) return; frames = ring; ring = []; spoke = 0; quiet = 0; looked = 0; } else frames.push(f);
    if (on) { spoke += WINDOW; quiet = 0; } else quiet += WINDOW;
    if (frames.length * WINDOW > ms(MOST)) frames.splice(0, Math.ceil(ms(1000) / WINDOW));
    if (!busy && spoke - looked >= ms(looked ? AGAIN : FIRST)) look(); else if (quiet > ms(500) && !busy) { if (spoke > looked && spoke >= ms(200)) look(); else clear(); }
  }
  function reset() { life++; ring = []; clear(); vad.reset(); rest = new Float32Array(0); }
  return {
    hear(samples) {
      let x = samples; if (rest.length) { x = new Float32Array(rest.length + samples.length); x.set(rest); x.set(samples, rest.length); }
      const mine = life; let i = 0; for (; i + WINDOW <= x.length && mine === life; i += WINDOW) frame(x.slice(i, i + WINDOW)); if (mine === life) rest = x.slice(i);
      return true;
    },
    reset,
  };
}
module.exports = { createCutIn, foreignWords, isUser };
