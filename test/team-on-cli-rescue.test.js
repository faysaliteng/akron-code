'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 S1 (hand test, 4 Dec 07:29): Swarm on, Auto picked a model with tools, the
// planner said "a Supervisor and a team", Auto's model failed (invalid router token)
// and the Antigravity CLI took the turn over. A CLI cannot call Akron's Swarm tool, so
// it did the "team" alone and no worker or Supervisor terminal appeared. Before a team
// turn goes to a CLI model, the failover now asks its caller, which starts the team.
process.env.HELIO_BACKOFF_MS = '20';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const gate = require('../electron/provider-gate');
const llm = require('../electron/llm');

let hits = [];
const server = http.createServer((req, res) => {
  hits.push(req.url);
  req.resume();
  req.on('end', () => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'invalid router token' } }));
  });
});
let base = '';
test.before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + server.address().port; });
test.after(() => server.close());
test.beforeEach(() => { gate.reset(); hits = []; });

const cliRow = { oauthProvider: 'antigravity:agy', transport: 'cli', cliMode: true, cliId: 'agy', model: 'gemini-4-neon-high' };

test('S1: a failed team turn stops before a CLI model takes it over', async () => {
  let asked = null;
  await assert.rejects(llm.chatWithFailover({
    list: [{ baseURL: base + '/v1', apiKey: 'k-router', model: 'auto-free' }],
    rescue: [cliRow],
    getIndex: () => 0, setIndex: () => {},
    messages: [{ role: 'user', content: 'Use a team of two workers, in parallel.' }],
    emit: () => {}, maxTokens: 32,
    beforeCliRow: (p) => { asked = p; return true; },
  }), (e) => e.code === 'AKRON_TEAM_ON_CLI' && e.row && e.row.model === 'gemini-4-neon-high');
  assert.ok(hits.length >= 1, 'the first model was asked');
  assert.strictEqual(asked && asked.model, 'gemini-4-neon-high');
});

test('S1: never once text has streamed; only a caller whose own model is not a CLI asks', () => {
  // Running a real CLI in a test is not wanted, so this one reads the rule itself.
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(src, /if \(!carried && !handoff && typeof opts\.beforeCliRow === 'function' && cliRunner\.isCliProvider\(p\) && opts\.beforeCliRow\(p\)\)/);
});

test('S1: the next team turn, with Auto\'s model already marked dead, stops too', async () => {
  const dead = { baseURL: base + '/v1', apiKey: 'k-router', model: 'auto-free' };
  gate.markAccountDead(dead, 'invalid router token', 60000);
  let asked = 0;
  await assert.rejects(llm.chatWithFailover({
    list: [dead], rescue: [cliRow],
    getIndex: () => 0, setIndex: () => {},
    messages: [{ role: 'user', content: 'Use a team of two workers, in parallel.' }],
    emit: () => {}, maxTokens: 32,
    beforeCliRow: () => { asked++; return true; },
  }), (e) => e.code === 'AKRON_TEAM_ON_CLI');
  assert.strictEqual(hits.length, 0, 'the dead account is not asked again');
  assert.strictEqual(asked, 1);
});

test('S1: the agent loop starts the team itself when that happens', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /const teamOnCliGoal = opts\.swarm === true && depth === 0[^;]*!cliRunner\.isCliProvider\(provider\)[^;]*dispatchPlan\.team/);
  assert.match(src, /beforeCliRow: teamOnCliGoal && step === 0 && !hostSwarmCallId \? \(\) => true : undefined/);
  assert.match(src, /e0\.code === 'AKRON_TEAM_ON_CLI' && teamOnCliGoal && step === 0\)\) throw e0;\s*hostSwarmCallId = 'host_swarm_'/);
});
