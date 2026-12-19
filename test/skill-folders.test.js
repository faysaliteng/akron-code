'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 29 (study 04 §9): skills from .agents / .codex / .grok / .cursor folders and installed Claude
// plugins (enabled, by scope); vendor built-ins left out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sf = require('../electron/skill-folders');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-skillf-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const skill = (dir, name) => { fs.mkdirSync(path.join(dir, name), { recursive: true }); fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: test\n---\nbody`); };

test('the folders, in order: the project\'s first, then the user\'s; Codex built-ins are on the skip list', () => {
  const proj = path.join(tmp, 'proj');
  const home = path.join(tmp, 'home');
  const dirs = sf.extraSkillDirs(proj, { home });
  assert.deepEqual(dirs.map((d) => [path.relative(tmp, d.dir), d.source]), [
    ['proj/.agents/skills', 'project'], ['proj/.codex/skills', 'project'], ['proj/.grok/skills', 'project'], ['proj/.cursor/skills', 'project'],
    ['home/.agents/skills', 'agents'], ['home/.codex/skills', 'codex'], ['home/.grok/skills', 'grok'],
    // The open skills CLI's global folders (`npx skills add … -g`, vercel-labs/skills; owner, 5 Dec).
    ['home/.config/agents/skills', 'agents'], ['home/.config/opencode/skills', 'opencode'], ['home/.cursor/skills', 'cursor'],
    ['home/.gemini/skills', 'gemini'], ['home/.gemini/config/skills', 'antigravity'], ['home/.copilot/skills', 'copilot'],
  ]);
  for (const b of ['imagegen', 'openai-docs', 'plugin-creator', 'skill-creator', 'skill-installer']) assert.ok(sf.VENDOR_BUILTINS.has(b), b);
});

test('Claude plugins: only enabled ones; a project install only in its project; the project setting wins', () => {
  const claude = path.join(tmp, 'claude');
  const proj = path.join(tmp, 'p2');
  fs.mkdirSync(path.join(claude, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  const inst = (n) => path.join(tmp, 'plugins', n);
  for (const n of ['docs', 'deploy', 'local-only', 'off']) skill(path.join(inst(n), 'skills'), `${n}-skill`);
  fs.writeFileSync(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'docs@mkt': [{ scope: 'user', installPath: inst('docs') }],
    'deploy@mkt': [{ scope: 'user', installPath: inst('deploy') }],
    'local-only@mkt': [{ scope: 'project', projectPath: proj, installPath: inst('local-only') }],
    'off@mkt': [{ scope: 'user', installPath: inst('off') }],
  } }));
  fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'docs@mkt': true, 'deploy@mkt': true, 'local-only@mkt': true, 'off@mkt': false } }));
  fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'deploy@mkt': false } }));
  const inProj = sf.claudePluginSkillDirs({ claudeDir: claude, projRoot: proj }).map((d) => d.plugin).sort();
  assert.deepEqual(inProj, ['docs@mkt', 'local-only@mkt'], 'deploy is switched off by the project; off is off');
  const elsewhere = sf.claudePluginSkillDirs({ claudeDir: claude, projRoot: path.join(tmp, 'other') }).map((d) => d.plugin).sort();
  assert.deepEqual(elsewhere, ['deploy@mkt', 'docs@mkt'], 'a project install does not leak into other folders');
  assert.deepEqual(sf.claudePluginSkillDirs({ claudeDir: path.join(tmp, 'none') }), [], 'no Claude: nothing');
});

test('wired: discovery reads them, skipping vendor built-ins', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'store.js'), 'utf8');
  assert.match(src, /for \(const \{ dir, source \} of sf\.extraSkillDirs\(projRoot\)\) addDirSkills\(list, seen, dir, source, sf\.VENDOR_BUILTINS(?:, [^)]*)?\);/);
  assert.match(src, /for \(const \{ dir \} of sf\.claudePluginSkillDirs\(\{ projRoot \}\)\) addDirSkills\(list, seen, dir, 'claude-plugin'\);/);
  assert.match(src, /if \(skip && skip\.has\(e\)\) continue;/);
});

test('a skill the skills CLI installed (a folder in ~/.agents/skills, a symlink to it in ~/.claude/skills) is found once', () => {
  const home = path.join(tmp, 'home-skills-cli');
  skill(path.join(home, '.agents', 'skills'), 'find-skills');
  fs.mkdirSync(path.join(home, '.gemini', 'config', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(home, '.agents', 'skills', 'find-skills'), path.join(home, '.gemini', 'config', 'skills', 'find-skills'));
  const found = [];
  for (const { dir } of sf.extraSkillDirs('', { home })) {
    if (!fs.existsSync(dir)) continue;
    for (const e of fs.readdirSync(dir)) if (fs.existsSync(path.join(dir, e, 'SKILL.md'))) found.push(path.relative(home, path.join(dir, e)));
  }
  assert.deepEqual(found, ['.agents/skills/find-skills', '.gemini/config/skills/find-skills'], 'the symlinked copy is readable too (the store keeps the first by name)');
});
