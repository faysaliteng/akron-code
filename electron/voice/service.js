'use strict';
/**
 * Voice in Akron Code, seen from the main process: writing what is said into a text box, reading answers aloud, the talk
 * (listen, send, read, listen again) and the standby that waits for its name. One service for the whole app, so only one
 * part of it listens and only one speaks at a time; SwoopDive's own voice inside Akron goes through here as well.
 * Sound passes through from a window to the speech process; it is never kept, written down or sent anywhere.
 * Nothing opens the microphone before the user has asked for it. On standby, silence never ends it, and what breaks (the
 * speech process, an unplugged microphone, a sleep) is tried again until the user turns it off.
 */
const { VOICES, SPEAKS, needsIndia } = require('./lib/mouth');
const { isStop, ending, nameIs, called, langOf } = require('./call');
const { createOneEar } = require('./lib/one-ear');
const { join } = require('./writer');

const NEXT = 45000; const ANSWER = 120000; // called by name, it listens this long for what comes next; after a question of its own longer
const PAUSE = 2000; // ms of silence that end a message in a talk: half a message is worse than one that is sent a second later
const TAIL = 250; // the microphone button is often pressed while the last word is still in the air
const IDLE = 5 * 60000; // the speech process gives its memory back after this long without use
const WAITS = [1000, 3000, 10000, 30000, 60000]; const STEADY = 30000;
const LOADS = 45000; const STUCK = 30000; const WRITES = 30000; const UNHEARD = 8 * 16000; const FAILS = 3;
const LATER = 5 * 60000; const GRACE = 15000; // a standby whose engine could not be fetched asks again; who wants to speak waits this long for it
const LANGUAGES = ['', 'en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'uk', 'tr', 'ar', 'hi', 'bn', 'zh', 'ja', 'ko', 'sv', 'da', 'fi', 'cs', 'el', 'ro', 'hu', 'id', 'vi', 'th', 'fa'];
const two = (l) => String(l || '').toLowerCase().split(/[-_]/)[0];
const line = (e) => String((e && e.message) || e || '').split('\n')[0].slice(0, 200);
/** A name somebody can call: letters, at most three words. */
const cleanName = (n) => { const t = String(n || '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\s'’-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 30); return /\p{L}{2}/u.test(t) && t.split(' ').length <= 3 ? t : 'Akron'; };
/** Settings as they come from a window: only what is known, in the range it may have. */
function clean(p, was) {
  const o = { ...was }; if (!p || typeof p !== 'object') return o;
  if ('model' in p) o.model = ['quick', 'precise', 'world'].includes(p.model) ? p.model : ''; if ('lang' in p) o.lang = LANGUAGES.includes(two(p.lang)) ? two(p.lang) : '';
  if ('wake' in p) o.wake = p.wake === true; if ('name' in p) o.name = cleanName(p.name); if ('speaker' in p) o.speaker = p.speaker === 'system' || VOICES.some((v) => v.id === p.speaker) ? p.speaker : VOICES[0].id;
  if ('speed' in p) o.speed = Math.min(1.4, Math.max(0.7, Number(p.speed) || 1)); return o;
}

/**
 * @param {object} o
 * @param {object} o.shelf        createShelf(): the speech models
 * @param {function} o.engine     () → the folder of the speech engine, or '' when it is not here
 * @param {object}   [o.fetcher]  brings the engine: { size() → bytes, 0 when there is nothing to fetch; get(step, signal) → { ok, error, part }, want() }
 * @param {function} o.spawn      () → the listening process { postMessage, on('message' | 'exit'), kill }
 * @param {function} o.mouth      ({ settings, emit }) → createMouth(): the natural voices
 * @param {function} o.emit       (event, window?) → one window, or all of them
 * @param {function} o.mic        (on, window) → opens or closes the microphone there; what "close" gives back is waited for
 * @param {function} [o.note]     (text) → a line for the log when something breaks; never what was said
 */
function createVoiceService({ shelf, engine: engineDir, fetcher = { size: () => 0 }, graceMs = GRACE, laterMs = LATER, spawn, mouth: createMouth, emit, mic, note = () => {}, one = createOneEar(), tmp = require('os').tmpdir(), platform = process.platform, idleMs = IDLE, waits = WAITS, watchMs = 5000, tail = TAIL, next: nextMs = NEXT, answer: answerMs = ANSWER, now = Date.now, config = {} }) {
  let cfg = clean(config, { model: '', lang: '', wake: false, name: 'Akron', speaker: VOICES[0].id, speed: 1 });
  let engine = null; let ready = false; let closed = false; let n = 0; let home = null; // home: the window that has the standby microphone
  let dict = null; let talk = null; let reading = null; let muted = ''; let micOn = false; let micAt = null; let wants = ''; const asked = new Map();
  let idle = null; let again = null; let watch = null; let guard = null; let misses = 0; let since = 0; let heardAt = 0; let flows = false; let dead = 0; let begun = 0; let lived = 0; let looked = 0;
  const unref = (t) => { if (t && t.unref) t.unref(); return t; };
  const model = () => shelf.pick(cfg.model, cfg.lang); const able = () => !!engineDir() && !!model(); const stands = () => cfg.wake && able();
  /**
   * The engine comes with the first speech model. Who has a model already (from an app that had the engine inside) gets it
   * when the voice is used: whoever wants to speak waits those seconds (after graceMs a recording does it, as in an app
   * without the engine, and the next time it is there), reading aloud begins with the computer's own voice.
   */
  const lacks = () => (engineDir() ? 0 : fetcher.size()); const never = () => !engineDir() && !lacks(); let coming = null; let later = null;
  const bring = async (step, signal) => (engineDir() ? { ok: true } : lacks() ? fetcher.get(step, signal) : { ok: false });
  /** For a turn of the user: the same call again when the engine is there. One that came later, or a window that is gone, ends the waiting. */
  function first(call, to, id = '') {
    const mine = coming = { to, id }; let t = null; const long = new Promise((done) => { t = setTimeout(() => done({ ok: false }), graceMs); });
    return Promise.race([bring(), long]).then((r) => { clearTimeout(t); if (coming !== mine || closed) return { ok: false, error: '' }; coming = null; return r.ok ? call() : { ok: false, none: true }; });
  }
  const natural = () => { if (cfg.speaker !== 'system' && (shelf.has('talk') || shelf.has('india')) && lacks()) fetcher.want(); };
  /** The standby is on and has a model: the engine is fetched for it, and tried again until it is there or nobody wants it. */
  function standby() {
    clearTimeout(later); if (closed || !cfg.wake || !model() || !lacks()) return;
    bring().then((r) => { if (closed || !cfg.wake) return; if (r.ok) { start(); wake(); sound(); tell(); } else later = unref(setTimeout(standby, laterMs)); });
  }
  const state = () => ({ standby: stands(), mic: micOn, ready, dictating: dict ? dict.id : '', talk: talk ? talk.phase : '', by: talk ? talk.by : '', reading: reading ? reading.who : '', name: cfg.name });
  let told = 0; const tell = (e = {}, to) => emit({ kind: 'state', ...state(), at: ++told, ...e }, to); // at: an answer to a window can overtake what was told before it
  const post = (m) => { if (engine) engine.postMessage(m); };

  // ---- the speech process: started when it is needed, started again when it ends or hangs --------------------------
  const mouth = createMouth({ settings: () => ({ talkVoice: cfg.speaker, talkSpeed: cfg.speed, talkTone: 'natural', talks: 'always' }), emit: (e) => fromMouth(e) });
  function start() {
    clearTimeout(idle); if (engine && engine.uses !== model()) quit(); if (engine || closed || !able()) return; const id = model(); const mine = spawn(); engine = mine; ready = false; Object.assign(mine, { uses: id, sent: 0, took: 0, upto: 0 });
    mine.on('message', (m) => { if (engine === mine && m) heard(m); }); mine.on('exit', (code) => { if (engine === mine) { note(`The speech process ended by itself (code ${code})`); lost(); } });
    post({ op: 'load', dir: engineDir(), model: shelf.config(id, cfg.name), precise: id === 'precise', vad: shelf.vadFor(id), platform, lang: cfg.lang, cut: id === 'quick' ? 'quick' : 'precise' });
    known(); wake(); if (reading && !reading.rests) post({ op: 'speaking', text: reading.own }); begun = lived = looked = now(); clearInterval(guard); guard = unref(setInterval(living, watchMs));
  }
  function quit() { clearTimeout(idle); clearInterval(guard); const e = engine; engine = null; ready = false; if (e) e.kill(); for (const [id, f] of asked) { asked.delete(id); f(''); } }
  const known = () => { nameIs(cfg.name, []); post({ op: 'name', name: cfg.name, spelled: [] }); if (shelf.has('spot')) post({ op: 'spot', dir: shelf.home('spot'), name: cfg.name, tmp }); };
  const wake = () => post({ op: 'wake', on: stands() || !!talk });
  /** It ended or hangs: nothing that was said so far is lost, and a new one takes its place at once, the first time. */
  function lost() {
    engine = null; ready = false; clearInterval(guard); for (const [id, f] of asked) { asked.delete(id); f(''); }
    if (dict) dict.base = join(join(dict.base, dict.done), dict.now); if (!dict && !talk && !stands()) { sound(); return; }
    if (misses < 1) { misses++; since = now(); resume(); return; } broke('The speech engine ended.');
  }
  function resume() { start(); if (dict && !dict.ending) post({ op: 'write', id: dict.id }); else if (dict) written(''); if (talk && ['listening', 'hearing'].includes(talk.phase)) listen(); sound(); }
  function broke(error) {
    if (closed) return; clearTimeout(again); since = now(); const was = dict || talk; if (dict) written(''); if (talk) { talk = null; } const stand = stands();
    if (stand) { misses++; again = unref(setTimeout(() => { if (!closed && stands()) { start(); sound(); } }, waits[Math.min(misses, waits.length) - 1])); } sound();
    tell(was || !stand || misses === 2 ? { error } : {});
  }
  function renew(why) { note(`The speech process did not hear any more and was started again: ${why}`); const e = engine; engine = null; e.kill(); lost(); }
  function living() {
    const t = now(); const slept = t - looked > 3 * watchMs + 2000; looked = t; if (!engine || closed) return; if (slept) { begun = lived = t; return; }
    if (t - (ready ? lived : begun) > (ready ? STUCK : LOADS * 2 ** Math.min(misses, 2))) { renew(ready ? 'no answer' : 'it was not ready in time'); return; } if (ready) post({ op: 'alive', sent: engine.sent });
  }
  function lives(m) {
    const e = engine; if ((m.busy || 0) > WRITES + 3 * (m.long || 0)) { renew('one sentence takes too long'); return; } lived = now(); if (m.failed >= FAILS) { renew(`${m.failed} sentences in a row failed`); return; }
    if (m.took > e.took) { e.took = m.took; e.upto = m.sent; } else if (m.sent - e.upto >= UNHEARD) renew('sound goes in and is not listened to');
  }

  // ---- the microphone: open for a turn, or all the time on standby; never otherwise ---------------------------------
  function alive() { if (!micOn || closed || now() - heardAt < (flows ? 10000 : 60000) * 2 ** Math.min(dead, 3)) return; dead++; mic(false, micAt); mic(true, micAt); heardAt = now(); }
  const where = () => (dict && dict.to) || (talk && talk.to) || home;
  function opened(on) { const at = on ? where() : micAt; micOn = on; micAt = on ? at : null; const done = mic(on, at); heardAt = since = now(); flows = false; dead = 0; clearInterval(watch); if (on) watch = unref(setInterval(alive, watchMs)); return done; }
  function sound() {
    const want = closed ? '' : dict || talk ? 'turn' : stands() && engine ? 'name' : '';
    if (want && want === wants && micOn && where() !== micAt) { mic(false, micAt); opened(true); }
    if (want !== wants) { wants = want; if (want) { one.take('voice', want, () => opened(true), () => opened(false)); if (micOn && where() !== micAt) { mic(false, micAt); opened(true); } } else one.drop('voice'); }
    clearTimeout(idle); if (!want && engine && !asked.size) idle = unref(setTimeout(quit, idleMs));
  }

  // ---- what the speech process says -----------------------------------------------------------------------------------
  function heard(m) {
    if (m.kind === 'alive') { lives(m); return; } if (m.kind === 'ready') { ready = true; lived = now(); tell(); return; }
    if (m.kind === 'broken') { note(`The speech process does not start: ${m.text}`); quit(); broke(`The speech engine does not start: ${m.text}`); return; }
    if (m.kind === 'once') { const f = asked.get(m.id); if (f) { asked.delete(m.id); f(m.text || ''); sound(); } return; }
    if (m.kind === 'error') { if (!engine.wrong) note(`The speech process has a fault: ${m.text}`); engine.wrong = m.text; return; }
    if (m.kind === 'cut') { hush(); if (talk) { talk.id = `t${++n}`; talk.phase = 'hearing'; post({ op: 'adopt', id: talk.id }); tell(); } else post({ op: 'adopt', id: 'over' }); return; } // the user speaks over the reading
    if (m.id === 'over') { if (m.kind === 'final' && m.text) { const rest = called(m.text); if (rest) { byName(''); message(rest); } } return; } // without a talk only words with the name in them are for us
    if (dict && m.id === dict.id) { if (m.kind === 'text') { dict.done = m.done; dict.now = m.now; emit({ kind: 'text', id: dict.id, done: join(dict.base, m.done), now: m.now }, dict.to); } else if (m.kind === 'speech') emit({ kind: 'speech', id: dict.id }, dict.to); else if (m.kind === 'final') written(m.text); return; }
    if (m.kind === 'wake') { hush(); byName(m.id); return; }
    if (m.kind === 'stop') { emit({ kind: 'stop' }, (talk && talk.to) || home); return; } // a bare "stop" in the room: the window knows whether something is at work
    if (!talk || m.id !== talk.id) return;
    if (m.kind === 'speech') { clearTimeout(talk.late); if (talk.phase !== 'hearing') { talk.phase = 'hearing'; tell(); } } else if (m.kind === 'text') emit({ kind: 'said', text: join(m.done, m.now) }, talk.to); else if (m.kind === 'partial') emit({ kind: 'said', text: m.text }, talk.to);
    else if (m.kind === 'final') { const text = m.text ? (called(m.text) || m.text) : ''; if (text) message(text); else if (talk.was === 'thinking') { talk.was = ''; talk.phase = 'thinking'; tell(); } else if (talk.by === 'name') endTalk(); else listen(); }
  }
  function written(text) { const d = dict; if (!d) return; dict = null; clearTimeout(d.ending); clearTimeout(d.late); const all = join(d.base, text || join(d.done, d.now)); emit({ kind: 'final', id: d.id, text: all }, d.to); sound(); tell(); }

  // ---- the talk ------------------------------------------------------------------------------------------------------
  function byName(id) { if (dict) return; if (!talk) talk = { by: 'name', to: home, phase: '', id, was: '' }; else { clearTimeout(talk.late); talk.was = talk.phase; talk.id = id; } talk.phase = 'hearing'; wake(); sound(); tell({ called: true }); }
  function listen(ms = 0) {
    if (!talk || closed) return; start(); clearTimeout(talk.late); talk.was = ''; talk.id = `t${++n}`; talk.phase = 'listening'; post({ op: 'write', id: talk.id, endAfter: PAUSE }); sound(); tell();
    if (talk.by === 'name') { const mine = talk; talk.late = unref(setTimeout(() => { if (talk === mine && talk.phase === 'listening') endTalk(); }, ms || nextMs)); }
  }
  /** Something was said to Akron: the window sends it to the chat, or stops what is at work. */
  function message(text) { talk.phase = 'thinking'; talk.was = ''; talk.id = ''; clearTimeout(talk.late); talk.turns = (talk.turns || 0) + 1; const over = ending(text); tell(); emit({ kind: 'heard', text, stop: isStop(text), bye: over === 'bye' || (over === 'thanks' && talk.by === 'name' && talk.turns > 1) }, talk.to); }
  function endTalk() { if (!talk) return; clearTimeout(talk.late); const { id } = talk; talk = null; post({ op: 'drop', id }); post({ op: 'cancel' }); hush(); wake(); sound(); tell(); }

  // ---- reading aloud -------------------------------------------------------------------------------------------------
  function fromMouth(e) { if (!reading) return; if (e.kind === 'sound') { if (e.last) reading.making = false; reading.playing = true; reading.n = ++n; emit({ kind: 'sound', samples: e.samples, rate: e.rate, n }, reading.to); } else if (e.kind === 'speak') { reading.making = false; reading.playing = true; reading.n = ++n; emit({ kind: 'speak', text: e.text, lang: e.lang, n }, reading.to); } }
  /** One sentence, or a few. `who` is the answer they belong to: once that is silenced, the rest of it stays unread. */
  function say({ text, lang = '', who = '' }, to) {
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 8000); if (!t || closed) return { ok: false }; if (who && who === muted) return { ok: true, muted: true }; if (dict) return { ok: true, muted: true }; // the user is speaking
    if (reading && reading.who !== who) hush(false); if (!reading) reading = { who, to, own: '', over: false, making: false, playing: false, rests: false, done: [] };
    const l = two(lang) || langOf(t, cfg.lang || 'en'); reading.own = `${reading.own} ${t}`.slice(-4000); reading.making = true; reading.rests = false; clearTimeout(reading.end); post({ op: 'speaking', text: reading.own }); if (talk) { talk.phase = 'speaking'; } tell();
    natural(); if (!engineDir() || !mouth.say({ text: t, lang: l })) fromMouth({ kind: 'speak', text: t, lang: l });
    clearTimeout(reading.late); const mine = reading; reading.late = unref(setTimeout(() => { if (reading === mine) { mine.playing = mine.making = false; settle(); } }, 15000 + mine.own.length * 150)); return { ok: true }; // the end may never be told
  }
  /** The player has nothing left. Then either the answer is over, or it goes on later: until then the room is listened to again. */
  function settle() { const r = reading; if (!r || r.making || r.playing) return; clearTimeout(r.end); r.end = unref(setTimeout(() => { if (reading !== r || r.making || r.playing) return; post({ op: 'speaking', text: null }); if (!r.over) { r.rests = true; if (talk) talk.phase = 'thinking'; tell(); return; } finished(true); }, 350)); }
  function finished(ok) { const r = reading; if (!r) return; reading = null; clearTimeout(r.end); clearTimeout(r.late); for (const f of r.done) f({ ok: true, stopped: !ok }); if (ok && talk && talk.phase === 'speaking') listen(r.question ? answerMs : 0); else tell(); }
  /** The answer is complete. In a talk it is the user's turn when the last word was read. */
  function over({ who = '', question = false } = {}) { if (reading && reading.who === who) { reading.over = true; reading.question = !!question; if (reading.rests) { finished(true); if (talk && talk.phase === 'thinking') listen(question ? answerMs : 0); } else settle(); return; } if (talk && talk.phase === 'thinking') listen(question ? answerMs : 0); }
  function hush(mute = true) { if (!reading) return false; const r = reading; if (mute && r.who) muted = r.who; mouth.hush(); emit({ kind: 'hush' }, r.to); post({ op: 'speaking', text: null }); finished(false); return true; }

  let getting = null; const withEngine = (m) => (m.has ? m : { ...m, bytes: m.bytes + lacks() });
  const api = {
    state, able, config: () => ({ ...cfg }), now: () => ({ reading: reading ? reading.who : '', at: told }), /** Silent at once. In a talk it is the user's turn then. */
    hush() { const was = hush(); if (was && talk && talk.phase === 'speaking') listen(); return { ok: true, stopped: was }; }, say, over, endTalk: () => { if (coming && !coming.id) coming = null; endTalk(); return { ok: true }; },
    /** The player ran empty after piece `n`; when a newer one is on its way to it, it is not the end. */
    spoken({ n: last } = {}) { if (reading && (last === undefined || last === reading.n)) { reading.playing = false; settle(); } return { ok: true }; },
    /** Reads one whole text; resolves when that is over (SwoopDive's own words, the older talk). */
    readOut(text, { lang = '', to = home } = {}) { return new Promise((done) => { const who = `once-${++n}`; const r = say({ text, lang, who }, to); if (!r.ok || r.muted) { done({ ok: !!r.ok }); return; } reading.done.push(done); over({ who }); }); },
    /** Samples from the window that has the microphone. */
    hear(samples, from) { if (!micOn || from !== micAt || !(samples instanceof Float32Array) || !samples.length || samples.length > 16000) return; if (engine) { engine.sent += samples.length; engine.postMessage(samples); } heardAt = now(); flows = true; dead = 0; if (misses && ready && heardAt - since > STEADY) misses = 0; },
    /** What is said is written into a box, while it is said. */
    dictate({ id, by = '' }, to) {
      if (never()) return { ok: false, none: true }; if (!model()) return { ok: false, setup: true }; const key = String(id || '').slice(0, 60); if (!key) return { ok: false }; if (!engineDir()) return first(() => api.dictate({ id, by }, to), to, key); coming = null;
      if (talk) endTalk(); hush(); if (dict) { post({ op: 'drop', id: dict.id }); written(''); } misses = 0; dict = { id: key, by, to, base: '', done: '', now: '' }; start(); post({ op: 'write', id: key }); sound(); tell(); return { ok: true, model: model(), ready };
    },
    finish({ id, drop = false }) { if (coming && coming.id && coming.id === id) coming = null; if (!dict || dict.id !== id) return { ok: false }; if (drop) { post({ op: 'drop', id }); written(''); return { ok: true }; } if (dict.ending) return { ok: false }; const d = dict; d.ending = unref(setTimeout(() => { post({ op: 'finish', id }); d.late = unref(setTimeout(() => { if (dict === d) written(''); }, ready ? 12000 : 60000)); }, tail)); return { ok: true }; },
    /** An answer will be read soon: the voice is loaded while the AI still thinks. */
    warm: () => { if (engineDir()) mouth.warm(two(cfg.lang) || 'en'); else natural(); return { ok: true }; },
    /** A talk that goes on until the user ends it. */
    talk(to) { if (never()) return { ok: false, none: true }; if (!model()) return { ok: false, setup: true }; if (!engineDir()) return first(() => api.talk(to), to); coming = null; if (dict) { post({ op: 'drop', id: dict.id }); written(''); } hush(); misses = 0; talk = { by: 'user', to, phase: 'starting', id: '', was: '' }; start(); wake(); listen(); return { ok: true }; },
    /** Nothing came of what was said (it was not for the chat, or the run ended without an answer): the user's turn again. */
    next() { if (talk && talk.phase === 'thinking') listen(); return { ok: true }; },
    /** Can it write down a recording? With a model, but without the engine, that is known when it is fetched. */
    here: async () => able() || (!!model() && (await bring()).ok && able()),
    /** One recording in one go. */
    once(samples, lang) { if (!able()) return Promise.resolve(''); start(); const id = `o${++n}`; return new Promise((done) => { const t = unref(setTimeout(() => { asked.delete(id); done(''); }, 90000)); asked.set(id, (text) => { clearTimeout(t); done(text); }); post({ op: 'once', id, samples, ...(two(lang) ? { lang: two(lang) } : {}) }); }); },
    /** Settings, at the start and after every change. `to` is the window that keeps the standby microphone, until it is gone. */
    use(patch, to) {
      const was = cfg; cfg = clean(patch, cfg); if (to && !home) home = to; if (was.speaker !== cfg.speaker || was.speed !== cfg.speed) muted = '';
      clearTimeout(again); misses = 0; if (engine) { if (engine.uses !== model() || !able() || (engine.uses === 'precise' && was.name !== cfg.name)) { quit(); if (dict || talk) resume(); } else { post({ op: 'language', precise: model() === 'precise', lang: cfg.lang }); known(); } } else nameIs(cfg.name, []);
      if (stands()) start(); else standby(); wake(); sound(); tell(); return { ok: true, ...state(), able: able() };
    },
    micFailed(error, from) { if (!micOn || from !== micAt) return; wants = ''; micOn = false; micAt = null; clearInterval(watch); one.drop('voice'); post({ op: 'cancel' }); broke(line(error) || 'The microphone cannot be opened.'); },
    /** The computer woke up, or another microphone is there. */
    reopen() { if (!closed && !stands()) standby(); if (closed || !(dict || talk || stands())) return; clearTimeout(again); if (micOn) { const at = micAt; mic(false, at); mic(true, at); heardAt = now(); } else { start(); sound(); } },
    /** A window is gone or begins anew: what it was doing here ends, and the standby goes on in the `next` one. */
    gone(at, next = null) { if (coming && coming.to === at) coming = null; if (reading && reading.to === at) hush(); if (dict && dict.to === at) { post({ op: 'drop', id: dict.id }); written(''); } if (talk && talk.to === at) endTalk(); one.drop(at); if (home === at) { home = next; if (!next) cfg = { ...cfg, wake: false }; wake(); if (micOn && micAt === at && !next) { wants = ''; one.drop('voice'); } sound(); } },
    /** Another part of the app has a microphone of its own (SwoopDive listening to its user during a job): the standby makes room for it. */
    ear(on, to) { if (on) one.take(to, 'job', () => emit({ kind: 'ear', on: true }, to), () => emit({ kind: 'ear', on: false }, to)); else one.drop(to); return { ok: true, has: one.who() === to }; },
    /** `engine`: there is one, or it comes with the next download; `more`: its bytes then, which the sizes shown contain. */
    info: () => ({ ...state(), engine: !never(), more: lacks(), able: able(), uses: model(), models: shelf.list().map(withEngine), getting: getting ? { id: getting.id, part: getting.part } : shelf.busy(), natural: withEngine(shelf.talk()), india: withEngine(shelf.india()), voices: VOICES, languages: LANGUAGES, spot: shelf.has('spot') }),
    async get(id, step = () => {}) {
      if (getting) return { ok: false, error: 'A download is running already.' };
      let told = 0; const more = lacks(); const size = id === 'talk' || id === 'india' ? shelf[id]().bytes : (shelf.list().find((m) => m.id === id) || { bytes: 33e6 }).bytes; const share = more / (more + size);
      const at = (part) => { if (getting) getting.part = part; if (now() - told > 250) { told = now(); step(part); } };
      if (more) {
        const stop = new AbortController(); getting = { id, part: 0, stop }; const r = await bring((part) => at(part * share), stop.signal); getting = null;
        if (!r.ok) return stop.signal.aborted ? { ok: false, error: '' } : { ok: false, error: r.error, part: r.part }; if (stands()) { start(); wake(); sound(); }
      }
      try { await shelf.get(id, (part) => at(share + part * (1 - share))); } catch (e) { return { ok: false, error: e.stopped ? '' : line(e) }; } if (id === 'spot') { if (engine) known(); } return { ok: true }; },
    stopGet: () => { if (getting) getting.stop.abort(); shelf.stop(); return { ok: true }; },
    drop(id) { if (id === 'talk' || id === 'india') { hush(); mouth.quit(); } else if (engine && engine.uses === id) { if (dict) written(''); endTalk(); quit(); } shelf.drop(id); sound(); tell(); return { ok: true }; },
    speaks: (lang) => cfg.speaker !== 'system' && SPEAKS.has(two(lang)) && shelf.has(needsIndia(two(lang)) ? 'india' : 'talk'),
    inner: () => ({ engine: !!engine, ready, mic: micOn, misses, ...(engine ? { sent: engine.sent, took: engine.took } : {}) }),
    close() { closed = true; coming = null; clearTimeout(later); if (getting) getting.stop.abort(); shelf.stop(); if (talk) clearTimeout(talk.late); if (dict) { clearTimeout(dict.ending); clearTimeout(dict.late); } if (reading) { clearTimeout(reading.end); clearTimeout(reading.late); } dict = talk = reading = null; quit(); mouth.close(); sound(); clearTimeout(again); clearInterval(watch); },
  };
  return api;
}
module.exports = { createVoiceService, clean, cleanName, LANGUAGES, NEXT, PAUSE };
