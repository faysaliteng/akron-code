'use strict';
// The @-mention tokens a chat message can carry (Cursor parity, 11 Dec 2026).
//
//   @src/components/      a folder (trailing slash)          → tree + key files
//   @src/app.js           a file (has a dot or a slash)       → the agent reads it (unchanged behaviour)
//   @git:diff             the working changes                 → capped diff
//   @git:log              recent commits                      → one line each
//   @git:<sha>            one commit (7–40 hex)               → its message, stat and capped diff
//   @git:branch:<name>    a branch                            → its commits and diff against HEAD
//   @chat:<id>            a past chat                         → short summary
//   @web                  search the web for the text after it → results attached before the model answers
//   @docs:<name>          an indexed documentation site       → top chunks for this message
//   @rule:<name>          a project rule (.cursor/rules, .akron/rules) → the rule's text
//   @notepad:<name>       a notepad (notepads.js, this project's first, then global) → its text
//
// The renderer has the same grammar in src/utils/mentionTokens.mjs (it cannot load this file);
// test/mention-tokens.test.js checks that both read the same tokens from the same text.

const TOKEN_RE = /(^|\s)@(git:(?:diff|log|branch:[^\s@]+|[0-9a-fA-F]{7,40})|chat:[A-Za-z0-9_-]{3,80}|docs:[A-Za-z0-9._-]{1,60}|notepad:[A-Za-z0-9._-]{1,60}|rule:[^\s@]{1,160}|web(?=[,;:!?)\]}'".]*(?:\s|$))|[^\s@]+)/g;
const TRAIL_PUNCT = /[,;:!?)\]}'"]+$/;

// `@web` followed by punctuation ("look it up @web, then …", "search @web.") is still @web
// (hunt 59 r4, item 4): the token stops before the punctuation, as it does for a file at a sentence end.
function classify(body) {
  if (body === 'web') return { kind: 'web', value: '' };
  // A half-typed or malformed context token ("@git:", "@chat:x y") is not a mention.
  if (body.startsWith('git:')) {
    const v = body.slice(4);
    if (v === 'diff' || v === 'log') return { kind: 'git', sub: v, value: v };
    if (v.startsWith('branch:')) return v.length > 7 ? { kind: 'git', sub: 'branch', value: v.slice(7) } : null;
    return /^[0-9a-fA-F]{7,40}$/.test(v) ? { kind: 'git', sub: 'commit', value: v.toLowerCase() } : null;
  }
  if (body.startsWith('chat:')) return /^[A-Za-z0-9_-]{3,80}$/.test(body.slice(5)) ? { kind: 'chat', value: body.slice(5) } : null;
  if (body.startsWith('docs:')) { const v = body.slice(5).replace(/\.+$/, ''); return /^[A-Za-z0-9._-]{1,60}$/.test(v) ? { kind: 'docs', value: v.toLowerCase() } : null; }
  if (body.startsWith('notepad:')) { const v = body.slice(8).replace(/\.+$/, ''); return /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,59}$/.test(v) ? { kind: 'notepad', value: v } : null; }
  if (body.startsWith('rule:')) { const v = body.slice(5).replace(TRAIL_PUNCT, '').replace(/\.+$/, ''); return v ? { kind: 'rule', value: v } : null; }
  let p = body.replace(TRAIL_PUNCT, '');
  if (p.endsWith('/') && p.length > 1) return { kind: 'folder', value: p };
  p = p.replace(/\.+$/, ''); // "see @src/app.js." ends a sentence
  if (!p) return null;
  if (p.includes('/') || p.includes('.')) return { kind: 'file', value: p };
  return { kind: 'agent', value: p };
}

/** Every mention token in `text`, in order: [{ kind, sub?, value, token, index }]. Duplicates are dropped. */
function parseMentions(text) {
  const s = String(text == null ? '' : text);
  const out = [];
  const seen = new Set();
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(s))) {
    const c = classify(m[2]);
    if (!c) continue;
    const key = c.kind + ':' + (c.sub || '') + ':' + c.value;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...c, token: '@' + m[2], index: m.index + m[1].length });
  }
  return out;
}

/** The text with the context tokens (git, chat, docs, notepad, rule, web) taken out; files and folders stay as words. */
function stripContextTokens(text) {
  return String(text == null ? '' : text)
    .replace(/(^|\s)@(?:git:\S+|chat:\S+|docs:\S+|notepad:\S+|rule:\S+|web[,;:!?)\]}'".]*(?=\s|$))/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** What `@web` asks to search for: the rest of its line (up to the next @-mention), else the whole message. */
function webQuery(text) {
  const s = String(text == null ? '' : text);
  const m = /(^|\s)@web[,;:!?)\]}'".]*(?=\s|$)([^\n]*)/.exec(s);
  if (!m) return '';
  let q = m[2].split(/\s@(?=\S)/)[0];
  q = stripContextTokens(q).replace(/\s+/g, ' ').trim();
  if (!q) q = stripContextTokens(s).replace(/\s+/g, ' ').trim();
  return q.slice(0, 300);
}

// The turn blocks the user asked for (turn-mentions.js: <mentioned_context>, live-rules.js: <project_rules>).
// Short prompts (lean, quick, reasoner) and the CLI's capped system prompt keep them whole: each is already capped.
const TURN_BLOCK_RE = /(?:^|\n)<(mentioned_context|project_rules)>\n[\s\S]*?\n<\/\1>/g;
function turnBlocks(text) {
  return (String(text || '').match(TURN_BLOCK_RE) || []).map((b) => b.replace(/^\n/, ''));
}
/** `text` without those blocks (for capping the rest). */
function withoutTurnBlocks(text) {
  return String(text || '').replace(TURN_BLOCK_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}
/** Content placed inside a block cannot close it early. */
function neutralizeBlockTags(text) {
  return String(text == null ? '' : text).replace(/<\/(mentioned_context|mention|project_rules|rule)>/gi, '</$1_>');
}

module.exports = { TOKEN_RE, parseMentions, stripContextTokens, webQuery, turnBlocks, withoutTurnBlocks, neutralizeBlockTags };
