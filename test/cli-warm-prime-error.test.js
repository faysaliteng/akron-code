'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The warm-up `<cli> --version` for a CLI without a persistent worker (grok, kimi, gemini) had
// no 'error' handler: a failed spawn (ENOENT) threw an unhandled 'error' event and killed
// `akron -p` after its image was already made (5 Dec 2026, grok 1.0.104).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { warmCliWorker } = require('../electron/cli-runner');

test('a failing warm-up spawn is handled, not thrown', async () => {
  const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'warm-')), 'grok');
  fs.writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
  let child = null;
  const spawnImpl = () => { child = new EventEmitter(); child.kill = () => {}; child.unref = () => {}; return child; };
  const r = await warmCliWorker({ oauthProvider: 'grok', model: 'grok-4' }, { cwd: os.tmpdir(), resolveBin: async () => bin, spawnImpl, forceWarmPool: true });
  assert.equal(r, null);
  assert.ok(child, 'the warm-up ran');
  assert.ok(child.listenerCount('error') >= 1, 'an error handler is attached');
  assert.doesNotThrow(() => child.emit('error', Object.assign(new Error('spawn grok ENOENT'), { code: 'ENOENT' })));
});
