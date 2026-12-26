'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46c: Specs (electron/specs.js, src/utils/specPrompts.js, src/components/chat/SpecsPane.jsx).
// Files go to a temp project folder only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const specs = require('../electron/specs');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-specs-')));

test('create writes three files with the idea; list shows it with task counts', () => {
  const dir = tmp();
  try {
    const r = specs.create(dir, { title: 'CSV export!', idea: 'Export the table as CSV.' });
    assert.strictEqual(r.ok, true); assert.strictEqual(r.slug, 'csv-export');
    for (const f of specs.FILES) assert.ok(fs.existsSync(path.join(dir, '.akron', 'specs', 'csv-export', f)), f);
    assert.match(fs.readFileSync(path.join(r.dir, 'requirements.md'), 'utf8'), /^# Requirements: CSV export!\n\n## Idea\n\nExport the table as CSV\./);
    const again = specs.create(dir, { title: 'CSV export' });
    assert.strictEqual(again.slug, 'csv-export-2', 'a second spec of the same name gets its own folder');
    const l = specs.list(dir);
    assert.deepStrictEqual(l.specs.map((s) => s.slug).sort(), ['csv-export', 'csv-export-2']);
    assert.strictEqual(l.specs.find((s) => s.slug === 'csv-export').title, 'CSV export!');
    assert.deepStrictEqual(l.specs[0].tasks, { total: 0, done: 0 });
    assert.strictEqual(specs.create(dir, { title: '  ' }).ok, false);
    assert.strictEqual(specs.create(dir, { title: '!!!' }).ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Code review of 46c (5 Dec, 1.7.52): a name in Cyrillic, Chinese or another non-Latin script had no
// slug and was refused ("Use letters or numbers in the name."), though the app speaks 8 languages.
test('a non-Latin spec name is kept as the title; its folder is spec, spec-2', () => {
  const dir = tmp();
  try {
    const a = specs.create(dir, { title: 'Экспорт таблицы', idea: 'CSV' });
    assert.strictEqual(a.ok, true); assert.strictEqual(a.slug, 'spec');
    const b = specs.create(dir, { title: '导出表格' });
    assert.strictEqual(b.slug, 'spec-2');
    const titles = specs.list(dir).specs.map((s) => s.title).sort();
    assert.deepStrictEqual(titles, ['导出表格', 'Экспорт таблицы'].sort());
    assert.strictEqual(specs.create(dir, { title: 'Ünïcödé 2' }).slug, 'unicode-2');
    assert.strictEqual(specs.create(dir, { title: '!!! ???' }).ok, false, 'no letter or digit at all is still refused');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Code review of 46c (5 Dec, 1.7.52): clicking another step tab (Requirements / Design / Tasks)
// with unsaved edits swapped the editor to the other file and dropped the edits without a word.
test('pane: a step tab asks to save or discard unsaved edits first', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'SpecsPane.jsx'), 'utf8');
  assert.match(src, /onClick=\{\(\) => pickStep\(s\.id\)\}/, 'the step tabs go through pickStep');
  assert.doesNotMatch(src, /onClick=\{\(\) => setStep\(s\.id\)\}/);
  assert.match(src, /const pickStep = \(id\) => \{[\s\S]*?if \(dirty\) \{ setNote\(`Save or discard your edits to \$\{step\}\.md first\.`\); return; \}[\s\S]*?setStep\(id\);/);
});

test('tasks parse from checkbox lines; ticking changes only that line', () => {
  const dir = tmp();
  try {
    const { slug } = specs.create(dir, { title: 'Login' });
    specs.write(dir, slug, 'tasks.md', '# Tasks\n\n- [ ] 1. Add the form (1.1)\n  - [x] 1.1 Field\n* [ ] 2. Wire it\nNot a task\n3. [X] Ship\n');
    const r = specs.read(dir, slug);
    assert.deepStrictEqual(r.tasks.map((t) => [t.line, t.depth, t.done, t.text]), [
      [2, 0, false, '1. Add the form (1.1)'], [3, 1, true, '1.1 Field'], [4, 0, false, '2. Wire it'], [6, 0, true, 'Ship'],
    ]);
    const t = specs.setTask(dir, slug, 2, true);
    assert.strictEqual(t.ok, true);
    const text = fs.readFileSync(path.join(r.dir, 'tasks.md'), 'utf8');
    assert.match(text, /^- \[x\] 1\. Add the form \(1\.1\)$/m);
    assert.match(text, /^\* \[ \] 2\. Wire it$/m, 'other lines unchanged');
    assert.strictEqual(specs.setTask(dir, slug, 5, true).ok, false, 'a plain line is not a task');
    assert.strictEqual(specs.setTask(dir, slug, 3, false).tasks[1].done, false);
    assert.deepStrictEqual(specs.list(dir).specs[0].tasks, { total: 4, done: 2 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('paths never leave .akron/specs and only the three files are written', () => {
  const dir = tmp();
  try {
    const { slug } = specs.create(dir, { title: 'Safe' });
    assert.throws(() => specs.write(dir, '../../etc', 'tasks.md', 'x'), /Not a spec name/);
    assert.throws(() => specs.write(dir, slug, '../package.json', 'x'), /only requirements\.md, design\.md and tasks\.md/);
    assert.throws(() => specs.read(dir, 'A/B'), /Not a spec name/);
    assert.strictEqual(specs.read(dir, 'gone').ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('specs live at the git root even from a sub-folder', () => {
  const dir = tmp();
  try {
    require('child_process').execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
    const r = specs.create(path.join(dir, 'src', 'deep'), { title: 'Root' });
    assert.strictEqual(r.dir, path.join(dir, '.akron', 'specs', 'root'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('prompts: each step edits one file and no code; implement ticks the task', async () => {
  const p = await import(path.join(__dirname, '..', 'src', 'utils', 'specPrompts.js'));
  const spec = { slug: 'csv-export', title: 'CSV export', rel: '.akron/specs/csv-export' };
  const req = p.specDraftPrompt(spec, 'requirements');
  assert.match(req, /^Draft the requirements of the spec "CSV export" in \.akron\/specs\/csv-export\/requirements\.md\./);
  assert.match(req, /WHEN … THEN the system SHALL/);
  assert.match(req, /do not change any code/);
  assert.match(p.specDraftPrompt(spec, 'design'), /from \.akron\/specs\/csv-export\/requirements\.md/);
  assert.match(p.specDraftPrompt(spec, 'tasks'), /"- \[ \] 1\. <what to do> \(requirements 1\.2, 2\.1\)"/);
  assert.match(p.specReviewPrompt(spec, 'tasks'), /against the code, \.akron\/specs\/csv-export\/requirements\.md and \.akron\/specs\/csv-export\/design\.md/);
  const one = p.specImplementPrompt(spec, { line: 4, text: '2. Wire it', done: false });
  assert.match(one, /Implement task "2\. Wire it" .*line 5\)/);
  assert.match(one, /change that line from "- \[ \]" to "- \[x\]" in tasks\.md/);
  assert.match(p.specImplementPrompt(spec, null), /one at a time, in order/);
  assert.deepStrictEqual(p.nextTask([{ done: true }, { done: false, text: 'b' }]), { done: false, text: 'b' });
  assert.strictEqual(p.nextTask([{ done: true }]), null);
  assert.strictEqual(p.specDraftPrompt(null, 'design'), '');
});

test('wired: IPC, preload bridges, the pane tab and its renderer', () => {
  const read = (...q) => fs.readFileSync(path.join(__dirname, '..', ...q), 'utf8');
  const hub = read('electron', 'ipc', 'ipc-agent-hub.js');
  for (const ch of ['specsList', 'specsCreate', 'specsRead', 'specsWrite', 'specsSetTask']) {
    assert.match(hub, new RegExp(`'autobot:${ch}'`), ch);
    assert.match(read('electron', 'preload.js'), new RegExp(`${ch}: \\(`), ch);
  }
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /\{ id: 'specs', label: 'Specs', icon: 'Checklist' \}/);
  assert.match(read('src', 'App.jsx'), /sessionPane\.type === 'specs' && .*<SpecsPane cwd=\{activeCwd\} onSend=\{\(t\) => send\(t, \[\]\)\}/);
  const pane = read('src', 'components', 'chat', 'SpecsPane.jsx');
  assert.match(pane, /api\.specsSetTask\(cwd, spec\.slug, t\.line, !t\.done\)/);
  assert.match(pane, /Implement next/);
});
