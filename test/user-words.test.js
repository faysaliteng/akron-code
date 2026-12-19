'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 18 Dec 2026 (1.8.45, FableAI Opus 5.5): after a turn that used the browser, the next user
// message carried "[Tool actions taken in your previous turn …] - browser_navigate(…)" in front of the
// user's words, and routing read the note: "browser" matched SOLO_SKIP_RE, so plain build turns got the
// full ~49K-character prompt. Routing must go by the user's own words.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO = path.join(__dirname, '..');
const { userWordsOnly } = require(path.join(REPO, 'electron/user-words'));
const ASK = 'Remove the leftover row. Then write README.md and docs/API.md for this project.';

async function carried() {
  const { buildPayloadMessages } = await import(pathToFileURL(path.join(REPO, 'src/utils/imageAttach.js')).href);
  const out = buildPayloadMessages([
    { role: 'user', content: 'Add a web UI and check it in the browser.' },
    { role: 'assistant', content: 'Done.', tools: [
      { name: 'Write', args: { file_path: 'public/index.html' }, result: 'ok' },
      { name: 'browser_navigate', args: { url: 'http://localhost:8822' }, result: 'Opened the page; took a screenshot' },
    ] },
    { role: 'user', content: ASK },
  ]);
  return out[2].content;
}

test('the carried tool note is not the user\'s words', async () => {
  const text = await carried();
  assert.match(text, /^\[Tool actions taken in your previous turn/, 'the renderer still carries the note in front');
  assert.match(text, /browser_navigate/);
  assert.equal(userWordsOnly(text), ASK);
  assert.equal(userWordsOnly(ASK), ASK, 'a message without a note is unchanged');
  assert.equal(userWordsOnly('a\n\n---\n\nb'), 'a\n\n---\n\nb', 'a user\'s own --- rule is kept');
  assert.equal(userWordsOnly('[Swarm tasks from your previous turn — finished ones are already on disk, do not redo them]\n- Build api — done\n\n---\n\nnext'), 'next');
  assert.equal(userWordsOnly(undefined), '');
});

test('a browser note before the user\'s words no longer sends the turn to the full prompt', async (t) => {
  const why = require('./helpers/private-part').core();
  if (why) { t.skip(why); return; }
  const llm = require(path.join(REPO, 'electron/llm'));
  const systems = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { const j = JSON.parse(body); const s = (j.messages || []).find((m) => m.role === 'system'); systems.push(s ? String(s.content).length : 0); } catch (_) { systems.push(-1); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'c', model: 'mock-router', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'README.md needs the project first; nothing written.' } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const run = (last) => llm.runAgent({
    provider: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test', model: 'mock-router' },
    messages: [{ role: 'user', content: 'Add a web UI and check it in the browser.' }, { role: 'assistant', content: 'Done.' }, { role: 'user', content: last }],
    permissionMode: 'auto', useMemory: false, maxSteps: 2, emit: () => {},
  });
  try {
    await run(ASK);
    await run(await carried());
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal(systems.length, 2);
  assert.ok(systems[0] > 0);
  assert.ok(Math.abs(systems[1] - systems[0]) < 2000, `same prompt path with and without the note (system ${systems[0]} vs ${systems[1]} chars)`);
});

test('re-hunt 41: "continue" after a browser request gets the full prompt like the request it continues', async (t) => {
  const why = require('./helpers/private-part').core();
  if (why) { t.skip(why); return; }
  const llm = require(path.join(REPO, 'electron/llm'));
  const systems = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { const j = JSON.parse(body); const s = (j.messages || []).find((m) => m.role === 'system'); systems.push(s ? String(s.content).length : 0); } catch (_) { systems.push(-1); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'c', model: 'mock-router', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Nothing to do here.' } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const run = (msgs) => llm.runAgent({
    provider: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test', model: 'mock-router' },
    messages: msgs, permissionMode: 'auto', useMemory: false, maxSteps: 2, emit: () => {},
  });
  try {
    await run([{ role: 'user', content: 'Open the browser and click the login button on the dashboard page.' }]);
    await run([{ role: 'user', content: 'Open the browser and click the login button on the dashboard page.' }, { role: 'assistant', content: 'I started on it but ran out of' }, { role: 'user', content: 'continue' }]);
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal(systems.length, 2);
  assert.ok(Math.abs(systems[1] - systems[0]) < 2000, `"continue" keeps the request's prompt path (system ${systems[0]} vs ${systems[1]} chars)`);
});
