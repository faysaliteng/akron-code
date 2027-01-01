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
const { flat, piece, paceOf, isStop, aloneStop, hasStop, theirStop, stopAside, saysStop, called, calledOther, calledLike, calledSomebody, calledBoth, nameIs, echoes, notOurs, without, nearStop, hangs } = require('../call');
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
const BRIEF = 1500; const BARE = 1000; const STOPPER = 190; const GOES_ON = 800; const MOMENT = 1100; const WORD = 700; const CALLED = 1300; const HURRY = 350; const WRITTEN = 650; const SLOW = 450; const LULL = 130; const JUST = 480; const PAUSED = 160; const STANDS = 12; const CLOSER = 7; const AS_LOUD = 3; const AT_JOB = 5000; const AHEAD = 1000; const AWAY = 10; const ALONE = 1600; // a stop is looked for in the last moments, so often while somebody speaks; so long is "stop" alone at most, and a sentence that goes on for so long behind it was another one
const ECHO = 400; const OVER = 4; const SOFT = 12; // dB below their usual loudness: softer than that it is what comes back of our own voice
const EARLY = 2000; // the app begins to listen for an answer while somebody is speaking: a sentence that began longer ago than this was no answer, and counts only when it calls the name
const NOTHING = 7000; const LONGEST = 60000; const WINDOW = 12000; // no word at all; one turn; what is kept of a sentence nobody called us in

/**
 * @param {object} o
 * @param {object} o.vad        { accept(samples) → is someone speaking, reset() }
 * @param {function} o.write    async (Float32Array) → text
 * @param {function} o.emit     (event): speech, partial, final, wake
 * @param {function} [o.who]    (Float32Array) → the voice as a row of numbers of length 1, or null: to answer only to the user's own voice
 * @param {function} [o.spot]  () → { hear(samples) → { begin, end }: how many samples ago the greeting began and the user's own name was over, or null; reset() }, or null: hears the name by its sound
 * @param {function} [o.stopper] () → { is(samples) → was that "stop", by its sound }, or null
 * @param {string} [o.platform]
 * @param {function} [o.clock]  ms, for the cost of the recogniser
 */
function createEars({ vad, write, emit, who = null, spot = () => null, stopper = () => null, platform = process.platform, clock = () => Date.now() }) {
  let turn = null; let wake = false; let speaking = null; let open = false; let atWork = false; let job = false; let hushed = 0; /* until when our own voice may still be in the room */ let onward = ''; let mine = { stop: new Set(), pace: new Set() }; let loudly = null; let at = 0; // samples since the start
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
  /** How loud we ourselves come back into the microphone: the loudest moments of the last seconds in which only we spoke, without the last third of one, in which somebody may just have begun, and without the very loudest few: a word of theirs that nobody noticed. */
  let back = []; const measure = (f) => { if (speaking != null && !(turn && turn.cut)) { back.push(size(f)); if (back.length > 250) back.shift(); } };
  const ours1 = () => { if (back.length <= 60) return null; const l = []; for (let i = 3; i < back.length - 11; i++) l.push(Math.min(back[i], back[i - 1], back[i - 2], back[i - 3])); l.sort((a, b) => b - a); return l[Math.floor(l.length * 0.04)]; };
  /** So loud is somebody who speaks over us; null: not known yet, for nobody has spoken and we have only just begun. */
  const soft = () => { const o = ours1(); return o != null && usual != null && o + OVER <= usual - SOFT; }; // we hardly come back: what is not louder than that is not read all the time
  const floor = () => { const o = ours1(); return o == null ? null : usual == null ? o + OVER : Math.max(usual - SOFT, o + OVER); };
  /** Where somebody as loud as they are begins, over our own voice; null: nobody. */
  const onset = (t, least) => { let i = t.from; let run = 0; for (const f of t.frames) { i += f.length; if (i <= t.first) continue; run = size(f) > least ? run + 1 : 0; if (run === 4) return i - 4 * f.length; } return null; };
  /** Until when somebody as loud as they are was heard, over our own voice; 0: nobody. */
  const loudest = (t) => { let i = t.from; let z = 0; for (const f of t.frames) { i += f.length; if (i > t.first && size(f) > t.floor) z = i; } return z; };
  const theirs = (t, named = false) => !owner || own1.is(voice(t), named, t.last - t.first < ms(1500)); // of a sentence in which two spoke, what is left has to be theirs
  /** A few words right after a question of ours are the answer to it. After a job nothing was asked, and who calls the name begins something of their own: there a pause may be as long as anywhere else. */
  const answer = (text, t) => t.asks && !t.named && !hangs(text) && text.trim().split(/\s+/).length < 4;
  const limit = (text, t) => (t.teach ? LIMITS.more : text && t.short === text ? ANSWERS : isStop(text) ? (t.halts ? 1 : LIMITS.whole) : hangs(text) ? waits.hangs : answer(text, t) ? Math.min(waits.more, LIMITS.more) : waits[heard(text, platform)] || waits.more);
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
  /** It was heard by its sound, it was short, and the speech model made something else of it: "So.", "100.", "Isto aqui." What begins with a clear "stop" is taken by its words: "stop music" is something else. */
  /** Where others talk on, and far softer than who gave the order, a word of theirs that only sounds like "stop" is none. One that is written down as "stop" counts, whoever says it. */
  const theirTalk = (t) => !!t.among && usual != null && level(t) < usual - AWAY;
  const unlike = (x) => { const w = flat(x).replace(/\s+/g, ''); return /^[a-z]+$/.test(w) && !/[stpdbz]/.test(w); }; // "Okay.", "No.", "Hey.": not one sound of "stop" is in it, so it was written down as what it is
  const bare = (t) => { if (unlike(t.text) || !t.halts || !t.text || t.first == null || t.last - t.first > ms(BARE) || calledSomebody(t.text) || called(t.text) != null || theirTalk(t)) return false; const n = t.text.trim().split(/\s+/).length; return n === 1 || (n === 2 && t.mode === 'wake' && !/^stop\b/i.test(t.text)); };
  /** Was "stop" among the last words, by its sound? Then the hands rest at once, while it is still being written down. */
  let dear = 0; function halting(t, sure = false) { if (sounds(t, sure)) { t.halts = true; emit({ kind: 'halt', on: true }); } }
  function sounds(t, sure, over = false) {
    const s = stopper(); if (!s) return false; t.looked = at; const x = lately(t, Math.max(t.first - ms(BEFORE), at - ms(BRIEF), t.haltAt || 0), over);
    const t0 = clock(); const is = s.is(x, sure); dear = Math.round(dear * 0.5 + (clock() - t0) * 0.5); if (is) t.haltAt = at; return is;
  }
  /** The last moments of what is heard. `over`: somebody speaks over our own voice, and what is as soft as that when it comes back is left out, or the two would be read as one sentence. */
  function lately(t, from, over) {
    const l = []; let i = t.from; for (const f of t.frames) { if (i + f.length > from) l.push(f); i += f.length; } const loud = l.map((f) => !over || size(f) > t.floor); const gain = l.map((_, n) => (loud.slice(Math.max(0, n - 3), n + 4).some(Boolean) ? 1 : 0)); // a word begins and ends softly
    const x = new Float32Array(l.reduce((n, f) => n + f.length, 0)); let p = 0; l.forEach((f, n) => { const was = n ? gain[n - 1] : gain[n]; for (let k = 0; k < f.length; k++) x[p + k] = f[k] * (was + (gain[n] - was) * Math.min(1, k / 128)); p += f.length; }); return x;
  }
  /**
   * "Stop", said over our own voice: the hands rest, and only that moment is read. In the whole sentence the speech model follows the one who speaks longer, and that is us.
   * Once we are left out of it, one short word that sounded like "stop" was one, whatever the model made of it.
   */
  async function hark(t, unsure = false, room = null, whole = false, late = false) {
    const spoke = room && goesBefore(t, room); const from = room ? room.begin - ms(100) : Math.max(t.first - ms(BEFORE), whole ? 0 : at - ms(MOMENT)); const alone = t.cut; const l = lately(t, from, alone || !!room); const asItCame = room ? [100, 250].map((n) => lately(t, room.begin - ms(n), false)) : []; /* what was taken away as too soft may have been the soft s of "stop" */ const x = new Float32Array(l.length + ms(AFTER)); x.set(l); const to = at; t.harks = true; if (job && !unsure && !t.halts) { t.halts = true; emit({ kind: 'halt', on: true }); } while (running) await running; if (turn !== t) return;
    running = (async () => { try { return String((await write(x)) || '').trim(); } catch (_) { return ''; } })();
    const text = await running; running = null; t.harks = false; if (turn !== t) { if (turn && turn.again) ask(turn); return; }
    if (room) { const so = called(text); const what = so == null ? text : so; const s = stopper(); const behind1 = spoke || (t.byname && room.begin - t.byname < ms(BRIEF)); const open1 = !unlike(text) || behind1; /* right behind the name a short word that sounds like it is one, whatever was written down */ if (so === '') t.byname = room.end; if (aloneStop(what) || nearStop(what) || (room.short && so == null && text.split(/\s+/).length === 1 && flat(text).length <= 6 && !calledSomebody(text) && (usual == null || asLoud(room)) && s && (((open1 || !late) && s.is(l, true)) || (behind1 && t.halts && asItCame.some((q) => s.is(q, true))) /* only there: in the talk of others "nobody" and "stand" sound like it too */))) { stopped(t); return; } if (so === '' && t.halts && t.on) { t.haltAt = at; t.read = room.end; return; } if (text) t.other = room.end; if (t.halts && !((behind1 || so === '') && t.haltAt > to)) goOn(t); /* not when it sounded like "stop" behind the name only after this had been given to be read */ settle(); return; } // "Alex, stop." is one as well; and after "Alex." comes what they want: the hands go on resting for a moment
    const own = t.own || speaking || ''; const st = whole ? (aloneStop(text) ? text : '') : theirStop(text, own, alone) || (nearStop(text) || (alone && !unsure && text && !hasStop(text) && text.split(/\s+/).length === 1 && !calledSomebody(text) && !saysStop(own)) ? 'Stop.' : '');
    if (st && !((open || t.over) && !aloneStop(st))) { if (!holds(t, st, to)) stopped(t, st); return; } if (t.halts) goOn(t);
    if (whole && open && t.mode === 'wake' && text.split(/\s+/).length > 1 && notOurs(text, own, 1) >= 1 && theirs(t)) { t.own = null; t.over = own; t.free = true; ours(t, without(t.text, own)); return; } settle();
  }
  /**
   * Others talk on, so it never gets silent, and "stop" stands in there as one short word, louder than they are. Its loudness shows where it begins and ends. { floor, end, alone }.
   * `near`: somebody about as loud as who gave the orders. The hands do not rest at every word of a television that sounds like it.
   */
  function word(t, to = at) {
    const l = []; let i = t.from; for (const f of t.frames) { i += f.length; if (i > to) break; if (i > Math.max(t.first, to - ms(CALLED + 500))) l.push([i, size(f), f.length]); } const loud = l.filter((x) => x[0] > to - ms(MOMENT)).map((x) => x[1]).sort((a, b) => b - a); if (loud.length < 4) return null; const top = Math.max(loud[3], loud[1] - 6); // a word as short as "stop" has only two or three loud moments, and measured by its soft end it would never be over while others talk
    let first = null;
    for (const [under, still] of [[STANDS, 4], [CLOSER, 8]]) { // the others may run into it, or say something softer right behind it: then only what is nearly as loud as they are counts, and the pause before it has to be longer
      const floor = top - under; let z = l.length - 1; while (z > 0 && l[z][1] <= floor) z--; let a = z; let gap = 0; let most = -Infinity; for (let k = z; k >= 0 && gap < still; k--) if (l[k][1] > floor) { a = k; gap = 0; most = Math.max(most, l[k][1]); } else gap++;
      const long = l[z][0] - l[a][0] + l[a][2]; const whole = a > 0 || l[0][0] - l[0][2] <= t.first; const w = { top, floor, begin: l[a][0] - l[a][2], end: l[z][0], alone: whole && long <= ms(CALLED), short: whole && long <= ms(WORD), most }; // whole: its beginning is in what was looked at
      if (w.alone && most >= top - AS_LOUD) return w; first = first || w;
    }
    return first;
  }
  /**
   * Who has called the name speaks the order too, about as loud. Where softer voices have been talking all the while, in a train or on television, they are not it, and the order begins with the
   * first words that are loud enough. In a room that was still anybody may be as soft as they like.
   */
  function awaits(n, loud) { if (loud == null || n.teach) return; const o = near.others(loud); n.others = o; near.know(o); if (o == null) { near.sole(); return; } const now = near.others(loud, 250); n.least = now == null ? loud - AWAY : Math.min(loud - 5, Math.max(loud - AWAY, now + 3)); n.mine = false; } // whoever talked just now is measured more exactly
  const called1 = (frames) => { const l = frames.map(size).sort((a, b) => b - a); return l.length > 4 ? l[4] : null; };
  /** As loud as who gave the orders. A word is too short for many loud moments, so its loudest counts. */
  const asLoud = (w) => usual != null && w.most >= usual - 6;
  /** Right before this word stands one other, as loud as the orders, and before that one nothing as loud: that may be the name, which nobody has read yet. In the middle of a sentence it is none. */
  const goesBefore = (t, w) => { if (usual == null) return false; let i = t.from; let n = 0; let more = 0; for (const f of t.frames) { i += f.length; if (size(f) < usual - 6 || i > w.begin - ms(60)) continue; if (i > w.begin - ms(900)) n++; else if (i > w.begin - ms(2400)) more++; } return n > 2 && more < 2 && w.begin - t.from >= ms(1000); };
  /** How long before the end of what was written down were they heard last, as loud as the orders are? 0 when nobody knows. */
  const since = (t) => { if (usual == null) return 0; let i = t.from; let z = 0; for (const f of t.frames) { i += f.length; if (i > t.upto) break; if (size(f) >= usual - AWAY) z = i; } return z ? t.upto - z : 0; };
  const near1 = (t) => { if (usual == null) return true; const w = word(t); return !!w && w.top >= usual - AWAY; };
  /** That was a stop, and this turn is over with it. Whoever had called before it has a turn of their own, and it is told which. */
  const stopped = (t, text = 'Stop.') => { learn(t); turn = null; emit({ kind: 'stop', text, ...(t.mode === 'wake' ? {} : { id: t.id }) }); };
  /**
   * In the middle of a talk, where an order needs no name: it is a stop word so far, and they are still speaking, louder than we are. "Cancel" may be the beginning of "cancel my appointment", and that is an order which has to stay whole. The hands rest
   * and our voice has stepped back already. They fall silent: that was it, at once (in "stop the music" it is quiet for 100 ms behind the first word, measured with nine voices). The next look shows more words: it was none. Somebody else is as loud: not for longer than a moment. `to`: until where it was read.
   */
  function holds(t, st, to) {
    const own = speaking != null ? speaking : t.own; if (own == null || !open || !t.cut || flat(st).split(' ').length > 1) return false; const l = loudest(t); if (l <= to + ms(PAUSED) && at - l >= ms(LULL)) return false; if (t.since && at - t.since > ms(GOES_ON)) return false;
    if (!t.since) t.since = at; t.held = to; t.holds = st; if (job && !t.halts) { t.halts = true; t.haltAt = at; emit({ kind: 'halt', on: true }); } return true;
  }
  /** Nobody has given an order yet since the microphone opened: then who said the stop tells how loud they are, for what follows it. */
  const learn = (t) => { if (usual == null && t.first != null && speaking == null && t.own == null) usual = level(t); };
  const goOn = (t) => { t.halts = false; emit({ kind: 'halt', on: false }); };
  /** They have just fallen silent. A stop word and the name are heard by their sound, at once: the hands rest and the window looks up while the sentence is still being written down. */
  function fell(t) {
    if (speaking != null || t.own != null || t.teach) return; if (job && !t.halts) { halting(t, true); if (!t.halts && cost > SLOW && t.last - t.first <= ms(CALLED + 300) && lastly(t)) { t.halts = true; t.haltAt = at; emit({ kind: 'halt', on: true }); } } // "Alex, stop." as a whole does not sound like it, its last word does
    if (t.mode !== 'wake' || t.deaf || t.sure || t.both) return; const s = spot(); const call = s && s.now ? s.now() : null; if (call) noticed(t, call);
    if (t.halts && !t.sure && !running && t.last - t.first <= ms(CALLED)) ask(t); // a longer one: the last word comes first, by itself
  }
  /** When did the last new word come to the sentence? */
  const grown = (t) => { const w = flat(t.text); if (w !== t.words) { t.words = w; t.grew = t.upto; } };
  /** How long has a voice gone on since then without a new word? A pause in which they think is none of it: whoever speaks on after it is not cut off in that moment. */
  const wordless = (t) => t.upto - t.grew - (t.rests || []).reduce((n, [a, b]) => n + (goesOn(t, a, b) ? Math.max(0, Math.min(b, t.upto) - Math.max(a, t.grew)) : 0), 0);
  /** Is it they who speak on after the pause from a to b? Somebody else who begins just then, and softer, does not keep their order open. */
  const goesOn = (t, a, b) => { const x = []; const y = []; let i = t.from; for (const f of t.frames) { i += f.length; if (i <= a) x.push(size(f)); else if (i > b) y.push(size(f)); } const fifth = (l) => l.sort((p, q) => q - p)[4]; return x.length < 5 || y.length < 5 || fifth(y) >= fifth(x) - 8; };
  /**
   * While a job runs and others talk, only their last seconds are kept and read, so that a stop is not kept waiting. But what nobody has read yet stays: the name may stand in it, and on a slow computer an order said in one
   * breath was lost with it. Where a part hears the name by its sound, that goes for the beginning only. `latest`: so long at most until somebody who goes on speaking is looked at again.
   */
  const short = (t) => job && !owner && speaking == null && t.own == null && onward !== 'write'; const read = (t) => t.upto >= 0 && (!!spot() || t.from < t.upto - ms(AHEAD)); const latest = (t) => (!short(t) ? WINDOW - AHEAD : t.upto < 0 || !spot() ? AT_JOB - AHEAD : Infinity);
  /** One recognition at a time; the newest wish waits. */
  async function ask(t) {
    if (running) { t.again = true; return; }
    if (t.call && (t.first == null || !t.on || (!t.call.read && at - t.first > ms(900))) && await other(t)) return;
    const to = at; const over1 = !t.on; t.asked = at; t.again = false; const t0 = clock(); t.apart = !!beside(t);
    running = (async () => { try { return String((await write(t.heard = sound(t, to))) || '').trim(); } catch (e) { emit({ kind: 'error', text: String((e && e.message) || e).slice(0, 200) }); return ''; } })();
    const text = await running; running = null; cost = Math.round(cost * 0.5 + (clock() - t0) * 0.5);
    if (turn !== t) { if (turn && turn.again) ask(turn); return; }
    // They got louder in the middle of it, and the name stood in one of the two parts. Not in the louder one: then what came before it is theirs as well, and is part of the order. Else it was somebody else.
    if (t.old && t.mode !== 'wake') { const { frames, from, first, twice } = t.old; t.old = null; if (called(text) == null) { t.frames = [...frames, ...t.frames.slice(twice)]; t.from = from; t.first = first; near.join(at - first); ask(t); return; } }
    let name = t.mode === 'wake' || t.teach ? null : called(text); if (name == null && t.byName) name = calledLike(text); t.text = name != null ? name : t.over ? without(text, t.over) : text; if (t.over && t.cut && name == null && t.last - t.first <= ms(WORD + 300) && !aloneStop(t.text) && aloneStop(stopAside(t.text, t.over))) t.text = 'Stop.'; /* "no no stop", and a word or two of ours before it */ if (bare(t)) t.text = 'Stop.'; if (name != null) { t.early = false; t.named = true; } // the name may be said with the button down too
    t.upto = to; t.ms = clock() - t0; grown(t);
    // The word was over when it was given to be read, it sounded like "stop", and it is written down as that. On a slow or busy computer somebody else has begun to talk meanwhile: that takes nothing back.
    if (job && over1 && t.mode === 'wake' && t.halts && to >= t.haltAt && speaking == null && t.own == null && aloneStop(t.text)) { const said1 = t.text; learn(t); turn = null; emit({ kind: 'stop', text: said1 }); return; }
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
    const so = calledBoth(text); if (so && theirs(t)) { if (t.rose) t.old = before; t.before = null; t.upto = to; ours(t, so); return; } if (!so && !t.on && aloneStop(text)) { turn = null; emit({ kind: 'stop', text }); return; } settle(); // "Wait." "Stop."
  }
  /** The sentence that was being listened to is for us: it goes on as a turn of ours. */
  function ours(t, text) { t.id = `w${++made}`; t.mode = 'tap'; t.called = true; t.text = text; grown(t); if (t.on) t.start = at; emit({ kind: 'wake', id: t.id, ...(t.free ? { free: true } : {}), ...(t.work ? { work: true } : {}) }); if (t.on) emit({ kind: 'speech', id: t.id }); emit({ kind: 'partial', id: t.id, text }); settle(); }
  const covers = (t) => t.upto >= 0 && (t.last == null || t.upto >= t.last) && (t.apart || !beside(t)); // the text has everything that was said, and nothing that others said
  function done(t, why) { if (t.halts && !isStop(t.text)) goOn(t); if (why !== 'nothing' && t.text && t.first != null && !t.teach) { const l = level(t); usual = usual == null ? l : usual * 0.6 + l * 0.4; }
    said = t.heard && !t.teach && why !== 'nothing' ? { id: t.id, sound: t.heard, till: at + ms(KEEP) } : null; turn = null; ring = []; kept = 0; vad.reset(); emit({ kind: 'final', id: t.id, text: why === 'nothing' ? '' : t.text, why, quiet: t.last == null ? null : Math.round(((at - t.last) * 1000) / RATE), ms: t.ms || 0, ...(t.teach && t.first != null ? { voice: Array.from(voice(t, true) || []), long: Math.round(((t.last - t.first) * 1000) / RATE) } : {}) }); }
  /** The last word alone, by its sound, and strictly. For a computer that needs a second or more to write it down: the job would go on for so long after they said stop. */
  function plain(t, w = word(t)) { const s = w && w.alone && stopper(); if (!s) return false; const was = t.floor; t.floor = w.floor; const is = s.is(lately(t, Math.max(w.begin - ms(100), w.end - ms(WORD + 100)), true), true); t.floor = was; return is; }
  /** "Alex, stop.": behind the name one short word. "Start over" is longer. */
  function lastly(t) { if (t.plain !== t.last) { t.plain = t.last; const w = word(t); t.plainly = !!w && w.short && w.end - w.begin <= ms(JUST) && plain(t, w); } return t.plainly; }
  /** One short word that sounds like "stop", alone or behind the name, and then silence. The hands rest already. A quick computer has written it down in a moment, and its words decide. A slow one needs two seconds for that, and the job would hang for so long: there the sound decides at once. */
  /** It has been written down already, and was another word: "Okay." Then a sound that is only a little like "stop" ends no job. */
  const other1 = (t) => (t.other != null && t.last <= t.other + ms(PAUSED)) || (!!t.text && !isStop(t.text) && (t.upto || 0) >= t.last - ms(PAUSED) && t.text.split(/\s+/).length <= 2);
  const hurried = (t, quiet) => job && t.halts && !t.on && !t.teach && t.first != null && speaking == null && t.own == null && quiet >= (cost > SLOW ? HURRY : WRITTEN) && !covers(t) && !theirTalk(t) && (!other1(t) || plain(t)) && (t.last - t.first <= ms(t.sure ? CALLED : WORD) || (cost > SLOW && t.last - t.first <= ms(CALLED + 300) && lastly(t)));
  function settle() {
    const t = turn; if (!t) return;
    const quiet = t.last == null ? 0 : ((at - t.last) * 1000) / RATE;
    if (hurried(t, quiet)) { stopped(t); return; }
    if (t.mode === 'wake') { overheard(t, quiet); return; }
    if (t.end && at >= t.end) t.closed = true; // what comes now is no longer part of it
    if (t.closed) { if (t.first == null) done(t, 'nothing'); else if (covers(t)) done(t, t.follows && !theirs(t) ? 'nothing' : 'released'); else if (!running) ask(t); return; }
    if (t.first == null) { if (at - t.start > ms(t.patience) && t.mode === 'tap') done(t, 'nothing'); else if (t.call && !t.call.read && !running && at - t.start > ms(500)) other(t); return; }
    if (at - Math.max(t.start, t.first) > ms(LONGEST)) { t.end = at; settle(); return; } // from their first word on: whoever looks for a card for a minute and then speaks has only just begun
    // A voice goes on, and for as long as we would wait in silence not one word has come to the order: somebody else talks there, as loud as they are, or it is a noise. Nobody has to wait until the carriage is still.
    if (t.on && t.mode === 'tap' && !t.teach && !t.end && t.text && !t.early && t.upto - t.grew > 0.85 * ms(Math.max(waits.more, limit(t.text, t))) && wordless(t) > 0.85 * ms(Math.max(waits.more, limit(t.text, t))) && !(t.follows && !theirs(t))) { done(t, 'silence'); return; }
    if (t.on || t.mode === 'hold' || t.end) return;
    if (!covers(t)) { if (!running) ask(t); return; }
    const pause = limit(t.text, t); if (quiet < pause || (t.room && pause >= LIMITS.more && quiet < YOUNG && near.young() && at - t.voice < ms(pause))) return;
    if (t.text && !t.early && !(t.follows && !theirs(t))) { done(t, 'silence'); return; }
    const n = fresh('tap', t.id, [], t.patience); n.start = t.start; n.called = t.called; n.follows = t.follows; n.asks = t.asks; n.named = t.named; n.teach = t.teach; n.least = t.least; n.mine = t.least != null ? false : t.mine; turn = n; // only a noise, or somebody else in the room: go on listening
  }
  /** Hands-free: what was said is looked at here and goes nowhere, unless it is for us. */
  function overheard(t, quiet) {
    if (t.sure || t.both) return; const own = speaking != null ? speaking : t.own;
    if (own != null && !t.cut && t.first != null) { const least = floor(); const o = least == null ? null : onset(t, least); if (o != null) { t.cut = true; t.floor = least; back.length = Math.max(0, back.length - Math.ceil((at - o + ms(100)) / 512)); /* from there on it was not only us */ if (o - ms(200) > t.first) { t.first = o - ms(200); t.asked = t.peeked = 0; } if (loudly !== own) { t.duck = true; emit({ kind: 'over', on: true }); } } } // somebody speaks over us: what was heard before them is ours
    if (own != null) { // our own voice is in the room, and what comes back of it is no order. Theirs is: a stop word, the name with what follows it, and in the middle of a talk any words that are not ours. None of them has to wait for silence.
      if (t.upto > (t.peeked || 0) && t.text) {
        t.peeked = t.upto; const st = theirStop(t.text, own, t.cut) || (t.cut && !t.on && !hasStop(t.text) ? nearStop(t.text) : ''); const order = open && st && !aloneStop(st);
        // Words of ours stand beside the stop word. Are they ours, come back, or have they said "cancel the dentist", of whom we are just speaking? It is read once more without what is as soft as we are.
        t.doubt = t.cut && hasStop(t.text) && !aloneStop(t.text) && aloneStop(stopAside(t.text, own)) && (!st || (open && loudest(t) - t.first - ms(200) > ms(WORD)));
        if (t.doubt || (st && !order)) { if (!holds(t, st || 'Stop.', t.upto)) { if (t.doubt) hark(t, true, null, true); else { turn = null; emit({ kind: 'stop', text: st }); } } return; }
        if (t.held && (order || notOurs(t.text, own, 1) >= 1)) { t.held = 0; if (t.halts) goOn(t); }
        const so = called(t.text); if (so != null && !(called(own) != null && (so ? echoes(so, own) : !t.cut)) && theirs(t, true)) { t.own = null; t.over = own; ours(t, so); return; }
        if (order && !t.on && !(t.cut && notOurs(t.text, own, 0.8) >= 1)) { turn = null; emit({ kind: 'stop', text: st }); return; }
        if (open && so == null && !calledOther(t.text) && (usual == null ? notOurs(t.text, own) >= (t.on ? 3 : 2) : t.cut && notOurs(t.text, own, 0.8) >= 1 && t.text.split(/\s+/).length >= (t.on ? 3 : 2)) && theirs(t)) { t.own = null; t.over = own; t.free = true; ours(t, without(t.text, own)); return; }
      }
      if (t.held && !t.harks) { const l = loudest(t); const more = l > t.held + ms(PAUSED); if ((!more && at - l >= ms(LULL)) || at - t.since > ms(GOES_ON + (running ? cost : 0))) { if (t.doubt) { t.held = 0; hark(t, true, null, true); } else stopped(t, t.holds); return; } if (!running && at - t.asked > ms(LOOK)) ask(t); return; }
      // "Stop" over our own voice: known by its sound, it is read at once and not at the next look. While we say the word ourselves only where they are louder than we are, and its sound alone is not enough.
      const says = saysStop(own); if (t.harks) { if (cost > SLOW && t.cut && !says) { const l = loudest(t); if (l && l !== t.lull && at - l >= ms(LULL)) { t.lull = l; if (plain(t, { begin: l - ms(WORD), end: l, floor: t.floor, alone: true })) stopped(t); } } return; } // being written down already, and that takes long here: now the word is over, and its sound decides
      // Our own voice goes on, so it never gets still. That they have ended shows in the loudness: nothing of the last moment was as loud as they are. Then their word is whole, and where its sound alone does not tell, it is read: a short one only.
      if (t.cut) { const l = loudest(t); if (l && l !== t.lull && at - l >= ms(LULL)) { t.lull = l; const brief = l - t.first - ms(200) <= ms(WORD); if (sounds(t, true, true)) { if (cost > SLOW && !says && (brief || plain(t, { begin: l - ms(WORD), end: l, floor: t.floor, alone: true }))) stopped(t); else hark(t); return; } if (brief) { hark(t, true); return; } } }
      if (t.first != null && (t.cut || !says) && (t.on ? at - Math.max(t.first, t.looked || 0) > ms(Math.max(STOPPER, dear * 6)) : t.cut && t.ended !== t.last) && (t.on || (t.ended = t.last)) && sounds(t, !t.on, t.cut)) { hark(t); return; }
      if (!t.on && covers(t)) { turn = null; if (t.duck) { loudly = own; emit({ kind: 'over', on: false }); } } else if (!running && (!t.on || at - Math.max(t.asked, t.first) > ms(!t.cut && soft() ? ALONE : open ? 600 : 800))) ask(t);
      return;
    }
    if (t.harks) return;
    if (t.on) {
      if (t.upto > (t.peeked || 0)) { // the look from a moment ago is there: called by name? Then the sentence goes on as a turn of ours, from what follows the name.
        t.peeked = t.upto; const so = called(t.text); if (job && so && aloneStop(so) && theirs(t, true) && since(t) >= ms(2 * PAUSED)) { stopped(t, t.text); return; } // "Alex, stop.", and nothing more came from them: it does not wait until the others are silent
        if (so != null && theirs(t, true)) { t.id = `w${++made}`; t.mode = 'tap'; t.called = true; t.start = at; t.text = so; grown(t); emit({ kind: 'wake', id: t.id }); emit({ kind: 'speech', id: t.id }); if (so) emit({ kind: 'partial', id: t.id, text: so }); return; }
      }
      if (!running && t.before && !t.half && at - t.first > ms(t.before.long ? PEEK : 1200) && (!t.before.long || t.upto >= 0)) { together(t); return; }
      if (!running && !t.halts && at - Math.max(t.asked, t.first) > ms(Math.min(Math.max(PEEK, cost * 15), latest(t)))) ask(t); // while the hands rest, that one word comes first
      return;
    }
    if (quiet < (t.halts ? 1 : LOOK)) return;
    if (t.halts && t.alone !== t.haltAt && t.last - t.first > ms(CALLED) && quiet < 2 * PAUSED) return; // others have said something right before: the last word is read by itself first
    if (!covers(t)) { if (!running) ask(t); return; }
    const { text } = t; const rest = called(text);
    if (aloneStop(text) || (job && rest && aloneStop(rest) && theirs(t, true)) || mine.stop.has(flat(text)) || bare(t)) { const by = bare(t) && !aloneStop(text); learn(t); turn = null; emit({ kind: 'stop', text: by ? 'Stop.' : text }); return; } // "Stock it": while a job runs it can mean nothing else
    // It sounded like "stop", and the whole did not read like one: a soft word of somebody else right before it, "of Alex stop". What was as loud as the orders is read once more by itself.
    if (job && t.halts && rest == null && t.alone !== t.haltAt) { const w = word(t, Math.min(at, t.haltAt + ms(LOOK))); if (w && w.alone && (usual == null || asLoud(w))) { t.alone = t.haltAt; t.floor = w.floor; hark(t, false, w, false, true); return; } }
    if (t.halts) goOn(t); // "Stop at the third picture", said to somebody else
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
    if (rest) { t.mode = 'tap'; t.id = id; t.called = true; t.text = rest; emit({ kind: 'partial', id, text: rest }); near.know(near.others(level(t))); settle(); } else { turn = fresh('tap', id, t.frames.slice(-8)); awaits(turn, level(t)); }
  }

  /** The name was heard by its sound: what was said after it goes on as a turn of ours, and only that is written down. */
  function named(t, end, clear) {
    if (!theirs(t, true)) { t.deaf = true; emit({ kind: 'stranger' }); return; }
    const frames = []; const before = []; let i = t.from; for (const f of t.frames) { if (i < end) before.push(i + f.length > end ? f.slice(0, end - i) : f); if (i + f.length > end) frames.push(i < end ? f.slice(end - i) : f); i += f.length; }
    const id = `w${++made}`; const n = fresh('tap', id, frames); n.called = true; n.name = end; if (t.halts) { n.halts = true; n.haltAt = t.haltAt; } n.lead = { frames: before, from: t.from, first: t.first }; if (!clear) n.call = n.lead; emit({ kind: 'wake', id });
    awaits(n, called1(before.slice(-32))); if (n.least != null) { const l = frames.map(size).sort((a, b) => b - a); n.mine = l.length > 3 && l[3] >= n.least; }
    if ((t.on || t.last > end + ms(TAIL)) && (n.least == null || n.mine)) { n.first = end; n.last = t.last; n.on = t.on; emit({ kind: 'speech', id }); }
    turn = n; if (n.first == null && !t.on && t.last != null && behind(n, t.last - end) && (n.least == null || n.mine)) { n.first = end; n.last = t.last; emit({ kind: 'speech', id }); tail(n); } // it was all said before the name had been read
  }
  const behind = (t, long) => long > 0 && (t.halts || long > ms(cost > SLOW ? 200 : 100));
  /**
   * So short a sound right behind the name is mostly the end of the name itself. But "stop", "pause" and "undo" are as short when they are said quickly: it is read once more together with the name, and what stands behind the
   * name is their word. Nothing does: then it was the end of the name, and the order is still to come, or has just begun.
   */
  async function tail(t) {
    const { last, lead } = t; const to = at; t.tail = true; t.lead = null; while (running) await running; if (turn !== t) return;
    running = (async () => { try { return String((await write(t.heard = sound({ ...t, mode: 'wake', on: false, last, frames: [...lead.frames, ...t.frames], from: lead.from, first: lead.first }, last + ms(100)))) || '').trim(); } catch (_) { return ''; } })();
    const text = await running; running = null; t.tail = false; if (turn !== t) { if (turn && turn.again) ask(turn); return; }
    const name = called(text); const so = name == null ? calledLike(text) : name; if (so) { t.text = so; t.upto = Math.max(t.upto, last, t.next ? 0 : to); t.named = true; t.call = null; grown(t); if (!t.on) emit({ kind: 'partial', id: t.id, text: so }); }
    else { t.first = t.next || null; if (!t.next) t.last = null; if (t.halts && !t.on) goOn(t); } t.next = null; settle();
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
    const n = fresh('wake', '', own); n.first = Math.max(n.from, from); n.last = at; n.on = n.rose = true; const long = from - t.first >= ms(SHORT); /* nobody had been talking before this sentence: then it may be one person, who got louder in the middle of it, and the name stands in what came before */ if (!long || near.others(near.now(), undefined, at - t.first) == null) n.before = { frames: old, from: t.from, first: t.first, twice: 0, long };
    const s = spot(); if (s) s.reset(); turn = n; return n;
  }
  /** Is that the user's own name? Only while nobody has called yet and the app itself is silent. */
  function listen(t, frames) { const s = !t.deaf && !t.sure && t.own == null && speaking == null && spot(); if (!s) return; for (const f of frames) { const call = s.hear(f); if (call) { noticed(t, call); return; } } }
  function noticed(t, call) { emit({ kind: 'maybe' }); const end = Math.min(at, at - call.end + ms(60)); if (at - call.begin - (t.first == null ? at : t.first) < ms(SOON)) sure(t, end); else amid(t, at - call.begin, end); }

  function frame(samples) {
    at += samples.length; measure(samples); if (said && at > said.till) said = null; let on = vad.accept(samples); near.hear(samples, on, speaking != null || at < hushed); let t = turn;
    if (t && t.closed) { settle(); return; }
    if (former && (t || !wake || speaking != null || at - former.last > ms(NEXT_TO))) former = null;
    if (!t && !(wake && on)) { if (former) former.frames.push(samples); ring.push(samples); kept += samples.length; while (kept - ring[0].length > ms(BEFORE)) kept -= ring.shift().length; return; }
    let news = [samples]; if (!t) { t = turn = fresh('wake', '', ring); near.begin(); t.from -= samples.length; if (former) { t.before = { ...former, twice: ring.length }; former = null; } news = [...ring, samples]; ring = []; kept = 0; const s = spot(); if (s) s.reset(); }
    t.frames.push(samples); const up = t.mode === 'wake' && near.rose(); if (up && !t.sure && (!t.both || (t.before && t.before.long)) /* while the two halves of somebody else's sentence are tried as one, the person may call */ && t.first != null && t.own == null && speaking == null && !onward && at - up - t.first > ms(400)) { t = rise(t, at - up); news = t.frames; }
    if (t.mode === 'wake' && !(running && t.asked > t.upto)) while (t.first != null && (at - t.from > ms(speaking != null ? 4000 : onward === 'write' ? LONGEST : WINDOW) || (short(t) && at - t.from > ms(AT_JOB) && read(t)))) { t.before = null; t.from += t.frames.shift().length; t.first = Math.max(t.first, t.from); }
    if (on) t.voice = at; const faint = on && t.least != null && !t.mine && near.now() < t.least; if (on && t.least != null && !t.mine && !faint) { t.mine = true; near.begin(); near.know(t.others); if (t.first == null) { t.first = Math.max(t.from, at - 8 * samples.length); emit({ kind: 'speech', id: t.id }); } } /* the first loud sound is the middle of their first word */ const room = faint || (on && (t.mode !== 'wake' || t.rose) && !t.teach && near.only()); if (room) { on = false; t.room = true; } // somebody speaks there, but not the one who spoke to us
    if (on) { t.room = false; if (t.first == null) { t.first = at - samples.length; if (job) t.among = usual != null && near.others(usual) != null; /* they were talking before this began */ if (t.mode !== 'wake') emit({ kind: 'speech', id: t.id }); } if (t.tail && !t.on && !t.next) t.next = at - samples.length; if (!t.on && t.last != null && at - samples.length - t.last > ms(LOOK)) (t.rests = t.rests || []).push([t.last, at - samples.length]); t.last = at; t.on = true; if (!t.near && t.mode !== 'wake' && !t.teach && (t.called || t.mode === 'hold' || near.clear())) { t.near = true; emit({ kind: 'near', id: t.id }); } } // that is meant for us: they called the name, hold the button, or spoke up in a room that was stiller; a television that was there already is not
    else if (t.on) { t.on = false; t.last = Math.max(t.first, at - (room ? near.silent() : ms(HANG))); const end = t.name && t.last - t.name < ms(TAIL); fell(t); if (turn !== t) return; if (end) { if (t.lead && behind(t, t.last - t.name)) tail(t); else { t.first = t.last = null; if (t.halts) goOn(t); } return; } if (t.mode !== 'wake' && !covers(t) && !(running && t.asked >= t.last)) ask(t); }
    if (job && t.first != null && !t.teach && speaking == null && t.own == null) { if (t.halts) { const w = t.harks || t.alone === t.haltAt ? null : word(t); if (w && w.end > (t.read || 0) + ms(WORD / 4) && at - w.end >= ms(PAUSED) && (t.on || w.begin - t.first > ms(SHORT / 2))) { t.alone = t.haltAt; if (w.alone) { t.floor = w.floor; hark(t, false, w); } } if (t.on && !t.harks && at - t.haltAt > ms(GOES_ON)) goOn(t); } else if (t.on) {
      // "Stop" in the middle of their talk, as loud as the orders were, and its sound was not known because somebody talks on right behind it: cut out, it is read by itself.
      const w = t.mode === 'wake' && !t.harks && usual != null ? word(t) : null;
      if (w && w.short && w.alone && asLoud(w) && w.end - w.begin >= ms(WORD / 4) && w.end > Math.max(t.read || 0, t.tried || 0) + ms(WORD / 4) && at - w.end >= ms(PAUSED)) { t.tried = w.end; t.floor = w.floor; hark(t, !plain(t, w), w); } else if (at - Math.max(t.first, t.looked || 0) > ms(Math.max(STOPPER, dear * 6)) && near1(t)) halting(t); } }
    if (t.mode === 'wake') listen(t, news); else if (t.follows && !t.teach && !t.byName && !t.named && speaking == null) { const s = spot(); const call = s && s.hear(samples); if (call && t.first != null && at - call.begin > t.first - ms(SOON)) { t.byName = true; const rest1 = called(t.text) == null ? calledLike(t.text) : null; if (t.text && rest1 != null) { t.text = rest1; t.early = false; t.named = true; grown(t); } } } // right after a job no name is needed, and who says it all the same is not misunderstood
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
    /** `patience`: how long nothing at all may be said. `asks`: we have asked something. */
    begin(mode, id, patience, asks = false) {
      if (!turn && !wake) { vad.reset(); near.reset(); ring = []; kept = 0; }
      // A job ends, or a question comes up, in the middle of what somebody is saying: their sentence goes on whole. "Not to Robert, to Lena" began while it worked, the job ended, and only its last word was heard.
      let was = patience && turn && turn.mode === 'wake' && turn.first != null && turn.own == null && speaking == null && (turn.on || at - turn.last < ms(LOOK)) ? turn : null;
      if (was && mode !== 'hold') { const n = {}; awaits(n, usual); const l = was.frames.slice(-32); const few = called1(l); const loud = few == null ? Math.max(...l.map(size)) : few; /* right after a stop there are only one or two frames yet */ if (n.least != null && loud < n.least) { ring = was.frames.slice(-8); was = null; } } // somebody further away is talking, and not to us
      if (!was) near.begin(); { const s = patience && spot(); if (s) s.reset(); }
      turn = fresh(mode === 'hold' ? 'hold' : 'tap', id, was ? was.frames : ring, patience || NOTHING); turn.follows = !!patience; turn.asks = !!asks; if (patience && mode !== 'hold') awaits(turn, usual); else if (!was && wake && usual != null && near.others(usual) == null) near.sole(); ring = []; kept = 0;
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
    /** A job runs: a stop is listened for by its sound as well. */
    job(on) { job = !!on; },
    /** Something goes on until they say so: 'roll' or 'write', or '' when nothing does. */
    onward(what) { onward = String(what || ''); },
    /** Their own words for a stop and for another pace. */
    words(w) { mine = { stop: new Set((w && w.stop) || []), pace: new Set((w && w.pace) || []) }; },
    /** The app itself is talking (its words), or not (null). */
    speaking(text, free = false) { if (speaking != null && text == null) hushed = at + ms(ECHO); speaking = text == null ? null : String(text); open = speaking != null && !!free; if (speaking == null) loudly = null; if (turn && turn.mode === 'wake' && speaking != null) turn.own = speaking; },
    state: () => ({ turn: turn && { id: turn.id, mode: turn.mode }, wake, sound: (turn ? turn.frames.length + (turn.before ? turn.before.frames.length : 0) : 0) + ring.length + (former ? former.frames.length : 0) }),
  };
}
module.exports = { createEars, RATE, LIMITS, PATIENCE, pauses };
