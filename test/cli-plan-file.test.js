'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 95 F9 (hand test 4 Dec 22:02, Plan): after F8, Claude Code asked its question on Akron's card, then saved
// its plan to ~/.claude/plans/<name>.md and called ExitPlanMode. The row read "Wrote 1 file, updated the plan,
// 1 other tool · +32 −0", All Changes listed the plan file "+32 −0" (header "+39 −1"), and the ExitPlanMode row
// showed a warning sign, though Akron's answer ("your final reply is the plan") is the plan flow working.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const load = (rel) => {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20',
    jsx: 'transform', external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { describeGroup } = load('src/utils/toolGroup.js');
const { toolDelta, summarizeChangedFiles } = load('src/components/LiveProgress.jsx');

const PLAN_PATH = '/Users/someone/.claude/plans/system-instructions-current-m-vivid-island-of-ba2bcee6.md';
const planText = Array.from({ length: 32 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const WRITE_PLAN = { name: 'Write', status: 'done', args: { file_path: PLAN_PATH, content: planText } };
const TOOLSEARCH = { name: 'ToolSearch', status: 'done', args: { query: 'select:ExitPlanMode' } };
const EXIT_PLAN = { name: 'ExitPlanMode', status: 'done', args: { plan: '# Round tip() to cents' } };

test('a CLI plan file is the plan, not a written file: no +32 on the row', () => {
  assert.deepStrictEqual(toolDelta(WRITE_PLAN), { added: 0, removed: 0 });
  const g = describeGroup([WRITE_PLAN, TOOLSEARCH, EXIT_PLAN]);
  assert.strictEqual(g.text, 'Updated the plan, used 1 other tool');
  assert.strictEqual(g.added, 0);
  assert.strictEqual(g.removed, 0);
  assert.strictEqual(summarizeChangedFiles([WRITE_PLAN]).files.length, 0);
  // A project file beside it still counts, on Windows paths too.
  const real = { name: 'Write', status: 'done', args: { file_path: '/p/tip-calc/notes.txt', content: 'a\nb\n' } };
  const g2 = describeGroup([real, WRITE_PLAN]);
  assert.strictEqual(g2.text, 'Wrote 1 file, updated the plan · notes.txt');
  assert.strictEqual(g2.added, 2);
  assert.deepStrictEqual(toolDelta({ name: 'Edit', status: 'done', args: { file_path: 'C:\\Users\\a\\.claude\\plans\\p.md', old_string: 'a', new_string: 'b' } }), { added: 0, removed: 0 });
});

test('Review and All Changes leave a CLI plan file out, from the tools and from checkpoints or git', async () => {
  const rh = await import(pathToFileURL(path.join(ROOT, 'src', 'review-helpers.mjs')).href);
  assert.ok(rh.isCliPlanFile(PLAN_PATH));
  assert.ok(!rh.isCliPlanFile('/p/tip-calc/PLAN.md'), "Akron's own PLAN.md in the project is a project file");
  const real = { name: 'Edit', status: 'done', args: { file_path: '/p/tip-calc/tip.js', old_string: 'a\n', new_string: 'b\n' } };
  const guess = rh.fallbackDiffsFromTools([WRITE_PLAN, real]);
  assert.deepStrictEqual(guess.map((f) => f.path), ['/p/tip-calc/tip.js']);
  const fromCheckpoints = [{ path: PLAN_PATH, added: 32, removed: 0, lines: [] }, { path: '/p/tip-calc/notes.txt', added: 4, removed: 0, lines: [] }];
  assert.deepStrictEqual(rh.dropCliPlanFiles(fromCheckpoints).map((f) => f.path), ['/p/tip-calc/notes.txt']);
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'CodeReviewPane.jsx'), 'utf8');
  assert.match(src, /setFiles\(dropCliPlanFiles\(merged\)\)/, 'every source of the list goes through the rule');
});

test('Claude Code\'s ExitPlanMode answered with Akron\'s plan note is not shown as a failure', () => {
  const cli = require('../electron/cli-runner');
  const { CLI_PLAN_REPLY } = require('../electron/bridge-approval');
  const state = { streamedText: '', finalText: '', usage: {}, seenToolIds: new Set(), seenAssistantIds: new Set(), cliError: '' };
  const evts = [];
  const run = (ev) => cli.parseNdjsonEvent(ev, state, (e) => evts.push(e), () => {}, () => {});
  run({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ep1', is_error: true, content: CLI_PLAN_REPLY }] } });
  run({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ep2', is_error: true, content: [{ type: 'text', text: CLI_PLAN_REPLY }] }] } });
  run({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'Exit code 1' }] } });
  const byId = Object.fromEntries(evts.filter((e) => e.type === 'toolResult').map((e) => [e.id, e.isError]));
  assert.deepStrictEqual(byId, { ep1: false, ep2: false, b1: true }, 'a real failure still reads as one');
});

// Item 95 F10 (hand test 4 Dec 22:13): on a Claude Code plan, Request Changes with "Also add a test for a negative
// number of people" ended the turn with "Plan not approved — staying in plan mode. Send changes to the plan…";
// the note never reached Claude Code. The CLI now gets the changes and revises the plan, still in plan mode.
test('Request Changes on a CLI plan sends the note back for a revised plan; Reject alone ends the turn', () => {
  const qg = require('../electron/question-gate');
  const changes = qg.formatResolvedPlanAnswer({ approved: false, note: 'Also add a test for a negative number of people' });
  assert.strictEqual(qg.planChangesFrom(changes), 'Also add a test for a negative number of people');
  assert.strictEqual(qg.planChangesFrom(qg.formatResolvedPlanAnswer({ approved: false })), '', 'Reject with no note');
  assert.strictEqual(qg.planChangesFrom(qg.formatResolvedPlanAnswer({ approved: false, note: 'run aborted' })), '', 'a stopped run');
  assert.strictEqual(qg.planChangesFrom(qg.formatResolvedPlanAnswer({ approved: true, note: 'go' })), '', 'approval is not a change request');
  assert.strictEqual(qg.planChangesFrom(qg.formatResolvedPlanAnswer({ approved: false, note: 'line one\nline two' })), 'line one\nline two');
  const src = require('node:fs').readFileSync(path.join(ROOT, 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /const wanted = require\('\.\/question-gate'\)\.planChangesFrom\(verdict\);/);
  assert.match(src, /if \(wanted && !\(opts\.signal && opts\.signal\.aborted\) && planRevisions < 5\) \{\n\s+planRevisions\+\+;\n\s+planEnded = false;/);
  assert.match(src, /\[plan-changes\] The user did not approve the plan above and asked for these changes: \$\{wanted\}\\nStay in plan mode: do not edit project files\. Reply with the complete revised plan as your final message\./);
});
