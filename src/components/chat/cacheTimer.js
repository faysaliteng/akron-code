// Item 57l: the prompt-cache timer. Providers keep the start of a conversation (system prompt,
// tools, earlier turns) in a cache for a few minutes after each call; the next message within
// that window reads it at a fraction of the price. Claude's cache lives 5 minutes from its last
// use, OpenAI's at least 5 minutes. The composer shows how long is left, from the time of the
// chat's last call (lastUsage.at). Idea from Orca (MIT); our own code.

export const CACHE_TTL = [
  // [test on "provider model" text, ttl ms, name]
  [/claude|anthropic|opus|sonnet|haiku|fable/i, 5 * 60 * 1000, 'Claude'],
  [/\bgpt-|openai|chatgpt|codex|\bo[134](-|\b)/i, 5 * 60 * 1000, 'OpenAI'],
];

/** The cache rule for a model (and provider), or null when it has no short-lived prompt cache. */
export function cacheRuleFor(model, provider = '') {
  const s = `${provider || ''} ${model || ''}`;
  for (const [re, ttl, name] of CACHE_TTL) if (re.test(s)) return { ttl, name };
  return null;
}

/**
 * The window for the next message: { active, remainingMs, ttl, name, warm } or null when there
 * is nothing to show (no call yet, a model without this cache, or a turn running now).
 * `warm` says the last call really read or wrote the cache (when the usage reports it).
 */
export function cacheWindow(usage, { provider = '', streaming = false, now = Date.now() } = {}) {
  if (!usage || streaming) return null;
  const at = Number(usage.at) || 0;
  if (!at) return null;
  const rule = cacheRuleFor(usage.model, provider);
  if (!rule) return null;
  const read = Number(usage.cache_read_input_tokens ?? usage.cached_tokens ?? usage.cacheRead ?? usage.cached) || 0;
  const wrote = Number(usage.cache_creation_input_tokens ?? usage.cacheWrite) || 0;
  const remainingMs = Math.max(0, at + rule.ttl - now);
  return { active: remainingMs > 0, remainingMs, ttl: rule.ttl, name: rule.name, warm: read + wrote > 0 };
}

/** 272000 -> '4:32'. */
export function fmtRemaining(ms) {
  const s = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
