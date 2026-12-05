'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec 2026: the chip said grok-4-fast while Claude answered. The Single
// Model preset kept the chat's model and borrowed the team's first account. A model
// and its account now always travel together.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'tutorialPresets.js')).href);
const team = { enabled: false, providers: [
  { model: 'claude-fable-5-2', oauthProvider: 'claude:me', transport: 'cli' },
  { model: 'claude-opus-5-5', oauthProvider: 'claude:work', transport: 'cli' },
] };

test("the owner's case: a model picked with /model keeps its own account", async () => {
  const { applyBeginnerPreset } = await load();
  const r = applyBeginnerPreset('direct', { provider: { model: 'grok-4-fast', oauthProvider: 'grok:grok-cli', transport: 'cli', routingMode: 'auto' }, orchestrator: team });
  assert.equal(r.provider.model, 'grok-4-fast');
  assert.equal(r.provider.oauthProvider, 'grok:grok-cli', 'not the first team row\'s Claude account');
  assert.equal(r.provider.routingMode, 'direct');
  assert.match(r.notice, /Single Pinned Model \(grok-4-fast\)/);
});

test('from Auto, a remembered model the team has comes with that row\'s account', async () => {
  const { applyBeginnerPreset } = await load();
  const r = applyBeginnerPreset('direct', { provider: { model: 'auto', oauthProvider: 'claude:me', transport: 'cli', lastDirectModel: 'claude-opus-5-5', routingMode: 'auto' }, orchestrator: team });
  assert.deepEqual([r.provider.model, r.provider.oauthProvider], ['claude-opus-5-5', 'claude:work']);
});

test('from Auto, a remembered model the team lacks gives the first row whole, never a mixed pair', async () => {
  const { applyBeginnerPreset } = await load();
  const r = applyBeginnerPreset('direct', { provider: { model: 'auto', oauthProvider: 'claude:me', transport: 'cli', lastDirectModel: 'grok-4-fast', routingMode: 'auto' }, orchestrator: team });
  assert.deepEqual([r.provider.model, r.provider.oauthProvider], ['claude-fable-5-2', 'claude:me']);
  for (const id of ['orchestrator', 'swarm']) {
    const o = applyBeginnerPreset(id, { provider: { model: 'grok-4-fast', oauthProvider: 'grok:grok-cli', transport: 'cli' }, orchestrator: team });
    assert.deepEqual([o.provider.model, o.provider.oauthProvider], ['grok-4-fast', 'grok:grok-cli'], id);
  }
});
