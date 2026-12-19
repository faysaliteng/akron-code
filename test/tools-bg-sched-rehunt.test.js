'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tools = require('../electron/tools');
const sandbox = require('../electron/sandbox');
const store = require('../electron/store');
const bg = require('../electron/bg');
const { createScheduler } = require('../electron/scheduler');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt-')));
const nbJson = () => ({ cells: [{ id: 'a', cell_type: 'code', metadata: {}, source: ['x=1'], outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 5 });
const runTool = (name, args) => (tools.TOOL_IMPLS || tools.impls || tools)[name](args);

function getImpl(name) {
  if (tools.executors && tools.executors[name]) return tools.executors[name];
  if (typeof tools[name] === 'function') return tools[name];
  if (tools.execute) return (a) => tools.execute(name, a);
  throw new Error('cannot find tool impl ' + name);
}

test('NotebookEdit insert with an unknown cell_id errors; omitted cell_id inserts at the top', async () => {
  const d = tmp();
  const fp = path.join(d, 'n.ipynb');
  fs.writeFileSync(fp, JSON.stringify(nbJson()));
  const edit = getImpl('notebook_edit');
  const r = await edit({ notebook_path: fp, cell_id: 'nope', new_source: 'y', edit_mode: 'insert' });
  assert.match(r, /^Error: cell_id nope not found in /);
  assert.equal(JSON.parse(fs.readFileSync(fp, 'utf8')).cells.length, 1);
  const r2 = await edit({ notebook_path: fp, new_source: 'top', edit_mode: 'insert' });
  assert.match(r2, /Edited notebook/);
  assert.equal(JSON.parse(fs.readFileSync(fp, 'utf8')).cells[0].source[0], 'top');
});

test('notebooks with a UTF-8 BOM read and edit, and the BOM is kept', async () => {
  const d = tmp();
  const fp = path.join(d, 'b.ipynb');
  fs.writeFileSync(fp, '﻿' + JSON.stringify(nbJson()));
  const rd = await getImpl('notebook_read')({ notebook_path: fp });
  assert.match(rd, /x=1/);
  const r = await getImpl('notebook_edit')({ notebook_path: fp, cell_id: 'a', new_source: 'x=2' });
  assert.match(r, /Edited notebook/);
  const raw = fs.readFileSync(fp, 'utf8');
  assert.equal(raw.charCodeAt(0), 0xFEFF);
  assert.equal(JSON.parse(raw.slice(1)).cells[0].source[0], 'x=2');
});

test('sandbox: a symlink inside an allowed folder pointing outside or into a denied folder is refused', () => {
  const proj = tmp(); const outside = tmp(); const denied = path.join(proj, 'private');
  fs.mkdirSync(denied);
  fs.writeFileSync(path.join(outside, 'f.txt'), 'x');
  fs.writeFileSync(path.join(denied, 'g.txt'), 'x');
  fs.symlinkSync(outside, path.join(proj, 'link-out'));
  fs.symlinkSync(denied, path.join(proj, 'link-denied'));
  const real = store.getSettings;
  store.getSettings = () => ({ sandbox: { enabled: true, filesystem: { allowRead: [proj], allowWrite: [proj], denyRead: [denied], denyWrite: [denied], allowManagedReadPathsOnly: false } } });
  try {
    assert.equal(sandbox.isReadAllowed(path.join(proj, 'ok.txt')), true);
    assert.equal(sandbox.isWriteAllowed(path.join(proj, 'sub', 'new.txt')), true);
    assert.notEqual(sandbox.isReadAllowed(path.join(proj, 'link-out', 'f.txt')), true);
    assert.notEqual(sandbox.isWriteAllowed(path.join(proj, 'link-out', 'new.txt')), true);
    assert.notEqual(sandbox.isReadAllowed(path.join(proj, 'link-denied', 'g.txt')), true);
    assert.notEqual(sandbox.isWriteAllowed(path.join(proj, 'link-denied', 'g.txt')), true);
  } finally { store.getSettings = real; }
});

test('bg: a multibyte character split across writes stays whole', async () => {
  const code = "const b=Buffer.from('é€😀');process.stdout.write(b.slice(0,1));setTimeout(()=>{process.stdout.write(b.slice(1,3));setTimeout(()=>process.stdout.write(b.slice(3)),50)},50)";
  const f = path.join(tmp(), 'w.js');
  fs.writeFileSync(f, code);
  const job = bg.startShell({ command: `${JSON.stringify(process.execPath)} ${JSON.stringify(f)}`, dangerouslyDisableSandbox: true });
  await job.done;
  assert.ok(job.output.includes('é€😀'), JSON.stringify(job.output));
  assert.ok(!job.output.includes('�'));
});

test('bg.reset() kills a background command that ignores SIGTERM', { skip: process.platform === 'win32' }, async () => {
  const f = path.join(tmp(), 't.js');
  fs.writeFileSync(f, "process.on('SIGTERM',()=>{});console.log('up '+process.pid);setInterval(()=>{},1000)");
  const job = bg.startShell({ command: `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(f)}`, dangerouslyDisableSandbox: true });
  let pid;
  for (let i = 0; i < 100 && !pid; i++) { await new Promise((r) => setTimeout(r, 50)); const m = /up (\d+)/.exec(job.output); if (m) pid = Number(m[1]); }
  assert.ok(pid, 'child started');
  bg.reset();
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});

test('scheduler: a due task disabled by an earlier run is not fired', async () => {
  const d = tmp();
  const sched = createScheduler({ dataDir: d });
  const a = sched.create({ name: 'A', prompt: 'a', cadence: 'once', at: Date.now() + 60000 }).task;
  const b = sched.create({ name: 'B', prompt: 'b', cadence: 'once', at: Date.now() + 60000 }).task;
  const files = fs.readdirSync(d).filter((f) => f.endsWith('.json'));
  const tf = files.map((f) => path.join(d, f)).find((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).tasks; } catch (_) { return false; } });
  assert.ok(tf, 'tasks file found: ' + files.join(','));
  const j = JSON.parse(fs.readFileSync(tf, 'utf8'));
  for (const t of j.tasks) t.nextRunAt = Date.now() - 5000;
  fs.writeFileSync(tf, JSON.stringify(j));
  const fired = [];
  sched.start(async ({ task }) => {
    fired.push(task.id);
    if (task.id === a.id) sched.update(b.id, { enabled: false });
    return { ok: true, output: 'done' };
  }, null);
  try { await sched.tick(); } finally { sched.stop(); }
  assert.deepEqual(fired, [a.id]);
});
