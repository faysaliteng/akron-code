'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner's FableAI notes run, 9 Dec 11:45: the model wrote an 11-step TodoWrite checklist and never
// updated it, so the card said "Progress · 0/11" while eight of its files were already written.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');
const ROOT = path.join(__dirname, '..');
const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src', 'utils', 'todoProgress.js')], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', logLevel: 'silent' });
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { inferTodoProgress, _filesIn } = mod.exports;

const todos = ['Check folder state + node version', 'Write package.json', 'Write src/store.js', 'Write src/validation.js',
  'Write public/ (index.html, style.css, app.js)', 'Write README.md + .gitignore', 'Run tests until green']
  .map((content) => ({ content, status: 'pending' }));
const w = (p, status = 'done') => ({ name: 'Write', status, args: { file_path: '/Users/x/fable-notes/' + p } });
const st = (items) => items.map((t) => t.status);

test('steps whose files were all written tick, the next open one is in progress', () => {
  const items = inferTodoProgress(todos, [w('package.json'), w('src/store.js'), w('public/index.html'), w('public/style.css')]);
  assert.deepStrictEqual(st(items), ['completed', 'completed', 'completed', 'in_progress', 'pending', 'pending', 'pending']);
  const all = inferTodoProgress(todos, [w('public/index.html'), w('public/style.css'), w('public/app.js'), w('README.md'), w('.gitignore')]);
  assert.strictEqual(all[4].status, 'completed', 'a folder with its files in brackets');
  assert.strictEqual(all[5].status, 'completed', 'a dotfile');
});

test('failed or running writes do not count; the model\'s own statuses win; no files, no change', () => {
  assert.deepStrictEqual(st(inferTodoProgress(todos, [w('package.json', 'error'), w('src/store.js', 'running')])), st(todos));
  const own = todos.map((t, i) => (i === 1 ? { ...t, status: 'in_progress' } : t));
  assert.strictEqual(inferTodoProgress(own, [w('src/store.js')])[1].status, 'in_progress');
  assert.deepStrictEqual(_filesIn('Run tests until green'), []);
  assert.deepStrictEqual(_filesIn('Write test/store.test.js + test/api.test.js'), ['test/store.test.js', 'test/api.test.js']);
});

test('/todos ticks what was done after the list was written', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'hooks', 'slashCommands.jsx'), 'utf8');
  assert.match(src, /const steps = planOf\(all\)/); // the one rule for the plan, tested in plan-under-reply.test.js
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'utils', 'planSteps.js'), 'utf8'), /inferTodoProgress\([^]*slice\(at \+ 1\)\)/);
});
