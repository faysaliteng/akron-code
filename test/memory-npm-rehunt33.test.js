'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tools = require('../electron/tools');
const dep = require('../electron/dep-manager');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem33-')));

test('memory_add rejects a cwd that is a repo symlink to outside', async () => {
  const ws = tmp(); const outside = tmp();
  fs.symlinkSync(outside, path.join(ws, 'link'));
  await tools.executors.memory_add({ content: 'symlink escape fact', scope: 'project', cwd: path.join(ws, 'link') }, { workspaceCwd: ws });
  assert.ok(!fs.existsSync(path.join(outside, '.akron')));
  assert.deepStrictEqual(fs.readdirSync(outside), []);
});

test('memory_add says so when no project folder is open', async () => {
  const r = await tools.executors.memory_add({ content: 'no workspace fact one', scope: 'project' }, {});
  assert.match(r, /user memory only/);
});

test('memory_add appends the warning when the project write failed', async () => {
  const ws = tmp(); const outside = tmp();
  fs.symlinkSync(outside, path.join(ws, '.akron'));
  const r = await tools.executors.memory_add({ content: 'blocked write fact two', scope: 'project' }, { workspaceCwd: ws });
  assert.match(r, /could not be written|not written/);
  assert.deepStrictEqual(fs.readdirSync(outside), []);
});

test('buildSpawn uses the node next to npm-cli, never Akron itself', () => {
  const sp = dep.buildSpawn('npm.cmd', ['i'], { platform: 'win32', env: { ComSpec: 'cmd.exe' }, resolveNpmCli: () => ({ cli: 'C:\\n\\npm-cli.js', node: 'C:\\n\\node.exe' }) });
  assert.strictEqual(sp.cmd, 'C:\\n\\node.exe');
  assert.deepStrictEqual(sp.args, ['C:\\n\\npm-cli.js', 'i']);
});

test('findNpmCli returns cli plus a node that exists, else nothing', () => {
  const d = tmp();
  const cli = path.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, '');
  const env = { PATH: d };
  assert.strictEqual(dep.findNpmCli(env), '');
  const exe = path.join(d, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.writeFileSync(exe, '');
  assert.deepStrictEqual(dep.findNpmCli(env), { cli, node: exe });
});

test('electron without a real node falls back to cmd.exe', () => {
  const had = process.versions.electron;
  Object.defineProperty(process.versions, 'electron', { value: '30.0.0', configurable: true });
  try {
    const sp = dep.buildSpawn('npm.cmd', ['i'], { platform: 'win32', env: { ComSpec: 'cmd.exe' }, resolveNpmCli: () => 'C:\\n\\npm-cli.js' });
    assert.strictEqual(sp.cmd, 'cmd.exe');
    assert.ok(sp.verbatim);
  } finally { if (had === undefined) delete process.versions.electron; }
});
