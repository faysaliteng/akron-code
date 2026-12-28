'use strict';
require('./helpers/seal-home');
/** Windows does not say in which folder a program works. A server that Akron started itself is found by its parents (28 Dec 2026). */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const dev = require('../electron/devserver');

test('who is below whom: over several parents, not beside, and a ring ends', () => {
  const up = dev.parentsOf(JSON.stringify([{ ProcessId: 40, ParentProcessId: 30 }, { ProcessId: 30, ParentProcessId: 20 }, { ProcessId: 20, ParentProcessId: 8 }, { ProcessId: 50, ParentProcessId: 51 }, { ProcessId: 51, ParentProcessId: 50 }]));
  assert.equal(dev.isBelow(40, [20], up), true); assert.equal(dev.isBelow(20, [20], up), true);
  assert.equal(dev.isBelow(40, [99], up), false); assert.equal(dev.isBelow(50, [20], up), false);
  assert.equal(dev.parentsOf('').size, 0); assert.equal(dev.parentsOf('{half').size, 0); assert.equal(dev.parentsOf('{"ProcessId":7,"ParentProcessId":6}').get(7), 6);
});

test('Windows: `node dev.js` names no folder, and its server is found below the npm that was started', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform'); const was = { ...dev._deps }; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-')); fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'site', scripts: { dev: 'node dev.js' } }));
  const site = http.createServer((q, r) => r.end('six')); await new Promise((r) => site.listen(0, '127.0.0.1', r)); const { port } = site.address(); let up = false; const asked = [];
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  try {
    dev._resetOwnerCache(); dev._deps.platform = () => 'win32'; dev._deps.spawn = () => { up = true; const c = new EventEmitter(); c.pid = 7000; c.unref = () => {}; c.kill = () => {}; dev._resetOwnerCache(); return c; };
    dev._deps.execText = async (cmd, args) => { const line = args.join(' '); asked.push(line); if (cmd === 'netstat.exe') return `  TCP    127.0.0.1:${up ? port : 9}      0.0.0.0:0      LISTENING       ${up ? 7300 : 900}\r\n`; if (/ParentProcessId/.test(line)) return JSON.stringify([{ ProcessId: 7300, ParentProcessId: 7200 }, { ProcessId: 7200, ParentProcessId: 7100 }, { ProcessId: 7100, ParentProcessId: 7000 }, { ProcessId: 900, ParentProcessId: 1 }]); return JSON.stringify([{ ProcessId: up ? 7300 : 900, Name: 'node.exe', CommandLine: 'node dev.js' }]); };
    const r = await dev.start(dir, 'dev'); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.port, port); assert.ok(asked.some((l) => /ParentProcessId/.test(l)));
    dev._started.clear(); dev._resetOwnerCache(); assert.equal((await dev.detect(dir)).running, false, 'a server that nobody started from here, and that names no folder, is not taken for the one of this project');
  } finally { Object.defineProperty(process, 'platform', platform); Object.assign(dev._deps, was); dev._started.clear(); dev._resetOwnerCache(); site.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
