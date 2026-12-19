'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 51: data-safety fixes in Import & Migrate (mcp.json, agents, rules, AGENTS.md), the daemon's
// service files, and workspaces.json. Every path is inside a temp folder; the real ~/.autobot is never touched.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt51-')));
process.env.AUTOBOT_HOME = path.join(TMP, 'autobot');
process.env.HOME = path.join(TMP, 'home');
process.env.USERPROFILE = process.env.HOME;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

const importer = require('../electron/importer');
const daemon = require('../electron/daemon');
const workspace = require('../electron/workspace');

test.after(() => { fs.rmSync(TMP, { recursive: true, force: true }); });

let n = 0;
const freshTarget = () => { const d = path.join(TMP, `target-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const list = (dir, re) => fs.readdirSync(dir).filter((f) => re.test(f));
const mcpItem = (servers) => ({ id: 'cursor:mcp', kind: 'mcp', source: 'cursor', label: 'Cursor MCP', payload: servers });

// ---------------------------------------------------------------- 1. mcp.json

test('an unparseable mcp.json is copied to .bak-<ts>, left as it is, and the MCP import is skipped with a reason', () => {
  const target = freshTarget();
  const mcpPath = path.join(target, 'mcp.json');
  const broken = '{ "mcpServers": { "mine": { "command": "keep-me" }, } // hand-edited\n';
  fs.writeFileSync(mcpPath, broken);
  const r = importer.importExternalConfigs({ items: [mcpItem({ fresh: { command: 'npx' } })], targetDir: target, globalAgentsFile: path.join(target, 'AGENTS.md') });
  assert.strictEqual(fs.readFileSync(mcpPath, 'utf8'), broken, 'the user\'s file is never overwritten');
  const baks = list(target, /^mcp\.json\.bak-/);
  assert.strictEqual(baks.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(target, baks[0]), 'utf8'), broken);
  assert.strictEqual(r.mcpSkipped, true);
  assert.match(r.mcpError, /could not be read/);
  assert.ok(r.warnings.some((w) => w.includes(baks[0])));
  assert.strictEqual(r.addedCount, 0);
  assert.deepStrictEqual(r.summary[0].skipped.map((s) => s.name), ['fresh']);
  assert.match(r.summary[0].error, /no MCP servers were imported/);
  assert.ok(r.backups.some((b) => b.file === mcpPath));
});

test('an mcp.json that is JSON but not an object (or a non-object mcpServers) is not replaced either', () => {
  for (const text of ['[1, 2]', '{"mcpServers": ["a"]}']) {
    const target = freshTarget();
    const mcpPath = path.join(target, 'mcp.json');
    fs.writeFileSync(mcpPath, text);
    const r = importer.importExternalConfigs({ items: [mcpItem({ fresh: { command: 'npx' } })], targetDir: target });
    assert.strictEqual(fs.readFileSync(mcpPath, 'utf8'), text);
    assert.strictEqual(r.mcpSkipped, true);
    assert.strictEqual(list(target, /^mcp\.json\.bak-/).length, 1);
  }
});

test('a valid mcp.json is merged atomically (no temp file left, mode 600, other keys kept)', () => {
  const target = freshTarget();
  const mcpPath = path.join(target, 'mcp.json');
  fs.writeFileSync(mcpPath, JSON.stringify({ other: 1, mcpServers: { mine: { command: 'keep-me' } } }));
  const r = importer.importExternalConfigs({ items: [mcpItem({ mine: { command: 'theirs' }, fresh: { command: 'npx' } })], targetDir: target });
  const doc = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
  assert.strictEqual(doc.other, 1);
  assert.strictEqual(doc.mcpServers.mine.command, 'keep-me');
  assert.strictEqual(doc.mcpServers.fresh.command, 'npx');
  assert.ok(!r.mcpSkipped);
  assert.deepStrictEqual(list(target, /\.tmp$|\.bak-/), []);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(mcpPath).mode & 0o777, 0o600);
});

test('a missing or empty mcp.json is simply created', () => {
  const target = freshTarget();
  fs.writeFileSync(path.join(target, 'mcp.json'), '  \n');
  const r = importer.importExternalConfigs({ items: [mcpItem({ fresh: { command: 'npx' } })], targetDir: target });
  assert.ok(!r.mcpSkipped);
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(target, 'mcp.json'), 'utf8')).mcpServers), ['fresh']);
  assert.deepStrictEqual(list(target, /\.bak-/), []);
});

// ---------------------------------------------------------------- 2. agents, rules, AGENTS.md

test('an imported agent never replaces one already in Akron; identical text is a no-op', () => {
  const target = freshTarget();
  const agents = path.join(target, 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'reviewer.md'), 'my own reviewer');
  fs.writeFileSync(path.join(agents, 'same.md'), 'same text');
  const items = [
    { id: 'claude:agent:reviewer', kind: 'agent', source: 'claude', payload: { filename: 'reviewer.md', content: 'imported reviewer' } },
    { id: 'claude:agent:same', kind: 'agent', source: 'claude', payload: { filename: 'same.md', content: 'same text' } },
    { id: 'claude:agent:new', kind: 'agent', source: 'claude', payload: { filename: 'new.md', content: 'brand new' } },
  ];
  const r = importer.importExternalConfigs({ items, targetDir: target });
  assert.strictEqual(fs.readFileSync(path.join(agents, 'reviewer.md'), 'utf8'), 'my own reviewer');
  assert.strictEqual(fs.readFileSync(path.join(agents, 'new.md'), 'utf8'), 'brand new');
  const by = Object.fromEntries(r.summary.map((s) => [s.id, s]));
  assert.deepStrictEqual(by['claude:agent:reviewer'].skipped, [{ name: 'reviewer.md', reason: 'already in Akron — kept yours' }]);
  assert.deepStrictEqual(by['claude:agent:same'].skipped, [{ name: 'same.md', reason: 'already in Akron' }]);
  assert.deepStrictEqual(by['claude:agent:new'].added, ['new.md']);
  assert.deepStrictEqual(list(agents, /\.bak-|\.tmp$/), []);
});

test('a re-import that changes a rules copy and its AGENTS.md block backs both up first and reports it', () => {
  const target = freshTarget();
  const agentsMd = path.join(target, 'AGENTS.md');
  fs.writeFileSync(agentsMd, '# Mine\n\nKeep it short.\n');
  const item = (content) => ({ id: 'codex:agents-md', kind: 'rules', source: 'codex', scope: 'global', payload: { filename: 'AGENTS.codex.md', name: '~/.codex/AGENTS.md', content } });
  const first = importer.importExternalConfigs({ items: [item('Run tests first.')], targetDir: target, globalAgentsFile: agentsMd });
  assert.deepStrictEqual(first.backups, [], 'appending a new block replaces nothing');
  const rulesDir = path.join(target, 'imported-rules');
  // The user edits inside the imported block and in the copy.
  fs.writeFileSync(agentsMd, fs.readFileSync(agentsMd, 'utf8').replace('Run tests first.', 'Run tests first. (my note)'));
  fs.writeFileSync(path.join(rulesDir, 'AGENTS.codex.md'), 'Run tests first. (my copy)');
  const edited = fs.readFileSync(agentsMd, 'utf8');

  const second = importer.importExternalConfigs({ items: [item('Lint too.')], targetDir: target, globalAgentsFile: agentsMd });
  assert.ok(fs.readFileSync(agentsMd, 'utf8').includes('Lint too.'));
  assert.ok(fs.readFileSync(agentsMd, 'utf8').startsWith('# Mine\n\nKeep it short.'));
  const mdBaks = list(target, /^AGENTS\.md\.bak-/);
  assert.strictEqual(mdBaks.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(target, mdBaks[0]), 'utf8'), edited);
  const ruleBaks = list(rulesDir, /^AGENTS\.codex\.md\.bak-/);
  assert.strictEqual(ruleBaks.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(rulesDir, ruleBaks[0]), 'utf8'), 'Run tests first. (my copy)');
  assert.strictEqual(second.backups.length, 2);
  assert.strictEqual(second.summary[0].backups.length, 2);

  // Same text again: nothing written, nothing backed up.
  const third = importer.importExternalConfigs({ items: [item('Lint too.')], targetDir: target, globalAgentsFile: agentsMd });
  assert.deepStrictEqual(third.backups, []);
  assert.strictEqual(list(target, /^AGENTS\.md\.bak-/).length, 1);
  assert.deepStrictEqual(list(target, /\.tmp$/), []);
});

test('an AGENTS.md that is a link is written through and stays a link', { skip: process.platform === 'win32' }, () => {
  const target = freshTarget();
  const real = path.join(target, 'CLAUDE.md');
  const link = path.join(target, 'AGENTS.md');
  fs.writeFileSync(real, '# Shared\n');
  fs.symlinkSync(real, link);
  importer.upsertInstructionsBlock(link, 'k', 'Imported', 'Rule one.');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.ok(fs.readFileSync(real, 'utf8').includes('Rule one.'));
});

// ---------------------------------------------------------------- 3. daemon service files

const NASTY = 'R&D <x> 100% $HOME "q" \'s\'';

/** Split one systemd command line the way systemd does (quotes, C escapes, $$ and %% undone). */
function systemdSplit(line) {
  const out = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === ' ') i += 1;
    if (i >= line.length) break;
    let w = '';
    if (line[i] === '"') {
      i += 1;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\') { const c = line[i + 1]; w += c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c; i += 2; } else { w += line[i]; i += 1; }
      }
      i += 1;
    } else {
      while (i < line.length && line[i] !== ' ') { w += line[i]; i += 1; }
    }
    out.push(w.replace(/\$\$/g, '$').replace(/%%/g, '%'));
  }
  return out;
}

test('launchd plist escapes every value and round-trips a folder named "R&D <x> 100% $HOME"', () => {
  const cwd = path.join(TMP, NASTY);
  const dataDir = path.join(TMP, 'data & <log>');
  const d = daemon.serviceDescriptor({ platform: 'darwin', homeDir: TMP, nodeBin: '/opt/n&de/node', cliPath: '/a<b>/akron.js', cwd, dataDir });
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|apos;)/.test(d.content), 'no raw & in the XML');
  assert.ok(!d.content.includes('<x>'));
  if (process.platform === 'darwin') {
    const f = path.join(TMP, 'svc.plist');
    fs.writeFileSync(f, d.content);
    execFileSync('plutil', ['-lint', f]);
    const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', f], { encoding: 'utf8' }));
    assert.deepStrictEqual(json.ProgramArguments, ['/opt/n&de/node', '/a<b>/akron.js', 'daemon', 'start', '--foreground', '--cwd', cwd]);
    assert.strictEqual(json.WorkingDirectory, cwd);
    assert.strictEqual(json.StandardOutPath, path.join(dataDir, 'daemon.log'));
  }
});

test('systemd unit quotes Exec arguments and doubles % and $', () => {
  const cwd = `/srv/${NASTY} back\\slash`;
  const d = daemon.serviceDescriptor({ platform: 'linux', homeDir: TMP, nodeBin: '/usr/bin/node', cliPath: '/opt/akron 100%/akron.js', cwd, dataDir: TMP });
  const exec = d.content.split('\n').find((l) => l.startsWith('ExecStart='));
  assert.ok(!exec.replace(/%%/g, '').includes('%'), 'every % doubled');
  assert.ok(!exec.replace(/\$\$/g, '').includes('$'), 'every $ doubled');
  assert.deepStrictEqual(systemdSplit(exec.slice('ExecStart='.length)), ['/usr/bin/node', '/opt/akron 100%/akron.js', 'daemon', 'start', '--foreground', '--cwd', cwd]);
  const wd = d.content.split('\n').find((l) => l.startsWith('WorkingDirectory='));
  assert.strictEqual(wd.slice('WorkingDirectory='.length).replace(/%%/g, '%'), cwd);
  assert.throws(() => daemon.serviceDescriptor({ platform: 'linux', homeDir: TMP, cwd: '/a\nb', dataDir: TMP }), /line break/);
});

test('Windows .cmd doubles % inside the quoted paths', () => {
  const d = daemon.serviceDescriptor({ platform: 'win32', homeDir: TMP, nodeBin: 'C:\\Node 100%\\node.exe', cliPath: 'C:\\R&D <x>\\akron.js', cwd: 'C:\\Users\\me\\R&D <x> 100% $HOME', dataDir: TMP });
  assert.strictEqual(d.content, '@echo off\r\n"C:\\Node 100%%\\node.exe" "C:\\R&D <x>\\akron.js" daemon start --foreground --cwd "C:\\Users\\me\\R&D <x> 100%% $HOME"\r\n');
});

test('install refuses a folder the unit cannot hold; uninstall still removes the file', () => {
  const homeDir = path.join(TMP, 'svc-home');
  const ok = daemon.installDaemonService({ platform: 'linux', homeDir, dataDir: TMP, cwd: '/fine' });
  assert.ok(ok.ok && fs.existsSync(ok.filePath));
  const bad = daemon.installDaemonService({ platform: 'linux', homeDir, dataDir: TMP, cwd: '/a\nb' });
  assert.strictEqual(bad.ok, false);
  const un = daemon.uninstallDaemonService({ platform: 'linux', homeDir, dataDir: TMP, cwd: '/a\nb' });
  assert.ok(un.ok && un.removed);
});

// ---------------------------------------------------------------- 4. workspaces.json

test('workspaces.json: an unparseable file is copied to .bad-<ts> once before a write replaces it', () => {
  const dir = path.join(TMP, 'ws');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'workspaces.json');
  const broken = '{"c1": {"dir": "/x"}, ';
  fs.writeFileSync(file, broken);
  assert.deepStrictEqual(workspace.read(file), {});
  assert.deepStrictEqual(workspace.read(file), {}, 'a second read makes no second copy');
  const bads = list(dir, /^workspaces\.json\.bad-/);
  assert.strictEqual(bads.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, bads[0]), 'utf8'), broken);
  workspace.write({ c2: { dir: '/y' } }, file);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { c2: { dir: '/y' } });
  assert.deepStrictEqual(list(dir, /\.tmp$/), [], 'atomic write leaves no temp file');
  assert.strictEqual(fs.readFileSync(path.join(dir, bads[0]), 'utf8'), broken, 'the copy survives the write');
  // A missing file is just empty, never "bad".
  assert.deepStrictEqual(workspace.read(path.join(dir, 'none.json')), {});
  assert.strictEqual(list(dir, /^none\.json\.bad-/).length, 0);
});
