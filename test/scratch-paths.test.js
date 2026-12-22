'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 3 Dec 00:05 (installed 1.7.40): Claude wrote a helper script in its scratchpad and made
// the .docx with it; the work-folder guard then moved the chat's folder into the temp scratchpad and
// the Environment panel listed make.js as the output. Scratch and temp files are never the project.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

test('scratch and temp paths are recognised; real project paths are not', async () => {
  const wf = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'workFolder.js')).href);
  for (const p of [
    '/private/tmp/claude-501/-Users-me-Akron-Bot-ola/9e72b855/scratchpad/make.js',
    '/tmp/claude-501/x/y.js',
    '/Users/me/.claude/plans/plan.md',
    '/var/folders/74/abc/T/akron-mcp-1.json',
    'C:\\Users\\me\\AppData\\Local\\Temp\\codex\\a.py',
  ]) assert.ok(wf.isScratchPath(p), p);
  for (const p of ['/Users/me/Akron Bot/ola/stopwatch.html', '/tmp/my-site/index.html', '/private/tmp/akron-live-test/app.js', 'C:\\work\\shop\\a.js']) assert.ok(!wf.isScratchPath(p), p);
});

test('the folder guard sees only the project\'s files, so the chat keeps its folder', async () => {
  const wf = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'workFolder.js')).href);
  const msgs = [{ tools: [
    { name: 'Bash', args: { command: 'cd ~/akron-evals/guide && node /private/tmp/claude-501/x/scratchpad/make.js' } },
    { name: 'Write', args: { file_path: '/private/tmp/claude-501/x/scratchpad/make.js' } },
  ] }];
  assert.deepStrictEqual(wf.writtenPaths(msgs), [], 'nothing to correct the folder with');
  msgs[0].tools.push({ name: 'Write', args: { file_path: '/Users/me/site/index.html' } });
  assert.deepStrictEqual(wf.writtenPaths(msgs), ['/Users/me/site/index.html']);
});

test('Outputs and Changes skip the same files', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'LiveProgress.jsx'), 'utf8');
  assert.match(src, /import \{ isScratchPath \} from '\.\.\/utils\/workFolder\.js';/);
  // Item 95 F9: the plan-file rule is shared with Review (src/review-helpers.mjs isCliPlanFile).
  assert.match(src, /const CLI_INTERNAL_PATH = \{ test: \(p\) => isCliPlanFile\(p\) \|\| isScratchPath\(p\) \};/);
});

test('a scratch folder is never offered as a project', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  const m = app.match(/if \(!(\/\S+\/)\.test\(d\) \|\| isScratchPath\(d \+ '\/'\)\) continue;/);
  assert.ok(m, 'a folder must be absolute and no scratch folder');
  const absolute = new RegExp(m[1].slice(1, -1));
  for (const d of ['/srv/app', 'C:\\work\\app', 'D:/work', '\\\\server\\share']) assert.ok(absolute.test(d), d);
  for (const d of ['', 'app', './app', '~/app', 'https://x.test/a']) assert.ok(!absolute.test(d), d);
});
