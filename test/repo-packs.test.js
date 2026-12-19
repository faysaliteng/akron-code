'use strict';
require('./helpers/seal-home');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1'; // test-only: local bare repos stand in for remotes
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('repo-packs (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Repo packs: universal "Install repo" into Akron-owned folders.
//
// Builds tiny git repos shaped like the real featured repos (Claude plugin
// manifest, marketplace pointing at a subfolder, manifest-less SKILL.md tree,
// agent catalog, workflow-only) and installs them into a TEMP HOME. Asserts
// placement, slug prefixing on collisions, manifest-based uninstall, that
// nothing is written outside ~/.autobot, and that MCP is never auto-enabled.
//
// Optional end-to-end: REPO_PACKS_E2E_DIR=<folder of real shallow clones>
// installs every clone into another temp HOME and prints per-repo counts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-packs-'));
const HOME = path.join(TMP, 'home');
const FIX = path.join(TMP, 'fixtures');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(FIX, { recursive: true });

// Every module below resolves ~/.autobot from HOME at require time.
const SAVED = {};
for (const k of ['HOME', 'USERPROFILE', 'AUTOBOT_HOME', 'AUTOBOT_PLUGINS_FILE', 'AUTOBOT_GIT_PLUGINS_DIR', 'AUTOBOT_SKILLS_DIR', 'CLAUDE_CONFIG_DIR']) SAVED[k] = process.env[k];
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
for (const k of ['AUTOBOT_HOME', 'AUTOBOT_PLUGINS_FILE', 'AUTOBOT_GIT_PLUGINS_DIR', 'AUTOBOT_SKILLS_DIR', 'CLAUDE_CONFIG_DIR']) delete process.env[k];

const ROOT = path.resolve(__dirname, '..');
const plugins = require(path.join(ROOT, 'electron/plugins'));
const repoPacks = require(path.join(ROOT, 'electron/repo-packs'));
const agentdefs = require(path.join(ROOT, 'electron/agentdefs'));
const commands = require(path.join(ROOT, 'electron/commands'));
const memory = require(path.join(ROOT, 'electron/memory'));
const swarm = require(path.join(ROOT, 'electron/swarm'));
const presets = require(path.join(ROOT, 'electron/swarm-presets'));

const AB = path.join(HOME, '.autobot');

test.after(() => {
  for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(TMP, { recursive: true, force: true });
});

function write(root, rel, text) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}
function gitRepo(name, files, extra) {
  const dir = path.join(FIX, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  if (extra) extra(dir);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=ci@example.com', '-c', 'user.name=ci', 'add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=ci@example.com', '-c', 'user.name=ci', 'commit', '-q', '-m', 'init'], { cwd: dir });
  return dir;
}
function commit(dir, msg) {
  execFileSync('git', ['-c', 'user.email=ci@example.com', '-c', 'user.name=ci', 'add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=ci@example.com', '-c', 'user.name=ci', 'commit', '-q', '-m', msg], { cwd: dir });
}
function listAll(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listAll(p, out); else out.push(p);
  }
  return out;
}
const skill = (name, desc = 'd') => `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n`;
const agent = (name) => `---\nname: ${name}\ndescription: ${name} agent\ntools: Read, Grep\n---\nYou are ${name}.\n`;

// A pre-existing user skill + user agent that packs must never overwrite.
write(AB, 'skills/my-own/SKILL.md', skill('alpha', 'the user\'s own alpha'));
write(AB, 'agents/keep-me.txt', 'runtime output');

const SECRET = path.join(TMP, 'secret.txt');
fs.writeFileSync(SECRET, 'do-not-copy');

// ECC/graphify shape: root plugin.json with skills/agents/commands/mcp/hooks.
const pluginRepo = gitRepo('plugin-pack', {
  '.claude-plugin/plugin.json': JSON.stringify({ name: 'plugin-pack', skills: ['./skills/'], commands: ['./commands/'], mcpServers: { demo: { command: 'node', args: ['server.js'] } } }),
  'skills/alpha/SKILL.md': skill('alpha'),
  'skills/alpha/ref.md': 'reference',
  'skills/beta/SKILL.md': skill('beta'),
  'agents/reviewer.md': agent('general-purpose'),
  'agents/planner-x.md': agent('planner-x'),
  'agents/README.md': '# not an agent',
  'commands/db/migrate.md': '---\ndescription: run migrations\n---\nMigrate $ARGUMENTS\n',
  'commands/hello.md': 'Say hello\n',
  'hooks/hooks.json': JSON.stringify({ hooks: { PreToolUse: [] } }),
  '.mcp.json': JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['-y', 'x'] } } }),
  'CLAUDE.md': '# Pack rules\nAlways be terse.\n',
}, (dir) => fs.symlinkSync(SECRET, path.join(dir, 'skills', 'alpha', 'leak.txt')));

// impeccable/CLI-Anything shape: marketplace points at a subfolder plugin.
const marketRepo = gitRepo('market-pack', {
  '.claude-plugin/marketplace.json': JSON.stringify({ name: 'm', plugins: [{ name: 'inner', source: './plugin' }, { name: 'remote', source: { source: 'github', repo: 'x/y' } }] }),
  'plugin/.claude-plugin/plugin.json': JSON.stringify({ name: 'inner', skills: './skills/' }),
  'plugin/skills/gamma/SKILL.md': skill('gamma'),
  'plugin/agents/designer.md': agent('designer'),
  'skills/delta/SKILL.md': skill('delta'),
});

// skillz shape: no manifest, nested families, mirrored hidden copies, archives.
const treeRepo = gitRepo('tree-pack', {
  'family-a/one/SKILL.md': skill('one'),
  'family-a/two/SKILL.md': skill('two'),
  'family-b/deep/three/SKILL.md': skill('three'),
  '.agents/skills/one/SKILL.md': skill('one'),
  'docs/archive/old/SKILL.md': skill('old'),
  'tests/fixtures/fx/SKILL.md': skill('fx'),
  'CLAUDE.md': 'contributor notes',
});

// agency-agents shape: topical folders of persona markdown.
const catalogRepo = gitRepo('catalog-pack', {
  'engineering/eng-a.md': agent('Eng A'),
  'engineering/eng-b.md': agent('Eng B'),
  'design/des-a.md': agent('Des A'),
  'design/notes.md': '# no frontmatter',
  'README.md': '# Agency',
});

// autoresearch shape: workflow only.
const workflowRepo = gitRepo('workflow-pack', { 'program.md': '# loop', 'train.py': 'print(1)\n' });

function snapshotOutside() {
  return listAll(HOME).filter((f) => !f.startsWith(AB + path.sep)).sort();
}
const before = snapshotOutside();

test('inspectRepo classifies each fixture shape', () => {
  const p = repoPacks.inspectRepo(pluginRepo);
  assert.equal(p.manifestKind, 'claude-plugin');
  assert.deepEqual(p.counts, { skills: 2, agents: 2, commands: 2, mcp: 2, rules: 1, hooks: 1 });
  const m = repoPacks.inspectRepo(marketRepo);
  assert.deepEqual(m.skills.map((s) => s.name).sort(), ['delta', 'gamma']);
  assert.deepEqual(m.agents.map((a) => a.name), ['designer']);
  const t = repoPacks.inspectRepo(treeRepo);
  assert.equal(t.manifestKind, 'none');
  assert.deepEqual(t.skills.map((s) => s.name).sort(), ['one', 'three', 'two'], 'hidden mirrors, docs and tests are skipped');
  const c = repoPacks.inspectRepo(catalogRepo);
  assert.deepEqual(c.agents.map((a) => a.name).sort(), ['Des A', 'Eng A', 'Eng B']);
  const w = repoPacks.inspectRepo(workflowRepo);
  assert.deepEqual(w.surfaces, ['workflow-only']);
});

let pluginId;
test('install places every surface in ~/.autobot with slug prefixes, MCP off', async () => {
  const r = await plugins.installGitPlugin({ url: pluginRepo, id: 'plugin-pack' });
  assert.equal(r.ok, true, r.error);
  pluginId = r.id;
  const man = r.pack;
  assert.deepEqual([man.counts.skills, man.counts.agents, man.counts.commands], [2, 2, 2]);

  // skills: ~/.autobot/skills/git-<slug>-<name>; "alpha" collides with the user's skill → prefixed
  const alphaDir = path.join(AB, 'skills', 'git-plugin-pack-alpha');
  assert.ok(fs.existsSync(path.join(alphaDir, 'SKILL.md')));
  assert.match(fs.readFileSync(path.join(alphaDir, 'SKILL.md'), 'utf8'), /^name: plugin-pack-alpha$/m);
  assert.ok(fs.existsSync(path.join(alphaDir, 'ref.md')), 'supporting files copied');
  assert.equal(fs.existsSync(path.join(alphaDir, 'leak.txt')), false, 'symlinks are never copied');
  assert.match(fs.readFileSync(path.join(AB, 'skills', 'my-own', 'SKILL.md'), 'utf8'), /user's own alpha/, 'user skill untouched');
  assert.match(fs.readFileSync(path.join(AB, 'skills', 'git-plugin-pack-beta', 'SKILL.md'), 'utf8'), /^name: beta$/m);

  // agents: ~/.autobot/pack-agents/<slug>/ (not ~/.autobot/agents, which the janitor prunes)
  const defs = agentdefs.discover(null, { fresh: true });
  const gp = defs.find((d) => d.name === 'plugin-pack-general-purpose');
  assert.ok(gp, 'pack agent colliding with a built-in is exposed as <slug>-<name>');
  assert.equal(gp.source, 'pack');
  assert.equal(defs.find((d) => d.name === 'general-purpose').source, 'builtin', 'built-in not shadowed');
  assert.ok(defs.find((d) => d.name === 'planner-x'));
  assert.equal(fs.existsSync(path.join(AB, 'pack-agents', 'plugin-pack', 'README.md')), false);

  // commands: /<slug>:<name>
  const cmds = commands.discover(null, { fresh: true }).map((c) => c.name);
  assert.ok(cmds.includes('plugin-pack:db:migrate'), cmds.join(','));
  assert.ok(cmds.includes('plugin-pack:hello'));

  // MCP + rules listed, never enabled; hooks never installed
  assert.equal(fs.existsSync(path.join(AB, 'mcp.json')), false, 'MCP not auto-enabled');
  assert.deepEqual(Object.keys(man.mcp.available).sort(), ['demo', 'other']);
  assert.deepEqual(man.mcp.enabled, []);
  assert.equal(man.rules.enabled, false);
  assert.equal(fs.existsSync(path.join(AB, 'pack-rules')), false);
  assert.equal(man.hooks.installed, false);
  assert.equal(fs.existsSync(path.join(HOME, '.claude')), false, 'nothing written to ~/.claude');
});

test('opt-in MCP and rules write only Akron files and feed the loaders', () => {
  const r1 = plugins.setRepoPackOptional(pluginId, { mcp: 'demo', enabled: true });
  assert.equal(r1.ok, true, r1.error);
  const mcpJson = JSON.parse(fs.readFileSync(path.join(AB, 'mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcpJson.mcpServers), ['plugin-pack-demo']);
  const r2 = plugins.setRepoPackOptional(pluginId, { rules: true, enabled: true });
  assert.equal(r2.ok, true, r2.error);
  const rulesFile = path.join(AB, 'pack-rules', 'plugin-pack.md');
  assert.match(fs.readFileSync(rulesFile, 'utf8'), /Always be terse/);
  assert.ok(memory.memoryFiles(null).some((f) => f.file === rulesFile), 'memory loads enabled pack rules');
});

test('update re-syncs from git and keeps opt-ins', async () => {
  fs.rmSync(path.join(pluginRepo, 'skills', 'beta'), { recursive: true });
  write(pluginRepo, 'skills/epsilon/SKILL.md', skill('epsilon'));
  commit(pluginRepo, 'v2');
  const r = await plugins.updateGitPlugin(pluginId);
  assert.equal(r.updated, true, r.error);
  assert.equal(fs.existsSync(path.join(AB, 'skills', 'git-plugin-pack-beta')), false, 'removed upstream → removed locally');
  assert.ok(fs.existsSync(path.join(AB, 'skills', 'git-plugin-pack-epsilon', 'SKILL.md')));
  const mcpJson = JSON.parse(fs.readFileSync(path.join(AB, 'mcp.json'), 'utf8'));
  // Round 10: `node server.js` runs the plugin's own code, so a new commit switches it off until the user re-approves.
  assert.equal(mcpJson.mcpServers['plugin-pack-demo'], undefined, 'a server that runs plugin code is not silently re-applied after an update');
  assert.ok((r.needsReapproval || []).includes('demo'), 'the update reports the server for re-approval');
});

test('marketplace, tree and catalog shapes install; workflow installs nothing', async () => {
  const m = await plugins.installGitPlugin({ url: marketRepo, id: 'market-pack' });
  assert.deepEqual(m.pack.installed.skills.map((s) => s.name).sort(), ['delta', 'gamma']);
  assert.ok(fs.existsSync(path.join(AB, 'pack-agents', 'market-pack', 'designer.md')));
  const t = await plugins.installGitPlugin({ url: treeRepo, id: 'tree-pack' });
  assert.equal(t.pack.counts.skills, 3);
  const c = await plugins.installGitPlugin({ url: catalogRepo, id: 'catalog-pack' });
  assert.equal(c.pack.counts.agents, 3);
  const w = await plugins.installGitPlugin({ url: workflowRepo, id: 'workflow-pack' });
  assert.deepEqual([w.pack.counts.skills, w.pack.counts.agents, w.pack.counts.commands], [0, 0, 0]);
  assert.deepEqual(w.pack.workflow, { kind: 'agent-loop', entry: 'program.md' });
});

test('uninstall removes exactly the manifest paths, opt-ins and the clone', () => {
  const man = plugins.repoPackManifest(pluginId);
  const cloneDir = plugins.listGitPlugins().find((g) => g.id === pluginId).dir;
  const r = plugins.uninstallGitPlugin(pluginId);
  assert.equal(r.ok, true);
  for (const p of man.paths) assert.equal(fs.existsSync(p), false, p);
  assert.equal(fs.existsSync(cloneDir), false);
  assert.equal(fs.existsSync(path.join(AB, 'pack-rules', 'plugin-pack.md')), false);
  assert.equal(fs.existsSync(path.join(AB, 'pack-agents', 'plugin-pack')), false);
  assert.equal(fs.existsSync(path.join(AB, 'pack-commands', 'plugin-pack')), false);
  const mcpJson = JSON.parse(fs.readFileSync(path.join(AB, 'mcp.json'), 'utf8'));
  assert.equal(mcpJson.mcpServers['plugin-pack-demo'], undefined);
  assert.equal(plugins.repoPackManifest(pluginId), null);
  // Other packs and user files survive.
  assert.ok(fs.existsSync(path.join(AB, 'skills', 'my-own', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(AB, 'agents', 'keep-me.txt')));
  assert.ok(fs.existsSync(path.join(AB, 'skills', 'git-market-pack-gamma', 'SKILL.md')));
  assert.ok(!commands.discover(null, { fresh: true }).some((c) => c.name.startsWith('plugin-pack:')));
});

test('no writes outside ~/.autobot', () => {
  assert.deepEqual(snapshotOutside(), before);
});

test('featured catalog lists all 16 repos; workflow templates refuse install', async () => {
  const list = plugins.listFeaturedPacks();
  assert.equal(list.length, 16);
  assert.ok(list.every((p) => p.license && p.description && p.url.startsWith('https://github.com/')));
  assert.deepEqual(list.filter((p) => p.kind === 'workflow').map((p) => p.id).sort(), ['autoresearch', 'nanochat']);
  const r = await plugins.installFeaturedPack('autoresearch');
  assert.equal(r.ok, false);
  assert.deepEqual(list.find((p) => p.id === 'day-trader-skill').excludeSkills, ['trader-broker']);
});

// ── Swarm presets ───────────────────────────────────────────────────────────
test('security-audit preset: isolated read-only hunters, critic review, fresh verifiers', async () => {
  const target = path.join(FIX, 'audit-target');
  write(target, 'package.json', JSON.stringify({ dependencies: { express: '1', electron: '1' } }));
  write(target, 'src/server.js', 'app.get("/x", (req, res) => res.send(req.query.q));\n');
  const calls = [];
  const fakeSwarm = async (goal, o) => {
    calls.push({ goal, o });
    if (calls.length === 1) {
      const results = o.tasks.map((t, i) => ({ id: t.id, status: 'done', result: JSON.stringify({
        units: [{ coverage_id: 'u' + i, disposition: i === 0 ? 'candidate' : 'covered', reviewed_paths: ['src/server.js'], checks: [] }],
        candidates: i === 0 ? [{ fingerprint: 'reflected-xss:src/server.js', title: 'Reflected XSS', proposed_verdict: 'confirmed', description: 'HUNTER-PRIVATE-REASONING' }] : [],
        hardening: [], uncovered: [],
      }) }));
      return { results, answer: JSON.stringify({ missing_units: [], reassign_ids: [], resolved_prior_leads: [], stop: true }) };
    }
    return { results: o.tasks.map((t) => ({ id: t.id, status: 'done', result: JSON.stringify({ decision: 'needs_validation', record: { fingerprint: 'reflected-xss:src/server.js', title: 'Reflected XSS', description: 'needs a browser', blockers: ['renderer'] } }) })) };
  };
  const out = await presets.runSecurityAudit('audit', { cwd: target, emit: () => {} }, { swarmFn: fakeSwarm, home: path.join(TMP, 'audit-home') });
  assert.equal(calls.length, 2, 'one hunter wave (critic said stop) + one verifier wave');
  const [h, v] = calls;
  assert.equal(h.o.isolatedWorkers, true);
  assert.equal(h.o.readOnly, true);
  assert.equal(h.o.critique, true);
  assert.ok(h.o.reviewTools.has('Read') && !h.o.reviewTools.has('Bash') && !h.o.reviewTools.has('Write'), 'critic is read-only');
  assert.match(h.o.reviewPrompt, /COVERAGE CRITIC/);
  assert.match(h.o.reviewPrompt, /"missing_units"/);
  assert.ok(h.o.tasks.length >= 9, 'one hunter per attack class (+ companions)');
  assert.ok(h.o.tasks.every((t) => JSON.stringify(t.tools) === '["read"]'));
  assert.ok(h.o.tasks.some((t) => /WEB-PROTOCOL-AND-AUTH|DESKTOP-MOBILE/.test(t.title)), 'companion domains from the target scan');
  assert.match(h.o.tasks[0].prompt, /READ THE CODE AT DEPTH/, 'skill hunting method verbatim');
  assert.match(h.o.tasks[0].prompt, /## Candidate gate/);
  assert.equal(v.o.critique, false);
  assert.equal(v.o.tasks.length, 1);
  assert.match(v.o.tasks[0].prompt, /You did not write this candidate/);
  assert.match(v.o.tasks[0].prompt, /reflected-xss:src\/server\.js/);
  assert.equal(out.records[0].verdict, 'needs_validation');
  assert.ok(fs.existsSync(path.join(out.runDir, 'findings.json')));
  assert.match(fs.readFileSync(path.join(out.runDir, 'REPORT.md'), 'utf8'), /Cloudflare, Inc\./);
  assert.ok(!out.runDir.startsWith(target), 'artifacts live outside the target');
});

test('vendored security-audit text matches the extractor contract', () => {
  const t = presets.loadSecurityAuditText({ skillDir: path.join(TMP, 'nope') });
  assert.equal(t.source, 'vendored');
  assert.equal(t.attackClasses.length, 9);
  assert.ok(t.verifierPrompt.startsWith('You did not write this candidate'));
  assert.deepEqual(Object.keys(t.schemaRequired).sort(), ['confirmed', 'needs_validation', 'rejected']);
});

test('swarm isolatedWorkers: no board prompt or board tools reach workers', async () => {
  const seen = [];
  const runAgent = async (o) => {
    const prompt = String(o.messages[0].content);
    if (/SUBTASK RESULTS:|HUNTER RESULTS/.test(prompt)) return [{ role: 'assistant', content: '{"stop":true}' }];
    seen.push({ prompt, extra: (o.extraTools || []).map((t) => t.name), local: o.localTools });
    return [{ role: 'assistant', content: '{"units":[]}' }];
  };
  await swarm.swarm('g', {
    runAgent, provider: { model: 'm-1', baseURL: 'http://x' }, tasks: [{ id: 'a', title: 'A', prompt: 'do a', tools: ['read'] }, { id: 'b', title: 'B', prompt: 'do b', tools: ['read'] }],
    isolatedWorkers: true, critique: false, worktreeIsolation: 'off', allowTrivialFastPath: false, useMemory: false,
  });
  assert.equal(seen.length, 2);
  for (const s of seen) {
    assert.doesNotMatch(s.prompt, /SWARM BOARD/);
    assert.ok(!s.extra.some((n) => /^swarm_|read_board/.test(n)), s.extra.join(','));
    assert.equal(s.local, undefined);
  }
});

test('autoresearch preset runs one worker in the chosen folder with program.md', async () => {
  const folder = path.join(FIX, 'workflow-pack');
  let captured = null;
  const out = await presets.runAutoresearch('go', { emit: () => {} }, { folder, experiments: 2, swarmFn: async (g, o) => { captured = o; return { results: [{ result: 'ran 2' }] }; } });
  assert.equal(captured.cwd, folder);
  assert.equal(captured.tasks.length, 1);
  assert.deepEqual(captured.tasks[0].tools, ['read', 'edit', 'shell']);
  assert.match(captured.tasks[0].prompt, /Follow program\.md/);
  assert.match(captured.tasks[0].prompt, /Run 2 experiment/);
  assert.equal(out.text, 'ran 2');
});

// ── Optional end-to-end over real clones ────────────────────────────────────
const E2E = process.env.REPO_PACKS_E2E_DIR;
test('e2e: install every real clone into a temp HOME', { skip: !E2E && 'set REPO_PACKS_E2E_DIR to run' }, async () => {
  const catalog = require(path.join(ROOT, 'electron/repo-packs-catalog'));
  const idFor = { 'CLI-Anything': 'cli-anything', skills: 'mattpocock-skills', OmniRoute: 'omniroute' };
  const rows = [];
  for (const name of fs.readdirSync(E2E).sort()) {
    const src = path.join(E2E, name);
    if (!fs.existsSync(path.join(src, '.git'))) continue;
    const id = idFor[name] || name;
    const t0 = Date.now();
    const r = await plugins.installGitPlugin({ url: src, id });
    assert.equal(r.ok, true, `${name}: ${r.error}`);
    const c = r.pack.counts;
    const featured = catalog.BY_ID.get(id);
    rows.push({ repo: name, id, kind: featured ? featured.kind : '?', skills: c.skills, agents: c.agents, commands: c.commands, mcpListed: c.mcp, rulesListed: c.rules, hooksSkipped: c.hooks, ms: Date.now() - t0 });
    if (featured && featured.kind === 'pack') {
      for (const k of ['skills', 'agents', 'commands']) assert.equal(c[k], featured.adds[k] || 0, `${id} ${k}`);
    }
  }
  console.log(JSON.stringify(rows, null, 1));
  assert.equal(fs.existsSync(path.join(HOME, '.claude')), false);
  assert.equal(fs.existsSync(path.join(AB, 'mcp.json')) && Object.keys(JSON.parse(fs.readFileSync(path.join(AB, 'mcp.json'), 'utf8')).mcpServers || {}).some((k) => !k.startsWith('market-pack')), false, 'no MCP enabled by e2e installs');
  for (const r of rows) plugins.uninstallGitPlugin(r.id);
  for (const r of rows) assert.equal(plugins.repoPackManifest(r.id), null);
});
