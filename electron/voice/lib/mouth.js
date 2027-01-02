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
const { SPEAKERS, LENT, prepared, manner } = require('./indian-voices');
/** The first part knows these by itself. */
const KNOWS = new Set(['en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi']);
/** Every language with a natural voice; those of the second part need that one, too. */
const SPEAKS = new Set([...KNOWS, ...Object.keys(LENT), ...Object.keys(SPEAKERS)]); const needsIndia = (lang) => !!SPEAKERS[lang];
/** How it talks: what the AI is told about its words, and how much quicker or slower they are said. */
const TONES = {
  natural: ['', 1], warm: ['warm and encouraging, like a good friend', 0.98], cheerful: ['cheerful and lively', 1.05],
  calm: ['calm and unhurried', 0.93], brief: ['businesslike and as short as possible, a few words are best', 1.03],
};
const MOST = 220; const LEAST = 24;
/** A text in pieces that can be said one after the other: whole sentences, the very short ones with the next, a very long one cut at a comma. */
function pieces(text, soon = false) { // `soon`: somebody waits on the phone, so the first piece is short, and is heard sooner
  const out = []; const t = String(text || '').replace(/\s*\n+\s*/g, '. ').replace(/([.!?…:;,।॥۔؟])\.(?=\s)/g, '$1').replace(/\s+/g, ' ').trim();
  for (const s of t.match(/.+?(?:(?<!\d|\b(?:Mr|Mrs|Ms|Dr|Prof|St|No|Nr|vs|ca|bzw|z\.\s?B|d\.\s?h))[.!?…]+["”’»)\]]*(?=\s|$)|[。！？]+["”’」』)]*|[।॥۔؟]+["”’)]*(?=\s|$)|$)\s*/gu) || []) { // “25. Januar” and “Dr. Kim” are no end
    let one = s.trim(); if (!one) continue; if (out.length && out[out.length - 1].length < (soon && out.length === 1 ? 6 : LEAST)) one = `${out.pop()} ${one}`;
    while (one.length > MOST) { const at = Math.max(one.lastIndexOf(', ', MOST), one.lastIndexOf('; ', MOST), one.lastIndexOf('、', MOST), one.lastIndexOf('，', MOST)); const cut = at > LEAST ? at + 1 : one.lastIndexOf(' ', MOST) > LEAST ? one.lastIndexOf(' ', MOST) : MOST; out.push(one.slice(0, cut).trim()); one = one.slice(cut).trim(); }
    if (one) out.push(one);
  }
  if (soon && out.length && out[0].length > 70) { const at = /^.{18,70}?[,;:،、，](?=\s|$)/u.exec(out[0]); if (at) out.splice(0, 1, at[0], out[0].slice(at[0].length).trim()); }
  return out;
}

const joined = (x) => { const all = new Float32Array(x.made.reduce((k, a) => k + a.length, 0)); let i = 0; for (const a of x.made) { all.set(a, i); i += a.length; } return { rate: x.rate, samples: all }; };
/** @param {object} o { store, models, spawn: () → a process, emit(event) → the windows, idleMs?, waitMs? } */
function createMouth({ store, models, spawn, emit, idleMs = 5 * 60000, waitMs = 12000 }) {
  const engines = new Map(); let n = 0; let from = 1; let idle = null; let late = null; const texts = new Map();
  const s = () => store.settings(); const own = (lang) => (s().talkVoice === 'system' ? null : way(lang));
  /** Which part speaks a language, and how; null when none that is here does. */
  function way(lang) {
    if (KNOWS.has(lang) || LENT[lang]) return models.has('talk') ? { part: 'talk', lang: LENT[lang] || lang, text: LENT[lang] ? (t) => prepared(t, lang) : (t) => t } : null; if (!SPEAKERS[lang] || !models.has('india')) return null;
    return { part: 'india', lang, text: (t) => prepared(t, lang), sid: SPEAKERS[lang][voice().sex === 'Male' ? 1 : 0], get style() { return manner(this.sid); } };
  }
  const voice = () => VOICES.find((x) => x.id === s().talkVoice) || VOICES[0]; const parts = (w, text) => pieces(text).map(w.text).filter((p) => /[\p{L}\p{N}]/u.test(p)); const order = (w, id, list) => ({ op: 'say', id, pieces: list, lang: w.lang, sid: w.sid === undefined ? voice().sid : w.sid, ...(w.style ? { style: w.style } : {}), speed: (w.part === 'talk' ? 1.05 : 1) * s().talkSpeed * TONES[s().talkTone][1] });
  let stays = false; const quit = () => { clearTimeout(idle); const all = [...engines.values()]; engines.clear(); for (const e of all) e.kill(); };
  const rest = () => { clearTimeout(idle); if (stays) return; idle = setTimeout(quit, idleMs); if (idle.unref) idle.unref(); };
  /** What the voices could not say, the computer's own voice says. */
  function giveUp() { clearTimeout(late); quit(); const left = [...texts.values()]; texts.clear(); from = n + 1; for (const x of left) if (x.made) x.done(null); else emit({ kind: 'speak', text: x.text, lang: x.lang }); }
  const watch = () => { clearTimeout(late); if (texts.size) { late = setTimeout(giveUp, waitMs); if (late.unref) late.unref(); } };
  function start(part) {
    if (engines.has(part)) return engines.get(part); const mine = spawn(); engines.set(part, mine);
    mine.on('message', (m) => {
      if (engines.get(part) !== mine || !m) return; if (m.kind === 'broken') { giveUp(); return; } if (m.kind !== 'sound' || m.id < from || !texts.has(m.id)) return;
      const x = texts.get(m.id); if (m.last) texts.delete(m.id); if (x.made) { x.made.push(m.samples); x.rate = m.rate; if (m.last) x.done(joined(x)); watch(); rest(); return; } { const loud = store.settings().talkLoud || 100; emit({ kind: 'sound', samples: m.samples, rate: m.rate, last: !!m.last && !texts.size, ...(loud < 100 ? { loud: loud / 100 } : {}) }); } watch(); rest();
    });
    mine.on('exit', () => { if (engines.get(part) === mine) { engines.delete(part); giveUp(); } });
    mine.postMessage({ op: 'load', model: models.config(part) }); return mine;
  }
  return {
    /** Says it with one of the natural voices; false when the computer's own voice has to do it. */
    say({ text, lang }) {
      const w = own(lang); const list = w ? parts(w, text) : []; if (!list.length) return false; let e; try { e = start(w.part); } catch (_) { engines.delete(w.part); return false; }
      const id = ++n; texts.set(id, { text, lang }); e.postMessage(order(w, id, list)); watch(); rest(); return true;
    },
    /** The same voice as a piece of sound, to be played later or in a call: { rate, samples }, or null when this voice cannot say it. It speaks here also when the user has chosen the computer's own voice for the rest. */
    make({ text, lang }) {
      const w = way(lang); const list = w ? parts(w, text) : []; if (!list.length) return Promise.resolve(null); let e; try { e = start(w.part); } catch (_) { engines.delete(w.part); return Promise.resolve(null); }
      return new Promise((done) => { const id = ++n; texts.set(id, { text, lang, made: [], done }); e.postMessage(order(w, id, list)); watch(); rest(); });
    },
    has: () => models.has('talk'), can: (lang) => !!way(lang),
    /** For the time when it may have to speak at once, the voice stays loaded. */
    stay(on) { stays = !!on; const w = way(s().answerLanguage || 'en'); if (on && w) { clearTimeout(idle); try { start(w.part); } catch (_) { engines.delete(w.part); } } else if (!on) rest(); },
    hush() { from = n + 1; for (const x of texts.values()) if (x.made) x.done(null); texts.clear(); clearTimeout(late); for (const e of engines.values()) e.postMessage({ op: 'hush', from }); },
    /** So that the first word is quick: when an answer is likely soon. */
    warm(lang) { const w = own(lang || s().answerLanguage || 'en'); if (w && s().talks !== 'off') { try { start(w.part); rest(); } catch (_) { engines.delete(w.part); } } },
    quit, close() { clearTimeout(late); for (const x of texts.values()) if (x.made) x.done(null); texts.clear(); from = Infinity; quit(); },
  };
}
/** The computer has no voice for this language: the user is told, instead of waiting for a sound. */
const noVoice = (lang) => `This computer has no voice for ${new Intl.DisplayNames(['en'], { type: 'language' }).of(lang)}, so I only write it. ${SPEAKS.has(lang) ? 'Say “download the natural voices”, and I can speak it.' : 'Its system settings may offer one to add.'}`;
module.exports = { createMouth, noVoice, pieces, VOICES, TONES, SPEAKS, needsIndia };
