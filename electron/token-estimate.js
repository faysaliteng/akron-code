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

// Hunt 53: a picture is billed by its pixels (about 1,500 tokens for a screenshot; agent-loop's msgChars
// uses the same figure), never by its base64 length. Counted as text, one 8 MB screenshot was ~2.8M
// tokens, so shouldCompact stayed true for ever and every turn compacted again.
const IMAGE_PART_TOKENS = 1500;
const DATA_URL_HEAD_RE = /^data:[a-z]+\/[a-z0-9.+-]+;base64,/i;
const MIN_DATA_URL_BODY = 64;

function isBase64Char(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 43 || c === 47 || c === 61;
}

/**
 * `s` with every embedded base64 data URL removed, and how many there were. A plain scan, not a regex:
 * a greedy class over 8 MB of base64 blew V8's regex stack.
 */
function stripDataUrls(s) {
  let images = 0;
  let out = '';
  let last = 0;
  let i = s.indexOf('data:');
  while (i >= 0) {
    const m = DATA_URL_HEAD_RE.exec(s.slice(i, i + 80));
    if (m) {
      let j = i + m[0].length;
      while (j < s.length && isBase64Char(s.charCodeAt(j))) j++;
      if (j - (i + m[0].length) >= MIN_DATA_URL_BODY) {
        images++;
        out += s.slice(last, i);
        last = j;
        i = s.indexOf('data:', j);
        continue;
      }
    }
    i = s.indexOf('data:', i + 5);
  }
  if (!images) return { text: s, images: 0 };
  return { text: out + s.slice(last), images };
}

/** An image part of a content array: OpenAI image_url / input_image, Anthropic image (source.data). */
function isImagePart(p) {
  if (!p || typeof p !== 'object') return false;
  const type = String(p.type || '').toLowerCase();
  if (type === 'image_url' || type === 'image' || type === 'input_image') return true;
  if (p.image_url && (typeof p.image_url === 'string' || (p.image_url && typeof p.image_url.url === 'string'))) return true;
  if (p.source && typeof p.source === 'object' && (p.source.type === 'base64' || typeof p.source.data === 'string')) return true;
  return false;
}

/** Tokens of a string, with each embedded base64 data URL counted as one picture. */
function estimateString(s) {
  if (!s) return 0;
  const { text, images } = s.indexOf('data:') >= 0 ? stripDataUrls(s) : { text: s, images: 0 };
  const { ascii, other } = countChars(text);
  const n = Math.ceil(ascii / ASCII_CHARS_PER_TOKEN + other) + images * IMAGE_PART_TOKENS;
  return Math.max(1, n);
}

/**
 * Estimated tokens of a string, a content array (text parts measured, image parts a fixed 1,500) or an
 * object (measured as JSON). Empty is 0.
 */
function estimateTokens(text) {
  if (text == null) return 0;
  if (Array.isArray(text)) {
    let n = 0;
    for (const p of text) {
      if (isImagePart(p)) { n += IMAGE_PART_TOKENS; continue; }
      if (p && typeof p === 'object' && typeof p.text === 'string' && (p.type == null || String(p.type).toLowerCase() === 'text')) { n += estimateString(p.text); continue; }
      n += estimateTokens(p);
    }
    return n;
  }
  if (typeof text === 'object') {
    if (isImagePart(text)) return IMAGE_PART_TOKENS;
    let s;
    try { s = JSON.stringify(text); } catch (_) { s = String(text); }
    return typeof s === 'string' ? estimateString(s) : 0;
  }
  return estimateString(typeof text === 'string' ? text : String(text));
}

module.exports = { estimateTokens, estimateString, stripDataUrls, isImagePart, weightedLength, unitsToTokens, countChars, ASCII_CHARS_PER_TOKEN, BUDGET_CHARS_PER_TOKEN, IMAGE_PART_TOKENS };
