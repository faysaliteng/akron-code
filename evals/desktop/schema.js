'use strict';
/**
 * Task schema for the 50-task desktop benchmark (evals/desktop/tasks.js).
 *
 * A task:
 *   id        unique kebab-case id
 *   category  calculator | textedit | finder | settings | browser | cross-app
 *   app       the app it drives (for the report)
 *   title     one line for people
 *   prompt    what an agent is asked (agent mode: --agent-cmd)
 *   fixtures  optional { files: { 'name': 'content' }, dirs: ['sub'] } made in a fresh temp dir ({dir})
 *   setup     steps always run first (open the app, a clean document…)
 *   steps     the scripted reference solution (scripted mode)
 *   check     an INDEPENDENT check of the end state: it reads the app's accessibility
 *             tree, the clipboard, a file or the local fixture server — never the steps' own output
 *   cleanup   best-effort steps after the check (close the document without saving…)
 *   timeoutMs optional, per task
 *
 * Strings may use {dir} (the task's temp folder) and {base} (the local fixture server URL).
 */

const STEP_OPS = {
  open_app: ['app'],
  open_path: ['path'],
  open_url: ['url'],
  activate: ['app'],
  ax_click: ['app'],
  click: ['x', 'y'],
  type: ['text'],
  key: ['keys'],
  wait: ['ms'],
  clipboard_write: ['text'],
  close_document: ['app'],
  quit_app: ['app'],
};

const CHECK_TYPES = {
  ax_text: ['app'],
  window_title: ['app', 'contains'],
  clipboard: [],
  file: ['path'],
  no_file: ['path'],
  server: ['key'],
  all: ['checks'],
};

const CATEGORIES = ['calculator', 'textedit', 'finder', 'settings', 'browser', 'cross-app'];

function validateStep(s, where) {
  const errs = [];
  if (!s || typeof s !== 'object') return [`${where}: step is not an object`];
  const need = STEP_OPS[s.op];
  if (!need) return [`${where}: unknown op "${s.op}"`];
  for (const k of need) if (s[k] === undefined || s[k] === '') errs.push(`${where}: ${s.op} needs "${k}"`);
  if (s.op === 'ax_click' && !s.query && !s.role) errs.push(`${where}: ax_click needs query or role`);
  if (s.op === 'wait' && !(Number(s.ms) > 0 && Number(s.ms) <= 30000)) errs.push(`${where}: wait ms must be 1–30000`);
  return errs;
}

function validateCheck(c, where) {
  if (!c || typeof c !== 'object') return [`${where}: check is not an object`];
  const need = CHECK_TYPES[c.type];
  if (!need) return [`${where}: unknown check type "${c.type}"`];
  const errs = [];
  for (const k of need) if (c[k] === undefined || c[k] === '') errs.push(`${where}: ${c.type} check needs "${k}"`);
  if (c.type === 'all') {
    if (!Array.isArray(c.checks) || !c.checks.length) errs.push(`${where}: all needs a non-empty checks list`);
    else c.checks.forEach((cc, i) => errs.push(...validateCheck(cc, `${where}.checks[${i}]`)));
  }
  if (['ax_text', 'clipboard', 'server'].includes(c.type) && c.equals === undefined && c.contains === undefined && c.number === undefined && c.matches === undefined) {
    errs.push(`${where}: ${c.type} check needs equals, contains, number or matches`);
  }
  return errs;
}

/** All problems with one task ([] when it is valid). */
function validateTask(t) {
  const errs = [];
  if (!t || typeof t !== 'object') return ['task is not an object'];
  const id = t.id || '?';
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(String(t.id || ''))) errs.push(`${id}: id must be kebab-case`);
  if (!CATEGORIES.includes(t.category)) errs.push(`${id}: unknown category "${t.category}"`);
  for (const k of ['app', 'title', 'prompt']) if (!String(t[k] || '').trim()) errs.push(`${id}: missing ${k}`);
  for (const list of ['setup', 'steps', 'cleanup']) {
    if (t[list] === undefined) continue;
    if (!Array.isArray(t[list])) { errs.push(`${id}: ${list} must be a list`); continue; }
    t[list].forEach((s, i) => errs.push(...validateStep(s, `${id}.${list}[${i}]`)));
  }
  if (!Array.isArray(t.steps) || !t.steps.length) errs.push(`${id}: needs scripted steps`);
  errs.push(...validateCheck(t.check, `${id}.check`));
  if (t.fixtures !== undefined) {
    const f = t.fixtures;
    if (!f || typeof f !== 'object') errs.push(`${id}: fixtures must be an object`);
    else {
      for (const name of Object.keys(f.files || {})) if (name.includes('..') || name.startsWith('/')) errs.push(`${id}: fixture file "${name}" must stay inside {dir}`);
      for (const name of f.dirs || []) if (String(name).includes('..') || String(name).startsWith('/')) errs.push(`${id}: fixture dir "${name}" must stay inside {dir}`);
    }
  }
  if (t.timeoutMs !== undefined && !(Number(t.timeoutMs) >= 1000 && Number(t.timeoutMs) <= 300000)) errs.push(`${id}: timeoutMs must be 1000–300000`);
  return errs;
}

/** Problems with the whole suite: each task plus duplicate ids. */
function validateSuite(tasks) {
  const errs = [];
  if (!Array.isArray(tasks)) return ['tasks must be a list'];
  const seen = new Set();
  for (const t of tasks) {
    errs.push(...validateTask(t));
    if (t && t.id) {
      if (seen.has(t.id)) errs.push(`${t.id}: duplicate id`);
      seen.add(t.id);
    }
  }
  return errs;
}

module.exports = { STEP_OPS, CHECK_TYPES, CATEGORIES, validateStep, validateCheck, validateTask, validateSuite };
