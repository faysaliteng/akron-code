require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Projects › a worktree's "Open chat" opens the worktree's latest chat; only a worktree with no
// chat starts a new one (hand test 5 Dec: it started an empty chat although ws-test-58 had two).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'components', 'sidebar', 'workspaceTree.js')).href);

test('latestChatIn picks the newest unarchived chat in that folder', async () => {
  const { latestChatIn } = await load();
  const convs = [
    { id: 'a', cwd: '/w/ws-58', updatedAt: 10 },
    { id: 'b', cwd: '/w/ws-58/', updatedAt: 30 },
    { id: 'c', cwd: '/w/ws-58', updatedAt: 50, archived: true },
    { id: 'd', cwd: '/w/other', updatedAt: 90 },
  ];
  assert.equal(latestChatIn(convs, '/w/ws-58').id, 'b');
  assert.equal(latestChatIn(convs, '/w/none'), null);
  assert.equal(latestChatIn(convs, ''), null);
  assert.equal(latestChatIn(null, '/w/ws-58'), null);
});

test('a chat with messages beats a newer empty one', async () => {
  const { latestChatIn } = await load();
  const convs = [
    { id: 'old', cwd: '/w/ws', updatedAt: 10, messages: [{ role: 'user', content: 'hi' }] },
    { id: 'empty', cwd: '/w/ws', updatedAt: 99, messages: [] },
  ];
  assert.equal(latestChatIn(convs, '/w/ws').id, 'old');
  assert.equal(latestChatIn([convs[1]], '/w/ws').id, 'empty');
});

// A chat's folder lives in its session settings, not on the chat record (hand test 5 Dec, round 202:
// the plain chat list has no cwd), so App passes sidebarConvs, which carry each chat's folder.
test('the Projects page Open chat opens the latest chat through latestChatIn; App passes the chats with their folders', () => {
  const page = fs.readFileSync(path.join(ROOT, 'src', 'components', 'projects', 'ProjectsPage.jsx'), 'utf8');
  assert.match(page, /import \{ latestChatIn \} from '\.\.\/sidebar\/workspaceTree\.js'/);
  assert.match(page, /const openChatIn = \(dir\) => \{ const c = onSelectConv \? latestChatIn\(convs, dir\) : null; if \(c\) onSelectConv\(c\.id\); else onNewChatIn\(dir\); \}/);
  assert.match(page, /onClick=\{\(\) => openChatIn\(w\.path\)\}>Open chat</);
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /<ProjectsPage[\s\S]{0,400}convs=\{sidebarConvs\} onSelectConv=\{selectConv\}/);
});
