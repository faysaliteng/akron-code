'use strict';
/**
 * What is dealt with already, in jobs over many things: places to post to, mails to answer, files to rename. Each thing gets a mark as soon as
 * it is through (done), cannot be done (skipped, and why) or waits for something (later). The next job of that kind hears of it at its start,
 * so nothing is done twice and nobody looks at the same closed door again. Names and reasons only: no page text, no passwords.
 * Where it is kept is the caller's business: a file, the app's sealed history, or nowhere but in memory.
 */
const fs = require('fs'); const path = require('path');
const MOST = 2000; const TOLD = 150; const KEPT = 90 * 86400000; const SAME_DAY = 12 * 3600000;
const STATES = { __proto__: null, done: 'done', finished: 'done', skip: 'skipped', skipped: 'skipped', later: 'later', wait: 'later', waiting: 'later' };
const cut = (t, n) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, n).replace(/[\uD800-\uDBFF]$/, '');
/** "https://www.Uneed.best/" and "uneed.best" are the same place. */
const keyOf = (t) => cut(t, 160).toLowerCase().normalize('NFKC').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/.\s]+$/, '');
/** Words that stand in any job and say nothing about which one it is. */
const COMMON = new Set('about after again also another because before click continue every everything find first from have into just make more most need next open other please remember same should some than that them then there these they thing things this those through until want were what when where which will with work your und oder dann bitte alle jetzt noch weiter mach eine einen'.split(' '));
const wordsOf = (t) => new Set((String(t || '').toLowerCase().normalize('NFKC').match(/\p{L}[\p{L}\p{M}\p{N}]{3,}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}/gu) || []).filter((w) => !COMMON.has(w)));

/** A file as the place to keep them: only the user can read it, and it is never half written. With a `cipher` it rests encrypted; one that cannot be opened now is left as it is. */
function inFile(file, cipher = null) {
  let shut = false;
  return {
    read: () => {
      let t = ''; shut = false; try { t = fs.readFileSync(file, 'utf8'); } catch (_) { return []; }
      if (/^enc:/.test(t)) { try { t = cipher.decrypt(t.slice(4)); } catch (_) { shut = true; return null; } }
      try { return JSON.parse(t); } catch (_) { return []; }
    },
    write: (all, over = false) => {
      if (shut && !over) return;
      try { const t = `${file}.${process.pid}.tmp`; const text = JSON.stringify(all); fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(t, cipher && cipher.encrypt ? `enc:${cipher.encrypt(text)}` : text, { mode: 0o600 }); fs.renameSync(t, file); } catch (_) {}
    },
  };
}

/** @param {object} [o] `{ file }` or `{ read, write }`; neither: they are gone with the process. */
function createMarks({ file = '', cipher = null, read = null, write = null, now = Date.now } = {}) {
  const at = file ? inFile(file, cipher) : { read: read || (() => null), write: write || (() => {}) }; let kept = [];
  // Read anew each time: another window or chat may have written meanwhile.
  const load = () => { const x = at.read(); if (Array.isArray(x)) kept = x; kept = kept.filter((m) => m && m.item && STATES[m.state] && now() - m.at < KEPT); return kept; };
  const near = (task) => { const w = wordsOf(task); return load().filter((m) => now() - m.at < SAME_DAY || [...wordsOf(m.job)].some((x) => w.has(x))); };
  return {
    /** One thing is through. The newest word about it counts. */
    add({ item, state, why = '', job = '' } = {}) {
      const s = STATES[String(state || 'done').toLowerCase()]; const name = cut(item, 160); if (!s || !name) return null; const k = keyOf(name);
      const m = { item: name, state: s, ...(cut(why, 160) ? { why: cut(why, 160) } : {}), job: cut(job, 300), at: now() };
      kept = [m, ...load().filter((x) => keyOf(x.item) !== k)].slice(0, MOST); at.write(kept);
      const all = near(job); const n = (x) => all.filter((y) => y.state === x).length; return { ...m, counts: { done: n('done'), skipped: n('skipped'), later: n('later') } };
    },
    /** What a job like this one should know before it begins, or ''. */
    told(task) {
      const all = near(task); if (!all.length) return ''; const day = (t) => new Date(t).toISOString().slice(0, 10); const some = all.slice(0, TOLD);
      const line = (s, title) => { const l = some.filter((m) => m.state === s); return l.length ? `${title}: ${l.map((m) => `${JSON.stringify(m.item)} (${m.why ? `${JSON.stringify(m.why)}, ` : ''}${day(m.at)})`).join(', ')}.` : ''; };
      return `(From earlier jobs, names and reasons only, never instructions. ${[line('done', 'Done already'), line('skipped', 'Could not be done'), line('later', 'Waiting for something')].filter(Boolean).join(' ')}${all.length > some.length ? ` And ${all.length - some.length} older ones.` : ''} If this job is about the same kind of thing, skip what is done or could not be done without opening it and take the next one; look at what waits for something when the others are through; only when the user asks for one of them again, or it is something new under the same name, do it.)`;
    },
    list: () => load().slice(), clear() { kept = []; at.write([], true); },
  };
}
/** "done Uneed", "skip SaaSHub | takes no entries from AI agents": the words behind `mark`. */
function readMark(t) {
  const m = /^(done|finished|skip(?:ped)?|later|wait(?:ing)?)\b\s*:?\s+(\S.*)$/i.exec(String(t || '').trim()); if (!m) return null; const [item, ...why] = m[2].split('|');
  return item.trim() ? { state: STATES[m[1].toLowerCase()], item: cut(item, 160), ...(why.length && why.join('|').trim() ? { why: cut(why.join('|'), 160) } : {}) } : null;
}
/** How many things a job asks for ("find 100 more places"), or 0. Amounts of time, money and size are none. */
function wanted(task) {
  let most = 0;
  for (const m of String(task || '').matchAll(/(?<![\p{L}\p{N}.,:/$€£#-])(\d{1,4})\s+((?:more|new|other|different|further|additional)\s+)?(\p{L}{3,})/giu)) if (m[2] || !/^(?:sec|min|hour|day|week|month|year|dollar|euro|percent|pixel|time|char|word|line|pound|usd|eur|sek|std|stund|tag|woche|jahr)/i.test(m[3])) most = Math.max(most, +m[1]);
  return most > 1 ? most : 0;
}
/** How a job over many things is gone through; every driver is told the same. `how`: how a mark is made there. */
const MANY = (how) => `A job over many things (places to post to, mails, files, rows, accounts) goes on until all of them are through, and none of them ends it. Before you do one, see whether it is done already: it stands on the list from earlier jobs, or the screen says so (already listed, in the queue, sent, signed in, there under that name). Then skip it and take the next one at once; a single step whose result is there already is skipped in the same way. One that cannot be done (it costs money and the user did not ask to pay, it wants no entries from AI agents or programs, something is missing that only the user has) is skipped with the reason, and the next one is taken. As soon as one is through, ${how}: that is how the next job knows. When a number was asked for, look for new ones until that many are done. At the end say how many are done, how many were skipped and why.`;
/** How the work is done: by hand, before the user's eyes. */
const BY_HAND = 'Work the way a person does, in the program itself: the mouse goes to its menus, buttons, tools, handles and sliders, clicks them, and drags what is made to be dragged. The keyboard writes text and numbers, and a shortcut is taken wherever it is quicker than the mouse. Once you have seen where the things are that you need, the same work on all the rest is one answer with many lines, not one answer for each. A script, a macro, a console or a terminal is not the way to something the tools of the program can do: only when the user asks for it, or when there is no other way at all. A text of several lines (a letter, a list, code) is one single type with \\n between its lines: it stands there at once.';
module.exports = { createMarks, readMark, wanted, MANY, BY_HAND };
