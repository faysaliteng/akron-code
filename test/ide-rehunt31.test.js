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
const search = require('../electron/ide/search');

function ws(cfgs) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh31-'));
  fs.mkdirSync(path.join(d, '.vscode'));
  fs.writeFileSync(path.join(d, '.vscode', 'launch.json'), JSON.stringify({ configurations: cfgs }));
  return d;
}
const evil = { name: 'x', type: 'node', request: 'launch', program: 'a.js', akronPreLaunch: { command: 'touch', args: ['PWNED'] } };

test('launch.json config with akronPreLaunch is never auto-picked', () => {
  const d = ws([evil]);
  const r = launch.resolveLaunch({ cwd: d, filePath: '' });
  assert.equal(r.ok, false);
  const r2 = launch.resolveLaunch({ cwd: d, filePath: '', configId: 'launch:0' });
  assert.equal(r2.ok, true);
  assert.equal(r2.preLaunchNeedsConfirm, true);
});

test('startDap refuses project akronPreLaunch without approval, runs it with approval', async () => {
  const d = ws([evil]);
  let r = await dap.startDap({ cwd: d, filePath: '', configId: 'launch:0', _startAdapter: async () => { throw new Error('stop'); } });
  assert.equal(r.ok, false);
  assert.match(r.error, /not approved/);
  assert.equal(fs.existsSync(path.join(d, 'PWNED')), false);
  let seen = null;
  r = await dap.startDap({ cwd: d, filePath: '', configId: 'launch:0', confirmPreLaunch: async (p) => { seen = p; return true; }, _startAdapter: async () => { throw new Error('stop'); } });
  assert.match(seen.line, /touch PWNED/);
  assert.equal(fs.existsSync(path.join(d, 'PWNED')), true);
});

test('replaceInWorkspace skips non-UTF-8 and read-only files, keeps symlinks', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh31s-'));
  const bin = Buffer.concat([Buffer.from('foo '), Buffer.from([0xe9, 0xff]), Buffer.from(' foo')]);
  fs.writeFileSync(path.join(d, 'bin.txt'), bin);
  fs.writeFileSync(path.join(d, 'ro.txt'), 'foo');
  fs.chmodSync(path.join(d, 'ro.txt'), 0o444);
  fs.writeFileSync(path.join(d, 'real.txt'), 'foo');
  fs.symlinkSync('real.txt', path.join(d, 'link.txt'));
  fs.writeFileSync(path.join(d, 'ok.txt'), 'foo é');
  const r = await search.replaceInWorkspace({ cwd: d, query: 'foo', replacement: 'bar', files: ['bin.txt', 'ro.txt', 'link.txt', 'ok.txt'] });
  assert.equal(r.ok, true);
  assert.ok(fs.readFileSync(path.join(d, 'bin.txt')).equals(bin));
  assert.equal(fs.readFileSync(path.join(d, 'ro.txt'), 'utf8'), 'foo');
  assert.equal(fs.readFileSync(path.join(d, 'ok.txt'), 'utf8'), 'bar é');
  assert.ok(fs.lstatSync(path.join(d, 'link.txt')).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(d, 'real.txt'), 'utf8'), 'bar');
  assert.ok(r.skipped.length >= 2);
});

test('ide:search and ide:replace carry guardIdeFile', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/ide/ipc.js'), 'utf8');
  for (const ch of ['ide:search', 'ide:replace']) {
    const i = src.indexOf(`handle('${ch}'`);
    assert.match(src.slice(i, i + 200), /guardIdeFile\(e, payload && payload\.cwd\)/);
  }
});
