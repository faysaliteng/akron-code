'use strict';
// The local (no-model) compaction digest: what the model sees in place of the archived messages when
// compaction runs without a model (automatic compaction, or no callable provider).
//
// Hand round 46g (5 Dec, 1.7.53): a second compaction quoted the first digest as "Recent progress",
// header and all ("Recent progress: Compacted conversation — 2 earlier messages summarized. Compacted 2
// earlier messages into working digest. - User requests: "… use skill cs · Done …"), cut mid-word.
// An earlier digest is now merged: its requests, files and progress join the new lists, and every
// item is cut at a word boundary with an ellipsis.

// Hunt 43: the renderer's own digest (buildLocalCompactDigest) is accepted too.
const DIGEST_HEAD = /Compacted \d+ earlier messages into working digest\.|\*\*Auto-compacted \d+ earlier messages?\*\*/;
const ITEM_MAX = 160;

function textOf(c) {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (x && typeof x === 'object' ? (x.text || '') : String(x))).join('\n');
  try { return JSON.stringify(c); } catch { return String(c); }
}

/** One line, at most `max` characters, cut at a word boundary with "…" when it was longer. */
function clip(s, max = ITEM_MAX) {
  const one = String(s || '').replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:·-]+$/, '') + '…';
}

/** The lists of an earlier digest's body, or null when the body is not a digest. */
function parseDigest(body) {
  const s = String(body || '');
  if (!DIGEST_HEAD.test(s)) return null;
  const line = (label) => {
    const m = new RegExp(`^\\s*[-*]\\s*(?:${label}):\\s*(.*)$`, 'm').exec(s);
    return m ? m[1].trim() : '';
  };
  const split = (v, sep) => (v ? v.split(sep).map((x) => x.trim()).filter(Boolean) : []);
  const outcomes = split(line('Recent progress|Progress'), ' · ');
  const earlier = line('Earlier summary');
  if (earlier) outcomes.push(clip(earlier, 400));
  return {
    asks: split(line('User requests|Requests'), /"\s·\s"/).map((x) => x.replace(/^"|"$/g, '')),
    files: split(line('Files touched'), /,\s*/),
    outcomes,
  };
}

/** Pure: the digest text for `msgs` (chat messages with role, content and optional tools [{args}]). */
function buildLocalDigest(msgs) {
  const list = Array.isArray(msgs) ? msgs : [];
  const asks = [];
  const files = new Set();
  const outcomes = [];
  for (const m of list) {
    if (!m || !m.role || m.role === 'system') continue;
    const raw = textOf(m.content);
    const prior = parseDigest(raw);
    if (prior) {
      asks.push(...prior.asks);
      for (const f of prior.files) if (files.size < 25) files.add(f);
      outcomes.push(...prior.outcomes);
      continue;
    }
    const body = raw.replace(/\s+/g, ' ').trim();
    if (m.role === 'user' && body) asks.push(clip(body));
    else if (m.role === 'assistant' && body) outcomes.push(clip(body));
    if (Array.isArray(m.tools)) {
      for (const t of m.tools) {
        const a = (t && t.args) || {};
        const fp = a.path || a.file_path || a.filePath;
        if (fp && files.size < 25) files.add(String(fp));
      }
    }
  }
  return [
    `Compacted ${list.length} earlier messages into working digest.`,
    asks.length ? `- User requests: ${[...new Set(asks)].slice(-6).map((x) => `"${x}"`).join(' · ')}` : '',
    files.size ? `- Files touched: ${[...files].join(', ')}` : '',
    outcomes.length ? `- Recent progress: ${outcomes.slice(-4).join(' · ')}` : '',
  ].filter(Boolean).join('\n');
}

module.exports = { buildLocalDigest, parseDigest, clip };
