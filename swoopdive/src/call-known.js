'use strict';
/**
 * Is the message of an order to call one that is known to be clear (call-words.js, direct)? Lists of what names a time never become complete, and a call at the wrong time cannot be taken back. So it is the other way round: the message has to be read to its
 * last word as a shape that stands here: a greeting, a wish, thanks, love, a short sentence in the present or past, a short question or request. Whatever leaves a rest that has no place goes to the AI, which costs seconds only.
 *
 * The shapes, in call-known-words.js: words with a space between them (each a pattern for one whole word), `( a | b )` one of them, `( )?` it may be missing, `( )*` any number of them, `<RULE>` a rule, `_` one unknown word, `,` any mark between two
 * sentences. `_` stands only where the sentence makes the word a thing ("the …", "my …", "… is ready"), and never for a word that could say when (NEVER).
 */
const TABLES = require('./call-known-words'); const built = {};
const read = (s) => { const t = s.match(/(?:\(\?:[^()\s]*\)\??|[^\s()|<>])+|\(|\)[?*]?|\||<\w+>/g) || []; let i = 0;
  const alt = () => { const all = [[]]; for (; i < t.length && t[i][0] !== ')'; i++) { const x = t[i]; const row = all[all.length - 1]; if (x === '|') all.push([]); else if (x === '(') { i++; const of = alt(); row.push({ of, more: t[i].slice(1) }); } else if (x[0] === '<') row.push({ rule: x.slice(1, -1) }); else if (x === '_') row.push({ free: true }); else row.push(/^[\p{L}\p{M}',]+$/u.test(x) ? { word: x } : { like: new RegExp(`^(?:${x})$`, 'u') }); } return all; };
  const r = alt(); if (i < t.length) throw new Error(`call-known: ${s.slice(0, 60)}`); return r; };
const grammar = (k) => { if (!built[k]) { const { NEVER, TOKENS, ...rules } = TABLES[k]; built[k] = { never: new RegExp(`^(?:${NEVER})$`, 'u'), tokens: TOKENS, rules: Object.fromEntries(Object.entries(rules).map(([n, s]) => [n, read(s)])) }; } return built[k]; };
/** Where can the rule end, when it begins at `i`? */
function ends(g, t, name, i, who, memo) {
  const key = `${name}|${i}`; if (memo.has(key)) return memo.get(key); memo.set(key, new Set()); const out = new Set(); if (name === 'NAME') for (const n of who) if (n.length && n.every((w, j) => t[i + j] === w)) out.add(i + n.length); for (const row of g.rules[name] || []) for (const e of along(g, t, row, i, who, memo)) out.add(e); memo.set(key, out); return out;
}
function along(g, t, row, i, who, memo) {
  let at = new Set([i]); for (const x of row) { const to = new Set(); for (const p of at) {
    if (x.rule) for (const e of ends(g, t, x.rule, p, who, memo)) to.add(e); else if (x.of) { const one = (q) => { const r = new Set(); for (const l of x.of) for (const e of along(g, t, l, q, who, memo)) r.add(e); return r; }; if (x.more) to.add(p); let now = one(p); for (const e of now) to.add(e); while (x.more === '*' && now.size) { const next = new Set(); for (const q of now) for (const e of one(q)) if (!to.has(e)) { to.add(e); next.add(e); } now = next; } } else if (p < t.length && (x.word ? t[p] === x.word : x.like ? x.like.test(t[p]) : /^\p{L}/u.test(t[p]) && !g.never.test(t[p]))) to.add(p + 1); } if (!to.size) return to; at = to; }
  return at;
}
/** The words of a sentence, small, one mark for all that parts two sentences. `split`: how this language writes two words as one. */
const words = (s, split = (x) => x) => split(String(s || '').normalize('NFC').toLowerCase().replace(/[’‘`´]/g, "'").replace(/["“”„«»()]/g, ' ')).replace(/(\d)\.(?=\s*\p{L})/gu, '$1# ').replace(/[.,;:!?…–—\s-]*[.,;:!?…–—]+[.,;:!?…–—\s-]*/gu, ' , ').replace(/-/g, ' ').trim().replace(/^(?:, )+|(?: ,)+$/g, '').split(/\s+/).filter(Boolean);
/** "…, then call Ben and Carla": whom to call afterwards, at the very end, names with a capital and nothing else. The AI of the job does that when the first call is over. */
const WHO = "\\p{Lu}[\\p{L}\\p{M}'’-]+(?:(?:,| and| und|, and) \\p{Lu}[\\p{L}\\p{M}'’-]+)*"; const THEN = new RegExp(`[,.;]? (?:(?:and |und )?(?:then|after that|dann|danach) )(?:(?:call|ring|phone) (${WHO})|ruf (${WHO}) an)[.!]?$`, 'u');
/** `name`: whom the order calls; only to them may something be told by their name. → is the message clear to its last word? */
function known(about, name = '', langs = Object.keys(TABLES)) {
  if (String(about || '').length > 300) return false; const m = String(about || '').match(THEN); const others = m ? (m[1] || m[2]).split(/,? (?:and|und) |, /) : []; const first = m ? about.slice(0, m.index) : about; return langs.some((k) => { const g = grammar(k); if (others.some((o) => g.never.test(o.toLowerCase()))) return false; const t = words(first, g.tokens); const n = words(name, g.tokens); const who = [n, n.slice(1).length && /^(?:my|our|mein\p{L}*|unser\p{L}*|mon|ma|mi|mia|mio|meu|minha|mijn)$/u.test(n[0]) ? n.slice(1) : [], n.length > 1 && !g.never.test(n[0]) ? n.slice(0, 1) : []]; return t.length > 0 && t.length < 60 && ends(g, t, 'ALL', 0, who, new Map()).has(t.length); });
}
/** Is it a name and nothing else? "Anna shortly", "Anna an Weihnachten": what follows a name that is written with a capital is written with one too, but for the small words in names, and nothing in it could say when. */
const SMALL = /^(?:von|van|vom|zu|der|den|dem|de|di|da|do|dos|das|del|della|la|le|lo|el|al|bin|ibn|ben|ter|ten|du|y|e|mc|in|law)$/u; const OWN = /^(?:my|our|mein\p{L}*|unser\p{L}*|mon|ma|mi|mia|mio|meu|minha|mijn|the|o|a)$/iu;
function person(name, langs = Object.keys(TABLES)) {
  const t = String(name || '').normalize('NFC').split(/\s+/).filter(Boolean); while (t.length > 1 && OWN.test(t[0])) t.shift(); const rest = t.slice(1).filter((w) => !SMALL.test(w)); const last = t[t.length - 1] || ''; if (!t.length || (t.length > 1 && SMALL.test(last) && last !== 'law')) return false;
  const high = (w) => /^[^\p{Ll}]/u.test(w); return rest.every((w) => (!high(t[0]) || high(w)) && langs.every((k) => !grammar(k).never.test(w.toLowerCase())));
}
module.exports = { known, person };
