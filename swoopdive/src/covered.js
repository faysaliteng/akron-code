'use strict';
/**
 * What stood at a place and is covered again. Cards that turn back, names that show only while the mouse is over them, tiles that hide what
 * they said: a person remembers it, and a model that has read many screens since does not always. It is said as it was seen, place by place.
 * Everything is forgotten as soon as another text stands on the page: then it may be another page, and an old word would be a wrong one.
 */
const NEAR = 3; const FEW = 3; const MOST = 40;
const far = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
const wordOf = (line) => (/"([^"]*)"/.exec(line) || [])[1];
const isText = (i) => i.kind === 'text' || / text$/.test(i.line) || /^text = /.test(i.line);
const counts = (line) => /^\W*"[-+\d.,:%\s]*"/.test(line) || /^text = "[-+\d.,:%\s]*"/.test(line);

function createCovered() {
  let places = []; let texts = null; const reset = () => { places = []; texts = null; };
  /** `items`: what stands on the page now ({ kind, line, p }). `meanwhile`: what stood somewhere between two screens. */
  function next(items, meanwhile = '') {
    const page = items.filter((i) => isText(i) && !counts(i.line)).map((i) => i.line).sort().join('\n'); if (texts !== null && page !== texts) places = []; texts = page;
    const now = []; for (const i of items) {
      const word = wordOf(i.line); if (i.kind !== 'controls' || isText(i) || word === undefined) continue; const kind = i.line.replace(/"[^"]*"/g, '').replace(/ has the keyboard/, '').trim();
      const o = places.find((x) => x.kind === kind && far(x.p, i.p) <= NEAR); if (!o) { now.push({ p: i.p, kind, word, prior: null, was: null }); continue; }
      now.push(o.word === word ? { ...o, p: i.p } : { p: i.p, kind, word, prior: o.word, was: o.prior === word ? o.word : null });
    }
    for (const m of String(meanwhile || '').matchAll(/^Meanwhile at (\d+),(\d+)[^:\n]*: (.*)$/gm)) { const o = now.find((x) => far(x.p, [Number(m[1]), Number(m[2])]) <= NEAR); if (!o) continue; const seen = [...m[3].matchAll(/"([^"]*)"/g)].map((x) => x[1]).filter((x) => x !== o.word && x !== '…'); if (seen.length) o.was = seen[seen.length - 1]; }
    places = now; const by = new Map(); for (const o of places) if (o.was) { if (!by.has(o.word)) by.set(o.word, []); by.get(o.word).push(o); }
    const told = [...by.values()].filter((l) => l.length >= FEW && new Set(l.map((o) => o.was)).size > 1).flat(); if (!told.length) return '';
    return `Seen before at places that are covered again now: ${told.sort((a, b) => a.p[1] - b.p[1] || a.p[0] - b.p[0]).slice(0, MOST).map((o) => `${o.p.join(',')} "${o.was}"`).join('; ')}`;
  }
  return { next, reset };
}
module.exports = { createCovered };
