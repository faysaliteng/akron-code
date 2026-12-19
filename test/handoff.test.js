'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 39: hand a task to another model (src/utils/handoff.js, App.jsx, the chat ⋮ menu).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('seed: who it came from, the file, the goal, where it stands; bounded', async () => {
  const { handoffSeed, handoffFileName } = await import(path.join(__dirname, '..', 'src', 'utils', 'handoff.js'));
  const conv = { messages: [
    { role: 'user', content: 'Build a recipe API with tests.' },
    { role: 'assistant', content: 'Started: server.js written.', model: 'claude-opus-5-5' },
    { role: 'user', content: 'Add search.' },
    { role: 'assistant', content: 'x'.repeat(5000), model: 'gemini-4-carbon-high' },
  ] };
  const seed = handoffSeed(conv, '.akron/handoff/a.md');
  assert.match(seed, /^You are taking over this task from gemini-4-carbon-high\. The full conversation so far is in \.akron\/handoff\/a\.md/);
  assert.match(seed, /The task: Build a recipe API with tests\./);
  assert.ok(seed.length < 4500, `bounded seed: ${seed.length} chars`);
  assert.match(seed, /Continue from here: $/);
  assert.match(handoffSeed({ messages: [] }, 'f.md'), /from another model/);
  assert.strictEqual(handoffFileName(new Date(2026, 11, 2, 18, 5, 9)), '.akron/handoff/2026-12-02-180509.md');
});

test('wired: menu item, App writes the file, opens a new chat and the model picker', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(views, /<span>Hand off to another model<\/span>/);
  const app = read('src', 'App.jsx');
  assert.match(app, /window\.autobot\.writeFile\(\{ file, content: convToMarkdown\(conv\), cwd: activeCwd \}\)/);
  assert.match(app, /const seed = handoffSeed\(conv, file\);\n    newChat\(\);/);
  assert.match(app, /setModelMenuOpen\(true\);/);
  assert.strictEqual((app.match(/onHandOffConv=\{\(\) => active && handOffConv\(active\.id\)\}/g) || []).length, 2, 'both chat views');
});
