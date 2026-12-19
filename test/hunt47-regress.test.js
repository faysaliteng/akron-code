'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 47 regressions for gaps left in commit 903c232b: protected shell targets (false positives past `cd`, nested
// shells), hook scope labels, the agent frontmatter fence, the update notification click with no window, and the
// phone page's pending merge and send ids.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const home = os.homedir();
const permissions = require('../electron/permissions');
const asks = (command, cwd) => permissions.protectedConfigTargets('Bash', { command }, cwd);

// ---- 2. protected shell targets: no false positives ------------------------------------------------------------

test('2a an unknown cd only makes dot-file rc names ask; config / settings.json / config.toml do not', () => {
  const proj = tmp('h47-a-');
  for (const command of [
    'cd "$DIR" && echo x > config', 'cd "$DIR" && echo {} > settings.json', 'cd "$DIR"; echo x > config.toml',
    'cd $BUILD && npm run build > out.log', 'echo x > $D/config', 'echo {} > "$OUT/settings.json"',
  ]) assert.deepEqual(asks(command, proj), [], command);
  // rc names still ask; a known config folder in the literal part still asks
  for (const command of ['cd "$DIR" && echo x >> .zshrc', 'cd "$X" && echo x > .gitconfig', 'echo {} > "$D/.claude/settings.json"', 'echo x > "$R/.git/config"']) {
    assert.ok(asks(command, proj).length >= 1, command);
  }
});

test('2a an unknown cd naming $HOME, ~, .git or hooks stays hot', () => {
  const proj = tmp('h47-b-');
  assert.ok(asks('cd $HOME/$P && echo {} > settings.json', proj).length, '$HOME');
  assert.ok(asks('cd ~$U && echo x > config', proj).length, '~');
  assert.ok(asks('cd $(git rev-parse --git-dir) && echo x > config', proj).length, '--git-dir');
  assert.ok(asks('cd "$R/.git" && echo x > config', proj).length, '.git');
  assert.ok(asks('cd $(git rev-parse --git-dir)/hooks && cp x pre-commit', proj).length, 'hooks: any name');
  assert.deepEqual(asks('cd $HOME/$P && echo x > out.txt', proj), [], 'an ordinary name under an unknown home folder');
});

test('2c a protected-named source copied to a run-time folder does not ask', () => {
  const proj = tmp('h47-c-');
  for (const command of ['cp .zshrc "$D"', 'cp settings.json $BACKUP', 'cp config.toml "$D"', 'mv .bashrc $X']) assert.deepEqual(asks(command, proj), [], command);
  // a known destination folder still receives the source by name
  assert.ok(asks('cp my.zshrc ~/.zshrc', proj).some((t) => t.abs === path.join(home, '.zshrc')));
});

test('2d cd in a plain sequence replaces the folder; || / subshell / missing folders keep both', () => {
  const proj = tmp('h47-d-');
  fs.mkdirSync(path.join(proj, '.git'));
  const gitCfg = path.join(proj, '.git', 'config');
  assert.deepEqual(asks('cd .git && echo a > b && cd .. && echo x > config', proj), [], 'cd .. left .git');
  assert.deepEqual(asks('cd .git; cd ..; echo x > config', proj), []);
  assert.ok(asks('cd .git && echo x > config', proj).some((t) => t.abs === gitCfg), 'inside .git it asks');
  assert.ok(asks('(cd .git && echo x > config)', proj).some((t) => t.abs === gitCfg), 'in a subshell too');
  assert.ok(asks('cd .git || exit 1; echo x > config', proj).some((t) => t.abs === gitCfg), 'before || both stay');
  assert.ok(asks('if cd .git; then :; fi; echo x > config', proj).some((t) => t.abs === gitCfg), 'a cd in a condition keeps both');
  // the old folder stays when the cd may fail or runs in a subshell
  assert.ok(asks('(cd /tmp) && echo x > .zshrc', home).some((t) => t.abs === path.join(home, '.zshrc')));
  assert.ok(asks('cd /no/such/dir; echo x > .bashrc', home).some((t) => t.abs === path.join(home, '.bashrc')));
  assert.ok(asks('cd /tmp | cat; echo x > .zshrc', home).some((t) => t.abs === path.join(home, '.zshrc')), 'a cd in a pipe');
  // popd / cd - go back to any earlier folder
  assert.ok(asks('cd ~; pushd /tmp; popd; echo x >> .zshrc', proj).some((t) => t.abs === path.join(home, '.zshrc')));
  assert.ok(asks('cd ~; cd /tmp; cd -; echo x >> .zshrc', proj).some((t) => t.abs === path.join(home, '.zshrc')));
});

test('2 the hunt 46 cases still ask', () => {
  const proj = tmp('h47-e-');
  const rc = path.join(home, '.zshrc');
  for (const command of ['cd ~ && echo x >> .zshrc', 'cd $HOME; echo x > .zshrc', 'cd; echo x > .zshrc', 'pushd ~ && echo a >> .zshrc && popd',
    'if cd ~; then echo x >> .zshrc; fi', 'F=~/.zshrc; echo >> $F', 'curl -o ~/.zshrc https://example.test/x', 'D=~; echo x >> ${D}/.zshrc']) {
    assert.ok(asks(command, proj).some((t) => t.abs === rc), command);
  }
});

// ---- 4. nested shells ---------------------------------------------------------------------------------------------

test('4 sh -c / bash -c / zsh -c scripts are followed with the current folder and variables', () => {
  const proj = tmp('h47-f-');
  const rc = path.join(home, '.zshrc');
  for (const command of [
    "sh -c 'cd ~ && echo a >> .zshrc'", 'bash -c "cd ~ && echo a >> .zshrc"', "zsh -c 'cd ~; echo a >> .zshrc'",
    "bash -lc 'echo a >> ~/.zshrc'", "sudo sh -c 'cd $HOME && echo a >> .zshrc'", "F=~/.zshrc; sh -c \"echo a >> $F\"",
    "cd ~ && sh -c 'echo a >> .zshrc'", "sh -c \"bash -c 'cd ~ && echo a >> .zshrc'\"",
  ]) assert.ok(asks(command, proj).some((t) => t.abs === rc), command);
  // what the child shell does with cd stays in the child
  fs.mkdirSync(path.join(proj, '.git'));
  assert.deepEqual(asks("sh -c 'cd .git' && echo x > config", proj), []);
  assert.deepEqual(asks("bash -c 'cd sub && echo hi > out.txt'", proj), []);
  // the outer redirect of the shell command still counts
  assert.ok(asks("cd ~ && sh -c 'echo a' >> .zshrc", proj).some((t) => t.abs === rc));
});

test('splitCommand reports operators and subshells only when asked', () => {
  const meta = [];
  const segs = permissions.splitCommand('cd a && b; (cd c || d) | e & f $(g)', meta);
  assert.deepEqual(segs, permissions.splitCommand('cd a && b; (cd c || d) | e & f $(g)'));
  assert.equal(meta.length, segs.length);
  assert.deepEqual(meta.map((m) => [m.before, m.after]), [['', '&&'], ['&&', ';'], [';', '||'], ['||', '|'], ['|', '&'], ['&', ''], ['', '']]);
  assert.equal(meta[2].open, 1);
  assert.equal(meta[3].close, 1);
  assert.equal(meta[6].sub, true);
});

// ---- 3. hook scope labels ----------------------------------------------------------------------------------------

test('3 user hooks keep their environment when the folder is ~ (or ~/.claude); project hooks lose secrets but keep SSH_AUTH_SOCK', async () => {
  const hooks = require('../electron/hooks');
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const ab = process.env.AUTOBOT_HOME || path.join(home, '.autobot');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(ab, { recursive: true });
  const userSettings = path.join(claudeDir, 'settings.json');
  const userHooksFile = path.join(ab, 'hooks.json');
  const hadS = fs.existsSync(userSettings) ? fs.readFileSync(userSettings) : null;
  const hadH = fs.existsSync(userHooksFile) ? fs.readFileSync(userHooksFile) : null;
  const entry = (cmd) => ({ Notification: [{ matcher: '', hooks: [{ type: 'command', command: cmd, timeout: 20 }] }] });
  try {
    fs.writeFileSync(userSettings, JSON.stringify({ hooks: entry('echo user-settings') }));
    fs.writeFileSync(userHooksFile, JSON.stringify({ hooks: entry('echo autobot-hooks') }));
    for (const cwd of [home, path.dirname(claudeDir), claudeDir, ab]) {
      const cfg = hooks.loadHookConfig(cwd);
      const list = cfg.Notification.filter((e) => /user-settings|autobot-hooks/.test(e.hooks[0].command));
      assert.equal(list.length, 2, `${cwd}: each user file once`);
      for (const e of list) {
        assert.equal(e.scope, 'user', `${cwd}: ${e.source}`);
        assert.equal(hooks.isProjectHookSource(e.source, cwd, e.scope), false);
      }
      // without a label only the user's own files count as user, whatever the folder
      assert.equal(hooks.isProjectHookSource(userSettings, cwd), false, cwd);
      assert.equal(hooks.isProjectHookSource(userHooksFile, cwd), false, cwd);
    }
    const proj = tmp('h47-hooks-');
    assert.equal(hooks.isProjectHookSource(path.join(proj, '.claude', 'settings.json'), proj), true);
    assert.equal(hooks.isProjectHookSource('', proj), true);
    assert.equal(hooks.isProjectHookSource(userSettings, proj, 'project'), true, 'the label wins');
    // a run through runEvent with a user-scoped entry keeps the token; a project one does not, but keeps SSH_AUTH_SOCK
    const script = path.join(proj, 'env.js');
    fs.writeFileSync(script, 'process.stdout.write(JSON.stringify({systemMessage: JSON.stringify(process.env)}));');
    const keep = { T: process.env.H47_SECRET_TOKEN, S: process.env.SSH_AUTH_SOCK };
    process.env.H47_SECRET_TOKEN = 'tok-h47';
    process.env.SSH_AUTH_SOCK = '/tmp/h47-agent.sock';
    try {
      const cmd = `node ${JSON.stringify(script)}`;
      const run = async (scope) => JSON.parse((await hooks.runEvent('Notification', {}, { cwd: home, config: { Notification: [{ matcher: '', hooks: [{ type: 'command', command: cmd, timeout: 20 }], source: userSettings, scope }] } })).systemMessages[0]);
      const u = await run('user');
      assert.equal(u.H47_SECRET_TOKEN, 'tok-h47');
      const p = await run('project');
      assert.equal(p.H47_SECRET_TOKEN, undefined);
      assert.equal(p.SSH_AUTH_SOCK, '/tmp/h47-agent.sock');
      const unlabelled = JSON.parse((await hooks.runEvent('Notification', {}, { cwd: home, config: { Notification: [{ matcher: '', hooks: [{ type: 'command', command: cmd, timeout: 20 }] }] } })).systemMessages[0]);
      assert.equal(unlabelled.H47_SECRET_TOKEN, undefined, 'unknown counts as project');
    } finally {
      if (keep.T == null) delete process.env.H47_SECRET_TOKEN; else process.env.H47_SECRET_TOKEN = keep.T;
      if (keep.S == null) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = keep.S;
      fs.rmSync(proj, { recursive: true, force: true });
    }
    // the MCP allowlist itself is unchanged
    assert.equal(require('../electron/mcp-env').minimalEnv({ SSH_AUTH_SOCK: '/x', PATH: '/bin' }).SSH_AUTH_SOCK, undefined);
    assert.equal(hooks.hookEnv(home, { PATH: '/bin', SSH_AUTH_SOCK: '/x', GITHUB_TOKEN: 'g' }).SSH_AUTH_SOCK, '/x');
    assert.equal(hooks.hookEnv(home, { PATH: '/bin', SSH_AUTH_SOCK: '/x', GITHUB_TOKEN: 'g' }).GITHUB_TOKEN, undefined);
  } finally {
    if (hadS == null) fs.rmSync(userSettings, { force: true }); else fs.writeFileSync(userSettings, hadS);
    if (hadH == null) fs.rmSync(userHooksFile, { force: true }); else fs.writeFileSync(userHooksFile, hadH);
  }
});

// ---- 7a. agent frontmatter fence ---------------------------------------------------------------------------------

test('7a a ---- line or "--- Title" at the top is body text, not a broken frontmatter', () => {
  const agentdefs = require('../electron/agentdefs');
  const proj = tmp('h47-defs-');
  const dir = path.join(proj, '.claude', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'h47rule.md'), '----\nA rule line on top.\n');
  fs.writeFileSync(path.join(dir, 'h47title.md'), '--- Title ---\nBody.\n');
  fs.writeFileSync(path.join(dir, 'h47broken.md'), '\n\uFEFF---\nname: h47broken\ntools: Read\nno closing fence\n');
  fs.writeFileSync(path.join(dir, 'h47crlf.md'), '\r\n---  \r\nname: h47crlf\r\ntools: Read\r\nunclosed\r\n');
  const all = agentdefs.discover(proj, { fresh: true });
  const find = (n) => all.find((d) => d.name === n || d.name === 'project-' + n);
  for (const n of ['h47rule', 'h47title']) {
    const d = find(n);
    assert.ok(d, n);
    assert.doesNotMatch(String(d.description || ''), /could not be read/, n);
  }
  // a real fence that never closes still fails closed
  const broken = all.find((d) => /could not be read/.test(String(d.description || '')) && /h47crlf/.test(d.description));
  assert.ok(broken, 'a fence line with trailing blanks still counts as a fence');
  assert.deepEqual(broken.tools, []);
});

// ---- 1. update notification click with no window ---------------------------------------------------------------

function fakeWin({ loading = false } = {}) {
  const w = { sent: [], shown: 0, focused: 0, destroyed: false, loading };
  w.isDestroyed = () => w.destroyed;
  w.isMinimized = () => false;
  w.restore = () => {};
  w.show = () => { w.shown++; };
  w.focus = () => { w.focused++; };
  w.isVisible = () => false;
  w.isFocused = () => false;
  w.webContents = { send: (ch, ev) => w.sent.push([ch, ev]), isLoading: () => w.loading };
  return w;
}
function rig(windows, app) {
  const updater = require('../electron/updater');
  const deferred = [];
  const hooks = updater.updateNotifyWindowHooks({ windows, app, defer: (fn) => deferred.push(fn) });
  let notif = null;
  class FakeNotification {
    constructor(o) { this.o = o; this.h = {}; notif = this; }
    static isSupported() { return true; }
    on(ev, fn) { this.h[ev] = fn; }
    show() {}
  }
  const svc = require('../electron/notifications').createNotificationService({
    platform: 'linux', env: { DISPLAY: ':0' }, NotificationClass: FakeNotification, appMod: {}, getWindows: () => Array.from(windows), ...hooks,
  });
  svc.notify({ kind: 'update', title: 'Akron Code v9 available', body: 'x' });
  return { svc, click: () => notif.h.click(), deferred, hooks };
}

test('1 no window: the click is parked and both it and Settings reach the window that activate opened, once it loaded', async () => {
  const windows = new Set();
  let created = null;
  const app = { isReady: () => true, emit: (e) => { if (e === 'activate') { created = fakeWin({ loading: true }); windows.add(created); } } };
  const r = rig(windows, app);
  r.click();
  assert.ok(created, 'activate opened a window');
  assert.deepEqual(created.sent, [], 'nothing is sent into a loading page');
  assert.equal(r.svc._pendingClick().kind, 'update');
  // main.js's rendererReady path (deliverPendingClick) delivers it, then Settings opens
  created.loading = false;
  assert.equal(r.svc.deliverPendingClick(created), true);
  r.deferred.forEach((fn) => fn());
  assert.deepEqual(created.sent.map(([, e]) => e.type), ['notificationClick', 'deeplink']);
  assert.equal(created.sent[1][1].url, 'akron://settings');
  assert.equal(r.svc._pendingClick(), null);
});

test('1 no window: without main.js the service delivers on its own after load', async () => {
  const windows = new Set();
  let created = null;
  const app = { isReady: () => true, emit: () => { created = fakeWin({ loading: true }); windows.add(created); } };
  const r = rig(windows, app);
  r.click();
  await new Promise((res) => setTimeout(res, 400));
  assert.deepEqual(created.sent, []);
  created.loading = false;
  await new Promise((res) => setTimeout(res, 2200)); // poll (250 ms) + the after-load delay (1.5 s)
  r.deferred.forEach((fn) => fn());
  assert.deepEqual(created.sent.map(([, e]) => e.type), ['notificationClick', 'deeplink']);
});

test('1 a window that is still loading (reload) counts as no window; a ready one gets click then Settings at once', () => {
  const w = fakeWin({ loading: true });
  const r = rig(new Set([w]), null);
  r.click();
  assert.equal(w.focused, 1, 'brought forward');
  assert.deepEqual(w.sent, []);
  assert.ok(r.svc._pendingClick());
  w.loading = false;
  r.svc.deliverPendingClick(w);
  r.deferred.forEach((fn) => fn());
  assert.deepEqual(w.sent.map(([, e]) => e.type), ['notificationClick', 'deeplink']);
  const w2 = fakeWin();
  const r2 = rig(new Set([w2]), null);
  r2.click();
  r2.deferred.forEach((fn) => fn());
  assert.deepEqual(w2.sent.map(([, e]) => e.type), ['notificationClick', 'deeplink']);
  assert.equal(r2.hooks.focusMainWindow(), w2);
  assert.equal(w2.sent.length, 2, 'focusing alone sends no Settings link');
});

// ---- 6 / 7b. phone page --------------------------------------------------------------------------------------------

const REMOTE = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
function fnSource(name) {
  const at = REMOTE.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'));
  assert.ok(at >= 0, name);
  return REMOTE.slice(at, REMOTE.indexOf('\n}\n', at) + 2).replace(/^export /, '');
}

test('6 a live card that arrived while the pending request was on its way is not dropped', () => {
  const inVm = vm.runInNewContext(`${fnSource('mergePending')}; mergePending`, { Map, Set, Array, String });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const perms = new Map([['p-old', { convId: 'c1', permId: 'p-old' }]]);
  const asks = new Map();
  const known = { perms: new Set(perms.keys()), asks: new Set(asks.keys()) }; // as the request left
  perms.set('p-live', { convId: 'c1', permId: 'p-live' }); // a live event before the reply
  asks.set('q-live', { convId: 'c1', qId: 'q-live' });
  const r = plain(inVm(perms, asks, { permissions: [], questions: [] }, 'c1', known));
  assert.deepEqual(r.gone, [{ ev: 'permission', id: 'p-old' }]);
  // without a snapshot (older callers) every card the answer lacks goes, as before
  assert.equal(plain(inVm(perms, asks, { permissions: [], questions: [] }, 'c1')).gone.length, 3);
  assert.match(fnSource('syncPending'), /const known = \{ perms: new Set\(state\.perms\.keys\(\)\), asks: new Set\(state\.asks\.keys\(\)\)[^\n]*\n\s*try \{ r = await request\('pending'/);
  assert.match(fnSource('syncPending'), /mergePending\(state\.perms, state\.asks, r, convId, known\)/);
});

test('7b a rid is reused only for pressing Send again on the same unsent text; typing starts a new send', () => {
  const state = { nextId: 1, sendTry: null };
  const sendRid = vm.runInNewContext(`${fnSource('sendRid')}; sendRid`, { state, SESSION_ID: 'S'.repeat(16), Date });
  const field = { h: null, addEventListener(ev, fn) { if (ev === 'input') this.h = fn; } };
  const a = sendRid('c1', 'yes', field);
  assert.equal(sendRid('c1', 'yes', field), a, 'Send pressed again after "did not answer"');
  field.h(); // the user typed in the box
  const b = sendRid('c1', 'yes', field);
  assert.notEqual(b, a, 'a deliberate repeat gets a new id');
  assert.notEqual(sendRid('c1', 'yes', { addEventListener() {} }), b, 'another box is another send');
  state.sendTry = null; // a send that went through
  assert.notEqual(sendRid('c1', 'yes', field), b);
  assert.match(REMOTE, /rid: sendRid\(`new:\$\{pick\.cwd \|\| ''\}:\$\{pick\.model \|\| ''\}`, text, ta\)/);
});

test('hunt 48: a long chain of cd steps stays fast (no doubling), and the folder becomes unknown past the cap', () => {
  const perms = require('../electron/permissions');
  const chain = Array.from({ length: 40 }, (_, i) => `cd /nonexistent-h48-${i}`).join(' && ') + ' && echo x > out.txt';
  const t0 = Date.now();
  perms.protectedConfigTargets('Bash', { command: chain }, require('node:os').tmpdir());
  const orChain = Array.from({ length: 40 }, (_, i) => `cd /nonexistent-h48-${i}`).join(' || ') + ' ; echo x >> .zshrc';
  const hits = perms.protectedConfigTargets('Bash', { command: orChain }, require('node:os').tmpdir());
  assert.ok(Date.now() - t0 < 1500, 'took ' + (Date.now() - t0) + ' ms');
  assert.ok(hits.length >= 1, 'a .zshrc write after an unknown folder still asks');
});
