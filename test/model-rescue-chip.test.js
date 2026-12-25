'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec 2026 ("Yes, fix it"): the composer chip said grok-4-fast while the
// answer came from claude-fable-5-2, because the chosen account could not run and
// the turn continued on another one. The chip now says where the chat continued.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test('the move is shown only while the chat is still set to the model that could not run', async () => {
  const r = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'modelRescue.js')).href);
  const s = memStore();
  r.recordRescue('c1', { from: 'grok-4-fast', to: 'claude-fable-5-2', reason: 'Grok needs sign-in' }, s);
  assert.equal(r.rescueFor('c1', 'grok-4-fast', s).to, 'claude-fable-5-2');
  assert.equal(r.rescueFor('c1', 'claude-opus-5-5', s), null, 'another model chosen: nothing to say');
  assert.equal(r.rescueFor('c2', 'grok-4-fast', s), null, 'other chats are not affected');
  assert.match(r.rescueTitle(r.rescueFor('c1', 'grok-4-fast', s)), /^grok-4-fast could not run \(Grok needs sign-in\), so this chat continued on claude-fable-5-2\./);
  assert.equal(r.clearIfRan('c1', 'claude-fable-5-2', s), false, 'a turn on the stand-in does not clear it');
  assert.equal(r.clearIfRan('c1', 'grok-4-fast', s), true, 'the chosen model ran again: cleared');
  assert.equal(r.rescueFor('c1', 'grok-4-fast', s), null);
  r.recordRescue('c3', { from: 'x', to: 'x' }, s);
  assert.equal(r.rescueFor('c3', 'x', s), null, 'no move when it ran where it was asked');
});

test('the main process reports the move, and the chip and event stream use it', async () => {
  const oh = require('../electron/orch-hydrate');
  let got = null;
  const hydrate = async (p) => { if (p.model === 'grok-4-fast') { const e = new Error('Grok needs sign-in — open Settings'); e.code = 'provider_needs_signin'; throw e; } return { ...p, accessToken: 't' }; };
  const out = await oh.hydrateOrRescue({ model: 'grok-4-fast', oauthProvider: 'grok:cli', routingMode: 'direct' }, { providers: [{ model: 'claude-fable-5-2', oauthProvider: 'claude:me' }] }, hydrate, (text, info) => { got = { text, info }; });
  assert.equal(out.model, 'claude-fable-5-2');
  assert.deepEqual(got.info, { from: 'grok-4-fast', to: 'claude-fable-5-2', reason: 'Grok needs sign-in' });
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8'), /type: 'provider_rescued', \.\.\.info/);
  const stream = fs.readFileSync(path.join(ROOT, 'src', 'hooks', 'useAutobotEventStream.js'), 'utf8');
  assert.match(stream, /case 'provider_rescued':[\s\S]{0,200}recordRescue\(targetConv, evt\)/);
  assert.match(stream, /clearIfRan\(targetConv, next\.model\)/);
  const chip = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  assert.match(chip, /rescue \? `\$\{modelLabel\} → \$\{String\(rescue\.to\)/);
  assert.match(chip, /className=\{'model-name' \+ \(rescue \? ' rescued' : ''\)\} title=\{rescue \? rescueTitle\(rescue\) : undefined\}/);
});

test('every automatic model swap tells the chip: a retired id, an id the provider rejects, a CLI that refuses it', () => {
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /emit\(\{ type: 'provider_rescued', from: r\.from, to: r\.to,/);
  assert.match(llm, /if \(prevM\) emit\(\{ type: 'provider_rescued', from: prevM, to: repl\.id,/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'cli-runner.js'), 'utf8'), /emit\(\{ type: 'provider_rescued', from: provider\.model, to: `\$\{codexKind \? 'Codex' : resolved\.kind\} default`/);
});

test('a model missing from the account\'s list is reported where the swap happens', async () => {
  const oh = require('../electron/orch-hydrate');
  let got = null;
  const h = await oh.hydrateOrRescue({ model: 'grok-4-fast', oauthProvider: 'grok:me' }, null, async (p) => ({ ...p, model: 'grok-4.7-build-fast', _replacedRetiredModel: { from: 'grok-4-fast', to: 'grok-4.7-build-fast', providerId: 'grok' } }), (text, info) => { got = { text, info }; });
  assert.equal(h.model, 'grok-4.7-build-fast');
  assert.equal(h._replacedRetiredModel, undefined, 'reported once, not again by the model call');
  assert.deepEqual([got.info.from, got.info.to], ['grok-4-fast', 'grok-4.7-build-fast']);
  assert.match(got.text, /^grok-4-fast is not in grok's current model list — using grok-4\.7-build-fast\.$/);
});

