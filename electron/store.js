'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
const MEMORY_FILE = path.join(DATA_DIR, 'memory.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ORCHESTRATOR_FILE = path.join(DATA_DIR, 'orchestrator.json');
const FEATURES_FILE = path.join(DATA_DIR, 'features.json');
const SKILLS_DIR = path.join(DATA_DIR, 'skills');
// Phase 10: skills an organisation shares (electron/org-sync.js writes them; read-only here).
const ORG_SKILLS_DIR = path.join(DATA_DIR, 'org', 'skills');
const SKILLS_STATE_FILE = path.join(DATA_DIR, 'skills-state.json');
const NOTEBOOKS_DIR = path.join(DATA_DIR, 'notebooks');
// Bundled skills (including Claude Desktop bundled skills and built-in REA skill).
const BUNDLED_SKILLS_DIR = (process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'skills')))
  ? path.join(process.resourcesPath, 'skills')
  : path.join(__dirname, '..', 'resources', 'skills');
// External skill source discovered on-disk (Claude Code built-in skills).
//
// Note: the ~/.config/opencode/skill tree (236 offensive-security skills) was
// deliberately removed from the in-app catalogue on 2026-11-25. Those skills
// now live outside the app as plain Markdown under ~/Example Skills/ and are
// no longer injected into prompts, because their volume drowned out the
// project's own coding/build guidance. See `scripts/export-skills.py`.
const CLAUDE_SKILLS_DIR = path.join(os.homedir(), '.claude', 'skills');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

// `~/.autobot` held API keys (settings.provider.apiKey, pool rows' apiKey,
// account tokens; since Phase 9 they are in the secret store) and is meant to be user-private. The directory shipped 0755
// and every JSON was written 0644 — i.e. readable by any local account — so the
// 0600 on settings.json/secrets.json only ever held because it was chmod'd by
// hand. Tighten the directory once at load and write every JSON 0600.
try { if (fs.existsSync(DATA_DIR)) fs.chmodSync(DATA_DIR, 0o700); } catch (_) {}
// Legacy files written by older builds stay 0644 until something rewrites
// them; normalise the whole JSON set once per launch.
try {
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (!/\.json$/.test(f)) continue;
    try { fs.chmodSync(path.join(DATA_DIR, f), 0o600); } catch (_) {}
  }
} catch (_) {}

// Read a JSON file. Only a missing file (ENOENT) means "use the fallback quietly". Any other read error
// (EBUSY/EPERM/EMFILE from an antivirus scan or a busy disk) is retried a few times; if it still fails the
// read-modify-write setters (`strict`) throw instead of saving defaults over the real file, and plain
// readers fall back for that call only. A file that is not valid JSON (or is 0 bytes after a power loss) is
// copied to `<file>.corrupt-<time>` (once per mtime+size, so a second corruption is kept too); plain readers
// then use the fallback so the app opens. A strict setter saves over it only once that copy exists (so the
// app never gets stuck refusing every save); if the copy cannot be made it throws ESTOREREAD instead.
const corruptCopied = new Map(); // key (path|mtime|size) -> whether the copy was made
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {}
}
function readJSON(file, fallback, opts) {
  const strict = Boolean(opts && opts.strict);
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) sleepSync(20 * attempt);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return fallback;
      lastErr = e;
      continue;
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      lastErr = e;
      if (attempt < 1) continue; // one more look in case another process was mid-write
      let key = file;
      try { const st = fs.statSync(file); key = `${file}|${st.mtimeMs}|${st.size}`; } catch (_) {}
      if (!corruptCopied.get(key)) {
        let copied = false;
        try {
          fs.copyFileSync(file, `${file}.corrupt-${Date.now()}-${corruptCopied.size + 1}`);
          copied = true;
          console.error(`[store] ${path.basename(file)} is not valid JSON; kept a copy as ${path.basename(file)}.corrupt-*`);
        } catch (_) {}
        corruptCopied.set(key, copied);
      }
      if (strict && !corruptCopied.get(key)) {
        const err = new Error(`${path.basename(file)} is damaged (not valid JSON); no copy could be kept, so nothing was saved over it.`);
        err.code = 'ESTOREREAD';
        throw err;
      }
      return fallback;
    }
  }
  if (strict) {
    const err = new Error(`Could not read ${path.basename(file)} (${(lastErr && (lastErr.code || lastErr.message)) || 'unknown error'}); nothing was saved.`);
    err.code = 'ESTOREREAD';
    throw err;
  }
  return fallback;
}

function writeJSON(file, data) {
  ensureDir(path.dirname(file));
  // Atomic + durable: write a temp file, fsync it, rename over the target, fsync the folder.
  secretFields().writeFileDurable(file, JSON.stringify(data, null, 2));
  try { fs.chmodSync(file, 0o600); } catch (_) {}
}

// Secrets split out of settings.json / orchestrator.json into the secret store (roadmap Phase 9).
function secretFields() { return require('./secret-fields'); }
const SETTINGS_SECRETS = 'file-secrets:settings.json';
const ORCHESTRATOR_SECRETS = 'file-secrets:orchestrator.json';
function persistWithSecrets(file, full, kind, name) {
  try {
    secretFields().persist(file, full, secretFields().SPECS[kind], { name });
  } catch (_) {
    // Never expected: keep the old behaviour rather than lose a setting (a disk error throws again here).
    writeJSON(file, full);
  }
}

// ---- Memory (.auto-memory) ----
function getMemory(strict) {
  return readJSON(MEMORY_FILE, { entries: [] }, strict === true ? { strict: true } : undefined);
}

function addMemory(content) {
  const m = getMemory(true);
  m.entries.push({ content, ts: Date.now() });
  if (m.entries.length > 500) m.entries = m.entries.slice(-500);
  writeJSON(MEMORY_FILE, m);
  return m;
}

// { manualOnly: true } (Settings → Memory, "Clear Manual") removes only the notes added by hand and keeps
// what agents remembered with memory_add (those carry a category); /reset still clears everything.
function clearMemory(opts) {
  if (opts && opts.manualOnly) {
    const m = getMemory(true);
    const entries = (m.entries || []).filter((e) => e && e.category);
    writeJSON(MEMORY_FILE, { ...m, entries });
    return { entries, removed: (m.entries || []).length - entries.length };
  }
  writeJSON(MEMORY_FILE, { entries: [] });
  return { entries: [] };
}

function deleteMemory(index) {
  const m = getMemory(true);
  const i = Number(index);
  if (Number.isNaN(i) || i < 0 || i >= m.entries.length) return { ok: false, error: 'index out of range' };
  m.entries.splice(i, 1);
  writeJSON(MEMORY_FILE, m);
  return { ok: true, entries: m.entries };
}

// Hunt 53: a project-scoped entry carries the project it belongs to (`project`: the workspace root, resolved
// through links so the same folder always gives the same key). skill-learner.addStructuredMemory stamps it.
function memoryProjectKey(cwd) {
  if (!cwd) return '';
  const abs = path.resolve(String(cwd));
  let real = abs;
  try { real = fs.realpathSync.native ? fs.realpathSync.native(abs) : fs.realpathSync(abs); } catch (_) {}
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

// The entries that apply to a chat in `cwd`: every user-scoped entry, every legacy entry (no scope or no
// project key: those stay global, never dropped) and the current project's own entries. Without a cwd only
// the user-scoped and legacy entries are returned, so project A's facts never reach project B (hunt 53: every
// memory_add, scope 'project' included, went into the one memory.json and was injected into every chat).
// Each entry keeps its index in memory.json (`index`), which memory_delete takes.
function memoryEntriesFor({ cwd = null, entries = null } = {}) {
  const list = Array.isArray(entries) ? entries : getMemory().entries || [];
  const key = cwd ? memoryProjectKey(cwd) : '';
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e) continue;
    const entry = typeof e === 'string' ? { content: e } : e;
    const scoped = entry.scope === 'project' && entry.project;
    if (scoped && entry.project !== key) continue;
    out.push({ ...entry, index: i });
  }
  return out;
}

const MEMORY_TEXT_MAX_CHARS = 6000;
// Newest first, capped at `maxChars` (default 6000), so a caller that cuts the text further keeps the newest
// facts (hunt 53: it was oldest first, so agent-loop's slice(0, 1200) kept the oldest and dropped the newest,
// and large models got all 500 entries uncapped). `[n]` is the entry's index in memory.json (memory_delete).
// Returns '(no saved memory)' when nothing applies; the callers test for that string.
function memoryAsText(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const entries = memoryEntriesFor({ cwd: o.cwd || null, entries: Array.isArray(o.entries) ? o.entries : null });
  if (!entries.length) return '(no saved memory)';
  const max = Number.isFinite(Number(o.maxChars)) && Number(o.maxChars) > 0 ? Math.floor(Number(o.maxChars)) : MEMORY_TEXT_MAX_CHARS;
  const sorted = entries.slice().sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0) || b.index - a.index);
  const lines = [];
  let used = 0;
  let left = 0;
  for (const e of sorted) {
    const when = Number.isFinite(Number(e.ts)) && e.ts ? new Date(Number(e.ts)).toISOString() : 'unknown time';
    const tag = e.scope === 'project' && e.project ? ' (project)' : '';
    const line = `[${e.index}] ${when}${tag} — ${String(e.content == null ? '' : e.content)}`;
    const cost = line.length + (lines.length ? 1 : 0);
    if (used + cost > max && lines.length) { left++; continue; }
    lines.push(line);
    used += cost;
  }
  if (left) lines.push(`…[${left} older ${left === 1 ? 'entry' : 'entries'} not shown]`);
  return lines.join('\n');
}

// ---- Settings ----
const DEFAULT_SETTINGS = Object.freeze({ theme: 'dark' });
// Provider API keys are not kept in settings.json: they live in the secret store (secret-fields.js) and
// are put back here, so this is the one accessor every reader of a key goes through.
function loadSettings(strict) {
  return secretFields().hydrate(readJSON(SETTINGS_FILE, { ...DEFAULT_SETTINGS }, strict ? { strict: true } : undefined), SETTINGS_SECRETS);
}
function getSettings() { return loadSettings(false); }

// The keys Settings sync carries (settings-sync.js SETTINGS_KEYS; a test keeps the two lists equal).
// When one of them really changes, stamp the time: sync picks the newer side by it. The file's mtime moved
// with every unrelated save, so an older theme could beat a newer one (hunt, 12 Dec 2026).
const SYNCED_SETTINGS_KEYS = ['theme', 'typography', 'uiSettings', 'locale', 'modelPicker', 'editorPrefs', 'terminalPrefs'];
function setSettings(patch) {
  const cur = loadSettings(true); // throws when the file cannot be read: never save defaults over it
  const s = { ...cur, ...patch };
  if (patch && SYNCED_SETTINGS_KEYS.some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(cur[k]))) s.syncChangedAt = Date.now();
  persistWithSecrets(SETTINGS_FILE, s, 'settings', SETTINGS_SECRETS);
  return s;
}

// Hunt 41: every window saved its whole provider / providerKeys / uiSettings / uiState object, so a window
// with stale copies overwrote another window's newer theme or key, and its providerKeys map (without the
// other window's new key) replaced the whole map. A settings patch from a window is merged per key here:
//   - uiSettings, uiState, provider: per field; a field sent as undefined is removed;
//   - providerKeys: per endpoint (matched by normalized base); an endpoint sent as null or undefined is
//     removed; endpoints the patch does not name are kept.
// Returns the patch to hand to setSettings (other top-level keys pass through unchanged).
const MERGED_SETTINGS_OBJECTS = ['uiSettings', 'uiState', 'provider'];
const isPlainObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function settingsNormBase(u) {
  return String(u || '').trim().replace(/\/+$/, '').replace(/^(https?:\/\/)localhost\b/i, '$1127.0.0.1').toLowerCase();
}
function mergeSettingsPatch(cur, patch) {
  const base = isPlainObj(cur) ? cur : {};
  const out = isPlainObj(patch) ? { ...patch } : {};
  for (const k of MERGED_SETTINGS_OBJECTS) {
    if (!isPlainObj(out[k])) continue;
    const merged = { ...(isPlainObj(base[k]) ? base[k] : {}) };
    for (const [f, v] of Object.entries(out[k])) {
      if (UNSAFE_KEYS.has(f)) continue;
      if (v === undefined) delete merged[f]; else merged[f] = v;
    }
    out[k] = merged;
  }
  if (isPlainObj(out.providerKeys)) {
    const merged = { ...(isPlainObj(base.providerKeys) ? base.providerKeys : {}) };
    for (const [ep, v] of Object.entries(out.providerKeys)) {
      if (UNSAFE_KEYS.has(ep)) continue;
      const nb = settingsNormBase(ep);
      for (const old of Object.keys(merged)) if (old !== ep && settingsNormBase(old) === nb) delete merged[old];
      if (v === null || v === undefined) delete merged[ep]; else merged[ep] = v;
    }
    out.providerKeys = merged;
  }
  return out;
}

// A key value that starts like a mask but is not one ("••••abcdX": typed after the mask) is rejected: it was
// read as "unchanged" and the user's edit was lost without a word. Returns { patch, rejected: [paths] }; the
// rejected fields are left out of the patch (the stored key stays) and the caller reports them.
function rejectForgedKeys(patch) {
  const sf = secretFields();
  const out = isPlainObj(patch) ? { ...patch } : {};
  const rejected = [];
  if (isPlainObj(out.provider)) {
    let p = null;
    for (const f of ['apiKey', 'accessToken', 'refreshToken']) {
      if (!sf.isForgedMask(out.provider[f])) continue;
      if (!p) p = { ...out.provider };
      delete p[f];
      rejected.push('provider.' + f);
    }
    if (p) out.provider = p;
  }
  if (isPlainObj(out.providerKeys)) {
    let m = null;
    for (const [ep, v] of Object.entries(out.providerKeys)) {
      if (!sf.isForgedMask(v)) continue;
      if (!m) m = { ...out.providerKeys };
      delete m[ep];
      rejected.push('providerKeys.' + ep);
    }
    if (m) out.providerKeys = m;
  }
  return { patch: out, rejected };
}

// ---- Skills ----
// First-party Akron Code core skills + Automation + REA + Claude Desktop document/design skills.
const BUNDLED_SKILLS = [
  { name: 'akron-code-guide', description: 'Authoritative reference for Akron Code\'s built-in capabilities, routing modes (Smart Auto, Orchestrator, Swarm, Single Model), coding & verification tools (ShadowCheck, CodebaseSearch, RunToolScript, REPL), Creator Mode (CreateCustomTool, ExtractSkill), live Artifacts/charts, media/office generation, Paradev sandboxes, and parallel sessions.' },
  { name: 'akron-browser-bot', description: 'Control the user\'s real Chrome, Brave, or Edge browser and Akron Browser Bot side panel via `ext_browser` over the local 127.0.0.1:8766 bridge (also aliased as `akron-web-bot`), or use built-in `browser_*` tools for the in-app WebView pane.' },
  { name: 'akron-swarm-orchestration', description: 'Orchestrate parallel multi-agent work in Akron Code using frontier `Swarm` teams (with explicit tasks, Git worktrees, and live message boards), `Task`/`Agent` subagent personas, durable `TeamCreate`/`TaskCreate` boards, and repeatable `Workflow` pipelines.' },
  { name: 'akron-desktop-computer', description: 'Control and inspect the native desktop GUI (`mcp__computer__screenshot`, `zoom`, `app_screenshot`, mouse/keyboard, `ax_find`), integrated terminal tabs (`mcp__terminal__*`), scheduled automations (`CronCreate`, `ScheduleWakeup`, `Monitor`), and built-in REA reverse engineering (`rea`).' },
  { name: 'automation', description: 'Guide the user interactively through designing, scheduling, and testing an automated recurring or event-driven task.' },
  { name: 'reverse-engineer-anything', description: 'Reverse engineer native, managed, Electron/JavaScript, packaged, firmware, and browser targets with built-in REA (263 MCP tools & CLI), audit release exposure, decompile code, and build AgentEnv bundles.' },
  { name: 'docx', description: 'Use this skill whenever the user wants to create, read, edit, or manipulate Word documents (.docx) or Word templates (.dotx). Triggers include: any mention of Microsoft Word Documents, such as "Word doc", ".docx", ".dotx", "microsoft doc". Also use when extracting or reorganizing content from .docx/.dotx files, inserting/replacing images, find-and-replace, tracked changes/comments, or converting content into a polished Word document. Do NOT use for PDFs, spreadsheets, Google Docs, or unrelated coding.' },
  { name: 'pdf', description: 'Use this skill whenever the user wants to do anything with PDF files: reading or extracting text/tables, combining/merging, splitting, rotating pages, adding watermarks, creating PDFs, filling forms, encrypting/decrypting, extracting images, and OCR on scanned PDFs.' },
  { name: 'pdf-reading', description: 'Use when you need to read, inspect, or extract content from PDF files — especially when content is NOT in context and must be read from disk. Covers content inventory, text extraction, page rasterization, embedded image/attachment/table/form-field extraction, and choosing the right reading strategy.' },
  { name: 'pptx', description: 'Use any time a .pptx or .potx file is involved — creating slide decks/presentations, reading/parsing/extracting text, editing/updating, combining/splitting, templates, speaker notes, or comments.' },
  { name: 'xlsx', description: 'Use any time a spreadsheet file is the primary input or output — open/read/edit/fix .xlsx/.xlsm/.xltx/.csv/.tsv, add columns, compute formulas, formatting, charting, cleaning messy data, or converting between tabular formats.' },
  { name: 'frontend-design', description: 'Guidance for distinctive, intentional visual design when building new UI or reshaping an existing one. Helps with aesthetic direction, typography, and choices that don\'t read as templated defaults.' },
  { name: 'draft-design-system', description: 'Draft a design system from a brand\'s own material (logos, fonts, colours, guidelines, codebase) as a folder of plain files — brand book, tokens, font files, components. Use when someone asks for a design system, brand kit, brand guidelines or style guide.' },
];

const SKILL_ALIASES = {
  'akron-web-bot': 'akron-browser-bot',
  'web-bot': 'akron-browser-bot',
  'browser-bot': 'akron-browser-bot',
  'akron-guide': 'akron-code-guide',
  'akron-coder': 'akron-code-guide',
  'akron': 'akron-code-guide',
  'swarm-orchestration': 'akron-swarm-orchestration',
  'desktop-computer': 'akron-desktop-computer',
  'rea': 'reverse-engineer-anything',
};

// ---- YAML frontmatter parser (name + description + domain/metadata) ----
// Hunt 53: one shared parser (electron/frontmatter.js) for store.js and repo-packs.js: BOM/CRLF normalised, the
// closing fence is a line that is exactly `---` or `...`, and every block-scalar form (`>`, `|`, `>-`, `|-`,
// `>+`, `|+`) is read. Before, `description: >-` was stored as the literal ">-" and its lines were dropped.
function parseSkillFrontmatter(text) {
  return require('./frontmatter').parseFrontmatter(text);
}

// ---- Skill discovery (bundled + project + Claude Code + custom) ----
let _skillsCache = { key: '', list: null };

function invalidateSkillsCache() {
  _skillsCache = { key: '', list: null };
}

function skillsDirFingerprint(dirs) {
  return dirs.map((d) => {
    try {
      if (!d || !fs.existsSync(d)) return `${d}:0`;
      const st = fs.statSync(d);
      // Hunt 46: an edit inside <skill>/SKILL.md does not change the parent dir's mtime or names, so each
      // SKILL.md's own mtime and size are part of the key.
      const ents = fs.readdirSync(d).sort().map((n) => {
        let tag = '';
        for (const f of [path.join(d, n, 'SKILL.md'), path.join(d, n)]) {
          try { const fst = fs.statSync(f); if (fst.isFile()) { tag = `@${Math.floor(fst.mtimeMs)}:${fst.size}`; break; } } catch (_) {}
        }
        return n + tag;
      }).join(',');
      return `${d}:${Math.floor(st.mtimeMs)}:${ents}`;
    } catch (_) {
      return `${d}:err`;
    }
  }).join('|');
}

const FOREIGN_CLAUDE_SKILL_NAMES = new Set(['built-in-browser', 'chrome-browser', 'computer-use']);

function isForeignProductSkill(name, rawContent, source) {
  if (source !== 'claude') return false;
  if (!FOREIGN_CLAUDE_SKILL_NAMES.has(String(name || '').toLowerCase())) return false;
  return /\bmcp__(?:Claude_Browser|claude-in-chrome|computer-use)__/i.test(String(rawContent || ''));
}

const MAX_SKILL_BYTES = 1024 * 1024;
function readSkillFileCapped(file) {
  const st = fs.statSync(file);
  if (!st.isFile()) return '';
  if (st.size <= MAX_SKILL_BYTES) return fs.readFileSync(file, 'utf8');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(MAX_SKILL_BYTES);
    const n = fs.readSync(fd, buf, 0, MAX_SKILL_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally { try { fs.closeSync(fd); } catch (_) {} }
}

function addDirSkills(list, seen, dir, source, skip = null, projectRoot = null) {
  if (!fs.existsSync(dir)) return;
  // Round 10: a project's SKILL.md (or skill folder) that links to a key file or outside the project is not read.
  const allowed = (f) => { if (!projectRoot) return true; try { return require('./claudeconfig').projectFileAllowed(f, projectRoot); } catch (_) { return false; } };
  let entries;
  try { entries = fs.readdirSync(dir); } catch (_) { return; }
  for (const e of entries) {
    if (skip && skip.has(e)) continue;
    const skillFile = path.join(dir, e, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    if (!allowed(skillFile)) continue;
    let raw = '';
    let fm = null;
    try {
      raw = readSkillFileCapped(skillFile);
      fm = parseSkillFrontmatter(raw);
    } catch (_) {}
    let name = (fm && fm.name) || e;
    if (isForeignProductSkill(name, raw, source) || isForeignProductSkill(e, raw, source)) continue;
    // A project's own skill that loses a name clash to a user, pack or bundled skill stays reachable as project-<name>.
    const asProject = source === 'project' && seen.has(name);
    if (asProject) name = `project-${name}`;
    if (seen.has(name)) continue;
    seen.add(name);
    list.push({
      name,
      ...(asProject ? { renamedFrom: (fm && fm.name) || e } : {}),
      description: (fm && fm.description) || '',
      source,
      ...(source === 'bundled' ? { bundled: true } : {}),
      ...(source === 'custom' ? { custom: true } : {}),
      ...(source === 'organisation' ? { fromOrg: true, readOnly: true } : {}),
      file: skillFile,
    });
  }
}

function discoverSkills(cwd = null) {
  const projRoot = cwd ? path.resolve(String(cwd)) : '';
  const watchDirs = [
    SKILLS_DIR,
    ORG_SKILLS_DIR,
    ...(projRoot ? [path.join(projRoot, '.akron', 'skills'), path.join(projRoot, '.claude', 'skills')] : []),
    ...(() => { try { return require('./skill-folders').extraSkillDirs(projRoot).map((x) => x.dir); } catch (_) { return []; } })(),
  ];
  const cacheKey = `${projRoot}::${skillsDirFingerprint(watchDirs)}`;
  if (_skillsCache.list && _skillsCache.key === cacheKey) return _skillsCache.list;

  const list = [];
  const seen = new Set();

  // 1. Bundled Akron Code core skills & built-in skills (always present).
  for (const s of BUNDLED_SKILLS) {
    seen.add(s.name);
    list.push({
      ...s,
      source: 'bundled',
      bundled: true,
      file: path.join(BUNDLED_SKILLS_DIR, s.name, 'SKILL.md'),
    });
  }
  addDirSkills(list, seen, BUNDLED_SKILLS_DIR, 'bundled');

  // 1b. Skills shared by the member's organisation ("From your organisation"; Phase 10).
  addDirSkills(list, seen, ORG_SKILLS_DIR, 'organisation');

  // 2. Project-local skills (<cwd>/.akron/skills, <cwd>/.claude/skills, <cwd>/.agents|.codex|.grok|.cursor/skills)
  // are read LAST (step 5, hunt 42): the first of a name wins, so a cloned repository never replaces the user's
  // own skill or a pack's.

  // 2b. Plan item 29: the user's folders of the other agents (~/.agents / .codex / .grok ...) and the skills of
  // enabled Claude plugins; a vendor's own built-ins are left out (skill-folders.js).
  try {
    const sf = require('./skill-folders');
    {
      const projRoot = ''; // the user's folders only here; the project's own come in step 5
      for (const { dir, source } of sf.extraSkillDirs(projRoot)) addDirSkills(list, seen, dir, source, sf.VENDOR_BUILTINS);
    }
    for (const { dir } of sf.claudePluginSkillDirs({ projRoot })) addDirSkills(list, seen, dir, 'claude-plugin');
  } catch (_) {}

  // 3. Claude Code skills (~/.claude/skills/*/SKILL.md).
  addDirSkills(list, seen, CLAUDE_SKILLS_DIR, 'claude');
  // Claude Code "synced" skills (~/.claude/skills/synced/<uuid>/*/SKILL.md).
  const synced = path.join(CLAUDE_SKILLS_DIR, 'synced');
  if (fs.existsSync(synced)) {
    let subs = [];
    try { subs = fs.readdirSync(synced); } catch (_) {}
    for (const sub of subs) addDirSkills(list, seen, path.join(synced, sub), 'claude');
  }

  // 4. Custom user skills (~/.autobot/skills/<slug>.md and ~/.autobot/skills/<slug>/SKILL.md).
  ensureDir(SKILLS_DIR);
  addDirSkills(list, seen, SKILLS_DIR, 'custom');
  try {
    for (const f of fs.readdirSync(SKILLS_DIR)) {
      if (!f.endsWith('.md')) continue;
      const name = f.replace(/\.md$/, '');
      if (seen.has(name)) continue;
      seen.add(name);
      const file = path.join(SKILLS_DIR, f);
      let fm = null;
      try { fm = parseSkillFrontmatter(fs.readFileSync(file, 'utf8')); } catch (_) {}
      list.push({
        name: (fm && fm.name) || name,
        description: (fm && fm.description) || (name + ' (custom skill)'),
        source: 'custom',
        custom: true,
        file,
      });
    }
  } catch (_) {}

  // 5. Project skills: after every user, pack and bundled skill (the first of a name wins), marked projectSourced.
  if (projRoot) {
    const from = list.length;
    addDirSkills(list, seen, path.join(projRoot, '.akron', 'skills'), 'project', null, projRoot);
    addDirSkills(list, seen, path.join(projRoot, '.claude', 'skills'), 'project', null, projRoot);
    try {
      const sf = require('./skill-folders');
      for (const { dir, source } of sf.extraSkillDirs(projRoot)) if (source === 'project') addDirSkills(list, seen, dir, source, sf.VENDOR_BUILTINS, projRoot);
    } catch (_) {}
    for (let i = from; i < list.length; i++) list[i].projectSourced = true;
  }

  _skillsCache = { key: cacheKey, list };
  return list;
}

// ---- Custom skill authoring (user-uploaded .md) ----
function slugifySkill(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || ('skill-' + Date.now().toString(36));
}

// Extract a description if the uploaded file has no frontmatter: first
// non-heading, non-empty line.
function fallbackDescription(text) {
  const lines = String(text || '').split('\n');
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#') || l.startsWith('---') || l.startsWith('```')) continue;
    return l.slice(0, 240);
  }
  return '';
}

function addCustomSkill(name, content) {
  content = String(content == null ? '' : content);
  if (!content.trim()) return { ok: false, error: 'Skill content is empty.' };
  ensureDir(SKILLS_DIR);
  const fm = parseSkillFrontmatter(content);
  const displayName = (fm && fm.name) || String(name || '').replace(/\.md$/i, '').trim() || slugifySkill(name);
  let slug = slugifySkill(displayName);
  // Hunt 61: two names can give one file name ("C++" and "C#" are both `c`): the second skill replaced the first
  // without a word. The same name still updates its own file.
  const nameIn = (f) => {
    try { const have = parseSkillFrontmatter(fs.readFileSync(f, 'utf8')); return String((have && have.name) || path.basename(f, '.md')); } catch (_) { return null; }
  };
  const same = (s) => String(s).toLowerCase().replace(/[\s_-]+/g, '-'); // "PR review" and pr-review are one skill
  const wanted = same(displayName);
  for (let n = 2, base = slug; n < 1000; n++) {
    const have = nameIn(path.join(SKILLS_DIR, slug + '.md'));
    if (have === null || same(have) === wanted) break;
    slug = `${base}-${n}`;
  }
  // If the file already has a name in frontmatter we keep the original text.
  // Otherwise prepend a minimal frontmatter so the skill is discoverable with a
  // proper name + description.
  let body = content;
  if (!fm) {
    const desc = fallbackDescription(content).replace(/\n/g, ' ').replace(/"/g, "'");
    body = `---\nname: ${displayName}\ndescription: "${desc}"\n---\n\n` + content;
  }
  const file = path.join(SKILLS_DIR, slug + '.md');
  fs.writeFileSync(file, body, 'utf8');
  invalidateSkillsCache();
  return { ok: true, name: (fm && fm.name) || displayName, slug, file };
}

function deleteCustomSkill(name) {
  const skills = discoverSkills();
  const entry = skills.find((s) => s.name === name && s.source === 'custom');
  if (!entry) return { ok: false, error: `No custom skill named "${name}".` };
  try {
    fs.unlinkSync(entry.file);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  // Remove any leftover empty directory (for <slug>/SKILL.md skills).
  try {
    const dir = path.dirname(entry.file);
    if (dir !== SKILLS_DIR && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch (_) {}
  invalidateSkillsCache();
  const state = getSkillState(true);
  if (state.disabled && state.disabled.includes(name)) {
    writeJSON(SKILLS_STATE_FILE, { disabled: state.disabled.filter((n) => n !== name) });
  }
  return { ok: true, name };
}

function getSkillState(strict) {
  return readJSON(SKILLS_STATE_FILE, { disabled: [] }, strict === true ? { strict: true } : undefined);
}

function getSkills(cwd = null) {
  const state = getSkillState();
  const disabled = new Set(state.disabled || []);
  return discoverSkills(cwd).map((s) => ({ ...s, enabled: !disabled.has(s.name) }));
}

function setSkillEnabled(name, enabled) {
  const state = getSkillState(true);
  const disabled = new Set(state.disabled || []);
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  writeJSON(SKILLS_STATE_FILE, { disabled: [...disabled] });
  invalidateSkillsCache();
  return getSkills();
}

function setAllSkillsEnabled(enabled) {
  if (enabled) writeJSON(SKILLS_STATE_FILE, { disabled: [] });
  else writeJSON(SKILLS_STATE_FILE, { disabled: discoverSkills().map((s) => s.name) });
  invalidateSkillsCache();
  return getSkills();
}

// The SKILL.md frontmatter `allowed-tools` (a list, a `[a, b]` flow list or a comma-separated string), parsed
// with the slash-command parser so both read it the same way; null when the skill does not restrict tools.
function skillAllowedTools(text) {
  let fm = null;
  try { fm = parseSkillFrontmatter(text); } catch (_) { fm = null; }
  if (!fm || fm['allowed-tools'] == null) return null;
  try { return require('./commands').parseAllowedTools(fm['allowed-tools']); } catch (_) { return null; }
}

function allowedToolsNote(allowedTools) {
  if (!Array.isArray(allowedTools) || !allowedTools.length) return '';
  return `\n\n[Skill allowed-tools: ${allowedTools.join(', ')}] While this skill is active, use only these tools; other tool calls are refused.`;
}

/**
 * Hunt 53: a SKILL.md's `allowed-tools` was never enforced (only commands.js read it). Returns
 * { name, file, text, allowedTools } — `text` is the skill text followed by a note of the allowed set when
 * there is one, `allowedTools` the parsed list (null = unrestricted) for the caller to enforce — or null.
 */
function loadSkillInfo(name, cwd = null) {
  const found = resolveSkillFile(name, cwd);
  if (!found) return null;
  let raw;
  try { raw = readSkillFileCapped(found.file); } catch (_) { return null; }
  if (raw == null) return null;
  const allowedTools = skillAllowedTools(raw);
  return { name: found.name, file: found.file, text: raw + allowedToolsNote(allowedTools), allowedTools };
}

function loadSkill(name, cwd = null) {
  const info = loadSkillInfo(name, cwd);
  return info ? info.text : null;
}

/** The SKILL.md file a name resolves to ({ name, file }) or null; the lookup rules of loadSkill. */
function resolveSkillFile(name, cwd = null) {
  const cleaned = String(name || '').trim().replace(/^skill:/i, '').replace(/^\/+/, '').trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  const resolvedAlias = SKILL_ALIASES[lower] || cleaned;
  const skills = discoverSkills(cwd);
  const entry = skills.find((s) => s.name === cleaned)
    || skills.find((s) => String(s.name || '').toLowerCase() === lower)
    || skills.find((s) => String(s.name || '').toLowerCase() === resolvedAlias.toLowerCase());
  // A skill the owner switched off never loads by name (getSkills computes the enabled flag).
  let disabledNames = null;
  try { disabledNames = new Set(getSkills(cwd).filter((s) => s.enabled === false).map((s) => String(s.name).toLowerCase())); } catch (_) {}
  if (disabledNames && (disabledNames.has(lower) || disabledNames.has(resolvedAlias.toLowerCase()) || (entry && disabledNames.has(String(entry.name).toLowerCase())))) return null;
  if (entry && entry.file && fs.existsSync(entry.file)) {
    return { name: entry.name, file: entry.file };
  }
  // Direct path fallbacks (including user custom subdirs, project skills, and aliases). A name is a
  // skill name or `dir/skill`, never a path out of a skills folder (5 Dec 2026 audit: `../../x` read any
  // SKILL.md/.md file): no `..` segment, `\\`, NUL or absolute path, and each file must stay in its root.
  const pathLike = (n) => /[\\\0]/.test(n) || path.isAbsolute(n) || n.split('/').includes('..');
  if (pathLike(cleaned)) return null;
  const projRoot = cwd ? path.resolve(String(cwd)) : '';
  const directCandidates = [
    [BUNDLED_SKILLS_DIR, path.join(cleaned, 'SKILL.md')],
    ...(pathLike(resolvedAlias) ? [] : [[BUNDLED_SKILLS_DIR, path.join(resolvedAlias, 'SKILL.md')]]),
    [SKILLS_DIR, path.join(cleaned, 'SKILL.md')],
    [SKILLS_DIR, cleaned + '.md'],
    ...(projRoot ? [
      [path.join(projRoot, '.akron', 'skills'), path.join(cleaned, 'SKILL.md')],
      [path.join(projRoot, '.claude', 'skills'), path.join(cleaned, 'SKILL.md')],
    ] : []),
  ];
  for (const [root, rel] of directCandidates) {
    const fp = path.join(root, rel);
    if (!require('./safe-path').isInside(root, fp)) continue;
    if (!fs.existsSync(fp)) continue;
    // A project's skill file that links to a key or out of the project is never read.
    if (projRoot && (root === path.join(projRoot, '.akron', 'skills') || root === path.join(projRoot, '.claude', 'skills'))) {
      let ok = false;
      try { ok = require('./claudeconfig').projectFileAllowed(fp, projRoot); } catch (_) {}
      if (!ok) continue;
    }
    try { if (fs.statSync(fp).isFile()) return { name: cleaned, file: fp }; } catch (_) { continue; }
  }
  return null;
}

// ---- Notebooks ----
function listNotebooks() {
  ensureDir(NOTEBOOKS_DIR);
  try {
    return fs.readdirSync(NOTEBOOKS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''));
  } catch (_) {
    return [];
  }
}

// A notebook name is a file name inside NOTEBOOKS_DIR, never a path. The name was joined in as given, so
// "../mcp" from the Notebooks page or from an agent's NotebookEdit {name, cells} wrote <data>/mcp.json
// (the MCP server list) past the write sandbox, and Delete could remove any .json the same way (5 Dec, 46e).
const NOTEBOOK_NAME_RULE = 'A notebook name cannot be empty, start with a dot, or contain / or \\.';
function notebookFile(name) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || n.length > 120 || n.startsWith('.') || /[\\/\u0000-\u001f]/.test(n)) return null;
  const fp = path.join(NOTEBOOKS_DIR, n + '.json');
  return path.dirname(fp) === NOTEBOOKS_DIR ? fp : null;
}

function getNotebook(name) {
  const file = notebookFile(name);
  if (!file) return { name, cells: [] };
  return readJSON(file, { name, cells: [] });
}

function writeNotebook(name, cells) {
  const file = notebookFile(name);
  if (!file) throw new Error(NOTEBOOK_NAME_RULE);
  ensureDir(NOTEBOOKS_DIR);
  writeJSON(file, { name: name.trim(), cells, ts: Date.now() });
  return { name: name.trim(), cells };
}

function deleteNotebook(name) {
  const file = notebookFile(name);
  if (!file) return false;
  try { fs.unlinkSync(file); } catch (_) {}
  return true;
}

// ---- Orchestrator (multi-provider failover) ----
// Profile shape: { enabled: bool, providers: [ { id, name, baseURL, apiKey, model } ] }
const DEFAULT_ORCHESTRATOR = Object.freeze({ enabled: false, providers: [], activeIndex: -1 });
function loadOrchestrator(strict) {
  return secretFields().hydrate(readJSON(ORCHESTRATOR_FILE, { ...DEFAULT_ORCHESTRATOR, providers: [] }, strict ? { strict: true } : undefined), ORCHESTRATOR_SECRETS);
}
function getOrchestrator() { return loadOrchestrator(false); }

function setOrchestrator(patch) {
  const o = { ...loadOrchestrator(true), ...patch };
  persistWithSecrets(ORCHESTRATOR_FILE, o, 'orchestrator', ORCHESTRATOR_SECRETS);
  return o;
}

/**
 * One-time move of provider keys still in settings.json / orchestrator.json into the secret store (each
 * checked by reading back before the plain copy goes). Run in the background after start-up.
 */
function migrateSecrets() {
  const sf = secretFields();
  return [
    sf.migrateJsonFile(SETTINGS_FILE, sf.SPECS.settings, { name: SETTINGS_SECRETS }),
    sf.migrateJsonFile(ORCHESTRATOR_FILE, sf.SPECS.orchestrator, { name: ORCHESTRATOR_SECRETS }),
  ];
}

// ---- Feature toggles (computer use / chrome / bridges / developer / buddy) ----
// Single source of truth for feature-toggle defaults (also used by Reset settings).
const DEFAULT_FEATURES = Object.freeze({
  computerUse: true,         // Computer Use (screen + mouse + keyboard) — ON by default, Claude Desktop parity
  chrome: false,
  bridges: false,
  chromeHost: '127.0.0.1',
  chromePort: 9222,
  // Claude Desktop parity extras (local equivalents of the REA-mapped surfaces):
  extensions: false,        // Extensions / "Settings › Developer" worker host
  developerMode: false,     // developer-only toggles (local-exec consent, debug overlays)
  buddy: false,             // Buddy / Hardware Buddy device control
  remoteControl: false,     // Remote Control trust-folders + pairing
  computerUseTeach: false,  // Computer Use teach / watch-record
  computerUseVerify: true,  // see → act → check: every click/type/key is checked for a visible change (computer-verify.js)
  quickEntry: true,         // menu-bar Quick Entry window + global hotkey
  trustedFolders: false,    // trusted-folder pre-approval for shell exec / Remote-Control file access
  autoApproveAgentTools: false, // Computer Use + Akron's self-made tools run without a prompt (like Bypass)
  deepdive: true,           // Deepdive: the live computer agent (docs/DEEPDIVE.md). Idle until an OpenAI or Gemini key for the live model is saved
  autoReview: true,         // Auto mode: risky actions (push, credentials, uploads, deletes outside the project…) are reviewed first (auto-review.js)
});

const BOOL_FEATURES = { remoteControl: 1, remoteServerEnabled: 1, bridges: 1, chrome: 1, buddy: 1, extensions: 1, developerMode: 1, trustedFolders: 1, autoApproveAgentTools: 1, autoReview: 1, localOnly: 1 };

function getFeatures(strict) {
  const raw = readJSON(FEATURES_FILE, { ...DEFAULT_FEATURES }, strict === true ? { strict: true } : undefined);
  // A hand-edited file may hold words ("no", "off"): every reader sees real booleans; an unknown word falls back to the default.
  const f = coerceFeatures(raw);
  // A key with no default (net_*, localOnly, remoteServerEnabled) keeps its hand-written value as before, so the
  // next save never drops it (round 15).
  for (const k of Object.keys(raw && typeof raw === 'object' ? raw : {})) if (!(k in f) && raw[k] != null) f[k] = k in DEFAULT_FEATURES ? DEFAULT_FEATURES[k] : raw[k];
  // A file saved before Deepdive existed does not name it: that is its default (on), not off (23 Dec: it was off for
  // everyone who had ever changed a switch). A saved false stays off.
  if (f.deepdive == null) f.deepdive = DEFAULT_FEATURES.deepdive;
  return f;
}

/** Switches are real booleans ("false", "0", 0 and "" are off; "true", "1", 1 are on; null/undefined are left alone).
 *  The one coercion shared by setFeatures and the confirmation gate (ipc-confirm.featureLoosenings). */
const FEATURE_OFF = new Set(['false', '0', '', 'off', 'no', 'n', 'disabled', 'null', 'undefined', 'none']);
const FEATURE_ON = new Set(['true', '1', 'on', 'yes', 'y', 'enabled']);
function coerceFeatures(patch) {
  const f = patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {};
  for (const k of Object.keys(f)) {
    if (!(typeof DEFAULT_FEATURES[k] === 'boolean' || /^net_/.test(k) || k in BOOL_FEATURES)) continue;
    const v = f[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') {
      const t = v.trim().toLowerCase();
      if (FEATURE_OFF.has(t)) f[k] = false;
      else if (FEATURE_ON.has(t)) f[k] = true;
      else delete f[k]; // unknown word: not a switch value, so the saved value stays as it is (re-hunt 13)
    }
    else f[k] = v === 0 ? false : !!v;
  }
  return f;
}

function setFeatures(patch) {
  const f = coerceFeatures({ ...getFeatures(true), ...coerceFeatures(patch) }); // coerce the patch first: an unknown word is dropped from it, not from the saved value
  writeJSON(FEATURES_FILE, f);
  return f;
}

module.exports = {
  SYNCED_SETTINGS_KEYS,
  DATA_DIR,
  DEFAULT_SETTINGS,
  DEFAULT_FEATURES,
  DEFAULT_ORCHESTRATOR,
  getMemory,
  addMemory,
  clearMemory,
  deleteMemory,
  memoryAsText,
  memoryEntriesFor,
  memoryProjectKey,
  MEMORY_TEXT_MAX_CHARS,
  getSettings,
  setSettings,
  mergeSettingsPatch,
  rejectForgedKeys,
  getSkills,
  loadSkill,
  loadSkillInfo,
  resolveSkillFile,
  parseSkillFrontmatter,
  invalidateSkillsCache,
  SKILL_ALIASES,
  addCustomSkill,
  deleteCustomSkill,
  setSkillEnabled,
  setAllSkillsEnabled,
  listNotebooks,
  getNotebook,
  writeNotebook,
  deleteNotebook,
  notebookFile,
  NOTEBOOK_NAME_RULE,
  getOrchestrator,
  setOrchestrator,
  migrateSecrets,
  getFeatures,
  setFeatures,
  coerceFeatures,
  _internal: { isForeignProductSkill },
};
