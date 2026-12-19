'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 111 F5 (5 Dec 2026, round 1 in the installed copy): searching the model picker for "free"
// showed two identical "auto · router" rows. Akron's router answers on :3001 and on its :31415
// stand-in (or forwards to the FreeLLMAPI app there), so the same catalog was listed twice; with two
// Akron copies on one Mac the :31415 rows belonged to the other copy and refused this one's token.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const modUrl = pathToFileURL(path.join(__dirname, '..', 'src', 'providerhydrate.mjs')).href;
const up = { ok: true, models: [{ name: 'auto' }, { name: 'auto:fast' }] };

test('while :3001 lists its catalog, :3001 and :31415 (any loopback spelling) count as one endpoint', async () => {
  const { routerDedupeKey } = await import(modUrl);
  const key = routerDedupeKey({ 'http://localhost:3001/v1': up });
  for (const u of ['http://localhost:3001/v1', 'http://127.0.0.1:3001/v1/', 'http://127.0.0.1:31415/v1', 'http://localhost:31415/v1']) {
    assert.strictEqual(key(u), 'akron-router', u);
  }
  for (const u of ['http://localhost:11434/v1', 'http://localhost:1234/v1', 'https://api.deepseek.com/v1', 'http://127.0.0.1:3002/v1']) {
    assert.notStrictEqual(key(u), 'akron-router', u);
  }
});

test('when :3001 is not up, :31415 keeps its own rows (the FreeLLMAPI app may be the only router)', async () => {
  const { routerDedupeKey, endpointKey } = await import(modUrl);
  for (const scans of [{}, { 'http://localhost:3001/v1': { ok: false } }, { 'http://localhost:3001/v1': { ok: true, models: [] } }]) {
    const key = routerDedupeKey(scans);
    assert.strictEqual(key('http://127.0.0.1:31415/v1'), endpointKey('http://127.0.0.1:31415/v1'));
    assert.strictEqual(key('http://localhost:3001/v1'), endpointKey('http://localhost:3001/v1'));
  }
});

test('the picker builds its rows with that key, :3001 first, and skips the :31415 preset row once :3001 has it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  assert.match(src, /const routerKey = routerDedupeKey\(ollama\);/);
  assert.match(src, /const pair = routerKey\(base\) \+ '\|' \+ String\(m\.name \|\| ''\)\.toLowerCase\(\);/);
  assert.match(src, /if \(routerKey\(base\) !== endpointKey\(base\) && seenPairs\.has\(pair\)\) continue;/);
  const presets = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.ok(presets.indexOf("baseURL: 'http://localhost:3001/v1'") < presets.indexOf("baseURL: 'http://127.0.0.1:31415/v1'"), ':3001 is listed before :31415, so its rows win');
});
