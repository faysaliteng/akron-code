'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46e: the Memory page — project memory files (electron/project-memory.js), background
// Auto-Curate with merge and prune (memory-curator.runAutoCurate), per-note delete. Temp files only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pm = require('../electron/project-memory');
const mc = require('../electron/memory-curator');

const ROOT = path.join(__dirname, '..');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mem-')));

test('project memory lists the five files, writes only those, deletes one note line', () => {
  const dir = tmp();
  try {
    let l = pm.list(dir);
    assert.deepEqual(l.files.map((f) => [f.key, f.rel, f.exists]), [
      ['preferences', '.akron/context/preferences.md', false], ['notes', '.akron/context/notes.md', false],
      ['memory', '.akron/MEMORY.md', false], ['agents', 'AGENTS.md', false], ['claude', 'CLAUDE.md', false],
    ]);
    assert.equal(pm.write(dir, 'memory', '# Project Memory\n\n- [general] Uses pnpm\n- [style] Tabs, not spaces\n- [ ] a task, not a note\n').ok, true);
    l = pm.list(dir);
    const mem = l.files.find((f) => f.key === 'memory');
    assert.equal(mem.exists, true);
    assert.deepEqual(mem.bullets, [{ line: 2, text: '[general] Uses pnpm' }, { line: 3, text: '[style] Tabs, not spaces' }]);
    assert.equal(pm.removeLine(dir, 'memory', 2, 'something else').ok, false, 'refuses when the line changed');
    assert.equal(pm.removeLine(dir, 'memory', 0, '# Project Memory').ok, false, 'a heading is not a note');
    assert.equal(pm.removeLine(dir, 'memory', 2, '[general] Uses pnpm').ok, true);
    assert.equal(fs.readFileSync(path.join(dir, '.akron', 'MEMORY.md'), 'utf8'), '# Project Memory\n\n- [style] Tabs, not spaces\n- [ ] a task, not a note\n');
    assert.throws(() => pm.write(dir, '../../etc/passwd', 'x'), /Not a project memory file/);
    assert.throws(() => pm.list(''), /Open a project folder/);
    assert.equal(pm.write(dir, 'agents', 'x'.repeat(300 * 1024)).ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Auto-Curate runs only when on and due, reads only new user messages, prunes old replaced notes', async () => {
  const dir = tmp();
  const store = path.join(dir, 'curated.json');
  try {
    const now = Date.parse('2026-12-05T12:00:00Z');
    const day = 24 * 3600 * 1000;
    const convs = {
      a: { id: 'a', messages: [{ id: 'm1', role: 'user', content: 'I always use pnpm for installs please', ts: now - 2 * day }, { id: 'm2', role: 'assistant', content: 'I always use npm', ts: now - 2 * day }] },
      b: { id: 'b', messages: [{ id: 'm3', role: 'user', content: 'old message from long ago', ts: now - 30 * day }] },
    };
    const rows = [{ id: 'a', updated_at: now - 2 * day }, { id: 'b', updated_at: now - 30 * day }, { id: 'c', updated_at: now, archived: 1 }];
    const asked = [];
    const io = { listConvs: async () => rows, getConv: async (id) => { asked.push(id); return convs[id]; } };
    const chatFn = async ({ messages }) => {
      assert.match(messages[0].content, /I always use pnpm/);
      assert.doesNotMatch(messages[0].content, /I always use npm|old message/, 'only new user messages are read');
      return { content: JSON.stringify({ facts: [{ area: 'preferences', content: 'Uses pnpm for installs', quote: 'I always use pnpm for installs', convId: 'a', sourceMsgId: 'm1' }] }) };
    };
    assert.deepEqual(await mc.runAutoCurate({ ...io, chatFn, now, storePath: store }), { ok: true, skipped: 'off' });
    mc.setAutoCurate(true, store);
    const st0 = mc.loadState(store);
    st0.entries.push({ id: 'old1', area: 'lessons', content: 'gone', archived: true, updatedAt: now - 100 * day }, { id: 'old2', area: 'lessons', content: 'recent', archived: true, updatedAt: now - 10 * day });
    fs.writeFileSync(store, JSON.stringify(st0));
    const r = await mc.runAutoCurate({ ...io, chatFn, now, storePath: store });
    assert.equal(r.added, 1);
    assert.equal(r.chats, 1);
    assert.deepEqual(asked, ['a'], 'archived chats and chats older than the window are skipped');
    assert.equal(r.pruned, 1);
    const st = mc.loadState(store);
    assert.deepEqual(st.entries.map((e) => e.id).filter((id) => id.startsWith('old')), ['old2']);
    assert.equal(st.lastAutoAt, now);
    assert.deepEqual({ ...st.lastAuto, at: undefined }, { at: undefined, chats: 1, added: 1, archived: 0, rejected: 0, pruned: 1, error: '' });
    assert.equal((await mc.runAutoCurate({ ...io, chatFn, now: now + 3600 * 1000, storePath: store })).skipped, 'not due');
    assert.equal(mc.autoCurateStatus(store, now).nextAt, now + mc.AUTO_EVERY_MS);
    const later = await mc.runAutoCurate({ ...io, chatFn: async () => { throw new Error('should not be asked'); }, now: now + 7 * 3600 * 1000, storePath: store });
    assert.equal(later.chats, 0, 'nothing new since the last run: no model call');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('wired: IPC, preload, the background timer and the Memory page', () => {
  const read = (...q) => fs.readFileSync(path.join(ROOT, ...q), 'utf8');
  const ipc = read('electron', 'ipc', 'ipc-features.js');
  for (const ch of ['deleteMemoryEntry', 'projectMemoryList', 'projectMemoryWrite', 'projectMemoryRemoveLine', 'autoCurateStatus', 'autoCurateNow']) {
    assert.match(ipc, new RegExp(`'autobot:${ch}'`), ch);
    assert.match(read('electron', 'preload.js'), new RegExp(`${ch}: \\(`), ch);
  }
  assert.match(ipc, /setInterval\(\(\) => \{ autoCurateTick\(\)\.catch/);
  const view = read('src', 'features', 'WorkspacePanels.jsx');
  assert.match(view, /<ProjectMemorySection cwd=\{cwd\} \/>/);
  assert.match(view, /deleteMemoryEntry\(\{ index: i, ts: e\.ts, content: e\.content \}\)/);
  assert.match(view, /data-testid="auto-curate-status"/);
  assert.match(read('src', 'App.jsx'), /<MemoryView [^\n]*cwd=\{activeCwd\} onMemoryChanged=\{refreshMemory\}/);
  assert.match(read('src', 'features', 'ProjectMemorySection.jsx'), /api\.projectMemoryRemoveLine\(cwd, f\.key, b\.line, b\.text\)/);
});

// Hand test 5 Dec (1.7.51 demo): Settings → Memory & Notebooks is where the page is reached, and it
// got no project folder ("Open a chat with a project folder…" in a project chat), no refresh after a
// per-note Delete, and the list read at app start (a note an agent saved with memory_add was missing).
test('the Memory page in Settings has the chat\'s folder, re-reads memory on open and after a delete', () => {
  const read = (...q) => fs.readFileSync(path.join(ROOT, ...q), 'utf8');
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /<MemoryView [^\n]*cwd=\{cwd \|\| ''\} onMemoryChanged=\{refreshMemory\}/);
  assert.match(body, /memory = \[\], addMemory, clearMemory, refreshMemory,/);
  assert.match(read('src', 'App.jsx'), /<SettingsModal[\s\S]*?refreshMemory=\{refreshMemory\}[\s\S]*?cwd=\{activeCwd\}/);
  assert.match(read('src', 'features', 'WorkspacePanels.jsx'), /React\.useEffect\(\(\) => \{ if \(onMemoryChanged\) onMemoryChanged\(\); \}, \[\]\);/);
});

// Item 46e code review (5 Dec, 1.7.52): "Clear Manual" on the Memory page called the full clear, so one
// click with no question also wiped every note an agent had remembered with memory_add.
test('"Clear Manual" keeps notes the agent remembered and asks first; /reset still clears all', () => {
  const store = require('../electron/store');
  const read = (...q) => fs.readFileSync(path.join(ROOT, ...q), 'utf8');
  assert.ok(String(process.env.AUTOBOT_HOME || '').length > 0, 'sealed data folder');
  store.clearMemory();
  store.addMemory('typed by hand');
  const fp = path.join(process.env.AUTOBOT_HOME, 'memory.json');
  const m = JSON.parse(fs.readFileSync(fp, 'utf8'));
  m.entries.push({ content: 'remembered by the agent', category: 'build-test', scope: 'user', ts: Date.now() });
  fs.writeFileSync(fp, JSON.stringify(m));
  const r = store.clearMemory({ manualOnly: true });
  assert.equal(r.removed, 1);
  assert.deepEqual(store.getMemory().entries.map((e) => e.content), ['remembered by the agent']);
  store.clearMemory();
  assert.deepEqual(store.getMemory().entries, [], 'the full clear (/reset) still empties it');
  const view = read('src', 'features', 'WorkspacePanels.jsx');
  assert.match(view, /onClick=\{clearManual\}>Clear Manual</);
  assert.match(view, /window\.confirm\('Delete every hand-added note\? Notes the agent remembered stay\.'\)/);
  assert.match(view, /clearMemory\(\{ manualOnly: true \}\)/);
  assert.match(read('electron', 'ipc', 'ipc-features.js'), /'autobot:clearMemory', \(e, opts\) => store\.clearMemory\(opts && opts\.manualOnly/);
  assert.match(read('electron', 'preload.js'), /clearMemory: \(opts\) => ipcRenderer\.invoke\('autobot:clearMemory', opts\)/);
});
