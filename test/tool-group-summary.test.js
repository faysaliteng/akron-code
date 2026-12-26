'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 F32 (hand test 4 Dec, 17:13): a helper's Bash call waited on the Allow card while the turn's
// tool group read "Ran 1 command, 1 other tool" with its spinner on; after the call was denied the header
// still said "Ran 1 command" above its own "Not run" row. The Agent call itself was "1 other tool".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const out = esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'utils', 'toolGroup.js')],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform',
  external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { describeGroup, groupKind, isBackgroundTask } = mod.exports;

const cmd = (status, result) => ({ name: 'Bash', status, args: { command: 'for i in 1 2; do echo eleven $i; sleep 1; done' }, result });
const agent = (status) => ({ name: 'Agent', status, args: { description: 'Slow echo eleven' } });

test('an Agent call is a delegated task, not "other tool"', () => {
  assert.strictEqual(groupKind('Agent'), 'agent');
  assert.strictEqual(groupKind('Task'), 'agent');
});

test('while the helper\'s command waits: running, not "Ran"', () => {
  const { text } = describeGroup([agent('running'), cmd('running')]);
  assert.strictEqual(text, 'Running 1 command, delegating 1 task');
  assert.doesNotMatch(text, /Ran|other tool/);
});

test('after the command was denied: "not run", as its own row says', () => {
  const { text } = describeGroup([agent('done'), cmd('error', 'The user declined Bash in Akron. Do not retry it unless they ask.')]);
  assert.strictEqual(text, '1 command not run, delegated 1 task');
  const guided = describeGroup([agent('done'), cmd('error', 'The user declined Bash with guidance: Not now.')]).text;
  assert.strictEqual(guided, '1 command not run, delegated 1 task');
});

test('a command that ran and failed on its own still "ran"; mixed counts add up', () => {
  assert.strictEqual(describeGroup([cmd('error', 'exit code 1: no such file'), cmd('done')]).text, 'Ran 2 commands');
  const mixed = describeGroup([cmd('done'), cmd('done'), cmd('error', 'The user declined Bash in Akron.'), cmd('running'), { name: 'Read', status: 'done', args: { file_path: '/w/tip-calc/README.md' } }]).text;
  assert.strictEqual(mixed, 'Ran 2 commands, running 1 command, 1 command not run, read 1 file · README.md');
});

test('the first word is always capitalised; unknown tools are still "other"', () => {
  assert.strictEqual(describeGroup([{ name: 'Read', status: 'done', args: { file_path: '/a/b.js' } }, { name: 'Read', status: 'done', args: { file_path: '/a/c.js' } }]).text, 'Read 2 files · b.js, c.js');
  assert.strictEqual(describeGroup([{ name: 'mcp__x__y', status: 'done' }, { name: 'mcp__x__z', status: 'done' }]).text, 'Used 2 other tools');
});

test('the chat view takes these from src/utils/toolGroup.js', () => {
  const views = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(views, /import \{ BLOCKED_RE, isBlockedRow, groupKind, describeGroup, backgroundTaskCount, tidySegments, foldThoughts \} from '\.\.\/\.\.\/utils\/toolGroup\.js';/); // item 97: tidySegments
  assert.doesNotMatch(views, /export function describeGroup/);
});

// Item 90 (hand test 4 Dec, 18:08): "108 tasks" under the latest reply of a chat with no background work.
test('only work started with run_in_background is a background task', () => {
  assert.strictEqual(isBackgroundTask(cmd('done')), false, 'a plain command');
  assert.strictEqual(isBackgroundTask(agent('done')), false, 'a helper that returned');
  assert.strictEqual(isBackgroundTask({ name: 'Bash', status: 'done', args: { command: 'npm run dev', run_in_background: true } }), true);
  assert.strictEqual(isBackgroundTask({ name: 'Agent', status: 'running', args: { description: 'Watch', run_in_background: true } }), true);
  assert.strictEqual(isBackgroundTask({ name: 'Monitor', status: 'running', background: true }), true);
  assert.strictEqual(isBackgroundTask({ name: 'Bash', status: 'error', args: { command: 'npm run dev', run_in_background: true }, result: 'The user declined Bash with guidance: Not now, thanks' }), false, 'never ran');
  assert.strictEqual(isBackgroundTask(null), false);
});

test('the footer and the chat menu count background tasks only, and say so', () => {
  const views = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(views, /const bgTasksCount = backgroundTaskCount\(allTools, waitingOk\);/);
  // F1 (18:17): shown once while a turn runs (its own bar), not also under the last reply.
  assert.match(views, /const tasksAtEnd = live \? 0 : bgTasksCount;/);
  assert.match(views, /taskCount=\{i === lastAssistantIdx \? tasksAtEnd : 0\}/);
  assert.match(views, /<FilesChangedBar tools=\{live\.tools\}[^>]*taskCount=\{bgTasksCount\}/);
  const live = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LiveProgress.jsx'), 'utf8');
  assert.match(live, /countOf\(taskCount, 'background task'\)/);
  assert.doesNotMatch(live, /taskCount === 1 \? 'task' : 'tasks'/);
});

// Item 95 (hand test 4 Dec 22:27): Claude Code's question, answered on Akron's card, read "Read 1 file, edited
// 1 file, 1 other tool · tip.js" in the turn's group line.
test('a question is "asked 1 question", not "other tool"', () => {
  assert.strictEqual(groupKind('AskUserQuestion'), 'ask');
  const rows = [
    { name: 'AskUserQuestion', status: 'done', args: { questions: [{ question: 'Which comment?' }] } },
    { name: 'Read', status: 'done', args: { file_path: '/p/tip.js' } },
    { name: 'Edit', status: 'done', args: { file_path: '/p/tip.js', old_string: 'a\n', new_string: 'a\nb\n' } },
  ];
  assert.strictEqual(describeGroup(rows).text, 'Read 1 file, edited 1 file, asked 1 question · tip.js');
  assert.strictEqual(describeGroup([rows[0], rows[0]]).text, 'Asked 2 questions');
});

test('a closed group counts its failed steps, not declined or blocked ones (review, 12 Dec 2026)', () => {
  const g = describeGroup([cmd('done', 'ok'), cmd('error', 'npm ERR! build failed'), cmd('error', 'permission denied by the user? no: denied at permission check')]);
  assert.equal(g.failed, 1);
  assert.equal(g.blocked, 1);
  assert.equal(describeGroup([cmd('done', 'ok'), cmd('done', 'ok')]).failed, 0);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  // Owner's photo, 25 Dec 2026: "38 failed" in red while the job went on. Said in words, in the line's own colour, without a count.
  assert.match(src, /!live && info\.failed > 0 \? <span className="toolgroup-failed">\{info\.failed === 1 \? 'one step did not work' : 'some steps did not work'\}<\/span>/);
  assert.doesNotMatch(src, /\{info\.failed\} failed/);
});

// Owner, 13 Dec 2026: the group line read "+317 \u22129" over a files-changed bar reading "+308", and
// "store.js, commands.js +3" (3 more files) looked like a line count.
test('the group line counts lines like the files-changed bar and names extra files in words', () => {
  const rows = [
    { id: 'w', name: 'Write', status: 'done', args: { file_path: '/p/a.js', content: 'one\ntwo\nthree\n' } },
    { id: 'e', name: 'Edit', status: 'done', args: { file_path: '/p/a.js', old_string: 'two\n', new_string: 'TWO\nTWO-B\n' } },
    { id: 'x', name: 'Write', status: 'done', args: { file_path: '/p/b.js', content: 'b\n' } },
    { id: 'y', name: 'Write', status: 'done', args: { file_path: '/p/c.js', content: 'c\n' } },
    { id: 'z', name: 'Write', status: 'error', args: { file_path: '/p/d.js', content: 'never\nwritten\n' } },
  ];
  const g = describeGroup(rows);
  // a.js ends with 4 lines, b.js and c.js with 1 each, d.js was never written: +6, not the old +7 \u22121.
  assert.strictEqual(g.added, 6);
  assert.strictEqual(g.removed, 0, 'a file made in these calls has nothing removed');
  assert.match(g.text, / · a\.js, b\.js and \d+ more$/);
});
