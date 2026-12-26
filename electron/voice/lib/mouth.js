'use strict';
/**
 * SwoopDive's own voice: ten natural ones, spoken on this computer. The words go to a process of their own sentence by
 * sentence, so the first one is heard while the others are still being made, and what is not needed any more is dropped.
 * Without the voices (they are downloaded when the user wants them), in a language they do not speak, or when they do
 * not answer, the computer's own voice reads instead.
 */
const VOICES = [ // in the order of the file; what they are like is what their maker says
  ['F5', 4, 'Female', 'Gentle', 'kind, soft'], ['F2', 1, 'Female', 'Bright', 'cheerful, lively'], ['F1', 0, 'Female', 'Calm', 'steady, a little deeper'], ['F3', 2, 'Female', 'Clear', 'like a presenter'], ['F4', 3, 'Female', 'Crisp', 'confident'],
  ['M5', 9, 'Male', 'Warm', 'soft, calm'], ['M1', 5, 'Male', 'Lively', 'upbeat'], ['M2', 6, 'Male', 'Deep', 'calm, serious'], ['M3', 7, 'Male', 'Polished', 'assured'], ['M4', 8, 'Male', 'Friendly', 'soft, youthful'],
].map(([id, sid, sex, name, about]) => ({ id, sid, sex, name, about }));
const SPEAKS = new Set(['en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi']);
/** How it talks: what the AI is told about its words, and how much quicker or slower they are said. */
const TONES = {
  natural: ['', 1], warm: ['warm and encouraging, like a good friend', 0.98], cheerful: ['cheerful and lively', 1.05],
  calm: ['calm and unhurried', 0.93], brief: ['businesslike and as short as possible, a few words are best', 1.03],
};
const MOST = 220; const LEAST = 24;
/** A text in pieces that can be said one after the other: whole sentences, the very short ones with the next, a very long one cut at a comma. */
function pieces(text) {
  const out = []; const t = String(text || '').replace(/\s*\n+\s*/g, '. ').replace(/([.!?…:;,])\.(?=\s)/g, '$1').replace(/\s+/g, ' ').trim();
  for (const s of t.match(/.+?(?:(?<!\d|\b(?:Mr|Mrs|Ms|Dr|Prof|St|No|Nr|vs|ca|bzw|z\.\s?B|d\.\s?h))[.!?…]+["”’»)\]]*(?=\s|$)|[。！？]+["”’」』)]*|$)\s*/gu) || []) { // “25. Januar” and “Dr. Kim” are no end
    let one = s.trim(); if (!one) continue; if (out.length && out[out.length - 1].length < LEAST) one = `${out.pop()} ${one}`;
    while (one.length > MOST) { const at = Math.max(one.lastIndexOf(', ', MOST), one.lastIndexOf('; ', MOST), one.lastIndexOf('、', MOST), one.lastIndexOf('，', MOST)); const cut = at > LEAST ? at + 1 : one.lastIndexOf(' ', MOST) > LEAST ? one.lastIndexOf(' ', MOST) : MOST; out.push(one.slice(0, cut).trim()); one = one.slice(cut).trim(); }
    if (one) out.push(one);
  }
  return out;
}

const joined = (x) => { const all = new Float32Array(x.made.reduce((k, a) => k + a.length, 0)); let i = 0; for (const a of x.made) { all.set(a, i); i += a.length; } return { rate: x.rate, samples: all }; };
/** @param {object} o { store, models, spawn: () → a process, emit(event) → the windows, idleMs?, waitMs? } */
function createMouth({ store, models, spawn, emit, idleMs = 5 * 60000, waitMs = 12000 }) {
  let engine = null; let n = 0; let from = 1; let idle = null; let late = null; const texts = new Map();
  const s = () => store.settings(); const own = (lang) => s().talkVoice !== 'system' && models.has('talk') && SPEAKS.has(lang);
  let stays = false; const quit = () => { clearTimeout(idle); const e = engine; engine = null; if (e) e.kill(); };
  const rest = () => { clearTimeout(idle); if (stays) return; idle = setTimeout(quit, idleMs); if (idle.unref) idle.unref(); };
  /** What the voices could not say, the computer's own voice says. */
  function giveUp() { clearTimeout(late); quit(); const left = [...texts.values()]; texts.clear(); from = n + 1; for (const x of left) if (x.made) x.done(null); else emit({ kind: 'speak', text: x.text, lang: x.lang }); }
  const watch = () => { clearTimeout(late); if (texts.size) { late = setTimeout(giveUp, waitMs); if (late.unref) late.unref(); } };
  function start() {
    if (engine) return; const mine = spawn(); engine = mine;
    mine.on('message', (m) => {
      if (engine !== mine || !m) return; if (m.kind === 'broken') { giveUp(); return; } if (m.kind !== 'sound' || m.id < from || !texts.has(m.id)) return;
      const x = texts.get(m.id); if (m.last) texts.delete(m.id); if (x.made) { x.made.push(m.samples); x.rate = m.rate; if (m.last) x.done(joined(x)); watch(); rest(); return; } emit({ kind: 'sound', samples: m.samples, rate: m.rate, last: !!m.last && !texts.size }); watch(); rest();
    });
    mine.on('exit', () => { if (engine === mine) { engine = null; giveUp(); } });
    mine.postMessage({ op: 'load', model: models.config('talk') });
  }
  return {
    /** Says it with one of the natural voices; false when the computer's own voice has to do it. */
    say({ text, lang }) {
      const list = own(lang) ? pieces(text) : []; if (!list.length) return false; const v = VOICES.find((x) => x.id === s().talkVoice) || VOICES[0];
      try { start(); } catch (_) { engine = null; return false; }
      const id = ++n; texts.set(id, { text, lang }); engine.postMessage({ op: 'say', id, pieces: list, lang, sid: v.sid, speed: 1.05 * s().talkSpeed * TONES[s().talkTone][1] }); watch(); rest(); return true;
    },
    /** The same voice as a piece of sound, to be played later or in a call: { rate, samples }, or null when this voice cannot say it. It speaks here also when the user has chosen the computer's own voice for the rest. */
    make({ text, lang }) {
      const list = models.has('talk') && SPEAKS.has(lang) ? pieces(text) : []; if (!list.length) return Promise.resolve(null); const v = VOICES.find((x) => x.id === s().talkVoice) || VOICES[0]; try { start(); } catch (_) { engine = null; return Promise.resolve(null); }
      return new Promise((done) => { const id = ++n; texts.set(id, { text, lang, made: [], done }); engine.postMessage({ op: 'say', id, pieces: list, lang, sid: v.sid, speed: 1.05 * s().talkSpeed * TONES[s().talkTone][1] }); watch(); rest(); });
    },
    has: () => models.has('talk'),
    /** For the time when it may have to speak at once, the voice stays loaded. */
    stay(on) { stays = !!on; if (on && models.has('talk')) { clearTimeout(idle); try { start(); } catch (_) { engine = null; } } else if (!on) rest(); },
    hush() { from = n + 1; for (const x of texts.values()) if (x.made) x.done(null); texts.clear(); clearTimeout(late); if (engine) engine.postMessage({ op: 'hush', from }); },
    /** So that the first word is quick: when an answer is likely soon. */
    warm() { if (own('en') && s().talks !== 'off') { try { start(); rest(); } catch (_) { engine = null; } } },
    quit, close() { clearTimeout(late); for (const x of texts.values()) if (x.made) x.done(null); texts.clear(); from = Infinity; quit(); },
  };
}
/** The computer has no voice for this language: the user is told, instead of waiting for a sound. */
const noVoice = (lang) => `This computer has no voice for ${new Intl.DisplayNames(['en'], { type: 'language' }).of(lang)}, so I only write it. Its system settings may offer one to add.`;
module.exports = { createMouth, noVoice, pieces, VOICES, TONES, SPEAKS };
