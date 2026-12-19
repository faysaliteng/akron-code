'use strict';
// Item 46e (Memory page): scripted rounds through electron/ipc/ipc-features.js (the real memory handlers
// on a fake ipcMain, the real store in the sealed AUTOBOT_HOME), electron/project-memory.js and
// src/features/ProjectMemorySection.jsx (rendered, its buttons pressed).
// Usage: node scripts/dev/scripted-rounds/rounds-46e.js [out.md-rows]
const H = require('./harness');
const fs = require('fs');
const path = require('path');

const { assert } = H;
const ipc = H.fakeIpc();
const store = require('../../../electron/store');
const noop = () => {};
const app = { on: noop, whenReady: () => new Promise(noop), getPath: () => H.tmpDir('akron-46e-ud-'), getVersion: () => '0.0.0', isPackaged: false };
const ctx = new Proxy({ ipcMain: ipc, store, app, oneLine: (e) => String((e && e.message) || e), runs: new Map(), windows: new Set() }, {
  get: (t, k) => (k in t ? t[k] : noop),
});
try { require('../../../electron/ipc/ipc-features')(ctx); } catch (e) { /* later handlers may need the real app; the memory ones are checked below */ }
for (const n of ['autobot:getMemory', 'autobot:addMemory', 'autobot:deleteMemoryEntry', 'autobot:projectMemoryList', 'autobot:projectMemoryWrite', 'autobot:projectMemoryRemoveLine']) {
  if (!ipc.handlers[n]) throw new Error('handler not registered: ' + n);
}
const api = {
  projectMemoryList: (cwd) => ipc.invoke('autobot:projectMemoryList', cwd),
  projectMemoryWrite: (cwd, k, t) => ipc.invoke('autobot:projectMemoryWrite', cwd, k, t),
  projectMemoryRemoveLine: (cwd, k, l, t) => ipc.invoke('autobot:projectMemoryRemoveLine', cwd, k, l, t),
};
global.window = { autobot: api };
const { ProjectMemorySection } = H.load('src/features/ProjectMemorySection.jsx');

const fileHead = (v, label) => v.find((e) => e.type === 'button' && e.props.className === 'pmem-file-head' && H.textOf(e).includes(label))[0];

/** Start a file from the page, type, Save; check the disk and the list. */
async function startAndSave(v, root, label, rel, text) {
  await v.click(fileHead(v, label));
  await v.click(/^(Start this file|Edit)$/);
  await v.type((e) => e.props['aria-label'] === rel, text);
  await v.click('Save');
  assert.strictEqual(fs.readFileSync(path.join(root, rel), 'utf8'), text, `${rel} on disk`);
  assert.match(v.text(), new RegExp(`${rel.replace(/\./g, '\\.')} saved\\.`));
}

const R = [];
const add = (name, run) => R.push({ name, run });

add('Empty project: 5 files "not started"; start Preferences and Remembered facts with notes; delete one note', async () => {
  const root = H.tmpDir('akron-46e-');
  const v = H.mount(ProjectMemorySection, { cwd: root }); await v.settle();
  assert.match(v.text(), /Nothing yet kept/.test(v.text()) ? /Nothing yet kept/ : /Nothing kept yet/);
  assert.strictEqual((v.text().match(/not started/g) || []).length, 5);
  await startAndSave(v, root, 'Preferences', '.akron/context/preferences.md', '- Use tabs\n- Answer in English\n');
  await startAndSave(v, root, 'Remembered facts', '.akron/MEMORY.md', '# Project Memory\n\n- API is on port 4000\n- Node 22\n');
  assert.match(v.text(), /2 of 5 files kept/);
  assert.strictEqual(fileHead(v, 'Remembered facts').props['aria-expanded'], true, 'the saved file stays open');
  await v.click('Delete note: API is on port 4000');
  assert.strictEqual(fs.readFileSync(path.join(root, '.akron/MEMORY.md'), 'utf8'), '# Project Memory\n\n- Node 22\n');
  assert.match(v.text(), /Deleted from \.akron\/MEMORY\.md\./); assert.match(v.text(), /1 note\b/);
  v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return '2 files started, 1 note deleted';
});
add('Unicode + CRLF notes in AGENTS.md; file changed under the page: delete refused, nothing lost', async () => {
  const root = H.tmpDir('akron-46e-');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Правила\r\n\r\n- Пиши по-русски 🚀\r\n* 中文注释\r\n1. third\r\n');
  const v = H.mount(ProjectMemorySection, { cwd: root }); await v.settle();
  await v.click(fileHead(v, 'AGENTS.md')); assert.match(v.text(), /3 notes/);
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Правила\r\n\r\n- changed by the agent\r\n* 中文注释\r\n1. third\r\n');
  await v.click('Delete note: Пиши по-русски 🚀');
  assert.match(v.text(), /The file changed; look again before deleting\./);
  assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /changed by the agent/);
  await v.click('Delete note: 中文注释');
  assert.strictEqual(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), '# Правила\r\n\r\n- changed by the agent\r\n1. third\r\n', 'CRLF kept');
  v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return 'stale delete refused, CRLF kept';
});
add('Huge text: 300 KB refused with a note, 200 KB saved and shown as KB; empty file shows "0 bytes"', async () => {
  const root = H.tmpDir('akron-46e-');
  const v = H.mount(ProjectMemorySection, { cwd: root }); await v.settle();
  await v.click(fileHead(v, 'Work notes')); await v.click('Start this file');
  await v.type((e) => e.props['aria-label'] === '.akron/context/notes.md', 'x'.repeat(300 * 1024));
  await v.click('Save');
  assert.match(v.text(), /That is too long for a memory file \(256 KB\)\./); assert.ok(!fs.existsSync(path.join(root, '.akron/context/notes.md')));
  await v.type((e) => e.props['aria-label'] === '.akron/context/notes.md', 'y'.repeat(200 * 1024));
  await v.click('Save'); assert.match(v.text(), /200 KB/);
  await startAndSave(v, root, 'CLAUDE.md', 'CLAUDE.md', '');
  assert.match(v.text(), /0 bytes/);
  v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return '300 KB refused, 200 KB kept';
});
add('No folder / bad folder / a file where a folder should be: clear messages, no throw', async () => {
  const v0 = H.mount(ProjectMemorySection, { cwd: '' }); await v0.settle();
  assert.match(v0.text(), /Open a chat with a project folder/); v0.unmount();
  assert.strictEqual((await api.projectMemoryList('')).ok, false);
  const root = H.tmpDir('akron-46e-');
  fs.writeFileSync(path.join(root, '.akron'), 'not a folder');
  const v = H.mount(ProjectMemorySection, { cwd: root }); await v.settle();
  await v.click(fileHead(v, 'Preferences')); await v.click('Start this file');
  await v.type((e) => e.props['aria-label'] === '.akron/context/preferences.md', '- x\n');
  await v.click('Save');
  assert.match(v.text(), /EEXIST|ENOTDIR|not a directory|file already exists/i, 'the error is shown, not swallowed');
  assert.strictEqual((await api.projectMemoryWrite(root, '../../etc', 'x')).ok, false);
  assert.strictEqual((await api.projectMemoryRemoveLine(root, 'agents', 0, 'x')).ok, false);
  v.unmount(); fs.rmSync(root, { recursive: true, force: true }); return 'errors shown';
});
add('Global memory: 20 concurrent adds, delete by index+ts, stale ts refused, list fresh', async () => {
  store.clearMemory();
  await Promise.all(Array.from({ length: 20 }, (_, i) => ipc.invoke('autobot:addMemory', `note ${i} ✓`)));
  let m = await ipc.invoke('autobot:getMemory'); assert.strictEqual(m.entries.length, 20);
  const target = m.entries[5];
  const ok = await ipc.invoke('autobot:deleteMemoryEntry', { index: 5, ts: target.ts, content: target.content });
  assert.strictEqual(ok.ok, true); assert.ok(!ok.entries.some((e) => e.content === target.content && e.ts === target.ts));
  const stale = await ipc.invoke('autobot:deleteMemoryEntry', { index: 0, ts: 1, content: 'gone' });
  assert.strictEqual(stale.ok, false); assert.match(stale.error, /changed or is gone/);
  // the index moved (an entry above it was deleted): the ts + content still finds the right one
  m = await ipc.invoke('autobot:getMemory'); const last = m.entries[m.entries.length - 1];
  await ipc.invoke('autobot:deleteMemoryEntry', { index: 0, ts: last.ts, content: last.content });
  m = await ipc.invoke('autobot:getMemory'); assert.strictEqual(m.entries.length, 18);
  assert.ok(!m.entries.some((e) => e.ts === last.ts && e.content === last.content));
  assert.ok(process.env.AUTOBOT_HOME && /akron-test/.test(process.env.AUTOBOT_HOME));
  store.clearMemory(); return '20 → 18, stale refused';
});

if (require.main === module) {
  H.runRounds('46e', R, process.argv[2]).then((r) => process.exit(r.pass === r.total ? 0 : 1));
}
module.exports = R;
