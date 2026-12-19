require('./helpers/seal-home');
'use strict';
// Round 20 fixes made directly: MCP duplicate detection by transport class and no url on stdio servers, an
// ambiguous url+command project server stays refused, a good key moved aside is never written over a placed key.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('mcp autoconnect: SSE servers dedupe against the http entry; url+command needs an explicit type', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/mcp-autoconnect.js'), 'utf8');
  assert.match(src, /const cls = \(t\) => \(t === 'sse' \|\| t === 'http' \? 'http' : 'stdio'\);/);
  assert.match(src, /\(def\.url && def\.command \? '' :/);
  assert.match(src, /const useUrl = def\.url && transport !== 'stdio';/);
});

test('a good key moved aside goes back only where no key was placed meanwhile', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh20-key-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  const store = require('../electron/secretstore');
  const KEY = path.join(home, 'master.key');
  fs.writeFileSync(KEY, 'damaged\n');
  const old = new Date(Date.now() - 60000); fs.utimesSync(KEY, old, old);
  const realRename = fs.renameSync; const realLink = fs.linkSync;
  let step = 0;
  fs.renameSync = function (a, b) {
    const r = realRename.call(this, a, b);
    if (step === 0 && String(a) === KEY && String(b).includes('.bad-')) {
      step = 1;
      fs.writeFileSync(String(b), '34'.repeat(32) + '\n'); // what we moved turns out to be a repaired good key
      fs.writeFileSync(KEY, '56'.repeat(32) + '\n'); // and another process already placed its key
    }
    return r;
  };
  fs.linkSync = function (a, b) { if (step === 1 && String(b) === KEY && String(a).includes('.bad-')) { const e = new Error('no links'); e.code = 'EPERM'; throw e; } return realLink.call(this, a, b); };
  try { store.set('E', 'five'); } finally { fs.renameSync = realRename; fs.linkSync = realLink; }
  assert.strictEqual(fs.readFileSync(KEY, 'utf8').trim(), '56'.repeat(32), 'the placed key is never written over');
  assert.strictEqual(store.get('E'), 'five');
});
