'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A localhost URL given in an answer must answer after the turn ends.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ks = require('../electron/keep-server');

test('reads the promised local ports from an answer', () => {
  assert.deepEqual(ks.promisedPorts('Running at http://localhost:3003 and the API at http://127.0.0.1:8080/api.'), [3003, 8080]);
  assert.deepEqual(ks.promisedPorts('see https://example.com:443/x'), []);
  assert.equal(ks.finalText([{ role: 'user', content: 'go' }, { role: 'assistant', content: 'done: http://localhost:3003' }]), 'done: http://localhost:3003');
});

test('does nothing when the server answers, or when the project has no script to start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ks-'));
  try {
    let calls = 0;
    const runBg = async () => { calls += 1; return { ok: true }; };
    assert.equal(await ks.ensurePromisedServer({ cwd: dir, text: 'open http://localhost:4555', runBg, isListening: async () => true }), null);
    assert.equal(await ks.ensurePromisedServer({ cwd: dir, text: 'open http://localhost:4555', runBg, isListening: async () => false }), null, 'no package.json');
    assert.equal(await ks.ensurePromisedServer({ cwd: dir, text: 'no url here', runBg, isListening: async () => false }), null);
    assert.equal(calls, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('restarts the project\'s own server on the promised port, outliving the turn', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ks-real-')));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ks-home-'));
  const prevHome = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  // A port the system picks, not the first free one from 46100: suites running at the same time
  // (other worktrees on this Mac) all took 46100, and the second demo server died with EADDRINUSE.
  const port = await new Promise((resolve, reject) => {
    const s = require('node:net').createServer();
    s.once('error', reject);
    s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { start: 'node server.js' } }));
    fs.writeFileSync(path.join(dir, 'server.js'), 'require("http").createServer((q, s) => s.end("ok")).listen(Number(process.env.PORT));\n');
    assert.equal(await ks.listening(port), false);
    const r = await ks.ensurePromisedServer({ cwd: dir, text: `Akron Clinic is running at http://localhost:${port}` });
    assert.ok(r && r.started, JSON.stringify(r));
    assert.equal(r.port, port);
    assert.equal(await ks.listening(port), true, 'the URL answers');
  } finally {
    try { execFileSync(path.join(home, 'bin', 'akron-bg'), ['stop', `${path.basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)}-${port}`], { env: { ...process.env, AUTOBOT_HOME: home } }); } catch (_) {}
    if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8'), /require\('\.\/keep-server'\)\.afterTurn\(\{ cwd: runCwd, messages: finalMessages, send, mode: runEntry\.mode \|\| permissions \|\| 'auto', trusted: /);
});
