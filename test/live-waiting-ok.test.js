'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 F30 (hand test 4 Dec, 17:01:33): a direct Bash call waited on the Allow card while the chat's
// live rows read "Running tool… 10s" and "Running… for i in 1 2; do echo nine $i; … 9.6s · Jump to live".
// Nothing had run; the terminal said "needs your OK". The same round's audit drawer read "1 tool calls".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', esbuild.transformSync(read('src', 'utils', 'liveStatus.js'), { format: 'cjs', target: 'node20' }).code)(mod, mod.exports);
const { awaitingOk } = mod.exports;

test('no pending Allow card: nothing waits', () => {
  assert.strictEqual(awaitingOk([]), null);
  assert.strictEqual(awaitingOk(undefined), null);
  assert.strictEqual(awaitingOk([null]), null);
});

test('a Bash call on the Allow card is named by its command', () => {
  const w = awaitingOk([{ id: 'p1', tool: 'Bash', args: { command: 'for i in 1 2; do echo nine $i; sleep 1; done' }, toolUseId: 'tu_1' }]);
  assert.strictEqual(w.label, 'Waiting for your OK');
  assert.strictEqual(w.tool, 'Bash');
  assert.strictEqual(w.toolUseId, 'tu_1');
  assert.strictEqual(w.target, 'for i in 1 2; do echo nine $i; sleep 1; done');
  assert.doesNotMatch(w.label, /Running/);
});

test('a file call shows the last two parts of its path; a long command is cut', () => {
  assert.strictEqual(awaitingOk([{ tool: 'Write', args: { file_path: '/Users/x/project/src/app.js' } }]).target, 'src/app.js');
  const long = awaitingOk([{ tool: 'Bash', args: { command: 'echo ' + 'a'.repeat(200) } }]).target;
  assert.ok(long.length <= 72 && long.endsWith('…'));
  assert.strictEqual(awaitingOk([{ tool: 'mcp__x__y', args: {}, summary: 'Send the report' }]).target, 'Send the report');
});

test('two cards at once say how many calls wait', () => {
  const w = awaitingOk([{ tool: 'Bash', args: { command: 'ls' } }, { tool: 'Bash', args: { command: 'pwd' } }]);
  assert.strictEqual(w.count, 2);
  assert.strictEqual(w.label, 'Waiting for your OK (2 calls)');
  assert.strictEqual(w.target, 'ls');
});

test('the run banner, the live tool card and the sticky bar all use the waiting state', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /awaitingOk\(permissionQueue\.filter\(\(p\) => !p\.convId \|\| p\.convId === activeId\)\)/);
  assert.strictEqual((app.match(/waitingOk=\{waitingOkActive\}/g) || []).length, 3, 'both chat views and the sticky bar');
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(views, /export function RunActivity\(\{[^}]*waitingOk = null \}\)/);
  assert.match(views, /if \(waitingOk\) \{\s*\/\/[^\n]*\n\s*label = waitingOk\.label;/);
  assert.match(views, /<RunActivity [^>]*waitingOk=\{waitingOk\}/);
  assert.match(views, /<LiveToolActivityCard [^>]*waitingOk=\{waitingOk\}/);
  const live = read('src', 'components', 'LiveProgress.jsx');
  assert.match(live, /const verb = waitingOk \? waitingOk\.label :/);
  assert.match(live, /const verb = paused \? 'Paused' : \(waitingOk \? waitingOk\.label :/);
});

test('the audit drawer says "1 tool call" and "1 domain"', () => {
  const d = read('src', 'components', 'security', 'SecurityAuditDrawer.jsx');
  assert.match(d, /=== 1 \? 'tool call' : 'tool calls'/);
  assert.match(d, /sum\.domains\.length === 1 \? 'domain' : 'domains'/);
  assert.doesNotMatch(d, /<span>tool calls<\/span>/);
});

// Item 81 F31 (hand test 4 Dec, 17:11:24): the live tool card read "43 B  1 lines". Every count label
// found by a search for "{n} words" without a singular now goes through countOf.
const plural = { exports: {} };
new Function('module', 'exports', esbuild.transformSync(read('src', 'utils', 'plural.js'), { format: 'cjs', target: 'node20' }).code)(plural, plural.exports);
const { countOf } = plural.exports;

test('countOf: one word for one, the plural otherwise', () => {
  assert.strictEqual(countOf(1, 'line'), '1 line');
  assert.strictEqual(countOf(2, 'line'), '2 lines');
  assert.strictEqual(countOf(0, 'file'), '0 files');
  assert.strictEqual(countOf(undefined, 'tool'), '0 tools');
  assert.strictEqual(countOf(1, 'match', 'matches'), '1 match');
  assert.strictEqual(countOf(3, 'match', 'matches'), '3 matches');
});

test('the live card, search, tools, plugins and sidebar counts use countOf', () => {
  const live = read('src', 'components', 'LiveProgress.jsx');
  assert.match(live, /countOf\(lines, 'line'\)/);
  assert.doesNotMatch(live, /\{lines\} lines/);
  // The search says it as one sentence that is translated whole, with "1 result in 1 file" of its own (25 Dec).
  for (const t of ["tf('1 result in 1 file')", "tf('{n} results in 1 file', { n })", "tf('{n} results in {files} files', { n, files })"]) assert.ok(read('src', 'ide', 'SearchPanel.jsx').includes(t), t);
  assert.match(read('src', 'features', 'WorkspacePanels.jsx'), /`Inspect \$\{countOf\(tools\.length, 'tool'\)\}`/);
  assert.match(read('src', 'components', 'chat', 'LibraryViews.jsx'), /countOf\(it\.toolCount, 'tool'\)/);
  assert.match(read('src', 'components', 'chat', 'PluginsMenu.jsx'), /countOf\(p\.counts\.skills, 'skill'\)/);
  assert.match(read('src', 'components', 'customizations', 'CustomizationsHub.jsx'), /countOf\(a\.tools\.length, 'tool'\)/);
  assert.match(read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx'), /countOf\(convs\.length, 'chat'\)/);
});
