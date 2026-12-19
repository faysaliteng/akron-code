'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand round 46f/46g (5 Dec): an automation set to a model of a signed-in account ran on the
// default model instead. The Automations page saves `account:<provider>:<account>::<model>`
// (the provider part has a colon), but the runner matched /^account:([^:]+)::(.+)$/, which never
// matches that, so the choice was dropped silently (asked gemini-3.8-flash-high, ran gemini-4-neon-high).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseAccountModel } = require('../electron/scheduled-run-trace');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the id the Automations page saves is read back as provider + account and model', () => {
  const page = read('src', 'components', 'AutomationsView.jsx');
  assert.match(page, /id: `account:\$\{pv\.id\}:\$\{a\.account\}::\$\{mid\}`/, 'the page format this parser follows');
  const id = ['account', 'antigravity', 'agy::gemini-3.8-flash-high'].join(':');
  assert.deepStrictEqual(parseAccountModel(id), { oauthProvider: 'antigravity:agy', model: 'gemini-3.8-flash-high' });
  assert.deepStrictEqual(parseAccountModel('account:claude:work::claude-haiku-5-5'), { oauthProvider: 'claude:work', model: 'claude-haiku-5-5' });
  assert.deepStrictEqual(parseAccountModel('account:codex:a.b-c::gpt-6-luna'), { oauthProvider: 'codex:a.b-c', model: 'gpt-6-luna' });
});

test('anything that is not an account model is left alone', () => {
  for (const v of ['', 'auto', 'orchestrator', 'claude-haiku-5-5', 'account:', 'account:x::', 'account:::m', null, undefined]) {
    assert.strictEqual(parseAccountModel(v), null, String(v));
  }
});

test('the automation runner and its gate use the shared parser, not the old pattern', () => {
  const rt = read('electron', 'ipc', 'ipc-runtimes.js');
  assert.ok(!rt.includes('/^account:([^:]+)::(.+)$/'), 'the pattern that never matched is gone');
  assert.match(rt, /const m = require\('\.\.\/scheduled-run-trace'\)\.parseAccountModel\(reqModel\);\n\s+if \(m\) \{\n\s+provider = \{ \.\.\.provider, oauthProvider: m\.oauthProvider, model: m\.model, transport: '', routingMode: '' \};/);
  assert.match(rt, /const acc = require\('\.\.\/scheduled-run-trace'\)\.parseAccountModel\(task\.model\);/);
});
