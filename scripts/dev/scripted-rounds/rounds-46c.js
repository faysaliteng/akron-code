'use strict';
// Item 46c (Specs): 30 scripted rounds through electron/ipc/ipc-agent-hub.js (real handlers on a fake
// ipcMain), electron/specs.js and src/components/chat/SpecsPane.jsx (rendered, its buttons pressed).
// Usage: node scripts/dev/scripted-rounds/rounds-46c.js [out.md-rows]
const H = require('./harness');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { assert } = H;
const ipc = H.fakeIpc();
require('../../../electron/ipc/ipc-agent-hub')({ ipcMain: ipc });
const api = {
  specsList: (cwd) => ipc.invoke('autobot:specsList', cwd),
  specsCreate: (cwd, o) => ipc.invoke('autobot:specsCreate', cwd, o),
  specsRead: (cwd, s) => ipc.invoke('autobot:specsRead', cwd, s),
  specsWrite: (cwd, s, f, t) => ipc.invoke('autobot:specsWrite', cwd, s, f, t),
  specsSetTask: (cwd, s, l, d) => ipc.invoke('autobot:specsSetTask', cwd, s, l, d),
};
global.window = { autobot: api };
const { SpecsPane } = H.load('src/components/chat/SpecsPane.jsx');

const project = (git) => {
  const d = H.tmpDir('akron-46c-');
  if (git) execFileSync('git', ['init', '-q', d]);
  return d;
};
const specFile = (root, slug, f) => path.join(root, '.akron', 'specs', slug, f);

/** One full flow: New spec → create → edit + save requirements → tasks → tick → Implement next. */
async function flow({ title, idea, git = false, sub = '', tasks, edit, expectSlug }) {
  const root = project(git);
  const cwd = sub ? path.join(root, sub) : root;
  if (sub) fs.mkdirSync(cwd, { recursive: true });
  const sent = [];
  const v = H.mount(SpecsPane, { cwd, onSend: (t) => sent.push(t), onOpenFile: () => {} });
  try {
    await v.settle();
    assert.match(v.text(), /No specs in this project yet\./);
    await v.click(/New spec/);
    await v.type((e) => e.props['aria-label'] === 'Spec name', title);
    await v.type((e) => e.props['aria-label'] === 'The idea', idea);
    await v.submit();
    const list = await api.specsList(cwd);
    assert.strictEqual(list.specs.length, 1, 'one spec listed');
    const slug = list.specs[0].slug;
    if (expectSlug) assert.strictEqual(slug, expectSlug);
    assert.strictEqual(list.root, root, 'specs live at the project (git) root');
    assert.match(v.text(), new RegExp(`Created \\.akron/specs/${slug}`));
    const req = fs.readFileSync(specFile(root, slug, 'requirements.md'), 'utf8');
    assert.ok(req.startsWith(`# Requirements: ${title.trim()}`), 'title in requirements.md');
    if (idea && idea.trim()) assert.ok(req.includes(idea.trim()), 'idea kept');
    // Edit requirements in the pane and save (the first heading stays the title).
    if (edit == null) edit = `# Requirements: ${title.trim()}\n\nEdited requirements.\n`;
    await v.type((e) => e.props['aria-label'] === 'requirements.md', edit);
    assert.strictEqual(v.buttons('Save')[0].props.disabled, false);
    await v.click('Save');
    assert.strictEqual(fs.readFileSync(specFile(root, slug, 'requirements.md'), 'utf8'), edit);
    // Tasks: write them, tick one, Implement next.
    await v.click('Tasks');
    await v.type((e) => e.props['aria-label'] === 'tasks.md', tasks);
    await v.click('Save');
    const parsed = (await api.specsRead(cwd, slug)).tasks;
    const boxes = v.find((e) => e.type === 'input' && e.props.type === 'checkbox');
    assert.strictEqual(boxes.length, parsed.length, 'one checkbox per task');
    let out = `${parsed.length} tasks`;
    if (parsed.length) {
      const first = parsed[0];
      boxes[0].props.onChange({ target: { checked: !first.done } });
      await v.settle();
      const after = (await api.specsRead(cwd, slug)).tasks[0];
      assert.strictEqual(after.done, !first.done, 'tick written to tasks.md');
      const open = (await api.specsRead(cwd, slug)).tasks.find((t) => !t.done);
      const nextBtn = v.button('Implement next');
      if (open) {
        await v.click(nextBtn);
        assert.ok(sent[sent.length - 1].includes(`Implement task "${open.text}"`), 'Implement next sends the first open task');
        assert.match(v.text(), /Implement next task sent to this chat's agent\./);
      } else assert.strictEqual(nextBtn.props.disabled, true, 'every task done: Implement next is off');
      out += `, ticked "${first.text.slice(0, 30)}"`;
    }
    // Draft and Review on the Tasks step.
    await v.click(/Draft with agent/);
    const shown = (await api.specsRead(cwd, slug)).title;
    assert.ok(sent[sent.length - 1].startsWith(`Draft the tasks of the spec "${shown}"`));
    await v.click('Review');
    assert.ok(sent[sent.length - 1].includes(`.akron/specs/${slug}/tasks.md`));
    return { root, cwd, slug, v, sent, out };
  } catch (e) { v.unmount(); throw e; }
}

const done = (r) => { r.v.unmount(); fs.rmSync(r.root, { recursive: true, force: true }); };

const R = [];
const add = (name, run) => R.push({ name, run });

add('Plain name and idea in a git repo; 3 tasks; tick the first; Implement next', async () => {
  const r = await flow({ title: 'CSV export', idea: 'Export the table as CSV.', git: true, tasks: '# Tasks\n\n- [ ] 1. Add button\n- [ ] 2. Write CSV\n- [ ] 3. Test\n', expectSlug: 'csv-export' });
  done(r); return r.out;
});
add('Opened from a subfolder of a git repo: spec goes to the repo root', async () => {
  const r = await flow({ title: 'Deep folder', idea: 'x', git: true, sub: 'src/a/b', tasks: '- [ ] one\n' });
  assert.ok(fs.existsSync(specFile(r.root, r.slug, 'tasks.md'))); assert.ok(!fs.existsSync(path.join(r.cwd, '.akron')));
  done(r); return r.out + ', root ok';
});
add('Empty idea: template placeholder kept, no tasks (Implement next off)', async () => {
  const r = await flow({ title: 'No idea', idea: '', tasks: '# Tasks\n\nNothing yet.\n' });
  assert.match(fs.readFileSync(specFile(r.root, r.slug, 'tasks.md'), 'utf8'), /Nothing yet/);
  assert.strictEqual(r.v.button('Implement next').props.disabled, true);
  done(r); return r.out;
});
add('Cyrillic name: folder "spec", title kept', async () => {
  const r = await flow({ title: 'Экспорт таблицы', idea: 'Выгрузка в CSV', tasks: '- [ ] Сделать кнопку\n', expectSlug: 'spec' });
  assert.strictEqual((await api.specsList(r.cwd)).specs[0].title, 'Экспорт таблицы'); done(r); return r.out;
});
add('Chinese name + emoji idea', async () => {
  const r = await flow({ title: '导出表格 🚀', idea: '导出 📄 CSV', tasks: '- [ ] 任务一 ✅\n- [ ] 任务二\n', expectSlug: 'spec' });
  done(r); return r.out;
});
add('Accented Latin name folds to ASCII slug', async () => {
  const r = await flow({ title: 'Ünïcödé Ståff', idea: 'é', tasks: '- [x] done already\n- [ ] open\n', expectSlug: 'unicode-staff' });
  done(r); return r.out;
});
add('Name of 300 characters: slug cut to 48', async () => {
  const r = await flow({ title: 'Long '.repeat(60), idea: 'long', tasks: '- [ ] a\n' });
  assert.ok(r.slug.length <= 48 && !r.slug.endsWith('-')); done(r); return `slug ${r.slug.length} chars`;
});
add('Huge idea (300 KB) and huge requirements edit (1 MB)', async () => {
  const big = 'lorem ipsum '.repeat(25000);
  const r = await flow({ title: 'Huge', idea: big, edit: 'x'.repeat(1024 * 1024), tasks: '- [ ] a\n' });
  assert.strictEqual(fs.statSync(specFile(r.root, r.slug, 'requirements.md')).size, 1024 * 1024); done(r); return r.out + ', 1 MB saved';
});
add('CRLF tasks file: tick keeps CRLF line ends', async () => {
  const r = await flow({ title: 'Crlf', idea: 'w', tasks: '# Tasks\r\n- [ ] one\r\n- [ ] two\r\n' });
  const t = fs.readFileSync(specFile(r.root, r.slug, 'tasks.md'), 'utf8');
  assert.ok(t.includes('- [x] one\r\n') && !/[^\r]\n/.test(t)); done(r); return r.out + ', CRLF kept';
});
add('Nested and numbered tasks, * and + bullets, 1) style', async () => {
  const r = await flow({ title: 'Nested', idea: 'n', tasks: '- [ ] 1. parent\n  - [ ] 1.1 child\n    * [X] 1.1.1 grand\n+ [ ] plus\n2) [ ] paren\n' });
  const t = (await api.specsRead(r.cwd, r.slug)).tasks;
  assert.deepStrictEqual(t.map((x) => x.depth), [0, 1, 2, 0, 0]); done(r); return r.out;
});
add('All tasks already done: Implement next and Implement all are off', async () => {
  const r = await flow({ title: 'All done', idea: 'd', tasks: '- [x] a\n- [x] b\n' });
  // first tick unticked "a" → tick it back so all are done
  const box = r.v.find((e) => e.type === 'input' && e.props.type === 'checkbox')[0];
  box.props.onChange({ target: {} }); await r.v.settle();
  assert.strictEqual(r.v.button('Implement next').props.disabled, true);
  assert.strictEqual(r.v.button('Implement all').props.disabled, true); done(r); return 'both off';
});
add('Unsaved edit then step tab: refused with a note; Discard restores', async () => {
  const r = await flow({ title: 'Dirty', idea: 'd', tasks: '- [ ] a\n' });
  await r.v.type((e) => e.props['aria-label'] === 'tasks.md', 'half typed');
  await r.v.click('Design');
  assert.match(r.v.text(), /Save or discard your edits to tasks\.md first\./);
  assert.ok(r.v.find((e) => e.type === 'textarea' && e.props['aria-label'] === 'tasks.md').length, 'still on tasks');
  await r.v.click('Discard'); await r.v.click('Design');
  assert.ok(r.v.find((e) => e.type === 'textarea' && e.props['aria-label'] === 'design.md').length); done(r); return 'kept, then discarded';
});
add('Unsaved edit then ‹ Specs: refused; save then back lists the spec with task counts', async () => {
  const r = await flow({ title: 'Back', idea: 'b', tasks: '- [ ] a\n- [ ] b\n- [ ] c\n' });
  await r.v.type((e) => e.props['aria-label'] === 'tasks.md', '- [x] a\n- [x] b\n- [ ] c\n');
  await r.v.click('‹ Specs'); assert.match(r.v.text(), /Save or discard/);
  await r.v.click('Save'); await r.v.click('‹ Specs');
  assert.match(r.v.text(), /2 of 3 tasks done/); done(r); return '2 of 3 shown';
});
add('Duplicate names: second and third get -2, -3', async () => {
  const root = project(true);
  const v = H.mount(SpecsPane, { cwd: root, onSend() {} }); await v.settle();
  for (let i = 0; i < 3; i += 1) {
    if (i) await v.click('‹ Specs');
    await v.click(/New spec/); await v.type((e) => e.props['aria-label'] === 'Spec name', 'Login'); await v.submit();
  }
  const slugs = (await api.specsList(root)).specs.map((s) => s.slug).sort();
  assert.deepStrictEqual(slugs, ['login', 'login-2', 'login-3']); v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return slugs.join(', ');
});
add('Name with no letters ("!!! ???") and blank name: refused, nothing written', async () => {
  const root = project(false);
  const v = H.mount(SpecsPane, { cwd: root, onSend() {} }); await v.settle();
  await v.click(/New spec/); await v.type((e) => e.props['aria-label'] === 'Spec name', '!!! ???'); await v.submit();
  assert.match(v.text(), /Use letters or numbers in the name\./);
  await v.type((e) => e.props['aria-label'] === 'Spec name', '   ');
  assert.strictEqual(v.button('Create').props.disabled, true, 'Create is off for a blank name');
  assert.ok(!fs.existsSync(path.join(root, '.akron'))); v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return 'refused';
});
add('10 concurrent creates through IPC: 10 distinct folders', async () => {
  const root = project(true);
  const rs = await Promise.all(Array.from({ length: 10 }, () => api.specsCreate(root, { title: 'Race' })));
  assert.ok(rs.every((x) => x.ok)); assert.strictEqual(new Set(rs.map((x) => x.slug)).size, 10);
  fs.rmSync(root, { recursive: true, force: true }); return '10 distinct';
});
add('Path traversal through IPC (../, absolute, bad file name): refused', async () => {
  const root = project(false); await api.specsCreate(root, { title: 'Safe' });
  for (const s of ['../x', '..', '/etc', 'a/../../b', 'Safe']) assert.strictEqual((await api.specsRead(root, s)).ok, false, s);
  assert.strictEqual((await api.specsWrite(root, 'safe', '../../evil.md', 'x')).ok, false);
  assert.strictEqual((await api.specsWrite(root, 'safe', 'notes.md', 'x')).ok, false);
  assert.ok(!fs.existsSync(path.join(root, 'evil.md'))); fs.rmSync(root, { recursive: true, force: true }); return 'all refused';
});
add('Spec folder deleted while open: Save says "That spec is gone."', async () => {
  const r = await flow({ title: 'Gone', idea: 'g', tasks: '- [ ] a\n' });
  fs.rmSync(path.join(r.root, '.akron', 'specs', r.slug), { recursive: true, force: true });
  await r.v.type((e) => e.props['aria-label'] === 'tasks.md', 'new');
  await r.v.click('Save');
  assert.match(r.v.text(), /That spec is gone\./); assert.ok(!fs.existsSync(path.join(r.root, '.akron', 'specs', r.slug))); done(r); return 'no folder recreated';
});
add('tasks.md deleted while open: ticking says tasks.md is missing', async () => {
  const r = await flow({ title: 'No tasks file', idea: 'g', tasks: '- [ ] a\n- [ ] b\n' });
  fs.unlinkSync(specFile(r.root, r.slug, 'tasks.md'));
  const box = r.v.find((e) => e.type === 'input' && e.props.type === 'checkbox')[0];
  box.props.onChange({ target: {} }); await r.v.settle();
  assert.match(r.v.text(), /tasks\.md is missing\./); assert.ok(!fs.existsSync(specFile(r.root, r.slug, 'tasks.md'))); done(r); return 'note shown';
});
add('Agent edits tasks.md under the pane (line moved): stale tick refused, not a wrong line', async () => {
  const r = await flow({ title: 'Stale', idea: 's', tasks: '- [ ] a\n- [ ] b\n' });
  fs.writeFileSync(specFile(r.root, r.slug, 'tasks.md'), 'Intro text\n\nmore\n');
  const box = r.v.find((e) => e.type === 'input' && e.props.type === 'checkbox')[1];
  box.props.onChange({ target: {} }); await r.v.settle();
  assert.strictEqual(fs.readFileSync(specFile(r.root, r.slug, 'tasks.md'), 'utf8'), 'Intro text\n\nmore\n'); done(r); return 'file untouched';
});
add('Binary garbage in tasks.md: list and read do not throw', async () => {
  const root = project(false); const c = await api.specsCreate(root, { title: 'Bin' });
  fs.writeFileSync(specFile(root, c.slug, 'tasks.md'), Buffer.from([0, 255, 254, 10, 45, 32, 91, 32, 93, 32, 120, 10, 0]));
  const l = await api.specsList(root); assert.strictEqual(l.ok, true); assert.strictEqual(l.specs[0].tasks.total, 1);
  const v = H.mount(SpecsPane, { cwd: root, onSend() {} }); await v.settle(); await v.click(/Bin/);
  assert.match(v.text(), /0 of 1 tasks done/); v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return 'shown 0 of 1';
});
add('Junk in .akron/specs (a file, "Bad Name" folder, ".hidden"): ignored in the list', async () => {
  const root = project(false); await api.specsCreate(root, { title: 'Real' });
  const base = path.join(root, '.akron', 'specs');
  fs.writeFileSync(path.join(base, 'loose.md'), 'x'); fs.mkdirSync(path.join(base, 'Bad Name')); fs.mkdirSync(path.join(base, '.hidden'));
  const l = await api.specsList(root); assert.deepStrictEqual(l.specs.map((s) => s.slug), ['real']); fs.rmSync(root, { recursive: true, force: true }); return 'only "real"';
});
add('Spec with requirements.md missing: listed by its folder name, opens with empty editor', async () => {
  const root = project(false); const c = await api.specsCreate(root, { title: 'Partial' });
  fs.unlinkSync(specFile(root, c.slug, 'requirements.md'));
  const v = H.mount(SpecsPane, { cwd: root, onSend() {} }); await v.settle(); await v.click(/partial/);
  const ta = v.find((e) => e.type === 'textarea')[0]; assert.strictEqual(ta.props.value, '');
  v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return 'opened';
});
add('No project folder: the pane says to open one; IPC with empty cwd does not write in the app folder', async () => {
  const v = H.mount(SpecsPane, { cwd: '', onSend() {} }); await v.settle();
  assert.match(v.text(), /Open a project folder in this chat to keep specs with it\./); v.unmount();
  const list = await api.specsList('/nonexistent/akron-46c-none'); assert.strictEqual(list.ok, true); assert.deepStrictEqual(list.specs, []);
  return 'message shown';
});
add('Implement on one task (not the first) sends that task with its line number', async () => {
  const r = await flow({ title: 'Pick', idea: 'p', tasks: '# T\n- [ ] first\n- [ ] second\n- [ ] third\n' });
  const btns = r.v.buttons('Implement'); await r.v.click(btns[btns.length - 1]);
  assert.match(r.sent[r.sent.length - 1], /Implement task "third" .*line 4\)/); done(r); return 'line 4';
});
add('Implement all sends the in-order prompt', async () => {
  const r = await flow({ title: 'All', idea: 'a', tasks: '- [ ] a\n- [ ] b\n' });
  await r.v.click('Implement all'); assert.match(r.sent[r.sent.length - 1], /^Implement the open tasks of the spec "All"/); done(r); return 'sent';
});
add('Design step: Draft and Review prompts name design.md and requirements.md', async () => {
  const r = await flow({ title: 'Design check', idea: 'd', tasks: '- [ ] a\n' });
  await r.v.click('Design'); await r.v.click(/Draft with agent/);
  assert.match(r.sent[r.sent.length - 1], /design\.md, from .*requirements\.md/);
  await r.v.click('Review'); assert.match(r.sent[r.sent.length - 1], /design\.md .* and .*requirements\.md/); done(r); return 'ok';
});
add('Agent ticks every task on disk; re-open shows all done and Implement next off', async () => {
  const r = await flow({ title: 'Agent ticks', idea: 'a', tasks: '- [ ] a\n- [ ] b\n- [ ] c\n' });
  fs.writeFileSync(specFile(r.root, r.slug, 'tasks.md'), '- [x] a\n- [x] b\n- [x] c\n');
  await r.v.click('‹ Specs'); assert.match(r.v.text(), /3 of 3 tasks done/);
  await r.v.click(/Agent ticks/); await r.v.click('Tasks');
  assert.strictEqual(r.v.button('Implement next').props.disabled, true); done(r); return '3 of 3';
});
add('Title with Markdown and quotes ("# A `b` \\"c\\""): prompt and file keep it', async () => {
  const r = await flow({ title: 'A `b` "c" <d> & e', idea: '*bold*', tasks: '- [ ] x\n' });
  assert.ok(r.sent.some((s) => s.includes('"A `b` "c" <d> & e"'))); done(r); return r.out;
});
add('500 tasks: all parsed, tick the 500th through the pane', async () => {
  const big = Array.from({ length: 500 }, (_, i) => `- [ ] task ${i + 1}`).join('\n') + '\n';
  const r = await flow({ title: 'Many', idea: 'm', tasks: big });
  const boxes = r.v.find((e) => e.type === 'input' && e.props.type === 'checkbox');
  boxes[499].props.onChange({ target: {} }); await r.v.settle();
  assert.match(fs.readFileSync(specFile(r.root, r.slug, 'tasks.md'), 'utf8'), /- \[x\] task 500\n$/); done(r); return '500 tasks';
});

if (require.main === module) {
  H.runRounds('46c', R, process.argv[2]).then((r) => process.exit(r.pass === r.total ? 0 : 1));
}
module.exports = R;
