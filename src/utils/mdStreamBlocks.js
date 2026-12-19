// Memory and frame time while a reply streams (perf budgets, 11 Dec 2026). The chat used to turn
// the whole reply into HTML and replace the whole DOM of the message on every streamed token:
// for a 3,000-character answer in 500 pieces that is 500 full Markdown passes (marked, highlight.js,
// DOMPurify) and 500 rebuilt DOM trees, about 100 MB of garbage in the window by the end of one
// turn. The reply is now cut into finished blocks, each drawn once, and the unfinished last block,
// the only part redrawn as tokens arrive.
//
// A cut is made only where Markdown cannot join the two sides: at a blank line outside a code fence
// and outside display math, before a line that starts a new block (not indented, not a list item,
// so a loose list or an indented continuation stays in one piece). After raw HTML (`<details>`...)
// nothing more is cut: an HTML block can span blank lines. The finished message is drawn whole, as
// before.

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_OR_INDENT_RE = /^(?:[ \t]|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/;
const HTML_BLOCK_RE = /^ {0,3}<[A-Za-z!/?]/;

/**
 * @param {string} text the streamed Markdown so far
 * @returns {{ blocks: string[], tail: string }} finished blocks (each ends before its blank line)
 *   and the unfinished rest; blocks.join('\n\n') + '\n\n' + tail is the text, up to blank lines.
 */
export function splitStreamBlocks(text) {
  const src = String(text || '');
  const blocks = [];
  if (src.length < 2) return { blocks, tail: src };
  let blockStart = 0;
  let fence = '';
  let mathOpen = false;
  let blankRun = false; // the previous line was blank (outside a fence)
  let blankAt = -1; // where the run of blank lines began (end of the previous block)
  let pos = 0;
  while (pos < src.length) {
    const nl = src.indexOf('\n', pos);
    if (nl < 0) break; // the last line is still arriving: it decides nothing yet
    const line = src.slice(pos, nl);
    if (fence) {
      const m = line.match(FENCE_RE);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = '';
    } else if (!line.trim()) {
      if (!blankRun) blankAt = pos - 1;
      blankRun = true;
    } else {
      if (blankRun && !mathOpen && blankAt > blockStart && !LIST_OR_INDENT_RE.test(line)) {
        blocks.push(src.slice(blockStart, blankAt));
        blockStart = pos;
      }
      blankRun = false;
      if (HTML_BLOCK_RE.test(line)) return { blocks, tail: src.slice(blockStart) };
      const m = line.match(FENCE_RE);
      if (m) fence = m[1];
      const dollars = (line.match(/\$\$/g) || []).length;
      if (dollars % 2 === 1) mathOpen = !mathOpen;
      if (/^\s*\\\[/.test(line) && !/\\\]/.test(line)) mathOpen = true;
      else if (/\\\]\s*$/.test(line) && !/\\\[/.test(line)) mathOpen = false;
    }
    pos = nl + 1;
  }
  return { blocks, tail: src.slice(blockStart) };
}
