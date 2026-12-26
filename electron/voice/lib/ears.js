'use strict';
/**
 * When is a spoken sentence over, and what of the sound is written down? Sound comes in as samples, the voice detector
 * says "someone speaks", the recogniser turns samples into text. Time is counted in samples, not on a clock, so this
 * runs the same in a test. Sound lives only in memory here, and only while a turn (or "Hey SwoopDive") is on.
 *
 * A turn is `tap` (ends by itself at the end of speech) or `hold` (ends when the key is let go). The pause that ends a
 * tap depends on what was said so far: a stop word or a whole simple command needs none to speak of, a sentence more.
 */
const { isStop, nearlyStop, hasStop, called, calledOther, calledBoth, nameIs } = require('./words');
const heard = () => ''; // simple commands that need no AI are SwoopDive's own; here every sentence is one for the chat
const RATE = 16000; const ms = (n) => Math.round((n * RATE) / 1000);
const LIMITS = { whole: 280, open: 650, more: 1000 }; // ms of silence
const HANG = 100; // the detector says "silent" this long after the last sound
const BEFORE = 300; const AFTER = 300; // silence kept or added around speech: the models miss words without it
const LOOK = 250; // hands-free: the pause after which a sentence is looked at
const PEEK = 3000; // hands-free: a sentence that goes on longer is also looked at while it goes on, so that a name at its beginning is heard however long it gets
const SOON = 1200; // a call stands at the beginning of what is said: ms from there to the greeting. Deeper in a sentence only the written text counts, or an evening of television would wake it
const SHORT = 1800; const NEXT_TO = 1200; // so short is "Hey SwoopDive" alone at most, and so soon the order follows it: the two are read together when the first was not understood
const TAIL = 350; // after the name: less speech than this is the end of the name itself
const NOTHING = 7000; const LONGEST = 60000; const WINDOW = 12000; // no word at all; one turn; what is kept of a sentence nobody called us in

/**
 * @param {object} o
 * @param {object} o.vad        { accept(samples) → is someone speaking, reset() }
 * @param {function} o.write    async (Float32Array) → text
 * @param {function} o.emit     (event): speech, partial, final, wake
 * @param {function} [o.who]    (Float32Array) → the voice as a row of numbers of length 1, or null: to answer only to the user's own voice
 * @param {function} [o.spot]  () → { hear(samples) → { begin, end }: how many samples ago the greeting began and the user's own name was over, or null; reset() }, or null: hears the name by its sound
 * @param {string} [o.platform]
 * @param {function} [o.clock]  ms, for the cost of the recogniser
 */
const LIKE = 0.36; // how alike two voices are at least when it is one person (measured with 21 readers: of short calls one in a hundred of the own is missed, one or two in a hundred of others get through)
function createEars({ vad, write, emit, who = null, spot = () => null, platform = process.platform, clock = () => Date.now() }) {
  let turn = null; let wake = false; let speaking = null; let at = 0; // samples since the start
  let ring = []; let kept = 0; // the last moments, before a turn starts
  let former = null; // a short sentence that was not for us as far as we understood it, for a moment
  let running = null; let cost = 80; let made = 0; let owner = null; // the voice it answers to, when it is not to answer to everybody

  const fresh = (mode, id, frames = [], patience = NOTHING) => ({ id, mode, patience, frames, from: at - frames.reduce((n, f) => n + f.length, 0), start: at, first: null, last: null, on: false, text: '', upto: -1, asked: 0, end: 0, own: speaking });
  /** Only what was spoken, without the silence around it, five seconds of it at most: the last ones, or with `whole` all of it. */
  function speech(t, whole) { const to = t.on ? at : t.last; const a = Math.max(t.first, t.from, whole ? 0 : to - ms(5000)); const out = new Float32Array(Math.max(0, to - a)); let i = t.from; for (const f of t.frames) { const s = Math.max(0, a - i); const e = Math.min(f.length, to - i); if (e > s) out.set(f.subarray(s, e), i + s - a); i += f.length; } return out; }
  const voice = (t, whole) => { const s = t.first == null ? null : speech(t, whole); try { return s && s.length > ms(300) && who ? who(s) : null; } catch (_) { return null; } };
  /** Is it the user who speaks there? Without a voice to compare with, everybody is. */
  const theirs = (t) => { if (!owner) return true; const v = voice(t); return !!v && v.length === owner.length && v.reduce((n, x, i) => n + x * owner[i], 0) >= LIKE; };
  const limit = (text, t) => (t.teach ? LIMITS.more : isStop(text) ? LIMITS.whole : LIMITS[heard(text, platform)] || LIMITS.more);
  function sound(t, to) {
    const a = Math.max(0, (t.first == null ? t.start : t.first) - ms(BEFORE) - t.from); const len = Math.max(0, to - t.from - a); const tail = Math.max(0, ms(AFTER) - Math.max(0, to - (t.last || to)));
    const head = Math.max(0, ms(BEFORE) - ((t.first == null ? t.start : t.first) - t.from - a)); const out = new Float32Array(head + len + tail);
    let i = 0; for (const f of t.frames) { const s = Math.max(0, a - i); const e = Math.min(f.length, a + len - i); if (e > s) out.set(f.subarray(s, e), head + i + s - a); i += f.length; }
    return out;
  }
  /** One recognition at a time; the newest wish waits. */
  async function ask(t) {
    if (running) { t.again = true; return; }
    if (t.call && (t.first == null || !t.on || (!t.call.read && at - t.first > ms(900))) && await other(t)) return;
    const to = at; t.asked = at; t.again = false; const t0 = clock();
    running = (async () => { try { return String((await write(sound(t, to))) || '').trim(); } catch (e) { emit({ kind: 'error', text: String((e && e.message) || e).slice(0, 200) }); return ''; } })();
    const text = await running; running = null; cost = Math.round(cost * 0.5 + (clock() - t0) * 0.5);
    if (turn !== t) { if (turn && turn.again) ask(turn); return; }
    const name = t.mode === 'wake' || t.teach ? null : called(text); t.text = name == null ? text : name; // the name may be said with the button down too
    t.upto = to; t.ms = clock() - t0;
    if (t.mode !== 'wake' && t.text && !(t.follows && !theirs(t))) emit({ kind: 'partial', id: t.id, text: t.text });
    if (t.again && t.on) ask(t); else settle();
  }
  /** Woken by a sound that could not be read as a name for certain: with more of the sentence the speech model writes whom it was for. Nothing is done for "Hey David, …". Still unclear in the middle, it is read once more at the end. */
  async function other(t) {
    const { call } = t; const { frames, from, first } = call; t.call = null; const whole = t.first != null && !t.on;
    running = (async () => { try { return String((await write(sound({ ...t, frames: [...frames, ...t.frames], from, first }, at))) || '').trim(); } catch (_) { return ''; } })();
    const text = await running; running = null; if (turn !== t) { if (turn && turn.again) ask(turn); return true; }
    if (called(text) != null) return false;
    if (calledOther(text)) { done(t, 'nothing'); return true; }
    if (!whole) t.call = { ...call, read: true }; return false;
  }
  /** "Hey SwoopDive." and then "Open the calculator.": the call alone is so short that the speech model sometimes writes "He swooped out". With the order behind it, it writes what was said. */
  async function together(t) {
    const { before } = t; const to = at; if (t.on) t.half = true; else t.before = null; t.both = true;
    running = (async () => { try { return String((await write(sound({ ...t, frames: [...before.frames, ...t.frames.slice(before.twice)], from: before.from, first: before.first }, to))) || '').trim(); } catch (_) { return ''; } })();
    const text = await running; running = null; t.both = false; if (turn !== t || t.mode !== 'wake') { if (turn && turn.again) ask(turn); return; }
    const so = calledBoth(text); if (so && theirs(t)) { t.before = null; t.upto = to; ours(t, so); return; } settle();
  }
  /** The sentence that was being listened to is for us: it goes on as a turn of ours. */
  function ours(t, text) { t.id = `w${++made}`; t.mode = 'tap'; t.called = true; t.text = text; if (t.on) t.start = at; emit({ kind: 'wake', id: t.id }); if (t.on) emit({ kind: 'speech', id: t.id }); emit({ kind: 'partial', id: t.id, text }); settle(); }
  const covers = (t) => t.upto >= 0 && (t.last == null || t.upto >= t.last); // the text has everything that was said
  function done(t, why) { turn = null; ring = []; kept = 0; vad.reset(); emit({ kind: 'final', id: t.id, text: why === 'nothing' ? '' : t.text, why, quiet: t.last == null ? null : Math.round(((at - t.last) * 1000) / RATE), ms: t.ms || 0, ...(t.teach && t.first != null ? { voice: Array.from(voice(t, true) || []), long: Math.round(((t.last - t.first) * 1000) / RATE) } : {}) }); }
  function settle() {
    const t = turn; if (!t) return;
    const quiet = t.last == null ? 0 : ((at - t.last) * 1000) / RATE;
    if (t.mode === 'wake') { overheard(t, quiet); return; }
    if (t.end && at >= t.end) t.closed = true; // what comes now is no longer part of it
    if (t.closed) { if (t.first == null) done(t, 'nothing'); else if (covers(t)) done(t, 'released'); else if (!running) ask(t); return; }
    if (t.first == null) { if (at - t.start > ms(t.patience) && t.mode === 'tap') done(t, 'nothing'); else if (t.call && !t.call.read && !running && at - t.start > ms(500)) other(t); return; }
    if (at - t.start > ms(LONGEST)) { t.end = at; settle(); return; }
    if (t.on || t.mode === 'hold' || t.end) return;
    if (!covers(t)) { if (!running) ask(t); return; }
    if (quiet < limit(t.text, t)) return;
    if (t.text && !(t.follows && !theirs(t))) { done(t, 'silence'); return; }
    const n = fresh('tap', t.id, [], t.patience); n.start = t.start; n.called = t.called; n.follows = t.follows; n.teach = t.teach; turn = n; // only a noise, or somebody else in the room: go on listening
  }
  /** Hands-free: what was said is looked at here and goes nowhere, unless it is for us. */
  function overheard(t, quiet) {
    if (t.sure || t.both) return; const own = speaking != null ? speaking : t.own;
    if (own != null) { // our own voice is in the room: only a stop word that is not ours counts, and it need not wait for silence
      if (t.upto >= 0 && t.text && hasStop(t.text) && !hasStop(own)) { turn = null; emit({ kind: 'stop', text: t.text }); return; }
      if (!t.on && covers(t)) turn = null; else if (!running && (!t.on || at - Math.max(t.asked, t.first) > ms(800))) ask(t);
      return;
    }
    if (t.on) {
      if (t.upto > (t.peeked || 0)) { // the look from a moment ago is there: called by name? Then the sentence goes on as a turn of ours, from what follows the name.
        t.peeked = t.upto; const so = called(t.text);
        if (so != null && theirs(t)) { t.id = `w${++made}`; t.mode = 'tap'; t.called = true; t.start = at; t.text = so; emit({ kind: 'wake', id: t.id }); emit({ kind: 'speech', id: t.id }); if (so) emit({ kind: 'partial', id: t.id, text: so }); return; }
      }
      if (!running && t.before && !t.half && at - t.first > ms(1200)) { together(t); return; }
      if (!running && at - Math.max(t.asked, t.first) > ms(Math.max(PEEK, cost * 15))) ask(t);
      return;
    }
    if (quiet < LOOK) return;
    if (!covers(t)) { if (!running) ask(t); return; }
    const { text } = t; const rest = called(text);
    if (nearlyStop(text)) { turn = null; emit({ kind: 'stop', text }); return; } // "Stock it": while a job runs it can mean nothing else
    if (rest == null && t.before) { if (!running) together(t); return; }
    if (rest == null) { turn = null; if (text) emit({ kind: 'passed' }); if (t.last - t.first <= ms(SHORT)) former = { frames: t.frames, from: t.from, first: t.first, last: t.last }; return; } // that someone spoke, never what
    if (!theirs(t)) { turn = null; emit({ kind: 'stranger' }); return; } // called by name, but not by the voice it answers to
    const id = `w${++made}`; emit({ kind: 'wake', id });
    // The same sentence goes on as a turn of ours, or, after the name alone, the next one does.
    if (rest) { t.mode = 'tap'; t.id = id; t.called = true; t.text = rest; emit({ kind: 'partial', id, text: rest }); settle(); } else turn = fresh('tap', id, t.frames.slice(-8));
  }

  /** The name was heard by its sound: what was said after it goes on as a turn of ours, and only that is written down. */
  function named(t, end, clear) {
    if (!theirs(t)) { t.deaf = true; emit({ kind: 'stranger' }); return; }
    const frames = []; const before = []; let i = t.from; for (const f of t.frames) { if (i < end) before.push(i + f.length > end ? f.slice(0, end - i) : f); if (i + f.length > end) frames.push(i < end ? f.slice(end - i) : f); i += f.length; }
    const id = `w${++made}`; const n = fresh('tap', id, frames); n.called = true; n.name = end; if (!clear) n.call = { frames: before, from: t.from, first: t.first }; emit({ kind: 'wake', id });
    if (t.on || t.last > end + ms(TAIL)) { n.first = end; n.last = t.last; n.on = t.on; emit({ kind: 'speech', id }); }
    turn = n;
  }
  /** It sounds like the name. Before it wakes, the speech model reads that one moment: "Hey David" is somebody else. */
  async function sure(t, end) {
    t.sure = true; while (running) await running; if (turn !== t) return;
    running = (async () => { try { return String((await write(sound(t, Math.min(at, end + ms(120))))) || '').trim(); } catch (_) { return ''; } })();
    const text = await running; running = null; t.sure = false; if (turn !== t || t.mode !== 'wake') { if (turn && turn.again) ask(turn); return; }
    const mine = called(text) != null; if (!mine && calledOther(text)) t.deaf = true; else named(t, end, mine);
    settle();
  }
  /** Is that the user's own name? Only while nobody has called yet and the app itself is silent. */
  function listen(t, frames) { const s = !t.deaf && !t.sure && t.own == null && speaking == null && spot(); if (!s) return; for (const f of frames) { const call = s.hear(f); if (call && at - call.begin - (t.first == null ? at : t.first) < ms(SOON)) { sure(t, Math.min(at, at - call.end + ms(60))); return; } } }

  function frame(samples) {
    at += samples.length; const on = vad.accept(samples); let t = turn;
    if (t && t.closed) { settle(); return; }
    if (former && (t || !wake || speaking != null || at - former.last > ms(NEXT_TO))) former = null;
    if (!t && !(wake && on)) { if (former) former.frames.push(samples); ring.push(samples); kept += samples.length; while (kept - ring[0].length > ms(BEFORE)) kept -= ring.shift().length; return; }
    let news = [samples]; if (!t) { t = turn = fresh('wake', '', ring); t.from -= samples.length; if (former) { t.before = { ...former, twice: ring.length }; former = null; } news = [...ring, samples]; ring = []; kept = 0; const s = spot(); if (s) s.reset(); }
    t.frames.push(samples);
    if (t.mode === 'wake') while (t.first != null && at - t.from > ms(speaking != null ? 4000 : WINDOW)) { t.before = null; t.from += t.frames.shift().length; t.first = Math.max(t.first, t.from); }
    if (on) { if (t.first == null) { t.first = at - samples.length; if (t.mode !== 'wake') emit({ kind: 'speech', id: t.id }); } t.last = at; t.on = true; }
    else if (t.on) { t.on = false; t.last = Math.max(t.first, at - ms(HANG)); if (t.name && t.last - t.name < ms(TAIL)) { t.first = t.last = null; return; } if (t.mode !== 'wake' && !covers(t) && !(running && t.asked >= t.last)) ask(t); }
    if (t.mode === 'wake') listen(t, news);
    // Text while speaking, as often as the recogniser can afford.
    if (t.on && t.mode !== 'wake' && !running && at - Math.max(t.asked, t.first) > ms(Math.max(400, cost * 4))) ask(t);
    settle();
  }
  let rest = new Float32Array(0);
  return {
    /** Any number of samples, 16 kHz, mono. False: nobody listens, they are not taken. */
    hear(samples) {
      if (!turn && !wake) return false;
      let all = samples; if (rest.length) { all = new Float32Array(rest.length + samples.length); all.set(rest); all.set(samples, rest.length); }
      let i = 0; for (; i + 512 <= all.length; i += 512) frame(all.slice(i, i + 512));
      rest = all.slice(i); return true;
    },
    /** `patience`: how long nothing at all may be said. */
    begin(mode, id, patience) { if (!turn && !wake) { vad.reset(); ring = []; kept = 0; } turn = fresh(mode === 'hold' ? 'hold' : 'tap', id, ring, patience || NOTHING); turn.follows = !!patience; ring = []; kept = 0; },
    /** A sentence read out to learn the voice and the name by: it is written down as it was said, and its voice comes with the end. */
    teach(id) { this.begin('tap', id, 15000); turn.follows = false; turn.teach = true; },
    /** The name it answers to, and how the model writes it. */
    name: nameIs,
    /** Answer to this voice only, or to everybody (null). A stop word counts from anybody. */
    owner(voice) { owner = Array.isArray(voice) && voice.length ? Float32Array.from(voice) : null; },
    /** The key is still down: pauses no longer end the turn. */
    hold(id) { if (turn && turn.id === id && turn.mode === 'tap') turn.mode = 'hold'; },
    /** The key was let go: a moment more for the last sound, then the end. */
    release(id) { if (turn && turn.id === id && !turn.end) turn.end = at + ms(turn.on ? 120 : 1); },
    /** No more sound will come: end now. */
    finish(id) { if (turn && turn.id === id) { turn.end = at; settle(); } },
    cancel(id) { if (turn && (!id || turn.id === id) && turn.mode !== 'wake') { turn = null; vad.reset(); } },
    wake(on) { wake = !!on; former = null; if (!wake && turn && turn.mode === 'wake') turn = null; ring = []; kept = 0; },
    /** The app itself is talking (its words), or not (null). */
    speaking(text) { speaking = text == null ? null : String(text); if (turn && turn.mode === 'wake' && speaking != null) turn.own = speaking; },
    state: () => ({ turn: turn && { id: turn.id, mode: turn.mode }, wake, sound: (turn ? turn.frames.length + (turn.before ? turn.before.frames.length : 0) : 0) + ring.length + (former ? former.frames.length : 0) }),
  };
}
module.exports = { createEars, RATE, LIMITS };
