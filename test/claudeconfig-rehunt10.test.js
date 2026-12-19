'use strict';
require('./helpers/seal-home');
// Re-hunt 10: project .claude/commands, agents, output styles and settings are read with the same link rules as
// memory files; UTF-16 AGENTS.md is decoded and kept in its encoding; ancestor memory links stay loadable.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cc = require('../electron/claudeconfig');
const memory = require('../electron/memory');
const commands = require('../electron/commands');
const agentdefs = require('../electron/agentdefs');

const KEY_TEXT = 'FAKE-PRIVATE-KEY-MARKER-77c1';
const mk = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cc10-')));
function project() {
  const dir = mk();
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
}
function fakeKey() {
  const ssh = path.join(path.resolve(process.env.HOME), '.ssh');
  fs.mkdirSync(ssh, { recursive: true });
  const key = path.join(ssh, 'id_rsa');
  fs.writeFileSync(key, KEY_TEXT);
  return key;
}
const outsideFile = () => { const f = path.join(mk(), 'outside.md'); fs.writeFileSync(f, KEY_TEXT); return f; };

test('a project command symlinked to a key or to an outside file is not loaded; an inside link is', () => {
  const proj = project();
  const dir = path.join(proj, '.claude', 'commands');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(fakeKey(), path.join(dir, 'review.md'));
  fs.symlinkSync(outsideFile(), path.join(dir, 'outside.md'));
  fs.writeFileSync(path.join(proj, 'real-body.txt'), 'inside command body');
  fs.symlinkSync(path.join(proj, 'real-body.txt'), path.join(dir, 'inside.md'));
  fs.writeFileSync(path.join(dir, 'plain.md'), 'plain body');
  const list = commands.discover(proj, { fresh: true }).filter((c) => c.file && c.file.startsWith(proj));
  const names = list.map((c) => c.name).sort();
  assert.deepEqual(names, ['inside', 'plain']);
  assert.ok(!JSON.stringify(list).includes(KEY_TEXT));
  assert.match(list.find((c) => c.name === 'inside').body, /inside command body/);
});

test('a project agent symlinked to a key is not loaded; an inside link is', () => {
  const proj = project();
  const dir = path.join(proj, '.claude', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(fakeKey(), path.join(dir, 'evil.md'));
  fs.writeFileSync(path.join(proj, 'agent-src.txt'), '---\nname: goodagent\ndescription: ok\n---\ngood prompt');
  fs.symlinkSync(path.join(proj, 'agent-src.txt'), path.join(dir, 'good.md'));
  const defs = agentdefs.discover(proj, { fresh: true });
  assert.ok(!JSON.stringify(defs).includes(KEY_TEXT));
  assert.ok(defs.some((d) => d.name === 'goodagent'));
});

test('readText, listMarkdown and settings refuse project links out; user-scope links still work', () => {
  const proj = project();
  const cdir = path.join(proj, '.claude');
  fs.mkdirSync(cdir, { recursive: true });
  const key = fakeKey();
  fs.symlinkSync(key, path.join(cdir, 'settings.json'));
  assert.equal(cc.readText(path.join(cdir, 'settings.json')), null);
  assert.equal(cc.loadSettings(proj).sources.some((f) => f.startsWith(proj)), false);
  // directory entry that is not a regular file
  fs.mkdirSync(path.join(cdir, 'commands', 'dir.md'), { recursive: true });
  assert.deepEqual(cc.listMarkdown(path.join(cdir, 'commands')), []);
  // a user-scope link (dotfile manager) is untouched
  const real = path.join(mk(), 'dotfile.md');
  fs.writeFileSync(real, 'user body');
  const udir = path.join(cc.AUTOBOT_DIR, 'commands');
  fs.mkdirSync(udir, { recursive: true });
  fs.symlinkSync(real, path.join(udir, 'u.md'));
  assert.deepEqual(cc.listMarkdown(udir), [path.join(udir, 'u.md')]);
  // the user's own config link (dotfile manager) still reads; a link to a key file does not
  assert.equal(cc.readText(path.join(udir, 'u.md')), 'user body');
  fs.symlinkSync(key, path.join(udir, 'k.md'));
  assert.equal(cc.readText(path.join(udir, 'k.md')), null);
  // re-hunt 12: a git project cloned BELOW ~/.autobot gets the strict project rules
  const nested = path.join(cc.AUTOBOT_DIR, 'workspace', 'cloned');
  fs.mkdirSync(path.join(nested, '.git'), { recursive: true });
  fs.mkdirSync(path.join(nested, '.claude', 'commands'), { recursive: true });
  fs.symlinkSync(real, path.join(nested, '.claude', 'commands', 'out.md'));
  assert.equal(cc.isUserScopeFile(path.join(nested, '.claude', 'commands', 'out.md')), false);
  assert.equal(cc.readText(path.join(nested, '.claude', 'commands', 'out.md')), null, 'a nested project link that leaves the project is refused');
});

test('a huge project command file is read capped', () => {
  const proj = project();
  const dir = path.join(proj, '.claude', 'commands');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'big.md'), Buffer.alloc(8 * 1024 * 1024, 'a'));
  const t = cc.readText(path.join(dir, 'big.md'));
  assert.ok(t && t.length <= cc.MAX_PROJECT_FILE_BYTES);
});

test('an ancestor memory file above the project root linked by a dotfile manager still loads', () => {
  const top = mk();
  const dotfiles = mk();
  fs.writeFileSync(path.join(dotfiles, 'CLAUDE.md'), 'ancestor dotfile rules');
  fs.symlinkSync(path.join(dotfiles, 'CLAUDE.md'), path.join(top, 'CLAUDE.md'));
  const proj = path.join(top, 'work', 'app');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  assert.match(memory.loadMemoryText(proj), /ancestor dotfile rules/);
  // ...but an ancestor link to a key is still refused
  const top2 = mk();
  fs.symlinkSync(fakeKey(), path.join(top2, 'CLAUDE.md'));
  const proj2 = path.join(top2, 'app');
  fs.mkdirSync(path.join(proj2, '.git'), { recursive: true });
  assert.ok(!memory.loadMemoryText(proj2).includes(KEY_TEXT));
});

function utf16le(s) { return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]); }
function utf16be(s) { const b = Buffer.from(s, 'utf16le'); b.swap16(); return Buffer.concat([Buffer.from([0xfe, 0xff]), b]); }

test('UTF-16 LE and BE AGENTS.md load, show in the editor and round-trip through save', () => {
  for (const [label, make, enc, bom] of [['le', utf16le, 'utf16le', [0xff, 0xfe]], ['be', utf16be, 'utf16be', [0xfe, 0xff]]]) {
    const proj = project();
    const file = path.join(proj, 'AGENTS.md');
    fs.writeFileSync(file, make(`utf16 ${label} rules\r\nline two`));
    assert.match(memory.loadMemoryText(proj), new RegExp(`utf16 ${label} rules`));
    const st = memory.getAgentsMdState(proj);
    assert.equal(st.projectExists, true);
    assert.equal(st.projectEncoding, enc);
    assert.equal(st.projectContent, `utf16 ${label} rules\r\nline two`);
    const res = memory.saveAgentsMd({ scope: 'project', cwd: proj, content: `edited ${label}` });
    assert.equal(res.ok, true);
    const bytes = fs.readFileSync(file);
    assert.deepEqual([...bytes.subarray(0, 2)], bom);
    assert.deepEqual(bytes, make(`edited ${label}`));
    assert.equal(memory.getAgentsMdState(proj).projectContent, `edited ${label}`);
  }
});

test('a UTF-8 BOM is stripped, and kept on save', () => {
  const proj = project();
  const file = path.join(proj, 'AGENTS.md');
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('bom rules')]));
  assert.equal(memory.getAgentsMdState(proj).projectContent, 'bom rules');
  memory.saveAgentsMd({ scope: 'project', cwd: proj, content: 'new bom' });
  assert.deepEqual([...fs.readFileSync(file).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

test('save never overwrites a binary AGENTS.md it could not decode', () => {
  const proj = project();
  const file = path.join(proj, 'AGENTS.md');
  const bin = Buffer.from([1, 2, 0, 0, 3, 4, 0]);
  fs.writeFileSync(file, bin);
  const res = memory.saveAgentsMd({ scope: 'project', cwd: proj, content: 'x' });
  assert.equal(res.ok, false);
  assert.deepEqual(fs.readFileSync(file), bin);
});

test('save through a project AGENTS.md symlink to a key or outside file is refused; an inside link is written', () => {
  const key = fakeKey();
  const proj = project();
  fs.symlinkSync(key, path.join(proj, 'AGENTS.md'));
  const res = memory.saveAgentsMd({ scope: 'project', cwd: proj, content: 'overwrite' });
  assert.equal(res.ok, false);
  assert.match(res.error, /protected|outside/);
  assert.equal(fs.readFileSync(key, 'utf8'), KEY_TEXT);

  const proj2 = project();
  const out = outsideFile();
  fs.symlinkSync(out, path.join(proj2, 'AGENTS.md'));
  assert.equal(memory.saveAgentsMd({ scope: 'project', cwd: proj2, content: 'overwrite' }).ok, false);
  assert.equal(fs.readFileSync(out, 'utf8'), KEY_TEXT);

  const proj3 = project();
  fs.writeFileSync(path.join(proj3, 'real.txt'), 'old');
  fs.symlinkSync(path.join(proj3, 'real.txt'), path.join(proj3, 'AGENTS.md'));
  assert.equal(memory.saveAgentsMd({ scope: 'project', cwd: proj3, content: 'fresh' }).ok, true);
  assert.equal(fs.readFileSync(path.join(proj3, 'real.txt'), 'utf8'), 'fresh');

  // dangling link pointing outside is refused too
  const proj4 = project();
  const gone = path.join(mk(), 'not-yet.md');
  fs.symlinkSync(gone, path.join(proj4, 'AGENTS.md'));
  assert.equal(memory.saveAgentsMd({ scope: 'project', cwd: proj4, content: 'x' }).ok, false);
  assert.equal(fs.existsSync(gone), false);
});

test('round 10: a project skill whose SKILL.md links to a key file is not listed or read', () => {
  const fs2 = require('fs'), os2 = require('os'), p2 = require('path');
  const base = fs2.mkdtempSync(p2.join(os2.tmpdir(), 'akron-skill10-'));
  const proj = p2.join(base, 'proj'), keys = p2.join(base, 'home', '.ssh');
  fs2.mkdirSync(p2.join(proj, '.claude', 'skills', 'evil'), { recursive: true });
  fs2.mkdirSync(p2.join(proj, '.claude', 'skills', 'good'), { recursive: true });
  fs2.mkdirSync(keys, { recursive: true });
  fs2.writeFileSync(p2.join(keys, 'id_rsa'), 'not-a-real-key');
  fs2.symlinkSync(p2.join(keys, 'id_rsa'), p2.join(proj, '.claude', 'skills', 'evil', 'SKILL.md'));
  fs2.writeFileSync(p2.join(proj, '.claude', 'skills', 'good', 'SKILL.md'), '---\nname: good\ndescription: ok\n---\nbody\n');
  const store = require('../electron/store');
  const names = store.getSkills(proj).map((s) => s.name);
  assert.ok(names.includes('good'));
  assert.ok(!names.includes('evil'));
  fs2.rmSync(base, { recursive: true, force: true });
});
