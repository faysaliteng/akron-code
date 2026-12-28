'use strict';
// A made-up person who has used the Electron version: chats, settings, a key and a project, written by the same code as
// there, and the page's own storage from a saved record (test/helpers/old-profile.js). That version itself is never started.
// For trying the Rust version on somebody else's data (first-steps.js user, chats).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const CHATS = [['c-one', 'Garden plan for spring', 'Where do the tomatoes go?', 'Next to the south wall, they need the sun.'], ['c-two', 'বাংলা notes', 'How do I say thank you?', 'ধন্যবাদ']];
const KEY = 'sk-made-up-0123456789abcdef0123456789';

/** Fills an empty home. `home` is the folder a sealed run calls its home; returns what the tests look for. */
async function fill(home, dataDir) {
  const project = path.join(home, 'greenhouse');
  fs.mkdirSync(project, { recursive: true }); fs.writeFileSync(path.join(project, 'beds.txt'), 'four beds\n');
  const now = Date.now();
  const convs = CHATS.map(([id, title, q, a], i) => ({ id, title, cwd: project, model: 'gpt-5', createdAt: now - 86400000 - i * 1000, updatedAt: now - 86400000 - i * 1000, messages: [{ id: `${id}-1`, role: 'user', content: q, createdAt: now - 86400000 }, { id: `${id}-2`, role: 'assistant', content: a, createdAt: now - 86399000 }] }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AUTOBOT_HOME: dataDir, AKRON_NATIVE: '0', NODE_OPTIONS: '' }; // the way the Electron version writes it
  execFileSync(process.execPath, ['-e', `(async () => {
    const db = require('./electron/session-db'); const store = require('./electron/store');
    await db.initSessionDb({}); for (const c of ${JSON.stringify(convs)}) await db.upsertConversation(c); await db.closeSessionDb();
    store.setSettings({ providerKeys: { openai: ${JSON.stringify(KEY)} }, uiState: { projects: [${JSON.stringify(project)}], activeProject: ${JSON.stringify(project)}, permissions: 'ask' } });
  })().then(() => process.exit(0), (e) => { console.error(e.stack); process.exit(1); });`], { cwd: ROOT, env, timeout: 30000, stdio: ['ignore', 'ignore', 'inherit'] });
  const plain = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? plain(path.join(d, e.name)) : (e.isFile() && fs.readFileSync(path.join(d, e.name)).includes(KEY) ? [e.name] : [])));
  if (plain(dataDir).length) throw new Error(`the made-up key stands in plain text in ${plain(dataDir)}`);
  const page = { 'autobot:firstRun': JSON.stringify({ version: 1, done: true, finishedAt: now }), 'autobot:tutorialSeenV1': 'true', 'autobot:sidebarFolded': JSON.stringify({ 'made-up-group': true }), 'akron.uiDesignPrefs': JSON.stringify({ made: 'up \u{1F33F}' }), 'autobot:projects': JSON.stringify([project]), 'autobot:activeProject': JSON.stringify(project), 'autobot:permissions': JSON.stringify('ask') };
  const userData = require('../../test/helpers/old-profile').profile(path.join(home, 'userdata'), [page]);
  return { project, chats: CHATS, pageChat: 'Wipe it, please.', key: KEY, page, userData }; // pageChat: only in the page's storage, from the record
}

module.exports = { fill };
