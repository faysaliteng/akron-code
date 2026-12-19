'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: a remote terminal whose socket could not even be made (no server URL) returned
// ok:true and left an empty tab that never closed, buffering every keystroke.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('a remote terminal that cannot be set up returns the error instead of a dead tab', () => {
  const envPath = require.resolve(path.join(__dirname, '..', 'electron', 'environments'));
  const saved = require.cache[envPath];
  require.cache[envPath] = { id: envPath, filename: envPath, loaded: true, exports: {
    isRemoteActive: () => true,
    getActive: () => ({ kind: 'remote', id: 'srv1', cwd: '/w' }),
    getRemoteWsUrl: () => { throw new Error('Remote server URL required'); },
  } };
  try {
    const pty = require('../electron/ide/pty');
    const r = pty.createPty({ cwd: '/w' }, { onData: () => {}, onExit: () => {} });
    assert.equal(r.ok, false);
    assert.match(r.error, /Remote server URL required/);
    assert.ok(!pty.listPtys().some((p) => p.backend === 'remote-ws-pty'), 'no session left behind');
  } finally {
    if (saved) require.cache[envPath] = saved; else delete require.cache[envPath];
  }
});
