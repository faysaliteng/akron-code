'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The dispatcher ("the brain", owner 2 Dec 2026): 30 requests from tiny to
// impossible, each with the plan it must get. A long unsolved-maths prompt went
// to a Supervisor and six workers (846K+ tokens, 25+ minutes).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dsp = require('../electron/dispatch');
const tr = require('../electron/task-router');
const sw = require('../electron/swarm');

const decide = (text, swarmOn = true) => dsp.decide({
  text,
  score: tr.scorePromptComplexity(text, [{ role: 'user', content: text }]),
  swarmOn,
  trivial: sw.isTrivialConversationalPrompt(text),
  smallTeamGoal: text.length < 600 && sw.isSmallTeamGoal(text, { maxFiles: 4 }),
});

const CASES = [
  // small talk and tiny questions
  ['hi', 'chat'],
  ['thanks!', 'chat'],
  ['What is 17 * 23?', 'solo-small'],
  ['What does HTTP 404 mean?', 'solo-small'],
  ['What is the integral of x^2 e^x dx?', 'solo-small'],
  // ordinary coding
  ['fix the typo in README.md', 'solo'],
  ['Write fib.py that prints the first 30 Fibonacci numbers and run it.', 'solo'],
  ['fix the bug in src/app.js where the login button does nothing', 'solo'],
  ['Add a dark mode toggle to the settings page', 'solo'],
  ['In ~/proj do these one at a time: write a.py and run it; write b.py and run it; write c.py and run it; write d.py and run it, then add each result to notes.md as a new line.', 'solo'],
  // websites and apps
  ['Build a landing page for a coffee shop with a menu and a contact form', 'solo'],
  ['Build a stunning 3D single-page website for a fictional space-tourism company with a Three.js planet hero, scroll-driven camera moves through Destinations, Experience, Pricing and Booking sections, glass cards, a validated booking form, fully responsive and accessible, in index.html, style.css and main.js.', 'solo'], // one page in three files: workers would collide, so one coder
  ['Build a todo app:\n1. Express REST API with JWT auth\n2. React frontend with routing\n3. Jest and Playwright tests\n4. Dockerfile and deploy script', 'team'],
  ['Build a clinic management web app with patient records, appointment booking with double-booking checks, a doctor dashboard, a REST API with role-based access, an SQLite database with migrations, seed data, and Jest plus Supertest tests for every endpoint, then start it on port 3003.', 'team'],
  ['Create an Android app in Kotlin with Jetpack Compose: a habit tracker with daily reminders (WorkManager), a Room database, a statistics screen with charts, Material 3 theming, and unit tests for the view models.', 'solo'], // one app: one coherent job (Cursor's rule, item 24)
  ['Build a cross-platform desktop app with Electron and React: a markdown note editor with a file tree, live preview, full-text search, auto-save, light and dark themes, and packaging scripts for macOS and Windows.', 'solo'], // one app: one coherent job
  ['Make a simple Android app that shows a counter button', 'solo'],
  ['Use a swarm of parallel agents to audit this repository for security issues', 'team'],
  // explanations and research
  ['Explain how React reconciliation works', 'solo'],
  ['Compare PostgreSQL and SQLite for a small SaaS app and recommend one', 'solo'],
  // maths, from easy to impossible
  ['Prove that the square root of 2 is irrational.', 'solo-strong'],
  ['Prove that there are infinitely many primes of the form 4k+3.', 'solo-strong'],
  ['Is the sum over n of 1/(n log n) convergent or divergent? Give a rigorous argument.', 'solo-strong'],
  ['Find all integer solutions of the Diophantine equation x^2 - 2y^2 = 1 and prove your answer is complete.', 'solo-strong'],
  ['Compute the eigenvalues of the operator d²/dx² on [0, π] with Dirichlet boundary conditions and prove the eigenfunctions form a basis.', 'solo-strong'],
  ['Prove or disprove the Collatz conjecture.', 'solo-strong'],
  ['Prove the Riemann hypothesis.', 'solo-strong'],
  ['Give a proof that P != NP.', 'solo-strong'],
  ['Setting up a workspace to test this properly: first verifying the operator formulas and kernel claims numerically, then seeing what can actually be proved. Formulas and the lemma check out, so I am launching a sweep over all n below 2^40 for an unconditional cycle-length bound. Checking prior literature on natural-boundary results, while the sweep finishes. Result A, Result B and Result C each need a proof or a counterexample, and the natural boundary claim of the Koopman operator on the Hardy space must be audited.', 'solo-strong'],
  ['Write a Python script that numerically checks the Collatz conjecture for all n below one million and plots the stopping times.', 'solo'],
];

// The full 1,300-character showcase brief went to a team in the app (2 Dec 2026).
const ORBITAL = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'orbital-brief.md'), 'utf8');

test('30 requests from tiny to impossible each get the right plan', () => {
  assert.equal(CASES.length, 30);
  const wrong = [];
  for (const [text, want] of CASES) {
    const d = decide(text);
    if (d.plan !== want) wrong.push(`${want} expected, got ${d.plan}: ${text.slice(0, 70)}`);
  }
  assert.deepEqual(wrong, []);
});

test('a long brief for one page in three named files stays with one coder', () => {
  assert.ok(ORBITAL.length > 1000);
  assert.equal(decide('Work in the folder ~/akron-showcase/orbital/akron. ' + ORBITAL).plan, 'solo');
});

test('maths gets one strong reasoning model at high thinking, with the lean reasoning profile and no team', () => {
  const d = decide('Prove or disprove the Collatz conjecture.');
  assert.equal(d.tier, 'planner');
  assert.equal(d.thinking, 'high');
  assert.equal(d.profile, 'reasoner');
  assert.equal(d.team, false);
  assert.match(dsp.describe(d), /^One strong reasoning model, high thinking: a proof or open problem/);
});

test('without Swarm on, a big build is one coding model; with it, a team', () => {
  const big = CASES[13][0];
  assert.equal(decide(big, false).plan, 'solo');
  assert.equal(decide(big, true).plan, 'team');
});

test('the agent loop follows the dispatcher, offers no team for maths, and uses the reasoner profile', () => {
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /const teamAllowed = !dispatchPlan \|\| !\['solo-strong', 'solo-small', 'chat'\]\.includes\(dispatchPlan\.plan\);/);
  assert.match(llm, /&& dispatchPlan && dispatchPlan\.team\) \{\n    hostSwarmGoal = lastUserFastText\.trim\(\);/);
  assert.match(llm, /For maths, proofs, research questions, analysis, writing, or a small or single-step request, answer it yourself\./);
  assert.match(llm, /\(reasonerTurn \? 'reasoner' : \(soloTurn \? 'solo' : false\)\)/);
  const cli = require('../electron/cli-runner');
  const args = cli.buildCliInvocation('claude', { model: 'claude-opus-5-5' }, 'q', 'SYS', { workerTurn: 'reasoner' });
  assert.equal(args[args.indexOf('--tools') + 1], cli.CLAUDE_REASONER_TOOLS);
  assert.equal(args[args.indexOf('--system-prompt') + 1], 'SYS');
  assert.match(cli.CLAUDE_REASONER_TOOLS, /WebSearch/);
});

test('simple questions with nothing to do on the computer get a quick answer: short prompt, no tools, a real model', () => {
  const llm = require('./helpers/split-src').readSplit('electron/llm.js');
  assert.match(llm, /const quickTurn = !isLeanEligible\(maskedMessages, trivialTurn \|\| tinyTrivial\) && Boolean\(dispatchPlan && dispatchPlan\.plan === 'solo-small'\)/);
  assert.match(llm, /localModel: leanTurn && !quickTurn && opts\.leanTurn !== true && opts\.localModel !== false/);
  const re = eval(/const QUICK_TOOL_INTENT_RE = (\/.*\/i);/.exec(llm)[1]); // eslint-disable-line no-eval
  for (const q of ['What is 17 * 23?', 'What does HTTP 404 mean?', 'Who wrote Hamlet?']) assert.equal(re.test(q), false, q);
  for (const q of ['What files are in this folder?', 'run the tests', 'what is the latest version of node', 'open https://example.com', 'what is in ./src/app.js']) assert.equal(re.test(q), true, q);
  // A question about a file of the project keeps its tools (3 Dec: "what does report.js do?" was answered without them).
  for (const q of ['what does report.js do?', 'what is in package.json?', 'what does the main function in cli.py do?', 'why is .env ignored?', 'what does this script print?']) assert.equal(re.test(q), true, q);
  for (const q of ['what is node.js?', 'is vue.js still popular?', 'what is 3.14 rounded?']) assert.equal(re.test(q), false, q);
  const qre = eval(/const QUICK_QUESTION_RE = (\/.*\/i);/.exec(llm)[1]); // eslint-disable-line no-eval
  assert.equal(qre.test('Find and prepare CreateCustomTool.'), false, 'an instruction is not a question');
  assert.equal(re.test('Find and prepare CreateCustomTool.'), true);
  assert.equal(re.test('remember my name is Sam'), true);
  for (const q of ['What is 17 * 23?', 'explain recursion', 'Is Pluto a planet?']) assert.equal(qre.test(q), true, q);
});

test('a fix in existing code stays with one coder with Swarm on (real eval: 84 s and 710K tokens as a team)', () => {
  const fix = 'In the folder ~/akron-evals/2026-12-02/akron/booking-overlap the tests fail: a booking that starts exactly when another ends (09:00-10:00, then 10:00-10:30) is reported as clashing. Find the bug and fix it without changing the exported functions or their arguments, make sure free slots right after a booking are offered, and run the tests. Tell me what was wrong.';
  const d = decide(fix, true);
  assert.equal(d.plan, 'solo');
  assert.match(d.reason, /a fix in existing code/);
  // A real multi-part build still gets a team, and asking for one still works.
  assert.equal(decide(CASES[13][0], true).plan, 'team');
  assert.equal(decide('Fix the login bug using a team of parallel agents', true).plan, 'team');
  // A fix request that lists three separate parts can still go to a team.
  const listed = 'Build and fix these parts of the app:\n1. the REST API with JWT auth and failing tests\n2. the React frontend dashboard pages\n3. the Playwright end-to-end tests and the Dockerfile';
  assert.notEqual(decide(listed, true).reason, 'a fix in existing code: one coding model (a team would only multiply tokens)');
});

test('Cursor\'s rule (item 24): a team only for separate parts; one big app is one coherent job', () => {
  // One codebase, however many features: one coding model.
  const api = 'Build a REST API in Express for a library: books, members and loans with due dates, fines for late returns, search by title and author, JWT auth with roles, an SQLite database with migrations and seed data, and Jest plus Supertest tests for every endpoint.';
  assert.equal(decide(api, true).plan, 'solo');
  assert.match(decide(api, true).reason, /one app, one coherent job/);
  // Frontend and backend are separate areas: a team may build them side by side.
  const both = 'Build a recipe sharing app with a React frontend with search, filters and a favourites page, and a backend REST API with JWT auth, image uploads and an SQLite database with migrations, plus tests for both.';
  assert.equal(decide(both, true).plan, 'team');
  assert.match(decide(both, true).reason, /separate parts/);
  // A list of parts the user wrote is still split, and asking for agents still works.
  assert.equal(decide('Build a todo app:\n1. Express REST API with JWT auth\n2. React frontend with routing\n3. Jest and Playwright tests\n4. Dockerfile and deploy script', true).plan, 'team');
  assert.equal(decide('Build a habit tracker app using parallel agents', true).plan, 'team');
  // Without Swarm on, nothing changes: never a team.
  assert.equal(decide(both, false).plan, 'solo');
  const dsp = require('../electron/dispatch');
  assert.equal(dsp.ownershipAreas('a React frontend and a REST API'), 2);
  assert.equal(dsp.ownershipAreas('an Android app with a Room database and tests'), 1);
});

test('owner, 2 Dec 19:35: with Swarm on, a build called complex or full goes to a Supervisor and a team', () => {
  const owner = 'make a complex 3d astrology website with full content';
  assert.equal(decide(owner, true).plan, 'team');
  assert.match(decide(owner, true).reason, /a complex build with Swarm on: a Supervisor splits it/);
  for (const t of ['Build a full-stack booking platform', 'Create a complete website for a dental clinic with all pages', 'build a production-ready SaaS app', 'Make a multi-page portfolio site with a blog']) {
    assert.equal(decide(t, true).plan, 'team', t);
  }
  // Swarm off: never a team. A single page, a few named files or a fix: one coder.
  assert.equal(decide(owner, false).plan, 'solo');
  assert.equal(decide('Build a complex single-page 3D landing page in index.html, style.css and main.js', true).plan, 'solo');
  assert.equal(decide('Fix the complex bug in the checkout page', true).plan, 'solo');
  // A word inside a folder path is not a request (hand test, 19:51).
  assert.match(decide('In the folder ~/akron-evals/swarm-plan-check, make a complex 3d astrology website with full content', true).reason, /a complex build with Swarm on/);
  assert.equal(decide('In the folder ~/akron-evals/swarm-plan-check, add a dark mode toggle to the settings page', true).plan, 'solo');
  // The plan line no longer repeats itself.
  assert.equal(dsp.describe({ plan: 'solo', thinking: 'medium', reason: 'ordinary coding or questions: one coding model' }), 'One coding model: ordinary coding or questions.');
  assert.equal(dsp.describe({ plan: 'solo-small', thinking: 'low', reason: 'a short, simple request: a fast model' }), 'One fast model, low thinking: a short, simple request.');
  assert.equal(dsp.describe({ plan: 'solo', thinking: 'medium', reason: 'a fix in existing code: one coding model (a team would only multiply tokens)' }), 'One coding model: a fix in existing code (a team would only multiply tokens).');
});

test('a team named outright wins over each worker\'s own order words (item 81 round 10)', () => {
  const named = [
    ["Use a team of two workers, in parallel. Worker one: read README.md, then package.json, then tip.js, then tip.test.js, one file at a time with your file reading tool, and after each file write two sentences about it before reading the next. Worker two: read the same four files in the reverse order the same way. Do not run any shell commands and do not edit any file. Then combine both workers' notes into one short paragraph.", 'team'],
    ['Use a team of two workers, in parallel. Worker one: run the shell command `ls -la` in this folder and report how many entries it lists. Worker two: run the shell command `date` and report the time it prints. Then combine both answers in one short line.', 'team'],
  ];
  for (const [text, plan] of named) {
    assert.equal(decide(text).plan, plan, text);
    assert.equal(decide(text, false).plan === 'team', false, 'Swarm off: never a team');
  }
  // Order words with no team named still keep one agent.
  assert.equal(decide('In ~/proj do these one at a time: write a.py and run it; write b.py and run it; write c.py and run it; write d.py and run it, then add each result to notes.md as a new line.').plan, 'solo');
});

test('item 60, second pass: "a full …", "a complete …" and products outside the build list get a team', () => {
  for (const t of [
    'build a full e-commerce website',
    'create a complete online store with cart and checkout',
    'build a complete booking platform',
    'make a full app for todo with login',
    'create a full-stack blog',
    'I am making a complex project',
    'build me a complex project for managing a gym',
    'create a full featured CRM',
    'build a complete e-commerce web app',
    'build a fully functional social network',
  ]) {
    assert.equal(decide(t, true).plan, 'team', t);
    assert.match(decide(t, true).reason, /a complex build with Swarm on/, t);
    assert.notEqual(decide(t, false).plan, 'team', `Swarm off: ${t}`);
  }
  // Scope words, a single test, a finishing touch, a button, a few files or a question stay with one model.
  for (const t of [
    'write tests for the whole project',
    'write a complete test for the app',
    'make the app fully functional',
    'add a big button to the dashboard',
    'build a full e-commerce website in index.html',
    'explain the full project structure',
    'fix the full page layout',
    'add a complete test for the login function',
  ]) {
    assert.notEqual(decide(t, true).plan, 'team', t);
  }
});

test('item 60: a model with tools is told when the dispatcher chose a team', () => {
  const d = decide('build a full e-commerce website', true);
  const line = dsp.teamDirective(d);
  assert.match(line, /^Akron's dispatcher chose a Supervisor and a team for THIS request \(a complex build with Swarm on/);
  assert.match(line, /Call `Swarm` \{"goal": "<the whole request>"\} as your first action/);
  assert.equal(dsp.teamDirective(decide('fix the typo in README.md', true)), '');
  assert.equal(dsp.teamDirective(null), '');
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.ok(loop.includes("analysis you answer yourself.${dispatchPlan && dispatchPlan.team ? '\\n' + require('./dispatch').teamDirective(dispatchPlan) : ''}\\n</swarm_mode_active>"), 'the Swarm instructions carry the directive');
});
