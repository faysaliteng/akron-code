'use strict';
/**
 * What the hands shall do, as plain lines: the counterpart of screen-stream.js. A model reads the screen as text and
 * writes one action per line; a line is carried out as soon as it ends. Every model that can write can do that, also one
 * that cannot call functions, and an action is about eight tokens instead of thirty: the hands start sooner and the
 * answer is over sooner.
 *
 *   open browser
 *   fill Seats = 5
 *   click Next
 *   done Your booking | You are booked.
 *
 * A step that has more to it may be written as JSON, with the fields of swoopdive_step.
 */
const MOD = process.platform === 'darwin' ? 'cmd' : 'ctrl';

const HANDS = `You write only lines like these, one action per line, no other words, no markdown:
open Calculator            an app comes to the front ("browser" is the user's browser)
click Next                 a control by its name, exactly as it stands on the screen, also when it is out of sight further down or up; it waits by itself until that name is there, so does fill; menus: click Format > Text > Center
click 511 413              the middle of a thing that has no name, or whose name is there more than once
double 511 413             also: right 511 413, double Name, right Name
fill Email = kim@example.com  clicks the field of that name and replaces what stands in it
pick Size = L              opens the list of that name and clicks the entry
on Bold                    a switch, a check box or a format button is on afterwards (off Bold: is off)
set Volume = 63            a slider stands exactly at that value afterwards (also 40%)
type Some text\\n           goes where the keyboard is; \\n is Return (a Windows path is written as it is: C:\\temp\\notes.txt)
key ${MOD}+l
scroll 20                  down 20 lines, about a screen (-20: up; scroll 20 at 300 400)
drag 100 200 > 300 400
react 320 410 x6           for what is too fast to ask you about, or comes again and again: the hands click by themselves, within hundredths of a second, each time the thing at that place or one just like it is there, here 6 times (react orange x3: whatever is orange; react 320 410 x9 key space: presses a key instead)
steer 300 200 > 480 350 x4  for a thing that moves with the arrow keys: it goes from the first place to the thing at the second, round what is in its way, then to the next one like that, here 4 in all (at the end: keys wasd, if letters move it)
if Save password: click Not now     only when these words are on the screen then (unless Total: …  only when they are not)
until Finished: click Next          again and again until these words are there
each 300 200 x8: click {text}       8 times, each time something new stands at that place: the hands read it themselves and do the line with it, without asking you ({text}: what stands there, {color}: the colour it is written in; also type {text}\\n)
wait Your order            until these words stand on the screen
wait gone Loading          until they have left (wait: until something changes, comes or goes away again, 1.5 s at most: the best one between lines when you do not know how long it takes; wait 700: exactly so many ms, only for what goes by the clock). Before a click by name and after your last line no wait is needed: the next screen comes by itself as soon as it shows what you did
look                       you get a picture of the screen (look 300 400: that place enlarged)
done Order 77 | It is ordered.   the job is over when the words before | stand on the screen; the sentence after it is read aloud to the user
stop It is sold out.       it cannot be done`;

const NUM = '(-?\\d+(?:\\.\\d+)?)'; const AT = new RegExp(`^${NUM}[ ,;]+${NUM}$`);
/** \n, \t and \\ as they are meant; anything else stays as it stands. */
const signs = (t) => String(t).replace(/\\([nrt\\])/g, (_, c) => ({ n: '\n', r: '\n', t: '\t', '\\': '\\' }[c]));
const PATH = /(?:(?<![a-z])[a-z]:\\(?!\\)|(?<![\\\w])\\\\(?=\w[\w.-]*\\(?!\\)))(?:(?!\\n(?:$|\\n))[^"\r\n<>|*?])*/gi;
const real = (t) => { const s = String(t); let out = ''; let i = 0; for (const m of s.matchAll(PATH)) { out += signs(s.slice(i, m.index)) + m[0]; i = m.index + m[0].length; } return out + signs(s.slice(i)); };
const bare = (t) => { const s = String(t).trim(); const m = /^(["'“‘`])(.*)(["'”’`])$/.exec(s); return m && { '"': '"', "'": "'", '“': '”', '‘': '’', '`': '`' }[m[1]] === m[3] && !m[2].includes(m[1]) ? m[2].trim() : s; };
/** Where a click goes: a place, or a name (a name with a place behind it is the place, and the name says what is meant there). */
function aim(t) {
  const s = bare(t); const p = AT.exec(s) || AT.exec(s.replace(/^at\s+(?=[-(\d])/i, '').replace(/^\((.*)\)$/, '$1').trim()); if (p) return { x: +p[1], y: +p[2] };
  const both = new RegExp(`^(.+?)\\s+(?:at\\s+)?${NUM}\\s*,\\s*${NUM}$`).exec(s); if (both) return { x: +both[2], y: +both[3], target: bare(both[1]) };
  return s ? { name: s } : null;
}
const ALL = `${MOD}+a`;
const ACTIONS = /^(click|drag|type|key|scroll|open|wait|look|point|mail|react|turn)$/;
/** A step written as JSON. Models mix the two ways of writing: what one of the verbs says is meant like the line. */
function fromJson(a) {
  if (Array.isArray(a)) { const all = a.map(fromJson); return all.length && all.every((x) => x && x.steps) ? { steps: all.flatMap((x) => x.steps) } : null; }
  if (!a || typeof a !== 'object' || typeof a.action !== 'string') return null; const pt = (p) => (Array.isArray(p) ? p : p && typeof p === 'object' ? [p.x, p.y] : null); const from = pt(a.from); const to = pt(a.to);
  if (ACTIONS.test(a.action)) { if (a.action === 'drag' && a.x == null && from && to) { const { from: _f, to: _t, ...rest } = a; return { steps: [{ ...rest, x: from[0], y: from[1], x2: to[0], y2: to[1] }] }; } return { steps: [a.action === 'wait' && a.ms != null && !a.text ? { ...a, full: true } : a] }; }
  const more = a.name != null && (a.value != null || a.text != null) ? `${a.name} = ${a.value != null ? a.value : a.text}` : a.name != null ? a.name : a.x != null ? `${a.x} ${a.y}` : a.text != null ? a.text : a.app != null ? a.app : ''; const x = readLine(`${a.action} ${more}`.trim()); return x && (x.end || (x.steps && x.steps.length)) ? x : null;
}
let fills = 0; const plainQuotes = (v) => { const q = /^"(.*)"$/.exec(v.trim()); return q && !q[1].includes('"') ? q[1] : v; };
/** One line → { steps } or { end } or null when it is no action. */
function readLine(line) {
  let s = String(line).replace(/\r$/, ''); const lead = /^\s*(?:[-*•]\s+|\d{1,2}[.)]\s+)?/.exec(s)[0]; s = s.slice(lead.length);
  // Some services end a line with the sign of a web page for it. In what is to be typed, <br> may be meant; </br> is never.
  s = s.replace(/\s*<\/br\s*>\s*$/i, ''); if (!/^(?:(?:if|unless|until|each)\b.*?:\s+)?(?:type|fill|set)\b/i.test(s)) s = s.replace(/\s*<br\s*\/?\s*>\s*$/i, '');
  if (!s.trim() || /^```/.test(s)) return { steps: [] };
  if (s[0] === '{') { try { return fromJson(JSON.parse(s.replace(/,\s*$/, ''))); } catch (_) { return null; } }
  const cond = /^(if|unless|until)\s+(.+?):\s+(\S.*)$/i.exec(s); if (cond) { const x = readLine(cond[3]); return x && x.steps && x.steps.length ? { steps: x.steps.map((a) => ({ ...a, [cond[1].toLowerCase()]: bare(cond[2]) })) } : null; }
  const every = /^each\s+(-?\d+)[ ,]+(-?\d+)(?:\s*(?:x|×|times)\s*(\d+))?\s*:\s+(\S.*)$/i.exec(s); if (every) { const x = readLine(every[4]); return x && x.steps && x.steps.length === 1 ? { steps: [{ ...x.steps[0], each: [+every[1], +every[2]], times: every[3] ? +every[3] : 1 }] } : null; }
  if (/^\d{1,4}[ ,]+\d{1,4}$/.test(s.trim())) return readLine(`click ${s.trim()}`); // a place and nothing else: the word before it got lost
  const m = /^([a-z]+)(?:[ \t]?(.*))?$/i.exec(s.replace(/^(double|right)[-_ ]?click\b/i, '$1')); if (!m) return null; const verb = m[1].toLowerCase(); const rest = m[2] || ''; const t = rest.trim();
  const pair = () => { const i = rest.search(/\s=(?:\s|$)|=/); if (i < 0) return null; const j = rest.indexOf('=', i); const a = bare(rest.slice(0, j)); return a ? [a, rest.slice(j + 1).replace(/^ /, '')] : null; };
  const step = (o) => (o ? { steps: [o] } : null); const at = (o, more = {}) => step(o && { action: 'click', ...o, ...more });
  switch (verb) {
    case 'open': return t ? step({ action: 'open', app: bare(t) }) : null;
    case 'click': case 'tap': case 'press': return /^(?:(?:cmd|ctrl|command|control|alt|option|shift)\+\S+|return|enter|escape|esc|tab)$/i.test(t) && verb === 'press' ? step({ action: 'key', combo: t }) : at(aim(t));
    case 'double': return at(aim(t.replace(/^click\s+/i, '')), { clicks: 2 });
    case 'right': return at(aim(t.replace(/^click\s+/i, '')), { button: 'right' });
    case 'on': case 'off': return t ? at({ name: bare(t) }, { on: verb === 'on' }) : null;
    case 'fill': { const p = pair(); if (!p) return null; const fill = (fills = (fills % 1e6) + 1); return { steps: [{ action: 'click', ...aim(p[0]), fill }, { action: 'key', combo: ALL, fill }, p[1] ? { action: 'type', text: real(plainQuotes(p[1])), fill } : { action: 'key', combo: 'delete', fill }] }; }
    case 'set': case 'slide': { const p = pair(); const o = p && aim(p[0]); return o && /^-?\d+(?:[.,]\d+)?\s*%?$/.test(p[1].trim()) ? step({ action: 'drag', ...o, value: p[1].trim() }) : p && p[1].trim() ? readLine(`fill ${rest}`) : null; }
    case 'pick': { const p = pair(); return p && p[1].trim() ? { steps: [{ action: 'click', ...aim(p[0]) }, { action: 'click', name: bare(p[1]) }] } : null; }
    case 'type': return rest ? step({ action: 'type', text: real(plainQuotes(rest)) }) : null;
    case 'key': case 'keys': return t ? step({ action: 'key', combo: t.replace(/\s*\+\s*/g, '+') }) : null;
    case 'scroll': { const p = new RegExp(`^(up|down)?\\s*${NUM}?(?:\\s+at\\s+${NUM}[ ,]+${NUM})?$`, 'i').exec(t); if (!p) return null; const n = p[2] == null ? 20 : +p[2]; return step({ action: 'scroll', dy: /up/i.test(p[1] || '') ? -Math.abs(n) : n, ...(p[3] ? { x: +p[3], y: +p[4] } : {}) }); }
    case 'drag': { const p = t.split(/\s*(?:->|→|>|\bto\b)\s*/).map((x) => AT.exec(x.trim())); return p.length === 2 && p[0] && p[1] ? step({ action: 'drag', x: +p[0][1], y: +p[0][2], x2: +p[1][1], y2: +p[1][2] }) : p.length > 2 && p.every(Boolean) ? step({ action: 'drag', x: +p[0][1], y: +p[0][2], path: p.slice(1).map((q) => [+q[1], +q[2]]) }) : null; }
    case 'wait': if (/^(?:until\s+)?gone[:\s]+\S/i.test(t)) return step({ action: 'wait', text: bare(t.replace(/^(?:until\s+)?gone[:\s]+/i, '')), gone: true, ms: 15000 }); { const n = /^(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)$/i.exec(t); if (n) return step({ action: 'wait', ms: Math.round(n[1] * 1000), full: true }); } return /^\d+(?:\s*ms)?$/.test(t) ? step({ action: 'wait', ms: parseInt(t, 10), full: true }) : t ? step({ action: 'wait', text: bare(t.replace(/^(?:until|for)\s+(?=\S)/, '')), ms: 10000 }) : step({ action: 'wait', ms: 1500 });
    case 'gone': return t ? step({ action: 'wait', text: bare(t), gone: true, ms: 15000 }) : null;
    case 'look': { const p = AT.exec(t); return step({ action: 'look', ...(p ? { x: +p[1], y: +p[2] } : {}) }); }
    case 'react': { const m2 = /^(?:(change)\s+)?(?:(-?\d+)[ ,]+(-?\d+)|([a-z]+(?: [a-z]+)?))?(?:\s*(?:x|×|times)\s*(\d+))?(?:\s+key\s+(\S+))?$/i.exec(t); if (!m2 || (!m2[2] && !m2[4])) return null; const times = m2[5] ? +m2[5] : 1; return step({ action: 'react', ...(m2[2] ? { x: +m2[2], y: +m2[3] } : { color: m2[4].toLowerCase() }), times, ms: Math.min(120000, 20000 + times * 2000), ...(m2[1] ? { when: 'change' } : {}), ...(m2[6] ? { combo: m2[6] } : {}) }); }
    case 'steer': { const q = /^(-?\d+)[ ,]+(-?\d+)\s*(?:->|→|>|\bto\b)\s*(-?\d+)[ ,]+(-?\d+)(?:\s*(?:x|×|times)\s*(\d+))?(?:\s+keys?\s+(\w+))?$/i.exec(t); if (!q) return null; const n = q[5] ? +q[5] : 1; const w = /^wasd$/i.test(q[6] || ''); return step({ action: 'react', when: 'steer', x: +q[1], y: +q[2], x2: +q[3], y2: +q[4], combo: w ? 'w' : 'up', times: n, ms: Math.min(120000, 30000 + n * 10000), ...(w ? { keys: 'wasd' } : {}) }); }
    case 'done': { const d = rest.replace(/^\s*\|(?=[^|]*[^|\s][^|]*\|)/, ''); const i = d.indexOf('|'); return { end: { how: 'done', proof: bare(i < 0 ? d.trim() : d.slice(0, i)), say: i < 0 ? '' : d.slice(i + 1).trim() } }; } // "done | words | sentence" as well
    case 'stop': return { end: { how: 'stop', say: t } };
    default: return null;
  }
}

/** `feed(all, over)` with everything written so far; over: the answer is complete, so the last line is too. steps: what the finished lines say, from: the line each came from; end: how the job shall end; odd: lines that are no action. */
function createLineReader() {
  let from = 0; const r = { steps: [], from: [], end: null, odd: [], feed };
  function feed(all, over = false) {
    const text = String(all || '');
    for (;;) {
      let i = text.indexOf('\n', from); if (i < 0) { if (!over || from >= text.length) break; i = text.length; }
      const line = text.slice(from, i); from = i + 1; const x = readLine(line);
      // An answer of several lines: what comes after the sentence belongs to it. Action lines after the end are no answer and are not carried out.
      if (r.end) { if (r.end.say && line.trim() && (!x || /^\s*(?:[-*•]|\d|\p{Lu})/u.test(line)) && !/^\s*(?:done|stop)\b/.test(line)) r.end.say += `\n${line.trim()}`; continue; }
      if (!x) r.odd.push(line.trim()); else if (x.end) r.end = x.end; else for (const s of x.steps) { r.steps.push(s); r.from.push(line.trim()); }
    }
    return r;
  }
  return r;
}
module.exports = { HANDS, createLineReader, readLine };
