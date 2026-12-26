// Which answer is being read aloud in this window, and what of it was handed over so far. One answer at a time.
import { ask, onVoice, subscribeState, voiceAt, voiceState } from './client.js';
import { asksBack, createReader } from './speak-text.mjs';
import { tf } from '../i18n-dom.js';

let now = null; // { who, key, reader, lang, text, done, idle }
let count = 0; const subs = new Set(); let wired = false; let muted = ''; // muted: the answer that was silenced; what is still written of it stays unread
const tell = () => { for (const f of [...subs]) f(); };
const REST = 700; // ms without a new word: a tool is at work, and what is finished is said

function wire() {
  if (wired) return; wired = true;
  onVoice((e) => { if (e.kind === 'hush') { if (now) muted = now.key; end(); } });
  subscribeState(over);
}
/** The service tells when the last word was said. */
function over() { if (now && now.asked !== null && voiceAt() >= now.asked && voiceState().reading !== now.who) end(); }
/** The answer is over or was silenced: the button goes out when nothing is heard any more. */
function end() { if (!now) return; clearTimeout(now.idle); now = null; tell(); }

function begin(key, lang) {
  wire(); if (now) end(); const who = `r${++count}-${Date.now().toString(36)}`;
  const mine = now = { who, key, lang, text: '', done: false, idle: null, asked: null };
  mine.reader = createReader((text) => { ask('say', { text, lang: mine.lang, who }).then((r) => { if (now === mine && (!r || r.muted || !r.ok)) { muted = mine.key; end(); } }); });
  tell(); return mine;
}
function feed(mine, text, done) {
  clearTimeout(mine.idle); mine.text = text; mine.reader.feed(text, done);
  if (!done) { mine.idle = setTimeout(() => mine.reader.rest(), REST); return; }
  if (mine.done) return; mine.done = true;
  if (!mine.reader.said() && mine.reader.onlySeen()) ask('say', { text: tf('The answer is on the screen.'), who: mine.who });
  ask('over', { who: mine.who, question: asksBack(text) }).then((r) => { if (now !== mine) return; if (!r || r.reading !== mine.who) end(); else { mine.asked = r.at || 0; over(); } });
}

/** Reads one whole answer, or stops when it is that one that is being read. */
export function toggleReading(key, text) { if (now && now.key === key) { stopReading(); return; } if (now) ask('hush'); muted = ''; const mine = begin(key); feed(mine, text, true); }
/** An answer that is still being written: called whenever there is more of it. */
export function followReading(key, text, done = false) { if (muted === key) return false; if (!now || now.key !== key) { if (!String(text || '').trim()) return false; begin(key); } feed(now, text, done); return true; }
/** The answer that was being written is a message of the chat now. */
export function renameReading(from, to) { if (muted === from) muted = to; if (now && now.key === from) { now.key = to; tell(); } }
export function stopReading() { const was = now; if (was) muted = was.key; end(); ask('hush'); return !!was; }
export const readingKey = () => (now ? now.key : '');
export const isReading = (key) => !!now && now.key === key;
export const subscribeReading = (f) => { subs.add(f); return () => subs.delete(f); };
