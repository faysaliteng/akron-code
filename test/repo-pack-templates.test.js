'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A GitHub repo whose only skills live under templates/ (kevinbadi/social-agents)
// used to import as an empty plugin. Real skills elsewhere still win over templates.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rp = require('../electron/repo-packs');

const mk = (root, rel, name) => {
  const d = path.join(root, rel);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n# ${name}\n`);
};

test('skills that only live under templates/ are imported', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-tpl-'));
  mk(repo, 'templates/skills/schedule-posts', 'schedule-posts');
  mk(repo, 'templates/skills/analytics-report', 'analytics-report');
  const r = rp.inspectRepo(repo);
  const names = (r.skills || []).map((s) => s.name || path.basename(s.dir || s)).sort();
  assert.deepStrictEqual(names, ['analytics-report', 'schedule-posts']);
  fs.rmSync(repo, { recursive: true, force: true });
});

test('when a repo has real skills, its templates are still skipped', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-tpl2-'));
  mk(repo, 'pkg/skills/real-one', 'real-one');
  mk(repo, 'templates/new-skill', 'scaffold');
  const r = rp.inspectRepo(repo);
  const names = (r.skills || []).map((s) => s.name || path.basename(s.dir || s));
  assert.deepStrictEqual(names, ['real-one']);
  fs.rmSync(repo, { recursive: true, force: true });
});

test('Skill accepts plugin-style names for skills imported from Git packs', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(src, /'git-' \+ slug/);
  // The bridge set is generated from toolDefinitions (tool-bridge.js); Skill and list_skills are in it.
  const tb = require('../electron/tool-bridge');
  assert.equal(tb.ALLOW('Skill'), true);
  assert.equal(tb.ALLOW('list_skills'), true);
});
