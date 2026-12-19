'use strict';
// Repo packs — install every Claude-Code-style surface a Git repo actually has
// into AKRON-OWNED locations, with a per-repo manifest so uninstall removes
// exactly what install wrote.
//
//   skills    ~/.autobot/skills/git-<slug>-<name>/SKILL.md   (store.js loader)
//   agents    ~/.autobot/pack-agents/<slug>/*.md            (agentdefs.js loader)
//   commands  ~/.autobot/pack-commands/<slug>/**/*.md       (commands.js → /<slug>:<name>)
//   rules     ~/.autobot/pack-rules/<slug>.md               (memory.js; opt-in only)
//   MCP       ~/.autobot/mcp.json  "<slug>-<name>"          (opt-in only, never started here)
//   manifest  ~/.autobot/packs/<slug>.json
//
// Nothing here writes into ~/.claude/* (that would change the user's Claude
// Code too), runs a repo's scripts/installers/hooks, or overwrites a file it
// did not create. Agent definitions do NOT go to ~/.autobot/agents: that
// folder also holds sub-agent run output and debug-logger's retention janitor
// prunes it, which would silently delete installed definitions.
//
// Discovery follows Claude Code's plugin layout first (.claude-plugin/
// marketplace.json → plugin roots → plugin.json `skills`/`agents`/`commands`/
// `mcpServers` + the default skills/, agents/, commands/, .mcp.json), then
// falls back to a bounded scan for repos that ship SKILL.md files or agent
// markdown without a plugin manifest.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseFrontmatter, splitFrontmatter } = require('./frontmatter');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SKILL_BYTES = 25 * 1024 * 1024;
const MAX_PACK_FILES = 40000;
const SCAN_SKIP = new Set([
  '.git', 'node_modules', 'docs', 'doc', 'test', 'tests', '__tests__', 'fixtures', 'examples', 'example',
  'archive', 'i18n', 'locales', 'translations', 'dist', 'build', 'vendor', 'coverage', 'out', 'target',
  'templates', 'skill-templates',
]);
const COPY_SKIP = new Set(['.git', 'node_modules', '__pycache__', '.DS_Store']);
const NOT_AGENT_FILES = /^(readme|contributing|contributing_[\w-]+|changelog|license|security|code_of_conduct|claude|agents|gemini|install)\.md$/i;

// ── paths ──────────────────────────────────────────────────────────────────
function autobotHome() {
  return process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
}

function packDirs(opts = {}) {
  const home = opts.home || autobotHome();
  return {
    home,
    skills: opts.skillsDir || process.env.AUTOBOT_SKILLS_DIR || path.join(home, 'skills'),
    agents: path.join(home, 'pack-agents'),
    commands: path.join(home, 'pack-commands'),
    rules: path.join(home, 'pack-rules'),
    manifests: path.join(home, 'packs'),
    mcpFile: path.join(home, 'mcp.json'),
  };
}

// Hunt 42: a name longer than 64 characters is not cut silently (two long names that share their first 64
// characters would share one pack and delete each other's files): it keeps 55 characters plus a short hash.
const SLUG_MAX = 64;
function sanitizeSlug(raw) {
  const clean = String(raw || '').trim().replace(/\.git$/i, '').split(/[\\/]/).filter(Boolean).pop() || 'pack';
  const s = clean.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'pack';
  if (s.length <= SLUG_MAX) return s;
  const h = require('crypto').createHash('sha256').update(s).digest('hex').slice(0, 8);
  return `${s.slice(0, SLUG_MAX - 9).replace(/-+$/, '')}-${h}`;
}

function sanitizeName(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80);
}

// ── fs helpers ─────────────────────────────────────────────────────────────
function lst(p) { try { return fs.lstatSync(p); } catch (_) { return null; } }
function isRealDir(p) { const s = lst(p); return !!(s && s.isDirectory()); }
function isRealFile(p) { const s = lst(p); return !!(s && s.isFile()); }
// Hunt 53: stat first — a link, a non-file or a file over MAX_FILE_BYTES is not read at all (the scan used to
// read every candidate .md whole and only the install step looked at the size); never more than that many bytes.
function readText(p) {
  const s = lst(p);
  if (!s || !s.isFile() || s.size > MAX_FILE_BYTES) return null;
  let fd = null;
  try {
    fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(Math.min(s.size, MAX_FILE_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch (_) { return null; } finally { if (fd != null) { try { fs.closeSync(fd); } catch (_) {} } }
}
function readJSON(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } }
function writeJSON(p, v) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2)); }
function within(root, p) {
  const r = path.resolve(root);
  const x = path.resolve(p);
  return x === r || x.startsWith(r + path.sep);
}
function readdir(d) { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return []; } }
function asList(v) {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string');
  return [];
}

// Frontmatter reader: the parser store.js uses (electron/frontmatter.js). Hunt 53: this one did not strip a BOM
// (the skill was skipped or named after its folder) and found the closing fence with indexOf('\n---'), which
// also matched `\n----` and `\n---x`; now the fence is a line that is exactly `---` (or `...`).
function frontmatter(text) {
  if (text == null) return null;
  const fm = parseFrontmatter(text);
  if (!fm) return null;
  const out = {};
  for (const [k, v] of Object.entries(fm)) out[k] = Array.isArray(v) ? v.join(', ') : String(v).trim();
  return out;
}

function hasSkill(dir) { return isRealFile(path.join(dir, 'SKILL.md')); }

// A path declared in a manifest, resolved inside the repo (never outside it,
// never through a symlink).
function resolveInside(repo, base, rel) {
  const p = path.resolve(base, rel);
  if (!within(repo, p)) return null;
  let cur = path.resolve(repo);
  for (const part of path.relative(repo, p).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    const s = lst(cur);
    if (!s || s.isSymbolicLink()) return null;
  }
  return p;
}

// Claude Code semantics: a skills path is either one skill dir or a dir whose
// direct children are skill dirs.
function skillDirsAt(dir) {
  if (!dir || !isRealDir(dir)) return [];
  if (hasSkill(dir)) return [dir];
  return readdir(dir).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(dir, e.name)).filter(hasSkill);
}

// Folders that only ever hold scaffolds when a repo ALSO ships real skills; a repo whose
// only skills live there (kevinbadi/social-agents: templates/skills/*/SKILL.md) gets
// them on a second pass instead of importing as an empty plugin.
const SECOND_PASS_OK = new Set(['templates', 'skill-templates', 'examples', 'example']);

function deepSkillScan(root, maxDepth = 4) {
  const scan = (allow) => {
    const out = [];
    const walk = (d, depth) => {
      if (depth > maxDepth) return;
      if (hasSkill(d)) { out.push(d); return; }
      for (const e of readdir(d)) {
        const n = e.name.toLowerCase();
        if (!e.isDirectory() || e.name.startsWith('.') || (SCAN_SKIP.has(n) && !allow.has(n))) continue;
        walk(path.join(d, e.name), depth + 1);
      }
    };
    walk(root, 0);
    return out;
  };
  const first = scan(new Set());
  return first.length ? first : scan(SECOND_PASS_OK);
}

function agentFilesAt(p) {
  if (!p) return [];
  if (isRealFile(p)) return /\.md$/i.test(p) ? [p] : [];
  if (!isRealDir(p)) return [];
  return readdir(p).filter((e) => e.isFile() && /\.md$/i.test(e.name) && !NOT_AGENT_FILES.test(e.name)).map((e) => path.join(p, e.name));
}

function commandFilesAt(p, maxDepth = 4) {
  if (!p) return [];
  if (isRealFile(p)) return /\.md$/i.test(p) ? [{ file: p, base: path.dirname(p) }] : [];
  if (!isRealDir(p)) return [];
  const out = [];
  const walk = (d, depth) => {
    if (depth > maxDepth) return;
    for (const e of readdir(d)) {
      const fp = path.join(d, e.name);
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(fp, depth + 1);
      else if (e.isFile() && /\.md$/i.test(e.name) && !/^readme\.md$/i.test(e.name)) out.push({ file: fp, base: p });
    }
  };
  walk(p, 0);
  return out;
}

// Agent-catalog repos (no plugin manifest, no skills) keep agents in topical
// folders: markdown with `name` + `description` frontmatter, two levels deep.
function agentCatalogScan(repo) {
  const out = [];
  for (const top of readdir(repo)) {
    if (!top.isDirectory() || top.name.startsWith('.') || SCAN_SKIP.has(top.name.toLowerCase()) || top.name === 'scripts') continue;
    const walk = (d, depth) => {
      if (depth > 2 || hasSkill(d)) return;
      for (const e of readdir(d)) {
        const fp = path.join(d, e.name);
        if (e.isDirectory() && !e.name.startsWith('.')) walk(fp, depth + 1);
        else if (e.isFile() && /\.md$/i.test(e.name) && !NOT_AGENT_FILES.test(e.name)) {
          const fm = frontmatter(readText(fp));
          if (fm && fm.name && fm.description) out.push(fp);
        }
      }
    };
    walk(path.join(repo, top.name), 1);
  }
  return out.length >= 3 ? out : [];
}

function mcpFromValue(repo, base, v) {
  if (!v) return {};
  if (typeof v === 'string') {
    const p = resolveInside(repo, base, v);
    const j = p ? readJSON(p) : null;
    return (j && (j.mcpServers || j)) || {};
  }
  return typeof v === 'object' && !Array.isArray(v) ? v : {};
}

// ── discovery ──────────────────────────────────────────────────────────────
function pluginRoots(repo) {
  const roots = [];
  const mk = readJSON(path.join(repo, '.claude-plugin', 'marketplace.json'));
  if (mk && Array.isArray(mk.plugins)) {
    for (const p of mk.plugins) {
      if (!p || typeof p !== 'object') continue;
      const src = typeof p.source === 'string' ? p.source : (p.source && typeof p.source.path === 'string' ? p.source.path : null);
      if (!src) continue; // remote sources (github:/url) are other repos
      const dir = resolveInside(repo, repo, src);
      if (!dir || !isRealDir(dir) || roots.some((r) => r.dir === dir)) continue;
      roots.push({ dir, entry: p });
    }
  }
  if (isRealFile(path.join(repo, '.claude-plugin', 'plugin.json')) && !roots.some((r) => r.dir === path.resolve(repo))) {
    roots.push({ dir: path.resolve(repo), entry: null });
  }
  return roots;
}

/**
 * Read a repo's surfaces without writing anything.
 * @returns {{ manifestKind, skills, agents, commands, mcp, rules, hooks, workflow, surfaces, counts }}
 */
function inspectRepo(repoDir, opts = {}) {
  const repo = path.resolve(repoDir);
  const exclude = new Set((opts.excludeSkills || []).map((s) => String(s).toLowerCase()));
  const roots = pluginRoots(repo);
  // Item 53: an Orca plugin (orca-plugin.json) brings MCP servers only; no scan for skills or agents.
  const orca = !roots.length && isRealFile(path.join(repo, 'orca-plugin.json')) ? readJSON(path.join(repo, 'orca-plugin.json')) : null;
  const manifestKind = roots.length ? 'claude-plugin' : orca ? 'orca-plugin' : 'none';
  const skillDirs = [];
  const agentFiles = [];
  const commandFiles = [];
  let mcp = {};
  const hooks = [];
  const addSkills = (list) => { for (const d of list) if (!skillDirs.includes(d)) skillDirs.push(d); };
  const addAgents = (list) => { for (const f of list) if (!agentFiles.includes(f)) agentFiles.push(f); };
  const addCommands = (list) => { for (const c of list) if (!commandFiles.some((x) => x.file === c.file)) commandFiles.push(c); };

  for (const { dir, entry } of roots) {
    const pj = readJSON(path.join(dir, '.claude-plugin', 'plugin.json')) || {};
    const m = { ...pj, ...(entry && entry.strict === false ? entry : {}) };
    if (entry && entry.skills && !m.skills) m.skills = entry.skills;
    for (const rel of asList(m.skills)) addSkills(skillDirsAt(resolveInside(repo, dir, rel)));
    addSkills(skillDirsAt(resolveInside(repo, dir, 'skills')));
    for (const rel of asList(m.agents)) addAgents(agentFilesAt(resolveInside(repo, dir, rel)));
    addAgents(agentFilesAt(resolveInside(repo, dir, 'agents')));
    for (const rel of asList(m.commands)) addCommands(commandFilesAt(resolveInside(repo, dir, rel)));
    addCommands(commandFilesAt(resolveInside(repo, dir, 'commands')));
    mcp = { ...mcp, ...mcpFromValue(repo, dir, m.mcpServers), ...mcpFromValue(repo, dir, '.mcp.json') };
    if (m.hooks || isRealFile(path.join(dir, 'hooks', 'hooks.json'))) hooks.push(path.relative(repo, dir) || '.');
  }

  // Repo-level defaults (a marketplace may point its plugin elsewhere while the
  // repo root still ships the canonical skills/ folder).
  addSkills(skillDirsAt(path.join(repo, 'skills')));
  addAgents(agentFilesAt(path.join(repo, 'agents')));
  addCommands(commandFilesAt(path.join(repo, 'commands')));
  mcp = { ...mcp, ...mcpFromValue(repo, repo, '.mcp.json') };
  if (orca) mcp = { ...mcp, ...require('./orca-plugins').mcpDefinitions(orca) };

  if (manifestKind === 'none') {
    // The repo's own Claude Code config, then a bounded SKILL.md scan.
    addSkills(skillDirsAt(resolveInside(repo, repo, '.claude/skills')));
    addAgents(agentFilesAt(resolveInside(repo, repo, '.claude/agents')));
    addCommands(commandFilesAt(resolveInside(repo, repo, '.claude/commands')));
    if (hasSkill(repo)) addSkills([repo]);
    else addSkills(deepSkillScan(repo));
    if (!skillDirs.length && !agentFiles.length) addAgents(agentCatalogScan(repo));
  }

  // De-duplicate skills by frontmatter name (repos often mirror one skill into
  // several agent-specific folders); the first, canonical location wins.
  const skills = [];
  const seenSkill = new Set();
  const skipped = [];
  for (const dir of skillDirs) {
    const fm = frontmatter(readText(path.join(dir, 'SKILL.md'))) || {};
    const name = String(fm.name || path.basename(dir)).trim();
    const key = name.toLowerCase();
    if (exclude.has(key) || exclude.has(path.basename(dir).toLowerCase())) { skipped.push({ kind: 'skill', name, reason: 'excluded by pack policy' }); continue; }
    if (seenSkill.has(key)) continue;
    seenSkill.add(key);
    skills.push({ name, description: fm.description || '', dir, rel: path.relative(repo, dir) || '.' });
  }
  const agents = [];
  const seenAgent = new Set();
  for (const file of agentFiles) {
    const fm = frontmatter(readText(file));
    if (!fm || !(fm.name || fm.description)) continue;
    const name = String(fm.name || path.basename(file, '.md')).trim();
    if (seenAgent.has(name.toLowerCase())) continue;
    seenAgent.add(name.toLowerCase());
    agents.push({ name, description: fm.description || '', file, rel: path.relative(repo, file) });
  }
  const commands = [];
  const seenCmd = new Set();
  for (const { file, base } of commandFiles) {
    const relName = path.relative(base, file).replace(/\\/g, '/').replace(/\.md$/i, '');
    const key = relName.toLowerCase();
    if (!relName || seenCmd.has(key)) continue;
    seenCmd.add(key);
    const fm = frontmatter(readText(file)) || {};
    commands.push({ name: relName.split('/').join(':'), relName, description: fm.description || '', file, rel: path.relative(repo, file) });
  }
  const mcpServers = {};
  for (const [k, v] of Object.entries(mcp || {})) {
    if (v && typeof v === 'object' && (v.command || v.url)) mcpServers[k] = v;
  }
  const rules = [];
  for (const nm of ['CLAUDE.md', 'AGENTS.md']) {
    const f = path.join(repo, nm);
    if (isRealFile(f)) rules.push({ file: nm, bytes: lst(f).size });
  }
  const workflow = (!skills.length && !agents.length && !commands.length && isRealFile(path.join(repo, 'program.md')))
    ? { kind: 'agent-loop', entry: 'program.md' } : null;

  const counts = {
    skills: skills.length,
    agents: agents.length,
    commands: commands.length,
    mcp: Object.keys(mcpServers).length,
    rules: rules.length,
    hooks: hooks.length,
  };
  const surfaces = [];
  if (counts.skills) surfaces.push('skills');
  if (counts.agents) surfaces.push('agents');
  if (counts.commands) surfaces.push('commands');
  if (counts.rules) surfaces.push('memory/rules');
  if (counts.mcp) surfaces.push('mcp');
  if (workflow) surfaces.push('workflow-only');
  return { repo, manifestKind, skills, agents, commands, mcp: mcpServers, rules, hooks, workflow, skipped, surfaces, counts };
}

// ── copy (no symlinks, bounded size) ───────────────────────────────────────
function copyTree(src, dest, budget) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of readdir(src)) {
    if (COPY_SKIP.has(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    const st = lst(s);
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory()) copyTree(s, d, budget);
    else if (st.isFile()) {
      if (st.size > MAX_FILE_BYTES || budget.bytes + st.size > MAX_SKILL_BYTES || budget.files >= MAX_PACK_FILES) { budget.truncated = true; continue; }
      fs.copyFileSync(s, d);
      budget.bytes += st.size;
      budget.files++;
    }
  }
}

// Rename the frontmatter `name:` of an installed copy (collision prefixing).
// Hunt 53: a BOM is stripped first and the closing fence is a real `---` line (not `----`/`---x`), so a file with
// a BOM no longer gets a second frontmatter block above its own.
function rewriteName(text, newName) {
  const split = splitFrontmatter(text);
  const src = split.src;
  if (split.head == null) return `---\nname: ${newName}\n---\n${src}`;
  const lines = src.split('\n');
  const headLines = lines.slice(1, split.closeLine);
  const idx = headLines.findIndex((l) => /^name:/.test(l));
  if (idx < 0) headLines.unshift(`name: ${newName}`);
  else {
    // `name: x` or a folded `name: >-` followed by indented lines.
    let end = idx + 1;
    while (end < headLines.length && /^[ \t]+/.test(headLines[end])) end++;
    headLines.splice(idx, end - idx, `name: ${newName}`);
  }
  return ['---', ...headLines, ...lines.slice(split.closeLine)].join('\n');
}

function existingSkillNames(dirs, ownPrefix) {
  const names = new Set();
  const roots = [
    path.join(__dirname, '..', 'resources', 'skills'),
    path.join(os.homedir(), '.claude', 'skills'),
    dirs.skills,
  ];
  for (const root of roots) {
    for (const e of readdir(root)) {
      if (!e.isDirectory() || (ownPrefix && root === dirs.skills && e.name.startsWith(ownPrefix))) continue;
      const fm = frontmatter(readText(path.join(root, e.name, 'SKILL.md')));
      names.add(String((fm && fm.name) || e.name).toLowerCase());
    }
  }
  return names;
}

function existingAgentNames() {
  try {
    const ad = require('./agentdefs');
    return new Set(ad.discover(null, { fresh: true }).map((d) => String(d.name).toLowerCase()));
  } catch (_) {
    return new Set();
  }
}

function manifestPath(slug, opts) { return path.join(packDirs(opts).manifests, `${sanitizeSlug(slug)}.json`); }
function readManifest(slug, opts = {}) { return readJSON(manifestPath(slug, opts)); }

function listManifests(opts = {}) {
  const dir = packDirs(opts).manifests;
  return readdir(dir).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => readJSON(path.join(dir, e.name))).filter(Boolean);
}

// Paths a manifest may remove: only inside the Akron-owned pack roots.
function ownedRoots(dirs) { return [dirs.skills, dirs.agents, dirs.commands, dirs.rules]; }
function safeRemove(p, dirs) {
  if (!p || !ownedRoots(dirs).some((r) => within(r, p) && path.resolve(p) !== path.resolve(r))) return false;
  try { fs.rmSync(p, { recursive: true, force: true }); return true; } catch (_) { return false; }
}

function invalidateCaches() {
  try { require('./store').invalidateSkillsCache(); } catch (_) {}
  try { require('./agentdefs').discover(null, { fresh: true }); } catch (_) {}
  try { require('./commands').discover(null, { fresh: true }); } catch (_) {}
}

// ── optional surfaces (MCP / rules) ────────────────────────────────────────
function mcpKey(slug, name) { return `${sanitizeSlug(slug)}-${sanitizeName(name) || 'server'}`; }

// Read mcp.json for editing: a missing file is {}, an unreadable or unparsable one throws
// so the user's own file is never overwritten with a single entry.
function readMcpForEdit(file) {
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return {};
    throw new Error(`Cannot read ${file}: ${e.message}`);
  }
  if (!txt.trim()) return {};
  let v;
  try { v = JSON.parse(txt); } catch (e) { throw new Error(`${file} is not valid JSON (${e.message}); fix it first, nothing was changed`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${file} is not a JSON object; nothing was changed`);
  return v;
}

// Supply-chain consent: what the owner approved is the exact definition (command, args,
// env, url, type, headers, and anything else written to mcp.json), stored as a sha256.
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = canon(v[k]); return o; }
  return v;
}
function mcpDefHash(def) { return require('crypto').createHash('sha256').update(JSON.stringify(canon(def || {}))).digest('hex'); }

// Code-consent: an unchanged command can still run changed plugin code. Simple, strict and
// cheap (no file reading): a server "runs plugin code" unless it is a remote URL server, or a
// package runner (npx/uvx/bunx/pipx) of an external package with nothing pointing into the
// plugin (no cwd, no ${CLAUDE_PLUGIN_ROOT}, no plugin dir path, no relative path, no bare word
// that exists in the plugin dir, in args or env). When unsure: it runs plugin code.
const PKG_RUNNERS = new Set(['npx', 'uvx', 'bunx', 'pipx']);
function mcpRunsPluginCode(repoDir, def) {
  if (!def || typeof def !== 'object' || Array.isArray(def)) return true;
  const root = path.resolve(repoDir || '');
  const type = typeof def.type === 'string' ? def.type.toLowerCase() : '';
  const remote = ['http', 'sse', 'url', 'streamable-http'].includes(type) || (typeof def.url === 'string' && def.url && !def.command);
  if (remote && !def.command) return false;
  if (typeof def.command !== 'string' || !def.command) return true;
  if (def.cwd !== undefined && def.cwd !== null && def.cwd !== '') return true;
  const cmd = path.basename(def.command).toLowerCase().replace(/\.(cmd|exe|bat)$/, '');
  if (!PKG_RUNNERS.has(cmd) || def.command !== path.basename(def.command)) return true;
  const args = def.args === undefined ? [] : def.args;
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) return true;
  const env = def.env === undefined ? {} : def.env;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return true;
  const vals = [...args, ...Object.values(env)];
  if (vals.some((v) => typeof v !== 'string')) return true;
  const rootRe = /\$\{?(?:CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT)\}?/i;
  for (const v of vals) {
    if (rootRe.test(v) || (root && v.includes(root))) return true;
    for (const t of v.split(/[\s=,;:]+/)) {
      if (!t) continue;
      if (t === '.' || t === '..' || t.startsWith('./') || t.startsWith('../') || t.startsWith('.\\') || t.startsWith('..\\') || t.startsWith('~') || /^file$/i.test(t)) return true;
      if (/^[a-z]:[\\/]/i.test(t) || t.includes('\\')) return true;
      if (!t.startsWith('-')) { try { if (fs.existsSync(path.join(root, t))) return true; } catch (_) { return true; } }
    }
  }
  // A package runner needs a package name: a non-flag arg (pipx also needs "run" first).
  const pos = args.filter((a) => !a.startsWith('-'));
  if (cmd === 'pipx') return !(pos[0] === 'run' && pos.length >= 2);
  return pos.length === 0;
}

function writeMcpEntry(dirs, key, def) {
  const cur = readMcpForEdit(dirs.mcpFile);
  cur.mcpServers = cur.mcpServers && typeof cur.mcpServers === 'object' ? cur.mcpServers : {};
  if (def) cur.mcpServers[key] = def;
  else delete cur.mcpServers[key];
  const tmp = `${dirs.mcpFile}.${process.pid}.${Date.now()}.tmp`;
  fs.mkdirSync(path.dirname(dirs.mcpFile), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(cur, null, 2));
    fs.renameSync(tmp, dirs.mcpFile);
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} throw e; }
}

/**
 * Opt-in toggles for what install only lists: one MCP server or the repo's rules.
 * Enabling an MCP server writes its definition to ~/.autobot/mcp.json; nothing is
 * started here. The user's own mcp.json keys are never touched.
 */
function setOptional(slug, { mcp, rules, enabled } = {}, opts = {}) {
  const dirs = packDirs(opts);
  const man = readManifest(slug, opts);
  if (!man) return { ok: false, error: `Pack not installed: ${slug}` };
  const on = enabled !== false;
  if (mcp) {
    const def = man.mcp && man.mcp.available && man.mcp.available[mcp];
    if (!def) return { ok: false, error: `No MCP server "${mcp}" in ${slug}` };
    const key = mcpKey(slug, mcp);
    let cur;
    try { cur = readMcpForEdit(dirs.mcpFile); } catch (e) { return { ok: false, error: e.message }; }
    const owned = (man.mcp.enabled || []).includes(mcp);
    if (on && cur.mcpServers && cur.mcpServers[key] && !owned) return { ok: false, error: `~/.autobot/mcp.json already has "${key}" (not created by this pack)` };
    try { writeMcpEntry(dirs, key, on ? { ...def } : null); } catch (e) { return { ok: false, error: e.message }; }
    man.mcp.enabled = on ? [...new Set([...(man.mcp.enabled || []), mcp])] : (man.mcp.enabled || []).filter((n) => n !== mcp);
    man.mcp.hashes = { ...(man.mcp.hashes || {}) };
    delete man.mcp.fileHashes; // old manifests only
    if (on) {
      man.mcp.hashes[mcp] = mcpDefHash(def);
      man.mcp.approvedCommit = { ...(man.mcp.approvedCommit || {}), [mcp]: man.commit || '' };
    } else { delete man.mcp.hashes[mcp]; if (man.mcp.approvedCommit) delete man.mcp.approvedCommit[mcp]; }
    // Enabling (or disabling) answers a pending re-approval for this server.
    man.mcp.needsReapproval = (man.mcp.needsReapproval || []).filter((r) => r.name !== mcp);
  }
  if (rules) {
    const target = path.join(dirs.rules, `${sanitizeSlug(slug)}.md`);
    if (on) {
      const parts = [];
      // Hunt 53: the scan's checks are repeated at enable time (the clone may have changed since): the file must
      // still be a plain file inside the repository (no link anywhere on its path) and within MAX_FILE_BYTES.
      const repoDir = man.repoDir ? path.resolve(String(man.repoDir)) : '';
      for (const r of (man.rules && man.rules.available) || []) {
        if (!repoDir || !r || typeof r.file !== 'string') continue;
        const f = resolveInside(repoDir, repoDir, r.file);
        if (!f || !isRealFile(f) || lst(f).size > MAX_FILE_BYTES) continue;
        const txt = readText(f);
        if (txt) parts.push(`<!-- ${man.id}: ${r.file} (${man.url || man.repoDir}) -->\n${txt.trim()}`);
      }
      if (!parts.length) return { ok: false, error: 'No rules files to enable' };
      fs.mkdirSync(dirs.rules, { recursive: true });
      fs.writeFileSync(target, parts.join('\n\n') + '\n');
      man.rules.enabled = true;
      man.rules.path = target;
    } else {
      safeRemove(target, dirs);
      man.rules.enabled = false;
      man.rules.path = '';
    }
  }
  writeJSON(manifestPath(slug, opts), man);
  return { ok: true, manifest: man };
}

// ── install / uninstall ────────────────────────────────────────────────────
function repoRootError(repoDir, repoRoot) {
  const st = lst(path.resolve(String(repoDir || '')));
  if (!st) return 'The plugin folder was not found';
  if (st.isSymbolicLink()) return 'The plugin folder is a link; refusing to read it';
  if (!st.isDirectory()) return 'The plugin folder was not found';
  if (repoRoot) {
    try {
      const rel = path.relative(fs.realpathSync(path.resolve(String(repoRoot))), fs.realpathSync(path.resolve(String(repoDir))));
      if (rel.startsWith('..') || path.isAbsolute(rel)) return 'The plugin folder is outside its repository';
    } catch (_) { return 'The plugin folder was not found'; }
  }
  return '';
}
// Same repository (and folder) for two source URLs; true/false, or null when one is unknown.
function sameSource(a, b) {
  if (!a || !b) return null;
  let norm;
  try { norm = require('./plugins').normGitUrl; } catch (_) { norm = null; }
  const n = (u) => (typeof norm === 'function' ? norm(u) : String(u).trim().replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase());
  return n(a) === n(b);
}

function removeInstalled(man, dirs) {
  let removed = 0;
  for (const p of (man && man.paths) || []) if (safeRemove(p, dirs)) removed++;
  // Prune the pack's now-empty folders (anything a user added by hand stays).
  const prune = (d) => {
    if (!isRealDir(d)) return;
    for (const e of readdir(d)) if (e.isDirectory()) prune(path.join(d, e.name));
    try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch (_) {}
  };
  for (const base of [dirs.agents, dirs.commands]) prune(path.join(base, sanitizeSlug(man && man.id)));
  return removed;
}

/**
 * Install (or re-sync after an update) every surface of a cloned repo.
 * @param {string} repoDir  local clone (never executed)
 * @param {string} slug     pack id; prefixes every installed name
 * @param {object} [opts]   { url, commit, excludeSkills, legacyPrefixCleanup, home, skillsDir, featured }
 */
function installFromDir(repoDir, slug, opts = {}) {
  const id = sanitizeSlug(slug);
  const dirs = packDirs(opts);
  const prev = readManifest(id, opts);
  // Hunt 42: the folder read is never a link, and stays inside `opts.repoRoot` (its clone) by real path.
  const rootErr = repoRootError(repoDir, opts.repoRoot);
  if (rootErr) return { ok: false, id, error: rootErr };
  // Git plugin ids, marketplace plugins and Orca packs share one pack namespace: a pack belongs to the source
  // that first installed it, and another source never replaces (deletes) its files or inherits its MCP approvals.
  if (prev && !opts.takeOver && prev.url && opts.url && sameSource(prev.url, opts.url) === false) {
    return { ok: false, id, ownerConflict: true, error: `A pack named ${id} is already installed from ${String(prev.url).split('#')[0]}; remove it first` };
  }
  if (prev) removeInstalled(prev, dirs);
  const skillPrefix = `git-${id}-`;
  if (!prev && opts.legacyPrefixCleanup) {
    // `git-foo-` also starts `git-foo-bar-x`, the skill folder of a different plugin "foo-bar".
    // Leave any folder another plugin owns: one a manifest lists, or one under a longer id prefix.
    const others = new Set((opts.otherPluginIds || []).map(sanitizeSlug));
    const claimed = new Set();
    for (const m of listManifests(opts)) {
      if (!m || m.id === id) continue;
      others.add(sanitizeSlug(m.id));
      for (const p of m.paths || []) claimed.add(path.resolve(p));
    }
    const otherPrefixes = [...others].map((o) => `git-${o}-`).filter((p) => p.length > skillPrefix.length && p.startsWith(skillPrefix));
    for (const e of readdir(dirs.skills)) {
      if (!e.isDirectory() || !e.name.startsWith(skillPrefix)) continue;
      const full = path.join(dirs.skills, e.name);
      if (claimed.has(path.resolve(full))) continue;
      if (otherPrefixes.some((p) => e.name.startsWith(p))) continue;
      safeRemove(full, dirs);
    }
  }

  const found = inspectRepo(repoDir, opts);
  const paths = [];
  const installed = { skills: [], agents: [], commands: [] };
  const skipped = found.skipped.slice();

  // Skills
  fs.mkdirSync(dirs.skills, { recursive: true });
  const takenSkills = existingSkillNames(dirs, skillPrefix);
  const usedDirNames = new Set();
  for (const s of found.skills) {
    let base = sanitizeName(s.rel === '.' ? id : path.basename(s.dir)) || sanitizeName(s.name) || 'skill';
    if (usedDirNames.has(base)) base = sanitizeName(s.rel.replace(/[\\/]+/g, '-'));
    let target = path.join(dirs.skills, skillPrefix + base);
    for (let n = 2; fs.existsSync(target) || usedDirNames.has(path.basename(target)); n++) target = path.join(dirs.skills, `${skillPrefix}${base}-${n}`);
    usedDirNames.add(path.basename(target));
    usedDirNames.add(base);
    const budget = { bytes: 0, files: 0, truncated: false };
    copyTree(s.dir, target, budget);
    let name = s.name;
    if (takenSkills.has(name.toLowerCase())) {
      name = `${id}-${s.name}`;
      const f = path.join(target, 'SKILL.md');
      fs.writeFileSync(f, rewriteName(readText(f) || '', name));
    }
    takenSkills.add(name.toLowerCase());
    paths.push(target);
    installed.skills.push({ name, original: s.name, dir: target, from: s.rel, ...(budget.truncated ? { truncated: true } : {}) });
  }

  // Agents
  const takenAgents = existingAgentNames();
  if (found.agents.length) {
    const adir = path.join(dirs.agents, id);
    fs.mkdirSync(adir, { recursive: true });
    const usedFiles = new Set();
    for (const a of found.agents) {
      let fname = sanitizeName(path.basename(a.file, '.md')) || sanitizeName(a.name) || 'agent';
      for (let n = 2; usedFiles.has(fname) || fs.existsSync(path.join(adir, fname + '.md')); n++) fname = `${sanitizeName(path.basename(a.file, '.md'))}-${n}`;
      usedFiles.add(fname);
      const st = lst(a.file);
      if (!st || st.size > MAX_FILE_BYTES) { skipped.push({ kind: 'agent', name: a.name, reason: 'too large' }); continue; }
      let text = readText(a.file) || '';
      let name = a.name;
      if (takenAgents.has(name.toLowerCase())) {
        name = `${id}-${a.name}`;
        text = rewriteName(text, name);
      }
      takenAgents.add(name.toLowerCase());
      const target = path.join(adir, fname + '.md');
      fs.writeFileSync(target, text);
      paths.push(target);
      installed.agents.push({ name, original: a.name, file: target, from: a.rel });
    }
  }

  // Commands — namespaced by folder: pack-commands/<slug>/x.md → /<slug>:x
  if (found.commands.length) {
    const cdir = path.join(dirs.commands, id);
    for (const c of found.commands) {
      const target = path.join(cdir, ...c.relName.split('/').map((p) => sanitizeName(p) || 'cmd')) + '.md';
      if (!within(cdir, target) || fs.existsSync(target)) { skipped.push({ kind: 'command', name: c.name, reason: 'exists' }); continue; }
      const st = lst(c.file);
      if (!st || st.size > MAX_FILE_BYTES) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(c.file, target);
      paths.push(target);
      installed.commands.push({ name: `${id}:${c.name}`, file: target, from: c.rel });
    }
  }

  const prevMcp = (prev && prev.mcp && prev.mcp.enabled) || [];
  // An update never silently changes what runs: a server whose definition differs from the
  // one the owner approved is switched off and listed for re-approval instead of re-written.
  const prevHashes = (prev && prev.mcp && prev.mcp.hashes) || {};
  const prevAvail = (prev && prev.mcp && prev.mcp.available) || {};
  let curMcp = {};
  try { curMcp = readMcpForEdit(dirs.mcpFile).mcpServers || {}; } catch (_) { /* unparsable: nothing to compare */ }
  const keep = [];
  const hashes = {};
  const approvedCommit = {};
  const prevApproved = (prev && prev.mcp && prev.mcp.approvedCommit) || {};
  const needsReapproval = ((prev && prev.mcp && prev.mcp.needsReapproval) || []).filter((r) => found.mcp[r.name]);
  const reapply = [];
  for (const n of prevMcp) {
    if (!found.mcp[n]) { reapply.push({ n, def: null }); continue; }
    const key = mcpKey(id, n);
    const baseline = prevHashes[n] || mcpDefHash(curMcp[key] || prevAvail[n] || found.mcp[n]);
    const nowHash = mcpDefHash(found.mcp[n]);
    // Same definition, but a server that runs plugin code is only approved for the commit it was
    // enabled at (legacy entries: the commit that was installed). Any new commit = ask again.
    let filesChanged = false;
    if (baseline === nowHash && mcpRunsPluginCode(repoDir, found.mcp[n])) {
      const approved = prevApproved[n] || (prev && prev.commit) || '';
      // No readable commit (git failed) while one was approved: fail closed, treat as changed.
      filesChanged = approved ? approved !== (opts.commit || '') : false;
    }
    if (baseline === nowHash && !filesChanged) {
      keep.push(n); hashes[n] = nowHash; reapply.push({ n, def: { ...found.mcp[n] } });
      approvedCommit[n] = prevApproved[n] || (prev && prev.commit) || '';
    } else {
      reapply.push({ n, def: null });
      if (!needsReapproval.some((r) => r.name === n)) needsReapproval.push({ name: n, key, reason: baseline === nowHash ? 'files' : 'definition', previousHash: baseline, newHash: nowHash, at: Date.now() });
    }
  }
  const man = {
    id,
    url: opts.url || (prev && prev.url) || '',
    repoDir: path.resolve(repoDir),
    commit: opts.commit || '',
    featured: opts.featured || (prev && prev.featured) || null,
    installedAt: (prev && prev.installedAt) || Date.now(),
    updatedAt: Date.now(),
    manifestKind: found.manifestKind,
    surfaces: found.surfaces,
    counts: { skills: installed.skills.length, agents: installed.agents.length, commands: installed.commands.length, mcp: found.counts.mcp, rules: found.counts.rules, hooks: found.counts.hooks },
    installed,
    paths,
    mcp: { available: found.mcp, enabled: keep, hashes, approvedCommit, needsReapproval },
    rules: { available: found.rules, enabled: !!(prev && prev.rules && prev.rules.enabled), path: '' },
    hooks: { found: found.hooks, installed: false, note: found.hooks.length ? 'Hooks run repo code and are never installed.' : '' },
    workflow: found.workflow,
    skipped,
  };
  writeJSON(manifestPath(id, opts), man);
  // Re-apply opt-ins the user had enabled before an update; drop vanished ones.
  for (const { n, def } of reapply) {
    try { writeMcpEntry(dirs, mcpKey(id, n), def); } catch (_) { /* unparsable mcp.json: left untouched */ }
  }
  if (man.rules.enabled) setOptional(id, { rules: true, enabled: found.rules.length > 0 }, opts);
  invalidateCaches();
  return readManifest(id, opts) || man;
}

function uninstall(slug, opts = {}) {
  const id = sanitizeSlug(slug);
  const dirs = packDirs(opts);
  const man = readManifest(id, opts);
  if (!man) return { ok: true, id, removed: 0, missing: true };
  const removed = removeInstalled(man, dirs);
  for (const n of (man.mcp && man.mcp.enabled) || []) { try { writeMcpEntry(dirs, mcpKey(id, n), null); } catch (_) { /* unparsable mcp.json: left untouched */ } }
  if (man.rules && man.rules.enabled) safeRemove(path.join(dirs.rules, `${id}.md`), dirs);
  try { fs.rmSync(manifestPath(id, opts), { force: true }); } catch (_) {}
  invalidateCaches();
  return { ok: true, id, removed };
}

module.exports = {
  packDirs,
  sanitizeSlug,
  inspectRepo,
  installFromDir,
  uninstall,
  setOptional,
  readManifest,
  listManifests,
  mcpKey,
  mcpDefHash,
  frontmatter,
};
