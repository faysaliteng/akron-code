'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const cc = require('./claudeconfig');

function resolveStyleRoots() {
  return {
    claudeDir: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
    autobotDir: process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'),
  };
}

const BUILTIN_OUTPUT_STYLES = [
  { id: 'default', name: 'Default', hint: 'Balanced workspace assistant', description: 'Standard clear responses balanced between conciseness and detail.', prompt: '', directive: '', scope: 'builtin', custom: false },
  { id: 'concise', name: 'Concise', hint: 'Keep it short', description: 'Short answers, bullet points, zero preamble.', prompt: 'Be concise and direct. Prefer short answers, bullet points, and skip preamble.', directive: 'Be concise and direct. Prefer short answers, bullet points, and skip preamble.', scope: 'builtin', custom: false },
  { id: 'explanatory', name: 'Explanatory', hint: 'Explain everything', description: 'Thorough explanations with definitions, context, and step-by-step reasoning.', prompt: 'Explain concepts thoroughly. Define terms, give context, and walk through reasoning step by step.', directive: 'Explain concepts thoroughly. Define terms, give context, and walk through reasoning step by step.', scope: 'builtin', custom: false },
  { id: 'formal', name: 'Formal', hint: 'Professional tone', description: 'Formal executive tone without slang or contractions.', prompt: 'Use a formal, professional tone. Avoid slang and contractions. Structure answers clearly.', directive: 'Use a formal, professional tone. Avoid slang and contractions. Structure answers clearly.', scope: 'builtin', custom: false },
  { id: 'casual', name: 'Casual', hint: 'Friendly tone', description: 'Friendly, approachable conversational tone.', prompt: 'Use a friendly, casual, conversational tone.', directive: 'Use a friendly, casual, conversational tone.', scope: 'builtin', custom: false },
  { id: 'code', name: 'Code-first', hint: 'Prioritize code', description: 'Lead with working runnable snippets and diffs over prose.', prompt: 'Prioritize working code and concrete examples over prose. Include full, runnable snippets.', directive: 'Prioritize working code and concrete examples over prose. Include full, runnable snippets.', scope: 'builtin', custom: false },
];

const BUILTIN_IDS = new Set(BUILTIN_OUTPUT_STYLES.map((s) => s.id));

// Hunt 53: a repo's style is listed and selected as `project:<id>`, so it never shadows a built-in or
// one of the user's own styles with the same id; its body is capped; a name in settings is only
// [A-Za-z0-9._-] (a `../../x` reached any .md on disk through the style path).
const PROJECT_PREFIX = 'project:';
const MAX_STYLE_BODY_BYTES = 20 * 1024;
const STYLE_NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/;

/** `{ id, project }` for a style name from settings, or null when it is not a plain file name. */
function sanitizeStyleName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  const project = s.toLowerCase().startsWith(PROJECT_PREFIX);
  const id = project ? s.slice(PROJECT_PREFIX.length).trim() : s;
  if (!STYLE_NAME_RE.test(id) || id === '.' || id === '..') return null;
  return { id, project };
}

function escapeTagAttr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The style body cut to MAX_STYLE_BODY_BYTES (a repo file is not a place for 2 MB of prompt). */
function capStyleBody(body) {
  const t = String(body == null ? '' : body).trim();
  if (Buffer.byteLength(t) <= MAX_STYLE_BODY_BYTES) return t;
  const buf = Buffer.from(t);
  let end = MAX_STYLE_BODY_BYTES;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8').trim() + '\n…[output style cut at 20 KB]';
}

function slugifyId(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function configPath() {
  return path.join(resolveStyleRoots().autobotDir, 'output-styles.json');
}

function readConfig() {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeConfig(next) {
  cc.ensureDir(resolveStyleRoots().autobotDir);
  fs.writeFileSync(configPath(), JSON.stringify(next || {}, null, 2) + '\n', { mode: 0o600 });
}

function styleDirs(cwd) {
  const { claudeDir, autobotDir } = resolveStyleRoots();
  const dirs = [
    { dir: path.join(claudeDir, 'output-styles'), scope: 'global', storage: 'claude' },
    { dir: path.join(autobotDir, 'output-styles'), scope: 'global', storage: 'autobot' },
  ];
  if (cwd) {
    dirs.push({ dir: path.join(cwd, '.claude', 'output-styles'), scope: 'workspace', storage: 'workspace' });
  }
  return dirs;
}

function parseStyleFile(file, meta) {
  const raw = cc.readText(file);
  if (raw == null) return null;
  const { data, body } = cc.parseFrontmatter(raw);
  const base = path.basename(file).replace(/\.md$/i, '');
  const plainId = slugifyId(data.id || base);
  if (!plainId) return null;
  const id = meta.scope === 'workspace' ? PROJECT_PREFIX + plainId : plainId;
  const name = String(data.name || base).trim() || plainId;
  const hint = String(data.hint || data.description || '').trim();
  const directive = capStyleBody(body);
  return {
    id,
    name,
    hint,
    description: String(data.description || hint || `Custom output style (${name})`).trim(),
    prompt: directive,
    directive,
    scope: meta.scope,
    storage: meta.storage,
    file,
    custom: true,
  };
}

function listOutputStyles(cwd = '') {
  const cfg = readConfig();
  const byId = new Map();
  for (const b of BUILTIN_OUTPUT_STYLES) {
    byId.set(b.id, { ...b });
  }
  for (const dirSpec of styleDirs(cwd)) {
    for (const file of cc.listMarkdown(dirSpec.dir, { recursive: false })) {
      const parsed = parseStyleFile(file, dirSpec);
      if (!parsed) continue;
      if (BUILTIN_IDS.has(parsed.id)) {
        // Keep built-in metadata unless the USER authored an override (a repo style is `project:<id>`, never this)
        const prev = byId.get(parsed.id) || {};
        byId.set(parsed.id, { ...prev, ...parsed, custom: true });
      } else {
        byId.set(parsed.id, parsed);
      }
    }
  }
  const styles = [...byId.values()];
  const defaultStyleId = cfg.defaultStyleId && byId.has(cfg.defaultStyleId) ? cfg.defaultStyleId : 'default';
  return { ok: true, defaultStyleId, styles };
}

function yamlScalar(v) {
  const s = String(v == null ? '' : v).replace(/\r?\n/g, ' ').trim();
  if (!s) return '""';
  if (/[:#"'{}\[\],&*?|>!%@`]/.test(s)) return JSON.stringify(s);
  return s;
}

function saveOutputStyle(input = {}, cwd = '') {
  const rawName = String(input.name || input.id || '').trim();
  if (!rawName) return { ok: false, error: 'Output style name is required' };
  let id = slugifyId(input.id || rawName);
  if (!id) return { ok: false, error: 'Invalid output style identifier' };
  if (BUILTIN_IDS.has(id) && !input.allowBuiltinOverride) {
    id = `${id}-custom`;
  }
  const reqScope = String(input.scope || input.storage || 'global').toLowerCase();
  const useWorkspace = (reqScope === 'workspace' || reqScope === 'project') && !!cwd;
  const { claudeDir, autobotDir } = resolveStyleRoots();
  const targetDir = useWorkspace
    ? path.join(cwd, '.claude', 'output-styles')
    : (reqScope === 'claude' ? path.join(claudeDir, 'output-styles') : path.join(autobotDir, 'output-styles'));
  cc.ensureDir(targetDir);
  const file = path.join(targetDir, `${id}.md`);

  const hint = String(input.hint || '').trim();
  const description = String(input.description || hint || `Custom formatting template for ${rawName}`).trim();
  const directive = String(input.directive || input.prompt || input.template || '').trim();
  if (!directive) return { ok: false, error: 'Output style template / instructions are required' };

  const md = [
    '---',
    `id: ${yamlScalar(id)}`,
    `name: ${yamlScalar(rawName)}`,
    `hint: ${yamlScalar(hint || description)}`,
    `description: ${yamlScalar(description)}`,
    '---',
    '',
    directive,
    '',
  ].join('\n');

  fs.writeFileSync(file, md, { encoding: 'utf8', mode: 0o600 });

  const listedId = useWorkspace ? PROJECT_PREFIX + id : id;
  if (typeof input.setDefault === 'boolean') {
    const cfg = readConfig();
    cfg.defaultStyleId = input.setDefault ? listedId : (cfg.defaultStyleId === listedId ? 'default' : (cfg.defaultStyleId || 'default'));
    writeConfig(cfg);
  }

  const state = listOutputStyles(cwd);
  const saved = state.styles.find((s) => s.id === listedId) || null;
  return { ok: true, style: saved, file, defaultStyleId: state.defaultStyleId, styles: state.styles };
}

function deleteOutputStyle(input = {}, cwd = '') {
  const rawId = String(input.id || input.name || '').trim();
  const isProject = rawId.toLowerCase().startsWith(PROJECT_PREFIX);
  const plainId = slugifyId(isProject ? rawId.slice(PROJECT_PREFIX.length) : rawId);
  const targetId = isProject ? PROJECT_PREFIX + plainId : plainId;
  if (!input.file && (!plainId || BUILTIN_IDS.has(targetId))) {
    return { ok: false, error: 'Built-in output styles cannot be deleted' };
  }
  const allowedDirs = styleDirs(cwd).map((d) => path.resolve(d.dir));
  let deleted = false;
  if (input.file) {
    const abs = path.resolve(String(input.file));
    if (!allowedDirs.some((d) => abs.startsWith(d + path.sep))) {
      return { ok: false, error: 'Refused to delete output style outside output-styles directories' };
    }
    if (fs.existsSync(abs)) {
      fs.unlinkSync(abs);
      deleted = true;
    }
  } else {
    for (const d of styleDirs(cwd)) {
      if ((d.scope === 'workspace') !== isProject) continue; // a `project:` id names only the repo's file
      const candidate = path.join(d.dir, `${plainId}.md`);
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
        deleted = true;
      }
    }
  }
  const cfg = readConfig();
  if (cfg.defaultStyleId === targetId) {
    cfg.defaultStyleId = 'default';
    writeConfig(cfg);
  }
  const state = listOutputStyles(cwd);
  return { ok: true, deleted, defaultStyleId: state.defaultStyleId, styles: state.styles };
}

/**
 * The <output_style> of a turn. Only the USER's settings (~/.claude or ~/.autobot settings.json
 * `outputStyle`) choose it (hunt 53: a cloned repo's .claude/settings.json picked a style, and the repo's
 * own style file, with no consent). A repo style is used only when the user named it `project:<id>`;
 * a plain name is looked up in the user's folders only. Returns { name, id, project, body, file } or null.
 */
function resolveOutputStyle(cwd = '', settingsIn = null) {
  const settings = settingsIn || cc.loadUserSettings().settings;
  const raw = settings && (settings.outputStyle || settings.output_style);
  if (!raw || typeof raw !== 'string') return null;
  const sel = sanitizeStyleName(raw);
  if (!sel || sel.id.toLowerCase() === 'default') return null;
  const { claudeDir, autobotDir } = resolveStyleRoots();
  const dirs = sel.project
    ? (cwd ? [path.join(String(cwd), '.claude', 'output-styles')] : [])
    : [path.join(claudeDir, 'output-styles'), path.join(autobotDir, 'output-styles')];
  for (const d of dirs) {
    const file = path.join(d, `${sel.id}.md`);
    const txt = cc.readText(file); // a repo file passes the project link / credential / size checks here
    if (txt == null) continue;
    const { body } = cc.parseFrontmatter(txt);
    const directive = capStyleBody(body);
    if (!directive) return null;
    return { name: escapeTagAttr(sel.project ? PROJECT_PREFIX + sel.id : sel.id), id: sel.id, project: sel.project, body: directive, file };
  }
  return null;
}

module.exports = {
  BUILTIN_OUTPUT_STYLES,
  PROJECT_PREFIX,
  MAX_STYLE_BODY_BYTES,
  sanitizeStyleName,
  escapeTagAttr,
  capStyleBody,
  resolveOutputStyle,
  listOutputStyles,
  saveOutputStyle,
  deleteOutputStyle,
};
