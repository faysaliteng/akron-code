'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A chat folder typed as `/cwd ~/project` reached the IDE as "~/project": the explorer looked
// for a folder named "~" and said "Empty folder or no workspace open" (found while recording
// the website videos, 3 Dec). Temp folders only; HOME points at one for the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('the IDE tree opens a folder given as ~/…', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-idehome-'));
  fs.mkdirSync(path.join(home, 'proj'));
  fs.writeFileSync(path.join(home, 'proj', 'index.html'), '<h1>hi</h1>');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const { readTree } = require('../electron/ide/fs-watcher');
    const res = readTree('~/proj');
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.nodes.map((n) => n.name), ['index.html']);
  } finally {
    process.env.HOME = oldHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('every IDE handler gets the payload folder expanded', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'ipc.js'), 'utf8');
  assert.match(src, /const ipcMain = withHomeExpanded\(rawIpcMain\);/);
  // The wrapper itself, without Electron.
  const calls = [];
  const fake = { handle: (ch, fn) => calls.push([ch, fn]) };
  const m = src.match(/function withHomeExpanded\(raw\) \{[\s\S]*?\n\}/)[0];
  // eslint-disable-next-line no-new-func
  const make = new Function('expandPath', `${m}; return withHomeExpanded;`)((p) => p.replace(/^~/, '/home/u'));
  const ipc = make(fake);
  let got = null;
  ipc.handle('ide:readTree', (e, payload) => { got = payload; });
  calls[0][1]({}, { cwd: '~/proj', x: 1 });
  assert.deepEqual(got, { cwd: '/home/u/proj', x: 1 });
  calls[0][1]({}, { cwd: '/abs/proj' });
  assert.deepEqual(got, { cwd: '/abs/proj' });
  calls[0][1]({}, 'not-an-object');
  assert.equal(got, 'not-an-object');
});

test('/cwd stores the full path, through a main-process expander', () => {
  const root = path.join(__dirname, '..');
  const slash = fs.readFileSync(path.join(root, 'src', 'hooks', 'slashCommands.jsx'), 'utf8');
  assert.match(slash, /dir = \(await window\.autobot\.expandPath\(dir\)\) \|\| dir;/);
  assert.match(fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8'), /expandPath: \(p\) => ipcRenderer\.invoke\('autobot:expandPath', p\)/);
  assert.match(fs.readFileSync(path.join(root, 'electron', 'ipc', 'ipc-features.js'), 'utf8'), /ipcMain\.handle\('autobot:expandPath'/);
});
