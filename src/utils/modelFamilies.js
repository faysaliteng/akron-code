// Plan item 29 (study 04 §7): one picker row per model family, with effort and Fast as chips.
// Cursor's catalogue is families with parameters, and its CLI lists every combination as its own
// id (claude-opus-5-5, claude-opus-5-5-high, claude-opus-5-5-max-fast, …): 274 rows for a handful
// of models. A family's variants fold into one row; its chips pick the variant, and that real id
// is what gets sent, so nothing has to guess the CLI's parameter syntax.

export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_RE = new RegExp(`-(${EFFORTS.join('|')})$`, 'i');
const LONG_RE = /(?:^|[-_.])(?:1m|long|long-context)(?:$|[-_.])/i;

/** 'cursor:claude-opus-5-5-max-fast' → { base: 'cursor:claude-opus-5-5', effort: 'max', fast: true }; '-thinking' stays in base. */
export function parseVariant(id) {
  let s = String(id || '').trim();
  let prefix = '';
  const m = /^([a-z0-9-]+:)(.+)$/i.exec(s);
  if (m) { prefix = m[1]; s = m[2]; }
  let effort = '';
  let fast = false;
  for (let guard = 0; guard < 3; guard++) {
    if (!fast && /-fast$/i.test(s)) { fast = true; s = s.slice(0, -5); continue; }
    const e = !effort && EFFORT_RE.exec(s);
    if (e && s.length > e[0].length) { effort = e[1].toLowerCase(); s = s.slice(0, -e[0].length); continue; }
    break;
  }
  // "-thinking" stays in the family name: it is its own model mode (Cursor lists
  // claude-fable-5-1 and claude-fable-5-1-thinking as separate families, each with efforts).
  return { base: prefix + s, effort, fast, thinking: /-thinking$/i.test(s), long: LONG_RE.test(String(id || '')) };
}

const effortRank = (e) => (e ? EFFORTS.indexOf(e) : -1);
/** A label without its effort / Fast words: "Claude Opus 5.5 (High · Agy)" → "Claude Opus 5.5 (Agy)". */
export function familyLabelOf(label) {
  return String(label || '')
    .replace(/\b(?:x-?high|xhigh|high|medium|low|minimal|max|none|fast)\b/gi, '')
    .replace(/\(\s*[·•|,/-]?\s*/g, '(').replace(/\s*[·•|,/-]?\s*\)/g, ')')
    .replace(/\(\s*\)/g, '').replace(/\s*[·•|,/-]\s*$/, '').replace(/\s{2,}/g, ' ').trim();
}

/** The family's own label: the plain variant's, else the default's without its effort/Fast words. */
function familyLabel(def, plain) {
  if (plain && plain.label) return plain.label;
  return familyLabelOf(def && def.label) || String((def && def.id) || '');
}

/** Variants that cost the most (max effort, and Fast on top of it) ask before they are used. */
export function isMostExpensive(v, variants) {
  if (!v || !Array.isArray(variants) || variants.length < 2) return false;
  const top = Math.max(...variants.map((x) => effortRank(x.effort)));
  if (top < EFFORTS.indexOf('xhigh') || effortRank(v.effort) !== top) return false;
  return v.fast || !variants.some((x) => effortRank(x.effort) === top && x.fast);
}

/**
 * Fold rows ({ id, label, providerKey, ... }) into families. A family needs two or more rows with the
 * same provider and base, at least one of them an effort or Fast variant. The family row keeps the
 * default variant's fields (the plain one, else medium, else high, else the first) and gets
 * `variants` [{ id, label, effort, fast, thinking, long }], `efforts` and `hasFast`.
 * Other rows pass through unchanged, in their original order.
 */
export function collapseFamilies(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const groups = new Map();
  const order = [];
  for (const r of list) {
    const v = parseVariant(r && r.id);
    const key = `${(r && r.providerKey) || ''}|${v.base.toLowerCase()}`;
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key).push({ r, v });
  }
  const out = [];
  for (const key of order) {
    const g = groups.get(key);
    if (g.length < 2 || !g.some((x) => x.v.effort || x.v.fast)) { for (const x of g) out.push(x.r); continue; }
    const variants = g.map((x) => ({ id: x.r.id, label: x.r.label, effort: x.v.effort, fast: x.v.fast, thinking: x.v.thinking, long: x.v.long }))
      .sort((a, b) => effortRank(a.effort) - effortRank(b.effort) || Number(a.fast) - Number(b.fast));
    const pick = (fn) => g.find((x) => fn(x.v));
    const plain = pick((v) => !v.effort && !v.fast) || null;
    const def = plain || pick((v) => v.effort === 'medium' && !v.fast) || pick((v) => v.effort === 'high' && !v.fast) || g[0];
    const efforts = [...new Set(variants.map((x) => x.effort).filter(Boolean))].sort((a, b) => effortRank(a) - effortRank(b));
    out.push({
      ...def.r,
      label: familyLabel(def.r, plain && plain.r),
      family: def.v.base,
      variants,
      efforts,
      hasFast: variants.some((x) => x.fast),
      defaultEffort: def.v.effort || '',
    });
  }
  return out;
}

/** The variant for an effort + Fast choice: exact, else that effort without Fast, else the same Fast at the default. */
export function variantFor(row, effort, fast) {
  const vs = (row && row.variants) || [];
  const e = effort || '';
  return vs.find((v) => v.effort === e && v.fast === Boolean(fast))
    || vs.find((v) => v.effort === e && !v.fast)
    || vs.find((v) => v.fast === Boolean(fast) && v.effort === (row.defaultEffort || ''))
    || vs[0] || null;
}

/** Which variant of a family row is the current model, if any. */
export function activeVariant(row, modelId) {
  return ((row && row.variants) || []).find((v) => v.id === modelId) || null;
}
