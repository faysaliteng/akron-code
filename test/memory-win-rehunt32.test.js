'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sl = require('../electron/skill-learner');
const tools = require('../electron/tools');
const dep = require('../electron/dep-manager');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem32-')));

test('project memory refuses a .akron symlink', () => {
  const proj = tmp(); const outside = tmp();
  fs.symlinkSync(outside, path.join(proj, '.akron'));
  const r = sl.addStructuredMemory({ content: 'remember zzz alpha', scope: 'project', cwd: proj });
  assert.ok(r.projectWriteFailed);
  assert.deepStrictEqual(fs.readdirSync(outside), []);
});

test('project memory refuses a MEMORY.md symlink', () => {
  const proj = tmp(); const outside = tmp();
  const target = path.join(outside, 'rc'); fs.writeFileSync(target, 'ORIG\n');
  fs.mkdirSync(path.join(proj, '.akron'));
  fs.symlinkSync(target, path.join(proj, '.akron', 'MEMORY.md'));
  const r = sl.addStructuredMemory({ content: 'remember beta unique', scope: 'project', cwd: proj });
  assert.ok(r.projectWriteFailed);
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'ORIG\n');
});

test('project memory still writes in a normal folder', () => {
  const proj = tmp();
  const r = sl.addStructuredMemory({ content: 'normal gamma fact', scope: 'project', cwd: proj });
  assert.ok(r.projectMemoryPath);
  assert.match(fs.readFileSync(path.join(proj, '.akron', 'MEMORY.md'), 'utf8'), /gamma/);
});

test('memory_add ignores a model cwd outside the workspace', async () => {
  const ws = tmp(); const other = tmp();
  await tools.executors.memory_add({ content: 'delta outside fact', scope: 'project', cwd: other }, { workspaceCwd: ws });
  assert.ok(!fs.existsSync(path.join(other, '.akron')));
  assert.ok(fs.existsSync(path.join(ws, '.akron', 'MEMORY.md')));
  const sub = path.join(ws, 'sub'); fs.mkdirSync(sub);
  await tools.executors.memory_add({ content: 'epsilon inside fact', scope: 'project', cwd: sub }, { workspaceCwd: ws });
  assert.ok(fs.existsSync(path.join(sub, '.akron', 'MEMORY.md')));
  const none = tmp();
  await tools.executors.memory_add({ content: 'zeta nows fact', scope: 'project', cwd: none }, {});
  assert.ok(!fs.existsSync(path.join(none, '.akron')));
});

test('windows spawn building quotes spaces and metacharacters', () => {
  const bad = 'C:\\Users\\John Smith\\a&b^c%d';
  const sp = dep.buildSpawn('npm.cmd', ['install', '--prefix', bad], { platform: 'win32', env: { ComSpec: 'cmd.exe' }, resolveNpmCli: () => '' });
  assert.strictEqual(sp.cmd, 'cmd.exe');
  assert.strictEqual(sp.verbatim, true);
  assert.deepStrictEqual(sp.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.strictEqual(sp.args[3], '"' + '"npm.cmd" "install" "--prefix" "' + bad + '"' + '"');
  const viaNode = dep.buildSpawn('npm.cmd', ['install', bad], { platform: 'win32', nodeExe: 'C:\\n\\node.exe', resolveNpmCli: () => 'C:\\n\\npm-cli.js' });
  assert.deepStrictEqual(viaNode, { cmd: 'C:\\n\\node.exe', args: ['C:\\n\\npm-cli.js', 'install', bad], verbatim: false });
  assert.deepStrictEqual(dep.buildSpawn('npm', ['i'], { platform: 'linux' }), { cmd: 'npm', args: ['i'], verbatim: false });
});

test('powershell PATH line is single-quoted', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/shell.js'), 'utf8');
  assert.ok(src.includes(`$env:PATH = '\${joined.replace(/'/g, "''")};'`));
});
