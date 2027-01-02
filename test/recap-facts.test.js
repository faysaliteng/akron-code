'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The Summary under a reply must say what was done, not what was asked.
// 2 Dec 2026: a stopped run wrote only primes.py, and the recap claimed it had
// created notes.md, run the script and added the result.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);

test('facts come from the tool calls: files changed, commands run, stopped or not', async () => {
  const { recapFacts, factsBlock } = await load();
  const stopped = recapFacts({ tools: [
    { name: 'Write', args: { file_path: '/Users/x/akron-pause-check/primes.py', content: '...' }, status: 'done' },
    { name: 'Bash', args: JSON.stringify({ command: 'python3 primes.py' }), status: 'running' },
  ] });
  assert.deepEqual(stopped.changed, ['primes.py']);
  assert.deepEqual(stopped.ran, ['python3 primes.py']);
  assert.equal(stopped.unfinished, true);
  assert.match(factsBlock(stopped), /ACTIONS .*changed primes\.py; ran python3 primes\.py\nThe user stopped this run/);
  const none = recapFacts({ content: 'Hello' });
  assert.equal(none.text, 'no files changed and no commands run');
  assert.equal(none.unfinished, false);
});

test('a summary naming a file nobody touched is dropped; a stopped run gets a plain factual line', async () => {
  const { recapFacts, groundSummary } = await load();
  const stopped = recapFacts({ tools: [{ name: 'Write', args: { file_path: 'primes.py' }, status: 'stopped' }] });
  assert.equal(groundSummary('Created primes.py and notes.md, ran the script, and added the result.', stopped, ''), 'Stopped before finishing. Changed so far: primes.py.');
  const done = recapFacts({ tools: [{ name: 'Write', args: { file_path: 'primes.py' }, status: 'done' }] });
  assert.equal(groundSummary('Created primes.py and notes.md.', done, 'I wrote primes.py.'), 'Changed primes.py.', 'notes.md was never touched: the facts replace the summary (3 Dec, 38b)');
  assert.equal(groundSummary('Created primes.py; it prints 17984.', done, ''), 'Created primes.py; it prints 17984.');
  assert.equal(groundSummary('Answered the question about ports.', recapFacts({}), ''), 'Answered the question about ports.');
  assert.equal(groundSummary('', done, ''), 'Changed primes.py.', 'a turn that did work always gets its facts (3 Dec, 38b)');
});

test('the recap card uses the facts on both paths (Akron Tiny and the selected model)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'PromptSuggestions.jsx'), 'utf8');
  const texts = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'recapFacts.js'), 'utf8');
  assert.match(src, /recapTexts\(messages, facts\)/);
  assert.match(texts, /factsBlock\(facts\)/);
  // Only the last exchange goes in: with four messages the local model recapped an earlier request.
  assert.match(texts, /while \(from > 0 && messages\[from\]\.role !== 'user'\) from -= 1;/);
  assert.match(src, /summary: withSummary \? grounded\(local\.summary\) : ''/);
  assert.match(src, /withSummary \? grounded\(m \? m\[1\]\.trim\(\) : ''\) : ''/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'akron-tiny.js'), 'utf8'), /String\(recentText \|\| ''\)\.slice\(-6000\)/);
});

test('Pause and Resume are gone: Send goes into the running turn, Stop stops (owner, 2 Dec 2026)', () => {
  const bar = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.ok(!/pause-btn|onPause|onResume/.test(bar), 'no Pause button in the composer');
  assert.ok(!/paused-banner|resumeRun|pauseRun/.test(app), 'no paused banner');
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'hooks', 'usePauseResume.js')));
  assert.match(bar, /className="send stop" onClick=\{stop\}/, 'Stop stays');
  assert.match(app, /window\.autobot\.resume\(targetRun\.runId, text, typed\)/, 'Send while it works still goes into the running turn');
});

test('a finished tool row reads in the past tense, a failed one too (no "Running" next to a warning)', () => {
  const helpers = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(helpers, /Running: 'Ran'/);
  const views = require('./helpers/split-src').readSplit('src/components/chat/WorkspaceViews.jsx');
  assert.match(views, /\{status === 'running' \? d\.verb : status === 'error' \? failedVerb\(d\.verb, declinedResult\(t\.result \|\| t\.error\)\) : pastVerb\(d\.verb\)\}/);
});

test('after a team run the recap counts the workers\' files and commands', async () => {
  const { recapFacts } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '..', 'src', 'utils', 'recapFacts.js')).href);
  const f = recapFacts({
    tools: [{ name: 'Swarm', args: { goal: 'notes app' }, status: 'done' }],
    subAgents: [
      { status: 'done', progress: { log: [{ kind: 'tool', name: 'Write', arg: 'client/src/NoteList.jsx', done: true }, { kind: 'tool', name: 'Bash', arg: 'npm run build', done: true }] } },
      { status: 'stopped', progress: { log: [{ kind: 'tool', name: 'Edit', arg: 'server/db.js', done: true }] } },
    ],
  });
  assert.deepEqual(f.changed, ['NoteList.jsx', 'db.js']);
  assert.deepEqual(f.ran, ['npm run build']);
});

test('item 38b: no guesses about the user\'s next step, and no chip that repeats the request', async () => {
  const { stripNextStepGuess, dropEchoes, groundSummary } = await load();
  assert.equal(stripNextStepGuess('Added test_primes.py and ran it; both tests passed. The user\'s next step is to add a unittest file and run it.'), 'Added test_primes.py and ran it; both tests passed.');
  assert.equal(stripNextStepGuess('Ran wc -l and reported the total. The user\'s next step is unknown.'), 'Ran wc -l and reported the total.');
  assert.equal(stripNextStepGuess('Added 144 to bars.py. Next steps depend on whether the user wants verification.'), 'Added 144 to bars.py.');
  assert.equal(stripNextStepGuess('Created README.md listing each file.'), 'Created README.md listing each file.');
  assert.equal(groundSummary('The user\'s next step is unknown.', { changed: [], ran: [] }, ''), '');
  const asked = 'Add a unittest file test_primes.py that checks the primes below 10 and below 2, run it and tell me the result.';
  assert.deepEqual(dropEchoes([
    'Add a unittest file test_primes.py that checks the primes below 10 and below 2',
    'Add a test for the primes below 20',
    'Check that the test file passes',
  ], asked), ['Add a test for the primes below 20', 'Check that the test file passes']);
  assert.deepEqual(dropEchoes(['Count lines in README.md', 'List non-hidden files in the folder', 'Add a CHANGELOG.md'], 'Count how many lines README.md has and how many files are in this folder (not counting hidden ones). Two numbers, one line.'),
    ['List non-hidden files in the folder', 'Add a CHANGELOG.md']);
});

test('18 Dec: a tool call the helper model wrote instead of prompts never becomes a chip', async () => {
  const { dropEchoes, tidyChip } = await load();
  // What Opus 5.5 through the FableAI gateway answered the recap call with (18 Dec 08:10).
  const chips = ['<list_files>', '<recursive>true</recursive>', '</list_files>', '```json', '{"name": "Bash"}', '[{"type":"tool_use"}]',
    '<?xml version="1.0"?>', 'Add a <select> filter for months', 'Serve the UI on port 8822'];
  assert.deepEqual(dropEchoes(chips.map(tidyChip), 'Add CSV import to spendlog'), ['Add a <select> filter for months', 'Serve the UI on port 8822']);
});

test('item 38b: a code block without a language is shown as plain text', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(src, /if \(lang && hljs\.getLanguage\(lang\)\) out = hljs\.highlight\(code, \{ language: lang \}\)\.value;\n\s*else out = escapeHtml\(code\);/);
  assert.doesNotMatch(src, /highlightAuto/);
  const ws = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.doesNotMatch(ws, /highlightAuto/);
});

test('item 38b: a host-run team action (best-of-N apply) is not read as "nothing changed"', async () => {
  const { recapFacts, factsBlock, groundSummary } = await load();
  const f = recapFacts({ tools: [{ name: 'Swarm', status: 'done', args: { preset: 'best-of-n', apply: 'winner' }, result: "Applied candidate c2 (gemini-4-neon-high): 1 file changed in the folder, not committed (textutil.py). The other candidates' worktrees are removed." }] });
  assert.deepEqual(f.changed, ['textutil.py']);
  assert.doesNotMatch(f.text, /no files changed/);
  assert.match(factsBlock(f), /a team or host action reported: "Applied candidate c2/);
  assert.equal(groundSummary('Applied candidate c2, changing textutil.py in the folder.', f, ''), 'Applied candidate c2, changing textutil.py in the folder.');
  // A refusal changes nothing, and says so.
  const r = recapFacts({ tools: [{ name: 'Swarm', status: 'done', result: 'Candidate c1 was already applied from this run.' }] });
  assert.deepEqual(r.changed, []);
  assert.match(r.text, /already applied/);
});

test('item 38b: no Summary under a short reply whose tools changed and ran nothing', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'PromptSuggestions.jsx'), 'utf8');
  assert.match(src, /const didWork = Boolean\(lastFacts && \(lastFacts\.changed\.length \|\| lastFacts\.ran\.length \|\| lastFacts\.unfinished\)\);/);
  assert.match(src, /const worthIt = Boolean\(last && \(didWork \|\| String\(last\.content \|\| ''\)\.length >= 400\)\);/);
});

test('item 38b: a reply that is only a host action is summed up by its own report', async () => {
  const { recapFacts } = await load();
  const f = recapFacts({ tools: [{ name: 'Swarm', status: 'done', result: "SWARM PRESET best-of-n COMPLETE\n\nApplied candidate c1 (claude-opus-5-5): 2 files changed in the folder, not committed (stats.js, test.js). The other candidates' worktrees are removed; their work stays on branches (c2 on swm-candidate-2-gemini-4-neo-mx7bipi0-13t)." }] });
  assert.equal(f.hostSummary, 'Applied candidate c1 (claude-opus-5-5): 2 files changed in the folder, not committed (stats.js, test.js).');
  const mixed = recapFacts({ tools: [{ name: 'Swarm', status: 'done', result: 'Applied candidate c1.' }, { name: 'Bash', status: 'done', args: { command: 'npm test' } }] });
  assert.equal(mixed.hostSummary, '', 'not when the agent did its own work too');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'PromptSuggestions.jsx'), 'utf8');
  assert.match(src, /const grounded = \(s\) => \(facts\.hostSummary \? facts\.hostSummary : groundSummary/);
  // A best-of-N run: built from the report, and the candidates' files are not folder changes.
  const run = recapFacts({ tools: [{ name: 'Swarm', status: 'done', result: "SWARM PRESET best-of-n COMPLETE\n\nBEST-OF-3: Add reverse_words(text)\n- c1: claude-opus-5-5 · done · branch b1 · 2 files changed · python -m unittest discover: passed\n- c2: gemini-4-neon-high · done · branch b2 · 2 files changed · python -m unittest discover: passed ← judge's pick\n\nJudge (gpt-5.6-luna, another vendor): c2 — the most coverage.\n\nNothing is in your folder yet. To use one, send `/best-of-n apply winner` (or c1, c2, c3) in this chat. The others' worktrees are then removed and their branches kept." }] });
  assert.equal(run.hostSummary, '3 candidates did the task, each in its own worktree; the judge, gpt-5.6-luna, picked c2. Nothing is in your folder until you apply one.');
  assert.deepEqual(run.changed, []);
  // The candidates' own tool logs (sub-agents) do not make it a mixed reply.
  const withWorkers = recapFacts({ tools: [{ name: 'Swarm', status: 'done', result: 'BEST-OF-2: x\nJudge (grok-4.7, another vendor): c1 — ok.\nNothing is in your folder yet.' }], subAgents: [{ status: 'done', progress: { log: [{ kind: 'tool', name: 'Write', arg: '/wt/greet.sh', done: true }] } }] });
  assert.equal(withWorkers.hostSummary, '2 candidates did the task, each in its own worktree; the judge, grok-4.7, picked c1. Nothing is in your folder until you apply one.');
});

test('item 38b: a chip does not start with "Next step:"', async () => {
  const { tidyChip } = await load();
  assert.equal(tidyChip('Next step: verify the applied changes.'), 'Verify the applied changes');
  assert.equal(tidyChip('Next steps - check if any conflicts arise.'), 'Check if any conflicts arise');
  assert.equal(tidyChip('Run npm test'), 'Run npm test');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'PromptSuggestions.jsx'), 'utf8');
  assert.match(src, /\.map\(tidyChip\)\.filter\(Boolean\)/);
});

test('item 38b: chips written about the user are dropped; a no-work reply needs 400 characters for a Summary', async () => {
  const { dropEchoes } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);
  const kept = dropEchoes(['Clarify what counts as a "file" in this context', "Confirm the user's intent", 'Ask the user which folder', 'Show the hidden folders too'], 'run ls -la in this folder and tell me how many files there are');
  assert.deepEqual(kept, ['Clarify what counts as a "file" in this context', 'Show the hidden folders too']);
});

test('item 38b: a turn that did work keeps a factual Summary; vague chips are dropped', async () => {
  const { groundSummary, factLine, dropEchoes } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);
  const facts = { changed: ['money.js'], ran: ['npm run report; echo "exit code: $?"; git status --short'], unfinished: false };
  assert.equal(factLine(facts), 'Changed money.js; ran npm run report.');
  assert.equal(groundSummary('Updated app.js and index.html to format money.', facts, 'I added lib/money.js'), 'Changed money.js; ran npm run report.', 'a summary naming untouched files falls back to the facts');
  assert.equal(groundSummary('Added money.js so the report runs.', facts, ''), 'Added money.js so the report runs.');
  assert.equal(factLine({ changed: [], ran: [] }), '', 'nothing done: no line');
  const kept = dropEchoes(['Review the full git status to see all uncommitted changes', 'Check if there are any other files that need to be added or removed', "Ensure the changes are consistent with the project's intended state", 'Commit lib/money.js', 'Add a test for formatMoney'], 'Add lib/money.js with formatMoney function');
  assert.deepEqual(kept, ['Commit lib/money.js', 'Add a test for formatMoney']);
});

test('item 38b: Antigravity tool names and arguments count as work (no "nothing changed" Summary)', async () => {
  const { recapFacts } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);
  const f = recapFacts({ tools: [
    { name: 'write_to_file', args: { TargetFile: '/Users/x/video-tip/test-money.js', CodeContent: '...' }, status: 'done' },
    { name: 'run_command', args: { CommandLine: 'node test-money.js', Cwd: '/Users/x/video-tip' }, status: 'done' },
  ] });
  assert.deepEqual(f.changed, ['test-money.js']);
  assert.deepEqual(f.ran, ['node test-money.js']);
  // The tool-name buckets moved from WorkspaceViews.jsx to src/utils/toolGroup.js (item 81 F32).
  const views = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'toolGroup.js'), 'utf8');
  for (const n of ['run_command', 'write_to_file', 'replace_file_content', 'view_file', 'grep_search']) assert.match(views, new RegExp(`'${n}'`), n);
});

test('item 38b: a summary that denies the work the tools show gives way to the facts', async () => {
  const { groundSummary } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);
  const facts = { changed: ['test-money.js'], ran: ['node test-money.js'], unfinished: false };
  assert.equal(groundSummary('The assistant added a test file and ran it with node, but no files were actually modified or commands executed.', facts, 'I added test-money.js'), 'Changed test-money.js; ran node test-money.js.');
  assert.equal(groundSummary('Answered the question; no files were changed.', { changed: [], ran: [] }, ''), 'Answered the question; no files were changed.');
});

test('item 38b: no sentence about what the user asked; no chip that repeats a command already run', async () => {
  const { groundSummary, dropEchoes } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);
  const facts = { changed: [], ran: ['git status', 'ls -l notes.txt', 'git check-ignore -v notes.txt'], unfinished: false };
  assert.equal(groundSummary('The assistant ran git status and git check-ignore on notes.txt. The user asked for a plain status update without changes.', facts, 'notes.txt'), 'Ran git status and git check-ignore on notes.txt.');
  assert.deepEqual(dropEchoes(['Run git check-ignore on notes.txt', 'Commit the money changes', 'Add lib/ to .gitignore'], "what is git status saying right now? just tell me, don't change anything", facts.ran), ['Commit the money changes', 'Add lib/ to .gitignore']);
});

test('item 38b: an emptied Summary after real work becomes the facts; statements are not chips', async () => {
  const { groundSummary, dropEchoes } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);
  assert.equal(groundSummary('The user asked for a comment at the top of app.js.', { changed: ['app.js'], ran: [], unfinished: false }, ''), 'Changed app.js.');
  assert.equal(groundSummary('The user asked about JavaScript.', { changed: [], ran: [] }, ''), '', 'no work: still nothing');
  assert.deepEqual(dropEchoes(["The change isn't committed", 'Commit the comment', 'Is the change committed?', 'Run the app to see it still works'], 'add a one-line comment at the top of app.js saying what it does'),
    ['Commit the comment', 'Is the change committed?', 'Run the app to see it still works']);
});

test('item 38b: "The user\'s next input is pending." is not part of a Summary; code words like "user table" stay', async () => {
  const { stripNextStepGuess } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'recapFacts.js')).href);
  assert.equal(stripNextStepGuess('Assistant gave the Netlify sign-in steps and offered Vercel. The user\'s next input is pending.'), 'Assistant gave the Netlify sign-in steps and offered Vercel.');
  assert.equal(stripNextStepGuess('Added a user table and a users route.'), 'Added a user table and a users route.');
});

test('item 38b: a recap without a SUMMARY line still gives a turn that did work its facts', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'PromptSuggestions.jsx'), 'utf8');
  assert.match(src, /const summary = withSummary \? grounded\(m \? m\[1\]\.trim\(\) : ''\) : '';/);
});

test('item 38b: "The assistant updated…" starts with the action; code words like "agent config" stay', async () => {
  const { dropActor, groundSummary } = await load();
  assert.equal(dropActor('The assistant updated the Tip % field to allow 0 to 50. The changes were not committed.'),
    'Updated the Tip % field to allow 0 to 50. The changes were not committed.');
  assert.equal(dropActor('Fixed the parser; the assistant has added two tests.'), 'Fixed the parser; added two tests.');
  assert.equal(dropActor('The agent config file now sets a 30 s timeout.'), 'The agent config file now sets a 30 s timeout.');
  assert.equal(dropActor('Ran the tests; nothing was asked of the assistant.'), 'Ran the tests; nothing was asked of Akron.');
  const facts = { changed: ['index.html', 'app.js'], ran: [], unfinished: false };
  assert.equal(groundSummary('The assistant changed index.html and app.js.', facts, ''), 'Changed index.html and app.js.');
});

test('item 38b: "…, then listed no actions taken." loses the empty clause; real words stay', async () => {
  const { stripNextStepGuess } = await load();
  assert.equal(stripNextStepGuess("Provided a two-line recap of the tip splitter page's behavior and input validation, then listed no actions taken."),
    "Provided a two-line recap of the tip splitter page's behavior and input validation.");
  assert.equal(stripNextStepGuess('Explained the error. No actions were taken.'), 'Explained the error.');
  assert.equal(stripNextStepGuess('Added the actions column to the table.'), 'Added the actions column to the table.');
  assert.equal(stripNextStepGuess('Fixed the bug with no further actions needed.'), 'Fixed the bug.');
});

test('item 38b: "The user then asked for…" is about the request, not the work, and goes', async () => {
  const { stripNextStepGuess } = await load();
  assert.equal(stripNextStepGuess('Identified the file that formats money amounts as lib/money.js. The user then asked for the file path, which Akron provided.'),
    'Identified the file that formats money amounts as lib/money.js.');
  assert.equal(stripNextStepGuess('The user also wants dark mode. Added the toggle.'), 'Added the toggle.');
  assert.equal(stripNextStepGuess('Renamed the user table column.'), 'Renamed the user table column.');
});
