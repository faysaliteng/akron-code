'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 F5: a team run switched the right pane from the chat's terminals to
// Environment when the message was sent. It may only open Environment when the
// side pane is closed (or already on Environment).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('F5: a team run leaves an open pane alone', async () => {
  const { teamPaneShouldOpen } = await import(path.join(__dirname, '..', 'src', 'utils', 'teamPane.js'));
  assert.strictEqual(teamPaneShouldOpen(null), true);
  assert.strictEqual(teamPaneShouldOpen(''), true);
  assert.strictEqual(teamPaneShouldOpen('env'), true);
  for (const t of ['terminal', 'files', 'browser', 'review', 'subagents', 'runlog', 'sidechat', 'doc']) {
    assert.strictEqual(teamPaneShouldOpen(t), false, t);
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(src, /if \(!teamPaneShouldOpen\(sessionPaneType\)\) return;\s*onTogglePane\('env'\);/);
});

test('a running turn shows only its own figures in Now running (no previous provider or tokens)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'EnvPanelView.jsx'), 'utf8');
  assert.match(src, /function NowRunning\(\{ run, lastUsage: savedUsage, provider, lastAnswer = null \}\)/);
  assert.match(src, /const lastUsage = streaming \? null : savedUsage;/);
});

test('the Supervisor takes a note while its workers run ("supervising")', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'AgentTerminals.jsx'), 'utf8');
  assert.match(src, /const working = Boolean\(streaming\) && \(isMain \|\| WORKING\.has\(agent\.state\) \|\| agent\.state === 'supervising'\);/);
  const sw = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(sw, /setMember\('supervisor', \{ state: 'supervising'/);
});

test('F39: a declined or failed file change does not read "Wrote" in the chat', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(src, /const FAILED_VERBS = \{ Writing: 'Not written', Editing: 'Not edited', Creating: 'Not created' \};/);
  // Item 95 F4: a question comes first (Skipped or Not answered), then the file verbs as before.
  assert.match(src, /export function failedVerb\(verb, declined = false\) \{\s*const v = String\(verb \|\| ''\);\s*if \(v === 'Asking'\) return declined \? 'Skipped' : 'Not answered';[^\n]*\s*return FAILED_VERBS\[v\] \|\| \(declined && DECLINED_VERBS\[v\]\) \|\| pastVerb\(v\);/);
  // F42: a declined command never ran; one that ran and failed keeps "Ran".
  assert.match(src, /const DECLINED_VERBS = \{ Running: 'Not run', Reading: 'Not read',/);
  // F40: "Not written" in the success green read as a success; a failed row's verb is plain text.
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'app-1-base.css'), 'utf8');
  assert.match(css, /\.toolcard\.error \.tool-name \{ color: var\(--text-200\); \}/);
  assert.ok(css.indexOf('.toolcard.error .tool-name') > css.indexOf('.tool-name { font-weight: 500; color: var(--accent-text)'), 'the error colour comes after the base colour');
});
