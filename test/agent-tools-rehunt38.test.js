'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('TaskUpdate: claiming a task owned by someone else is refused unless force', () => {
  const tasks = require('../electron/tasks.js');
  const team = 'rh38';
  const c = tasks.createTask({ team_name: team, subject: 'x' });
  const id = c.task ? c.task.id : c.taskId || c.id;
  assert.equal(tasks.updateTask({ team_name: team, taskId: id, owner: 'a' }).ok, true);
  const r = tasks.updateTask({ team_name: team, taskId: id, owner: 'b' });
  assert.equal(r.ok, false);
  assert.match(r.error, /already owned by a/);
  assert.equal(tasks.updateTask({ team_name: team, taskId: id, owner: 'b', force: true }).ok, true);
  assert.equal(tasks.updateTask({ team_name: team, taskId: id, owner: null }).ok, true);
});

test('bridge safeArtifactWrite refuses a symlinked parent escaping the project', () => {
  const { safeArtifactWrite } = require('../electron/bridge-turn.js');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'rh38p-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rh38o-'));
  fs.symlinkSync(out, path.join(proj, 'link'));
  const r = safeArtifactWrite(path.join(proj, 'link', 'a.html'), 'x', proj);
  assert.equal(r.ok, false);
  assert.equal(fs.existsSync(path.join(out, 'a.html')), false);
  const ok = safeArtifactWrite(path.join(proj, 'sub', 'a.html'), 'x', proj);
  assert.equal(ok.ok, true);
});

test('Artifact is a mutating tool', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(src, /const MUTATING = new Set\(\[\s*'Bash'[^\]]*'Artifact'/);
});

test('loadSkill refuses a disabled skill', () => {
  const store = require('../electron/store.js');
  const first = store.getSkills().find((s) => s.enabled !== false);
  if (!first) return;
  assert.ok(store.loadSkill(first.name));
  store.setSkillEnabled(first.name, false);
  try { assert.equal(store.loadSkill(first.name), null); } finally { store.setSkillEnabled(first.name, true); }
});
