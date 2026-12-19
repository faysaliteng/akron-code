'use strict';
// ── MCP tool-surface compaction & deferral ──────────────────────────────────
// A connected MCP server can publish hundreds of tools with verbose JSON
// Schema. The REA server alone advertises 263 tools whose schemas serialise to
// ~384 000 characters — ≈113 000 tokens of prompt on EVERY step, before the
// user has typed anything. That burns subscription allowance, crowds out a 1M
// context window, and measurably degrades tool choice.
//
// Two levers, applied in order:
//   1. compact()  — keep only the structural part of a schema (type / properties
//      / required / items / enum). Drop prose, defaults, examples, titles,
//      formats and patterns. The model needs *shape*, not documentation.
//   2. defer()    — if the compacted surface still exceeds a character budget,
//      advertise a single `find_mcp_tools` search tool instead. The model
//      searches, gets exact schemas for the matches, and calls
//      `mcp__<server>__<tool>` directly (dispatch is by name, so a deferred
//      tool is still callable). The index tool is deliberately NOT named
//      `mcp_*`: Anthropic's subscription endpoint 400s a `mcp_`+letter name.
//
// Both levers are lossless for execution: nothing is removed from the set of
// callable tools, only from the advertised text.

const MAX_ENUM = 24;
const MAX_DEPTH = 6;
const DESC_LIMIT = 160;
const DEFAULT_BUDGET = 24000; // ≈7 000 tokens of tool schema
const MAX_HITS = 8;

const oneLine = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

function firstSentence(s) {
  const t = oneLine(s);
  if (!t) return '';
  const m = /^[^.!?]{1,200}[.!?]/.exec(t);
  const head = m ? m[0] : t;
  return head.length > DESC_LIMIT ? head.slice(0, DESC_LIMIT - 1).trimEnd() + '…' : head;
}

// Structural schema only. Unknown keys are dropped on purpose.
//
// Hunt 53: anyOf/oneOf/allOf used to return the first typed branch and drop the parent's own
// properties/required ({type:'object', properties:{a,b}, anyOf:[{required:['a']},{required:['b']}]} → {});
// a pydantic `anyOf:[{$ref}, {type:'null'}]` and a bare `$ref` property became {} because $ref was never
// resolved; `anyOf:[string, number]` kept only string. Now: a local $ref (#/$defs/x, #/definitions/x, any
// JSON pointer into the root) is resolved with a depth cap, allOf branches are merged, the parent's own
// properties/required survive a combinator, a nullable anyOf keeps the non-null branch (`nullable: true`),
// and mixed scalar branches keep `type: [..]`.
const MAX_REF_HOPS = 8;

function resolveRef(ref, root) {
  if (typeof ref !== 'string' || !ref.startsWith('#') || !root || typeof root !== 'object') return undefined;
  const parts = ref.slice(1).split('/').filter(Boolean).map((seg) => decodeURIComponent(seg.replace(/~1/g, '/').replace(/~0/g, '~')));
  let cur = root;
  for (const seg of parts) {
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur && typeof cur === 'object' ? cur : undefined;
}

// A schema with its $ref (and chained $refs) replaced by the referenced schema, merged with the
// sibling keys (`{ $ref, description }`). Unresolvable or circular: the siblings alone.
function deref(schema, root, seen) {
  let cur = schema;
  for (let hop = 0; hop < MAX_REF_HOPS && cur && typeof cur === 'object' && typeof cur.$ref === 'string'; hop++) {
    const { $ref, ...rest } = cur;
    if (seen.has($ref)) return rest;
    const target = resolveRef($ref, root);
    if (!target) return rest;
    seen.add($ref);
    cur = { ...target, ...rest };
  }
  return cur;
}

const isNullBranch = (b) => !b || typeof b !== 'object' || b.type === 'null' || (b.const === null && !b.type) || (Array.isArray(b.enum) && b.enum.length === 1 && b.enum[0] === null);

// Shallow merge of allOf / co-operating branches: properties and required are unioned, the first type wins.
function mergeSchemas(parts) {
  const out = {};
  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    for (const [k, v] of Object.entries(p)) {
      if (k === 'properties' && v && typeof v === 'object') out.properties = { ...(out.properties || {}), ...v };
      else if (k === 'required' && Array.isArray(v)) out.required = [...new Set([...(out.required || []), ...v])];
      else if (k === 'anyOf' || k === 'oneOf' || k === 'allOf') { if (!out[k]) out[k] = v; }
      else if (out[k] === undefined) out[k] = v;
    }
  }
  return out;
}

function compactSchema(schema, depth, root, seen) {
  const d = depth || 0;
  if (!schema || typeof schema !== 'object' || d > MAX_DEPTH) return { type: 'object' };
  if (Array.isArray(schema)) return schema.map((s) => compactSchema(s, d + 1, root, seen));
  const R = root || schema;
  const S = seen || new Set();
  let sch = deref(schema, R, S);
  if (!sch || typeof sch !== 'object') return {};
  // allOf: one merged schema (every branch applies).
  if (Array.isArray(sch.allOf) && sch.allOf.length) {
    const { allOf, ...own } = sch;
    sch = mergeSchemas([own, ...allOf.map((b) => deref(b, R, new Set(S)))]);
  }
  let nullable = false;
  for (const k of ['anyOf', 'oneOf']) {
    if (!Array.isArray(sch[k]) || !sch[k].length) continue;
    const { [k]: branches, ...own } = sch;
    const resolved = branches.map((b) => deref(b, R, new Set(S)));
    const typed = resolved.filter((b) => !isNullBranch(b));
    if (typed.length < resolved.length) nullable = true;
    if (!typed.length) { sch = own; break; }
    const shapes = typed.map((b) => (Array.isArray(b.type) ? b.type.filter((x) => x && x !== 'null')[0] : b.type) || (b.properties ? 'object' : b.items ? 'array' : b.enum ? 'string' : undefined));
    const structural = typed.some((b) => b.properties || b.items || b.anyOf || b.oneOf || b.allOf);
    if (typed.length === 1 || structural) {
      // One real branch, or object/array branches: merge them under the parent's own keys (the parent's
      // properties/required survive; a branch-only `required` is an alternative, not a demand, so it is dropped).
      const parts = typed.length === 1 ? typed : typed.map((b) => { const { required, ...rest } = b; return rest; });
      sch = mergeSchemas([own, ...parts]);
    } else {
      // Scalar alternatives (string | number): keep them all as a type list.
      const types = [...new Set(shapes.filter(Boolean))];
      sch = { ...own, ...(types.length > 1 ? { type: types } : types.length === 1 ? { type: types[0] } : {}) };
      const enums = typed.filter((b) => Array.isArray(b.enum));
      if (enums.length === typed.length && !sch.enum) sch.enum = [].concat(...enums.map((b) => b.enum));
    }
    break;
  }
  const out = {};
  let t = sch.type;
  if (Array.isArray(t)) {
    const real = [...new Set(t.filter((x) => x && x !== 'null'))];
    if (real.length < t.length) nullable = true;
    t = real.length > 1 ? real : (real[0] || 'string');
  }
  const type = t || (sch.properties ? 'object' : sch.items ? 'array' : sch.enum ? 'string' : undefined);
  if (type) out.type = type;
  if (nullable) out.nullable = true;
  if (Array.isArray(sch.enum)) {
    out.enum = sch.enum.slice(0, MAX_ENUM).map((v) => (v && typeof v === 'object' ? String(v.value ?? v) : v));
    if (sch.enum.length > MAX_ENUM) out.enumOpen = true;
  }
  if (sch.const !== undefined && typeof sch.const !== 'object') out.const = sch.const;
  if (sch.properties && typeof sch.properties === 'object') {
    out.properties = {};
    for (const [k, v] of Object.entries(sch.properties)) out.properties[k] = compactSchema(v, d + 1, R, new Set(S));
  }
  if (Array.isArray(sch.required) && sch.required.length) out.required = sch.required.filter((k) => typeof k === 'string');
  if (sch.items !== undefined) out.items = compactSchema(sch.items, d + 1, R, new Set(S));
  if (!out.type && !out.properties && !out.items && !out.enum) return {};
  return out;
}

// One advertised MCP tool: compact schema + a single short line of prose.
function compactTool(t) {
  const name = String(t && t.name || '');
  return {
    name,
    description: firstSentence(t && t.description),
    inputSchema: compactSchema(t && (t.inputSchema || t.parameters) || { type: 'object', properties: {} }),
  };
}

const sizeOf = (tool) => name_(tool).length + (tool.description || '').length + JSON.stringify(tool.inputSchema || {}).length;
const name_ = (tool) => String(tool && tool.name || '');

// Decide what to advertise. Returns
//   { mode, tools, deferred: [names], chars, savedChars }
function buildSurface(fullTools, opts) {
  const budget = Number((opts && opts.budget) || DEFAULT_BUDGET);
  const list = Array.isArray(fullTools) ? fullTools : [];
  const compacted = list.map(compactTool);
  const chars = compacted.reduce((n, t) => n + sizeOf(t), 0);
  const rawChars = list.reduce((n, t) => n + JSON.stringify(t).length, 0);
  if (!compacted.length) return { mode: 'none', tools: [], deferred: [], chars: 0, rawChars: 0, savedChars: 0 };
  if (chars <= budget) {
    return { mode: 'full', tools: compacted, deferred: [], chars, rawChars, savedChars: rawChars - chars };
  }
  return {
    mode: 'deferred',
    tools: [],
    deferred: compacted.map((t) => t.name),
    chars: 0,
    rawChars,
    savedChars: rawChars,
  };
}

// Search a full (uncompacted) MCP tool list by keyword. Name matches outrank
// description matches; a server name narrows the pool.
function searchMcpTools(fullTools, query, server) {
  const q = oneLine(query).toLowerCase();
  const terms = q.split(/[^a-z0-9_]+/).filter((w) => w.length > 1);
  // Server ids are names in the id alphabet ("fs-demo" is connected as fs_demo, mcp.js _idFromName), so
  // the filter is compared in that form; a filter that names no connected server searches them all.
  const idForm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const all = Array.isArray(fullTools) ? fullTools : [];
  const want = server ? idForm(server) : '';
  const serverOf = (t) => idForm((/^mcp__(.+?)__/.exec(name_(t)) || [])[1]);
  const narrowed = want ? all.filter((t) => serverOf(t) === want) : all;
  const pool = narrowed.length ? narrowed : all;
  if (!terms.length) {
    return pool.slice(0, MAX_HITS).map(compactTool);
  }
  const scored = [];
  for (const t of pool) {
    const nm = name_(t).toLowerCase();
    const ds = oneLine(t && t.description).toLowerCase();
    let score = 0;
    for (const w of terms) {
      if (nm.includes(w)) score += 6;
      if (nm.includes(`_${w}`) || nm.includes(`${w}_`)) score += 3;
      if (ds.includes(w)) score += 2;
    }
    if (score > 0) scored.push([score, t]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, MAX_HITS).map(([, t]) => compactTool(t));
}

module.exports = {
  compactSchema,
  compactTool,
  buildSurface,
  searchMcpTools,
  firstSentence,
  DEFAULT_BUDGET,
  MAX_HITS,
  DESC_LIMIT,
};
