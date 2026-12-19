'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 5 (audit claim 8): real coding evals. The task set must stay well formed:
// every task has a prompt naming its folder, hidden tests the agent never sees,
// and nothing hidden is copied into the agent's folder by `prepare`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const TASKS = path.join(__dirname, '..', 'evals', 'real', 'tasks');
const ids = fs.readdirSync(TASKS).filter((t) => fs.statSync(path.join(TASKS, t)).isDirectory());

test('nine tasks, each with a prompt that names its folder and hidden tests', () => {
  assert.ok(ids.length >= 9, `tasks: ${ids.join(', ')}`);
  for (const t of ids) {
    const prompt = fs.readFileSync(path.join(TASKS, t, 'prompt.md'), 'utf8');
    assert.match(prompt, /\{DIR\}/, `${t}: prompt names {DIR}`);
    const hidden = fs.readdirSync(path.join(TASKS, t, 'hidden'));
    assert.ok(hidden.some((f) => /\.test\.js$|^test_.*\.py$/.test(f)), `${t}: hidden tests`);
  }
});

test('prepare copies only seed files; score adds hidden tests to a temporary copy', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'evals', 'real', 'run.mjs'), 'utf8');
  assert.match(src, /const seed = path\.join\(TASKS, t, 'seed'\);/);
  assert.doesNotMatch(src.slice(src.indexOf('function prepare'), src.indexOf('function tokensClaude')), /hidden/, 'prepare never touches hidden tests');
  assert.match(src, /fs\.mkdtempSync\(path\.join\(os\.tmpdir\(\), `eval-\$\{t\}-`\)\)/);
  assert.match(src, /fs\.cpSync\(path\.join\(TASKS, t, 'hidden'\), path\.join\(dir, 'hidden'\)/, 'hidden tests are added in runHidden');
  assert.match(src, /const \{ pass, total, out \} = runHidden\(tmp, t\);/, 'score runs them in the temporary copy');
});

test('every task has a reference solution for verify, and the set is 35 tasks (30 + 5 from the Akron repo)', () => {
  const ids = fs.readdirSync(TASKS).filter((t) => fs.existsSync(path.join(TASKS, t, 'prompt.md')));
  assert.equal(ids.length, 35);
  for (const t of ids) {
    assert.ok(fs.existsSync(path.join(TASKS, t, 'reference')), t + ' has reference/');
    assert.ok(fs.existsSync(path.join(TASKS, t, 'hidden')), t + ' has hidden/');
    assert.match(fs.readFileSync(path.join(TASKS, t, 'prompt.md'), 'utf8'), /\{DIR\}/, t + ' prompt names the folder');
  }
});

test('seeded bug-fix tasks really start broken', () => {
  const b = fs.readFileSync(path.join(TASKS, 'booking-overlap', 'seed', 'bookings.js'), 'utf8');
  assert.match(b, /a\.start <= b\.end && b\.start <= a\.end/, 'the off-by-one is in the seed');
  const p = fs.readFileSync(path.join(TASKS, 'async-order', 'seed', 'pool.js'), 'utf8');
  assert.match(p, /results\.push\(await task\(item\)\)/, 'the ordering bug is in the seed');
});
