'use strict';
// A made-up person with a lot of data, for scripts/perf/scenes.js: one chat of 2,000 messages, hundreds of others, and a
// project of 50,000 files. Chats and settings are written by the app's own code; the texts are nobody's.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BIG } = require('../../electron/perf-scenes');
const { replyText } = require('./stream-mock');

const ROOT = path.join(__dirname, '..', '..');
const DAY = 86400000;
const WORDS = 'garden stone river window yellow morning letter engine paper winter corner button market silver ladder candle orange bridge pocket mirror'.split(' ');
const line = (n) => Array.from({ length: 12 }, (_, i) => WORDS[(n * 7 + i * 3 + ((n * i) % 5)) % WORDS.length]).join(' ');

/** The long chat: every fourth answer is one of the kind an AI gives (headings, list, code, table), the others are short. */
function chats({ messages = BIG.long.messages, others = 400, now = Date.now() } = {}) {
  const rich = replyText(1500).split('\n\n');
  const say = (id, n, count, last) => Array.from({ length: count }, (_, i) => {
    const user = i % 2 === 0; let content = `${i + 1}. ${line(n + i)}${user ? '?' : '.'}`;
    if (!user && i % 8 === 1) content += `\n\n${rich.slice((i >> 3) % 5, ((i >> 3) % 5) + 4).join('\n\n')}`;
    if (i === count - 1) content = `${content}\n\n${last}`;
    return { id: `${id}-${i}`, role: user ? 'user' : 'assistant', content, createdAt: now - DAY - (count - i) * 60000 };
  });
  const chat = (id, title, n, count, last, at) => ({ id, title, model: 'made-up-1', createdAt: at - 3600000, updatedAt: at, messages: say(id, n, count, last) });
  const out = [
    chat('big-long', BIG.long.title, 1, messages, BIG.long.last, now - 60000),
    chat('big-small', BIG.small.title, 2, 4, BIG.small.last, now - 120000),
    ...Array.from({ length: others }, (_, k) => chat(`big-${k}`, `${WORDS[k % WORDS.length]} ${WORDS[(k * 3 + 1) % WORDS.length]} ${k}`, k, 20, 'Done.', now - (k + 2) * DAY / 8)),
  ];
  const rare = out[out.length - 1]; rare.title = BIG.rare.title; rare.messages[7].content += ` And then ${BIG.rare.word} on toast.`; // the oldest of all
  return out;
}

/** A folder tree of `files` files, 100 in a folder. */
function project(dir, files = BIG.project.files) {
  let made = 0; const put = (f, text) => { fs.writeFileSync(f, text); made += 1; };
  fs.mkdirSync(dir, { recursive: true });
  put(path.join(dir, BIG.project.open), `${BIG.project.text}\nmodule.exports = { start };\n`);
  for (let d = 0; made < files; d++) {
    const at = path.join(dir, `part-${String(Math.floor(d / 25)).padStart(3, '0')}`, `piece-${String(d % 25).padStart(2, '0')}`); fs.mkdirSync(at, { recursive: true });
    if (made + 100 >= files) put(path.join(at, BIG.project.deep), 'module.exports = "found";\n');
    for (let i = 0; i < 100 && made < files; i++) put(path.join(at, `file-${d}-${i}.${['js', 'ts', 'css', 'md'][i % 4]}`), `// ${line(d + i)}\n`);
  }
  return made;
}

/** Fills an empty home; `projectDir` lies outside of it, so that every start can use the same one. */
function fill({ home, dataDir, userData, projectDir, sizes = {} }) {
  const file = path.join(home, 'chats.json'); fs.writeFileSync(file, JSON.stringify(chats(sizes)));
  const ui = { projects: [projectDir], activeProject: projectDir, permissions: 'ask' };
  execFileSync(process.execPath, ['-e', `(async () => {
    const db = require('./electron/session-db'); const store = require('./electron/store');
    await db.initSessionDb({}); for (const c of JSON.parse(require('fs').readFileSync(${JSON.stringify(file)}, 'utf8'))) await db.upsertConversation({ ...c, cwd: ${JSON.stringify(projectDir)} }); await db.closeSessionDb();
    store.setSettings({ uiState: ${JSON.stringify(ui)} });
    require('./electron/workspace').setDir('big-long', ${JSON.stringify(projectDir)}); // the folder of the long chat, as the app keeps it: without it the IDE shows a folder of its own
  })().then(() => process.exit(0), (e) => { console.error(e.stack); process.exit(1); });`], { cwd: ROOT, env: { ...process.env, HOME: home, USERPROFILE: home, AUTOBOT_HOME: dataDir, NODE_OPTIONS: '' }, timeout: 300000, stdio: ['ignore', 'ignore', 'inherit'] });
  fs.rmSync(file);
  const page = { 'autobot:firstRun': JSON.stringify({ version: 1, done: true, finishedAt: Date.now() }), 'autobot:tutorialSeenV1': 'true', 'autobot:projects': JSON.stringify(ui.projects), 'autobot:activeProject': JSON.stringify(projectDir), 'autobot:permissions': JSON.stringify('ask'), 'autobot:workspace:big-long': JSON.stringify(projectDir) };
  require('../../test/helpers/old-profile').profile(userData, [page]);
}

module.exports = { chats, project, fill };
