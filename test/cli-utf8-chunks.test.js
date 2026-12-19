'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: CLI output was decoded chunk by chunk, so a character split between two pipe
// reads became two U+FFFD in replies and tool arguments.
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeChunk } = require('../electron/cli-runner');

test('a character split across chunks decodes whole, per child and per stream', () => {
  const child = {};
  const b = Buffer.from('{"text":"café 漢字 🙂"}\n');
  let out = '';
  for (let i = 0; i < b.length; i++) out += decodeChunk(child, 'out', b.subarray(i, i + 1));
  assert.equal(out, b.toString('utf8'));
  assert.equal(decodeChunk(child, 'err', Buffer.from('é')), 'é');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.ok(!/\+= d\.toString\('utf8'\)|chunk\.toString\('utf8'\)\)/.test(src), 'no per-chunk decoding left');
});

test('a changed or removed API key / Copilot token never reuses the old CLI process (hunt, 12 Dec 2026)', () => {
  const { cliSessionKey, credTag } = require('../electron/cli-runner');
  const k = (p) => cliSessionKey('claude', '/bin/claude', '/w', { model: 'm', ...p }, 'auto', '');
  assert.notEqual(k({ apiKey: 'sk-1' }), k({}));
  assert.notEqual(k({ apiKey: 'sk-1' }), k({ apiKey: 'sk-2' }));
  assert.notEqual(k({ copilotToken: 'a' }), k({ copilotToken: 'b' }));
  assert.equal(k({}), k({}));
  assert.ok(!k({ apiKey: 'sk-SECRET' }).includes('sk-SECRET'));
  assert.equal(credTag({}), '');
});
