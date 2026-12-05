'use strict';
/**
 * Plan item 46j — desktop Record & Replay: the step model, the skill files and
 * replay planning. Same shape as browser-skills.js (record → steps → saved
 * skill → replay), for any Mac app instead of the built-in browser.
 *
 * A step is one thing the user did: { action: click | type | key | scroll,
 * app, window, element: { role, subrole, name, path } | null, point }. Clicks
 * keep the accessibility element under the pointer; the screen point is only a
 * fallback for controls macOS does not describe. Text typed into a secure
 * (password) field is never kept: the step holds SECRET_MARK and replay asks
 * for it. Typed text can be turned into a parameter ({{customer}}).
 *
 * Skills live with the user's other skills: <AUTOBOT_HOME>/skills/<slug>/
 * SKILL.md (plain description and the steps, for the agent) + steps.json.
 *
 * Everything here is pure or file-only; the desktop itself is reached through
 * an injected driver (desktop-recorder.js builds the real one on computer.js).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const KIND = 'desktop-workflow';
const SECRET_MARK = '[secret typed]';
const ACTIONS = ['click', 'type', 'key', 'scroll'];
const MAX_STEPS = 200;
const MAX_TEXT = 4000;
const MAC_ONLY = 'Desktop Record & Replay works on macOS only for now. It is not available on Windows or Linux yet.';
const REPLAY_TOOL = 'mcp__computer__replay_desktop_skill';

function skillsDir() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'skills');
}

function slugify(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64) || 'desktop-workflow';
}

function clip(s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n); }

const PARAM_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
function paramName(raw) {
  const n = String(raw || '').trim().toLowerCase().replace(/[{}]/g, '').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  const withLetter = /^[a-z]/.test(n) ? n : (n ? `p_${n}` : '');
  return PARAM_NAME_RE.test(withLetter.slice(0, 32)) ? withLetter.slice(0, 32) : '';
}

/** A secure (password) field, by what macOS says about it. */
function isSecureElement(el) {
  if (!el || typeof el !== 'object') return false;
  if (el.secure === true) return true;
  return /securetextfield/i.test(String(el.subrole || '')) || /secure/i.test(String(el.roleDescription || ''));
}

function normalizeElement(el) {
  if (!el || typeof el !== 'object') return null;
  const out = {
    role: clip(el.role, 60),
    subrole: clip(el.subrole, 60),
    name: clip(el.name || el.title || el.description || el.identifier || el.help, 160),
    identifier: clip(el.identifier, 120),
    path: (Array.isArray(el.path) ? el.path : []).slice(0, 24).map((p) => ({ role: clip(p && p.role, 40), index: Math.max(0, Number(p && p.index) || 0) })),
  };
  if (isSecureElement(el)) out.secure = true;
  if (el.frame && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(Number(el.frame[k])))) {
    out.frame = { x: Math.round(el.frame.x), y: Math.round(el.frame.y), width: Math.round(el.frame.width), height: Math.round(el.frame.height) };
  }
  return out.role || out.name || out.path.length ? out : null;
}

function normalizePoint(p) {
  if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) return null;
  return { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) };
}

let idSeq = 0;
function newStepId() { idSeq = (idSeq + 1) % 1e6; return `s${Date.now().toString(36)}${idSeq.toString(36)}`; }

/**
 * Clean one recorded or edited step. Secret text never survives this: a step
 * typed into a secure field keeps SECRET_MARK, whatever text came with it.
 */
function normalizeStep(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const action = String(r.action || '').toLowerCase();
  if (!ACTIONS.includes(action)) throw new Error(`Unknown step action "${r.action}". Use click, type, key or scroll.`);
  const step = {
    id: clip(r.id, 40) || newStepId(),
    action,
    app: clip(r.app, 120),
    window: clip(r.window, 200),
    element: normalizeElement(r.element),
    point: normalizePoint(r.point),
  };
  if (action === 'type') {
    const secret = r.secret === true || isSecureElement(r.element) || String(r.text || '') === SECRET_MARK;
    if (secret) {
      step.secret = true;
      step.text = SECRET_MARK;
    } else {
      step.text = String(r.text == null ? '' : r.text).slice(0, MAX_TEXT);
      const pn = paramName(r.param);
      if (pn) { step.param = pn; step.text = `{{${pn}}}`; if (r.example != null) step.example = String(r.example).slice(0, 200); }
      if (r.replace === true) step.replace = true;
    }
  }
  if (action === 'key') step.keys = clip(r.keys || r.key, 60);
  if (action === 'scroll') {
    step.direction = ['up', 'down', 'left', 'right'].includes(String(r.direction)) ? String(r.direction) : 'down';
    step.amount = Math.max(1, Math.min(Number(r.amount) || 3, 30));
  }
  if (r.note) step.note = clip(r.note, 200);
  return step;
}

function normalizeSteps(list) {
  return (Array.isArray(list) ? list : []).slice(0, MAX_STEPS).map(normalizeStep);
}

/** Turn a type step's text into {{name}}; the recorded text stays as the example. */
function markParameter(step, name) {
  const s = normalizeStep(step);
  if (s.action !== 'type') throw new Error('Only typed text can be a parameter.');
  if (s.secret) throw new Error('A secret is asked for at every replay; it cannot be a parameter.');
  const pn = paramName(name);
  if (!pn) throw new Error('A parameter name uses letters, digits and _ (for example customer).');
  const example = s.param ? s.example : s.text;
  return normalizeStep({ ...s, param: pn, example: example == null ? '' : example });
}

function unmarkParameter(step) {
  const s = normalizeStep(step);
  if (s.action !== 'type' || !s.param) return s;
  const { param, example, ...rest } = s;
  return normalizeStep({ ...rest, text: example || '' });
}

/** Every parameter the steps need: marked ones first, then any {{name}} written into text by hand. */
function paramNames(steps) {
  const out = [];
  const add = (n) => { const p = paramName(n); if (p && !out.includes(p)) out.push(p); };
  for (const s of steps || []) if (s && s.param) add(s.param);
  for (const s of steps || []) {
    if (!s || s.action !== 'type' || s.secret) continue;
    for (const m of String(s.text || '').matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g)) add(m[1]);
  }
  return out;
}

function fillParams(text, params) {
  return String(text || '').replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (_, n) => {
    const v = params[paramName(n)];
    return v == null ? '' : String(v);
  });
}

function targetWords(step) {
  const el = step.element;
  if (el && (el.name || el.role)) {
    const role = String(el.role || '').replace(/^AX/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    return el.name ? `${role || 'control'} "${el.name}"` : `the ${role || 'control'}`;
  }
  if (step.point) return `the point (${step.point.x}, ${step.point.y})`;
  return 'the focused field';
}

/** One step in plain words, for the review screen and SKILL.md. */
function describeStep(step) {
  const where = step.app ? `In ${step.app}${step.window ? ` (window "${step.window}")` : ''}: ` : '';
  if (step.action === 'click') return `${where}click ${targetWords(step)}.`;
  if (step.action === 'type') {
    if (step.secret) return `${where}type a secret into ${targetWords(step)} (asked for at every replay, never saved).`;
    const what = step.param ? `the {{${step.param}}} value` : `"${clip(step.text, 80)}"`;
    return `${where}${step.replace ? 'replace the text in' : 'type into'} ${targetWords(step)}: ${what}.`;
  }
  if (step.action === 'key') return `${where}press ${step.keys || '(no key set)'}.`;
  return `${where}scroll ${step.direction} ${step.amount} at ${targetWords(step)}.`;
}

function normalizeSkill(skill) {
  const s = skill && typeof skill === 'object' ? skill : {};
  const title = clip(s.title || s.name, 80) || 'Desktop workflow';
  const steps = normalizeSteps(s.steps);
  const params = paramNames(steps).map((n) => {
    const from = steps.find((x) => x.param === n);
    return from && from.example ? { name: n, example: from.example } : { name: n };
  });
  return {
    kind: KIND,
    version: 1,
    name: slugify(s.slug || s.name || title),
    title,
    description: clip(s.description, 400),
    platform: 'darwin',
    createdAt: s.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    params,
    steps,
  };
}

function appsOf(steps) {
  return [...new Set((steps || []).map((s) => s.app).filter(Boolean))];
}

function skillDescription(skill) {
  const apps = appsOf(skill.steps);
  const base = skill.description || `Recorded desktop workflow "${skill.title}"`;
  return `${base.replace(/[.\s]+$/, '')}. Replays ${skill.steps.length} recorded step${skill.steps.length === 1 ? '' : 's'}${apps.length ? ` in ${apps.join(', ')}` : ''} on this Mac.`;
}

/** SKILL.md: plain words for the agent and the user; steps.json holds the exact data. */
function buildSkillMarkdown(skillIn) {
  const skill = normalizeSkill(skillIn);
  const call = JSON.stringify({ name: skill.name, params: Object.fromEntries(skill.params.map((p) => [p.name, '…'])) });
  const lines = [
    '---',
    `name: ${skill.name}`,
    `description: ${JSON.stringify(skillDescription(skill))}`,
    `kind: ${KIND}`,
    '---',
    '',
    `# ${skill.title}`,
    '',
    skill.description || 'A workflow the user showed Akron once on this Mac.',
    '',
    `Run it with the \`${REPLAY_TOOL}\` tool: \`${call}\`. Ask the user for every parameter before you run it. Akron asks the user's permission before it controls the Mac, finds each control by its accessibility name first, asks for any secret itself, and stops at the first step it cannot find. macOS only.`,
    '',
    '## Parameters',
    '',
    ...(skill.params.length
      ? skill.params.map((p) => `- \`{{${p.name}}}\`${p.example ? ` (recorded as "${clip(p.example, 60)}")` : ''}`)
      : ['None.']),
    '',
    '## Steps',
    '',
    ...skill.steps.map((s, i) => `${i + 1}. ${describeStep(s)}`),
    '',
    'The exact step data (accessibility role, name and path; screen point as a fallback) is in steps.json next to this file.',
    '',
  ];
  return lines.join('\n');
}

function folderFor(slug, dir) { return path.join(dir, slugify(slug)); }

function readStepsFile(folder) {
  const f = path.join(folder, 'steps.json');
  if (!fs.existsSync(f)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    return j && j.kind === KIND ? j : null;
  } catch (_) { return null; }
}

/**
 * Write <dir>/<slug>/SKILL.md + steps.json. Refuses to overwrite another skill
 * (or an existing workflow unless opts.overwrite), and removes the old folder
 * when a workflow is renamed (opts.previousName).
 */
function saveDesktopSkill(skillIn, opts = {}) {
  const dir = opts.dir || skillsDir();
  const skill = normalizeSkill(skillIn);
  if (!skill.steps.length) return { ok: false, error: 'There are no steps to save.' };
  const leaked = skill.steps.find((s) => s.action === 'type' && s.secret && s.text !== SECRET_MARK);
  if (leaked) return { ok: false, error: 'A secret step still holds text; it was not saved.' };
  const folder = folderFor(skill.name, dir);
  const prev = opts.previousName ? slugify(opts.previousName) : '';
  if (fs.existsSync(folder)) {
    const existing = readStepsFile(folder);
    if (!existing) return { ok: false, exists: true, error: `A different skill is already called "${skill.name}". Pick another name.` };
    if (!opts.overwrite && prev !== skill.name) return { ok: false, exists: true, error: `A desktop workflow called "${skill.name}" already exists. Pick another name or replace it.` };
    if (existing.createdAt) skill.createdAt = existing.createdAt;
  }
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(folder, 'steps.json'), JSON.stringify(skill, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(path.join(folder, 'SKILL.md'), buildSkillMarkdown(skill), { encoding: 'utf8', mode: 0o600 });
  if (prev && prev !== skill.name) deleteDesktopSkill(prev, { dir });
  return { ok: true, name: skill.name, folder, file: path.join(folder, 'SKILL.md'), skill };
}

function loadDesktopSkill(name, opts = {}) {
  const dir = opts.dir || skillsDir();
  const j = readStepsFile(folderFor(name, dir));
  if (!j) return null;
  try { return { ...normalizeSkill(j), createdAt: j.createdAt || '', updatedAt: j.updatedAt || '' }; } catch (_) { return null; }
}

function listDesktopSkills(opts = {}) {
  const dir = opts.dir || skillsDir();
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir).sort()) {
    const j = readStepsFile(path.join(dir, e));
    if (!j) continue;
    try {
      const s = normalizeSkill(j);
      out.push({ name: s.name, title: s.title, description: s.description, apps: appsOf(s.steps), steps: s.steps.length, params: s.params, secrets: s.steps.filter((x) => x.secret).length, updatedAt: j.updatedAt || '' });
    } catch (_) {}
  }
  return out;
}

/** Removes only the files this feature writes, then the folder if it is empty. */
function deleteDesktopSkill(name, opts = {}) {
  const dir = opts.dir || skillsDir();
  const folder = folderFor(name, dir);
  if (!readStepsFile(folder)) return { ok: false, error: `No desktop workflow called "${slugify(name)}".` };
  for (const f of ['SKILL.md', 'steps.json']) { try { fs.unlinkSync(path.join(folder, f)); } catch (_) {} }
  try { if (!fs.readdirSync(folder).length) fs.rmdirSync(folder); } catch (_) {}
  return { ok: true, name: slugify(name) };
}

/**
 * What a replay will do, before it touches anything: mac only, every parameter
 * given, which steps need a secret. Pure.
 */
function planReplay(skillIn, { params = {}, platform = process.platform } = {}) {
  if (platform !== 'darwin') return { ok: false, error: MAC_ONLY };
  let skill;
  try { skill = normalizeSkill(skillIn); } catch (e) { return { ok: false, error: e.message }; }
  if (!skill.steps.length) return { ok: false, error: 'This workflow has no steps.' };
  const given = {};
  for (const [k, v] of Object.entries(params || {})) { const n = paramName(k); if (n) given[n] = v; }
  const names = paramNames(skill.steps);
  const missing = names.filter((n) => given[n] == null || String(given[n]) === '');
  if (missing.length) {
    return { ok: false, missingParams: missing, error: `Fill in ${missing.map((n) => `{{${n}}}`).join(', ')} before running "${skill.title}".` };
  }
  const ops = skill.steps.map((s, i) => ({
    index: i,
    step: s,
    text: s.action === 'type' && !s.secret ? fillParams(s.text, given) : undefined,
    words: describeStep(s),
  }));
  return {
    ok: true,
    name: skill.name,
    title: skill.title,
    total: ops.length,
    secretSteps: ops.filter((o) => o.step.secret).map((o) => ({ index: o.index, id: o.step.id, words: o.words })),
    ops,
  };
}

function nearest(items, pt) {
  if (!pt || items.length < 2) return items[0] || null;
  const d = (i) => ((Number(i.centerX) - pt.x) ** 2) + ((Number(i.centerY) - pt.y) ** 2);
  return [...items].sort((a, b) => d(a) - d(b))[0];
}

/**
 * Pick the live control for a recorded step from accessibility results
 * ({ role, title, value, centerX, centerY, x, y, width, height }). Same role,
 * exact name first, then a name that contains it; ties go to the one nearest
 * the recorded point. An unnamed control must still sit under the recorded
 * point. Null when nothing fits — replay then stops instead of guessing. Pure.
 */
function pickElement(items, step) {
  const el = (step && step.element) || {};
  const role = String(el.role || '').toLowerCase();
  const name = String(el.name || '').trim().toLowerCase();
  const pt = step && step.point;
  let pool = (Array.isArray(items) ? items : []).filter((i) => i && Number(i.width) > 0 && Number(i.height) > 0);
  if (role) pool = pool.filter((i) => String(i.role || '').toLowerCase() === role);
  if (!pool.length) return null;
  if (!name) {
    if (!pt) return null;
    const under = pool.filter((i) => pt.x >= i.x && pt.x <= i.x + i.width && pt.y >= i.y && pt.y <= i.y + i.height);
    return nearest(under, pt);
  }
  const exact = pool.filter((i) => [i.title, i.value].some((v) => String(v || '').trim().toLowerCase() === name));
  if (exact.length) return nearest(exact, pt);
  const contains = pool.filter((i) => [i.title, i.value].some((v) => String(v || '').toLowerCase().includes(name)));
  return nearest(contains, pt);
}

function stopMessage(op, total, why) {
  return `Stopped at step ${op.index + 1} of ${total}: ${why} Nothing after this step ran. (${op.words})`;
}

/**
 * Run a plan through a desktop driver:
 *   activate(app), find(step) → { found, x, y, how }, click(x, y),
 *   type(text, { secret }), key(keys), scroll(direction, amount, x, y), wait(ms)
 * hooks.secretFor(op) → string to type, { typedByUser: true }, or null to stop.
 * Stops at the first step it cannot do, with a message that says which and why.
 */
async function runReplay(plan, driver, hooks = {}) {
  if (!plan || !plan.ok) return { ok: false, error: (plan && plan.error) || 'Nothing to replay.', results: [] };
  const total = plan.total;
  const results = [];
  let lastApp = '';
  const fail = (op, why) => ({ ok: false, failedAtStep: op.index, stepsRun: op.index, error: stopMessage(op, total, why), results });
  for (const op of plan.ops) {
    const s = op.step;
    if (hooks.signal && hooks.signal.aborted) return { ok: false, stopped: true, stepsRun: op.index, error: `Stopped before step ${op.index + 1} of ${total}.`, results };
    if (typeof hooks.onProgress === 'function') { try { hooks.onProgress({ index: op.index, total, words: op.words }); } catch (_) {} }
    if (s.app && s.app !== lastApp) {
      try { await driver.activate(s.app); } catch (e) { return fail(op, `could not bring ${s.app} forward (${(e && e.message) || e}).`); }
      lastApp = s.app;
    }
    let target = null;
    const needsTarget = s.action === 'click' || (s.element && (s.action === 'type' || s.action === 'scroll'));
    if (needsTarget) {
      try { target = await driver.find(s); } catch (e) { target = { found: false, error: (e && e.message) || String(e) }; }
      if (!target || !target.found) {
        const why = target && target.error ? ` (${target.error})` : '';
        return fail(op, `could not find ${targetWords(s)}${s.app ? ` in ${s.app}` : ''}${why}.`);
      }
    }
    try {
      if (s.action === 'click') {
        await driver.click(target.x, target.y);
      } else if (s.action === 'type') {
        if (target) await driver.click(target.x, target.y);
        let text = op.text;
        if (s.secret) {
          const got = typeof hooks.secretFor === 'function' ? await hooks.secretFor(op) : null;
          if (got == null || got === '') return fail(op, 'the secret for this field was not given.');
          if (typeof got === 'object' && got.typedByUser) { results.push({ step: op.index, action: s.action, ok: true, how: 'typed by you' }); await driver.wait(300); continue; }
          text = String(got);
        }
        if (s.replace) await driver.key('cmd+a');
        await driver.type(text, { secret: !!s.secret });
      } else if (s.action === 'key') {
        if (!s.keys) return fail(op, 'the step has no key set.');
        await driver.key(s.keys);
      } else if (s.action === 'scroll') {
        const at = target || s.point || {};
        await driver.scroll(s.direction, s.amount, at.x, at.y);
      }
    } catch (e) {
      return fail(op, `${(e && e.message) || e}`);
    }
    results.push({ step: op.index, action: s.action, ok: true, how: target ? target.how : undefined });
    await driver.wait(400);
  }
  return { ok: true, stepsRun: total, results, summary: `Replayed all ${total} step${total === 1 ? '' : 's'} of "${plan.title}".` };
}

module.exports = {
  KIND, SECRET_MARK, ACTIONS, MAC_ONLY, REPLAY_TOOL,
  skillsDir, slugify, paramName, isSecureElement,
  normalizeStep, normalizeSteps, normalizeSkill, markParameter, unmarkParameter, paramNames, fillParams,
  describeStep, buildSkillMarkdown, saveDesktopSkill, loadDesktopSkill, listDesktopSkills, deleteDesktopSkill,
  planReplay, pickElement, runReplay,
};
