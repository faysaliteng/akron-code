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
const { readMark } = require('./marks'); const { readRows } = require('./board'); const { readKeep } = require('./memory'); const { readSkill } = require('./skills'); const { readPlan } = require('./plans'); const { covered } = require('./addresses'); const { readWords } = require('./listening'); const { readTune } = require('./tunes');
const MOD = process.platform === 'darwin' ? 'cmd' : 'ctrl';

const HANDS = `You write only lines like these, one action per line, no other words, no markdown:
open Calculator            an app comes to the front ("browser" is the user's browser)
click Next                 a control by its name, exactly as it stands on the screen, also when it is out of sight further down or up; it waits by itself until that name is there, so does fill; menus: click Format > Text > Center
click 511 413              the middle of a thing that has no name, or whose name is there more than once (click 511 413 x5: five times there, one after the other; also click "Next" x3)
click Color +120 +0        a thing without a name, by the words beside it: 120 to the right of "Color", 0 below (fill Width +90 +0 = 20 as well). It waits for these words, so it can be written before they are there
double 511 413             also: right 511 413, double Name, right Name
hover Name                 the pointer only rests on it, nothing is pressed: for a menu or a hint that opens under the pointer (also hover 511 413)
press Name = 1500          the button stays down that many ms: for what wants a long press (also press 511 413 = 1500)
fill Email = kim@example.com  clicks the field of that name and replaces what stands in it
pick Size = L              opens the list of that name and clicks the entry
on Bold                    a switch, a check box or a format button is on afterwards (off Bold: is off)
set Volume = 63            a slider stands exactly at that value afterwards (also 40%)
type Some text\\n           goes where the keyboard is; \\n is Return (a Windows path is written as it is: C:\\temp\\notes.txt)
key ${MOD}+l
key volumeup               sound and music, whatever is in front: also volumedown, mute, playpause, nexttrack, previoustrack
scroll 20                  down 20 lines, about a screen (-20: up; scroll 20 at 300 400)
stroke 300 400 > 350 320 > 420 380 > 500 300     draws one smooth line through these points with the button held, as a hand does: to draw or to paint (at the end: in 2 s, for how slowly). A drag through more than two points makes corners
drag 100 200 > 300 400     also by name: drag Report.pdf > Archive (drag 100 200 > 300 400 rest 800: it waits 800 ms at the end before it lets go, where something has to open or snap in first)
react 320 410 x6           for what is too fast to ask you about, or comes again and again: the hands click by themselves, within hundredths of a second, each time the thing at that place or one just like it comes up, wherever that is, here 6 times. One at a time: nothing after it begins before it is over; for places that stay where they are, and for several at once, when … is the line (react orange x3: whatever is orange; react 320 410 x9 key space: presses a key instead)
steer 300 200 > 480 350  leads a thing that moves with the arrow keys from the first place to the thing at the second, round what is in its way, and on to the next one as soon as it comes up (at the end: x4 for four that are all there already, keys wasd if letters move it). Never lead anything key by key, that is too slow
arrange C _ / A B > A B / C _  things in rows, _ the one empty place, where a click moves only what is beside it: from the order they stand in now to the order they shall have. Your hands find the way and make all of its clicks. Never work out such a way yourself
${process.platform === 'darwin' ? `follow 320 200              for a thing that moves by itself: the pointer stays on it, beside whatever you do next, until the next click or drag\nfollow 320 200 hold         the same with the mouse button pressed on it and held down all the while (follow 320 200 hold 8 s: no longer than that; follow 320 200 click: keeps its eye on it, also among others that look the same, until all has come to rest, and clicks it then)\nfollow Red ticket hold      the same by the words that stand on it, wherever it is when the line is done, also when it was not there yet as you wrote it: this is how a moving thing is made ready for a word (when heard ticket always: follow Red ticket hold)\nlet go                      the pointer no longer follows, and the button comes up\n` : ''}${process.platform === 'darwin' ? `when change 300 200 always: key space   for whatever is to be done each time, as soon as or as fast as something shows; to look for it again and again is too slow. A place is watched beside everything else, also several at once: each time something else comes to stand there the hands press the key or click by themselves, within hundredths of a second (when green 300 200: click Go   as soon as it is green there; x9: nine times; in turn key b h m: the first time b, the next time h, then m; when off: no longer). It is made ready before it happens, for each place one line; for a row of places, evenly from the first to the last, one line for all: when blue 200 500 > 500 500 always: key a s d f   (a at 200 500, s at 300 500, f at 500 500)\nwhen yellow 200 300 > 500 300 always: note a s d f   for what is shown first and has to be repeated after it: the hands keep in mind which of these places lit up, one after the other, and press nothing (one place: when yellow 200 300 always: note a). when red 350 480 always: key noted   then presses each time the next one of the last row that was noted\nwhen line 350 480 always: key noted   each time a thin line goes over the place, whatever its colour (a mark that runs over notes or a scale); something that thin is not found by its colour\nwhen green in 400 300 > 520 400 always: key space   as soon as something in that whole part turns green, wherever in it and however thin it is: a frame, a cross-hair, a sign, one lamp among several. The part is drawn a little wider than the thing; when green anywhere always: key space   is the whole screen, for when you do not know where. What only moves into it in that colour does not count\n` : ''}play a 500 s 250 d          keys at their own times, here s half a second after a, and d a quarter after that (play a s d f every 400): a phrase of music, a rhythm
again Next until heard halt | enough: key space   for one button that is to be pressed over and over: the hands press it by themselves each time it is ready again (not pale or grey), as fast as it takes it, beside whatever you do next; when one of these words is said they do the line behind the colon at once and let it rest, and when it comes up anew after that, in the next round for example, they go on. Written once it holds for the whole job, and it can be written before the button is there (again 511 413 for a place; without until: over and over until when off)
if Save password: click Not now     only when these words are on the screen then (unless Total: …  only when they are not)
until Finished: click Next          again and again until these words are there
each 300 200 x8: click {text}       8 times, each time something new stands at that place: the hands read it themselves and do the line with it, without asking you ({text}: what stands there, {color}: the colour it is written in; also type {text}\\n)
wait Your order            until these words stand on the screen
wait gone Loading          until they have left (wait: until something changes, comes or goes away again, 1.5 s at most: the best one between lines when you do not know how long it takes; wait 700: exactly so many ms, only for what goes by the clock). Before a click by name no wait is needed, and after your last line neither wait nor look: the next screen comes by itself as soon as it shows what you did
look                       you get a picture of the screen (look 300 400: that place enlarged)
note Shop A 12.50          keeps something you will need later: in a long job what you read before is no longer there
mark done Uneed            in a job over many things: this one is through (mark skip SaaSHub | takes no entries from AI agents   it cannot be done, and why; mark later Fazier | waits for a mail)
tell Shield or sword? I take the sword now.   a sentence to the user while you go on: rarely, for what they want to know at once, or for a choice that is theirs; say what you do until they answer, and do it
think hard                 from your next answer on you think each step over before you write it: where a wrong step costs more than time does and cannot be taken back (think fast: as before)
yours Now you: three strokes below mine.     their turn: it is said to the user, your hands keep off, and the next picture comes when they have done something and rest, or with what they answer; so it is also the way to ask them something in the middle. It is the last line of an answer (yours Crop | Click here.  or  yours 300 400 | Click here.  your pointer rests on that place; only yours: they are not through yet, you wait on without a word)
quiet                      before done, when the user now talks with somebody or listens to something that you opened (a call, a meeting, a lesson): you say nothing and hear only your name until they call you
facts                      when the user wants what somebody says in a video, a talk or a call checked while it goes on: it is heard and looked up beside you, claim by claim, and shown to them. Start or find what they mean first, then write facts and done. What stands written on the screen you check yourself
listen                     for a job that goes by what this computer plays (a voice, a call, a lesson, a signal): from now on you hear it. As the last line of an answer: nothing to do until somebody speaks or something new comes up
when heard pause | halt: key space   made ready ahead: as soon as one of these words is said, the hands do the line by themselves, without asking you (when heard Omar + pause: both in one sentence; when heard next x5: …  five times, when heard next always: …  each time; when sound: …  as soon as anything sounds after silence; when off: none of them any more)
done Order 77 | It is ordered.   every part of the job is done, and it is over when the words before | stand on the screen; the sentence after it is read aloud to the user
stop It is sold out.       it cannot be done`;

/** Told only where a quick AI can look along (glances.js). */
const SEES = `

One more line, for what happens in a film, a game or the picture of a machine and is over before you could answer:
when seen the gate opens in 100 200 > 700 500 at "Now" always: key g     a quick helper looks at that part of the screen several times a second, and the hands do the line by themselves as soon as it sees that (in …: the part where it happens and no more; at "…": the words on the screen that show the right moment, if there are any: a look takes about a second, so the thing is made out before, as soon as it begins, and the line is done in the very moment these words come up; they belong there and not into what is seen; from "Set" at "Now": when words announce it shortly before, it is looked at only from then on, which is quicker; always or x3 as with when heard). Say how it looks from its first beginning, and what sets it apart from the others. One line for each thing, all of them in one answer and before it starts. There stands for the place where it was seen: when seen a parcel with a red label in 100 200 > 900 500 always: click there. follow there click   is for what closes over it, or carries it off among others that look the same (a lid, a card that is turned over): the pointer stays on that, and clicks it when all has come to rest. For a colour, a light or words at a known place the other when … lines are quicker.`;

const NUM = '(-?\\d+(?:\\.\\d+)?)'; const AT = new RegExp(`^${NUM}[ ,;]+${NUM}$`);
/** \n, \t and \\ as they are meant; anything else stays as it stands. */
const signs = (t) => String(t).replace(/\\([nrt\\])/g, (_, c) => ({ n: '\n', r: '\n', t: '\t', '\\': '\\' }[c]));
const PATH = /(?:(?<![a-z])[a-z]:\\(?!\\|[nrt](?:\s|\\[nrt]|$))|(?<![\\\w])\\\\(?=\w[\w.-]*\\(?!\\)))(?:(?!\\n(?:$|\\n))[^"\r\n<>|*?])*/gi;
const real = (t) => { const s = String(t); let out = ''; let i = 0; for (const m of s.matchAll(PATH)) { out += signs(s.slice(i, m.index)) + m[0]; i = m.index + m[0].length; } return out + signs(s.slice(i)); };
const bare = (t) => { const s = String(t).trim(); const m = /^(["'“‘`])(.*)(["'”’`])$/.exec(s); return m && { '"': '"', "'": "'", '“': '”', '‘': '’', '`': '`' }[m[1]] === m[3] && !m[2].includes(m[1]) ? m[2].trim() : s; };
/** Where a click goes: a place, or a name (a name with a place behind it is the place, and the name says what is meant there). */
function aim(t) {
  const s = bare(t); const p = AT.exec(s) || AT.exec(s.replace(/^at\s+(?=[-(\d])/i, '').replace(/^(?:\((.*)\)|\[(.*)\])$/, '$1$2').trim()); if (p) return { x: +p[1], y: +p[2] };
  const both = new RegExp(`^(.+?)\\s+(?:at\\s+)?${NUM}\\s*,\\s*${NUM}$`).exec(s) || /^(.+?)\s+(?:at\s+)?(?:\((?=.*\)$)|\[(?=.*\]$))(-?\d{2,4})\s*[ ,]\s*(-?\d{2,4})[)\]]$/.exec(s) || /^(.+?)\s+at\s+(-?\d{3,4}|\d{1,4}(?=\s+\d{3}))\s+(-?\d{1,4})$/.exec(s); if (both) return { x: +both[2], y: +both[3], target: bare(both[1]) };
  return s ? { name: s } : null;
}
const inMs = (n, unit) => Math.round(Number(n) * (unit && /^s/i.test(unit) ? 1000 : 1));
/** "Record = 1500", "511 413 = 1.5 s": what is pressed, and for how long. A small number without a unit belongs to the name: "Qty = 2". */
const pressOf = (t) => { const m = /^(.+?)\s*=\s*(\d+(?:\.\d+)?)\s*(ms|s|secs?|seconds?)?$/i.exec(String(t).replace(/(=\s*\d{1,3}),(\d{3})(?=\s*(?:ms)?\s*$)/i, '$1$2')); return m && (m[3] || +m[2] >= 200 || AT.test(m[1])) ? [m[1], inMs(m[2], m[3])] : null; };
const ALL = `${MOD}+a`;
const ACTIONS = /^(click|drag|type|key|scroll|open|wait|look|point|mail|react|turn)$/;
/** "when heard stop: key space": what sets it off, how often, and what is done then. One click or key is made ready in the hands (`arm`), everything else is done as lines when its moment comes. */
let arms = 0;
/** "when change 300 200: key a": a place is watched beside everything else, and one plain key or click is done each time something else comes to stand there. */
const WITHIN = /^(when\s+[^:]*?)\s+(?:any\s*where\s+)?(?:with|insi)?(?:in|de)\s+(?=-?\d)/i;
function readWatch(s0) {
  const all = /^when\s+([a-z]+(?: [a-z]+)?|#[0-9a-f]{6})\s+(?:any\s*where|somewhere)(?:\s+on\s+(?:the\s+)?screen)?(?:\s*(?:(?:x|×)\s*(\d+)|(always|each time|every time)))?\s*:\s*(\S.*)$/i.exec(s0);
  if (all && !/^(?:i |you )?(?:heard?|hears?|sounds?|seen?|tune|beat|change[sd]?|something)\b|\bline$/i.test(all[1])) { const x = readLine(all[4]); if (!x || !x.steps || x.steps.length !== 1 || !plainOne(x.steps[0])) return null; const { action: _a, ...rest } = x.steps[0]; return { steps: [{ action: 'react', when: 'armed', arm: `a${arms = (arms % 1e6) + 1}`, ...rest, within: 'all', times: all[3] ? 1000 : all[2] ? Math.max(1, Math.min(1000, +all[2])) : 1, color: all[1].toLowerCase() }] }; }
  const within = WITHIN.test(s0); const s = String(s0).replace(WITHIN, '$1 ');
  const m = /^when\s+(?:(change|changes|changed|something)|([a-z]+(?: (?!at\b)[a-z]+)?|#[0-9a-f]{6}))\s+(?:at\s+)?(-?\d+)[ ,]+(-?\d+)(?:\s*(?:>|›|→|to)\s*(-?\d+)[ ,]+(-?\d+))?(?:\s*(?:(?:x|×)\s*(\d+)|(always|each time|every time)))?\s*:\s*(\S.*)$/i.exec(s); if (!m || /^(?:i |you )?(?:heard?|hears?|sounds?|tune|beat)\b/i.test(m[2] || '')) return null;
  const line = /(?:^|\s)line$/i.test(m[2] || ''); const times = (n) => (m[8] ? 1000 : m[7] ? Math.max(1, Math.min(1000, +m[7])) : n); const place = (x, y, more, n = 1) => ({ action: 'react', when: 'armed', arm: `a${arms = (arms % 1e6) + 1}`, ...more, x2: x, y2: y, times: times(n), ...(line ? { line: true } : m[2] ? { color: m[2].toLowerCase() } : {}) });
  const plain = (l) => { const x = readLine(l); if (!x || !x.steps || x.steps.length !== 1 || !plainOne(x.steps[0])) return null; const { action: _a, ...rest } = x.steps[0]; return rest; }; const each = (t) => { const l = t.split(/[\s,|]+/).filter((k) => k && !/^(?:keys?|then|and)$/i.test(k)); const p = l.map((k) => plain(`key ${k}`)); return p.length && p.every(Boolean) ? p.map((x) => x.combo) : null; }; // each of them has to be a plain key, not only the first
  if (/^(?:keys?|press|play)\s+(?:the\s+)?(?:next\s+)?noted?(?:\s+keys?|\s+one)?\W*$/i.test(m[9])) return m[5] ? null : { steps: [place(+m[3], +m[4], { combo: 'space', noted: true })] };
  // A whole part of the screen: one place, whatever is thin or stands somewhere in it.
  if (within && m[5]) { const [a, b, c, d] = [+m[3], +m[4], +m[5], +m[6]]; const p = plain(m[9]); return p && m[2] && !line && Math.abs(c - a) >= 4 && Math.abs(d - b) >= 4 ? { steps: [place(Math.round((a + c) / 2), Math.round((b + d) / 2), { ...p, within: [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)] })] } : null; }
  const kept = /^notes?\s+(\S.*)$/i.exec(m[9]);
  if (kept || m[5]) { const keys = each(kept ? kept[1] : (/^keys?\s+(\S.*)$/i.exec(m[9]) || [])[1] || ''); if (!keys || (m[5] ? keys.length < 2 || keys.length > 40 : keys.length !== 1)) return null; const [x, y, w, h] = [+m[3], +m[4], +(m[5] || m[3]) - m[3], +(m[6] || m[4]) - m[4]]; const n = Math.max(1, keys.length - 1); return { steps: keys.map((combo, k) => place(Math.round(x + w * k / n), Math.round(y + h * k / n), { combo, ...(kept ? { jot: true } : {}) })) }; }
  const row = /^(?:in turn|one after the other)[:,]?\s+keys?\s+(\S.*)$/i.exec(m[9]); const turn = row ? each(row[1]) : null; if (row && !turn) return null; const p = turn ? { combo: turn[0] } : plain(m[9]); return p ? { steps: [place(+m[3], +m[4], { ...p, ...(turn && turn.length > 1 ? { turn } : {}) }, turn ? turn.length : 1)] } : null;
}
/** "again Next until heard stop: key space": one thing is pressed over and over, as fast as it takes it, beside everything else; the words after "until heard" (or a sound) let it rest and do their line. */
function readAgain(s) {
  const m = /^(?:again|keep (?:clicking|pressing))\s+(?!and\b)(\S.*?)(?:\s*[,;]?\s+until\s+((?:heard?|hears?|sounds?)\b.*))?$/i.exec(s); if (!m || /^(?:again\W*)$/i.test(m[1])) return null;
  const o = aim(m[1].replace(/^(?:click|press)\s+/i, '').replace(/\s+(?:always|each time|every time)$/i, '')); if (!o || !plainOne({ action: 'click', ...o })) return null; const id = `a${arms = (arms % 1e6) + 1}`; const step = { action: 'react', when: 'armed', arm: id, ...o, again: true, times: 1000 };
  if (!m[2]) return { steps: [step] }; const deed = /:\s+\S/.test(m[2]); const w = readWhen(`when ${deed ? m[2].replace(/(?:\s*(?:always|each time|every time))?\s*:\s+(?=\S)/i, ' always: ') : `${m[2].replace(/\W+$/, '')} always: key space`}`); if (!w || !w.when) return null;
  return deed ? { steps: [...w.steps, step], when: { ...w.when, rests: true } } : { steps: [step], when: { ...w.when, quick: false, steps: [], says: 'it rests', rests: true } }; // without a line behind it the words only let it rest
}
/** What can be made ready in the hands: one click or one key that is not a shortcut, Return or Delete. */
const plainOne = (a) => ['click', 'key'].includes(a.action) && Object.keys(a).every((k) => ['action', 'x', 'y', 'name', 'combo', 'target'].includes(k)) && !(a.action === 'key' && /^(?:return|enter|delete|backspace|forwarddelete)$|\+/i.test(a.combo)) && !/[>›→]/.test(a.name || '');
/** Why a line that looks like one is none, where the AI can do something about it; '' otherwise. */
function whyNot(line) {
  let s = String(line).trim(); if (/^\{/.test(s)) { try { const a = JSON.parse(s); s = a && typeof a.action === 'string' ? (/^(?:when|follow)$/i.test(a.action) ? madeReady(a) : a.action) : ''; } catch (_) { return ''; } }
  if (readLine(s)) return ''; const m = /^when\s+(?!(?:i\s+|you\s+)?(?:hear|sound|tune|beat))\S.*?\d(?:\s*(?:(?:x|×)\s*\d+|always|each time|every time))?\s*:\s*(\S.*)$/i.exec(s); const x = m && readLine(m[1]); if (!x || !x.steps || !x.steps.length) return '';
  const [a] = x.steps; return x.steps.length === 1 && a.action === 'key' ? `${/\+/.test(a.combo) ? 'a shortcut' : `the key ${a.combo}`} is never pressed in advance at a place that is watched, because it can send or delete something: let it click the button there instead, when change X Y always: click X Y` : x.steps.length > 1 || !plainOne(a) ? 'at a place that is watched only one click or one plain key can be made ready' : '';
}
/** when seen the gate opens in 100 200 > 700 500 at "Now" always: key g. What is seen is told in words, for something moves or happens there that no colour and no word stands for (glances.js). */
const THERE = /^((?:double |right )?click|follow|point(?: at)?|scroll (?:up|down)|drag)\s+there\b/i; const atSpot = (t, x, y) => String(t).replace(THERE, (_, d) => `${d} ${Math.round(x)} ${Math.round(y)}`);
function readSeen(s) {
  const w = /^when\s+(?:i\s+|you\s+)?see(?:n|s)?\b\s*:?\s*(.*)$/i.exec(s); if (!w) return null; const all = ` ${w[1]}`;
  for (const m of all.matchAll(/:\s+(?=\S)/g)) {
    const then = all.slice(m.index + m[0].length); const where = THERE.test(then); const x = readLine(atSpot(then, 1, 1)); if (!x || !x.steps || !x.steps.length || x.when || x.steps.some((a) => a.action === 'yours' || a.when === 'armed')) continue; let head = all.slice(0, m.index).trim(); let left = 1; let at = ''; let from = ''; let area = null;
    for (let more = true; more;) {
      more = false; const n = /^(.*?)[\s,]+(?:(?:x|×)\s*(\d+)|(\d+)\s*(?:x|×|times)|(always|each time|every time))$/i.exec(head); if (n) { head = n[1]; left = n[4] ? 1000 : Math.max(1, Math.min(1000, +(n[2] || n[3]))); more = true; }
      const q = /^(.*?)[\s,]+at\s+["“”„]([^"“”„]{1,60})["“”]$/i.exec(head); if (q) { head = q[1]; at = q[2].trim(); more = true; }
      const f = /^(.*?)[\s,]+from\s+["“”„]([^"“”„]{1,60})["“”](?:\s+on)?$/i.exec(head); if (f) { head = f[1]; from = f[2].trim(); more = true; }
      const b = /^(.*?)[\s,]+in\s+(\d{1,4})[ ,]+(\d{1,4})\s*(?:>|→|to|-|–|,)?\s*(\d{1,4})[ ,]+(\d{1,4})$/i.exec(head); if (b) { head = b[1]; area = b.slice(2).map(Number); more = true; }
    }
    const seen = head.replace(/^["“]|["”]$/g, '').trim(); if (seen.length < 3 || seen.length > 200) return null; const id = `a${arms = (arms % 1e6) + 1}`; const [a] = x.steps; const one = !where && x.steps.length === 1 && plainOne(a); const { action: _a, when: _w, ...rest1 } = a;
    return { steps: one ? [{ action: 'react', when: 'armed', arm: id, ...rest1 }] : [], when: { id, seen, ...(at ? { at } : {}), ...(from ? { from } : {}), ...(where ? { where: true } : {}), ...(area ? { area } : {}), left, quick: one, steps: x.steps, says: then.trim() } };
  }
  return null;
}
function readWhen(s) {
  const eyes = readSeen(s); if (eyes) return eyes;
  const place = readWatch(s); if (place) return place;
  if (/^when\s+off\W*$/i.test(s)) return { steps: [], when: { off: true } }; const w = /^when\s+(?:i\s+|you\s+)?(hear(?:d|s)?|sounds?|tune|beat)\b\s*:?\s*(.*)$/i.exec(s); if (!w) return null; const kind = w[1].toLowerCase(); const sound = !/^h/.test(kind);
  for (const m of ` ${w[2]}`.matchAll(sound ? /:?\s+(?=\S)/g : /:\s+(?=\S)/g)) {
    const rest = ` ${w[2]}`; const then = rest.slice(m.index + m[0].length); const x = readLine(then); if (!x || !x.steps || !x.steps.length || x.when || x.steps.some((a) => a.action === 'yours' || a.when === 'armed')) continue; let head = rest.slice(0, m.index).trim(); let left = 1;
    const mid = sound ? null : /^(.*?\S)[\s,]+((?:x|×)\s*\d+|always|each time|every time)[\s,]+((?:without|but not|not)\s+\S.*)$/i.exec(head); if (mid) head = `${mid[1]} ${mid[3]} ${mid[2]}`; // “always” before what must not be there means the same
    const n = /^(.*?)[\s,]*(?:(?:x|×)\s*(\d+)|(\d+)\s*(?:x|×|times)|(always|each time|every time))$/i.exec(head); if (n) { head = n[1]; left = n[4] ? 1000 : Math.max(1, Math.min(1000, +(n[2] || n[3]))); } const own = kind === 'tune' ? (/^(?:again)?$/i.test(head.trim()) ? 'again' : (/^(?:no\.?\s*|number\s*|#\s*)?(\d{1,2})(?:\s+again)?$/i.exec(head.trim()) || []).slice(1).map((x) => ({ nr: +x }))[0] || readTune(head)) : null; if (kind === 'tune' && !own) return null; const said = sound ? null : readWords(head); if (!sound && !said) return null;
    const id = `a${arms = (arms % 1e6) + 1}`; const [a] = x.steps; const chase = x.steps.length === 1 && a.action === 'react' && a.when === 'follow' && !a.rest; const one = x.steps.length === 1 && plainOne(a);
    const { action: _a, when: _w, ...rest1 } = a; return { steps: chase ? [{ action: 'react', when: 'armed', does: 'follow', arm: id, ...rest1 }] : one ? [{ action: 'react', when: 'armed', arm: id, ...rest1 }] : [], when: { id, ...(own ? { tune: own, wrote: own } : kind === 'beat' ? { onBeat: true } : sound ? { sound: true } : said), left, quick: one || chase, steps: x.steps, says: then.trim() } };
  }
  return null;
}
let fills = 0; const deed = () => ({ fill: (fills = (fills % 1e6) + 1) }); // several strokes that are one deed
/** The steps of a line under its condition (if, unless, until), which holds for all of its strokes. They are marked as one line, not as a fill: keys of a fill have to go into the field that was clicked, these go wherever the keyboard is. */
const under = (steps, c) => { const line = steps.length > 1 && steps[0].fill == null && Object.keys(c).length ? { line: deed().fill } : {}; return steps.map((a) => ({ ...a, ...line, ...c })); };
/** A field is clicked, and what stands in it is replaced. */
const fillIn = (at, text) => { const f = deed(); return { steps: [{ action: 'click', ...at, ...f }, { action: 'key', combo: ALL, ...f }, text ? { action: 'type', text, ...f } : { action: 'key', combo: 'delete', ...f }] }; };
/** `card "Everyday card" number in "Card number"`, `address "Home" street`: a line out of the wallet. What is typed the AI never sees; a name behind "in" is clicked first. */
const PURSE = { card: { number: 'number', 'card number': 'number', no: 'number', pan: 'number', holder: 'holder', name: 'holder', 'name on card': 'holder', 'name on the card': 'holder', cardholder: 'holder', 'card holder': 'holder', expiry: 'expiry', expires: 'expiry', expiration: 'expiry', 'expiry date': 'expiry', 'expiration date': 'expiry', 'valid until': 'expiry', 'valid thru': 'expiry', date: 'expiry', month: 'month', 'expiry month': 'month', year: 'year', 'expiry year': 'year', code: 'code', cvc: 'code', cvv: 'code', cvv2: 'code', 'security code': 'code' }, address: { name: 'name', 'full name': 'name', street: 'street', 'street address': 'street', postcode: 'postcode', 'postal code': 'postcode', zip: 'postcode', 'zip code': 'postcode', town: 'town', city: 'town', region: 'region', state: 'region', county: 'region', country: 'country', phone: 'phone', 'phone number': 'phone', mail: 'mail', email: 'mail', 'e-mail': 'mail' } };
function purseLine(verb, t) {
  const m = /^(.*?)(?:\s+(?:in(?:to)?|at)\s+(\S.*))?$/i.exec(t); const quoted = /^\s*["“”'‘«](.+?)["”“'’»]\s*(.*)$/.exec(t); let name = ''; let rest = m[1]; let where = m[2] || '';
  if (quoted) { name = quoted[1].trim(); const q = /^(.*?)(?:\s*(?:^|\s)(?:in(?:to)?|at)\s+(\S.*))?$/i.exec(quoted[2]); rest = q[1]; where = q[2] || ''; }
  const list = PURSE[verb]; const w = rest.replace(/[:=.]+\s*$/, '').trim(); let part = ''; for (const k of Object.keys(list).sort((a, b) => b.length - a.length)) { const l = w.toLowerCase(); if (l === k || (!quoted && l.endsWith(` ${k}`))) { part = list[k]; if (!quoted) name = w.slice(0, w.length - k.length).trim(); break; } }
  if (!part) return null; const act = { action: 'type', [verb]: bare(name), part, text: '' }; if (!where) return { steps: [act] }; const o = aim(where); if (!o) return { steps: [act] }; const f = deed(); return { steps: [{ action: 'click', ...o, ...f }, { ...act, ...f }] };
}
/** One or several things written as JSON in one line, with commas between them or not; null when there is anything else. */
function parts(s) {
  try { return [].concat(JSON.parse(s.replace(/,\s*$/, ''))); } catch (_) { /* several, or none */ }
  const all = []; let deep = 0; let from = 0; let text = false; for (let i = 0; i < s.length; i++) { const c = s[i]; if (text) { if (c === '\\') i++; else if (c === '"') text = false; } else if (c === '"') text = true; else if (c === '{') { if (!deep++) { if (/[^\s,]/.test(s.slice(from, i))) return null; from = i; } } else if (c === '}' && !--deep) { try { all.push(JSON.parse(s.slice(from, i + 1))); } catch (_) { return null; } from = i + 1; } }
  return all.length && !deep && !/[^\s,]/.test(s.slice(from)) ? all : null;
}
/** "tab", "cmd c" and "ctrl-c" for cmd+c and ctrl+c, "down x3": what is pressed, once or several times. */
const MODS = '(?:cmd|command|ctrl|control|alt|option|shift|meta|win)';
function keysOf(t) {
  const n = /^(\S.*?)\s+(?:[x×]\s*(\d+)|(\d+)\s*(?:x|×|times))$/i.exec(t); const combo = (n ? n[1] : t).replace(/\s*\+\s*/g, '+').replace(new RegExp(`(?<=^|[+\\s-])(${MODS})(?:\\s+|-)(?=\\S)`, 'gi'), '$1+');
  return { steps: Array.from({ length: n ? Math.max(1, Math.min(100, +(n[2] || n[3]))) : 1 }, () => ({ action: 'key', combo })) };
}
/** "follow" and "when" written as JSON, as the line that they mean: a word that stands there alone is as good as one with true behind it. Null for anything that is not clear. */
function madeReady(a) {
  const on = (k) => a[k] === true || /^(?:true|yes)$/i.test(String(a[k])); const has = (k) => a[k] != null && a[k] !== false && typeof a[k] !== 'object'; const place = a.x != null && a.y != null ? `${a.x} ${a.y}` : '';
  if (/^follow$/i.test(a.action)) return place || typeof a.name === 'string' ? `follow ${place || JSON.stringify(a.name)}${on('hold') || on('press') ? ' hold' : on('click') || on('rest') ? ' click' : ''}${Number(a.ms) > 0 ? ` ${Math.round(a.ms / 100) / 10} s` : Number(a.seconds) > 0 ? ` ${a.seconds} s` : ''}` : '';
  const then = a.then != null ? a.then : a.do; const t = then && typeof then === 'object' && !Array.isArray(then) ? then : null; const deed = typeof then === 'string' ? then.trim() : !t || typeof t.action !== 'string' ? '' : t.combo != null ? `key ${t.combo}` : /^follow$/i.test(t.action) ? madeReady(t) : t.x != null && t.y != null ? `${t.action} ${t.x} ${t.y}` : t.name != null ? `${t.action} ${t.name}` : '';
  const what = has('heard') ? `heard ${a.heard}` : on('sound') ? 'sound' : place ? `${has('color') ? a.color : has('colour') ? a.colour : 'change'} ${place}` : ''; const times = on('always') ? ' always' : Number(a.times) > 1 ? ` x${Math.round(a.times)}` : ''; return what && deed && !/\n/.test(deed) ? `when ${what}${times}: ${deed}` : '';
}
/** A step written as JSON. Models mix the two ways of writing: what one of the verbs says is meant like the line. */
function fromJson(a) {
  if (Array.isArray(a)) { const all = a.map(fromJson); return all.length && all.every((x) => x && x.steps && !x.note && !x.mark && !x.when) ? { steps: all.flatMap((x) => x.steps) } : null; }
  if (!a || typeof a !== 'object' || typeof a.action !== 'string') return null; const pt = (p) => (Array.isArray(p) ? p : p && typeof p === 'object' ? [p.x, p.y] : null); const from = pt(a.from); const to = pt(a.to);
  if (ACTIONS.test(a.action)) { if (a.action === 'drag' && a.x == null && from && to) { const { from: _f, to: _t, ...rest } = a; return { steps: [{ ...rest, x: from[0], y: from[1], x2: to[0], y2: to[1] }] }; } return { steps: [a.action === 'wait' && a.ms != null && !a.text ? { ...a, full: true } : a] }; }
  const held = /^(?:press|longpress)$/i.test(a.action) && (a.x != null || a.name != null) ? Number(a.press != null ? a.press : a.ms != null ? a.ms : a.x != null ? a.value : NaN) : 0;
  if (held > 0) { const { action: _a, value: _v, ms: _m, ...rest } = a; return { steps: [{ ...rest, action: 'click', press: Math.max(50, Math.min(10000, held)) }] }; }
  const c = Object.fromEntries(['if', 'unless', 'until'].filter((k) => a[k]).map((k) => [k, a[k]])); const text = a.value != null ? a.value : a.text;
  if (/^fill$/i.test(a.action) && text != null && (a.name != null || a.x != null)) { const x = fillIn(a.x != null ? { x: a.x, y: a.y } : { name: String(a.name) }, real(text)); return { steps: under(x.steps, c) }; }
  if (/^(?:follow|when)$/i.test(a.action)) { const l = madeReady(a); return l ? readLine(l) : null; }
  if (/^arrange$/i.test(a.action)) { const [now, wanted] = [a.now != null ? a.now : a.from, a.wanted != null ? a.wanted : a.to]; const one = wanted != null ? wanted : now; return one != null && typeof one !== 'object' ? readLine(`arrange ${wanted == null || now == null || typeof now === 'object' ? '' : now} > ${one}`) : null; }
  if (/^steer$/i.test(a.action)) { // the line it means: from where, to where, how often, with which keys
    const spot = (x, y, p) => { const q = x != null && y != null ? [x, y] : pt(p) || (typeof p === 'string' ? (AT.exec(p.trim()) || []).slice(1) : []); return q.length === 2 && q.every((n) => n !== '' && n !== null && Number.isFinite(Number(n))) ? q.map((n) => Math.round(n)).join(' ') : ''; }; const [f, t] = [spot(a.x, a.y, a.from), spot(a.x2, a.y2, a.to)];
    return f && t ? readLine(`steer ${f} > ${t}${Number(a.times) > 0 ? ` x${Math.round(a.times)}` : ''}${/^(?:wasd|letters?)$/i.test(String(a.keys || '')) ? ' keys wasd' : ''}`) : null;
  }
  if (/^mark$/i.test(a.action)) return readLine(`mark ${a.state || 'done'} ${a.item || a.name || a.text || ''}${a.why ? ` | ${a.why}` : ''}`);
  const more = a.name != null && (a.value != null || a.text != null) ? `${a.name} = ${a.value != null ? a.value : a.text}` : a.name != null ? a.name : a.x != null ? `${a.x} ${a.y}` : a.text != null ? a.text : a.app != null ? a.app : ''; if (more !== '' && /\s/.test(a.action.trim())) return null; const x = readLine(`${a.action} ${/^(?:note|done|stop)$/i.test(a.action) ? String(more).replace(/\s*\n\s*/g, '; ') : more}`.trim()); if (!x || !Object.keys(c).length) return x && ((x.steps && x.steps.length) || Object.keys(x).some((k) => k !== 'steps')) ? x : null; // whatever a line can say beside its steps (what it waits for, that it listens) is said here too
  return x.steps && x.steps.length && !x.when ? { steps: under(x.steps, c) } : null;
}
const plainQuotes = (v) => { const q = /^"(.*)"$/.exec(v.trim()); return q && !q[1].includes('"') ? q[1] : v; };
/** What a thought behind a place begins with when it takes the place back, and what it says when it may do so. */
const TAKEN = /^\(?(?:no|nope|wait|actually|sorry|oops|never\s?mind|h+m+|skip|don['’]t|do not|nein|nicht|halt|warte|moment)(?!\p{L})/iu;
const UNSURE = /(?<!\p{L})(?:no|not|n['’]t|already|instead|rather|if|unless|or|maybe|perhaps|let me|let['’]s|nicht|kein\p{L}*|schon|lieber|doch|oder|falls|wenn|vielleicht)(?!\p{L})/iu;
/** One line → { steps } or { end } or null when it is no action. */
function readLine(line) {
  let s = String(line).replace(/\r$/, ''); const lead = /^\s*(?:[-*•]\s+|\d{1,2}[.)]\s+)?/.exec(s)[0]; s = s.slice(lead.length);
  const set = /^(`{1,2}|\*\*)([a-z{].*)\1\s*$/i.exec(s); if (set && !set[2].includes(set[1])) s = set[2]; // the whole line as code, or in bold type
  // Some services end a line with the sign of a web page for it. In what is to be typed, <br> may be meant; </br> is never.
  if (/^(?:click|double|right|drag|key|scroll|open|wait|mark|look)\b/i.test(s)) s = s.replace(/\\n\s*(?:look|wait)?\s*$/i, ''); /* a line end written out as two letters, as after a text; a look comes by itself */
  s = s.replace(/\s*<\/br\s*>\s*$/i, ''); if (!/^(?:(?:if|unless|until|each)\b.*?:\s+)?(?:type|fill|set)\b/i.test(s)) s = s.replace(/\s*<br\s*\/?\s*>\s*$/i, '');
  // Some models put a tag of their own around their lines ("<target>click 275 194" ... "look</target>"). What they think aloud in one stays talk.
  const tag = /^<\/?([a-z][\w-]{0,20})>\s*(.*)$/i.exec(s); if (tag && !/^(?:think|thinking|thought|reason|reasoning|analysis)$/i.test(tag[1])) return readLine(tag[2]);
  if (!/^(?:(?:if|unless|until|each)\b.*?:\s+)?(?:type|fill|set)\b/i.test(s)) s = s.replace(/^([^<]*[^<\s])\s*<\/[a-z][\w-]*>\s*$/i, '$1');
  if (!s.trim() || /^```/.test(s)) return { steps: [] };
  if (/^(?:\[\s*)?\{/.test(s)) { const all = parts(s) || (/"action"\s*:\s*"(?:follow|when)"/i.test(s) ? parts(s.replace(/([,{]\s*)"(hold|press|click|rest|always|change|sound)"(?=\s*[,}])/gi, (_, c, w) => `${c}"${w.toLowerCase()}":true`)) : null); return all && (all.length > 1 ? fromJson(all) : fromJson(all[0])); }
  { const k = /^keep\s+(?:this\s+|the\s+|that\s+|my\s+)?program\b\s*[|:,\u2013-]?\s*(.*)$/i.exec(s); if (k) return { steps: [], keep: { program: true, text: k[1].trim() } }; }
  if (/^when\s/i.test(s)) return readWhen(s); if (/^(?:again|keep (?:clicking|pressing))\s/i.test(s)) { const x = readAgain(s); if (x) return x; }
  // The words of a condition may have a colon in them ("until Status: Ready: click Refresh"): they end where an action begins.
  const cond = /^(if|unless|until)\s+(\S.*)$/i.exec(s); if (cond) { for (const last of [false, true]) for (const m of cond[2].matchAll(/:\s+(?=\S)/g)) { const then = cond[2].slice(m.index + m[0].length); const x = m.index && (last || !/^[a-z]+:\s/i.test(then)) ? readLine(then) : null; if (x && x.steps && x.steps.length) return { steps: under(x.steps, { [cond[1].toLowerCase()]: bare(cond[2].slice(0, m.index)) }) }; } return null; }
  const every = /^each\s+(-?\d+)[ ,]+(-?\d+)(?:\s*(?:x|×|times)\s*(\d+))?\s*:\s+(\S.*)$/i.exec(s); if (every) { const x = readLine(every[4]); return x && x.steps && x.steps.length === 1 ? { steps: [{ ...x.steps[0], each: [+every[1], +every[2]], times: every[3] ? +every[3] : 1 }] } : null; }
  // Two steps in one line. Only behind a place: a button can be called "Save, then close".
  const both = /^((?:click|tap|press|double|right)\s+(?:at\s+)?\d{1,4}[ ,]+\d{1,4})\s*,?\s+(?:and\s+)?then\s+([a-z]+\s+\S.*)$/i.exec(s); if (both) { const [a, b] = [readLine(both[1]), readLine(both[2].replace(/^press\s+(?=(?:up|down|left|right|home|end)\s*$)/i, 'key '))]; if ([a, b].every((x) => x && x.steps && x.steps.length && !x.when)) return { steps: [...a.steps, ...b.steps] }; }
  // A place with a thought behind it ("click 610 429 - the red one") is that place. Where the thought takes it back ("click 610 429? No, that one is done"), it is talk and nothing is clicked, least of all a place that the thought names; where it may take it back, the line is refused.
  const aside = /^((?:click|tap|double|right)(?:[-_ ]?click)?\s+(?:at\s+|on\s+)?\(?\d{2,4}[ ,]+\d{2,4}\)?(?:\s*[x×]\s*\d{1,2})?)(?:([?!;:,.])\s+|\s+(?:[-–—]+|#|\/\/)\s+|\s+(?=\())([^\s\d].*)$/iu.exec(s);
  if (aside) { if (aside[2] === '?' || TAKEN.test(aside[3])) return null; if (UNSURE.test(aside[3])) return { steps: [{ action: 'click', name: s.replace(/^\S+\s+/, '').trim() }] }; const x = readLine(aside[3]); if (!(x && ((x.steps && x.steps.length) || x.end))) return readLine(aside[1]); }
  if (/^\d{1,4}[ ,]+\d{1,4}$/.test(s.trim())) return readLine(`click ${s.trim()}`); // a place and nothing else: the word before it got lost
  if (/^(?!done|stop)[a-z]+(?:[,!?…]|\.+)\s+\S/i.test(s)) return null; s = s.replace(/^([a-z]+)[.!…]+(?=\s|$)/i, '$1'); // "Wait, the list is not there yet." is talk; "wait." is not
  const m = /^([a-z]+)(?::?[ \t]?(.*))?$/i.exec(s.replace(/^(double|right)[-_ ]?click\b/i, '$1')); if (!m) return null; const verb = m[1].toLowerCase(); const rest = m[2] || ''; const t = /^(?:click|tap|press|double|right)$/.test(verb) ? rest.trim().replace(/^(?:click\s+)?on\s+(?=["'“‘«(\[\d\p{Lu}])/u, '') : rest.trim();
  const pair = () => { let i = rest.search(/\s=(?:\s|$)/); if (i < 0) i = rest.indexOf('='); if (i < 0) i = rest.search(/:\s/); if (i < 0) return null; const j = i + (rest.slice(i).search(/[=:]/)); const a = bare(rest.slice(0, j)); return a ? [a, rest.slice(j + 1).replace(/^ /, '')] : null; };
  // "click 227 259 x4", "click "Next" x3", "click + x5": the same click several times. A longer name without quotes is left whole, because a button can be called "Speed x2".
  const often = (s1) => { const q = /^(\S.*?)\s+(?:[x×]\s*(\d{1,2})|(\d{1,2})\s+times)$/i.exec(s1); const a = q && (bare(q[1]) !== q[1].trim() || [...q[1].trim()].length === 1 || AT.test(q[1].trim())) ? aim(q[1]) : null; const n = q ? +(q[2] || q[3]) : 0; return a && n > 0 && n <= 50 ? { steps: Array.from({ length: n }, (_, i) => ({ action: 'click', ...a, ...(i ? { repeat: true } : {}) })) } : null; };
  const step = (o) => (o ? { steps: [o] } : null); const at = (o, more = {}) => step(o && { action: 'click', ...o, ...more });
  switch (verb) {
    case 'open': return t ? step({ action: 'open', app: bare(t) }) : null;
    case 'hover': return at(aim(t.replace(/^(?:(?:over|on)\s+(?=\S)|to\s+(?=[-(\d]))/, '')), { hover: true });
    case 'longpress': case 'press': { const p = pressOf(t) || (verb === 'longpress' && t ? [t, 800] : null); if (p) return at(aim(p[0]), { press: Math.max(50, Math.min(10000, p[1])) }); }
    // falls through
    case 'click': case 'tap': return verb === 'press' && /^(?:(?:cmd|ctrl|command|control|alt|option|shift)\s*\+\s*\S+|(?:cmd|ctrl|command|control)(?:-\S+|\s+\S)|(?:return|enter|escape|esc|tab|space|backspace|page(?:up|down)|f(?:[1-9]|1\d))(?:\s+(?:[x×]\s*\d+|\d+\s*(?:x|×|times)))?)$/i.test(t) ? keysOf(t) : often(t) || at(aim(t));
    case 'double': return at(aim(t.replace(/^click\s+/i, '')), { clicks: 2 });
    case 'right': return at(aim(t.replace(/^click\s+/i, '')), { button: 'right' });
    case 'on': case 'off': return t ? at({ name: bare(t) }, { on: verb === 'on' }) : null;
    case 'fill': { const p = pair(); return p && fillIn(aim(p[0]), p[1] && real(plainQuotes(p[1]))); }
    case 'set': case 'slide': { const p = pair(); const o = p && aim(p[0]); return o && /^-?\d+(?:[.,]\d+)?\s*%?$/.test(p[1].trim()) ? step({ action: 'drag', ...o, value: p[1].trim() }) : p && p[1].trim() ? readLine(`fill ${rest}`) : null; }
    case 'pick': { const p = pair(); return p && p[1].trim() ? { steps: [{ action: 'click', ...aim(p[0]) }, { action: 'click', name: bare(p[1]) }] } : null; }
    case 'type': return rest ? step({ action: 'type', text: real(plainQuotes(rest)) }) : null;
    case 'card': case 'address': return t ? purseLine(verb, t) : null;
    case 'key': case 'keys': return t ? keysOf(t) : null;
    case 'scroll': { const q = /^(.*?)\s+(?:[x×]\s*(\d{1,2})|(\d{1,2})\s+times)$/i.exec(t); const p = new RegExp(`^(up|down)?\\s*${NUM}?(?:\\s+lines?)?(?:\\s+at\\s+${NUM}[ ,]+${NUM})?$`, 'i').exec(q ? q[1] : t); if (!p) return null; const n = (p[2] == null ? 20 : +p[2]) * (q ? Math.max(1, Math.min(20, +(q[2] || q[3]))) : 1); // "scroll 20 at 500 350 x3": three times as far
      return step({ action: 'scroll', dy: /up/i.test(p[1] || '') ? -Math.abs(n) : n, ...(p[3] ? { x: +p[3], y: +p[4] } : {}) }); }
    case 'drag': { const w = /^(.*?)[\s,]+(?:and\s+)?rest\s+(\d+(?:\.\d+)?)\s*(ms|s|secs?|seconds?)?$/i.exec(t); if (w) { const x = readLine(`drag ${w[1]}`); return x && x.steps && x.steps.length === 1 ? { steps: [{ ...x.steps[0], rest: Math.min(10000, inMs(w[2], w[3])) }] } : null; } { const f = /^(.*(?:->|→|>|\bto)\s*-?\d+(?:\.\d+)?[ ,;]+-?\d+(?:\.\d+)?)[\s,]+(?:in|over|for)\s+(\d+(?:\.\d+)?)\s*(ms|s|secs?|seconds?)$/i.exec(t); if (f) { const x = readLine(`drag ${f[1]}`); return x && x.steps && x.steps.length === 1 ? { steps: [{ ...x.steps[0], ms: Math.max(100, Math.min(10000, inMs(f[2], f[3]))) }] } : null; } } let n = t.split(/\s*(?:->|→|>)\s*/); if (n.length === 1 && !AT.test(t.split(/\s+to\s+/)[0].trim())) n = t.split(/\s+(?:to|onto|into)\s+/); if (n.length === 2 && !(AT.test(n[0].trim()) && AT.test(n[1].trim()))) { const from = aim(n[0]); const to = aim(n[1]); return from && to ? step({ action: 'drag', ...from, ...(to.x != null ? { x2: to.x, y2: to.y } : { onto: to.name }) }) : null; } const p = t.split(/\s*(?:->|→|>|\bto\b)\s*/).map((x) => AT.exec(x.trim())); return p.length === 2 && p[0] && p[1] ? step({ action: 'drag', x: +p[0][1], y: +p[0][2], x2: +p[1][1], y2: +p[1][2] }) : p.length > 2 && p.every(Boolean) ? step({ action: 'drag', x: +p[0][1], y: +p[0][2], path: p.slice(1).map((q) => [+q[1], +q[2]]) }) : null; }
    case 'stroke': case 'paint': { const w = /^(.*?)[\s,]+(?:in|for|over)\s+(\d+(?:\.\d+)?)\s*(ms|s|secs?|seconds?)?$/i.exec(t); const p = (w ? w[1] : t).split(/\s*(?:->|→|>|\bto\b)\s*/).map((x) => AT.exec(x.trim())); if (p.length < 2 || !p.every(Boolean)) return null; const at1 = p.map((q) => [+q[1], +q[2]]); const last = at1.pop(); return step({ action: 'drag', smooth: true, x: at1[0][0], y: at1[0][1], x2: last[0], y2: last[1], ...(at1.length > 1 ? { path: at1.slice(1, 80) } : {}), ...(w ? { ms: Math.max(100, Math.min(10000, inMs(w[2], w[3] || (Number(w[2]) <= 10 ? 's' : 'ms')))) } : {}) }); }
    case 'yours': { const i = t.indexOf('|'); const o = i > 0 ? aim(t.slice(0, i)) : AT.test(t.trim()) ? aim(t) : null; return step({ action: 'yours', ...(o ? (o.x != null ? { x: o.x, y: o.y } : { name: o.name }) : {}), text: bare(i < 0 ? (o ? '' : t) : t.slice(i + 1)).slice(0, 600) }); }
    case 'wait': if (/^(?:until\s+)?gone[:\s]+\S/i.test(t)) return step({ action: 'wait', text: bare(t.replace(/^(?:until\s+)?gone[:\s]+/i, '')), gone: true, ms: 15000 }); { const n = /^(?:for\s+)?(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)$/i.exec(t) || /^(?:for\s+)?(\d|10|\d\.\d)$/.exec(t); if (n) return step({ action: 'wait', ms: Math.round(n[1] * 1000), full: true }); } const ms = /^(?:for\s+)?(\d+)(?:\s*ms)?$/.exec(t); return ms ? step({ action: 'wait', ms: +ms[1], full: true }) : t ? step({ action: 'wait', text: bare(t.replace(/^(?:until|for)\s+(?=\S)/, '')), ms: 10000 }) : step({ action: 'wait', ms: 1500 });
    case 'gone': return t ? step({ action: 'wait', text: bare(t), gone: true, ms: 15000 }) : null;
    case 'look': { const p = AT.exec(t.replace(/^at\s+/i, '')); return step({ action: 'look', ...(p ? { x: +p[1], y: +p[2] } : {}) }); }
    case 'react': { const m2 = /^(?:(change)\s+)?(?:(-?\d+)[ ,]+(-?\d+)|([a-z]+(?: [a-z]+)?))?(?:\s*(?:x|×|times)\s*(\d+))?(?:\s+key\s+(\S+))?$/i.exec(t); if (!m2 || (!m2[2] && !m2[4])) return null; const times = m2[5] ? +m2[5] : 1; return step({ action: 'react', ...(m2[2] ? { x: +m2[2], y: +m2[3] } : { color: m2[4].toLowerCase() }), times, ms: Math.min(120000, 20000 + times * 2000), ...(m2[1] ? { when: 'change' } : {}), ...(m2[6] ? { combo: m2[6] } : {}) }); }
    case 'let': return /^go(?:\s+of\s+(?:it|the\s+(?:mouse|button)))?\W*$/i.test(t) ? step({ action: 'react', when: 'follow', off: true }) : null; // what is followed is let go of, and the button comes up
    case 'follow': { const q = /^(-?\d+)[ ,]+(-?\d+)(?:[ ,]+(?:and\s+)?((?:hold|press|click|down)(?:[ ,]+(?:and\s+)?(?:hold|press|click|down))?))?(?:[ ,]+(?:for\s+)?(\d+(?:\.\d+)?)\s*(s|sec|seconds|ms)?)?$/i.exec(t); if (!q) { // by the words that stand on it
        const aside = /^(\S.*?)\s+\+?(-?\d{1,4})[ ,]+\+?(-?\d{1,4})(?=$|[ ,]+(?:and\s+)?(?:hold|press|\d))(.*)$/i.exec(t); const n = /^(\S.*?)(?:[ ,]+(?:and\s+)?(hold|press))?(?:[ ,]+(?:for\s+)?(\d+(?:\.\d+)?)\s*(s|sec|seconds|ms))?$/i.exec(aside && /[+]|-\d/.test(t.slice(aside[1].length, t.length - aside[4].length)) ? aside[1] + aside[4] : t); const by = n && aside && n[1] === aside[1] ? { dx: +aside[2], dy: +aside[3] } : {}; const name = n && plainQuotes(n[1]).replace(/[.…]+$/, '').trim(); if (!name || name.length > 60 || !(/\p{L}/u.test(name) || (name !== n[1] && /\d/.test(name))) || !(n[2] || n[3] || name !== n[1] || /^[\p{Lu}\p{Lo}\d]/u.test(name)) || name.split(/\s+/).length > 6) return null;
        return step({ action: 'react', when: 'follow', name, ...by, ...(n[2] ? { press: true } : {}), ms: n[3] ? Math.round(Math.max(500, Math.min(120000, +n[3] * (n[4] === 'ms' ? 1 : 1000)))) : 60000 });
      } const how = (q[3] || '').toLowerCase(); /* click and hold is hold */ return step({ action: 'react', when: 'follow', x: +q[1], y: +q[2], ...(how === 'click' ? { rest: true } : how ? { press: true } : {}), ms: q[4] ? Math.round(Math.max(500, Math.min(120000, +q[4] * (q[5] === 'ms' ? 1 : 1000)))) : 60000 }); }
    case 'steer': { const q = /^(-?\d+)[ ,]+(-?\d+)\s*(?:->|→|>|\bto\b)\s*(-?\d+)[ ,]+(-?\d+)(?:\s*(?:x|×|times)\s*(\d+))?(?:\s+keys?\s+(\w+))?$/i.exec(t); if (!q) return null; const n = q[5] ? +q[5] : 0; const w = /^wasd$/i.test(q[6] || ''); return step({ action: 'react', when: 'steer', x: +q[1], y: +q[2], x2: +q[3], y2: +q[4], combo: w ? 'w' : 'up', ...(n ? { times: n } : {}), ms: Math.min(120000, 30000 + (n || 1) * 10000), ...(w ? { keys: 'wasd' } : {}) }); }
    case 'arrange': { const q = /^(.*?)\s*(?:->|→|=>|>)\s*(.*)$/.exec(t); const wanted = readRows(q ? q[2] : t); return wanted ? step({ action: 'arrange', now: (q && readRows(q[1])) || [], wanted }) : null; } // only one order: that is the one wanted, how they stand now is seen on the screen anyway
    case 'mark': { const k = readMark(t); return k ? { steps: [], mark: k } : null; }
    case 'remember': case 'forget': case 'learn': case 'lesson': { const k = readKeep(verb, t); return k ? { steps: [], keep: k } : null; }
    case 'skill': case 'findskill': case 'newskill': case 'lastskill': case 'editskill': case 'dropskill': case 'offskill': case 'onskill': { const k = readSkill(verb, t); return k ? { steps: [], skill: k } : null; }
    case 'camera': case 'webcam': return !t || /^(?:look|on|picture|once(?: more)?|again|now|please)\b.{0,40}$/i.test(t) ? { steps: [], skill: { op: 'camera' } } : null; // what the user shows: the host opens it, and the picture comes with the next screen
    case 'setting': case 'settings': return { steps: [], skill: { op: 'setting' } }; // something about SwoopDive itself: the host reads it out of the user's words
    case 'plan': { const k = /^(?:add|change|yes|pause|go|now|skip|delete|back|list)\b/i.test(t) ? readPlan(t) : null; return k ? { steps: [], plan: k } : null; }
    case 'think': { const m = /^(hard|deeply|carefully|longer|fast|quickly|shortly)\W*$/i.exec(t); return m ? { steps: [], think: !/^(?:fast|quick|short)/i.test(m[1]) } : null; }
    case 'tell': return t && !/^(?:\S+\s+)?=/.test(t) ? { steps: [], tell: bare(t).slice(0, 400) } : null;
    case 'quiet': return t ? null : { steps: [], quiet: true };
    case 'play': { const q = /^(\S.*?)(?:\s+every\s+(\d+(?:\.\d+)?)\s*(ms|s)?)?$/i.exec(t); const l = (q ? q[1] : '').split(/[\s,]+/).filter(Boolean); const row = []; let at = 0; const gap = q && q[2] ? inMs(q[2], q[3]) : 0; if (gap) { for (const k of l) { if (/^\d{2,}$/.test(k)) return null; if (!/^(?:rest|-|_)$/i.test(k)) row.push([k, at]); at += gap; } } else for (const k of l) if (/^\d{2,5}$/.test(k)) at += +k; else row.push([k, at]); if (row.some(([k]) => !/^(?:.|space|up|down|left|right|tab|esc|escape|f\d{1,2})$/iu.test(k))) return null; return row.length && row.length <= 200 && at <= 120000 ? step({ action: 'key', combo: row[0][0], row }) : null; }
    case 'program': { { const g = /^(?:again|back)(?:\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(ms|s|seconds?|min|minutes?)?)?(?:\s+with\s+([\p{L}_$][\w$]*\s*=(?!=)\s*\S.*))?$/iu.exec(t); if (g) return step({ action: 'react', when: 'program', again: true, ...(g[3] ? { change: g[3] } : {}), ...(/^back/i.test(t) ? { back: true } : {}), ms: g[1] ? Math.round(+g[1] * (/^ms$/i.test(g[2] || '') ? 1 : /^m/i.test(g[2] || '') ? 60000 : 1000)) : 600000 }); } if (/^(?:stop|stops|off|end|ends)$/i.test(t)) return step({ action: 'react', when: 'program', off: true }); if (/^(?:(?:it\s+)?(?:goes|go|runs?)\s+on|on)$/i.test(t)) return step({ action: 'react', when: 'program', goes: true, ms: 60000 }); const k = /^([\p{L}_$][\w$]*(?:\.[\w$]+|\[[^\]]{1,40}\])*\s*=(?!=)\s*\S.*)$/u.exec(t); return k ? step({ action: 'react', when: 'program', change: k[1], ms: 60000 }) : null; }
    case 'listen': if (/^(?:tones?|tunes?|music|notes)$/i.test(t)) return { steps: [], listen: true, tones: true }; return !t || /^(?:on|along|(?:to|for) .{1,80})$/i.test(t) ? { steps: [], listen: true } : null;
    case 'facts': return t ? null : { steps: [], facts: true };
    case 'ask': { const k = /^(all\s+)?(send|buy|delete)\W*$/i.exec(t); return k ? { steps: [], asks: { buy: 'pay', send: 'send', delete: 'delete' }[k[2].toLowerCase()], ...(k[1] ? { all: true } : {}) } : null; }
    case 'yes': { const k = /^(all\s+)?(send|buy|delete)\b[\s:|,;.–—-]*(\S[^\n]*)$/iu.exec(t); return k ? { steps: [], yes: { what: { buy: 'pay', send: 'send', delete: 'delete' }[k[2].toLowerCase()], words: bare(k[3]), ...(k[1] ? { all: true } : {}) } } : null; }
    case 'note': { const n = t.replace(/^:\s*/, ''); return n ? { steps: [], note: n.slice(0, 300) } : null; }
    case 'done': { const d = rest.replace(/^\s*\|(?=[^|]*[^|\s][^|]*\|)/, ''); const i = d.indexOf('|'); return { end: { how: 'done', proof: bare(i < 0 ? d.trim() : d.slice(0, i)), say: i < 0 ? '' : d.slice(i + 1).trim().replace(/^([^|]{1,40})\s\|\s+(?=\S+\s+\S+\s+\S)/, (all, x) => (x.trim().split(/\s+/).length <= 4 ? '' : all)) } }; } // "done | words | sentence" as well
    case 'stop': return /^Stop\s+\p{Ll}/u.test(s) ? null : { end: { how: 'stop', say: t } }; // "Stop at the red line, then turn." is talk about the job, not its end
    default: return null;
  }
}

/** What later lines count on: when such a line cannot be read, they are not done either. Written small, as the lines are: a sentence begins with a capital. */
const COUNTS = /^\s*(?:[-*•]\s+|\d{1,2}[.)]\s+)?(?:(?:if|unless|until)\b.*?:\s+)?(?:fill|pick|set|drag)\s/;
/** `feed(all, over)` with everything written so far; over: the answer is complete, so the last line is too. steps: what the finished lines say, from: the line each came from; end: how the job shall end; odd: lines that are no action; stuck: the last of them was one that the others count on; notes: what it wants to keep; wild: it goes round in circles or writes without end, be it only empty lines, and what came from there on (`upTo`) is not taken: whoever asked breaks the answer off. */
const ROUND = 60; const ENDLESS = 600; const BLANK = 40; const EMPTY = 4000;
/** `held(step)`: why this step is not to be done, or ''. The line counts as not done, and so does everything after it. `skill(line)`: whether what comes after it has to wait for the text of that skill; without it there are no skills, and such a line is no action. */
/** `done`: steps that were done in advance (known.js). Lines at the very beginning that say them once more are left out. */
/** Does a program stand behind this line, up to its own end? */
const blockFollows = (text, from) => /^[ \t]*end[ \t]+(?:of[ \t]+)?(?:the[ \t]+)?program/im.test(text.slice(from)) && !/^\s*(?:done|program)\b/i.test(text.slice(from));
/** A program that asks what was said needs the ears from its start on: without them it is told that nobody spoke. */
const HEARS = /\bheard\s*\(/;
const OWN = /^(?:the )?swoop ?dive(?:\.app|\.exe)?(?:['’]s)?(?: (?:app|settings?|window|preferences))*$/i;
function createLineReader({ held = null, skill = null, done = null, played = null, itself = false } = {}) {
  let at = done && done.length ? 0 : -1; const key = (s) => JSON.stringify(['action', 'app', 'name', 'combo', 'text', 'card', 'address', 'part'].map((k) => String(s[k] == null ? '' : s[k]).trim().toLowerCase())); const bare = (s) => !s.if && !s.unless && !s.until && !s.press && !s.hold && !s.button && s.on === undefined && !(s.clicks > 1);
  const again = (l) => { if (at < 0) return false; const fits = (k) => l.length && k + l.length <= done.length && l.every((s, i) => bare(s) && key(s) === key(done[k + i])); if (at) { if (fits(at)) { at += l.length; return true; } } else for (let k = 0; k < done.length; k++) if (fits(k)) { at = k + l.length; return true; } at = -1; return false; };
  let from = 0; let bar = false; let lines = 0; let looks = 0; let blank = 0; let solid = 0; const r = { steps: [], from: [], end: null, odd: [], stuck: false, notes: [], marks: [], keeps: [], skills: [], awaits: false, plans: [], quiet: false, facts: false, tones: false, listen: false, listens: false, whens: [], asks: '', asksAll: false, yes: null, tells: [], think: null, theirs: false, program: false, wild: false, held: '', upTo: 0, feed };
  const round = () => r.from.length >= ROUND && new Set(r.from.slice(-ROUND)).size <= 3;
  /** A program is read as a whole: from `program 60 s` to `end program`. What stands in it is no line for the hands. */
  let block = null; const whole = () => { const b = block; block = null; const src = b.lines.join('\n').trim(); if (b.keep) { if (src) r.keeps.push({ program: true, source: src, text: b.note }); return; } if (r.stuck || r.end || !src) return; if (HEARS.test(src)) r.listen = true; const s = { action: 'react', when: 'program', program: src, ms: b.ms }; const why = held ? held(s) : ''; if (why) { r.held = `program (${why})`; r.stuck = true; return; } r.steps.push(s); r.from.push(`program ${Math.round(b.ms / 1000)} s\n${src.length > 1500 ? `${src.slice(0, 1500)}\n…` : src}\nend program`); r.listens = false; };
  function feed(all, over = false) {
    const text = String(all || ''); if (over && block && from >= text.length) { whole(); return r; }
    while (!r.wild) {
      let i = text.indexOf('\n', from); if (i < 0) { if (!over && text.length - from > EMPTY && !text.slice(-EMPTY).trim()) { r.wild = true; r.upTo = solid; } if (!over || from >= text.length) break; i = text.length; }
      const line = text.slice(from, i); from = i + 1;
      if (block) { solid = i; blank = 0; if (/^\s*(?:`{3}\s*)?end(?:\s+(?:of\s+)?(?:the\s+)?program)?[.;]?\s*$/i.test(line)) whole(); else if (!/^\s*```/.test(line)) { block.lines.push(line); if (block.lines.length > 500 || (block.long += line.length) > 24000) { r.wild = true; r.upTo = i; break; } } if (block && over && i >= text.length) whole(); continue; }
      const b0 = r.awaits || r.theirs ? null : /^\s*(?:keep\s+program|program\s+(?:to\s+)?keep)\b\s*[|:,\u2013-]?\s*(.*)$/i.exec(line); if (b0 && !/^\s*(?:stop|end)\b/i.test(b0[1]) && (/^\s*program/i.test(line) || blockFollows(text, from))) { block = { lines: [], long: 0, ms: 0, keep: true, note: b0[1].trim() }; lines++; blank = 0; solid = i; continue; }
      const b1 = r.awaits || r.theirs ? null : /^\s*program(?:\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(ms|s|seconds?|min|minutes?)?)?\s*[:{]?\s*$/i.exec(line); if (b1) { const u = (b1[2] || 's').toLowerCase(); r.program = true; block = { lines: [], long: 0, ms: b1[1] ? Math.round(+b1[1] * (u === 'ms' ? 1 : u.startsWith('m') ? 60000 : 1000)) : 60000 }; lines++; blank = 0; solid = i; continue; }
      const x = readLine(line); { const s = x && x.steps && x.steps[0]; if (s && s.again) { const src = played && played(!!s.back); delete s.back; if (!src) { r.odd.push(line.trim()); continue; } delete s.again; s.program = src; r.program = true; if (HEARS.test(src)) r.listen = true; } } if (line.trim()) { lines++; blank = 0; solid = i; } else if (++blank > BLANK) { r.wild = true; r.upTo = solid; break; } if (lines > ENDLESS) { r.wild = true; r.upTo = i - line.length; break; }
      // An answer of several lines: what comes after the sentence belongs to it. Action lines after the end are no answer and are not carried out.
      if (x && x.plan) { r.plans.push(x.plan); continue; } if (x && x.tell && !r.end) { r.tells.push(x.tell); continue; } if (x && x.think != null) { r.think = x.think; continue; } if (x && x.listen) { r.listen = true; if (x.tones) r.tones = true; if (!r.end) r.listens = true; continue; } if (r.awaits) continue; if (itself && x && x.steps && x.steps.length === 1 && x.steps[0].action === 'open' && OWN.test(x.steps[0].app || '')) { r.skills.push({ op: 'setting' }); r.awaits = !r.end; continue; } if (x && x.skill) { if (!skill) { r.odd.push(line.trim()); continue; } r.skills.push(x.skill); r.awaits = !r.end && !!skill(x.skill); continue; } if (x && (x.quiet || x.facts || x.asks || x.yes)) { r.quiet = r.quiet || !!x.quiet; r.facts = r.facts || !!x.facts; r.asks = x.asks || r.asks; r.asksAll = r.asksAll || !!x.all; r.yes = x.yes || r.yes; continue; } if (r.end) { if (x && x.keep) { r.keeps.push(x.keep); continue; } if ((r.end.say || bar) && line.trim() && (!x || x.note || /^\s*(?:[-*•`]|\d|\p{Lu}|hover\b)/u.test(line)) && !/^\s*(?:done|stop)\b/.test(line)) r.end.say += `${r.end.say ? '\n' : ''}${line.trim()}`; continue; }
      if (r.theirs && !(x && (x.note || x.keep || x.end))) continue; // what comes after their turn is only known when they have had it
      if (r.stuck && !(x && (x.note || x.keep))) continue; // a mark behind a line that was not done says nothing
      if (!x) { r.odd.push(line.trim()); r.stuck = COUNTS.test(line); } else if (x.end) { if (r.theirs) continue; r.end = x.end; bar = x.end.how === 'stop' || /\|\s*$/.test(line); } else if (x.note) r.notes.push(x.note); else if (x.mark) r.marks.push({ ...x.mark, after: r.steps.length }); else if (x.keep) r.keeps.push(x.keep); else {
        const l = line.trim(); // one look after another, with nothing in between, is one look
        if (/^look$/i.test(l) && /^look$/i.test(r.from[r.from.length - 1] || '')) { if (++looks > 5) { r.wild = true; r.upTo = i; } continue; } looks = 0;
        if (x.when) r.whens.push({ ...x.when, after: r.steps.length + x.steps.length }); if (x.steps.length && !x.when) r.listens = false; if (again(x.steps)) continue; const why = held ? x.steps.map(held).find(Boolean) : ''; if (why) { r.held = `${covered(l.slice(0, 200))} (${why})`; r.stuck = true; continue; }
        for (const s of x.steps) { r.steps.push(s); r.from.push(l); if (s.action === 'yours') r.theirs = true; } if (round()) { r.wild = true; r.upTo = i; }
      }
    }
    return r;
  }
  return r;
}
module.exports = { SEES, HANDS, createLineReader, readLine, whyNot, atSpot };
