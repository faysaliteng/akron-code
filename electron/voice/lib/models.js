'use strict';
/**
 * The speech models: not part of the app, downloaded once when the user asks for it, from the release page of the
 * engine's own project or, where that page replaces its files, from SwoopDive's own. Address, size and SHA-256 stand here; a file that differs is thrown away unread.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads'); const { sizes } = require('../../../swoopdive/src/first-file');

const CHANGED = 'The download is not the expected file: its maker may have changed it. Try the other speech model, or a newer Akron Code.';
const HOST = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/';
const OWN = 'https://github.com/faysaliteng/swoopdive/releases/download/speech-models-1/'; // a copy that stays the same, with its makers and licence beside it
const EU = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'uk', 'bg', 'cs', 'da', 'el', 'et', 'fi', 'hr', 'hu', 'lt', 'lv', 'mt', 'ro', 'sk', 'sl', 'sv'];
const under = (top, files) => Object.fromEntries(Object.entries(files).map(([f, n]) => [`${top}/${f}`, n]));
const MODELS = {
  quick: {
    name: 'Quick', about: '25 European languages. The fastest answer.', languages: EU, credit: 'Parakeet TDT 0.6B v3 by NVIDIA, Redux by Moondream, CC BY 4.0',
    host: OWN, file: 'swoopdive-quick-1.tar.bz2', bytes: 327169107, sha256: '68b3cf607f375dd938957c18c390a294cd468d520bf986c6dc8f81e15d29f81a', // the project's page replaced its file on 24 and again on 25 December 2026, the second time in other parts
    files: under('swoopdive-quick-1', { 'encoder.int8.onnx': 652282360, 'decoder.int8.onnx': 11845274, 'joiner.int8.onnx': 6355277, 'tokens.txt': 93939 }),
    config: (d) => ({ transducer: { encoder: path.join(d, 'encoder.int8.onnx'), decoder: path.join(d, 'decoder.int8.onnx'), joiner: path.join(d, 'joiner.int8.onnx') }, tokens: path.join(d, 'tokens.txt'), modelType: 'nemo_transducer' }),
  },
  precise: {
    name: 'Precise', about: '49 languages, also Arabic, Bengali, Chinese, Hindi, Japanese, Korean and Turkish. Better with single words.', languages: [...EU, 'ar', 'bn', 'hi', 'ja', 'ko', 'tr', 'zh', 'af', 'bs', 'ca', 'ceb', 'eu', 'fa', 'fil', 'id', 'is', 'mk', 'ms', 'nb', 'sq', 'sr', 'th', 'vi', 'yue'], credit: 'Rumble-2-Flash by Reson8, Apache 2.0',
    file: 'sherpa-onnx-rumble-2-flash-int8-2026-12-04.tar.bz2', bytes: 559668201, sha256: 'c79f486d5a042af4c1ab7b53e481422fa7692a02a5f3bc8985e2c984439d1c41',
    files: under('sherpa-onnx-rumble-2-flash-int8-2026-12-04', { LICENSE: 11358, 'conv_frontend.onnx': 44147300, 'encoder.int8.onnx': 177181270, 'decoder.int8.onnx': 426401381, 'tokenizer/added_tokens.json': 1639, 'tokenizer/config.json': 2710, 'tokenizer/generation_config.json': 162, 'tokenizer/merges.txt': 1075910, 'tokenizer/special_tokens_map.json': 4264, 'tokenizer/tokenizer.json': 7422837, 'tokenizer/tokenizer_config.json': 13640, 'tokenizer/vocab.json': 1961918 }),
    config: (d, hotwords) => ({ qwen3Asr: { convFrontend: path.join(d, 'conv_frontend.onnx'), encoder: path.join(d, 'encoder.int8.onnx'), decoder: path.join(d, 'decoder.int8.onnx'), tokenizer: path.join(d, 'tokenizer'), hotwords }, tokens: '' }),
  },
  world: {
    name: 'Worldwide', about: 'More than 1,600 languages, also Gujarati, Hebrew, Kannada, Marathi, Nepali, Punjabi, Swahili, Tamil, Telugu, Urdu and Yoruba. Writes without commas and full stops, and needs about 2.5 GB of memory while it listens.', languages: null, credit: 'Omnilingual ASR 1B by Meta, Apache 2.0',
    file: 'sherpa-onnx-omnilingual-asr-1600-languages-1B-ctc-v2-int8-2026-02-05.tar.bz2', bytes: 787296506, sha256: 'f4deae6e6cbf4ca785b89eaa3836156581208bf977ea2e6d7ae84d7efcfc3a40',
    files: under('sherpa-onnx-omnilingual-asr-1600-languages-1B-ctc-v2-int8-2026-02-05', { LICENSE: 581, 'model.int8.onnx': 1032239439, 'tokens.txt': 90630 }),
    config: (d) => ({ omnilingual: { model: path.join(d, 'model.int8.onnx') }, tokens: path.join(d, 'tokens.txt') }),
  },
};
/** Hears whether someone speaks (Silero VAD, MIT). Comes with every model. */
const VAD = { file: 'silero_vad.int8.onnx', bytes: 212860, sha256: 'c36d490aff5ab924ca6c7aeec4d8f6bd3d22db6fa17611b9c5b17eae58ac3a20' };
/** Tells voices apart, for "Answer only to my voice": downloaded when the user turns that on. CAM++ by the 3D-Speaker project, Apache 2.0. */
const WHO = { file: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx', bytes: 28281165, sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b', host: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/', credit: 'Telling voices apart: CAM++ by 3D-Speaker, Apache 2.0' };
/** Hears the user's own name for the app by its sound: downloaded when they give it one. Zipformer keyword spotter by the k2-fsa project. */
const SPOT = {
  name: 'Own name', credit: 'Hearing the name you call: keyword spotter by the k2-fsa project, Apache 2.0.', host: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/',
  file: 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.tar.bz2', bytes: 32885699, sha256: '68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6',
  files: under('sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20', { 'encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx': 4599656, 'decoder-epoch-13-avg-2-chunk-16-left-64.onnx': 759829, 'joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx': 86629, 'tokens.txt': 1928, 'en.phone': 3330061 }),
};
/** SwoopDive's own voice: ten natural ones in 31 languages, downloaded when the user wants them. Their licence has rules for the use, so the window shows it before the download. */
const TALK = {
  name: 'Natural voices', credit: 'Natural voices: Supertonic 3 by Supertone, Open RAIL-M', host: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/', alone: true, licence: 'https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE',
  file: 'sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2', bytes: 128774318, sha256: '82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427',
  files: under('sherpa-onnx-supertonic-3-tts-int8-2026-05-11', { 'duration_predictor.int8.onnx': 3700147, 'text_encoder.int8.onnx': 36416150, 'vector_estimator.int8.onnx': 78400833, 'vocoder.int8.onnx': 25991073, 'tts.json': 8253, 'unicode_indexer.bin': 262144, 'voice.bin': 517168 }),
  config: (d) => ({ supertonic: { durationPredictor: path.join(d, 'duration_predictor.int8.onnx'), textEncoder: path.join(d, 'text_encoder.int8.onnx'), vectorEstimator: path.join(d, 'vector_estimator.int8.onnx'), vocoder: path.join(d, 'vocoder.int8.onnx'), ttsJson: path.join(d, 'tts.json'), unicodeIndexer: path.join(d, 'unicode_indexer.bin'), voiceStyle: path.join(d, 'voice.bin') } }),
};
/** Natural voices for more languages of India and its neighbours: letters in, sound out, no other program behind it. Put together from the makers' model, unchanged, with their name and licence beside it. */
const INDIA = {
  name: 'Indian voices', credit: 'Indian voices: vits_rasa_13 by AI4Bharat, IIT Madras (Ashwin Sankar and others), CC BY 4.0, made ready for this engine by Matias Lin', host: OWN, alone: true, licence: 'https://creativecommons.org/licenses/by/4.0/',
  file: 'swoopdive-india-1.tar.bz2', bytes: 116687874, sha256: '6966e44da7c6051a9f13d23d1bedd28fefbc22e7bfe151b42bcef851542b5e0e',
  files: under('swoopdive-india-1', { 'model.onnx': 123338635, 'tokens.txt': 9556, LICENSE: 682 }),
  config: (d) => ({ vits: { model: path.join(d, 'model.onnx'), tokens: path.join(d, 'tokens.txt'), noiseScale: 0.4, noiseScaleW: 0.5, lengthScale: 1 } }),
};
const size = (f) => { try { return fs.statSync(f).size; } catch (_) { return -1; } };

/** @param {object} o { dir, fetch, models?, vad?, who?, host? }: the last three only in a test */
function createModels({ dir, fetch, models = MODELS, vad = VAD, who = WHO, spot = SPOT, talk = TALK, india = INDIA, host = HOST, waits = [1000, 3000, 8000, 20000], silent = 45000 }) {
  const all = { ...models, spot, talk, india };
  const home = (id) => path.join(dir, id); const vadFile = path.join(dir, vad.file); const whoFile = path.join(dir, who.file); let job = null; let queue = []; // `queue`: who waits for the download that is running
  // The window asks this of every model, several times for each thing that happens, and a model has up to 13 files. All of them are one question, and what was there a moment ago is there: only this file takes it away.
  const seen = new Map(); const same = (files) => { const now = Date.now(); const ask = files.filter(([f, n]) => { const s = seen.get(f); return !(s && s.n === n && now >= s.at && now - s.at < 2000); }); if (!ask.length) return true; const is = sizes(ask.map(([f]) => f)); let all1 = true; ask.forEach(([f, n], i) => { if (is[i] === n) seen.set(f, { n, at: now }); else { seen.delete(f); all1 = false; } }); return all1; };
  const filesOf = (id) => [...(all[id].alone ? [] : [[vadFile, vad.bytes]]), ...Object.entries(all[id].files).map(([f, n]) => [path.join(home(id), ...f.split('/').slice(1)), n])]; const heard = () => same([[vadFile, vad.bytes]]); const has = (id) => !!all[id] && same(filesOf(id));

  const BROKEN = 'The download broke off. Try again.';
  const soon = (ms, signal) => new Promise((res) => { const off = () => { clearTimeout(t); signal.removeEventListener('abort', off); res(); }; const t = setTimeout(off, ms); signal.addEventListener('abort', off, { once: true }); });
  /** One file, checked while it is written; it only gets its name when it is the right one. A connection that breaks or falls silent is no reason to begin again: it goes on where it stopped, a few times. */
  async function get(item, to, signal, step) {
    const part = `${to}.part`; let sum = crypto.createHash('sha256'); let n = 0; let out = null; let far = 0; // far: how far it had come at the last break
    const inTime = async (p) => { let late = null; const quiet = new Promise((_, rej) => { late = setTimeout(() => rej(new Error('silent')), silent); }); try { return await Promise.race([p, quiet]); } finally { clearTimeout(late); } };
    /** One connection. Whatever becomes of it, it is closed at the end: one left open would hold up the next to the same server. */
    const once = async () => { signal.throwIfAborted(); const line = new AbortController(); const off = () => line.abort(); signal.addEventListener('abort', off, { once: true }); try { await take(line.signal); } finally { signal.removeEventListener('abort', off); line.abort(); } };
    const take = async (mine) => {
      let r; try { r = await inTime(fetch((item.host || host) + item.file, { signal: mine, redirect: 'follow', cache: 'no-store', ...(n ? { headers: { range: `bytes=${n}-` } } : {}) })); } catch (e) { if (signal.aborted) throw e; throw Object.assign(new Error(BROKEN), { again: true }); }
      const says = (k) => (r.headers && r.headers.get(k)) || ''; const whole = Number((/\/(\d+)\s*$/.exec(says('content-range')) || [])[1] || (r.status === 200 && !says('content-encoding') && says('content-length')) || 0); if (whole && whole !== item.bytes && (r.ok || r.status === 416)) throw new Error(CHANGED); // another file stands there now: no try more would help
      if (r.status === 416 || r.status === 429 || r.status >= 500) { if (r.status === 416) n = 0; throw Object.assign(new Error(`The download page answered ${r.status}.`), { again: true }); }
      if (!r.ok || !r.body) throw new Error(`The download page answered ${r.status}.`); if (r.url && !/^https:/.test(r.url)) throw new Error('The download left the secure connection.');
      if (n && !(r.status === 206 && new RegExp(`^bytes ${n}-`).test(r.headers.get('content-range') || ''))) n = 0; // the page sends all of it once more
      if (!n) { sum = crypto.createHash('sha256'); await out.truncate(0); }
      const all = r.body[Symbol.asyncIterator]();
      for (;;) {
        let x; try { x = await inTime(all.next()); } catch (e) { if (signal.aborted) throw e; break; } if (x.done) break;
        const c = x.value; if (n + c.length > item.bytes) throw new Error(CHANGED); await out.write(c, 0, c.length, n); n += c.length; sum.update(c); step(n);
      }
      if (n < item.bytes) throw Object.assign(new Error(BROKEN), { again: true });
    };
    try {
      out = await fs.promises.open(part, 'w', 0o600);
      for (let tries = 0; ; tries++) {
        try { await once(); break; } catch (e) { if (!e.again || signal.aborted) throw e; if (n > far + 5e6) tries = 0; far = Math.max(far, n); if (tries >= waits.length) throw e; await soon(waits[tries], signal); if (signal.aborted) throw e; }
      }
      await out.close(); out = null; if (sum.digest('hex') !== item.sha256) throw new Error(CHANGED);
      fs.renameSync(part, to);
    } finally { if (out) await out.close().catch(() => {}); fs.rmSync(part, { force: true }); }
  }
  const unpack = (work, signal, step) => new Promise((res, rej) => {
    if (signal.aborted) { rej(new Error('stopped')); return; } // stopped between two parts
    const w = new Worker(path.join(__dirname, 'unpack.js'), { workerData: { swoopdiveUnpack: work } }); const off = () => { w.terminate(); rej(new Error('stopped')); };
    signal.addEventListener('abort', off, { once: true });
    w.on('message', (m) => { if (m.ok) { signal.removeEventListener('abort', off); res(); } else step(m.done); }); w.on('error', rej); w.on('exit', (c) => { if (c) rej(new Error('The download could not be unpacked.')); });
  });
  const STOPPED = () => Object.assign(new Error('The download was stopped.'), { stopped: true });
  /** One download at a time; who comes later waits in line, and may leave it. Then the place is theirs, until `next`. */
  const turn = async (id) => {
    if ((job && job.id === id) || queue.some((w) => w.id === id)) throw new Error('This download is running already.');
    if (job) await new Promise((res, rej) => { queue.push({ id, res, rej }); }); else job = { id, part: 0, stop: new AbortController() }; return job.stop; // `next` has made it theirs
  };
  const next = () => { const w = queue.shift(); if (w) { job = { id: w.id, part: 0, stop: new AbortController() }; w.res(); } else job = null; };
  return {
    home, vadFile, whoFile, has: (id) => has(id),
    hasWho: () => same([[whoFile, who.bytes]]),
    list: () => { same(Object.keys(models).flatMap(filesOf)); const v = heard(); return Object.entries(models).map(([id, m]) => ({ id, name: m.name, about: m.about, languages: m.languages, credit: m.credit, bytes: m.bytes + (v ? 0 : vad.bytes), disk: Object.values(m.files).reduce((a, b) => a + b, 0), has: has(id) })); }, // one look at all of them
    busy: () => job && { id: job.id, part: job.part },
    waits: () => queue.map((w) => w.id),
    /** Download, check, unpack. `step` gets a number from 0 to 1. */
    async get(id, step = () => {}) {
      const m = all[id]; if (!m) throw new Error('There is no such model.'); if (has(id)) return;
      const stop = await turn(id); const at = (p) => { if (job) job.part = p; step(p); };
      const archive = path.join(dir, `${id}.download`); const fresh = `${home(id)}.new`; const total = Object.values(m.files).reduce((a, b) => a + b, 0);
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try { const s = fs.statfsSync(dir); if (s.bavail * s.bsize < m.bytes + total + 2e8) throw Object.assign(new Error(`There is not enough free space: it needs ${((m.bytes + total + 2e8) / 1e9).toFixed(1)} GB while it is set up.`), { full: true }); } catch (e) { if (e.full) throw e; }
        if (!m.alone && size(vadFile) !== vad.bytes) await get(vad, vadFile, stop.signal, () => {});
        await get(m, archive, stop.signal, (n) => at((n / m.bytes) * 0.8));
        fs.rmSync(fresh, { recursive: true, force: true }); fs.mkdirSync(fresh, { recursive: true, mode: 0o700 });
        await unpack({ archive, dir: fresh, files: m.files }, stop.signal, (n) => at(0.8 + (n / total) * 0.2));
        seen.clear(); fs.rmSync(home(id), { recursive: true, force: true }); fs.renameSync(fresh, home(id)); if (!has(id)) throw new Error(CHANGED);
      } catch (e) { throw stop.signal.aborted ? STOPPED() : e; } finally { seen.clear(); fs.rmSync(archive, { force: true }); fs.rmSync(fresh, { recursive: true, force: true }); next(); }
    },
    /** The small part that tells voices apart. */
    async getWho(step = () => {}) {
      if (size(whoFile) === who.bytes) return; const stop = await turn('who');
      try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); await get(who, whoFile, stop.signal, (n) => { job.part = (n / who.bytes) * 0.8; step(job.part); }); } catch (e) { throw stop.signal.aborted ? STOPPED() : e; } finally { next(); }
    },
    dropWho: () => { seen.clear(); fs.rmSync(whoFile, { force: true }); },
    /** Without a name: all of them, the waiting ones too. */
    stop: (id) => { for (const w of queue.filter((x) => !id || x.id === id)) { queue = queue.filter((x) => x !== w); w.rej(STOPPED()); } if (job && (!id || job.id === id)) job.stop.abort(); },
    drop(id) { if (!all[id]) return; seen.clear(); fs.rmSync(home(id), { recursive: true, force: true }); if (!Object.keys(models).some((k) => fs.existsSync(home(k)))) { fs.rmSync(vadFile, { force: true }); fs.rmSync(home('spot'), { recursive: true, force: true }); } },
    talk: () => ({ has: has('talk'), bytes: talk.bytes, credit: talk.credit, licence: talk.licence }), india: () => ({ has: has('india'), bytes: india.bytes, credit: india.credit, licence: india.licence }),
    config: (id, hotwords) => all[id].config(home(id), hotwords),
  };
}
module.exports = { createModels, MODELS, VAD, WHO, SPOT, TALK, INDIA, HOST };
