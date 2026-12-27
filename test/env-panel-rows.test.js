'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The panel beside the chat: further folders of a project, instructions and memory, what runs in the background with a way
// to stop it, and whether the phone may say yes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const extra = require('../electron/extra-folders');

const tmp = (n) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-${n}-`)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('further folders: kept for this project alone, never the project itself, a folder in it, or the whole disk', () => {
  const [a, b, c] = [tmp('proj'), tmp('docs'), tmp('other')];
  fs.mkdirSync(path.join(a, 'src'));
  assert.deepEqual(extra.list(a), []);
  assert.equal(extra.add(a, b).ok, true); assert.equal(extra.add(a, b).folders.length, 1, 'the same folder stands there once');
  assert.deepEqual([extra.list(a), extra.list(c), extra.list('')], [[{ path: b, there: true }], [], []]);
  for (const no of [a, path.join(a, 'src'), path.parse(a).root, path.join(b, 'not-there')]) assert.equal(extra.add(a, no).ok, false, no);
  assert.equal(extra.add('', b).ok, false);
  assert.match(extra.line(a), new RegExp(`^Further folders of this project.*: ${b.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`)); assert.equal(extra.line(c), '');
  assert.deepEqual(extra.args(a), ['--add-dir', b]);
  fs.rmdirSync(b);
  assert.deepEqual([extra.list(a)[0].there, extra.dirs(a), extra.args(a)], [false, [], []], 'a folder that is gone is shown, and not handed to anybody');
  assert.deepEqual(extra.remove(a, b).folders, []);
  assert.equal(fs.readdirSync(a).join(), 'src', 'nothing is written into the project');
});

test('further folders count where the project folder counts, and the agent cannot write the list itself', () => {
  const [a, b] = [tmp('proj'), tmp('docs')]; extra.add(a, b);
  assert.ok(require('../electron/permissions').loadPermissions(a).additionalDirectories.includes(b));
  assert.ok(!require('../electron/permissions').loadPermissions(b).additionalDirectories.includes(b));
  const list = path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'extra-folders.json');
  assert.ok(fs.existsSync(list));
  assert.equal(require('../electron/sandbox').isWriteAllowed(list).allowed, false);
});

test('the AI is told of them, a helper too', () => {
  const { workerMessages } = require('../electron/llm');
  const sys = 'You are Akron.\n\n<project_workspace>\nYour project working directory is: /p\nFurther folders of this project, to read and to change like the project folder: /q\n</project_workspace>';
  if (typeof workerMessages !== 'function') return assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'llm.js'), 'utf8'), /Further folders of this project/);
  assert.match(workerMessages([{ role: 'system', content: sys }], '/p')[0].content, /Working folder: \/p\nFurther folders of this project[^\n]*: \/q/);
});

test('background jobs: a chat sees and stops its own ones only', async () => {
  const bg = require('../electron/bg'); bg.reset();
  const start = (convId, name) => { const j = bg._create('shell', { command: name, ownerConvId: convId, ownerRunId: '' }); j.stopped = 0; j.stop = () => { j.stopped += 1; }; j.output = 'secret output'; return j; };
  const [a1, a2, b1] = [start('a', 'npm run dev'), start('a', 'tail -f log'), start('b', 'python serve.py')];
  const seen = bg.listJobs({ convId: 'a' });
  assert.deepEqual(seen.map((j) => [j.id, j.label, j.status]), [[a1.id, 'npm run dev', 'running'], [a2.id, 'tail -f log', 'running']]);
  assert.ok(!JSON.stringify(seen).includes('secret output')); assert.deepEqual(bg.listJobs({}), [], 'without a chat nothing');
  assert.equal(bg.listJobs().length, 3, 'as before for the others who ask');
  assert.equal(bg.stopJob(b1.id, { convId: 'a' }), false); assert.equal(b1.stopped, 0);
  assert.equal(bg.stopJob(a1.id, { convId: 'a' }), true); assert.deepEqual([a1.stopped, a1.status], [1, 'stopped']);
  assert.deepEqual(bg.stopOwnedBy('a'), [a2.id]); assert.deepEqual([a2.status, b1.status], ['stopped', 'running']);
  bg.reset();
});

test('the phone: switched off it can say no and not yes; it stays so after a restart', async () => {
  const pl = require('../electron/phone-link'); const s = pl.newPairing(false); const room = await pl.deriveRoom(s.secret);
  const out = []; const h = {}; const answers = [];
  const make = () => pl.createPhoneLink({
    wsFactory: () => ({ readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (!String(m).startsWith('{"t"')) out.push(m); }, close() {} }),
    permGate: { answer: (id, a) => { answers.push([id, a.allow]); return { ok: true }; }, listPending: () => [{ id: 'p1', kind: 'permission', convId: 'c', tool: 'Bash', summary: 'npm test' }] },
  });
  const link = make(); link.start(); for (let i = 0; i < 100 && !h.open; i += 1) await wait(10); h.open(); h.message('{"t":"peer","phones":1}');
  let n = 100; const call = async (m) => { const id = ++n; h.message(await pl.seal(room.key, { id, ...m })); for (let i = 0; i < 200; i += 1) { const got = (await Promise.all(out.map((f) => pl.open(room.key, f)))).find((x) => x && x.re === id); if (got) return got; await wait(10); } throw new Error('no reply'); };
  await call({ op: 'pending', convId: 'c' });
  assert.equal(link.status().approve, true, 'on unless switched off'); assert.equal((await call({ op: 'permission', permId: 'p1', allow: true })).ok, true);
  link.setApprove(false); const no = await call({ op: 'permission', permId: 'p1', allow: true });
  assert.equal(no.ok, false); assert.match(no.error, /switched off on the computer/);
  assert.equal((await call({ op: 'permission', permId: 'p1', allow: false })).ok, true);
  assert.deepEqual(answers, [['p1', true], ['p1', false]]);
  link.stop(); assert.equal(make().status().approve, false); link.setApprove(true); assert.equal(make().status().approve, true);
});

test('the list of background work: what really runs wins over what the answer said', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'EnvPanelRows.jsx'), 'utf8');
  const from = src.indexOf('export function mergeTasks'); const fn = src.slice(from, src.indexOf('\n}\n', from) + 2).replace('export ', '');
  const mergeTasks = new Function(`${fn}; return mergeTasks;`)();
  const told = [{ id: 't1', label: 'npm run dev', state: 'done', answer: 'Started in the background: shell_1' }, { id: 't2', label: 'look around', state: 'done', answer: 'all fine' }];
  const got = mergeTasks(told, [{ id: 'shell_1', kind: 'shell', label: 'npm run dev', status: 'running', elapsedSeconds: 4 }]);
  assert.deepEqual(got.map((t) => [t.id, t.state, Boolean(t.stop)]), [['t2', 'done', false], ['shell_1', 'running', true]]);
  assert.ok(got.every((t) => !('answer' in t)));
});
