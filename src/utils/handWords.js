// What SwoopDive's hands do, in words (owner's photo, 25 Dec 2026: the running line read "click 507 473").
//
// A place on the screen and an element's number (e12) say nothing to a person: a thing without a name is only "clicks on the screen".
// The hands' own language is in swoopdive/src/hand-lines.js and planner.js; the agent loop's steps come as { action, name … }.
import { tf } from '../i18n-dom.js';

const PLACE = /\s+(?:at\s+)?[([]?[-+]?\d{1,4}(?:[ ,x]+[-+]?\d{1,4})+[)\]]?$/i; // "Color +120 +0", "Next at 300 400"
const MARKS = { '"': '"', '“': '”', '‘': '’', "'": "'" };
const clean = (v) => {
  const t = String(v == null ? '' : v).replace(/\\[nrt]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 1 && MARKS[t[0]] === t[t.length - 1] ? t.slice(1, -1).trim() : t;
};
const KEYS = /^(?:(?:(?:cmd|command|ctrl|control|shift|alt|option|opt|win|meta|fn)\+)+\S+|cmd|ctrl|shift|alt|return|enter|esc|escape|tab|space|backspace|up|down|left|right|home|end|page ?up|page ?down|f\d{1,2})$/i;
const nameOf = (v) => { const t = clean(clean(` ${clean(v)}`.replace(PLACE, ''))); return /^(?:e?\d+)?$|^\{\w+\}$/i.test(t) ? '' : t.slice(0, 60); };

/** One action in words: ('click', 'Next product') → "clicks Next product"; '' for what is no step on the screen (a note, a word to the user). */
export function handInWords(action, what = '', { secret = false } = {}) {
  const act = String(action || '').toLowerCase().replace(/^(?:left|middle|mouse)_/, '').replace(/_/g, ' ').trim();
  const [first, ...more] = String(what == null ? '' : what).split(' = '); const value = clean(more.join(' = '));
  const name = nameOf(first);
  if (/^(?:type|paste|write)/.test(act)) { const text = /^\d+ characters?$/i.test(clean(what)) ? '' : clean(what).slice(0, 60); return secret ? tf('types the password') : text ? tf('types “{text}”', { text }) : tf('types a text'); }
  if (act === 'fill') return name ? tf('fills in {what}', { what: name }) : tf('types a text');
  if (/^(?:key|hotkey|combo)/.test(act)) return clean(what) ? tf('presses {key}', { key: clean(what).slice(0, 40) }) : tf('presses a key');
  if (/^(?:press|hold)$/.test(act) && KEYS.test(clean(what))) return tf('presses {key}', { key: clean(what) }); // "press cmd+a", but "press Save" is a button
  if (/^(?:click|press|tap|double|right|triple|react)/.test(act)) return name ? tf('clicks {what}', { what: name }) : tf('clicks on the screen');
  if (act === 'pick') return value || name ? tf('chooses {what}', { what: value || name }) : tf('clicks on the screen');
  if (act === 'on' || act === 'off') return name ? act === 'on' ? tf('switches {what} on', { what: name }) : tf('switches {what} off', { what: name }) : tf('clicks on the screen');
  if (act === 'set') return name && value ? tf('sets {what} to {value}', { what: name, value }) : tf('clicks on the screen');
  if (/^(?:open|goto|navigate|launch)/.test(act)) { const to = clean(what).replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, '').slice(0, 60); return to ? tf('opens {what}', { what: to }) : tf('opens an app'); }
  if (/^scroll/.test(act)) return tf('scrolls the page');
  if (/^(?:drag|stroke)/.test(act)) return act === 'stroke' ? tf('draws on the screen') : tf('drags something');
  if (/^(?:look|see$|screenshot|zoom|read screen)/.test(act)) return tf('looks at the screen');
  if (/^(?:hover|mouse move|move)/.test(act)) return tf('moves the pointer');
  if (/^wait/.test(act)) return tf('waits a moment');
  if (act === 'steer') return tf('presses {key}', { key: '↑ ↓ ← →' });
  if (/^(?:note|mark|tell|yours|quiet|facts|done|stop|say|ask)$/.test(act)) return '';
  return [act, name].filter(Boolean).join(' ');
}

const inARow = (list) => list.filter((x, i, all) => x && x !== all[i - 1]).join(' · ');
const WORDS = 'open|goto|click|double|right|hover|press|fill|pick|on|off|set|type|key|scroll|stroke|drag|react|steer|if|unless|until|each|wait|look|see|note|mark|tell|yours|quiet|facts|done|stop|say|ask|mail';
const NEXT = new RegExp(` · (?=(?:${WORDS})\\b)`);

/** What the quick way tells (electron/swoopdive-drive.js): lines of the hands' own language, `click 507 473 · type e4 "lamp"`. */
export function linesInWords(did) {
  return inARow(String(did || '').split(NEXT).map((line) => {
    const inner = /^\s*(?:if|unless|until|each)\b.*?:\s+(.*)$/i.exec(line); // "if Save password: click Not now"
    const m = /^\s*(\w+)\s*(?:e\d+\b\s*)?(.*)$/.exec(inner ? inner[1] : line);
    return m ? handInWords(m[1], m[2]) : '';
  }));
}

/** What a SwoopDive call does, in a few words: the job, or its steps ("clicks View menu · types “63*27”"). */
export function swoopdiveStep(a) {
  if (a.task) return String(a.task).slice(0, 90);
  if (a.did) return linesInWords(a.did).slice(0, 160);
  if (a.result) return String(a.result).slice(0, 90);
  return inARow((Array.isArray(a.steps) ? a.steps : [a]).map((s) => (s && s.action
    ? handInWords(s.action, s.name || s.target || s.text || s.combo || s.app || '', { secret: s.given === true || !!s.password }) : ''))).slice(0, 160);
}
