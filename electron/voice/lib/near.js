'use strict';
/**
 * Who of all the voices in the room is the one near the microphone, and when have they ended? A television or people who go on talking must not keep a sentence open. No loudness is laid down
 * here: microphones differ by 30 dB. Everything is measured against two things of this very moment: how loud the speaker is, learned from their own first words, and how loud it was before they
 * began. They have ended when what is still heard is both: clearly softer than they are, and no louder than what was there before them. Whoever gets softer in a quiet room is still louder than
 * that room, whoever whispers too, and a second person who answers was not there before; so none of them is taken for the television. In doubt it says nothing, and the ears go on listening.
 *
 * Automatic gain (Windows, headsets, the browser engine) turns down in the first second of a voice and up again in its pauses: the end of a sentence can then be as soft as the television was
 * before it. So there is a second witness that no gain changes: the colour of the sound. Where it says "still them", it is them. Kept are only a few numbers for each 32 ms, never sound.
 */
const { createSpectrum } = require('./sounds');
const FRAME = 512; const PER = 16000 / FRAME; const frames = (ms) => Math.round((ms * PER) / 1000);
const WORD = 10; const TAIL = 3; const HANG = 4; // a word is as loud as the third loudest of its ten frames: a click or a bang is none; its last sound is soft; and in a still room the detector itself says that it is over
const STEP = 7; const LOUDER = 2; // dB: so much louder than a moment ago, and than the loudest until now, and it is somebody nearer
const MUCH = 12; const SETTLED = 8; const TALKED = frames(1500); const AT_ONCE = frames(600); // but whoever spoke up out of a stiller room is the speaker already, and louder words are theirs too, unless it is this much, or this much after they have talked for so long; and whoever speaks as soon as the button is pressed has this long to get louder
const LEAST = 6; const MOST = 12; // dB below the speaker, where it is no longer them: half the way down to what was there before, within these two
const OVER = 3; const OVER_YOUNG = 2; const GREY = 5; // dB: "no louder than before" is up to so much more, a voice has loud and soft words; up to the last one when the colour says "the room" too
const YOUNG = frames(1900); // they have only just begun: the automatic gain may still be turning down
const SINKS = 6 / PER; const SINKS_FIRST = 20 / PER; const FIRST = frames(500); // dB for each frame: how fast somebody may get softer, and in their first moment
const BEFORE = frames(4800); const JUST = frames(1000); const KNOWN = 8; // what was there before them: these last seconds, and just before them at most 6 dB less; a quarter of a second at least, or nobody knows
const LONG = frames(2500); const UNKNOWN = 10; const FAR = 15; // a voice this long and this much softer than the speaker is somebody else: when nobody knows what was there before, and in any case
const SOFTER = frames(1000); const ENOUGH = frames(700); const LESS = 4; // so long they have to speak before the room between their words says something; dB that it may be softer there
const SURE = 12; // louder than the room and softer than the speaker for so long: it is them, they only began louder; sooner when the colour says so
const OTHERS = 8; // so many frames of a voice that is not theirs, and somebody else is there
const PAUSE = 10; const EDGE = 4; // a pause of theirs is at least so long; so much of it still belongs to their words
const LOOK = 25; const ROOM = 1.5; const THEM = 0.5; const UNLIKE = 3.5; // dB: the colour of the last sound is so much nearer to the room's, after 0.8 s of it, or to theirs; and while they have hardly said a word: so far from the room's
const FAINT = 8; // dB below the speaker: never closer than this is a voice taken for others only because it is as soft as they were
const KEEP = 4096; const AGO = frames(60000);

const BANDS = 12; const EDGES = Array.from({ length: BANDS + 1 }, (_, i) => { const mel = (f) => Math.log(1 + f / 700); return Math.round((700 * (Math.exp(mel(120) + ((mel(7200) - mel(120)) * i) / BANDS) - 1) * FRAME) / 16000); });
/** The colour of a sound: how it is spread over twelve parts from low to high, in dB, whatever its loudness. The loudspeaker of a television and the echo of a room give a voice another one than it has near the microphone. */
function colourOf(sizes) {
  const c = new Float32Array(BANDS); let mean = 0; let all = 0; for (let k = 0; k < BANDS; k++) { let e = 1e-9; for (let q = EDGES[k]; q < EDGES[k + 1]; q++) e += sizes[q] * sizes[q]; all += e; c[k] = 10 * Math.log10(e); mean += c[k] / BANDS; }
  if (all < 1e-6) return null; for (let k = 0; k < BANDS; k++) c[k] -= mean; return c;
}
const apart = (a, b) => { let n = 0; for (let k = 0; k < BANDS; k++) n += (a[k] - b[k]) ** 2; return Math.sqrt(n / BANDS); };

function createNear() {
  const spectrum = createSpectrum(FRAME);
  let loud; let voiced; let colour; let level; let near; let tops; let app; // for each frame: its loudness, a voice or not, its colour, the speaker's loudness as known then, was it them, the loudest until then, and did the app itself speak
  let speaker; let peak; let before; let first; let jumped; let clear; let risen; let still = null; // the speaker's loudness, now and at its highest; the room's before them; the first voice of this turn; did they speak up out of a stiller room; and is it certain that they were not there before; and was that noticed by nobody yet
  let start; let last; let born; let sole = false; let talk; let rest; let since; let lean; // their first and last frame; where the turn began; frames of a voice before them; the three loudest frames since their last, and how many of those were a voice; what the colour says
  const third = (a, b) => { let x = -Infinity; let y = x; let z = x; for (let i = Math.max(0, a); i < b; i++) { const v = loud[i]; if (v > x) { z = y; y = x; x = v; } else if (v > y) { z = y; y = v; } else if (v > z) z = v; } return z; };
  const gap = () => (before === null ? UNKNOWN : Math.max(LEAST, Math.min(MOST, (speaker - before) / 2)));
  const young = () => last - start < YOUNG;
  let known = null; /** Others who were talking before are known by their loudness: up to this it is them, and not the speaker, who got softer. */
  const theirs = () => (known === null ? -Infinity : Math.min(known + OVER, peak - FAINT));
  /** Is this a microphone whose gain stays as it is? Between their words the room is heard as loud as it was before them; a gain that has turned them down has turned the room down too. Then loudness alone tells who it is, and colour, of which a few sounds say little, is not asked. */
  function steady() {
    if (still !== null) return still; if (before === null || last - start < ENOUGH) return (still = false); const low = (a, b) => loud.slice(Math.max(0, a), b).sort((x, y) => x - y)[Math.floor((b - Math.max(0, a)) / 5)];
    return (still = low(start, last + 1) > low(start - BEFORE, start - 1) - LESS);
  }
  /** As loud as this the room may be now: when the gain has turned them down, it has turned the room down as well. */
  const room = () => before - (peak - speaker) + (young() ? OVER_YOUNG : OVER);
  const them = (i) => { still = null; last = i; rest = [-Infinity, -Infinity, -Infinity]; since = 0; lean = null; };
  /** Somebody begins: what was heard until now was not them. */
  function begins(w, i) {
    start = i; for (let q = i; q >= 0 && q > i - WORD - 4; q--) if (loud[q] >= w - STEP) start = q;
    const from = Math.max(0, start - BEFORE); const to = Math.max(0, start - 1); talk = 0; for (let q = from; q < to; q++) if (voiced[q]) talk++;
    const most = to - from < KNOWN ? null : loud.slice(from, to).sort((a, b) => b - a)[Math.floor((to - from) / 10)]; before = most === null ? null : Math.min(most, third(to - JUST, to) + 6);
    speaker = peak = w; if (first === null) first = w; jumped = before !== null && w > before + STEP; clear = to - from >= AT_ONCE && w > most + STEP; if (jumped) risen = true; them(i);
  }
  /** The mean colour of the frames from a to b that `take` says yes to, without the soft ones; null when they are too few. */
  function mean(a, b, take) {
    const from = Math.max(0, a); let top = -Infinity; for (let i = from; i < b; i++) if (colour[i] && take(i) && loud[i] > top) top = loud[i];
    const m = new Float32Array(BANDS); let n = 0; for (let i = from; i < b; i++) if (colour[i] && loud[i] > top - 20 && take(i)) { n++; for (let k = 0; k < BANDS; k++) m[k] += colour[i][k]; } if (n < 6) return null; for (let k = 0; k < BANDS; k++) m[k] /= n; return m;
  }
  /** How much nearer the colour of what is heard since their last word is to the room's than to theirs, in dB; 0 when nobody knows. */
  function leans() {
    if (lean !== null) return lean; lean = 0; const a = Math.max(last + TAIL, loud.length - 40); if (speaker === null || before === null || loud.length - 1 - last - TAIL < 6) return lean;
    const now = mean(a, loud.length, () => true); const rooms = now && mean(start - BEFORE, start - 1, (i) => voiced[i]); const mine = rooms && mean(Math.max(start, a - 200), a, (i) => near[i]);
    if (rooms) lean = mine ? apart(now, mine) - apart(now, rooms) : UNLIKE - apart(now, rooms); return lean;
  }
  const me = {
    /** The next 32 ms. `on`: the detector hears a voice in them. `own`: the app itself speaks, and it may be its voice. */
    hear(samples, on, own = false) { let e = 0; for (let i = 0; i < samples.length; i++) e += samples[i] * samples[i]; me.level(10 * Math.log10(e / (samples.length || 1) + 1e-10), !!on, samples.length === FRAME ? colourOf(spectrum(samples)) : null, own); },
    level(db, on, tone = null, own = false) {
      if (loud.length >= KEEP) { const n = KEEP / 2; start -= n; last -= n; born -= n; loud = loud.slice(n); voiced = voiced.slice(n); colour = colour.slice(n); level = level.slice(n); near = near.slice(n); tops = tops.slice(n); app = app.slice(n); }
      const i = loud.push(db) - 1; voiced.push(on); colour.push(tone); near.push(false); app.push(own); lean = null; if (i > last + TAIL) { rest.push(db); rest.sort((a, b) => b - a); rest.pop(); if (on) since++; }
      if (on && i > 1) {
        const w = third(i + 1 - WORD, i + 1); const was = level[i - WORD - 2]; const old = was === null || was === undefined ? first : was;
        if (speaker === null || (!sole && w > old + STEP && w > (jumped && i - WORD - 2 >= start ? tops[i - WORD - 2] : peak) + (jumped ? (i - start > TALKED ? SETTLED : MUCH) : LOUDER) && (before !== null || i - start >= AT_ONCE))) begins(w, i); else if (w > speaker) speaker = w;
        else if (w <= theirs()) { /* the others, still */ } else if (before !== null && i - last > SURE && leans() < -2 * THEM && !(w <= before + GREY && steady())) { speaker = w; them(i); } else if (before !== null && i - last > SOFTER && w > room() && w > speaker - FAR && !(w <= before + GREY && (leans() > 0 || steady()))) { speaker = w; them(i); }
        if (db >= Math.max(speaker - gap(), theirs())) { them(i); near[i] = true; speaker = Math.max(w, speaker - (i - start < FIRST ? SINKS_FIRST : SINKS)); } peak = Math.max(peak, speaker);
      }
      level.push(speaker); tops.push(peak);
    },
    /** Is only the room still heard, and not the speaker? */
    only() {
      const q = loud.length - 1 - last - TAIL; if (speaker === null || q < HANG) return false; const w = rest[2]; if (w <= theirs()) return true; if (q >= LONG && w <= speaker - (before === null ? UNKNOWN : FAR)) return true; if (before === null) return false; if (q >= SURE && w <= before + GREY && speaker > before + GREY && steady()) return true;
      return w <= room() ? leans() > -THEM : q >= LOOK && leans() > ROOM && w <= Math.min(before + GREY, peak - LEAST);
    },
    /** Is it certain that this is somebody who was not there before: louder than all of the last seconds, pauses of a television or not? */
    clear: () => speaker !== null && clear,
    /** Somebody spoke up who is nearer than all that was heard: how many samples ago they began. Told once; null when nobody did. */
    rose() { if (!risen) return null; risen = false; return (loud.length - start) * FRAME; },
    /** How loud the voice of this moment is: the third loudest of the last ten frames. */
    now: () => third(loud.length - WORD, loud.length),
    /**
     * How loud are others who have been talking in the last minute, when somebody speaks as loud as `loud`? Others are a voice that stays far below for half a second, or clearly below for a second and a half: nobody
     * speaks a whole sentence that much softer than the one before. What the app said itself is nobody: its voice comes back softer, too. null: nobody was there.
     */
    others(loud1, ago = AGO, until = 0) { // `until`: so many samples ago
      const end = loud.length - Math.round(until / FRAME); let top = null; for (const [less, long] of [[10, 16], [5, 48]]) { let run = 0; for (let i = Math.max(0, loud.length - ago); i < end; i++) { const w = voiced[i] ? third(i + 1 - WORD, i + 1) : 0; if (!voiced[i] || app[i] || w > loud1 - less) { run = 0; continue; } if (++run >= long && (top === null || w > top)) top = w; } } return top;
    },
    /** Nobody else has been talking here: who gets louder in the middle of a sentence, towards the microphone or in a word they stress, is the same person, until the next turn begins. */
    sole() { if (loud.length > ENOUGH * 3) sole = true; }, // not when the microphone has only just opened
    /** What began so many samples ago was them already, only softer: nothing of it is the room. */
    join(n) {
      start = Math.max(0, loud.length - Math.round(n / FRAME)); const from = Math.max(0, start - BEFORE); const to = Math.max(0, start - 1); talk = 0; for (let q = from; q < to; q++) if (voiced[q]) talk++; for (let q = start; q <= last; q++) if (voiced[q]) near[q] = true;
      const most = to - from < KNOWN ? null : loud.slice(from, to).sort((a, b) => b - a)[Math.floor((to - from) / 10)]; before = most === null ? null : Math.min(most, third(to - JUST, to) + 6); known = null; still = null; lean = null; sole = true;
    },
    /** The others are as loud as `others()` said, until the next turn begins. */
    know(db) { known = db === undefined ? null : db; },
    /** Have they only just begun? Then what sounds like the room may still be them. */
    young,
    /** For how many samples they have been silent. */
    silent: () => Math.max(0, loud.length - 1 - last - TAIL) * FRAME,
    /**
     * Where they speak, when it is certain that somebody else does too, before them or after; else null. In samples back from now: `from` their first one, `to` their last one, and `pauses` of
     * theirs in between, [from, to]. Certain is: a voice was there when the turn began, or one goes on where they are silent.
     */
    beside() {
      if (speaker === null || before === null) return null; if (known === null && !(since >= OTHERS && me.only()) && !(talk >= OTHERS && born < start && third(born, Math.min(start, born + WORD)) > before - 2 * LEAST)) return null;
      const n = loud.length; const back = (i) => (n - i) * FRAME; const pauses = []; let a = start; const top = Math.max(before + OVER, theirs()); for (let i = start + 1; i <= last; i++) if (near[i] || loud[i] > top) { if (i - a > PAUSE) pauses.push([back(a + 1 + EDGE), back(i - EDGE)]); a = i; }
      return { from: back(start), to: Math.max(0, n - 1 - last - TAIL) * FRAME, pauses };
    },
    /** A turn begins: the speaker is learned anew, the room stays known. */
    begin() { known = null; sole = false; speaker = before = first = null; peak = -Infinity; jumped = clear = risen = false; start = last = born = loud.length; talk = 0; level.fill(null); near.fill(false); them(last); },
    /** The microphone was closed: nothing is known. */
    reset() { loud = []; voiced = []; colour = []; level = []; near = []; tops = []; app = []; me.begin(); },
    get state() { return { speaker, before, start, last, talk, near, n: loud.length }; },
  };
  me.reset(); return me;
}
module.exports = { createNear };
