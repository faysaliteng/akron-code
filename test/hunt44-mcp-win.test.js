'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { winSpawnTarget } = require('../electron/mcp');

test('MCP stdio on Windows: a bare "npx" resolves to npx.cmd on PATH and runs through cmd.exe', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mcpwin-'));
  fs.writeFileSync(path.join(dir, 'npx.cmd'), '@echo off\n');
  const r = winSpawnTarget('npx', ['-y', 'some-mcp'], { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, 'win32');
  assert.equal(r.verbatim, true);
  assert.equal(r.cmd, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(r.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(r.args[3], /npx\.cmd/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('MCP stdio: other platforms and .exe targets spawn directly', () => {
  assert.deepEqual(winSpawnTarget('npx', ['a'], {}, 'darwin'), { cmd: 'npx', args: ['a'], verbatim: false });
  const r = winSpawnTarget('C:\\tools\\server.exe', ['a'], {}, 'win32');
  assert.equal(r.verbatim, false);
  assert.equal(r.cmd, 'C:\\tools\\server.exe');
});

test('REA call keeps an MCP tool error as an error result', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(src, /if \(out && typeof out === 'object' && out\.isError\) return \{ content: String\(out\.content \|\| 'The REA tool failed\.'\), isError: true \}/);
});
