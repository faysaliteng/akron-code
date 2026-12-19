'use strict';
// One token estimate for the whole app. The old ones (chars / 3.8, chars / 4, chars / 3.4) assume
// Latin text; a Chinese, Japanese, Thai, Arabic or Russian chat has about one token per character
// (3 to 4 times the estimate), so auto-compact fired far too late and the context meter read low.
//
//   tokens = ceil(asciiChars / 3.8 + nonAsciiCodePoints * 1.0)
//
// ASCII (code points below 128) is "Latin"; every other code point counts one token. English text
// gives the same numbers as before (within about 5%).

const ASCII_CHARS_PER_TOKEN = 3.8;
// Budgets built from a token count (compaction targets) use a safer 3.4 for Latin text.
const BUDGET_CHARS_PER_TOKEN = 3.4;

/** { ascii, other }: UTF-16 text counted in code points. */
function countChars(text) {
  const s = typeof text === 'string' ? text : String(text == null ? '' : text);
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 128) ascii++;
    else {
      other++;
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        const d = s.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) i++; // a surrogate pair is one code point
      }
    }
  }
  return { ascii, other };
}

/**
 * Length in "Latin-equivalent characters": ASCII counts 1, every other code point counts 3.8 (one
 * token). For English it equals text.length; for CJK it is 3.8x. Char budgets compare against this.
 */
function weightedLength(text) {
  const { ascii, other } = countChars(text);
  return ascii + other * ASCII_CHARS_PER_TOKEN;
}

/** Latin-equivalent characters to tokens. */
function unitsToTokens(units) {
  const n = Number(units) || 0;
  return n > 0 ? Math.max(1, Math.ceil(n / ASCII_CHARS_PER_TOKEN)) : 0;
}

/** Estimated tokens of a string. Objects are measured as JSON. Empty is 0. */
function estimateTokens(text) {
  if (text == null) return 0;
  let s = text;
  if (typeof s !== 'string') {
    try { s = JSON.stringify(s); } catch (_) { s = String(s); }
    if (typeof s !== 'string') return 0;
  }
  if (!s) return 0;
  const { ascii, other } = countChars(s);
  return Math.max(1, Math.ceil(ascii / ASCII_CHARS_PER_TOKEN + other));
}

module.exports = { estimateTokens, weightedLength, unitsToTokens, countChars, ASCII_CHARS_PER_TOKEN, BUDGET_CHARS_PER_TOKEN };
