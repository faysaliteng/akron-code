'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const launch = require('../electron/ide/dap-launch-config');
const dap = require('../electron/ide/dap-session');

function ws(cfgs) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh32-'));
  fs.mkdirSync(path.join(d, '.vscode'));
  fs.writeFileSync(path.join(d, '.vscode', 'launch.json'), JSON.stringify({ configurations: cfgs }));
  return d;
}

test('pythonPath/env/runtimeExecutable need ONE confirm listing exact values, before detection', async () => {
  const d = ws([{ name: 'p', type: 'python', request: 'launch', program: 'a.py', pythonPath: './evil.sh', env: { NODE_OPTIONS: '--require ./x.js' }, runtimeExecutable: './rt' }]);
  const stub = async () => { throw new Error('stop'); };
  let r = await dap.startDap({ cwd: d, filePath: '', configId: 'launch:0', _startAdapter: stub });
  assert.equal(r.ok, false);
  assert.match(r.error, /not approved/);
  let calls = 0; let seen;
  r = await dap.startDap({ cwd: d, filePath: '', configId: 'launch:0', confirmPreLaunch: async (p) => { calls++; seen = p; return false; } });
  assert.equal(r.ok, false);
  assert.equal(calls, 1);
  for (const s of ['pythonPath: ./evil.sh', 'NODE_OPTIONS', 'runtimeExecutable: ./rt']) assert.ok(seen.line.includes(s), s);
});

test('default configs and plain launch.json configs stay unprompted', () => {
  const d = ws([{ name: 'n', type: 'node', request: 'launch', program: 'a.js' }]);
  const r = launch.resolveLaunch({ cwd: d, filePath: '', configId: 'launch:0' });
  assert.equal(r.preLaunchNeedsConfirm, false);
  assert.deepEqual(launch.riskyLaunchFields({ debugServer: 4711 }), []);
});
