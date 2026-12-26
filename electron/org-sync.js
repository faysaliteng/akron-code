'use strict';
// Phase 10: skills, plugins and automations an organisation shares with its members.
//
// Org admins add them on akroncode.dev (/app/org/shared). This module fetches
// GET /api/app/org/shared (to the org's region server when it has one) and installs them, marked
// "From your organisation":
//   skill       ~/.autobot/org/skills/<slug>/SKILL.md, read-only (store.js lists the folder with
//               source 'organisation'; the Skills page shows no delete button for it)
//   plugin      the git plugin installer (plugins.installGitPlugin) as id org-<slug>
//   automation  a scheduled task org-<slug>, added PAUSED: nothing an admin publishes runs on a
//               member's computer until that member turns it on
// Anything the organisation removed (or every item, after leaving the organisation) is removed
// again. What was installed is remembered in ~/.autobot/org/state.json.

const fs = require('fs');
const os = require('os');
const path = require('path');

const home = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
const orgDir = () => path.join(home(), 'org');
const skillsDir = () => path.join(orgDir(), 'skills');
const stateFile = () => path.join(orgDir(), 'state.json');
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const MIN_INTERVAL_MS = 60 * 1000;

function readState() {
  try { const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); return s && typeof s === 'object' ? { org: s.org || null, items: s.items || {}, at: s.at || 0 } : { org: null, items: {}, at: 0 }; } catch (_) { return { org: null, items: {}, at: 0 }; }
}
function writeState(s) {
  fs.mkdirSync(orgDir(), { recursive: true });
  const tmp = stateFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, stateFile());
}

/** Only well-formed items are installed (the server validates too). (pure; tested) */
function validItem(i) {
  if (!i || typeof i !== 'object' || !SLUG.test(String(i.slug || '')) || !['skill', 'plugin', 'automation'].includes(i.kind)) return false;
  if (i.kind === 'skill') return typeof i.content === 'string' && i.content.length > 0 && Buffer.byteLength(i.content) <= 100 * 1024;
  if (i.kind === 'plugin') return /^https:\/\/[a-z0-9.-]+(:\d+)?\/[\w.~/-]+$/i.test(String(i.repo_url || '')) && !String(i.repo_url).includes('..') && (!i.ref || /^[\w][\w./-]{0,99}$/.test(i.ref));
  return typeof i.prompt === 'string' && i.prompt.trim().length > 0 && /^([\d*,/-]+ ){4}[\d*,/A-Za-z-]+$/.test(String(i.schedule || ''));
}
const keyOf = (i) => `${i.kind}:${i.slug}`;

// ---------- one kind at a time ----------
function writeSkill(i) {
  const dir = path.join(skillsDir(), i.slug);
  if (path.dirname(dir) !== skillsDir()) throw new Error('bad skill name');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  try { fs.chmodSync(file, 0o644); } catch (_) {}
  fs.writeFileSync(file, i.content, { mode: 0o644 });
  try { fs.chmodSync(file, 0o444); } catch (_) {}
  return { file };
}
function removeSkill(slug) {
  if (!SLUG.test(String(slug || ''))) return;
  const dir = path.join(skillsDir(), slug);
  try { fs.chmodSync(path.join(dir, 'SKILL.md'), 0o644); } catch (_) {}
  fs.rmSync(dir, { recursive: true, force: true });
}

async function installPlugin(i, deps, org) {
  const id = `org-${i.slug}`;
  const r = await deps.plugins.installGitPlugin({ url: i.repo_url, id, branch: i.ref || undefined, remoteOnly: true, config: { fromOrg: true, orgId: org && org.id, orgName: org && org.name } });
  if (!r || r.ok === false) throw new Error((r && r.error) || 'install failed');
  return { pluginId: r.id || id, repo: i.repo_url, ref: i.ref || null };
}
// uninstallGitPlugin returns a Promise while an install/update of that id is running: await it so a failure is
// reported, never an unhandled rejection.
async function removePlugin(rec, deps) {
  if (rec && rec.pluginId) await deps.plugins.uninstallGitPlugin(rec.pluginId);
}

function addAutomation(i, deps, org) {
  const r = deps.scheduler.create({
    taskId: `org-${i.slug}`, name: `${i.name} (from your organisation)`, description: i.description || `Shared by ${(org && org.name) || 'your organisation'}`,
    prompt: i.prompt, cron: i.schedule, enabled: false, permissionMode: 'default', notifyMode: 'all',
  });
  if (!r || !r.ok) throw new Error((r && r.error) || 'could not add the automation');
  return { taskId: r.task.id };
}
function updateAutomation(rec, i, deps, org) {
  // A changed prompt or schedule is new, unreviewed text from the admin: the automation goes back to off and
  // "default" permissions, so what the user switched on (maybe with raised permissions) never runs it unattended.
  const patch = { prompt: i.prompt, cron: i.schedule, name: `${i.name} (from your organisation)` };
  let changed = true;
  try {
    const cur = (deps.scheduler.list() || []).find((t) => t && t.id === rec.taskId);
    // Deleted on this computer meanwhile: the new version is added again (paused). Updating it failed on every
    // sync from then on ("Unknown task"), so the new version never arrived (hunt 61).
    if (!cur) return addAutomation(i, deps, org);
    changed = cur.prompt !== i.prompt || (cur.cron || cur.cronExpression || '') !== (i.schedule || '');
  } catch (_) {}
  if (changed) { patch.enabled = false; patch.permissionMode = 'default'; }
  const r = deps.scheduler.update(rec.taskId, patch);
  if (!r || r.ok === false) throw new Error((r && r.error) || 'could not update the automation');
  return rec;
}
function removeAutomation(rec, deps) {
  if (rec && rec.taskId) { try { deps.scheduler.remove(rec.taskId); } catch (_) {} }
}

async function removeItem(key, rec, deps) {
  const [kind, slug] = key.split(':');
  if (kind === 'skill') removeSkill(slug);
  else if (kind === 'plugin') await removePlugin(rec, deps);
  else if (kind === 'automation') removeAutomation(rec, deps);
}

/**
 * Brings this computer in line with the organisation's list. deps: { fetchShared, plugins, scheduler }.
 * Returns { ok, org, added, updated, removed, errors }.
 */
// One at a time: signing in starts a sync and Settings has a button for it. Two passes at once both saw "not
// installed yet" and added every shared automation twice; the first copy was in no list and never went away (hunt 61).
let running = Promise.resolve();
function sync(deps = defaultDeps(), opts = {}) {
  const p = running.then(() => syncOnce(deps, opts));
  running = p.catch(() => {});
  return p;
}
async function syncOnce(deps, { force = false } = {}) {
  const st = readState();
  if (!force && st.at && Date.now() - st.at < MIN_INTERVAL_MS) return { ok: true, skipped: true, org: st.org, added: 0, updated: 0, removed: 0, errors: [] };
  let body;
  try { body = await deps.fetchShared(); } catch (e) {
    // Signed out (401): the organisation's items go; offline: keep what is installed.
    if (e && e.status === 401) body = { org: null, items: [] };
    else return { ok: false, offline: true, org: st.org, added: 0, updated: 0, removed: 0, errors: [String((e && e.message) || e)] };
  }
  const org = body && body.org ? { id: body.org.id, name: String(body.org.name || '').slice(0, 120) } : null;
  const wanted = new Map();
  for (const i of (body && Array.isArray(body.items) ? body.items : []).slice(0, 200)) if (validItem(i)) wanted.set(keyOf(i), i);
  const out = { ok: true, org, added: 0, updated: 0, removed: 0, errors: [] };
  // A different organisation (or none any more): start clean. Counted, so the result says what went and the
  // skills list is refreshed (1.8.0 test round: leaving reported removed: 0).
  if (st.org && (!org || st.org.id !== org.id)) {
    for (const [key, rec] of Object.entries(st.items)) {
      try { await removeItem(key, rec, deps); out.removed++; } catch (e) { out.errors.push(`${key}: ${(e && e.message) || e}`); }
    }
    st.items = {};
  }
  for (const [key, rec] of Object.entries(st.items)) {
    if (wanted.has(key)) continue;
    try { await removeItem(key, rec, deps); out.removed++; } catch (e) { out.errors.push(`${key}: ${e.message}`); }
    delete st.items[key];
  }
  for (const [key, i] of wanted) {
    const rec = st.items[key];
    if (rec && rec.version === i.version && rec.id === i.id) continue;
    try {
      let installed;
      if (i.kind === 'skill') installed = writeSkill(i);
      else if (i.kind === 'plugin') {
        if (rec && (rec.repo !== i.repo_url || rec.ref !== (i.ref || null))) await removePlugin(rec, deps);
        installed = await installPlugin(i, deps, org);
      } else installed = rec && rec.taskId ? updateAutomation(rec, i, deps, org) : addAutomation(i, deps, org);
      st.items[key] = { ...installed, id: i.id, version: i.version, name: i.name };
      if (rec) out.updated++; else out.added++;
    } catch (e) { out.errors.push(`${i.name}: ${String((e && e.message) || e).slice(0, 200)}`); }
  }
  st.org = org;
  st.at = Date.now();
  writeState(st);
  // The skills list is cached by folder fingerprint: touch the folder so changed text shows at once.
  if (out.added || out.updated || out.removed) { try { const t = new Date(); fs.mkdirSync(skillsDir(), { recursive: true }); fs.utimesSync(skillsDir(), t, t); } catch (_) {} }
  return out;
}

/** What Settings shows: the organisation and what it shared. */
function status() {
  const st = readState();
  return { org: st.org, at: st.at || 0, items: Object.entries(st.items).map(([key, r]) => ({ kind: key.split(':')[0], slug: key.split(':')[1], name: r.name || key, version: r.version })) };
}

function defaultDeps() {
  return {
    fetchShared: () => require('./license').orgCall('GET', '/api/app/org/shared'),
    plugins: require('./plugins'),
    scheduler: require('./scheduler'),
  };
}

module.exports = { sync, status, validItem, skillsDir, stateFile, readState };
