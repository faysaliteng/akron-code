'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test round 21 (3 Dec): Auto gave a team to bonsai-2.5 on a stopped localhost:8080 server
// ("fetch failed", then a local fallback). A local endpoint must answer before it is chosen.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const tr = require('../electron/task-router');

test('a local endpoint counts only when it answers; remote and subscription rows are not probed', async () => {
  const srv = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  assert.equal(await tr.localEndpointAlive({ baseURL: `http://127.0.0.1:${port}/v1` }), true);
  srv.close();
  await new Promise((r) => setTimeout(r, 30));
  // A port nobody listens on (cache key differs: a fresh port).
  const dead = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => dead.once('listening', r));
  const deadPort = dead.address().port;
  await new Promise((r) => dead.close(r));
  assert.equal(await tr.localEndpointAlive({ baseURL: `http://localhost:${deadPort}/v1` }), false);
  assert.equal(await tr.localEndpointAlive({ baseURL: 'https://api.openai.com/v1' }), true);
  assert.equal(await tr.localEndpointAlive({ oauthProvider: 'claude', baseURL: '' }), true);
});

test('a classifier that names a model on a stopped local server does not get it', async () => {
  const dead = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => dead.once('listening', r));
  const deadPort = dead.address().port;
  await new Promise((r) => dead.close(r));
  const roster = [
    { id: 'gw', baseURL: `http://localhost:${deadPort}/v1`, apiKey: 'x', model: 'bonsai-2.5', tier: 'heavy', enabled: true },
    { oauthProvider: 'claude', model: 'claude-opus-5-5', role: 'planner', enabled: true },
    { oauthProvider: 'claude', model: 'claude-sonnet-5-5', role: 'coder', enabled: true },
  ];
  const res = await tr.selectModelForTier({
    classification: { role: 'planner', tier: 'critical', complexity: 5, model: 'bonsai-2.5' },
    roster: { all: roster },
  });
  assert.notEqual(res.chosen.model, 'bonsai-2.5');
});

test('a cooling cloud row is chosen before a stopped local server (round 26: "thanks!" waited 40 s)', async () => {
  const dead = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => dead.once('listening', r));
  const deadPort = dead.address().port;
  await new Promise((r) => dead.close(r));
  const local = { id: 'gw', baseURL: `http://localhost:${deadPort}/v1`, apiKey: 'x', model: 'bonsai-2.5', tier: 'fast', enabled: true };
  const cloud = { oauthProvider: 'claude', model: 'claude-haiku-5-5', role: 'fast', enabled: true };
  const gate = { usable: (p) => p !== cloud && p.model !== 'claude-haiku-5-5' }; // the Claude row is cooling
  const res = await tr.selectModelForTier({
    classification: { role: 'fast', tier: 'small', complexity: 1 },
    roster: { all: [local, cloud] }, // only these two rows, nothing found on this computer
    gate,
  });
  assert.equal(res.chosen.model, 'claude-haiku-5-5');
});
