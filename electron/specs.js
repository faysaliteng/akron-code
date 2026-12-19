'use strict';
// Item 46c: Specs. A spec is three plain Markdown files the user and the agent both edit, kept with
// the project in .akron/specs/<name>/: requirements.md (what and why, with acceptance criteria),
// design.md (how) and tasks.md (a checkbox list the agent ticks as it implements). The Specs pane
// (src/components/chat/SpecsPane.jsx) shows and edits them; its buttons send instructions to the
// chat's agent (src/utils/specPrompts.js). Every path stays inside .akron/specs of the project.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FILES = ['requirements.md', 'design.md', 'tasks.md'];
const SPEC_DIR = path.join('.akron', 'specs');

function projectRoot(cwd) {
  const abs = path.resolve(String(cwd || ''));
  try {
    const top = execFileSync('git', require('./git-safe').safeGitArgs(['rev-parse', '--show-toplevel'], { cwd: abs }), { cwd: abs, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    if (top) return top;
  } catch (_) {}
  return abs;
}

function slugify(title) {
  return String(title || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
}

function specsDir(cwd) { return path.join(projectRoot(cwd), SPEC_DIR); }

/** The folder of one spec, refusing anything that would leave .akron/specs. */
function specPath(cwd, slug, file) {
  const s = String(slug || '');
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(s)) throw new Error('Not a spec name.');
  if (file != null && !FILES.includes(String(file))) throw new Error('A spec has only requirements.md, design.md and tasks.md.');
  const base = specsDir(cwd);
  const p = path.join(base, s, file ? String(file) : '');
  if (!path.resolve(p).startsWith(path.resolve(base) + path.sep)) throw new Error('Outside the specs folder.');
  return p;
}

/** Checkbox lines of tasks.md: `- [ ] text` / `- [x] text`, any indent, `-` `*` or `1.` bullets. */
function parseTasks(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((ln, i) => {
    const m = ln.match(/^(\s*)(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s+(.*)$/);
    if (m) out.push({ line: i, depth: Math.floor(m[1].replace(/\t/g, '  ').length / 2), done: m[2] !== ' ', text: m[3].trim() });
  });
  return out;
}

function taskCounts(text) {
  const t = parseTasks(text);
  return { total: t.length, done: t.filter((x) => x.done).length };
}

const readIf = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } };

function titleOf(req, slug) {
  const m = String(req || '').match(/^#\s+(?:Requirements:\s*)?(.+)$/m);
  return (m && m[1].trim()) || slug;
}

function list(cwd) {
  const base = specsDir(cwd);
  let names = [];
  try { names = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch (_) {}
  const specs = [];
  for (const slug of names) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) continue;
    const dir = path.join(base, slug);
    const files = {};
    let updatedAt = 0;
    let req = null;
    let tasks = null;
    for (const f of FILES) {
      const p = path.join(dir, f);
      let st = null;
      try { st = fs.statSync(p); } catch (_) {}
      files[f.replace('.md', '')] = Boolean(st);
      if (st) updatedAt = Math.max(updatedAt, st.mtimeMs);
      if (f === 'requirements.md') req = readIf(p);
      if (f === 'tasks.md') tasks = readIf(p);
    }
    specs.push({ slug, title: titleOf(req, slug), files, tasks: taskCounts(tasks), updatedAt, dir });
  }
  specs.sort((a, b) => b.updatedAt - a.updatedAt);
  return { ok: true, root: projectRoot(cwd), dir: base, specs };
}

function templates(title, idea) {
  const t = String(title).trim();
  const i = String(idea || '').trim();
  return {
    'requirements.md': `# Requirements: ${t}\n\n## Idea\n\n${i || '(Say in a few lines what this should do and why.)'}\n\n## User stories and acceptance criteria\n\n(Draft with agent, or write them here: "As a …, I want …, so that …", each with numbered WHEN … THEN … criteria.)\n`,
    'design.md': `# Design: ${t}\n\n(Draft with agent once the requirements are right: how it fits the code, components and files, data, errors, and how it is tested.)\n`,
    'tasks.md': `# Tasks: ${t}\n\n(Draft with agent once the design is right: small steps as a checkbox list, each naming the requirements it meets. The agent ticks each one as it finishes.)\n`,
  };
}

function create(cwd, { title, idea } = {}) {
  const t = String(title || '').trim();
  if (!t) return { ok: false, error: 'Give the spec a name.' };
  // A name with no Latin letters or digits ("Экспорт", "导出") has no slug of its own: it is kept
  // as the title in requirements.md and the folder is spec, spec-2, ...
  if (!/[\p{L}\p{N}]/u.test(t)) return { ok: false, error: 'Use letters or numbers in the name.' };
  let slug = slugify(t) || 'spec';
  const base = specsDir(cwd);
  let n = 2;
  const first = slug;
  while (fs.existsSync(path.join(base, slug))) { slug = `${first.slice(0, 44)}-${n}`; n += 1; }
  const dir = specPath(cwd, slug);
  fs.mkdirSync(dir, { recursive: true });
  const tpl = templates(t, idea);
  for (const f of FILES) fs.writeFileSync(path.join(dir, f), tpl[f]);
  return { ok: true, slug, title: t, dir, rel: path.join(SPEC_DIR, slug) };
}

function read(cwd, slug) {
  const dir = specPath(cwd, slug);
  if (!fs.existsSync(dir)) return { ok: false, error: 'That spec is gone.' };
  const files = {};
  for (const f of FILES) files[f.replace('.md', '')] = readIf(path.join(dir, f)) || '';
  return { ok: true, slug, title: titleOf(files.requirements, slug), dir, rel: path.join(SPEC_DIR, slug), files, tasks: parseTasks(files.tasks) };
}

function write(cwd, slug, file, text) {
  const p = specPath(cwd, slug, file);
  if (!fs.existsSync(path.dirname(p))) return { ok: false, error: 'That spec is gone.' };
  fs.writeFileSync(p, String(text == null ? '' : text));
  return { ok: true };
}

/** Tick or untick the task on `line` of tasks.md (only a checkbox line changes). */
function setTask(cwd, slug, line, done) {
  const p = specPath(cwd, slug, 'tasks.md');
  const text = readIf(p);
  if (text == null) return { ok: false, error: 'tasks.md is missing.' };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const i = Number(line);
  if (!Number.isInteger(i) || i < 0 || i >= lines.length) return { ok: false, error: 'No such task.' };
  const re = /^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\]\s+.*)$/;
  if (!re.test(lines[i])) return { ok: false, error: 'That line is not a task.' };
  lines[i] = lines[i].replace(re, (_m, a, _b, c) => `${a}${done ? 'x' : ' '}${c}`);
  const out = lines.join(eol);
  fs.writeFileSync(p, out);
  return { ok: true, tasks: parseTasks(out) };
}

module.exports = { FILES, SPEC_DIR, projectRoot, slugify, specPath, parseTasks, taskCounts, list, create, read, write, setTask, templates };
