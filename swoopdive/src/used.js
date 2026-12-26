'use strict';
/**
 * How many tokens a job has used, as the services themselves say it with their answers: { in, cached, written, out, asks }.
 * `in` is everything that was read; `cached` is the part of it that came out of the service's cache, `written` what was put there.
 */
const n = (x) => (Number(x) > 0 && Number.isFinite(Number(x)) ? Number(x) : 0);
const none = () => ({ in: 0, cached: 0, written: 0, out: 0 });

/** Anthropic's words: the cached part stands beside the rest; what was read comes with the beginning of an answer, what was written with its end. */
function fromClaude(was, j) {
  const u = (j && j.message && j.message.usage) || (j && j.usage); if (!u) return was; const x = was || none(); const cached = n(u.cache_read_input_tokens); const written = n(u.cache_creation_input_tokens);
  return { in: Math.max(x.in, n(u.input_tokens) + cached + written), cached: Math.max(x.cached, cached), written: Math.max(x.written, written), out: Math.max(x.out, n(u.output_tokens)) };
}
/** OpenAI's words: the cached part is inside the rest. Some say it with every piece of the answer, so the largest number counts, not the sum. */
function fromOpenAI(was, u) {
  if (!u || typeof u !== 'object') return was; const x = was || none(); const d = u.prompt_tokens_details || {};
  return { in: Math.max(x.in, n(u.prompt_tokens)), cached: Math.max(x.cached, n(d.cached_tokens) || n(u.prompt_cache_hit_tokens)), written: 0, out: Math.max(x.out, n(u.completion_tokens)) };
}
/** The answers of one job, added up. */
function createUsed() { const sum = { ...none(), asks: 0 }; return { sum: () => ({ ...sum }), add(x) { sum.asks++; if (x) for (const k of ['in', 'cached', 'written', 'out']) sum[k] += x[k]; } }; }
module.exports = { createUsed, fromClaude, fromOpenAI };
