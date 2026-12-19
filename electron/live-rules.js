'use strict';
// Project rules attached live, the way Cursor does it (Cursor parity, 11 Dec 2026).
//
// Rule files: `.cursor/rules/**/*.mdc` (Cursor) and `.akron/rules/**/*.md|.mdc` (Akron's own place
// for the same thing), each with optional front matter:
//
//   ---
//   description: React component conventions
//   globs: src/**/*.tsx, *.jsx        (a comma list or a YAML list)
//   alwaysApply: false
//   ---
//
// How each rule reaches the agent:
//   alwaysApply: true          → attached to every turn ("always")
//   globs                      → attached when the turn mentions a matching file (the message, its
//                                @-mentions, the IDE's active file) or the agent reads or edits one
//                                during the turn (the tool result carries the rule) ("auto")
//   description only           → listed with its path; the agent reads it when it is relevant ("agent")
//   none of these              → only with an explicit @rule:<name> ("manual")
//
// Rule folders in subfolders (a monorepo's `packages/web/.cursor/rules`) apply to the files under that
// subfolder only: their globs are read relative to it, and an alwaysApply rule there attaches when the
// turn names, or the agent touches, any file under it. At most MAX_NESTED_ROOTS such folders, found
// within NESTED_DEPTH levels (dependency and build folders skipped), and the scan is cached briefly.
//
// Every attached rule is capped, and so is the total, so a large rules folder cannot flood the prompt.
// `.cursorrules` (Cursor's legacy single file) is still imported once by importer.js.

const fs = require('fs');
const path = require('path');

const RULE_DIRS = [
  { dir: path.join('.cursor', 'rules'), ext: /\.mdc$/i, source: 'cursor' },
  { dir: path.join('.akron', 'rules'), ext: /\.(md|mdc)$/i, source: 'akron' },
];
const MAX_RULE_FILES = 120;
const MAX_RULE_BYTES = 64 * 1024;
const PER_RULE_CHARS = 6000;
const TOTAL_CHARS = 16000;
const SMALL_TOTAL_CHARS = 5000;
const NESTED_DEPTH = 5;
const MAX_NESTED_ROOTS = 30;
const MAX_SCAN_DIRS = 4000;
const SCAN_TTL_MS = 15000;
const SKIP_SCAN = new Set(['node_modules', '.git', 'dist', 'build', 'release', 'out', '.next', '.nuxt', '.cache', 'coverage', 'venv', '.venv', '__pycache__', 'target', 'vendor', '.turbo', '.parcel-cache', 'Pods', 'DerivedData', '.gradle', 'bower_components']);

function readText(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_RULE_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch (_) { return null; }
}

function listRuleFiles(root, ext, base) {
  const out = [];
  const cc = require('./claudeconfig');
  // The rules folder itself may not be a link out of the project (`.cursor/rules -> ~/.ssh`), nor any file in it.
  base = base || path.dirname(root);
  try { if (!cc.projectFileAllowed(root, base)) return out; } catch (_) { return out; }
  const walk = (dir, depth) => {
    if (depth > 4 || out.length >= MAX_RULE_FILES) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      if (out.length >= MAX_RULE_FILES) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (ext.test(e.name)) {
        let ok = false;
        try { ok = fs.statSync(full).isFile() && cc.projectFileAllowed(full, base); } catch (_) {}
        if (ok) out.push(full);
      }
    }
  };
  walk(root, 0);
  return out;
}

function normGlobs(v) {
  const arr = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',') : []);
  return arr.map((g) => String(g || '').trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean).slice(0, 40);
}

const scanCache = new Map(); // cwd -> { at, subs }

/** Subfolders (relative, "/"-separated) that hold a `.cursor/rules` or `.akron/rules` folder of their own. */
function nestedRuleScopes(cwd) {
  const key = path.resolve(cwd);
  const hit = scanCache.get(key);
  if (hit && Date.now() - hit.at < SCAN_TTL_MS) return hit.subs;
  const subs = [];
  let visited = 0;
  const queue = [{ dir: key, rel: '', depth: 0 }];
  while (queue.length && subs.length < MAX_NESTED_ROOTS && visited < MAX_SCAN_DIRS) {
    const { dir, rel, depth } = queue.shift();
    visited++;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    if (rel && RULE_DIRS.some((spec) => { try { return fs.statSync(path.join(dir, spec.dir)).isDirectory(); } catch (_) { return false; } })) subs.push(rel);
    if (depth >= NESTED_DEPTH) continue;
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      // Real folders only (a symlink could lead out of the project or into a loop); hidden ones are skipped.
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_SCAN.has(e.name)) continue;
      queue.push({ dir: path.join(dir, e.name), rel: rel ? `${rel}/${e.name}` : e.name, depth: depth + 1 });
    }
  }
  if (scanCache.size > 50) scanCache.clear();
  scanCache.set(key, { at: Date.now(), subs });
  return subs;
}

/**
 * Every rule of the project: [{ name, rel, file, source, description, globs, alwaysApply, body, type, scope }].
 * `scope` is '' for the project's own rule folders, else the subfolder a nested rule folder belongs to.
 */
function discoverRules(cwd) {
  if (!cwd) return [];
  const { parseFrontmatter } = require('./claudeconfig');
  const rules = [];
  const names = new Set();
  const roots = [];
  for (const scope of ['', ...nestedRuleScopes(cwd)]) for (const spec of RULE_DIRS) roots.push({ spec, scope, root: path.join(cwd, scope, spec.dir) });
  for (const { spec, scope, root } of roots) {
    if (rules.length >= MAX_RULE_FILES) break;
    for (const file of listRuleFiles(root, spec.ext, cwd)) {
      if (rules.length >= MAX_RULE_FILES) break;
      const text = readText(file);
      if (text == null) continue;
      let data = {};
      let body = text;
      try { const fm = parseFrontmatter(text); data = fm.data || {}; body = fm.body; } catch (_) {}
      const relInDir = path.relative(root, file).replace(/\\/g, '/');
      let name = (scope ? scope + '/' : '') + relInDir.replace(/\.(mdc|md)$/i, '');
      if (names.has(name)) name = `${spec.source}/${name}`;
      names.add(name);
      const description = typeof data.description === 'string' ? data.description.trim() : '';
      const globs = normGlobs(data.globs);
      const alwaysApply = data.alwaysApply === true || String(data.alwaysApply).toLowerCase() === 'true';
      // A nested folder's alwaysApply rule applies to the files under that folder, so it acts like a glob rule.
      const type = alwaysApply ? (scope ? 'auto' : 'always') : globs.length ? 'auto' : description ? 'agent' : 'manual';
      rules.push({
        name,
        rel: path.relative(cwd, file).replace(/\\/g, '/'),
        file,
        source: spec.source,
        description,
        globs,
        alwaysApply: alwaysApply && !scope,
        anyFile: !!scope && alwaysApply,
        scope,
        body: String(body || '').trim(),
        type,
      });
    }
  }
  return rules;
}

let globCache = new Map();
function globRegexps(glob) {
  let res = globCache.get(glob);
  if (res) return res;
  const { globToRegExp, expandBraces } = require('./tools');
  try {
    res = expandBraces(String(glob).replace(/^\.?\//, '')).map((g) => ({ re: globToRegExp(g), base: !g.includes('/') }));
  } catch (_) { res = []; }
  if (globCache.size > 500) globCache = new Map();
  globCache.set(glob, res);
  return res;
}

/** Does `rel` (a path relative to the project) match any of the rule's globs? A glob without a slash matches the file name at any depth. */
function matchesGlobs(globs, rel) {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!p) return false;
  const base = p.split('/').pop();
  for (const g of globs || []) {
    for (const { re, base: baseOnly } of globRegexps(g)) {
      if (re.test(p) || (baseOnly && re.test(base))) return true;
    }
  }
  return false;
}

/** Does project-relative `rel` match this rule (its globs, read inside the rule's subfolder for a nested one)? */
function ruleMatches(rule, rel) {
  let p = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (rule.scope) {
    if (!p.startsWith(rule.scope + '/')) return false;
    p = p.slice(rule.scope.length + 1);
    if (!p) return false;
    if (rule.anyFile) return true;
  }
  return matchesGlobs(rule.globs, p);
}

/** Does a folder mention ("src/" or "packages/web/") touch this rule? */
function ruleMatchesFolder(rule, folderRel) {
  const f = String(folderRel || '').replace(/\/+$/, '');
  if (!f) return false;
  if (rule.scope) {
    // The folder is the rule's subfolder, inside it, or holds it.
    if (rule.scope === f || rule.scope.startsWith(f + '/')) return true;
    if (!f.startsWith(rule.scope + '/')) return false;
    return rule.anyFile || folderMatches(rule.globs, f.slice(rule.scope.length + 1));
  }
  return folderMatches(rule.globs, f);
}

const PATH_WORD_RE = /(?:^|[\s(`'"@])((?:\.{0,2}\/)?[A-Za-z0-9_@.-][A-Za-z0-9_@./-]*\.[A-Za-z0-9]{1,10})(?=$|[\s)`'",:;!?])/g;

/** Paths a message names: @-mentions, path-like words and the IDE's "Active file:" line, relative to `cwd`. */
function pathsFromText(text, cwd) {
  const s = String(text || '');
  const out = new Set();
  const add = (p) => {
    let v = String(p || '').trim().replace(/[.,;:]+$/, '');
    if (!v) return;
    if (cwd && path.isAbsolute(v)) {
      const r = path.relative(cwd, v);
      if (r.startsWith('..') || path.isAbsolute(r)) return;
      v = r;
    }
    out.add(v.replace(/\\/g, '/').replace(/^\.\//, ''));
  };
  let m;
  PATH_WORD_RE.lastIndex = 0;
  while ((m = PATH_WORD_RE.exec(s))) add(m[1]);
  const af = /Active file:\s*(\S+)/.exec(s);
  if (af) add(af[1]);
  try {
    for (const t of require('./mention-tokens').parseMentions(s)) if (t.kind === 'file' || t.kind === 'folder') add(t.value);
  } catch (_) {}
  return [...out].slice(0, 200);
}

/** A folder mention ("src/components/") matches a rule whose glob lives under it. */
function folderMatches(globs, folderRel) {
  const f = String(folderRel || '').replace(/\/+$/, '');
  if (!f) return false;
  return (globs || []).some((g) => String(g).replace(/^\.?\//, '').startsWith(f + '/')) || matchesGlobs(globs, f + '/x');
}

function clipRule(body, max) {
  const t = String(body || '');
  return t.length > max ? t.slice(0, max) + '\n…[rule cut at ' + max + ' characters]' : t;
}

function whyFiles(r) {
  if (r.anyFile) return `files under ${r.scope}/`;
  return 'files: ' + r.globs.map((g) => (r.scope ? `${r.scope}/${String(g).replace(/^\.?\//, '')}` : g)).join(', ');
}

function ruleBlock(rule, why, max = PER_RULE_CHARS) {
  const body = require('./mention-tokens').neutralizeBlockTags(clipRule(rule.body, max));
  return `<rule name="${rule.name}" file="${rule.rel}" applies="${why}">\n${body}\n</rule>`;
}

/**
 * The rules for the start of a turn.
 * `text` is the user's message (plus the IDE context); `explicit` are names from @rule: mentions.
 * Returns { block, attached: Set(name), rules } — `attached` feeds the mid-turn tracker so a rule is never sent twice.
 */
function rulesForTurn(cwd, { text = '', explicit = [], small = false, rules = null } = {}) {
  const all = Array.isArray(rules) ? rules : discoverRules(cwd);
  const attached = new Set();
  if (!all.length) return { block: '', attached, rules: all };
  const paths = pathsFromText(text, cwd);
  const want = new Set((explicit || []).map((n) => String(n).toLowerCase().replace(/\.(mdc|md)$/i, '')));
  const picks = [];
  for (const r of all) {
    const lname = r.name.toLowerCase();
    const named = want.has(lname) || want.has(lname.split('/').pop());
    if (named) picks.push({ r, why: 'mentioned with @rule' });
    else if (r.alwaysApply) picks.push({ r, why: 'always' });
    else if ((r.globs.length || r.anyFile) && paths.some((p) => (p.endsWith('/') ? ruleMatchesFolder(r, p) : ruleMatches(r, p)))) picks.push({ r, why: whyFiles(r) });
  }
  const cap = small ? SMALL_TOTAL_CHARS : TOTAL_CHARS;
  const parts = [];
  let used = 0;
  for (const { r, why } of picks) {
    const room = cap - used;
    if (room < 300) { parts.push(`(rule "${r.name}" left out: the rules cap of ${cap} characters is reached; read ${r.rel} if you need it)`); continue; }
    const b = ruleBlock(r, why, Math.min(PER_RULE_CHARS, room - 120));
    parts.push(b);
    used += b.length;
    attached.add(r.name);
  }
  // Glob rules are listed too (with or without a description): a CLI model runs its own tools, so the
  // mid-turn tracker cannot attach them when it opens a matching file; it reads them itself.
  const offer = all.filter((r) => !attached.has(r.name) && (r.type === 'agent' || r.type === 'auto'));
  if (offer.length) {
    parts.push('Other project rules (read the file with the Read tool when one applies to the task):\n'
      + offer.slice(0, 40).map((r) => `- ${r.name} (${r.rel}): ${require('./mention-tokens').neutralizeBlockTags((r.description || 'rules for matching files').replace(/\s+/g, ' ').slice(0, 200))}${r.globs.length || r.anyFile ? ` [${whyFiles(r)}]` : ''}`).join('\n'));
  }
  if (!parts.length) return { block: '', attached, rules: all };
  const dirs = [...new Set(all.map((r) => r.rel.split('/').slice(0, (r.scope ? r.scope.split('/').length : 0) + 2).join('/')))];
  return { block: `<project_rules>\nProject rules from ${dirs.slice(0, 6).join(', ')}${dirs.length > 6 ? ` and ${dirs.length - 6} more folders` : ''}. Follow the attached ones.\n${parts.join('\n')}\n</project_rules>`, attached, rules: all };
}

const TOOL_PATH_KEYS = ['file_path', 'path', 'filePath', 'notebook_path', 'target_file', 'file'];

/**
 * Mid-turn: when the agent reads or edits a file that matches a glob rule not yet attached, the tool
 * result carries the rule. One tracker per turn; each rule is attached at most once.
 */
function createRuleTracker(cwd, { rules = null, attached = null, small = false } = {}) {
  const all = Array.isArray(rules) ? rules : discoverRules(cwd);
  const globRules = all.filter((r) => (r.globs.length || r.anyFile) && !r.alwaysApply);
  const done = attached instanceof Set ? attached : new Set();
  let budget = small ? SMALL_TOTAL_CHARS : TOTAL_CHARS;
  return {
    get size() { return globRules.length; },
    /** Text to append to the tool result, or ''. */
    onTool(name, args) {
      if (!globRules.length || !args || typeof args !== 'object' || /^(bash|shell|run_command)$/i.test(String(name || ''))) return '';
      const rels = [];
      for (const k of TOOL_PATH_KEYS) {
        const v = args[k];
        if (typeof v !== 'string' || !v) continue;
        const abs = path.isAbsolute(v) ? v : path.join(cwd || '', v);
        const rel = path.relative(cwd || '', abs).replace(/\\/g, '/');
        if (rel && !rel.startsWith('..')) rels.push(rel);
      }
      if (Array.isArray(args.edits)) for (const e of args.edits) if (e && typeof e.file_path === 'string') rels.push(path.relative(cwd || '', path.resolve(cwd || '', e.file_path)).replace(/\\/g, '/'));
      if (!rels.length) return '';
      const hits = globRules.filter((r) => !done.has(r.name) && rels.some((p) => ruleMatches(r, p)));
      if (!hits.length) return '';
      const parts = [];
      for (const r of hits) {
        if (budget < 300) break;
        const b = ruleBlock(r, whyFiles(r), Math.min(PER_RULE_CHARS, budget - 120));
        budget -= b.length;
        done.add(r.name);
        parts.push(b);
      }
      return parts.length ? `\n\n<project_rules>\nThis file is covered by project rules; follow them:\n${parts.join('\n')}\n</project_rules>` : '';
    },
  };
}

/** For the @rule list in the composer. */
function listRules(cwd) {
  return discoverRules(cwd).map((r) => ({ name: r.name, rel: r.rel, description: r.description, globs: r.globs, type: r.type, scope: r.scope || '' }));
}

module.exports = { discoverRules, matchesGlobs, ruleMatches, nestedRuleScopes, pathsFromText, rulesForTurn, createRuleTracker, listRules, PER_RULE_CHARS, TOTAL_CHARS };
