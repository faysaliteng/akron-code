'use strict';
/**
 * What the computer plays, written down on this computer: a talk, a video, the other side of a call. There is no other way in SwoopDive to hear it. Two halves in one file.
 *   createPieces   in the speech process: cuts the sound where the speaker takes a breath and gives each piece to the recogniser.
 *   createHear     in the app: opens the sound of the computer, starts that process, and tells what was said, piece by piece.
 * The sound itself is never kept: a piece is written down and gone. Nothing of it goes to a network.
 */
const { createOneEar } = require('./one-ear');
const RATE = 16000; const WINDOW = 512; const secs = (n) => n / RATE;

/** @param {object} o { vad: { accept(samples) → speaks?, reset() }, write: async (samples) → text, emit, soon: a job listens along and acts on it: every so many ms (less often where writing it down takes long), and as soon as the speaker pauses, what was said so far is told ahead of the piece; notes: { hear(samples, at) }, what hears sounds that are no words; breath: seconds of silence that end a piece, least, most: seconds of a piece; short: somebody who talks fast takes short ones, so after `long` seconds that much silence is enough } */
function createPieces({ vad, write, emit, breath = 0.45, short = 0.16, long = 5, least = 1.2, most = 12, lead = 0.25, soon = 0, notes = null }) {
  let at = 0; let held = []; let from = 0; let spoke = 0; let quiet = 0; let open = false; let before = []; let busy = Promise.resolve(); let left = 0; let lows = [];
  const loud = (w) => { let s = 0; for (const x of w) s += x * x; return Math.sqrt(s / w.length); };
  /** Where in what is held the sound itself began: the recogniser gets a little of the silence before it. */
  const onset = (l) => { const most = Math.max(...l); let i = l.length - 1; while (i > 0 && l[i - 1] > most * 0.12) i--; return i; };
  /** What was said so far of a piece that still goes on: one look at a time, the newest state counts. `talked`: how far somebody had spoken by then; when nobody says more, the piece need not be written down a second time. */
  let look = null; let looked = 0; let talked = 0; let took = 0; const joined = (l) => { const x = new Float32Array(l.length * WINDOW); l.forEach((w, i) => x.set(w, i * WINDOW)); return x; };
  function peek(pause) {
    if (look || left || talked <= looked || (!pause && (talked - looked) * 1000 < Math.max(soon, took * 2) * RATE)) return; const mine = look = { from, talked, text: '' }; const b = from + held.length * WINDOW; const samples = joined(held); looked = talked;
    let t0 = 0; busy = busy.then(() => { t0 = Date.now(); return write(samples); }).then((t) => { took = Math.min(500, Date.now() - t0); mine.text = String(t || '').replace(/\s+/g, ' ').trim(); if (mine.from === from && open && /[\p{L}\p{N}]/u.test(mine.text)) emit({ kind: 'partial', text: mine.text, pause: !!pause, from: Math.round(secs(mine.from) * 100) / 100, to: Math.round(secs(b) * 100) / 100 }); }).catch(() => {}).then(() => { if (look === mine) look = null; mine.over = true; done = mine; });
  }
  let done = null;
  function flush(upTo = held.length) {
    const now = held.slice(0, upTo); const rest = held.slice(upTo); if (!now.length) return; const samples = joined(now); const a = from; const b = from + samples.length; const said = !rest.length && soon ? talked : -1; held = rest; from = b; lows = rest.map(loud); left++; looked = 0; if (!rest.length) talked = 0;
    busy = busy.then(() => (done && done.from === a && done.talked === said && done.text ? done.text : write(samples))).then((t) => { const text = String(t || '').replace(/\s+/g, ' ').trim(); if (/[\p{L}\p{N}]/u.test(text)) emit({ kind: 'piece', text, from: Math.round(secs(a) * 100) / 100, to: Math.round(secs(b) * 100) / 100 }); }).catch((e) => emit({ kind: 'error', text: String((e && e.message) || e).slice(0, 200) })).then(() => { left--; if (!open && !left) emit({ kind: 'still' }); });
  }
  /** Somebody who does not breathe for so long is cut where it was quietest in the last part, so that no word is torn. */
  function cut() { let best = held.length - 1; let low = Infinity; for (let i = Math.floor(held.length * 0.55); i < held.length; i++) { const l = (lows[i - 1] || lows[i]) + lows[i] + (lows[i + 1] || lows[i]); if (l < low) { low = l; best = i; } } flush(best + 1); }
  /** A quiet video is brought up to the level the recogniser knows; the loudest of the last seconds says how much. */
  let top = 0; const even = (w) => { let p = 0; for (const x of w) if (Math.abs(x) > p) p = Math.abs(x); top = Math.max(p, top * 0.998); const k = top > 0.002 ? Math.max(1, Math.min(20, 0.35 / top)) : 1; return k > 1.05 ? w.map((x) => x * k) : w; };
  function window1(w0) {
    if (notes) notes.hear(w0, at / RATE); const w = even(w0); const talks = vad.accept(w); at += WINDOW;
    if (!open) { before.push(w); if (before.length > Math.ceil((lead * RATE) / WINDOW)) before.shift(); if (!talks) return; open = true; held = before; before = []; from = at - held.length * WINDOW; lows = held.map(loud); emit({ kind: 'speech', from: Math.round(secs(from + onset(lows) * WINDOW) * 100) / 100 }); spoke = 0; quiet = 0; looked = 0; talked = 0; } else { held.push(w); lows.push(loud(w)); }
    if (talks) { spoke += WINDOW; talked = held.length * WINDOW; quiet = 0; } else quiet += WINDOW; if (soon) peek(!talks);
    if (secs(quiet) >= (secs(held.length * WINDOW) > long ? short : breath) && (secs(held.length * WINDOW) >= least || secs(quiet) >= breath * 2)) { flush(); open = false; quiet = 0; } else if (secs(held.length * WINDOW) >= most) cut();
  }
  let odd = null;
  return {
    hear(samples) { let x = samples; if (odd) { x = new Float32Array(odd.length + samples.length); x.set(odd); x.set(samples, odd.length); odd = null; } let i = 0; for (; i + WINDOW <= x.length; i += WINDOW) window1(x.slice(i, i + WINDOW)); if (i < x.length) odd = x.slice(i); },
    /** What was begun is written down as well; `finished` follows when the last piece is out. */
    async finish() { flush(); open = false; vad.reset(); await busy; emit({ kind: 'finished', seconds: Math.round(secs(at)) }); },
    waiting: () => left,
  };
}

/**
 * One window takes up the sound, one listener has it at a time: a call, a job that listens along or a talk that is checked. Each gets a line of its own; who has the ear is decided in one-ear.js.
 * @param {object} o
 * @param {Function} o.spawn    → the speech process { postMessage, on, kill }
 * @param {object} o.models     { has(id), config(id), vadFile }
 * @param {Function} o.settings → { voiceModel, voiceLanguage }
 * @param {Function} o.sound    (on) → opens or closes the sound of the computer; what comes goes to `hear`. Resolves to { ok } or { ok: false, error }
 * @param {object} [o.one]      createOneEar(), shared with the microphone
 * The speech process can hang without a word, then nobody would be heard any more and nothing would say so: it is asked every few seconds how far it has listened, and one that is stuck is ended and started again.
 */
function createHear({ spawn, models, settings, sound, one = createOneEar(), platform = process.platform, readyMs = 60000, again = 4, soon = 300, now = Date.now, watchMs = 2000, stuckMs = 5000 }) {
  const all = new Map(); let at = null; let tape = null; const ours = new Map(); let still = 0; // who listens; who of them has the ear; whose words of SwoopDive are in the room, and until when; and a moment after them
  /** The best model that is there: the one the user listens with, else the most exact one. */
  const model = () => { const s = settings(); return [s.voiceModel, 'precise', 'quick', 'world'].find((id) => models.has(id)) || ''; };
  const loud = () => { const t = now(); for (const [by, until] of ours) if (until <= t) ours.delete(by); return ours.size > 0 || still > t; };
  /** The end of one listener: the sound goes first. */
  function end(me, why = 'You stopped it.') { me.over = true; clearInterval(me.guard); if (all.get(me.who) === me) all.delete(me.who); one.drop(me.who); const e = me.engine; me.engine = null; if (e) { try { e.kill(); } catch (_) {} } if (me.ended) me.ended(); me.fail(new Error(why)); }
  /** Something broke. What had worked is tried again a few times, after a longer pause each time; then the listener is told, and is one no more. */
  function broke(me, why, redo, wait = soon) {
    if (me.over) return; me.onSpeech(false); if (now() - me.good > 30000) me.tries = 0; if (me.tries++ < again) { me.good = now(); if (!wait) { redo(); return; } const t = setTimeout(() => { if (!me.over) redo(); }, wait * (me.tries * me.tries)); if (t.unref) t.unref(); return; }
    const { up } = me; end(me, why); if (up) me.onLost(why);
  }
  function engine(me) {
    const e = me.engine = spawn(); watched(me, e);
    e.on('message', (m) => { if (me.engine !== e || !m) return; if (m.kind === 'alive') me.lives(m); else if (m.kind === 'ready') { e.ready = true; me.ready(); } else if (m.kind === 'broken') { const { up } = me; const why = m.text || 'The speech model does not start.'; end(me, why); if (up) me.onLost(why); } else if (m.kind === 'speech') me.onSpeech(true, me.first && m.from != null ? me.first + m.from * 1000 : now()); else if (m.kind === 'still') me.onSpeech(false); else if (m.kind === 'piece' || m.kind === 'partial') { const f = m.kind === 'piece' ? me.onPiece : me.onPartial; if (f && (!me.over || me.ended)) f({ ...m, at: me.first + m.to * 1000, ...(me.quick ? { began: me.first + m.from * 1000 } : {}) }); } else if (m.kind === 'sound') { if (me.onSound && !me.over) me.onSound({ ...m, at: me.first + m.from * 1000 }); } else if (m.kind === 'finished') { if (me.ended) me.ended(); } else if (m.kind === 'error') me.onError(m.text); });
    e.on('exit', () => { if (me.engine !== e) return; me.engine = null; if (me.over) { if (me.ended) me.ended(); return; } me.first = 0; broke(me, 'The speech process ended.', () => engine(me), 0); });
    e.postMessage({ op: 'load', pieces: true, model: models.config(me.model, ''), precise: me.model === 'precise', vad: models.vadFile, platform, lang: me.lang, ...(me.quick ? { quick: true } : {}) });
  }
  /** Is it still listening? No answer for so long, one piece that takes far too long (a busy computer may need several seconds for a short sentence, and to begin anew helps it nothing), or sound that goes in and is not listened to: a new process takes its place, and what is said from then on is heard. */
  function watched(me, e) {
    clearInterval(me.guard); me.sent = 0; let lived = now(); let took = 0; let upto = 0; let looked = now(); const renew = () => { if (me.engine !== e || me.over) return; me.engine = null; clearInterval(me.guard); try { e.kill(); } catch (_) {} me.first = 0; broke(me, 'The speech process did not answer any more.', () => engine(me), 0); };
    me.lives = (m) => { lived = now(); if (m.busy > 3 * stuckMs + 5 * (m.long || 0)) { renew(); return; } if (m.took > took) { took = m.took; upto = m.sent; } else if (m.sent - upto >= (2 * stuckMs * RATE) / 1000) renew(); };
    me.guard = setInterval(() => { const t = now(); const slept = t - looked > 3 * watchMs + 2000; looked = t; if (slept || !e.ready) { lived = t; return; } if (t - lived > stuckMs) { renew(); return; } try { e.postMessage({ op: 'alive', sent: me.sent }); } catch (_) {} }, watchMs); if (me.guard.unref) me.guard.unref();
  }
  /** It has the ear: the sound is opened. After a pause the times go on where they were. */
  function open(me) {
    at = me; if (me.left) { if (me.first) me.first += now() - me.left - 1000; me.left = 0; } const mine = me.turn = {};
    Promise.resolve().then(() => (me.over || me.turn !== mine ? null : sound(true))).catch((e) => ({ ok: false, error: String((e && e.message) || e) })).then((r) => { if (me.over || me.turn !== mine) return; if (r && r.ok) { me.heard(); return; } const why = (r && r.error) || 'The sound of this computer cannot be heard.'; if (!me.up) end(me, why); else again1(me, why); });
  }
  /** It has to let go: the sound is closed. What was begun is written down: a second of silence ends the piece. */
  function shut(me) { if (at === me) at = null; me.turn = null; if (!me.left) { me.left = now(); if (me.engine && !me.over) me.engine.postMessage(new Float32Array(RATE)); } return sound(false); }
  const again1 = (me, why) => { const has = at === me; shut(me); if (has) at = me; broke(me, why, () => { if (at === me) open(me); }); };

  /** One who listens. `who`: call, job or facts; that is also its place in the row. `quick`: it acts on what it hears, so it gets it ahead of the finished piece (`onPartial`), sounds that are no words too (`onSound`), and when each began. */
  const line = (who) => ({
    able: () => !!model(), on: () => all.has(who) && !all.get(who).over,
    /** Resolves when it hears. `onSpeech(true)`: somebody has begun to speak; false: what they said is written down, or it was nothing. `onLost`: it hears nothing any more, and will not again. */
    async start({ onPiece, onPartial = null, onSound = null, quick = false, onSpeech = () => {}, onError = () => {}, onLost = onError, language } = {}) {
      if (all.has(who)) return { ok: false, error: 'The sound of the computer is being written down already.' }; const id = model(); if (!id) return { ok: false, needsModel: true, error: 'For this SwoopDive needs a speech model. Get one under Voice first.' };
      const me = { who, model: id, lang: language != null ? language : settings().voiceLanguage || '', onPiece, onPartial, onSound, quick, onSpeech, onError, onLost, over: false, up: false, engine: null, ended: null, first: 0, left: 0, tries: 0, good: now(), turn: null }; all.set(who, me);
      const begun = new Promise((y, n) => { let two = 0; const one1 = () => { let was = false; return () => { if (!was) { was = true; if (++two === 2) y(); } }; }; me.ready = one1(); me.heard = one1(); me.fail = n; }); begun.catch(() => {}); const late = setTimeout(() => end(me, one.who() === who ? 'The speech model did not start.' : 'SwoopDive listens to something else at the moment.'), readyMs);
      try { engine(me); one.take(who, who, () => open(me), () => shut(me)); await begun; me.up = true; me.good = now(); return { ok: true, model: id }; } catch (e) { if (!me.over) end(me); return { ok: false, error: e.message }; } finally { clearTimeout(late); }
    },
    /** The sound is let go of at once; what was said up to now is still written down. */
    async stop() { const me = all.get(who); if (!me || me.over) return { ok: false }; me.over = true; one.drop(who); if (me.engine) { let late; await new Promise((r) => { me.ended = r; late = setTimeout(r, 15000); try { me.engine.postMessage({ op: 'finish' }); } catch (_) { r(); } }); clearTimeout(late); } end(me); return { ok: true }; },
    /** The end, now. */
    close() { const me = all.get(who); if (me) end(me); },
    own: (on) => own(on, who), tape: (f) => { tape = f; },
  });
  /** SwoopDive speaks: what it says is not to be written down. `by`: who says so; `on`: true, false or for how many ms at most. A moment later the last of it has left the loudspeaker. */
  function own(on, by = 'voice') { if (on) ours.set(by, typeof on === 'number' ? now() + on : Infinity); else if (ours.delete(by) && !ours.size) still = now() + 400; }
  return {
    line, own, on: () => !!at,
    /** What the computer plays is given to `f` as well while a call is recorded: 16 kHz, without SwoopDive's own words. */
    tape(f) { tape = f; },
    /** Samples from the window that holds the sound, 16 kHz. While SwoopDive speaks silence goes in, so that the times stay right. */
    hear(samples) { const me = at; if (tape && samples instanceof Float32Array && samples.length && samples.length <= RATE && !loud()) tape(samples); if (!me || me.over || !me.engine || !(samples instanceof Float32Array) || !samples.length || samples.length > RATE) return; if (!me.first) me.first = now(); me.sent += samples.length; me.engine.postMessage(loud() ? new Float32Array(samples.length) : samples); },
    /** The window has lost the sound (another screen, a sleep): it is opened anew. */
    lost(why) { if (at) again1(at, String(why || 'the sound of the computer ended')); },
    close() { for (const me of [...all.values()]) end(me); },
  };
}
module.exports = { createPieces, createHear, RATE };
