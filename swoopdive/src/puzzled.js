'use strict';
/**
 * Does a text on the screen put a question that has to be worked out? Seen by its form alone, in any language: a question sign, a question word,
 * and before it numbers, a day or several statements. A quick model that is told not to think guesses there; for this one answer it may think.
 */
const LANGS = 'en de fr es it pt nl pl tr ru uk ar fa ur hi bn id vi zh ja ko'.split(' '); const names = new Set();
for (const l of LANGS) { for (const [k, w] of [['weekday', 7], ['month', 12]]) for (const calendar of ['gregory']) for (let i = 0; i < w; i++) { const d = k === 'month' ? new Date(Date.UTC(2026, i, 15)) : new Date(Date.UTC(2026, 0, 4 + i)); const s = new Intl.DateTimeFormat(l, { [k]: 'long', timeZone: 'UTC', calendar }).format(d).toLowerCase(); if (s.length > 2 && s !== 'may' && s !== 'mars' && !/^\p{Nd}/u.test(s)) names.add(s); } }
const DAY = new RegExp(`(?<![\\p{L}\\p{M}])(?:${[...names].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{M}])`, 'iu');
const NUM = /\p{Nd}+(?:[.,:\u066b\u066c]\p{Nd}+)*/gu; const ASK = /[?？؟]/; const words = (s) => (s.match(/[\p{L}\p{M}\p{Nd}]+/gu) || []).length;
// how many, what, which, who, when, how long: a question that has more answers than yes and no
const WH = new RegExp(`(?<![\\p{L}\\p{M}])(?:${'how much|how many|how long|how old|how far|how often|how|what|which|who|whom|whose|when|wie|wieviel|was|welche[rsnm]?|wer|wem|wen|wann|combien|quel(?:le)?s?|qui|quand|cu[aá]nt[oa]s?|cu[aá]l(?:es)?|qu[eé]|qui[eé]n(?:es)?|cu[aá]ndo|quant[oaie]|qual[ei]?|quais|chi|che|cosa|quando|quem|que|hoeveel|welke?|wat|wie|wanneer|ka[cç]|hangi|kim|ne|сколько|какой|какая|какое|какие|кто|когда|что|كم|ما|ماذا|من|متى|أي|أية|कितन[ाेी]|कौन|कौन-सा|क्या|कब|किस|किसका|किसने|কত|কতগুলো|কয়|কয়টি|কী|কি|কোন|কে|কখন|কবে|berapa|siapa|kapan|apa'}|কয়\\S*|কত\\S*)(?![\\p{L}\\p{M}])|几|多少|哪|谁|何|いくつ|いくら|どの|誰|いつ|몇|얼마|누구|언제`, 'iu');
// What the person wants or thinks is not to be calculated.
const YOU = /\b(?:do you|would you|can we|may we|should we)\b.*\b(?:want|like|think|need|prefer|feel|do)\b|\b(?:möchte(?:st|n)|woll(?:en|t)|brauch(?:en|st)|voulez|souhaitez|quieres?|desea)\b/iu;
function puzzled(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim(); if (t.length < 12 || t.length > 500 || !ASK.test(t)) return '';
  const upto = t.slice(0, t.search(ASK)); const parts = upto.split(/(?<!\p{Nd})[.!。।؛;](?=\s|$)|(?<=\p{Nd})[.!।](?=\s\p{L})/u).map((x) => x.trim()).filter((x) => words(x) >= 3); const q = parts.pop() || ''; const said = parts.flatMap((x) => x.split(/[,،，、]/)).filter((x) => words(x) >= 3).length; const n = (upto.match(NUM) || []).length;
  if (!WH.test(q) || YOU.test(q)) return '';
  if (n >= 2) return 'numbers'; if (n && DAY.test(upto)) return 'day'; if (n && said) return 'number and what is said'; if (said >= 2) return 'said'; return '';
}
/** Each question is told once; it is worked out when it comes up, not again with every later screen. */
function createPuzzles() {
  const known = new Set();
  return { asks(screen) { let any = false; for (const m of String(screen || '').matchAll(/^(?:[+~] )?"(.+?)"(?= text\b| -?\d+,-?\d+)/gm)) { if (known.has(m[1]) || !puzzled(m[1])) continue; known.add(m[1]); any = true; } return any; } };
}
module.exports = { puzzled, createPuzzles };
