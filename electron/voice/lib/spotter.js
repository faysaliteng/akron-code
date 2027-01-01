'use strict';
/**
 * Hears the user's own name for the app ("Hey Diva") by its sound. The speech models that write down whole sentences spell a
 * short name in ever new ways ("Hey Deeba", "Hey, they were"), so its text alone is a poor thing to wake up by. This small model
 * listens for one thing only, the row of sounds that the greeting and the name are made of, and says when the name was over:
 * what comes after that is the command.
 */
const fs = require('fs');
const path = require('path');
const RATE = 16000;

const VOWELS = { IY: ['IY1', 'IY0', 'IH1', 'EY1'], IH: ['IH1', 'IY1', 'IH0', 'EH1'], EH: ['EH1', 'EY1', 'AE1', 'IH1'], EY: ['EY1', 'EH1', 'IY1', 'AY1'], AE: ['AE1', 'AA1', 'EH1', 'AH1'], AA: ['AA1', 'AH1', 'AE1', 'AO1'], AH: ['AH1', 'AA1', 'AH0', 'AE1'], AO: ['AO1', 'AA1', 'OW1', 'AH1'], OW: ['OW1', 'AO1', 'UW1', 'AA1'], UH: ['UH1', 'UW1', 'AH1', 'OW1'], UW: ['UW1', 'UW0', 'UH1', 'OW1'], ER: ['ER1', 'ER0', 'AH1', 'EH1'], AY: ['AY1', 'EY1', 'IY1', 'AA1'], AW: ['AW1', 'AO1', 'AA1', 'OW1'], OY: ['OY1', 'AO1', 'AY1', 'OW1'] };
/** At the end of a name a vowel is short: "Diva" ends the way "sofa" does, "Minu" the way "you" does. */
const LAST = { AH: ['AH0', 'AA1', 'ER0', 'AE1', 'AH1', 'AA0'], AA: ['AH0', 'AA1', 'AA0', 'ER0', 'AE1'], AE: ['AH0', 'AA1', 'AE1', 'ER0'], IY: ['IY0', 'IY1', 'IH0', 'EY1'], IH: ['IY0', 'IY1', 'IH0', 'EY1'], UW: ['UW0', 'UW1', 'OW0', 'UH0'], OW: ['OW0', 'OW1', 'UW0', 'AO1'], EY: ['EY1', 'EY0', 'IY0', 'EH0'], EH: ['EY1', 'EH0', 'IY0', 'AH0'], ER: ['ER0', 'AH0', 'ER1', 'AA1'] };
/** One consonant for another, the way accents do it: a Bengali or Indian K has no breath after it and is heard as G ("Kiri" as "Gary"), and their R touches like a D. */
const OTHER = { K: ['G'], P: ['B'], T: ['D'], R: ['D', 'L'], V: ['W', 'B'], W: ['V'], TH: ['T'], DH: ['D'], ZH: ['JH'], Z: ['S'], NG: ['N'] };
/** How a name is said that is in no dictionary: longest match first. A vowel alone may be read in two ways. */
const LETTERS = [['sch', ['SH']], ['tch', ['CH']], ['eau', ['OW1']], ['ch', ['CH']], ['sh', ['SH']], ['th', ['TH']], ['ph', ['F']], ['gh', ['G']], ['kh', ['K']], ['bh', ['B']], ['dh', ['D']], ['ck', ['K']], ['qu', ['K', 'W']], ['wh', ['W']], ['ng', ['NG']], ['ee', ['IY1']], ['ea', ['IY1']], ['ie', ['IY1']], ['ii', ['IY1']], ['oo', ['UW1']], ['ou', ['UW1']], ['uu', ['UW1']], ['ue', ['UW1']], ['ew', ['UW1']], ['ai', ['EY1']], ['ay', ['EY1']], ['ei', ['EY1']], ['ey', ['EY1']], ['aa', ['AA1']], ['au', ['AO1']], ['aw', ['AO1']], ['oa', ['OW1']], ['ow', ['OW1']], ['oe', ['OW1']], ['oi', ['OY1']], ['oy', ['OY1']],
  ['a', ['AA1']], ['e', ['EH1']], ['i', ['IY1']], ['o', ['OW1']], ['u', ['UW1']], ['b', ['B']], ['c', ['K']], ['d', ['D']], ['f', ['F']], ['g', ['G']], ['h', ['HH']], ['j', ['JH']], ['k', ['K']], ['l', ['L']], ['m', ['M']], ['n', ['N']], ['p', ['P']], ['q', ['K']], ['r', ['R']], ['s', ['S']], ['t', ['T']], ['v', ['V']], ['w', ['W']], ['x', ['K', 'S']], ['z', ['Z']]];
const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/æ/g, 'e').replace(/ł/g, 'l').replace(/đ/g, 'd').replace(/ı/g, 'i');
const isVowel = (p) => /\d$/.test(p);

/** The sounds of a word that is in no dictionary, or null when it is not written in Latin letters. */
function bySpelling(word) {
  const w = plain(word).replace(/['’.-]/g, ''); if (!w || !/^[a-z]+$/.test(w)) return null; const out = [];
  for (let i = 0; i < w.length;) {
    const at = w.slice(i); if (i && at[0] === w[i - 1] && !/[aeiou]/.test(at[0])) { i++; continue; } // a double letter is one sound
    if (at === 'e' && i > 2 && !isVowel(out[out.length - 1])) break; // "Jane"
    if (at[0] === 'y') { const start = !i || /[aeiou]/.test(w[i - 1]); if (start && at.length > 1 && /[aeiou]/.test(at[1])) out.push('Y'); else out.push('IY1'); i++; continue; }
    if (at[0] === 'c' && /[eiy]/.test(at[1] || '')) { out.push('S'); i++; continue; }
    const [letters, sounds] = LETTERS.find(([l]) => at.startsWith(l)); out.push(...sounds); i += letters.length;
  }
  return out.length ? out : null;
}

/** Sounds of the words that the model's own dictionary knows. Read once, only the lines that are asked for. */
function dictionary(file) {
  let all = null;
  return (word) => { if (all == null) { try { all = `\n${fs.readFileSync(file, 'utf8')}`; } catch (_) { all = ''; } } const w = `\n${plain(word).toUpperCase()} `; const at = all.indexOf(w); if (at < 0) return null; const end = all.indexOf('\n', at + 1); return all.slice(at + w.length, end < 0 ? undefined : end).trim().split(/\s+/); };
}

/** The ways the name may sound: as the dictionary has it and as it is written, each with other vowels in their place, the likeliest first. */
function sounds(name, look = () => null) {
  const words = String(name || '').trim().split(/[\s-]+/).filter(Boolean); const bases = []; const add = (l) => { if (l && !bases.some((b) => b.join(' ') === l.join(' '))) bases.push(l); };
  const known = words.map((w) => look(w)); const written = words.map(bySpelling);
  if (known.every(Boolean)) add(known.flat()); if (written.every(Boolean)) add(written.flat()); if (words.every((_, i) => known[i] || written[i])) add(words.flatMap((_, i) => known[i] || written[i]));
  const all = new Map(); const put = (l, far) => { const k = l.join(' '); if (!all.has(k) || all.get(k) > far) all.set(k, far); };
  bases.forEach((base, b) => {
    let rows = [[[], b * 0.5]];
    base.forEach((p, i) => { const kind = p.replace(/\d$/, ''); const list = !isVowel(p) ? [p] : [...new Set([p, ...((i === base.length - 1 && LAST[kind]) || VOWELS[kind] || [])])]; rows = rows.flatMap(([l, far]) => list.map((x, n) => [[...l, x], far + n])).sort((a, c) => a[1] - c[1]).slice(0, 60); });
    for (const [l, far] of rows) put(l, far);
    base.forEach((p, i) => (OTHER[p] || []).forEach((x) => put([...base.slice(0, i), x, ...base.slice(i + 1)], 2)));
  });
  return [...all].sort((a, b) => a[1] - b[1]).slice(0, 60).map(([k]) => k);
}
const GREET = ['HH EY1', 'HH AY1', 'EY1'];
/** The lines the model is given: greeting and name. Null when the name cannot be put into sounds, or is too short to be told from talk. */
function lines(name, look, tokens = null) {
  const list = sounds(name, look).filter((l) => l.split(' ').length > 2 && (!tokens || l.split(' ').every((p) => tokens.has(p)))); if (!list.length) return null;
  return list.flatMap((l, i) => GREET.slice(0, i < 30 ? 3 : 1).map((g) => `${g} ${l} @name`));
}

const AHEAD = Math.round(0.48 * RATE); // of silence, for the part of a word that the model has not looked at yet
const LEAD = Math.round(0.3 * RATE); // and before it: a word at the very beginning may be missed, and with silence there another voice is; so at a pause (`sure`) both are looked at; in the middle of talk one is enough, twice as many looks would find twice as many stops that nobody said
/** One listener for the sounds in `list`. */
function listener({ engine, dir, tmp, list, what }) {
  const file = (f) => path.join(dir, f); const words = path.join(tmp, `${what}-${process.pid}.txt`); fs.writeFileSync(words, `${list.join('\n')}\n`, { mode: 0o600 });
  try { return new engine.KeywordSpotter({ featConfig: { sampleRate: RATE, featureDim: 80 }, modelConfig: { transducer: { encoder: file('encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx'), decoder: file('decoder-epoch-13-avg-2-chunk-16-left-64.onnx'), joiner: file('joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx') }, tokens: file('tokens.txt'), numThreads: 1, provider: 'cpu', debug: 0 }, maxActivePaths: 12, numTrailingBlanks: 1, keywordsScore: 1.5, keywordsThreshold: 0.1, keywordsFile: words }); } finally { fs.rmSync(words, { force: true }); }
}
/** "Stop" the way the world says it: "istop" in Madrid and Rio, "shtop" in Berlin, "stob" in Cairo. */
const STOPS = ['AA1', 'AO1', 'AH1', 'OW1', 'AA0', 'AH0'].flatMap((v) => [...['S T', 'IH0 S T', 'EH1 S T', 'SH T', 'S D', 'Z T'].flatMap((a) => ['P', 'B'].map((e) => `${a} ${v} ${e}`)), `S T ${v} T`]);
/**
 * Hears "stop" by its sound, in the moment the word is over: the hands rest while the speech model is still writing it down.
 * @param {object} o { engine, dir, tmp } as below
 * @returns {{ is(samples): boolean }}
 */
function createStopper({ engine, dir, tmp }) {
  const spotter = listener({ engine, dir, tmp, list: STOPS.map((l) => `${l} @stop`), what: 'stop' });
  const once = (samples, lead) => { const s = spotter.createStream(); for (const x of [...(lead ? [new Float32Array(LEAD)] : []), samples, new Float32Array(AHEAD)]) s.acceptWaveform({ sampleRate: RATE, samples: x }); while (spotter.isReady(s)) { spotter.decode(s); if (spotter.getResult(s).keyword) return true; } return false; };
  return { is: (samples, sure = true) => once(samples, false) || (sure && once(samples, true)) };
}

/**
 * @param {object} o { engine: sherpa-onnx-node, dir: the model's files, name, tmp: a folder for the list of sounds }
 * @returns {{ hear(samples): { begin: number, end: number }|null, reset() } | null} hear() tells how many samples ago the greeting began and the name was over
 */
function createSpotter({ engine, dir, name, tmp }) {
  const file = (f) => path.join(dir, f); const tokens = new Set(fs.readFileSync(file('tokens.txt'), 'utf8').split('\n').map((l) => l.split(' ')[0]).filter(Boolean));
  const list = lines(name, dictionary(file('en.phone')), tokens); if (!list) return null;
  const spotter = listener({ engine, dir, tmp, list, what: 'name' });
  let stream = null; let given = 0; let past = []; let kept = 0; const KEEP = 2.5 * RATE;
  const reset = () => { stream = null; given = 0; past = []; kept = 0; };
  /** What the model tells of the time is right only for a stream that has just begun: after seconds of talk it counts from somewhere in the middle. So the last moments are heard once more from their beginning. */
  const when = (r) => { const t = r.timestamps || []; return t.length ? [t[0], t[t.length - 1]] : null; };
  function again(list) { const s = spotter.createStream(true); /* beside the one that runs on: in the app there is one of each, and a new one takes the place of the old */ let n = 0; for (const x of list) { s.acceptWaveform({ sampleRate: RATE, samples: x }); n += x.length; while (spotter.isReady(s)) { spotter.decode(s); const r = spotter.getResult(s); if (r.keyword) return { at: when(r), n }; } } return null; }
  return {
    reset,
    /** They have just fallen silent: was that the name? The model looks a third of a second ahead, so the silence that is still to come is put behind what was said, and nobody has to wait for it. */
    now() {
      if (!stream) return null; const r = again([...past, new Float32Array(AHEAD)]); if (!r) return null;
      const end = r.at ? Math.max(0, kept - Math.round(r.at[1] * RATE)) : Math.round(0.1 * RATE); const begin = end + Math.round((r.at ? r.at[1] - r.at[0] : 0.6) * RATE); reset(); return { begin, end };
    },
    hear(samples) {
      if (!stream) { stream = spotter.createStream(); given = 0; }
      stream.acceptWaveform({ sampleRate: RATE, samples }); given += samples.length; past.push(samples); kept += samples.length; while (kept - past[0].length > KEEP) kept -= past.shift().length; let call = null;
      while (spotter.isReady(stream)) {
        spotter.decode(stream); const r = spotter.getResult(stream); if (!r.keyword) continue;
        const long = given > kept; const first = when(r); const second = long ? again(past) : null; const t = long ? second && second.at : first; const end = t ? kept - Math.round(t[1] * RATE) : Math.round(0.4 * RATE); const over = t || first; call = { begin: Math.max(0, end) + Math.round((over ? over[1] - over[0] : 0.6) * RATE), end: Math.max(0, end) }; reset(); break; // the next call begins from nothing
      }
      return call;
    },
  };
}
module.exports = { createSpotter, createStopper, STOPS, sounds, lines, bySpelling, dictionary };
