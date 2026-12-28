'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// How long somebody with a lot of data waits (scripts/perf/scenes.js): the made-up data, the judging, and that what the
// page scripts look for is still what the interface is made of. The app itself is started on GitHub's machines only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { BIG, SCENES, run } = require('../electron/perf-scenes');
const { chats, project, fill } = require('../scripts/perf/big-user');
const { GOALS, judge, table, main } = require('../scripts/perf/scenes');

test('the made-up chats: 2,000 messages in one, the rare word in one other, the last lines at the end', () => {
  const all = chats(); const long = all.find((c) => c.title === BIG.long.title);
  assert.equal(long.messages.length, 2000); assert.ok(long.messages[1999].content.endsWith(BIG.long.last)); assert.equal(all.length, 402);
  assert.equal(new Set(all.map((c) => c.id)).size, 402); assert.equal(all.filter((c) => c.title === BIG.rare.title).length, 1);
  const rare = all.filter((c) => c.messages.some((m) => m.content.includes(BIG.rare.word))); assert.deepEqual(rare.map((c) => c.title), [BIG.rare.title]);
});

test('home, project and page storage are written, and the app\'s own code reads them', async () => {
  const at = path.join(process.env.HOME, 'big'); const home = path.join(at, 'home'); fs.mkdirSync(path.join(home, '.autobot'), { recursive: true });
  const dir = path.join(at, 'project'); assert.equal(project(dir, 250), 250);
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile());
  assert.equal(files.length, 250); assert.ok(files.includes(BIG.project.open)); assert.equal(files.filter((f) => f.endsWith(BIG.project.deep)).length, 1); assert.ok(fs.existsSync(path.join(dir, BIG.project.top)));
  fill({ home, dataDir: path.join(home, '.autobot'), userData: path.join(at, 'userdata'), projectDir: dir, sizes: { messages: 40, others: 5 } });
  assert.ok(fs.existsSync(path.join(at, 'userdata', 'Local Storage', 'leveldb')));
  const read = require('node:child_process').execFileSync(process.execPath, ['-e', "(async () => { const db = require('./electron/session-db'); await db.initSessionDb({}); const l = await db.listConversations(); console.log((l.conversations || l.items || l).length, require('./electron/store').getSettings().uiState.activeProject); await db.closeSessionDb(); process.exit(0); })()"], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOME: home, AUTOBOT_HOME: path.join(home, '.autobot') } });
  assert.equal(read.trim().split('\n').pop(), `7 ${dir}`);
});

test('every line is judged by its middle and slowest value; what was not measured is never good', () => {
  const good = Object.fromEntries(GOALS.map(([n]) => [n, { ms: 2 }]));
  assert.ok(judge([{ scenes: good }, { scenes: good }]).every((l) => l.ok));
  const line = (name, ...runs) => judge(runs.map((r) => ({ scenes: { ...good, [name]: r } }))).find((l) => l.name === name);
  assert.equal(line('search', { ms: 299 }, { ms: 100 }, { ms: 5000 }).ok, true); assert.equal(line('search', { ms: 300 }, { ms: 301 }, { ms: 100 }).ok, false);
  assert.equal(line('editorLetters', { ms: [10, 12, 99] }).ok, true); assert.equal(line('editorLetters', { ms: [10, 12, 101] }).ok, false);
  assert.equal(line('staysAtEnd', { ms: 0 }, { ms: 0 }, { ms: 76058 }).ok, false, 'once away from its end is too often');
  const lost = line('project', { ms: 5 }, { error: 'no IDE button' }); assert.equal(lost.ok, false); assert.match(table([lost]), /NOT MEASURED: no IDE button/);
  assert.ok(judge([{ error: 'no answer (1)' }]).every((l) => !l.ok));
  assert.ok(judge([{ scenes: {} }]).every((l) => !l.ok && l.errors[0] === 'not measured'));
});

test('a scene that fails does not stop the others, and one without an answer ends', async () => {
  const names = Object.keys(SCENES); let n = 0;
  const r = await run(async () => { n += 1; if (n === 2) throw new Error('refused\nmore'); if (n === 3) return new Promise(() => {}); return n; }, { sleep: async () => {}, limitMs: 30 });
  assert.deepEqual(Object.keys(r), names); assert.deepEqual([r[names[0]], r[names[1]], r[names[2]], r[names[3]]], [{ ms: 1 }, { error: 'refused' }, { error: 'no answer in 30 ms' }, { ms: 4 }]);
  assert.ok([...names, 'firstWord'].every((k) => GOALS.some(([g]) => g === k)) && GOALS.length === names.length + 1);
});

test('what the page scripts look for is in the interface', () => {
  const src = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'); const all = Object.values(SCENES).join('\n');
  for (const s of Object.values(SCENES)) assert.doesNotThrow(() => new Function(`return ${s}`));
  for (const [file, inSource, inScript] of [['App.jsx', 'data-msg-id={m.id}', '.msg[data-msg-id]'], ['App.jsx', "title={`${T('sidebar.search')}${searchKeys}`}", '^Search'], ['components/chat/WorkspaceViews.jsx', 'className="searchview"', '.searchview .search-input'],
    ['components/chat/WorkspaceViews.jsx', 'className="search-hit"', '.searchview .search-hit'], ['ide/QuickOpenModal.jsx', 'className="ide-quickopen-in"', '.ide-quickopen-in'], ['ide/QuickOpenModal.jsx', "'ide-quickopen-row'", '.ide-quickopen-row']]) {
    assert.ok(src(file).includes(inSource), `${file}: ${inSource}`); assert.ok(all.includes(inScript), inScript);
  }
});

test('it refuses to run on a computer somebody sits at', async () => { await assert.rejects(main(['x'], {}), /GitHub's machines only/); });
