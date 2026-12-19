'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Guards the duplication audit (scripts/dup-audit.js) so duplicates cannot
// creep back: a second IPC registration, a model id listed twice on one
// platform, a connector row repeated under a new id, or "CLI CLI" in the UI.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const audit = require('../scripts/dup-audit.js');

const report = audit.runAudit();
const fmt = (x) => JSON.stringify(x, null, 2);

test('no IPC channel is registered twice', () => {
  assert.ok(report.ipcChannels.total > 300, 'audit should see the ipcMain registrations');
  assert.deepStrictEqual(report.ipcChannels.dupes, [], fmt(report.ipcChannels.dupes));
});

test('no preload API key is defined twice', () => {
  assert.ok(report.preloadKeys.total > 300, 'audit should see window.autobot keys');
  assert.deepStrictEqual(report.preloadKeys.dupes, [], fmt(report.preloadKeys.dupes));
});

test('no model id appears twice within one platform of any registry', () => {
  assert.ok(report.models.total > 1000, 'audit should see the model catalogs');
  assert.deepStrictEqual(report.models.dupes, [], fmt(report.models.dupes));
});

test('hard-coded registries agree on each shared model id\'s context window', () => {
  assert.deepStrictEqual(report.models.windowConflicts, [], fmt(report.models.windowConflicts));
});

test('no duplicate connector / plugin id or name, and no duplicate skill', () => {
  const c = report.connectors;
  assert.ok(c.connectors > 200 && c.plugins > 20 && c.skills > 5);
  assert.deepStrictEqual(c.idDupes, [], fmt(c.idDupes));
  assert.deepStrictEqual(c.nameDupes, [], fmt(c.nameDupes));
  assert.deepStrictEqual(c.skillDupes, [], fmt(c.skillDupes));
});

test('no repeated adjacent word in UI strings', () => {
  assert.deepStrictEqual(report.repeatedWords.hits, [], fmt(report.repeatedWords.hits));
});

test('repeated-word detector catches the bug class it guards against', () => {
  const hit = (s) => { const re = /(?<![\w$.\-/#])([A-Za-z][A-Za-z']{1,})[ \t]+\1(?![\w$\-/(])/gi; return re.test(s); };
  assert.ok(hit('Install the Claude CLI CLI first'));
  assert.ok(hit('Open the the file'));
  assert.ok(!hit('btn btn-primary'));
  assert.ok(!hit('Sign in through the browser'));
});

test('function-body hashing finds an exact duplicate and ignores whitespace', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-audit-'));
  const body = ['  const a = 1;', '  const b = 2;', '  const c = 3;', '  const d = 4;', '  const e = 5;', '  const f = 6;', '  const g = 7;', '  return a + b + c + d + e + f + g;'];
  fs.writeFileSync(path.join(dir, 'a.js'), ['function one() {', ...body, '}', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'b.js'), ['function two() {', ...body.map((l) => l.replace(/ = /, '   =   ')), '}', ''].join('\n'));
  const a = audit.extractFunctions(path.join(dir, 'a.js'));
  const b = audit.extractFunctions(path.join(dir, 'b.js'));
  assert.strictEqual(a.length, 1);
  assert.strictEqual(b.length, 1);
  assert.strictEqual(a[0].hash, b[0].hash);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Advisory only (a file can be wired up in a later commit): the walk must work,
// and anything it flags is printed for a human to judge.
test('dead-file scan covers the app', () => {
  assert.ok(report.deadFiles.reachable > 200, 'reachability walk should cover the app');
  if (report.deadFiles.dead.length) console.log('dup-audit advisory: unreferenced files', report.deadFiles.dead);
});
