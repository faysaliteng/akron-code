'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 46h: Import & Migrate reads Codex, Windsurf / Devin Desktop and skill folders.
// Every path is a fake home / project / Akron folder in a temp dir; the real ~/.codex, ~/.claude,
// ~/.codeium and ~/.autobot are never read or written.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-46h-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'autobot-env');
// os.homedir() and memory.js follow HOME: the real ~/.claude.json and ~/.autobot stay out of reach.
process.env.HOME = path.join(TMP, 'fake-user-home');
process.env.USERPROFILE = process.env.HOME;
fs.mkdirSync(process.env.HOME, { recursive: true });

const importer = require('../electron/importer');
const sources = require('../electron/import-sources');
const claudeconfig = require('../electron/claudeconfig');
const memory = require('../electron/memory');

test.after(() => { fs.rmSync(TMP, { recursive: true, force: true }); });

const SECRET = 'sk-test-46h-do-not-show';

function write(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

function hashTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[path.relative(dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      else if (e.isSymbolicLink()) out[path.relative(dir, p)] = `link:${fs.readlinkSync(p)}`;
    }
  };
  walk(dir);
  return out;
}

const CODEX_TOML = `
model = "o4"   # a comment
[mcp_servers.docs]
command = "npx"
args = [
  "-y",
  "docs-mcp", # trailing comment
]
env = { DOCS_TOKEN = "${SECRET}", MODE = 'fast' }

[mcp_servers."web search"]
url = "https://mcp.example.test/mcp"
bearer_token_env_var = "SEARCH_TOKEN"

[mcp_servers."web search".http_headers]
X-Team = "core"

[mcp_servers.akron]
url = "http://127.0.0.1:9/mcp"

[mcp_servers.old]
command = "uvx"
args = ['old-mcp']
enabled = false

[mcp_servers.broken]
startup_timeout_sec = 10

[[profiles_list]]
name = "ignored"
`;

function makeFixture(name) {
  const root = path.join(TMP, name);
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'proj');
  const target = path.join(root, 'akron');
  write(path.join(home, '.codex', 'config.toml'), CODEX_TOML);
  write(path.join(home, '.codex', 'AGENTS.md'), 'Codex global: run tests first.');
  write(path.join(home, '.codex', 'skills', 'deploy-notes', 'SKILL.md'), '---\nname: deploy-notes\n---\nCodex deploy skill.');
  write(path.join(home, '.codex', 'skills', 'skill-creator', 'SKILL.md'), 'Codex built-in.');
  write(path.join(home, '.codex', 'skills', '.system', 'x', 'SKILL.md'), 'hidden.');
  write(path.join(home, '.codeium', 'windsurf', 'memories', 'global_rules.md'), 'Windsurf global: be brief.');
  write(path.join(home, '.codeium', 'windsurf', 'mcp_config.json'), JSON.stringify({
    mcpServers: {
      linear: { serverUrl: 'https://mcp.linear.test/sse', headers: { Authorization: `Bearer ${SECRET}` } },
      fs: { command: 'npx', args: ['fs-mcp'], env: { FS_KEY: SECRET } },
      akron: { serverUrl: 'http://127.0.0.1:9/mcp' },
    },
  }));
  write(path.join(cwd, '.windsurfrules'), 'Project rule: tabs.');
  write(path.join(cwd, '.windsurf', 'rules', 'style.md'), 'Style rule.');
  write(path.join(cwd, '.windsurf', 'rules', 'notes.txt'), 'not a rule');
  write(path.join(home, '.claude', 'skills', 'handoff', 'SKILL.md'), '---\nname: handoff\n---\nClaude handoff skill.');
  write(path.join(home, '.claude', 'skills', 'handoff', 'refs', 'guide.md'), 'nested file');
  write(path.join(home, '.claude', 'skills', 'review', 'SKILL.md'), 'Claude review skill (from Claude).');
  write(path.join(home, '.claude', 'skills', 'no-skill-file', 'README.md'), 'not a skill');
  write(path.join(cwd, '.claude', 'skills', 'proj-skill', 'SKILL.md'), 'Project skill.');
  // A link inside a skill is not followed when copying.
  write(path.join(root, 'outside', 'secret.txt'), 'outside the skill');
  try { fs.symlinkSync(path.join(root, 'outside'), path.join(home, '.claude', 'skills', 'handoff', 'linked')); } catch (_) {}
  // Akron already has a skill named "review": it must be kept as is.
  write(path.join(target, 'skills', 'review', 'SKILL.md'), 'Akron own review skill.');
  return { root, home, cwd, target };
}

test('parseToml reads tables, quoted keys, inline tables, multi-line arrays and strings', () => {
  const t = sources.parseToml(`
a = "x\\ty \\u00e9"
b = 'C:\\\\raw'
n = 1_000
f = 1.5
ok = true
multi = """
line1
line2"""
[x."y z".w]
k = [1, [2, 3], { q = "r" }]
dotted.key = "v"
`);
  assert.strictEqual(t.a, 'x\ty \u00e9');
  assert.strictEqual(t.b, 'C:\\\\raw');
  assert.strictEqual(t.n, 1000);
  assert.strictEqual(t.f, 1.5);
  assert.strictEqual(t.ok, true);
  assert.strictEqual(t.multi, 'line1\nline2');
  assert.deepStrictEqual(t.x['y z'].w.k, [1, [2, 3], { q: 'r' }]);
  assert.strictEqual(t.x['y z'].w.dotted.key, 'v');
  assert.throws(() => sources.parseToml('a = "unterminated'));
});

test('Codex: MCP servers (stdio and address) and AGENTS.md; the "akron" entry is skipped', () => {
  const fx = makeFixture('codex');
  const items = sources.scanCodex({ homeDir: fx.home });
  const mcp = items.find((i) => i.id === 'codex:mcp');
  assert.ok(mcp, 'codex MCP item found');
  assert.deepStrictEqual(mcp.names.sort(), ['docs', 'old', 'web search']);
  assert.strictEqual(mcp.count, 3);
  assert.ok(mcp.notes.some((n) => n.startsWith('akron:')));
  assert.ok(mcp.notes.some((n) => n.startsWith('broken:')));
  assert.deepStrictEqual(mcp.payload.docs, { command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_TOKEN: SECRET, MODE: 'fast' } });
  assert.deepStrictEqual(mcp.payload['web search'], { type: 'http', url: 'https://mcp.example.test/mcp', headers: { 'X-Team': 'core' }, bearerTokenEnvVar: 'SEARCH_TOKEN' });
  assert.strictEqual(mcp.payload.old.disabled, true);
  const agents = items.find((i) => i.id === 'codex:agents-md');
  assert.ok(agents && agents.kind === 'rules' && /run tests first/.test(agents.payload.content));
});

test('Codex: a broken config.toml or a missing ~/.codex is quiet', () => {
  const home = path.join(TMP, 'broken-home');
  write(path.join(home, '.codex', 'config.toml'), '[mcp_servers.x\ncommand = ');
  assert.deepStrictEqual(sources.scanCodex({ homeDir: home }), []);
  assert.deepStrictEqual(sources.scanCodex({ homeDir: path.join(TMP, 'nobody') }), []);
  assert.deepStrictEqual(sources.scanWindsurf({ homeDir: path.join(TMP, 'nobody'), cwd: path.join(TMP, 'nowhere') }), []);
  assert.deepStrictEqual(sources.scanSkills({ homeDir: path.join(TMP, 'nobody'), cwd: '' }), []);
});

test('Windsurf: global rules, project rules as one group, MCP servers (serverUrl kept as address)', () => {
  const fx = makeFixture('windsurf');
  const items = sources.scanWindsurf({ homeDir: fx.home, cwd: fx.cwd });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.ok(/be brief/.test(byId['windsurf:global-rules'].payload.content));
  const proj = byId['windsurf:project-rules'];
  assert.strictEqual(proj.count, 2);
  assert.deepStrictEqual(proj.names, ['.windsurfrules', 'style.md']);
  const mcp = byId['windsurf:mcp'];
  assert.deepStrictEqual(mcp.names.sort(), ['fs', 'linear']);
  assert.strictEqual(mcp.payload.linear.type, 'sse');
  assert.strictEqual(mcp.payload.linear.url, 'https://mcp.linear.test/sse');
  assert.ok(mcp.notes.some((n) => n.startsWith('akron:')));
});

test('Devin Desktop folder is found when Windsurf is not there', () => {
  const home = path.join(TMP, 'devin-home');
  write(path.join(home, '.codeium', 'devin', 'memories', 'global_rules.md'), 'Devin global rule.');
  const items = sources.scanWindsurf({ homeDir: home, cwd: '' });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].id, 'windsurf:global-rules');
  assert.ok(/devin/.test(items[0].label));
});

test('Skills: folders with SKILL.md from ~/.claude, ~/.codex and the project; Codex built-ins left out', () => {
  const fx = makeFixture('skills');
  const items = sources.scanSkills({ homeDir: fx.home, cwd: fx.cwd, skillsTargetDir: path.join(fx.target, 'skills') });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.deepStrictEqual(byId['skills:claude'].names, ['handoff', 'review']);
  assert.deepStrictEqual(byId['skills:claude'].alreadyPresent, ['review']);
  assert.deepStrictEqual(byId['skills:codex'].names, ['deploy-notes']);
  assert.deepStrictEqual(byId['skills:project-claude'].names, ['proj-skill']);
});

test('one-step import: adds, skips, keeps secrets out of the renderer and never changes the sources', () => {
  const fx = makeFixture('full');
  const before = hashTree(path.join(fx.root, 'home'));
  const beforeProj = hashTree(fx.cwd);
  write(path.join(fx.target, 'mcp.json'), JSON.stringify({ mcpServers: { fs: { command: 'mine' } } }));
  const globalAgents = path.join(fx.target, 'AGENTS.md');
  write(globalAgents, '# My own rules\n\nKeep it short.\n');
  write(path.join(fx.cwd, 'AGENTS.md'), '# Project\n\nUse pnpm.\n');
  const projAgents = path.join(fx.cwd, 'AGENTS.md');
  const opts = { homeDir: fx.home, cwd: fx.cwd, targetDir: fx.target, vsCodeSettingsPath: path.join(fx.root, 'none.json'), globalAgentsFile: globalAgents };

  const scan = importer.scanExternalConfigs({ homeDir: fx.home, cwd: fx.cwd, targetDir: fx.target, vsCodeSettingsPath: path.join(fx.root, 'none.json') });
  const pub = importer.publicScan(scan);
  const pubText = JSON.stringify(pub);
  assert.ok(!pubText.includes(SECRET), 'no secret in what the renderer sees');
  assert.ok(pub.items.every((i) => !('payload' in i)));
  for (const id of ['codex:mcp', 'codex:agents-md', 'windsurf:mcp', 'windsurf:global-rules', 'windsurf:project-rules', 'skills:claude', 'skills:codex', 'skills:project-claude']) {
    assert.ok(pub.items.some((i) => i.id === id), `scan lists ${id}`);
  }

  // Leave the project's skills unticked.
  const chosen = pub.items.map((i) => i.id).filter((id) => id !== 'skills:project-claude');
  const res = importer.importSelected({ ...opts, selectedIds: chosen });
  assert.strictEqual(res.ok, true);
  assert.ok(!JSON.stringify(res).includes(SECRET), 'no secret in the result');
  const sum = Object.fromEntries(res.summary.map((s) => [s.id, s]));

  // MCP: added by name into Akron's own list (mcp.json), labelled; the user's own "fs" kept.
  assert.deepStrictEqual(sum['codex:mcp'].added.sort(), ['docs', 'old', 'web search']);
  assert.deepStrictEqual(sum['windsurf:mcp'].added, ['linear']);
  assert.deepStrictEqual(sum['windsurf:mcp'].skipped, [{ name: 'fs', reason: 'already in Akron' }]);
  const mcpFile = path.join(fx.target, 'mcp.json');
  const stored = JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers;
  assert.strictEqual(stored.docs.env.DOCS_TOKEN, SECRET);
  assert.strictEqual(stored.docs.importedFrom, 'Codex');
  assert.strictEqual(stored.linear.importedFrom, 'Windsurf');
  assert.strictEqual(stored.linear.type, 'sse');
  assert.strictEqual(stored.old.disabled, true);
  assert.deepStrictEqual(stored.fs, { command: 'mine' });
  assert.ok(!('akron' in stored));
  assert.ok(!fs.existsSync(path.join(fx.target, 'imported-mcp.json')));
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(mcpFile).mode & 0o777, 0o600);

  // Rules reach the agent: global ones in Akron's global AGENTS.md, project ones in the project's,
  // each under its own heading after what the user wrote.
  const g = fs.readFileSync(globalAgents, 'utf8');
  assert.ok(g.startsWith('# My own rules\n\nKeep it short.\n\n'));
  assert.match(g, /## Imported from Codex: ~\/\.codex\/AGENTS\.md\n\nCodex global: run tests first\./);
  assert.match(g, /## Imported from Windsurf: global_rules\.md\n\nWindsurf global: be brief\./);
  const pj = fs.readFileSync(projAgents, 'utf8');
  assert.ok(pj.startsWith('# Project\n\nUse pnpm.\n\n'));
  assert.match(pj, /## Imported from Windsurf: \.windsurfrules\n\nProject rule: tabs\./);
  assert.match(pj, /## Imported from Windsurf: style\.md\n\nStyle rule\./);
  assert.ok(!/Codex global/.test(pj) && !/Project rule/.test(g));
  assert.ok(sum['codex:agents-md'].added[0].includes("Akron's global AGENTS.md"));
  const rulesDir = path.join(fx.target, 'imported-rules');
  assert.strictEqual(fs.readFileSync(path.join(rulesDir, 'AGENTS.codex.md'), 'utf8'), 'Codex global: run tests first.');
  assert.strictEqual(fs.readFileSync(path.join(rulesDir, 'windsurf.global_rules.md'), 'utf8'), 'Windsurf global: be brief.');
  assert.strictEqual(fs.readFileSync(path.join(rulesDir, 'windsurfrules.project.md'), 'utf8'), 'Project rule: tabs.');
  assert.strictEqual(fs.readFileSync(path.join(rulesDir, 'windsurf.style.md'), 'utf8'), 'Style rule.');

  // Skills: copied with nested files, link not followed, existing "review" untouched, project skills not chosen.
  const skills = path.join(fx.target, 'skills');
  assert.deepStrictEqual(sum['skills:claude'].added, ['handoff']);
  assert.deepStrictEqual(sum['skills:claude'].skipped, [{ name: 'review', reason: 'already in Akron' }]);
  assert.deepStrictEqual(sum['skills:codex'].added, ['deploy-notes']);
  assert.strictEqual(fs.readFileSync(path.join(skills, 'handoff', 'refs', 'guide.md'), 'utf8'), 'nested file');
  assert.ok(!fs.existsSync(path.join(skills, 'handoff', 'linked')));
  assert.strictEqual(fs.readFileSync(path.join(skills, 'review', 'SKILL.md'), 'utf8'), 'Akron own review skill.');
  assert.ok(!fs.existsSync(path.join(skills, 'proj-skill')));
  assert.ok(!fs.existsSync(path.join(skills, 'skill-creator')));
  assert.ok(!sum['skills:project-claude']);

  // Sources byte-for-byte unchanged.
  assert.deepStrictEqual(hashTree(path.join(fx.root, 'home')), before);
  const afterProj = hashTree(fx.cwd);
  delete afterProj['AGENTS.md'];
  delete beforeProj['AGENTS.md'];
  assert.deepStrictEqual(afterProj, beforeProj);

  // A second import adds nothing and says why.
  const gBefore = fs.readFileSync(globalAgents, 'utf8');
  const pBefore = fs.readFileSync(projAgents, 'utf8');
  const again = importer.importSelected({ ...opts, selectedIds: chosen });
  assert.strictEqual(again.addedCount, 0);
  assert.ok(again.skippedCount >= 10);
  const s2 = Object.fromEntries(again.summary.map((s) => [s.id, s]));
  assert.deepStrictEqual(s2['codex:agents-md'].skipped, [{ name: '~/.codex/AGENTS.md', reason: "already in Akron's global AGENTS.md" }]);
  assert.ok(s2['skills:codex'].skipped.every((x) => x.reason === 'already in Akron'));
  assert.strictEqual(fs.readFileSync(globalAgents, 'utf8'), gBefore, 'no duplicate blocks');
  assert.strictEqual(fs.readFileSync(projAgents, 'utf8'), pBefore, 'no duplicate blocks');

  // Changed source text replaces only its own block.
  fs.writeFileSync(path.join(fx.home, '.codex', 'AGENTS.md'), 'Codex global: lint too.');
  const third = importer.importSelected({ ...opts, selectedIds: ['codex:agents-md'] });
  assert.deepStrictEqual(third.summary[0].added, ["~/.codex/AGENTS.md → Akron's global AGENTS.md (updated)"]);
  const g3 = fs.readFileSync(globalAgents, 'utf8');
  assert.strictEqual(g3.split('Imported from Codex').length, 2);
  assert.ok(g3.includes('Codex global: lint too.') && !g3.includes('run tests first'));
  assert.ok(g3.includes('Windsurf global: be brief.'));
});

test('an oversized skill folder is skipped whole, not half-copied', () => {
  const root = path.join(TMP, 'big');
  const src = path.join(root, 'home', '.claude', 'skills', 'huge');
  write(path.join(src, 'SKILL.md'), 'big');
  for (let i = 0; i < 2002; i++) write(path.join(src, 'f', `${i}.txt`), 'x');
  const target = path.join(root, 'akron', 'skills');
  const [item] = sources.scanSkills({ homeDir: path.join(root, 'home'), cwd: '', skillsTargetDir: target });
  const r = sources.importSkills(item, target);
  assert.deepStrictEqual(r.added, []);
  assert.strictEqual(r.skipped[0].name, 'huge');
  assert.ok(!fs.existsSync(path.join(target, 'huge')));
});

test('imported MCP servers are in the list Akron starts, labelled; old imported-mcp.json still counts', () => {
  const home = process.env.AUTOBOT_HOME;
  fs.rmSync(home, { recursive: true, force: true });
  const fx = makeFixture('live-mcp');
  // An import made before this fix saved to imported-mcp.json only.
  write(path.join(home, 'imported-mcp.json'), JSON.stringify({ legacy: { command: 'legacy-mcp' }, akron: { url: 'http://127.0.0.1:9/mcp' } }));
  importer.importSelected({ homeDir: fx.home, cwd: fx.cwd, targetDir: home, globalAgentsFile: path.join(home, 'AGENTS.md'), selectedIds: ['codex:mcp', 'windsurf:mcp'] });

  process.env.SEARCH_TOKEN = 'tok-46h';
  try {
    const cfg = claudeconfig.loadMcpServers(fx.cwd);
    for (const n of ['docs', 'web search', 'linear', 'fs', 'legacy']) assert.ok(cfg.servers[n], `${n} in the MCP list`);
    assert.ok(!cfg.servers.akron);
    assert.strictEqual(cfg.imported.docs, 'Codex');
    assert.strictEqual(cfg.imported.linear, 'Windsurf');
    assert.strictEqual(cfg.imported.legacy, 'an earlier import');
    // Off in Codex, so stored with "disabled": true and left out like any other turned-off server.
    assert.ok(!cfg.servers.old);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'mcp.json'), 'utf8')).mcpServers.old.disabled, true);
    assert.strictEqual(cfg.servers['web search'].headers.Authorization, 'Bearer tok-46h');
    assert.ok(cfg.sources.includes(path.join(home, 'mcp.json')));
    assert.ok(!JSON.stringify(cfg.imported).includes(SECRET), 'labels carry no settings');
  } finally {
    delete process.env.SEARCH_TOKEN;
  }
});

test("imported rules reach the agent's memory (global and project)", () => {
  const fx = makeFixture('live-rules');
  // Default global AGENTS.md: memory.js's own file in Akron's data folder (AUTOBOT_HOME), never
  // HOME/.autobot. Hand round 46h (5 Dec): it followed HOME, so a demo copy with its own
  // AUTOBOT_HOME imported rules into the normal copy's ~/.autobot/AGENTS.md.
  const res = importer.importSelected({ homeDir: fx.home, cwd: fx.cwd, targetDir: fx.target, selectedIds: ['codex:agents-md', 'windsurf:global-rules', 'windsurf:project-rules'] });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(memory.globalAgentsPath(), path.join(process.env.AUTOBOT_HOME, 'AGENTS.md'));
  assert.ok(!fs.existsSync(path.join(process.env.HOME, '.autobot', 'AGENTS.md')), 'nothing written under HOME/.autobot');
  const text = memory.loadMemoryText(fx.cwd);
  assert.ok(text.includes('Codex global: run tests first.'));
  assert.ok(text.includes('Windsurf global: be brief.'));
  assert.ok(text.includes('Project rule: tabs.'));
  assert.ok(text.includes('Style rule.'));
  // Akron's default global instructions were kept, the import added below them.
  assert.ok(fs.readFileSync(memory.globalAgentsPath(), 'utf8').startsWith('# Akron Code Agent Instructions'));
});

// ---- VS Code editor settings -> Akron's typography settings ----
const { pathToFileURL } = require('url');
const esm = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

const VSCODE_JSONC = `{
  // my editor
  "editor.fontFamily": "Berkeley Mono, Menlo, monospace",
  "editor.fontSize": 15,
  "editor.tabSize": 4, /* four */
  "editor.wordWrap": "off",
  "editor.lineNumbers": "relative",
  "editor.minimap": { "enabled": true },
  "editor.fontLigatures": "'ss01', 'ss02'",
  "editor.cursorStyle": "block",
  "workbench.colorTheme": "Solarized // Dark",
  "files.autoSave": "afterDelay",
  "files.exclude": { "**/.DS_Store": true, "**/keep": false },
  "terminal.integrated.defaultProfile.osx": "zsh",
  "terminal.integrated.defaultProfile.linux": "bash",
  "editor.bracketPairColorization.enabled": true,
  "[python]": { "editor.tabSize": 4 },
  "git.autofetch": true,
}`;

test('VS Code settings.json with comments: editor keys found, others named as not used', () => {
  const root = path.join(TMP, 'vscode');
  const vsPath = path.join(root, 'settings.json');
  write(vsPath, VSCODE_JSONC);
  const scan = importer.scanExternalConfigs({ homeDir: path.join(root, 'home'), cwd: '', targetDir: path.join(root, 'akron'), vsCodeSettingsPath: vsPath, platform: 'darwin' });
  const it = scan.items.find((i) => i.id === 'vscode:settings');
  assert.ok(it, 'VS Code item found despite comments and a trailing comma');
  assert.deepStrictEqual(it.payload.prefs, {
    'editor.fontFamily': 'Berkeley Mono, Menlo, monospace',
    'editor.fontSize': 15,
    'editor.fontLigatures': "'ss01', 'ss02'",
    'editor.tabSize': 4,
    'editor.wordWrap': 'off',
    'editor.lineNumbers': 'relative',
    'editor.minimap.enabled': true,
    'editor.cursorStyle': 'block',
    'workbench.colorTheme': 'Solarized // Dark',
    'files.autoSave': 'afterDelay',
    'files.exclude': { '**/.DS_Store': true, '**/keep': false },
    'terminal.integrated.defaultProfile': 'zsh', // this platform's profile key only
  });
  // Settings Akron has no place for are named (git.* is not an editor setting, so not listed).
  assert.deepStrictEqual(it.payload.unused, ['[python]', 'editor.bracketPairColorization.enabled']);
  assert.strictEqual(it.count, 14);

  const res = importer.importSelected({ homeDir: path.join(root, 'home'), cwd: '', targetDir: path.join(root, 'akron'), vsCodeSettingsPath: vsPath, selectedIds: ['vscode:settings'] });
  const row = res.summary[0];
  assert.strictEqual(row.pending, true);
  assert.strictEqual(row.prefs['editor.tabSize'], 4);
  assert.deepStrictEqual(row.skipped, [{ name: '[python]', reason: 'not used by Akron' }, { name: 'editor.bracketPairColorization.enabled', reason: 'not used by Akron' }]);
  assert.ok(!fs.existsSync(path.join(root, 'akron', 'imported-prefs.json')), 'no unused prefs file any more');
  assert.ok(Object.keys(row.prefs).every((k) => importer.VSCODE_EDITOR_KEYS.includes(k)));
});

test('VS Code editor settings land in typography; values changed in Akron are kept', async () => {
  const T = await esm('src/typography.js');
  const V = await esm('src/utils/vscodePrefsImport.js');
  assert.deepStrictEqual([...importer.VSCODE_EDITOR_KEYS].sort(), Object.keys(V.VSCODE_EDITOR_MAP).sort(), 'main and renderer agree on the keys');

  // Defaults and validation of the new editor fields.
  const d = T.normalizeTypography(undefined);
  assert.strictEqual(d.editorTabSize, 2);
  assert.strictEqual(d.editorWordWrap, 'on');
  assert.strictEqual(d.editorLineNumbers, 'on');
  assert.strictEqual(d.editorMinimap, false);
  const bad = T.normalizeTypography({ editorTabSize: 40, editorWordWrap: 'sideways', editorLineNumbers: 7, editorMinimap: 'yes' });
  assert.deepStrictEqual([bad.editorTabSize, bad.editorWordWrap, bad.editorLineNumbers, bad.editorMinimap], [2, 'on', 'on', false]);

  const prefs = {
    'editor.fontFamily': 'Berkeley Mono, Menlo, monospace',
    'editor.fontSize': 15,
    'editor.fontLigatures': false,
    'editor.tabSize': 4,
    'editor.wordWrap': 'off',
    'editor.lineNumbers': 'relative',
    'editor.minimap.enabled': true,
  };
  // Fresh Akron: everything maps.
  const fresh = V.applyVsCodeEditorPrefs(undefined, prefs);
  assert.deepStrictEqual(fresh.added, Object.keys(prefs));
  assert.deepStrictEqual(fresh.skipped, []);
  assert.strictEqual(fresh.typography.monoPreset, 'custom');
  assert.strictEqual(fresh.typography.monoCustomFont, 'Berkeley Mono, Menlo, monospace');
  assert.strictEqual(fresh.typography.monoSize, 15);
  assert.strictEqual(fresh.typography.ligatures, false);
  assert.strictEqual(fresh.typography.editorTabSize, 4);
  assert.strictEqual(fresh.typography.editorWordWrap, 'off');
  assert.strictEqual(fresh.typography.editorLineNumbers, 'relative');
  assert.strictEqual(fresh.typography.editorMinimap, true);
  assert.ok(T.resolveMonoFontStack(fresh.typography).startsWith('Berkeley Mono, Menlo'));

  // The user already picked a font and a size in Akron: both kept; the same tab size is not "added".
  const mine = { ...T.DEFAULT_TYPOGRAPHY, monoPreset: 'fira-code', monoSize: 16, editorTabSize: 4 };
  const r = V.applyVsCodeEditorPrefs(mine, { ...prefs, 'editor.wordWrap': 'diagonal', 'editor.hover.delay': 300 });
  assert.strictEqual(r.typography.monoPreset, 'fira-code');
  assert.strictEqual(r.typography.monoSize, 16);
  const reasons = Object.fromEntries(r.skipped.map((x) => [x.name, x.reason]));
  assert.strictEqual(reasons['editor.fontFamily'], 'you already changed it in Akron');
  assert.strictEqual(reasons['editor.fontSize'], 'you already changed it in Akron');
  assert.strictEqual(reasons['editor.tabSize'], 'already the same in Akron');
  assert.strictEqual(reasons['editor.wordWrap'], 'value not understood');
  assert.strictEqual(reasons['editor.hover.delay'], 'not used by Akron');
  assert.deepStrictEqual(r.added, ['editor.fontLigatures', 'editor.lineNumbers', 'editor.minimap.enabled']);

  // finishPrefsImport fills the pending row and the totals.
  const result = { ok: true, addedCount: 3, skippedCount: 1, summary: [
    { id: 'codex:mcp', added: ['a', 'b', 'c'], skipped: [{ name: 'akron', reason: 'points at Akron itself' }] },
    { id: 'vscode:settings', added: [], skipped: [{ name: 'editor.cursorStyle', reason: 'not used by Akron' }], prefs: { 'editor.tabSize': 8, 'editor.fontSize': 14 }, pending: true },
  ] };
  const done = V.finishPrefsImport(result, { theme: 'dark', typography: { ...T.DEFAULT_TYPOGRAPHY, monoSize: 12 } });
  assert.strictEqual(done.changed, true);
  assert.strictEqual(done.settings.typography.editorTabSize, 8);
  assert.strictEqual(done.settings.typography.monoSize, 12);
  assert.strictEqual(done.settings.theme, 'dark');
  const row = done.result.summary[1];
  assert.ok(!('pending' in row) && !('prefs' in row));
  assert.deepStrictEqual(row.added, ['editor.tabSize']);
  assert.deepStrictEqual(row.skipped.map((x) => x.reason), ['you already changed it in Akron', 'not used by Akron']);
  assert.strictEqual(done.result.addedCount, 4);
  assert.strictEqual(done.result.skippedCount, 2);
  // Nothing pending: unchanged.
  const none = V.finishPrefsImport({ ok: true, summary: [result.summary[0]] }, { typography: T.DEFAULT_TYPOGRAPHY });
  assert.strictEqual(none.changed, false);
});

test('VS Code theme, cursor, whitespace, rulers, saving, excludes and terminal land in Akron settings (Cursor parity)', async () => {
  const V = await esm('src/utils/vscodePrefsImport.js');
  const E = await esm('src/editorPrefs.js');
  const prefs = {
    'workbench.colorTheme': 'GitHub Dark Default',
    'editor.cursorStyle': 'block',
    'editor.cursorBlinking': 'smooth',
    'editor.renderWhitespace': 'all',
    'editor.rulers': [80, { column: 120, color: '#f00' }, 'x'],
    'editor.formatOnSave': true,
    'files.autoSave': 'afterDelay',
    'files.autoSaveDelay': 1500,
    'files.exclude': { '**/.git': true, '**/*.pyc': true, 'keep': false },
    'search.exclude': { '**/dist': true },
    'terminal.integrated.fontFamily': 'JetBrains Mono',
    'terminal.integrated.fontSize': 13,
    'terminal.integrated.cursorStyle': 'line',
    'terminal.integrated.cursorBlinking': false,
    'terminal.integrated.defaultProfile': 'zsh',
    'editor.stickyScroll.enabled': true,
  };
  const r = V.applyVsCodePrefs({ theme: 'dark', codeTheme: 'akron' }, prefs);
  assert.strictEqual(r.changed, true);
  assert.strictEqual(r.settings.codeTheme, 'github-dark');
  assert.ok(!('theme' in r.settings) || r.settings.theme === 'dark');
  const ed = r.settings.editorPrefs;
  assert.deepStrictEqual([ed.cursorStyle, ed.cursorBlinking, ed.renderWhitespace, ed.formatOnSave, ed.autoSave, ed.autoSaveDelay],
    ['block', 'smooth', 'all', true, 'afterDelay', 1500]);
  assert.deepStrictEqual(ed.rulers, [80, 120]);
  assert.deepStrictEqual(ed.filesExclude, ['**/.git', '**/*.pyc']);
  assert.deepStrictEqual(ed.searchExclude, ['**/dist']);
  const tm = r.settings.terminalPrefs;
  assert.deepStrictEqual([tm.fontFamily, tm.fontSize, tm.cursorStyle, tm.cursorBlink, tm.defaultProfile], ['JetBrains Mono', 13, 'bar', false, 'zsh']);
  assert.ok(r.added.includes('workbench.colorTheme → GitHub Dark'));
  assert.deepStrictEqual(r.skipped, [{ name: 'editor.stickyScroll.enabled', reason: 'not used by Akron' }]);

  // Light themes go to Akron light; a theme the user already picked is kept.
  assert.deepStrictEqual(V.closestAkronTheme('Solarized Light'), { theme: 'light', codeTheme: 'light', label: 'Light' });
  assert.strictEqual(V.closestAkronTheme('Monokai').codeTheme, 'akron');
  assert.strictEqual(V.closestAkronTheme('One Dark Pro').codeTheme, 'one-dark');
  const kept = V.applyVsCodePrefs({ theme: 'light', codeTheme: 'one-dark' }, { 'workbench.colorTheme': 'GitHub Dark' });
  assert.strictEqual(kept.changed, false);
  assert.strictEqual(kept.skipped[0].reason, 'you already changed it in Akron');
  // Follow the system wins over a fixed theme.
  assert.strictEqual(V.applyVsCodePrefs({}, { 'window.autoDetectColorScheme': true, 'workbench.colorTheme': 'Default Light+' }).settings.theme, 'auto');

  // Values the user changed in Akron are kept; bad values are named.
  const mine = V.applyVsCodePrefs({ editorPrefs: { ...E.DEFAULT_EDITOR_PREFS, cursorStyle: 'underline' } }, { 'editor.cursorStyle': 'block', 'files.autoSave': 'sometimes', 'editor.rulers': 'eighty' });
  const why = Object.fromEntries(mine.skipped.map((x) => [x.name, x.reason]));
  assert.deepStrictEqual(why, { 'editor.cursorStyle': 'you already changed it in Akron', 'files.autoSave': 'value not understood', 'editor.rulers': 'value not understood' });

  // Runtime mapping: Monaco and xterm options, exclude matcher.
  assert.deepStrictEqual(E.monacoEditorOptions(ed), { cursorStyle: 'block', cursorBlinking: 'smooth', renderWhitespace: 'all', rulers: [80, 120] });
  const x = E.xtermOptions('Menlo', 12, tm);
  assert.strictEqual(x.fontSize, 13);
  assert.ok(x.fontFamily.startsWith("'JetBrains Mono', Menlo"));
  assert.strictEqual(x.cursorStyle, 'bar');
  assert.strictEqual(x.cursorBlink, false);
  assert.strictEqual(E.xtermOptions('Menlo', 12, null).fontFamily, 'Menlo');
  const hide = E.excludeMatcher(ed.filesExclude);
  assert.strictEqual(hide('.git'), true);
  assert.strictEqual(hide('src/a/b.pyc'), true);
  assert.strictEqual(hide('src/a/b.py'), false);
  assert.deepStrictEqual(E.normalizeEditorPrefs({ cursorStyle: 'zigzag', rulers: [0, 9999, 40, 40], autoSaveDelay: 5 }).rulers, [40]);
});

test('Project search leaves out the search.exclude globs (rg and the JS walk)', async () => {
  const search = require('../electron/ide/search');
  const root = path.join(TMP, 'search-ex');
  write(path.join(root, 'src', 'a.js'), 'needle\n');
  write(path.join(root, 'out', 'b.js'), 'needle\n');
  write(path.join(root, 'src', 'c.min.js'), 'needle\n');
  const all = await search.searchWorkspace({ cwd: root, query: 'needle', forceJs: true });
  assert.strictEqual(new Set(all.matches.map((m) => m.relPath || m.file)).size, 3);
  for (const forceJs of [true, false]) {
    const r = await search.searchWorkspace({ cwd: root, query: 'needle', forceJs, excludeGlobs: ['**/out', '*.min.js'] });
    const files = [...new Set(r.matches.map((m) => (m.relPath || m.file || '').replace(/\\/g, '/')))];
    assert.strictEqual(files.length, 1, `${r.engine}: ${files.join(', ')}`);
    assert.ok(files[0].endsWith('src/a.js'));
  }
  const ex = search.excludedBy(['node_modules', 'dist/**', '{a,b}.txt']);
  assert.deepStrictEqual(['node_modules/x.js', 'pkg/node_modules/y', 'dist/a', 'src/dist2/a', 'b.txt', 'c.txt'].map(ex), [true, true, true, false, true, false]);
});

test('Cursor and Claude Code MCP entries with no command or address are left out with a reason (46h window round 14, 5 Dec)', () => {
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  const { scanExternalConfigs } = require('../electron/importer');
  const home = fsx.mkdtempSync(px.join(osx.tmpdir(), 'imp-r14-'));
  const target = fsx.mkdtempSync(px.join(osx.tmpdir(), 'imp-r14-akron-'));
  try {
    fsx.mkdirSync(px.join(home, '.cursor'));
    fsx.writeFileSync(px.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: {
      ok: { command: 'npx', args: ['-y', 'x'] },
      remote: { url: 'https://mcp.example.test/sse', headers: { Authorization: 'Bearer h' } },
      broken: { note: 'nothing to start' },
    } }));
    fsx.writeFileSync(px.join(home, '.claude.json'), JSON.stringify({ mcpServers: {
      akron: { type: 'http', url: 'http://127.0.0.1:8766/mcp' },
      gh: { type: 'stdio', command: 'npx', args: ['gh'] },
      empty: { type: 'stdio', command: '  ' },
    } }));
    const { items } = scanExternalConfigs({ homeDir: home, cwd: home, targetDir: target });
    const cur = items.find((i) => i.id === 'cursor:mcp');
    assert.deepEqual(cur.names, ['ok', 'remote']);
    assert.equal(cur.label, 'Cursor MCP Servers (2)');
    assert.deepEqual(cur.payload.remote.headers, { Authorization: 'Bearer h' }, 'kept as written');
    assert.ok(cur.notes.some((n) => /^broken: no command or address/.test(n)));
    const cl = items.find((i) => i.id === 'claude:mcp');
    assert.deepEqual(cl.names, ['gh']);
    assert.equal(cl.payload.gh.type, 'stdio');
    assert.ok(cl.notes.some((n) => /^akron: points at Akron itself/.test(n)));
    assert.ok(cl.notes.some((n) => /^empty: no command or address/.test(n)));
  } finally {
    fsx.rmSync(home, { recursive: true, force: true });
    fsx.rmSync(target, { recursive: true, force: true });
  }
});
