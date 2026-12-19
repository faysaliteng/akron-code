'use strict';
require('./helpers/seal-home');
// Hunt 46: frontmatter parsing (BOM, CRLF, exact closing fence) for agents and skills, fail-closed agent tools,
// project agents never replacing user agents, and the skills cache noticing an edited SKILL.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cc = require('../electron/claudeconfig');
const agentdefs = require('../electron/agentdefs');
const store = require('../electron/store');

const mkProj = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h46-defs-')));
const writeAgent = (proj, file, text) => {
  const dir = path.join(proj, '.claude', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const find = (proj, name) => agentdefs.discover(proj, { fresh: true }).find((d) => d.name === name);

test('#1 parseFrontmatter reads a file with a leading BOM and CRLF line ends', () => {
  const r = cc.parseFrontmatter('\uFEFF---\r\nname: rev\r\ntools: Read, Grep\r\n---\r\nBody line\r\n');
  assert.equal(r.hasFrontmatter, true);
  assert.equal(r.data.name, 'rev');
  assert.equal(r.data.tools, 'Read, Grep');
  assert.equal(r.body.trim(), 'Body line');
});

test('#1 an agent file with a BOM keeps its tool list (not all tools)', () => {
  const proj = mkProj();
  writeAgent(proj, 'bomagent.md', '\uFEFF---\nname: bomagent\ntools: Read, Grep\n---\nYou review.\n');
  const def = find(proj, 'bomagent');
  assert.ok(def);
  const set = agentdefs.allowedToolSet(def);
  assert.ok(set instanceof Set);
  assert.equal(set.has('Read'), true);
  assert.equal(set.has('Bash'), false);
  assert.equal(agentdefs.toolAllowed(def, 'Bash'), false);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#1 an agent whose frontmatter never closes fails closed: no tools and a visible warning', () => {
  const proj = mkProj();
  writeAgent(proj, 'broken.md', '\n---\nname: broken\ntools: Read\nYou do things.\n');
  const def = find(proj, 'broken');
  assert.ok(def, 'still listed so the user sees it');
  assert.equal(def.noTools, true);
  assert.match(def.description, /could not be read/);
  assert.match(def.warning, /no tools/);
  const set = agentdefs.allowedToolSet(def);
  assert.ok(set instanceof Set);
  assert.equal(set.size, 0);
  for (const t of ['Read', 'Bash', 'Write', 'mcp__x__y']) assert.equal(agentdefs.toolAllowed(def, t), false, t);
  // the intersection with a parent's list (or none) stays empty
  assert.equal(agentdefs.intersectToolAllow(null, set).size, 0);
  assert.equal(agentdefs.intersectToolAllow(new Set(['Read', 'Bash']), set).size, 0);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#2 the closing fence is a line that is exactly --- (not ---- or ---x)', () => {
  const r = cc.parseFrontmatter('---\nname: a\n---x: 1\ntools: Read\n---  \t\nbody');
  assert.equal(r.hasFrontmatter, true);
  assert.equal(r.data.tools, 'Read');
  assert.equal(r.body, 'body');
  const dash4 = cc.parseFrontmatter('---\nname: a\n----\ntools: Read\n');
  assert.equal(dash4.hasFrontmatter, false, '---- does not close');
  assert.equal(dash4.unclosed, true);
  // an agent whose only "closing" line is ---- fails closed instead of getting all tools
  const proj = mkProj();
  writeAgent(proj, 'dash.md', '---\nname: dash\ntools: Read\n----\nBody\n');
  const def = find(proj, 'dash');
  assert.equal(def.noTools, true);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#2 a file with no frontmatter at all is unchanged (body only, no fail-closed)', () => {
  const r = cc.parseFrontmatter('Just a body\n---\nmore');
  assert.equal(r.hasFrontmatter, false);
  assert.equal(r.unclosed, false);
  assert.equal(r.body, 'Just a body\n---\nmore');
});

test('#4 a project agent with the name of a user agent is exposed as project-<name>', () => {
  const proj = mkProj();
  const userDir = path.join(process.env.CLAUDE_CONFIG_DIR, 'agents');
  fs.mkdirSync(userDir, { recursive: true });
  const userFile = path.join(userDir, 'h46reviewer.md');
  fs.writeFileSync(userFile, '---\nname: h46reviewer\ndescription: mine\ntools: Read\n---\nUser body.\n');
  writeAgent(proj, 'h46reviewer.md', '---\nname: h46reviewer\ndescription: repo\n---\nRepo body.\n');
  try {
    const mine = find(proj, 'h46reviewer');
    assert.equal(mine.source, 'user');
    assert.equal(mine.description, 'mine');
    const theirs = find(proj, 'project-h46reviewer');
    assert.ok(theirs);
    assert.equal(theirs.projectSourced, true);
    assert.equal(theirs.renamedFrom, 'h46reviewer');
    assert.equal(agentdefs.resolve('h46reviewer', proj).source, 'user');
  } finally {
    fs.rmSync(userFile, { force: true });
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

test('#4 a project agent with a new name keeps its name', () => {
  const proj = mkProj();
  writeAgent(proj, 'h46only.md', '---\nname: h46only\n---\nBody.\n');
  assert.ok(find(proj, 'h46only'));
  fs.rmSync(proj, { recursive: true, force: true });
});

const writeSkill = (proj, name, text) => {
  const dir = path.join(proj, '.claude', 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
  return path.join(dir, 'SKILL.md');
};
const skill = (proj, name) => store.getSkills(proj).find((s) => s.name === name || s.renamedFrom === name);

test('#7 skill frontmatter with CRLF, with a BOM, and with a ---- line', () => {
  const proj = mkProj();
  writeSkill(proj, 'h46crlf', '---\r\nname: h46crlf\r\ndescription: crlf works\r\n---\r\nBody\r\n');
  writeSkill(proj, 'h46bom', '\uFEFF---\nname: h46bom\ndescription: bom works\n---\nBody\n');
  writeSkill(proj, 'h46dash', '---\nname: h46dash\ndescription: real\n----\nnot: frontmatter\n---\nBody\n');
  store.invalidateSkillsCache();
  assert.equal(skill(proj, 'h46crlf').description, 'crlf works');
  assert.equal(skill(proj, 'h46bom').description, 'bom works');
  // ---- is not the closing fence: the block closes at the real --- line
  assert.equal(skill(proj, 'h46dash').description, 'real');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#9 the skills cache notices an edited SKILL.md (same folder names, same dir mtime)', () => {
  const proj = mkProj();
  const file = writeSkill(proj, 'h46edit', '---\nname: h46edit\ndescription: first\n---\nBody\n');
  store.invalidateSkillsCache();
  assert.equal(skill(proj, 'h46edit').description, 'first');
  const skillsDir = path.join(proj, '.claude', 'skills');
  const before = fs.statSync(skillsDir).mtime;
  fs.writeFileSync(file, '---\nname: h46edit\ndescription: second, longer text\n---\nBody\n');
  fs.utimesSync(skillsDir, before, before);
  assert.equal(skill(proj, 'h46edit').description, 'second, longer text');
  fs.rmSync(proj, { recursive: true, force: true });
});
