'use strict';
/**
 * Code relations over Akron's code index (ide/codebase-index.js stores per file its symbols and imports,
 * per chunk its enclosing symbol and the names it calls). CodebaseSearch's relation modes use these:
 *   callers    where a function / method is called (which chunk, in which enclosing symbol)
 *   callees    what a function calls, and where those are defined in the project
 *   references definitions, calls and other mentions of a name, plus the files importing its file
 *   importers  the files importing a file or module
 * The index is name-based (no type resolution), so two functions with the same name share callers;
 * results say so by listing every definition.
 */
const path = require('path');

const JS_EXT_RE = /\.(m?[jt]sx?|c[jt]s)$/i;
const MAX_ROWS = 60;

function noExt(p) { return String(p || '').replace(/\\/g, '/').replace(/\.[^./]+$/, ''); }
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function encloser(ch) { return ch.breadcrumb || ch.symbol || '(top level)'; }
function chunkDefines(ch, name) {
  const b = String(ch.breadcrumb || '');
  return ch.symbol === name || b === name || b.endsWith(`> ${name}`) || b.endsWith(`.${name}`);
}

function definitions(index, name) {
  const out = [];
  for (const f of index.files || []) {
    for (const s of f.symbols || []) if (s && s.name === name) out.push({ file: f.path, line: s.line, kind: s.kind || '', breadcrumb: s.breadcrumb || s.name });
  }
  return out;
}

function callers(index, name) {
  const out = [];
  for (const ch of index.chunks || []) {
    if (!(ch.calls || []).includes(name)) continue;
    if (chunkDefines(ch, name) && !new RegExp(`\\b${escapeRe(name)}\\s*\\(`).test(String(ch.text || '').split('\n').slice(1).join('\n'))) continue;
    out.push({ file: ch.file, startLine: ch.startLine, endLine: ch.endLine, in: encloser(ch) });
  }
  return out;
}

function callees(index, name) {
  const defined = new Map();
  for (const f of index.files || []) for (const s of f.symbols || []) if (s && s.name) {
    if (!defined.has(s.name)) defined.set(s.name, []);
    defined.get(s.name).push(`${f.path}:${s.line}`);
  }
  const own = (index.chunks || []).filter((ch) => chunkDefines(ch, name));
  const seen = new Map();
  for (const ch of own) {
    for (const c of ch.calls || []) {
      if (c === name || seen.has(c)) continue;
      seen.set(c, { name: c, definedAt: defined.get(c) || [], from: `${ch.file}:${ch.startLine}` });
    }
  }
  return { found: own.length > 0, calls: [...seen.values()] };
}

/** Resolve one import specifier written in `fromFile` to an index path without extension ('' when external). */
function resolveImport(spec, fromFile) {
  const s = String(spec || '');
  if (s.startsWith('.')) return noExt(path.posix.normalize(path.posix.join(path.posix.dirname(fromFile.replace(/\\/g, '/')), s)));
  return '';
}

/** Files importing `target` (an index-relative file path, or a module name such as "pkg.mod"). */
function importers(index, target) {
  const t = String(target || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const tNo = noExt(t);
  const targetIsPy = /\.py$/i.test(t);
  const out = [];
  for (const f of index.files || []) {
    if (f.path === t) continue;
    const fromPy = /\.py$/i.test(f.path);
    for (const spec of f.imports || []) {
      const r = resolveImport(spec, f.path);
      let hit = false;
      if (r) hit = r === tNo || r === `${tNo}/index` || `${r}/index` === tNo;
      else if (fromPy && targetIsPy) {
        const asPath = String(spec).replace(/\./g, '/');
        hit = asPath === tNo || tNo.endsWith(`/${asPath}`) || asPath === tNo.replace(/\/__init__$/, '');
      } else hit = spec === t; // a bare module name ("lodash", "pkg.mod")
      if (hit) { out.push({ file: f.path, spec }); break; }
    }
  }
  return out;
}

function references(index, name) {
  const defs = definitions(index, name);
  const calls = callers(index, name);
  const callKeys = new Set(calls.map((c) => `${c.file}:${c.startLine}`));
  const re = new RegExp(`(^|[^\\w$])${escapeRe(name)}([^\\w$]|$)`);
  const mentions = [];
  for (const ch of index.chunks || []) {
    if (callKeys.has(`${ch.file}:${ch.startLine}`) || chunkDefines(ch, name)) continue;
    const lines = String(ch.text || '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) { mentions.push({ file: ch.file, line: ch.startLine + i, text: lines[i].trim().slice(0, 160) }); break; }
    }
    if (mentions.length >= MAX_ROWS) break;
  }
  const defFiles = [...new Set(defs.map((d) => d.file))];
  const imp = [];
  for (const df of defFiles) for (const i of importers(index, df)) imp.push({ ...i, of: df });
  return { definitions: defs, callers: calls, mentions, importers: imp };
}

const loc = (f, a, b) => (b && b !== a ? `${f}:${a}-${b}` : `${f}:${a}`);

/** Text answer for CodebaseSearch { mode, symbol }. */
function describe(index, mode, target) {
  const name = String(target || '').trim();
  if (!name) return { content: `CodebaseSearch mode "${mode}" needs a symbol (or a file for importers).`, isError: true };
  const defs = definitions(index, name);
  const defLine = defs.length ? `Defined at: ${defs.slice(0, 8).map((d) => `${d.file}:${d.line} (${d.kind || 'symbol'} ${d.breadcrumb})`).join('; ')}${defs.length > 1 ? ' — several definitions share this name; results cover all of them.' : ''}` : `No definition of "${name}" in the index.`;
  if (mode === 'callers') {
    const c = callers(index, name);
    if (!c.length) return `${defLine}\nNo callers of ${name} found.`;
    return `${defLine}\nCALLERS of ${name} (${c.length}):\n${c.slice(0, MAX_ROWS).map((x) => `- ${loc(x.file, x.startLine, x.endLine)} in ${x.in}`).join('\n')}${c.length > MAX_ROWS ? `\n… ${c.length - MAX_ROWS} more` : ''}`;
  }
  if (mode === 'callees') {
    const r = callees(index, name);
    if (!r.found) return `${defLine}\nNo indexed body for ${name}, so its calls are unknown.`;
    if (!r.calls.length) return `${defLine}\n${name} calls nothing that the index recorded.`;
    return `${defLine}\nCALLEES of ${name} (${r.calls.length}):\n${r.calls.slice(0, MAX_ROWS).map((x) => `- ${x.name}${x.definedAt.length ? ` → ${x.definedAt.slice(0, 3).join(', ')}` : ' (not defined in this project)'}`).join('\n')}`;
  }
  if (mode === 'importers') {
    const im = importers(index, name);
    if (!im.length) return `No file imports ${name}.`;
    return `IMPORTERS of ${name} (${im.length}):\n${im.slice(0, MAX_ROWS).map((x) => `- ${x.file} (imports "${x.spec}")`).join('\n')}`;
  }
  if (mode === 'references') {
    const r = references(index, name);
    const parts = [defLine];
    if (r.callers.length) parts.push(`CALLS (${r.callers.length}):\n${r.callers.slice(0, MAX_ROWS).map((x) => `- ${loc(x.file, x.startLine, x.endLine)} in ${x.in}`).join('\n')}`);
    if (r.mentions.length) parts.push(`OTHER MENTIONS (${r.mentions.length}):\n${r.mentions.map((m) => `- ${m.file}:${m.line}: ${m.text}`).join('\n')}`);
    if (r.importers.length) parts.push(`FILES IMPORTING ITS FILE (${r.importers.length}):\n${r.importers.slice(0, MAX_ROWS).map((x) => `- ${x.file} → ${x.of}`).join('\n')}`);
    if (parts.length === 1) parts.push(`No references to ${name} found.`);
    return parts.join('\n');
  }
  return { content: `Unknown CodebaseSearch mode "${mode}" (search | callers | callees | references | importers).`, isError: true };
}

module.exports = { definitions, callers, callees, importers, references, describe, resolveImport, JS_EXT_RE };
