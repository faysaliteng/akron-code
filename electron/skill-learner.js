'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { scrubPii } = require('./skill-extractor');

const CATEGORIES = ['architecture', 'build-test', 'style', 'pitfalls', 'workflow', 'general'];
const DEFAULT_USER_SKILLS_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'skills');

function normalizeCategory(cat) {
  const c = String(cat || 'general').trim().toLowerCase();
  return CATEGORIES.includes(c) ? c : 'general';
}

function slugify(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-') // no dots: a name of `..` or `.` must never become a path
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64) || ('skill-' + Date.now().toString(36));
}

/** A real slug needs at least one letter or digit; `.`, `..` and punctuation-only names are refused. */
function hasSlugChars(name) {
  return /[a-z0-9]/i.test(String(name || ''));
}

function oneLine(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function insideDir(dir, file) {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

/** Write `text` to `file` only if it does not exist (tmp file + hard link: EEXIST if taken, never overwrites). */
function writeFileExclusive(file, text) {
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    try { fs.linkSync(tmp, file); } catch (e) {
      if (e && e.code === 'EEXIST') throw e;
      // No hard links on this drive (FAT/exFAT, some network shares): an exclusive create still never overwrites.
      fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
}

function normText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[`*_#\[\](),;:!?]/g, ' ')
    .replace(/\.+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccard(a, b) {
  const ta = new Set(normText(a).split(' ').filter((x) => x.length >= 3));
  const tb = new Set(normText(b).split(' ').filter((x) => x.length >= 3));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

// Order-aware similarity of two normalised texts: 2·LCS(tokens) / (|a| + |b|). "use tabs not spaces" and
// "use spaces not tabs" share every word (Jaccard 1.0) but score 0.75 here, so they are kept apart.
function orderedSimilarity(na, nb) {
  const a = na.split(' ').filter(Boolean);
  const b = nb.split(' ').filter(Boolean);
  if (!a.length || !b.length) return 0;
  if (a.length * b.length > 250000) return na === nb ? 1 : 0; // two very long notes: equality only
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return (2 * prev[b.length]) / (a.length + b.length);
}

const MERGE_SIMILARITY = 0.9;
const MIN_CONTAIN_CHARS = 12;
/**
 * Whether a new note is the same fact as an existing one and should replace it: the normalised texts are equal,
 * one contains the other (both at least 12 characters, so "ok" never swallows a note), or they read the same
 * in order (similarity ≥ 0.9). Hunt 53: the bag-of-words Jaccard ≥ 0.70 merged opposite rules.
 */
function isSameFact(existingNorm, targetNorm) {
  if (!existingNorm || !targetNorm) return false;
  if (existingNorm === targetNorm) return true;
  const shorter = Math.min(existingNorm.length, targetNorm.length);
  if (shorter >= MIN_CONTAIN_CHARS && (existingNorm.includes(targetNorm) || targetNorm.includes(existingNorm))) return true;
  return orderedSimilarity(existingNorm, targetNorm) >= MERGE_SIMILARITY;
}

function readJsonSafe(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {}
  return fallback;
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (_) {}
}

/**
 * Add a categorized, deduplicated memory entry (user ~/.autobot/memory.json + optional project .akron/MEMORY.md).
 */
function addStructuredMemory({
  content,
  category = 'general',
  scope = 'user',
  cwd = null,
  memoryFile = null,
} = {}) {
  const clean = scrubPii(String(content || '')).trim();
  if (!clean) return { ok: false, error: 'Memory content is required.' };
  const cat = normalizeCategory(category);
  const mdBullet = clean.startsWith('[') ? clean : `[${cat}] ${clean}`;

  const memPath = memoryFile || path.join(store.DATA_DIR || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'))), 'memory.json');
  // Strict (hunt 61): when memory.json exists but cannot be read just now (locked by an antivirus scan), the plain
  // read gave an empty list and this save replaced every remembered note with the new one.
  let data;
  try { data = memoryFile ? readJsonSafe(memPath, { entries: [] }) : store.getMemory(true); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  const entries = Array.isArray(data.entries) ? data.entries : [];

  const targetNorm = normText(clean);
  // Hunt 53: a project-scoped entry is stamped with its project (store.memoryProjectKey), so memoryAsText can
  // keep project A's facts out of project B's chats. Without a folder the entry stays global (no key).
  const project = scope === 'project' && cwd ? store.memoryProjectKey(cwd) : '';
  const scopeOf = (e) => (e && e.scope === 'project' ? 'project' : 'user');
  const projectOf = (e) => (e && e.scope === 'project' && e.project ? String(e.project) : '');
  let deduplicated = false;
  let total = entries.length;
  for (let i = 0; i < entries.length; i++) {
    const existing = entries[i];
    // Never merge across scopes, nor across projects: the other scope's note keeps its own text and scope.
    if (scopeOf(existing) !== (scope === 'project' ? 'project' : 'user')) continue;
    if (projectOf(existing) !== project) continue;
    const rawExisting = typeof existing === 'string' ? existing : (existing && existing.content) || '';
    const strippedExisting = rawExisting.replace(/^\[[a-z-]+\]\s*/i, '');
    const existingNorm = normText(strippedExisting);
    if (isSameFact(existingNorm, targetNorm)) {
      entries[i] = {
        ...(existing && typeof existing === 'object' ? existing : {}),
        content: clean,
        category: cat,
        scope: scopeOf(existing),
        ...(project ? { project } : {}),
        ts: Date.now(),
        hits: ((existing && existing.hits) || 1) + 1,
      };
      writeJsonAtomic(memPath, { entries });
      deduplicated = true;
      break;
    }
  }
  if (!deduplicated) {
    entries.push({ content: clean, category: cat, scope, ...(project ? { project } : {}), ts: Date.now(), hits: 1 });
    const trimmed = entries.length > 500 ? entries.slice(-500) : entries;
    writeJsonAtomic(memPath, { entries: trimmed });
    total = trimmed.length;
  }

  // The project file is written on its own: a deduplicated user entry must not skip it.
  let projectMemoryPath = null;
  let warning;
  if (scope === 'project' && cwd) {
    try {
      const pm = require('./project-memory');
      const base = path.resolve(cwd);
      const dir = path.join(base, '.akron');
      const file = path.join(dir, 'MEMORY.md');
      // A cloned repo must not turn .akron or MEMORY.md into a link to a file outside the project.
      if (!pm.allowed(dir, base) || !pm.allowed(file, base) || pm.hasLinkBelow(base, file)) throw new Error('the project memory path leads outside the project');
      fs.mkdirSync(dir, { recursive: true });
      // Re-check right before writing (the folder may have just been created or swapped).
      if (!pm.allowed(file, base) || pm.hasLinkBelow(base, file)) throw new Error('the project memory path leads outside the project');
      const existingMd = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '# Project Memory\n\n';
      if (!normText(existingMd).includes(targetNorm)) {
        const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0);
        const fd = fs.openSync(file, flags, 0o644);
        try { fs.writeFileSync(fd, existingMd.replace(/\s*$/, '\n') + `- ${mdBullet}\n`, 'utf8'); } finally { fs.closeSync(fd); }
      }
      projectMemoryPath = file;
    } catch (e) {
      warning = `Saved to your memory, but the project memory file could not be written: ${(e && e.message) || e}`;
    }
  }

  const res = { ok: true, deduplicated, category: cat, content: clean, total, projectMemoryPath };
  if (warning) { res.warning = warning; res.projectWriteFailed = true; }
  return res;
}

/**
 * Extract a solved debugging / build / workflow procedure into a reusable SKILL.md on disk.
 */
function extractSkillToDisk({
  name,
  description = '',
  triggers = [],
  steps = [],
  pitfalls = [],
  verification = '',
  content = '',
  scope = 'user',
  cwd = null,
  userSkillsDir = DEFAULT_USER_SKILLS_DIR,
} = {}) {
  const rawName = oneLine(name);
  if (!rawName) return { ok: false, error: 'Skill name is required.' };
  if (!hasSlugChars(rawName)) return { ok: false, error: 'Skill name needs at least one letter or digit.' };
  const baseSlug = slugify(rawName);
  const desc = oneLine(scrubPii(String(description || `Reusable skill for ${rawName}`)));

  const sc = (v) => scrubPii(String(v == null ? '' : v));
  const triggerList = (Array.isArray(triggers) ? triggers : String(triggers || '').split(',')).map((s) => oneLine(sc(s))).filter(Boolean);
  const stepList = (Array.isArray(steps) ? steps.filter(Boolean) : (steps ? [String(steps)] : [])).map(sc);
  const pitfallList = (Array.isArray(pitfalls) ? pitfalls.filter(Boolean) : (pitfalls ? [String(pitfalls)] : [])).map(sc);

  let bodyMd = sc(content).trim();
  if (!bodyMd) {
    const parts = [`# ${scrubPii(rawName)}`, '', desc, ''];
    if (triggerList.length) {
      parts.push('## When to Use', ...triggerList.map((t) => `- ${t}`), '');
    }
    if (stepList.length) {
      parts.push('## Workflow', ...stepList.map((s, idx) => `${idx + 1}. ${s}`), '');
    }
    if (pitfallList.length) {
      parts.push('## Pitfalls & Gotchas', ...pitfallList.map((p) => `- ${p}`), '');
    }
    if (verification) {
      parts.push('## Verification', sc(verification).trim(), '');
    }
    bodyMd = parts.join('\n').trim() + '\n';
  }

  const skillsRoot = scope === 'project' && cwd
    ? path.join(path.resolve(cwd), '.claude', 'skills')
    : userSkillsDir;
  // Never overwrite an existing skill: take slug-2, slug-3, ... (final write is exclusive)
  let slug = baseSlug;
  let baseDir = '';
  let filePath = '';
  let fullDoc = '';
  for (let n = 1; ; n++) {
    if (n > 999) return { ok: false, error: 'Every skill name is already taken.' };
    slug = n === 1 ? baseSlug : `${baseSlug}-${n}`;
    baseDir = path.join(skillsRoot, slug);
    if (!insideDir(skillsRoot, baseDir)) return { ok: false, error: 'Skill name is not a safe folder name.' };
    filePath = path.join(baseDir, 'SKILL.md');
    if (fs.existsSync(filePath)) continue;

    const frontmatter = [
      '---',
      `name: ${slug}`,
      `description: ${JSON.stringify(desc)}`,
      ...(triggerList.length ? [`triggers: [${triggerList.map((t) => JSON.stringify(t)).join(', ')}]`] : []),
      '---',
      '',
    ].join('\n');

    fullDoc = frontmatter + bodyMd;
    if (bodyMd.startsWith('---')) {
      const fm = /^---[ \t]*\r?\n(?:---[ \t]*(?:\r?\n|$)|([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$))/.exec(bodyMd);
      if (fm) {
        const lines = fm[1] ? fm[1].split(/\r?\n/) : [];
        const idx = lines.findIndex((l) => /^name\s*:/i.test(l));
        if (idx >= 0) lines[idx] = `name: ${slug}`; else lines.unshift(`name: ${slug}`);
        if (!lines.some((l) => /^description\s*:/i.test(l))) lines.push(`description: ${JSON.stringify(desc)}`);
        fullDoc = `---\n${lines.join('\n')}\n---\n` + bodyMd.slice(fm[0].length);
      } // no closing marker: not a frontmatter block, keep it as body text under ours
    }
    fs.mkdirSync(baseDir, { recursive: true });
    if (!insideDir(skillsRoot, filePath)) return { ok: false, error: 'Skill path escapes the skills folder.' };
    try {
      writeFileExclusive(filePath, fullDoc);
      break;
    } catch (e) {
      // Do not leave an empty skill folder behind (rmdir refuses a non-empty one).
      try { if (baseDir !== skillsRoot) fs.rmdirSync(baseDir); } catch (_) {}
      if (e && e.code === 'EEXIST') continue; // someone else took this slug meanwhile
      throw e;
    }
  }

  // Always refresh the in-process skill cache immediately so list_skills / Skill find it without restart
  try {
    if (typeof store.invalidateSkillsCache === 'function') store.invalidateSkillsCache();
    if (scope !== 'project' && userSkillsDir === DEFAULT_USER_SKILLS_DIR && typeof store.setSkillEnabled === 'function') {
      store.setSkillEnabled(slug, true);
    }
  } catch (_) {}

  return { ok: true, slug, name: slug, scope, file: filePath, bytes: Buffer.byteLength(fullDoc, 'utf8') };
}

module.exports = {
  CATEGORIES,
  DEFAULT_USER_SKILLS_DIR,
  isSameFact,
  orderedSimilarity,
  slugify,
  hasSlugChars,
  addStructuredMemory,
  extractSkillToDisk,
};
