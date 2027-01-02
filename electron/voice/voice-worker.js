'use strict';
/**
 * The speech engine in a process of its own (Electron's utilityProcess): the app never waits for it, and its memory is
 * given back when it ends. Samples come in, text goes out; nothing is written to disk and nothing goes to a network.
 * One microphone, three ways to listen, one at a time: writing down what is said (writer.js), waiting for the name
 * (SwoopDive's lib/ears.js), and noticing that the user speaks while an answer is read aloud (cut-in.js).
 */
const { createEars, RATE } = require('./lib/ears'); const { strange, orEnglish } = require('./lib/accent');
const { createWriter, CUTS } = require('./writer');
const { createCutIn } = require('./cut-in');
const { loadEngine } = require('./engine');
const { circles, outOf, labelled } = require('./circles');
const { forThis } = require('./unsigned');
const PAUSE = 2000; // ms of silence that end what is said after the user cut in: people think while they talk to an AI (an order behind the name waits as long, see lib/ears.js)
const port = process.parentPort; const say = (m) => port.postMessage(m); const line = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 200);
const LANG = { en: 'English', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', bn: 'Bengali', zh: 'Chinese', ja: 'Japanese', ko: 'Korean', sv: 'Swedish', da: 'Danish', fi: 'Finnish', cs: 'Czech', el: 'Greek', ro: 'Romanian', hu: 'Hungarian', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai', fa: 'Persian' };
let engine = null; let write = null; let vad = null; let ears = null; let cutIn = null; let writer = null; let cuts = CUTS.quick; let language = ''; let own = null;
let waiting = []; let early = 0; let writing = 0; let long = 0; let failed = 0; let took = 0;

/** Hears the name by its sound; loaded only when the app has the small part for it. */
let spotter = null; let spotted = '';
function hearName({ dir, name, tmp }) { if (spotted === (dir ? name : '')) return; spotted = ''; spotter = null; if (!dir) return; spotter = require('./lib/spotter').createSpotter({ engine, dir, name, tmp }); spotted = name; }

let accents = false; let home = ''; // the language the user chose for what they say
async function load({ dir, model, precise, vad: file, platform, lang, cut }) {
  const t0 = Date.now(); engine = loadEngine(dir); language = precise ? LANG[lang] || '' : ''; accents = !!precise; home = lang || ''; cuts = CUTS[cut] || CUTS.quick;
  const numThreads = Math.max(1, Math.min(4, Math.floor(require('os').cpus().length / 2)));
  forThis(model); // older processors: the numbers of the Precise model are written another way, once
  const recogniser = await engine.OfflineRecognizer.createAsync({ featConfig: { sampleRate: RATE, featureDim: 80 }, modelConfig: { ...model, numThreads, provider: 'cpu', debug: 0 }, decodingMethod: 'greedy_search' });
  vad = () => { const v = new engine.Vad({ sileroVad: { model: file, threshold: 0.5, minSilenceDuration: 0.1, minSpeechDuration: 0.06, windowSize: 512, maxSpeechDuration: 3600 }, sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0 }, 5); return { accept: (s) => { v.acceptWaveform(s); while (!v.isEmpty()) v.pop(); return v.isDetected(); }, reset: () => v.reset() }; };
  let chain = Promise.resolve(); // one sentence at a time, whoever asks
  const once = async (samples, l) => { const s = recogniser.createStream(); if (l) s.setOption('language', l); s.acceptWaveform({ sampleRate: RATE, samples }); const { text } = await recogniser.decodeAsync(s); const says = labelled(text); return !says ? text : says.text || l || says.name === 'None' ? says.text : once(samples, says.name); }; // only the name of a language and no sentence: it is heard once more as that one
  // It wrote in circles: the same sound comes once more a little later and softer, then without the language, and what is only a circle is nothing that anybody has said.
  const read = async (samples, l) => { const t = await once(samples, l); if (!circles(t)) return t; const x = new Float32Array(samples.length + 2400); samples.forEach((v, i) => { x[i + 2400] = v * 0.8; }); const again = await once(x, l); return outOf([t, again, ...(circles(again) && l ? [await once(x, '')] : [])]); };
  // English with a strong accent is taken for the language of the accent: then it is read once more as English (lib/accent.js).
  const one = async (samples, lang1) => { writing = Date.now(); long = Math.round((samples.length * 1000) / RATE); try { const l = lang1 === undefined ? language : lang1; let text = await read(samples, l); if (accents && !l && strange(text, home)) text = orEnglish(text, await read(samples, 'English').catch(() => '')); failed = 0; return text; } catch (e) { failed++; throw e; } finally { writing = 0; } };
  write = (samples, lang1) => { const p = chain.then(() => one(samples, lang1)); chain = p.catch(() => {}); return p; };
  ears = createEars({ platform, emit: say, spot: () => spotter, vad: vad(), write });
  cutIn = createCutIn({ vad: vad(), write, own: () => own || '', onUser: (frames, rest, text) => { own = null; ears.speaking(null); say({ kind: 'cut', text }); begin({ id: 'cut', endAfter: PAUSE }); writer.hear(frames); if (rest.length) writer.hear(rest); } });
  say({ kind: 'ready', ms: Date.now() - t0 }); const all = waiting; waiting = []; early = 0; all.forEach(on);
}
/** Writes down what is said from now on; the words are told while they are spoken. */
function begin({ id, endAfter = 0 }) { if (writer) writer.drop(); const mine = writer = createWriter({ vad: vad(), write, cuts, endAfter, emit: (m) => { if (m.kind === 'final' && writer === mine) writer = null; say({ ...m, id: m.kind === 'error' ? undefined : mine.id }); } }); mine.id = id; }

const ops = {
  write: begin,
  /** The writer that was opened when the user cut in belongs to this turn from now on. */
  adopt: ({ id }) => { if (writer) writer.id = id; },
  finish: ({ id }) => { if (writer && writer.id === id) writer.finish(); else say({ kind: 'final', id, text: '', why: 'nothing' }); },
  drop: ({ id }) => { if (writer && (!id || writer.id === id)) { writer.drop(); writer = null; } },
  once: ({ id, samples, lang }) => write(samples, lang === undefined ? undefined : LANG[lang] || '').then((text) => say({ kind: 'once', id, text: String(text || '').trim() }), (e) => say({ kind: 'once', id, text: '', error: line(e) })),
  wake: ({ on }) => ears.wake(on), name: ({ name, spelled }) => ears.name(name, spelled || []), cancel: () => ears.cancel(),
  speaking: ({ text }) => { const was = own; own = text == null ? null : String(text); ears.speaking(own); if (own == null || was == null) cutIn.reset(); },
  spot: (m) => { try { hearName(m); } catch (e) { say({ kind: 'error', text: `The part that hears the name does not start: ${line(e)}` }); } },
  language: ({ precise, lang }) => { language = precise ? LANG[lang] || '' : ''; accents = !!precise; home = lang || ''; },
};
function on(m) {
  if (m instanceof Float32Array) { const heard = writer ? writer.hear(m) : own != null ? cutIn.hear(m) : ears.hear(m); if (heard !== false) took += m.length; else if (!writer) took += m.length; return; }
  if (Object.prototype.hasOwnProperty.call(ops, m.op)) ops[m.op](m);
}
port.on('message', ({ data: m }) => {
  if (m && m.op === 'load') { load(m).catch((e) => say({ kind: 'broken', text: line(e) })); return; }
  if (m && m.op === 'alive') { say({ kind: 'alive', busy: writing ? Date.now() - writing : 0, long: writing ? long : 0, failed, sent: m.sent, took }); return; }
  if (!ears) { if (m instanceof Float32Array) { early += m.length; if (early > 60 * RATE) return; } waiting.push(m); return; } // what is said while the model still loads is kept, a minute of it at most
  try { on(m); } catch (e) { say({ kind: 'error', text: line(e) }); }
});
