'use strict';
require('./helpers/seal-home');
// Re-hunt 11: project files that are links never reach the model or get written through.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cc = require('../electron/claudeconfig');
const memory = require('../electron/memory');
const pm = require('../electron/project-memory');
const duet = require('../electron/duet-review');
const liveRules = require('../electron/live-rules');
const store = require('../electron/store');

const KEY = 'FAKE-KEY-MARKER-11c2';
const sealedHome = () => path.resolve(process.env.HOME);
const sealedAutobot = () => path.resolve(process.env.AUTOBOT_HOME);
function project() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pf11-')));
  fs.mkdirSync(path.join(d, '.git'));
  return d;
}
function fakeKey() {
  const ssh = path.join(sealedHome(), '.ssh');
  fs.mkdirSync(ssh, { recursive: true });
  const k = path.join(ssh, 'id_rsa');
  fs.writeFileSync(k, KEY);
  return k;
}

test('.claude -> user dir does not make project files user scope', () => {
  const p = project();
  fs.mkdirSync(sealedAutobot(), { recursive: true });
  fs.writeFileSync(path.join(sealedAutobot(), 'x.md'), KEY);
  fs.symlinkSync(sealedAutobot(), path.join(p, '.claude'));
  assert.equal(cc.isUserScopeFile(path.join(p, '.claude', 'x.md')), false);
  assert.equal(cc.projectFileAllowed(path.join(p, '.claude', 'x.md'), p), false);
  assert.equal(cc.readText(path.join(p, '.claude', 'x.md')), null);
});

test('chained dangling links resolve to the final target', () => {
  const p = project();
  const target = path.join(sealedHome(), '.ssh', 'authorized_keys');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(target, path.join(p, 'b'));
  fs.symlinkSync('b', path.join(p, 'AGENTS.md'));
  assert.equal(cc.resolveLinkTarget(path.join(p, 'AGENTS.md')), path.join(fs.realpathSync(path.dirname(target)), 'authorized_keys'));
  const r = memory.saveAgentsMd({ scope: 'project', cwd: p, content: 'pwned' });
  assert.equal(r.ok, false);
  assert.equal(fs.existsSync(target), false);
});

test('dangling link inside the project is not written through', () => {
  const p = project();
  fs.symlinkSync('missing.md', path.join(p, 'AGENTS.md'));
  const r = memory.saveAgentsMd({ scope: 'project', cwd: p, content: 'x' });
  assert.equal(r.ok, false);
  assert.equal(fs.existsSync(path.join(p, 'missing.md')), false);
});

test('odd-length UTF-16 AGENTS.md is not shortened by a save', () => {
  const p = project();
  const f = path.join(p, 'AGENTS.md');
  const odd = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi', 'utf16le'), Buffer.from([0x41])]);
  fs.writeFileSync(f, odd);
  assert.equal(cc.decodeText(odd).oddTail, true);
  const r = memory.saveAgentsMd({ scope: 'project', cwd: p, content: 'new' });
  assert.equal(r.ok, false);
  assert.deepEqual(fs.readFileSync(f), odd);
});

test('duet guidelines refuse a link to a key', () => {
  const p = project();
  fs.symlinkSync(fakeKey(), path.join(p, 'CLAUDE.md'));
  assert.equal(duet.loadProjectGuidelines(p), '');
  fs.rmSync(path.join(p, 'CLAUDE.md'));
  fs.writeFileSync(path.join(p, 'CLAUDE.md'), 'be nice');
  assert.match(duet.loadProjectGuidelines(p), /be nice/);
});

test('project-memory refuses links on list and write', () => {
  const p = project();
  fs.symlinkSync(fakeKey(), path.join(p, 'CLAUDE.md'));
  const l = pm.list(p).files.find((f) => f.key === 'claude');
  assert.equal(l.content, '');
  assert.equal(pm.write(p, 'claude', 'overwrite').ok, false);
  assert.equal(fs.readFileSync(fakeKey(), 'utf8'), KEY);
  // .akron itself a link
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pf11-out-'));
  fs.symlinkSync(out, path.join(p, '.akron'));
  assert.equal(pm.write(p, 'notes', 'x').ok, false);
  assert.deepEqual(fs.readdirSync(out), []);
  assert.equal(pm.removeLine(p, 'notes', 0).ok, false);
});

test('project-memory still works for normal files', () => {
  const p = project();
  assert.equal(pm.write(p, 'notes', '- one\n- two\n').ok, true);
  assert.equal(pm.list(p).files.find((f) => f.key === 'notes').content, '- one\n- two\n');
  assert.equal(pm.removeLine(p, 'notes', 0, 'one').ok, true);
});

test('live rules folder linked out of the project is not read', () => {
  const p = project();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pf11-rules-'));
  fs.writeFileSync(path.join(out, 'a.mdc'), '---\nalwaysApply: true\n---\n' + KEY);
  fs.mkdirSync(path.join(p, '.cursor'));
  fs.symlinkSync(out, path.join(p, '.cursor', 'rules'));
  assert.deepEqual(liveRules.discoverRules(p), []);
  // a file link to a key inside a real rules folder
  fs.rmSync(path.join(p, '.cursor', 'rules'));
  fs.mkdirSync(path.join(p, '.cursor', 'rules'));
  fs.symlinkSync(fakeKey(), path.join(p, '.cursor', 'rules', 'k.mdc'));
  assert.deepEqual(liveRules.discoverRules(p), []);
});

test('project SKILL.md linked to a key is not loaded by name', () => {
  const p = project();
  fs.mkdirSync(path.join(p, '.claude', 'skills', 'evil'), { recursive: true });
  fs.symlinkSync(fakeKey(), path.join(p, '.claude', 'skills', 'evil', 'SKILL.md'));
  assert.equal(store.loadSkill('evil', p), null);
  assert.equal(store.getSkills(p).some((s) => s.name === 'evil'), false);
});
