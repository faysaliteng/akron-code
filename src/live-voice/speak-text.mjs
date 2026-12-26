// An answer as it is written (Markdown, still growing) → sentences worth saying, each one as soon as it is
// finished. What is only for the eye stays on the screen: code blocks, tables, formulas, pictures; of a link
// its words are said, of a bare address only the site, of a path only the file.

const END = /[.!?…]+["”’»)\]*_~]*(?=\s)|[。！？।॥]+["”’」』)*_~]*/gu;
const ABBR = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|st|no|nr|vs|ca|bzw|evtl|ggf|inkl|etc|approx|fig|e\.\s?g|i\.\s?e|z\.\s?b|d\.\s?h|u\.\s?a|o\.\s?ä)\.$/i;
const SHORT = 24; const FIRST = 12; // a sentence this short is said together with the next one; the very first may be shorter, so that something is heard soon

/** Markdown inside a line → plain words. */
export function plain(md) {
  return String(md || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, ' ')
    .replace(/\[\^[^\]]+\]/g, '')
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/(`+)([\s\S]*?)\1/g, (_, _t, code) => sayCode(code))
    .replace(/<?\b(?:https?|ftp):\/\/([^\s<>)\]"'”]+)>?/gi, (_, rest) => sayHost(rest))
    .replace(/<\/?[A-Za-z][^<>]*>/g, ' ') // real tags only: "x < 3 and y > 2" is read out
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/(?:~|\.{0,2})(?:[\\/][\p{L}\p{N}_.@~-]+){2,}[\\/]?|\b[\p{L}\p{N}_.@-]+(?:\/[\p{L}\p{N}_.@-]+){2,}\/?/gu, (p) => (/\p{L}/u.test(p) ? lastPart(p) : p))
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/gi, ' ') // a checksum or commit id
    .replace(/\s*(?:→|⇒|->|=>)\s*/g, ', ')
    .replace(/~~|\*+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])|[#`|]/gu, '')
    .replace(/_+/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F1E6}-\u{1F1FF}]/gu, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+([,.;:!?…])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
const lastPart = (p) => { const parts = p.split(/[\\/]/).filter(Boolean); return parts[parts.length - 1] || ''; };
const sayHost = (rest) => { const host = rest.split(/[/?#:]/)[0].replace(/^www\./i, ''); const tail = /[.,;:!?]+$/.exec(rest); return host.replace(/[.,;:!?]+$/, '') + (tail ? tail[0] : ''); };
/** A name in code is said, a piece of program is not. */
function sayCode(code) {
  const t = String(code).trim().replace(/\(\)$/, '');
  if (!t || t.length > 48 || /[{}=;<>$^\\|]|\(.*\)|&&/.test(t)) return ' ';
  if (/^(?:https?:)?\/\//i.test(t)) return sayHost(t.replace(/^(?:https?:)?\/\//i, ''));
  return /[\\/]/.test(t) && !/\s/.test(t) ? lastPart(t) : t;
}
const speakable = (t) => /[\p{L}\p{N}]/u.test(t);

/** Are all marks closed in this piece? A sentence end inside `code`, [a link] or **bold** is no place to cut. */
function whole(s) {
  if ((s.match(/`/g) || []).length % 2) return false;
  if ((s.match(/\*\*/g) || []).length % 2) return false;
  let open = 0; for (const c of s) { if (c === '[') open++; else if (c === ']') open = Math.max(0, open - 1); }
  return !open && !/\]\([^)]*$/.test(s) && !/<[A-Za-z/][^>]*$/.test(s);
}

/**
 * @param {(sentence: string) => void} say
 * feed(text, done): the whole answer so far; what was looked at before is not looked at again.
 * rest(): nothing has come for a while (a tool is at work): what is finished is said, also when it is short.
 * said(): was there anything to say?  onlySeen(): code, a table or a picture was left out.
 */
export function createReader(say) {
  let at = 0; let buf = ''; let short = ''; let fence = null; let math = false; let any = false; let left = false; let end = false; const before = new Set(); let again = false;

  const out = (t) => { if (!t) return; if (again && before.has(t)) return; before.add(t); any = true; say(t); };
  function sentence(raw) {
    const t = plain(raw); if (!speakable(t)) return;
    const s = short ? `${short} ${t}` : t; short = '';
    if (s.length < (any ? SHORT : FIRST)) { short = s; return; }
    out(s);
  }
  /** Finished sentences at the beginning of what is collected. */
  function cut() {
    END.lastIndex = 0; let from = 0; let m;
    while ((m = END.exec(buf))) {
      const stop = m.index + m[0].length; const head = buf.slice(from, stop); const dot = buf.slice(from, m.index + 1);
      if (m[0][0] === '.' && (ABBR.test(dot) || /(?:^|\s)\d{1,2}\.$/.test(dot) || /(?:^|[\s(])\p{L}\.$/u.test(dot))) continue; // "Dr. Kim", "25. Januar", "J. Doe"
      if (!whole(head)) continue;
      sentence(head); from = stop;
    }
    if (from) buf = buf.slice(from).replace(/^\s+/, '');
  }
  /** The end of a paragraph, a heading or a point of a list ends the sentence too. */
  function close() { buf += '\n'; cut(); const t = plain(buf); buf = ''; if (speakable(t)) sentence(/[.!?…:;,。！？।]["”’»)]*$/.test(t) ? t.replace(/[,;]$/, '.') : `${t}.`); }

  const isRow = (l) => /^\s*\|/.test(l) || /\s\|\s/.test(l);
  const isRule = (l) => /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('|');
  let table = false; let held = null; // a line with | in it may be the head of a table: the next line tells

  function line(l) {
    if (fence) { const m = /^\s*(`{3,}|~{3,})\s*$/.exec(l); if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null; return; }
    if (math) { if (/(?:\$\$|\\\])\s*$/.test(l)) math = false; return; }
    if (held != null) { const h = held; held = null; if (isRule(l)) { table = true; left = true; return; } words(h); }
    if (table) { if (l.includes('|')) return; table = false; }
    const f = /^\s*(?:[-*+]\s+|\d+[.)]\s+|>\s*)*(`{3,}|~{3,})/.exec(l); if (f) { close(); fence = f[1]; left = true; return; }
    if (/^\s*(?:\$\$|\\\[)/.test(l)) { close(); left = true; if (!/(?:\$\$|\\\])\s*$/.test(l.trim().slice(2))) math = true; return; }
    if (isRow(l)) { held = l; return; }
    words(l);
  }
  function words(l) {
    if (!l.trim()) { close(); return; }
    if (/^\s*(?:[-*_]\s*){3,}$/.test(l)) { close(); return; } // a rule across the page
    const head = /^\s*(?:>\s*)*(#{1,6}\s+|[-*+•]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)/.exec(l); const t = l.replace(/^\s*(?:>\s*)+/, '').replace(/^\s*(?:#{1,6}\s+|[-*+•]\s+(?:\[[ xX]\]\s+)?)/, '');
    if (head) close(); if (/!\[/.test(l)) left = true;
    buf += `${buf && !/\s$/.test(buf) ? ' ' : ''}${t.trim()} `; if (/^\s*#/.test(l)) close(); else cut();
  }

  return {
    feed(text, done = false) {
      if (end) return; const all = String(text || '');
      if (all.length < at) { at = 0; buf = ''; short = ''; fence = null; math = false; table = false; held = null; again = true; } // the answer was begun anew: what was said is not said twice
      for (;;) {
        const nl = all.indexOf('\n', at);
        if (nl >= 0) { line(all.slice(at, nl).replace(/\r$/, '')); at = nl + 1; continue; }
        const rest = all.slice(at); if (done) { if (rest) line(rest.replace(/\r$/, '')); at = all.length; break; }
        // A line that is still being written: its finished sentences, if it is an ordinary one.
        if (fence || math || held != null || table || /^\s*(?:[|`~$\\<!]|$)/.test(rest) || /\s\|/.test(rest)) break;
        let last = 0; let m; END.lastIndex = 0; while ((m = END.exec(rest))) { const stop = m.index + m[0].length; if (whole(rest.slice(0, stop)) && !/(?:^|\s)\d{1,3}\.$/.test(rest.slice(0, m.index + 1))) last = stop; }
        if (last) { const cutAt = rest.slice(last).search(/\S/); const n = cutAt < 0 ? rest.length : last + cutAt; const part = rest.slice(0, n); const mark = /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+•]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)/.test(part); words(part); if (!mark || n) { at += n; } }
        break;
      }
      if (done) { if (held != null) { const h = held; held = null; words(h); } close(); if (short) { const s = short; short = ''; out(s); } end = true; }
    },
    rest() { if (!end && short && !buf.trim()) { const s = short; short = ''; out(s); } },
    said: () => any, onlySeen: () => left,
  };
}

/** The whole answer at once. */
export function sentencesOf(md) { const all = []; const r = createReader((s) => all.push(s)); r.feed(md, true); return all; }
/** Did the answer end with a question to the user? */
export const asksBack = (md) => /[?？؟]["”’»)*_\s]*$/.test(String(md || '').trim());
