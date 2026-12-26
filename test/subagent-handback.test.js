'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 93 F3 (hand test 4 Dec 22:52, turn t1796421105959): Claude Code handed the "Mould prep" helper's report back
// through the helper's own SubagentHandback call. The Delegated row, opened, read "This agent's report was delivered
// to you as a message from "acac05fbae0baf2e9" (its SubagentHandback call). Read it there; it is not repeated here.";
// a second row "SubagentHandback" showed the report's Markdown as plain text and a raw JSON result; the group line
// read "Delegated 1 task, 1 other tool"; the phone listed "SubagentHandback" too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const load = (rel) => {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom'], loader: { '.js': 'jsx' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { foldHandbacks, toolResultDisplay, agentReportText, isHandbackCall } = load('src/utils/toolResultText.js');
const { describeGroup } = load('src/utils/toolGroup.js');

const REPORT = '### Mould prep\n\n- **Release wax**\n- PVA film\n\nApply both with the mould and workshop at around `25 °C`.';
const AGENT = { id: 'toolu_01J5', name: 'Agent', status: 'done', args: { description: 'Mould prep', prompt: 'Without using any tools, …', run_in_background: false },
  result: JSON.stringify([{ type: 'text', text: '  This agent\'s report was delivered to you as a message from "acac05fbae0baf2e9" (its SubagentHandback call). Read it there; it is not repeated here.\n  \nagentId: acac05fbae0baf2e9 (use SendMessage with to: \'acac05fbae0baf2e9\', summary: \'<5-10 word recap>\' to continue this agent)\n<usage>subagent_tokens: 12884\ntool_uses: 0\nduration_ms: 1486</usage>' }]) };
const HANDBACK = { id: 'toolu_01TW', name: 'SubagentHandback', status: 'done', parentId: 'toolu_01J5', args: { message: REPORT },
  result: JSON.stringify([{ type: 'text', text: '{"success":true,"message":"Report delivered to your caller."}' }]) };

test('the hand-back joins its Delegated row: one row, the report on it, "Delegated 1 task"', () => {
  const rows = foldHandbacks([AGENT, HANDBACK]);
  assert.deepStrictEqual(rows.map((t) => t.name), ['Agent']);
  assert.strictEqual(rows[0].handback, REPORT);
  assert.strictEqual(toolResultDisplay('Agent', rows[0].result, rows[0]), REPORT, 'the report itself, drawn as Markdown by ToolDetail');
  assert.strictEqual(describeGroup(rows).text.startsWith('Delegated 1 task'), true);
  assert.ok(!/other tool/.test(describeGroup(rows).text));
  // Before the fold the group line counted the hand-back as another tool.
  assert.match(describeGroup([AGENT, HANDBACK]).text, /1 other tool/);
});

test('without its hand-back in view the Delegated row reads plainly, with no agent id; a lone hand-back reads "Reported back"', () => {
  const text = toolResultDisplay('Agent', AGENT.result, AGENT);
  assert.strictEqual(text, 'It reported back in its own message.');
  assert.ok(!/acac05|SendMessage|usage/.test(text));
  const alone = foldHandbacks([HANDBACK]);
  assert.strictEqual(alone.length, 1, 'its Agent call is not in this list: it stays');
  assert.strictEqual(toolResultDisplay('SubagentHandback', alone[0].result, alone[0]), REPORT);
  const { describeTool } = load('src/utils/appHelpers.jsx');
  if (describeTool) assert.strictEqual(describeTool('SubagentHandback', HANDBACK.args).verb, 'Reporting back');
  assert.match(read('src', 'utils', 'appHelpers.jsx'), /'Reporting back': 'Reported back'/);
  // The parent elsewhere in the turn (another segment) still takes the hand-back away.
  assert.deepStrictEqual(foldHandbacks([HANDBACK], [AGENT, HANDBACK]), []);
  // Older hand-backs (the "[Subagent hand-back] … The report follows:" frame) are unchanged.
  assert.ok(isHandbackCall('SubagentHandback') && !isHandbackCall('Agent'));
  assert.strictEqual(agentReportText('  The report.\nagentId: a1 (use SendMessage …)'), 'The report.');
  // Nothing to fold: the same list back.
  const plain = [AGENT];
  assert.strictEqual(foldHandbacks(plain), plain);
});

test('every place that lists a turn\'s calls leaves the hand-back out: rows, segments and the phone', () => {
  const wv = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(wv, /function ToolGroupInner\(\{ rows: raw, streaming \}\) \{\n\s+const rows = foldHandbacks\(raw\);/);
  assert.match(wv, /export function SegmentView\(\{ segments, tools: raw, streaming, liveLine = false \}\) \{\n\s+const tools = foldHandbacks\(raw\);/);
  assert.match(wv, /const out = toolResultDisplay\(name, t\.result, t\);/);
  assert.match(read('electron', 'phone-link.js'), /if \(\/\^subagenthandback\$\/i\.test\(String\(evt\.name \|\| ''\)\)\) return;/);
  assert.match(read('src', 'App.jsx'), /m\.tools\.filter\(\(t\) => !\/\^subagenthandback\$\/i\.test\(String\(\(t && t\.name\) \|\| ''\)\)\)\.slice\(-20\)/);
});
