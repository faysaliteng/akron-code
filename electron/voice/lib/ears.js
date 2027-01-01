'use strict';
/**
 * When is a spoken sentence over, and what of the sound is written down? Sound comes in as samples, the voice detector
 * says "someone speaks", the recogniser turns samples into text. Time is counted in samples, not on a clock, so this
 * runs the same in a test. Sound lives only in memory here, and only while a turn (or "Hey SwoopDive") is on.
 *
 * A turn is `tap` (ends by itself at the end of speech) or `hold` (ends when the key is let go). The pause that ends a
 * tap depends on what was said so far: a stop word or a whole simple command needs none to speak of, a sentence more.
 * A television or other people do not keep a turn open and are not written down: who of them is the speaker, near.js knows.
 */
const { flat, piece, paceOf, isStop, aloneStop, hasStop, called, calledOther, calledSomebody, calledBoth, nameIs, echoes, notOurs, without, nearStop, hangs } = require('../call');
const heard = () => ''; /* simple commands that need no AI are SwoopDive's own; here every sentence is one for the chat */ const { createNear } = require('./near'); const { createOwnVoice } = require('./own-voice');
const RATE = 16000; const ms = (n) => Math.round((n * RATE) / 1000);
const LIMITS = { whole: 280, more: 1000, hangs: 1900 }; // ms of silence that end a stop word, a short answer or a piece of a dictation, and one that is not finished
/** ms of silence that end an order: people think while they speak, and half an order is worse than one that begins a second later. `sec` is what the user has set. */
const PATIENCE = 2; const pauses = (sec) => { const n = (Number(sec) > 0 ? Number(sec) : PATIENCE) * 1000; return { whole: Math.min(n, 700), open: Math.round(n * 0.75), more: n, hangs: Math.round(n * 1.75) }; };
const ANSWERS = 260; // while a card asks: the silence after words that are its whole answer
const HANG = 100; // the detector says "silent" this long after the last sound
const BEFORE = 300; const AFTER = 300; // silence kept or added around speech: the models miss words without it
const ADDED = 700; // what is said to a running job without the name lasts at least this long: of a shorter sound nobody can tell whose voice it is
const LOOK = 250; // hands-free: the pause after which a sentence is looked at
const PEEK = 3000; // hands-free: a sentence that goes on longer is also looked at while it goes on, so that a name at its beginning is heard however long it gets
const SOON = 1200; // a call stands at the beginning of what is said: ms from there to the greeting. Deeper in a sentence only the written text counts, or an evening of television would wake it
const SHORT = 1800; const NEXT_TO = 1200; // so short is "Hey SwoopDive" alone at most, and so soon the order follows it: the two are read together when the first was not understood
const YOUNG = 2200; // somebody has only just begun, and only the room is still heard: a sentence that is not whole waits this long, the automatic gain may have turned them down
const FADE = 100; // where the words of others are cut off, they fade within this
const TAIL = 350; // after the name: less speech than this is the end of the name itself
// The same sound read once more in other shapes: ms of quiet before and after it, and how loud that quiet is, far below what anybody hears. The model wavers with a short word ("Click Count up" is "count op" in one of three readings), and where the pauses are nothing but zeros, as after an echo canceller, in most of them.
const SHAPES = [[0, 0, 0.0001], [0, 300, 0.0001], [200, 300, 0.0002], [60, 180, 0.0001]]; const KEEP = 12000; // ms the last sentence is kept for that
const SOFT = 12; // dB below their usual loudness: softer than that it is what comes back of our own voice
const EARLY = 2000; // the app begins to listen for an answer while somebody is speaking: a sentence that began longer ago than this was no answer, and counts only when it calls the name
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
function createEars({ vad, write, emit, who = null, spot = () => null, platform = process.platform, clock = () => Date.now() }) {
  let turn = null; let wake = false; let speaking = null; let open = false; let atWork = false; let onward = ''; let mine = { stop: new Set(), pace: new Set() }; let loudly = null; let at = 0; // samples since the start
  let ring = []; let kept = 0; // the last moments, before a turn starts
  let former = null; // a short sentence that was not for us as far as we understood it, for a moment
  let said = null; // the last sentence, for a moment: `readings` may ask for it
  let waits = pauses(); let running = null; let cost = 80; let made = 0; const near = createNear(); let owner = null; const own1 = createOwnVoice({ rate: RATE, who }); // the voice it answers to, when it is not to answer to everybody

  const fresh = (mode, id, frames = [], patience = NOTHING) => ({ id, mode, patience, frames, from: at - frames.reduce((n, f) => n + f.length, 0), start: at, first: null, last: null, on: false, text: '', upto: -1, asked: 0, end: 0, own: speaking });
  /** Only what was spoken, without the silence around it, five seconds of it at most: the last ones, or with `whole` all of it. */
  function speech(t, whole) { const to = t.on ? at : t.last; const by = beside(t); const a = Math.max(t.first, t.from, by ? at - by.from : 0, whole ? 0 : to - ms(5000)); const out = new Float32Array(Math.max(0, to - a)); let i = t.from; for (const f of t.frames) { const s = Math.max(0, a - i); const e = Math.min(f.length, to - i); if (e > s) out.set(f.subarray(s, e), i + s - a); i += f.length; } return out; }
  const voice = (t, whole) => { const s = t.first == null ? null : speech(t, whole); try { const k = s && t.mixed ? s.filter((x) => x !== 0) : s; return k && k.length > ms(300) && who ? who(k) : null; } catch (_) { return null; } };
  /** Is it the user who speaks there? Without a voice to compare with, everybody is. */
  /** How loud, in dB: a frame, and the voice of a sentence (its fifth loudest frame: a click is none). How loud they usually are is learned from what was meant for us; what comes back of our own voice is much softer, the echo filter has been at it. */
  const sizes = new WeakMap(); const size = (f) => { let x = sizes.get(f); if (x === undefined) { let e = 0; for (let i = 0; i < f.length; i++) e += f[i] * f[i]; x = 10 * Math.log10(e / (f.length || 1) + 1e-10); sizes.set(f, x); } return x; };
  let usual = null; const level = (t) => { const l = []; let i = t.from; for (const f of t.frames) { if (i + f.length > t.first) l.push(size(f)); i += f.length; } l.sort((a, b) => b - a); return l.length > 4 ? l[4] : -100; };
  /** Where somebody as loud as they are begins, over our own voice; null: nobody. */
  const onset = (t) => { let i = t.from; let run = 0; for (const f of t.frames) { i += f.length; if (i <= t.first) continue; run = size(f) > usual - SOFT ? run + 1 : 0; if (run === 4) return i - 4 * f.length; } return null; };
  const theirs = (t, named = false) => !owner || own1.is(voice(t), named, t.last - t.first < ms(1500)); // of a sentence in which two spoke, what is left has to be theirs
  /** A few words right after a question of ours are the answer to it. */
  const answer = (text, t) => t.follows && !hangs(text) && text.trim().split(/\s+/).length < 4;
  const limit = (text, t) => (t.teach ? LIMITS.more : text && t.short === text ? ANSWERS : isStop(text) ? LIMITS.whole : hangs(text) ? waits.hangs : answer(text, t) ? Math.min(waits.more, LIMITS.more) : waits[heard(text, platform)] || waits.more);
  /** Where the speaker is to be heard, when others are too. Not while a name is still being listened for, and not in a sentence that is read out. */
  const beside = (t) => (t.mode === 'wake' || t.teach || t.first == null ? null : near.beside());
  function sound(t, until) {
    const by = beside(t); const first = by ? Math.max(t.first, at - by.from) : t.first == null ? t.start : t.first; const to = by && by.to ? Math.min(until, at - by.to + 2 * ms(FADE)) : until;
    const a = Math.max(0, first - ms(BEFORE) - t.from); const len = Math.max(0, to - t.from - a); const tail = Math.max(0, ms(AFTER) - Math.max(0, to - (t.last || to)));
    const head = Math.max(0, ms(BEFORE) - (first - t.from - a)); const out = new Float32Array(head + len + tail);
    let i = 0; for (const f of t.frames) { const s = Math.max(0, a - i); const e = Math.min(f.length, a + len - i); if (e > s) out.set(f.subarray(s, e), head + i + s - a); i += f.length; }
    if (owner && !t.teach) { const l = own1.others(out.subarray(head, head + len), t.seen || (t.seen = new Map()), t.from + a); t.mixed = l.length > 0; for (const [x, y] of l) for (let p = head + x; p < head + y; p++) out[p] = 0; } // what somebody else said in between is not theirs
    if (by) { // before them, after them and in their pauses it becomes still, softly, so that no word ends in a click
      const n = head + len; const up = (p, from, over) => Math.max(0, Math.min(1, (p - from) / over)); const place = (ago) => at - ago - t.from - a + head; const end = by.to ? place(by.to) : Infinity;
      for (let p = 0; p < Math.min(n, 3 * ms(FADE)); p++) out[p] *= up(p, 0, 2 * ms(FADE)); for (let p = Math.max(0, end); p < n; p++) out[p] *= 1 - up(p, end + ms(FADE), ms(FADE));
      for (const [x, y] of by.pauses) for (let p = Math.max(0, place(x)); p < Math.min(n, place(y)); p++) out[p] *= Math.max(1 - up(p, place(x), ms(FADE)), 1 - up(place(y), p, ms(FADE)));
    }
    return out;
  }
  /** When did the last new word come to the sentence? */
  const grown = (t) => { const w = flat(t.text); if (w !== t.words) { t.words = w; t.grew = t.upto; } };
  /** One recognition at a time; the newest wish waits. */
  async function ask(t) {
    if (running) { t.again = true; return; }
    if (t.call && (t.first == null || !t.on || (!t.call.read && at - t.first > ms(900))) && await other(t)) return;
    const to = at; t.asked = at; t.again = false; const t0 = clock(); t.apart = !!beside(t);
    running = (async () => { try { return String((await write(t.heard = sound(t, to))) || '').trim(); } catch (e) { emit({ kind: 'error', text: String((e && e.message) || e).slice(0, 200) }); return ''; } })();
    const text = await running; running = null; cost = Math.round(cost * 0.5 + (clock() - t0) * 0.5);
    if (turn !== t) { if (turn && turn.again) ask(turn); return; }
    const name = t.mode === 'wake' || t.teach ? null : called(text); t.text = name != null ? name : t.over ? without(text, t.over) : text; if (name != null) t.early = false; // the name may be said with the button down too
    t.upto = to; t.ms = clock() - t0; grown(t);
    if (t.mode !== 'wake' && t.text && !t.early && !(t.follows && !theirs(t))) emit({ kind: 'partial', id: t.id, text: t.text });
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
    running = (async () => { try { return String((await write(t.heard = sound({ ...t, frames: [...before.frames, ...t.frames.slice(before.twice)], from: before.from, first: before.first }, to))) || '').trim(); } catch (_) { return ''; } })();
    const text = await running; running = null; t.both = false; if (turn !== t || t.mode !== 'wake') { if (turn && turn.again) ask(turn); return; }
    const so = calledBoth(text); if (so && theirs(t)) { t.before = null; t.upto = to; ours(t, so); return; } settle();
  }
  /** The sentence that was being listened to is for us: it goes on as a turn of ours. */
  function ours(t, text) { t.id = `w${++made}`; t.mode = 'tap'; t.called = true; t.text = text; grown(t); if (t.on) t.start = at; emit({ kind: 'wake', id: t.id, ...(t.free ? { free: true } : {}), ...(t.work ? { work: true } : {}) }); if (t.on) emit({ kind: 'speech', id: t.id }); emit({ kind: 'partial', id: t.id, text }); settle(); }
  const covers = (t) => t.upto >= 0 && (t.last == null || t.upto >= t.last) && (t.apart || !beside(t)); // the text has everything that was said, and nothing that others said
  function done(t, why) { if (why !== 'nothing' && t.text && t.first != null && !t.teach) { const l = level(t); usual = usual == null ? l : usual * 0.6 + l * 0.4; }
    said = t.heard && !t.teach && why !== 'nothing' ? { id: t.id, sound: t.heard, till: at + ms(KEEP) } : null; turn = null; ring = []; kept = 0; vad.reset(); emit({ kind: 'final', id: t.id, text: why === 'nothing' ? '' : t.text, why, quiet: t.last == null ? null : Math.round(((at - t.last) * 1000) / RATE), ms: t.ms || 0, ...(t.teach && t.first != null ? { voice: Array.from(voice(t, true) || []), long: Math.round(((t.last - t.first) * 1000) / RATE) } : {}) }); }
  function settle() {
    const t = turn; if (!t) return;
    const quiet = t.last == null ? 0 : ((at - t.last) * 1000) / RATE;
    if (t.mode === 'wake') { overheard(t, quiet); return; }
    if (t.end && at >= t.end) t.closed = true; // what comes now is no longer part of it
    if (t.closed) { if (t.first == null) done(t, 'nothing'); else if (covers(t)) done(t, t.follows && !theirs(t) ? 'nothing' : 'released'); else if (!running) ask(t); return; }
    if (t.first == null) { if (at - t.start > ms(t.patience) && t.mode === 'tap') done(t, 'nothing'); else if (t.call && !t.call.read && !running && at - t.start > ms(500)) other(t); return; }
    if (at - t.start > ms(LONGEST)) { t.end = at; settle(); return; }
    // A voice goes on, and for as long as we would wait in silence not one word has come to the order: somebody else talks there, as loud as they are, or it is a noise. Nobody has to wait until the carriage is still.
    if (t.on && t.mode === 'tap' && !t.teach && !t.end && t.text && !t.early && t.upto - t.grew > 0.85 * ms(Math.max(waits.more, limit(t.text, t))) && !(t.follows && !theirs(t))) { done(t, 'silence'); return; }
    if (t.on || t.mode === 'hold' || t.end) return;
    if (!covers(t)) { if (!running) ask(t); return; }
    const pause = limit(t.text, t); if (quiet < pause || (t.room && pause >= LIMITS.more && quiet < YOUNG && near.young() && at - t.voice < ms(pause))) return;
    if (t.text && !t.early && !(t.follows && !theirs(t))) { done(t, 'silence'); return; }
    const n = fresh('tap', t.id, [], t.patience); n.start = t.start; n.called = t.called; n.follows = t.follows; n.teach = t.teach; turn = n; // only a noise, or somebody else in the room: go on listening
  }
  /** Hands-free: what was said is looked at here and goes nowhere, unless it is for us. */
  function overheard(t, quiet) {
    if (t.sure || t.both) return; const own = speaking != null ? speaking : t.own;
    if (own != null && usual != null && !t.cut && t.first != null) { const o = onset(t); if (o != null) { t.cut = true; if (o - ms(200) > t.first) { t.first = o - ms(200); t.asked = t.peeked = 0; } if (loudly !== own) { t.duck = true; emit({ kind: 'over', on: true }); } } } // somebody speaks over us: what was heard before them is ours
    if (own != null) { // our own voice is in the room, and what comes back of it is no order. Theirs is: a stop word, the name with what follows it, and in the middle of a talk any words that are not ours. None of them has to wait for silence.
      if (t.upto > (t.peeked || 0) && t.text) {
        t.peeked = t.upto; const st = hasStop(own) ? '' : hasStop(t.text) ? t.text : t.cut && !t.on ? nearStop(t.text) : ''; if (st) { turn = null; emit({ kind: 'stop', text: st }); return; }
        const so = called(t.text); if (so != null && !(called(own) != null && (!so || echoes(so, own))) && theirs(t, true)) { t.own = null; t.over = own; ours(t, so); return; }
        if (open && so == null && !calledOther(t.text) && (usual == null ? notOurs(t.text, own) >= (t.on ? 3 : 2) : t.cut && notOurs(t.text, own, 0.8) >= 1 && t.text.split(/\s+/).length >= (t.on ? 3 : 2)) && theirs(t)) { t.own = null; t.over = own; t.free = true; ours(t, without(t.text, own)); return; }
      }
      if (!t.on && covers(t)) { turn = null; if (t.duck) { loudly = own; emit({ kind: 'over', on: false }); } } else if (!running && (!t.on || at - Math.max(t.asked, t.first) > ms(open ? 600 : 800))) ask(t);
      return;
    }
    if (t.on) {
      if (t.upto > (t.peeked || 0)) { // the look from a moment ago is there: called by name? Then the sentence goes on as a turn of ours, from what follows the name.
        t.peeked = t.upto; const so = called(t.text);
        if (so != null && theirs(t, true)) { t.id = `w${++made}`; t.mode = 'tap'; t.called = true; t.start = at; t.text = so; grown(t); emit({ kind: 'wake', id: t.id }); emit({ kind: 'speech', id: t.id }); if (so) emit({ kind: 'partial', id: t.id, text: so }); return; }
      }
      if (!running && t.before && !t.half && at - t.first > ms(1200)) { together(t); return; }
      if (!running && at - Math.max(t.asked, t.first) > ms(Math.max(PEEK, cost * 15))) ask(t);
      return;
    }
    if (quiet < LOOK) return;
    if (!covers(t)) { if (!running) ask(t); return; }
    const { text } = t; const rest = called(text);
    if (aloneStop(text) || mine.stop.has(flat(text))) { turn = null; emit({ kind: 'stop', text }); return; } // "Stock it": while a job runs it can mean nothing else
    // The page scrolls by itself, and one word changes that; or everything that is said is written down. Neither needs the name. Where their voice is known, only theirs counts for the writing.
    if (rest == null && onward === 'roll' && (paceOf(text) || mine.pace.has(flat(text)))) { turn = null; emit({ kind: 'onward', text }); return; }
    // A dictation is thought up while it is spoken: a comma, or a breath, does not end a piece, unless it has become long. "New line" is taken at once.
    if (rest == null && onward === 'write' && text && quiet < (piece(text) ? LIMITS.whole : at - t.first > ms(15000) ? 450 : hangs(text) ? LIMITS.hangs : LIMITS.more)) return;
    if (rest == null && onward === 'write' && text && !(owner && !theirs(t))) { turn = null; emit({ kind: 'onward', text }); return; }
    if (rest == null && t.before) { if (!running) together(t); return; }
    // While a job runs, what the user adds to it needs no name. That takes a voice to compare with: without one it stays with the name, or everybody in the room would steer the job.
    if (rest == null && atWork && owner && t.last - t.first >= ms(ADDED) && text.split(/\s+/).length > 1 && !calledSomebody(text) && theirs(t)) { t.free = t.work = true; ours(t, text); return; }
    if (rest == null) { turn = null; if (text) emit({ kind: 'passed' }); if (t.last - t.first <= ms(SHORT)) former = { frames: t.frames, from: t.from, first: t.first, last: t.last }; return; } // that someone spoke, never what
    if (!theirs(t, true)) { turn = null; emit({ kind: 'stranger' }); return; } // called by name, but not by the voice it answers to
    const id = `w${++made}`; emit({ kind: 'wake', id });
    // The same sentence goes on as a turn of ours, or, after the name alone, the next one does.
    if (rest) { t.mode = 'tap'; t.id = id; t.called = true; t.text = rest; emit({ kind: 'partial', id, text: rest }); settle(); } else turn = fresh('tap', id, t.frames.slice(-8));
  }

  /** The name was heard by its sound: what was said after it goes on as a turn of ours, and only that is written down. */
  function named(t, end, clear) {
    if (!theirs(t, true)) { t.deaf = true; emit({ kind: 'stranger' }); return; }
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
  /** The call comes in the middle of what is heard: others have been talking all the time, in a train, or on television. There the sound alone does not count. Only that moment is written down, and the name has to stand in it. */
  async function amid(t, begin, end) {
    t.sure = true; while (running) await running; if (turn !== t) return;
    running = (async () => { try { return String((await write(sound({ ...t, first: Math.max(t.from, begin) }, Math.min(at, end + ms(120))))) || '').trim(); } catch (_) { return ''; } })();
    const text = await running; running = null; t.sure = false; if (turn !== t || t.mode !== 'wake') { if (turn && turn.again) ask(turn); return; }
    if (called(text) != null && !calledOther(text)) { near.begin(); named(t, end, true); } settle();
  }
  /** Others were talking already, and now somebody nearer speaks up: what they say begins here, and is heard as if it had been still. Right before it somebody may have called already, so a short sentence is kept with it. */
  function rise(t, from) {
    const old = []; const own = []; let i = t.from; for (const f of t.frames) { i += f.length; (i > from - ms(200) ? own : old).push(f); }
    const n = fresh('wake', '', own); n.first = Math.max(n.from, from); n.last = at; n.on = n.rose = true; if (from - t.first < ms(SHORT)) n.before = { frames: old, from: t.from, first: t.first, twice: 0 };
    const s = spot(); if (s) s.reset(); turn = n; return n;
  }
  /** Is that the user's own name? Only while nobody has called yet and the app itself is silent. */
  function listen(t, frames) { const s = !t.deaf && !t.sure && t.own == null && speaking == null && spot(); if (!s) return; for (const f of frames) { const call = s.hear(f); if (!call) continue; const end = Math.min(at, at - call.end + ms(60)); if (at - call.begin - (t.first == null ? at : t.first) < ms(SOON)) sure(t, end); else amid(t, at - call.begin, end); return; } }

  function frame(samples) {
    at += samples.length; if (said && at > said.till) said = null; let on = vad.accept(samples); near.hear(samples, on); let t = turn;
    if (t && t.closed) { settle(); return; }
    if (former && (t || !wake || speaking != null || at - former.last > ms(NEXT_TO))) former = null;
    if (!t && !(wake && on)) { if (former) former.frames.push(samples); ring.push(samples); kept += samples.length; while (kept - ring[0].length > ms(BEFORE)) kept -= ring.shift().length; return; }
    let news = [samples]; if (!t) { t = turn = fresh('wake', '', ring); near.begin(); t.from -= samples.length; if (former) { t.before = { ...former, twice: ring.length }; former = null; } news = [...ring, samples]; ring = []; kept = 0; const s = spot(); if (s) s.reset(); }
    t.frames.push(samples); const up = t.mode === 'wake' && near.rose(); if (up && !t.sure && !t.both && t.first != null && t.own == null && speaking == null && !onward && at - up - t.first > ms(400)) { t = rise(t, at - up); news = t.frames; }
    if (t.mode === 'wake') while (t.first != null && at - t.from > ms(speaking != null ? 4000 : onward === 'write' ? LONGEST : WINDOW)) { t.before = null; t.from += t.frames.shift().length; t.first = Math.max(t.first, t.from); }
    if (on) t.voice = at; const room = on && (t.mode !== 'wake' || t.rose) && !t.teach && near.only(); if (room) { on = false; t.room = true; } // somebody speaks there, but not the one who spoke to us
    if (on) { t.room = false; if (t.first == null) { t.first = at - samples.length; if (t.mode !== 'wake') emit({ kind: 'speech', id: t.id }); } t.last = at; t.on = true; if (!t.near && t.mode !== 'wake' && !t.teach && (t.called || t.mode === 'hold' || near.clear())) { t.near = true; emit({ kind: 'near', id: t.id }); } } // that is meant for us: they called the name, hold the button, or spoke up in a room that was stiller; a television that was there already is not
    else if (t.on) { t.on = false; t.last = Math.max(t.first, at - (room ? near.silent() : ms(HANG))); if (t.name && t.last - t.name < ms(TAIL)) { t.first = t.last = null; return; } if (t.mode !== 'wake' && !covers(t) && !(running && t.asked >= t.last)) ask(t); }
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
    begin(mode, id, patience) {
      if (!turn && !wake) { vad.reset(); near.reset(); ring = []; kept = 0; }
      // A job ends, or a question comes up, in the middle of what somebody is saying: their sentence goes on whole. "Not to Robert, to Lena" began while it worked, the job ended, and only its last word was heard.
      const was = patience && turn && turn.mode === 'wake' && turn.first != null && turn.own == null && speaking == null && (turn.on || at - turn.last < ms(LOOK)) ? turn : null; if (!was) near.begin();
      turn = fresh(mode === 'hold' ? 'hold' : 'tap', id, was ? was.frames : ring, patience || NOTHING); turn.follows = !!patience; ring = []; kept = 0;
      if (was) { Object.assign(turn, { first: was.first, last: was.last, on: was.on, voice: was.voice, early: at - was.first > ms(EARLY) }); emit({ kind: 'speech', id }); }
    },
    /** A sentence read out to learn the voice and the name by: it is written down as it was said, and its voice comes with the end. */
    teach(id) { this.begin('tap', id, 15000); turn.follows = false; turn.teach = true; },
    /** The name it answers to, and how the model writes it. */
    name: nameIs,
    /** Answer to this voice only, or to everybody (null). A stop word counts from anybody. */
    owner(voice, usual) { owner = Array.isArray(voice) && voice.length ? Float32Array.from(voice) : null; own1.set(owner, usual); },
    /** The key is still down: pauses no longer end the turn. */
    hold(id) { if (turn && turn.id === id && turn.mode === 'tap') turn.mode = 'hold'; },
    /** How many seconds somebody may think in the middle of an order. */
    patience(sec) { waits = pauses(sec); },
    /** These words are all that was asked for: when nothing follows them, it need not wait as long. */
    enough(id, text) { if (turn && turn.id === id) turn.short = text; },
    /** The key was let go: a moment more for the last sound, then the end. */
    release(id) { if (turn && turn.id === id && !turn.end) turn.end = at + ms(turn.on ? 120 : 1); },
    /** No more sound will come: end now. */
    finish(id) { if (turn && turn.id === id) { turn.end = at; settle(); } },
    /** The order of a moment ago could not be done as it was read: how else does its sound read? Nothing is heard anew, and it is asked for once. */
    async readings(id) {
      const s = said && said.id === id ? said : null; said = null; const texts = [];
      if (s) for (const [before, after, floor] of SHAPES) {
        while (running) await running; const x = new Float32Array(ms(before) + s.sound.length + ms(after)); x.set(s.sound, ms(before)); let q = 1; for (let i = 0; i < x.length; i++) { q = (Math.imul(q, 1103515245) + 12345) >>> 0; x[i] += ((q >>> 16) / 65536 - 0.5) * 2 * floor; }
        running = (async () => { try { return String((await write(x)) || '').trim(); } catch (_) { return ''; } })(); const text = await running; running = null; const name = called(text); const so = name == null ? text : name; if (so && !texts.includes(so)) texts.push(so); if (turn && turn.again) ask(turn);
      }
      emit({ kind: 'readings', id, texts });
    },
    cancel(id) { if (turn && (!id || turn.id === id) && turn.mode !== 'wake') { turn = null; vad.reset(); } },
    wake(on) { wake = !!on; former = null; if (!wake && turn && turn.mode === 'wake') turn = null; ring = []; kept = 0; },
    /** A job runs, and the user may add to it without the name. */
    work(on) { atWork = !!on; },
    /** Something goes on until they say so: 'roll' or 'write', or '' when nothing does. */
    onward(what) { onward = String(what || ''); },
    /** Their own words for a stop and for another pace. */
    words(w) { mine = { stop: new Set((w && w.stop) || []), pace: new Set((w && w.pace) || []) }; },
    /** The app itself is talking (its words), or not (null). */
    speaking(text, free = false) { speaking = text == null ? null : String(text); open = speaking != null && !!free; if (speaking == null) loudly = null; if (turn && turn.mode === 'wake' && speaking != null) turn.own = speaking; },
    state: () => ({ turn: turn && { id: turn.id, mode: turn.mode }, wake, sound: (turn ? turn.frames.length + (turn.before ? turn.before.frames.length : 0) : 0) + ring.length + (former ? former.frames.length : 0) }),
  };
}
module.exports = { createEars, RATE, LIMITS, PATIENCE, pauses };
