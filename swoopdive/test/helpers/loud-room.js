'use strict';
/**
 * A room in which people, a television and SwoopDive itself speak as loud as they are told to, for the ears (app/lib/ears.js). All sound is made here, none is played. A voice is a row of pulses with a colour of its own,
 * every word has loud and soft moments. Each sample is remembered with the word it belongs to, so the made-up recogniser writes exactly the words of which most came to it, and a microphone that is asked for its time
 * tells that of the sound.
 */
const RATE = 16000; const db = (x) => 10 ** (x / 20);
const ME = { pitch: 120, colour: 600, dull: 0.45 }; const APP = { pitch: 210, colour: 900, dull: 0.25 }; const OTHER = { pitch: 170, colour: 450, dull: 0.35 };

/** `createEars` and `words` of the version that is tried. `slow(ms of sound)`: ms to write it down. `stopper(words, sure)`: does that sound like a stop? `read(words)`: what is written. `spot(room)`: the part that hears the name. */
function room({ createEars, words, name = 'SwoopDive', slow = () => 150, spot = null, stopper = null, read = null, hiss = -65, hears = -50, job = false, seed = 7 }) {
  let q = seed; const rnd = () => { q = (Math.imul(q, 1103515245) + 12345) >>> 0; return (q >>> 8) / 16777216; }; words.nameIs(name);
  const x = { got: [], t: 0, said: [], reads: [], muted: false, each: null }; const of = new Map(); let waits = []; let hang = 0; let on = 0; const now = () => x.t / 16;
  const within = (s, most = 0.6) => { const c = new Map(); for (const v of s) for (const w of of.get(v) || []) c.set(w, (c.get(w) || 0) + 1); return [...c].filter(([w, n]) => n >= w.long * most).map(([w]) => w).sort((a, b) => a.from - b.from || a.n - b.n); }; x.within = within; x.at = (v) => (of.get(v) || [])[0];
  x.ears = createEars({ platform: 'darwin', clock: now, spot: () => (spot ? spot(x) : null), stopper: () => (stopper ? { is: (s, sure) => stopper(within(s).map((w) => w.w), sure) } : null), emit: (e) => { x.got.push({ ...e, at: Math.round(now()) }); if (x.hook) x.hook(e); },
    vad: { accept: (s) => { let e = 0; for (const v of s) e += v * v; if (10 * Math.log10(e / s.length + 1e-12) > hears) { if (++on > 1) hang = 3; } else { on = 0; if (hang) hang--; } return hang > 0; }, reset() { hang = on = 0; } },
    write: async (s) => { const l = within(s).map((w) => w.w); const due = x.t + slow(s.length / 16) * 16; while (x.t < due) await new Promise((r) => waits.push(r)); const t = read ? read(l, x) : l.join(' '); x.reads.push([Math.round(now()), t, Math.round(s.length / 16)]); return t; } });
  function wave(ms, level, who) {
    const n = Math.round(ms * 16); const s = new Float32Array(n); const f = who.pitch * (0.95 + rnd() * 0.1); const w = (2 * Math.PI * who.colour) / RATE; let a = 0; let b = 0; let low = 0; let p = 0;
    for (let i = 0; i < n; i++) { p += f / RATE; let e = (rnd() - 0.5) * 0.25; if (p >= 1) { p--; e++; } const y = e + 1.94 * Math.cos(w) * a - 0.9409 * b; b = a; a = y; low += who.dull * (y - low); s[i] = low; }
    const parts = Math.max(1, Math.round(ms / 180)); for (let i = 0; i < n; i++) s[i] *= (0.35 + 0.65 * Math.abs(Math.sin((Math.PI * parts * i) / n))) * Math.min(1, i / 160, (n - i) / 320);
    let top = 1e-12; for (let i = 0; i + 512 <= n; i += 256) { let e = 0; for (let k = i; k < i + 512; k++) e += s[k] * s[k]; top = Math.max(top, e / 512); } const g = db(level) / Math.sqrt(top); return s.map((v) => v * g || 1e-7);
  }
  /** Words, each 280 ms (short ones 210) and `gap` between them; a number in the text is a pause in ms. Their loudest moment is at `level` dB. */
  x.line = (text, { level = -20, long = 280, gap = 20, who = ME, at = 0, vary = 0 } = {}) => { const l = []; let t = at; for (const w of String(text).split(' ')) { if (/^\d+$/.test(w)) { t += Number(w); continue; } const ms = w.length < 4 ? long * 0.75 : long; l.push({ w, who, level: level + (rnd() * 2 - 1) * vary, ms, at: t }); t += ms + gap; } l.end = t; return l; };
  /** All of them at once, for `ms`. What SwoopDive says ends when it is told to be silent (`x.muted`). Of two at the same moment the louder one is heard, or both when they are alike. */
  x.play = async (ms, ...lines) => {
    const n = Math.round(ms * 16); const all = lines.flat().map((k) => { const s = wave(k.ms, k.level, k.who); const from = Math.round(k.at * 16); const word = { w: k.w, n: x.said.length, long: Math.min(s.length, n - from), who: k.who, level: k.level, from: x.t + from, to: x.t + from + s.length }; x.said.push(word); return { s, from, word }; });
    for (let i = 0; i < n; i += 160) {
      const s = new Float32Array(Math.min(160, n - i)); for (let k = 0; k < s.length; k++) { const p = i + k; s[k] = (rnd() - 0.5) * 3.4 * db(hiss); let here = null; let most = -99; for (const { s: v, from, word } of all) if (p >= from && p < from + v.length && !(x.muted && word.who === APP)) { s[k] += v[p - from]; if (word.level > most + 3) { here = [word]; most = word.level; } else if (word.level > most - 3) here = [...here, word]; } if (here) of.set(s[k], here); }
      x.ears.hear(s); x.t += s.length; const w = waits; waits = []; w.forEach((r) => r()); for (let k = 0; k < 12; k++) await null; if (x.each) x.each();
    }
  };
  x.say = async (text, o = {}) => { const l = x.line(text, o); await x.play(l.end, l); return l; }; x.still = (ms) => x.play(ms);
  x.of = (...k) => x.got.filter((e) => k.includes(e.kind)); x.text = () => x.of('final').map((e) => e.text).join(' / '); x.show = () => x.got.filter((e) => !['speech', 'near', 'partial'].includes(e.kind)).map((e) => `${e.kind}${e.on === undefined ? '' : ` ${e.on}`}${e.text === undefined ? '' : ` "${e.text}"`} ${e.at}`).join(', ') || 'nothing at all'; x.clear = () => { x.got.length = 0; x.reads.length = 0; };
  x.ears.job(job); return x;
}
module.exports = { room, ME, APP, OTHER };
