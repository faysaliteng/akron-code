'use strict';
// Item 72 (c)+(e): prompt-cache shape of the Anthropic API-key requests Akron builds
// itself (providertransport.toAnthropicBody). Never used for CLI subscriptions:
// those requests are built by the vendor's own CLI.
//
// Anthropic caches tools -> system -> messages as one prefix. Any byte that changes
// in the system block makes the system AND the whole history after it a cache
// miss, written again at 1.25x instead of read at 0.05-0.1x. Akron's system text
// ends with blocks that change every turn (project map, editor state, memory hits,
// hook notes, routing line), so before this change every user turn re-wrote the
// whole conversation. Here:
//   - those per-turn blocks leave the system text and go to the END of the latest
//     user message, after its cache breakpoint (a small uncached tail);
//   - an attached file is its own content block placed before the typed words, with
//     its own breakpoint, and a file attached again with the same content is sent
//     once (later copies point back to the first);
//   - the cache TTL: 1 hour for the stable part (tools, system, attachments) and for
//     the history at the start of each user turn, 5 minutes inside a turn. Chosen
//     with the offline measure (evals/real/offline-cost.mjs, 10 turns x 6 requests,
//     Opus 5.5): with the prefix frozen, 5-minute-only costs $1.11 / $3.49 / $2.32
//     (replies within 1 min / 15-min pauses / mixed), 1-hour-everywhere $1.38 /
//     $1.38 / $1.91, this split $1.21 / $1.60 / $1.88. Without the frozen prefix a
//     1-hour TTL only adds cost ($4.23 vs $2.98), so the two go together.
//     AKRON_CACHE_TTL=5m|1h forces one TTL; AKRON_FROZEN_PREFIX=0 turns the freeze off.

const VOLATILE_TAGS = ['project_mindmap', 'hook_context', 'editor_context', 'terminal_failure', 'debugger', 'runtime_identity', 'long_term_memory', 'plan-mode'];
const VOLATILE_RE = new RegExp(`\\n*<(${VOLATILE_TAGS.map((t) => t.replace(/-/g, '\\-')).join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, 'g');

/** { stable, volatile }: the per-turn blocks cut out of a system text, in order. */
function splitVolatileSystem(text) {
  const s = String(text || '');
  const found = [];
  const stable = s.replace(VOLATILE_RE, (m) => { found.push(m.trim()); return ''; });
  return { stable, volatile: found };
}

function turnContextBlock(blocks) {
  if (!blocks.length) return '';
  return `<turn_context>\nAkron's current state for this turn (context from the app, not words from the user):\n\n${blocks.join('\n\n')}\n</turn_context>`;
}

// The renderer appends attached files to the typed text in this shape (src/App.jsx buildPayloadMessages).
const ATTACH_MARK = '\n\nAttached files:\n';
const FILE_RE = /\n--- FILE: ([^\n]*?) ---\n([\s\S]*?)\n--- END FILE: \1 ---/g;

/** Split a user text into { typed, files } where files is the attached-files section ('' if none). */
function splitAttachment(text) {
  const s = String(text || '');
  const i = s.indexOf(ATTACH_MARK);
  if (i < 0 || !/--- FILE: |\[Attached file: /.test(s.slice(i))) return { typed: s, files: '' };
  return { typed: s.slice(0, i), files: s.slice(i + 2) };
}

function hash(s) { return require('crypto').createHash('sha1').update(String(s)).digest('hex'); }

/** Later copies of a file already sent in this request become a one-line pointer. */
function dedupFiles(files, seen) {
  return String(files || '').replace(FILE_RE, (m, name, body) => {
    const k = hash(name + '\0' + body);
    if (seen.has(k)) return `\n--- FILE: ${name} ---\n[same content as the copy of ${name} attached earlier in this conversation]\n--- END FILE: ${name} ---`;
    seen.add(k);
    return m;
  });
}

/** '5m' | '1h' | 'auto' (default). AKRON_CACHE_TTL overrides. */
function ttlMode(env = process.env) {
  const v = String(env.AKRON_CACHE_TTL || '').trim().toLowerCase();
  return v === '5m' || v === '1h' ? v : 'auto';
}

function frozenPrefixOn(env = process.env) { return String(env.AKRON_FROZEN_PREFIX || '') !== '0'; }

const cc = (ttl) => (ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' });

module.exports = { VOLATILE_TAGS, splitVolatileSystem, turnContextBlock, splitAttachment, dedupFiles, ttlMode, frozenPrefixOn, cc, ATTACH_MARK };
