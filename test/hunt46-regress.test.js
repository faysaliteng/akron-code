'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 46 regressions for gaps left in commit 44f7450d: shell writes to protected config past `cd`, variables and
// more writers; the update notification click; arm64 machines with only an x64 build; announce marking; slash
// commands named like root folders; the protected-config pass when a tool throws.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const AUTOBOT = tmp('h46-ab-');
process.env.AUTOBOT_HOME = AUTOBOT;
const home = os.homedir();
const permissions = require('../electron/permissions');
const updater = require('../electron/updater');

// ---- 1. protected shell targets ---------------------------------------------------------------------------------

const asks = (command, cwd) => permissions.protectedConfigTargets('Bash', { command }, cwd);

test('1a cd, variables and new writers reach protected config: ask in every mode', () => {
  const proj = tmp('h46-p-');
  const perms = { allow: ['Bash'], deny: [], ask: [] };
  const rc = path.join(home, '.zshrc');
  const cases = [
    ['cd ~ && echo x >> .zshrc', rc],
    ['cd ~; cp a .zshrc', rc],
    ['cd $HOME; echo x > .zshrc', rc],
    ['cd; echo x > .zshrc', rc],
    ['pushd ~ && echo a >> .zshrc && popd', rc],
    ['if cd ~; then echo x >> .zshrc; fi', rc],
    ['F=~/.zshrc; echo x >> $F', rc],
    ['export F="$HOME/.zshrc"; echo x | tee -a "$F"', rc],
    ['D=~; echo x >> ${D}/.zshrc', rc],
    ['curl -o ~/.zshrc https://example.test/x', rc],
    ['curl -sSLo ~/.zshrc https://example.test/x', rc],
    ['curl --output ~/.zshrc https://example.test/x', rc],
    ['curl --output=~/.zshrc https://example.test/x', rc],
    ['cd ~ && curl -O https://example.test/a/.zshrc', rc],
    ['wget -O ~/.zshrc https://example.test/x', rc],
    ['wget -qO ~/.zshrc https://example.test/x', rc],
    ['wget --output-document=~/.zshrc https://example.test/x', rc],
    ['awk -i inplace "{print}" ~/.zshrc', rc],
    ['gawk -i inplace -f p.awk ~/.zshrc', rc],
    ['touch ~/.zshrc', rc],
    ['truncate -s 0 ~/.zshrc', rc],
    ['chmod +x ~/.zshrc', rc],
    ['chmod -x ~/.zshrc', rc],
  ];
  for (const mode of ['bypass', 'auto', 'acceptEdits']) {
    for (const [command, target] of cases) {
      const v = permissions.decide(perms, 'Bash', { command }, { cwd: proj, mode });
      assert.equal(v.rule, 'protected-config', `${mode}: ${command}`);
      assert.equal(v.decision, 'ask', `${mode}: ${command}`);
      assert.ok(v.protectedConfig.some((t) => t.abs === target), `${command} -> ${target}: ${JSON.stringify(v.protectedConfig)}`);
    }
  }
});

test('1b a cd that fails or sits in a subshell keeps the old folder in view', () => {
  assert.ok(asks('(cd /tmp) && echo x > .zshrc', home).some((t) => t.abs === path.join(home, '.zshrc')));
  assert.ok(asks('cd /no/such/dir; echo x > .bashrc', home).some((t) => t.abs === path.join(home, '.bashrc')));
});

test('1c folders and names only known at run time ask when the literal part is a protected name', () => {
  const proj = tmp('h46-q-');
  for (const command of ['cd "$X" && echo x >> .zshrc', 'echo x >> "$UNKNOWN/.zshrc"', 'echo x >> ~/.z*', 'cd $(git rev-parse --git-dir)/hooks && cp x pre-commit', 'echo x >> "$D/.git/hooks/pre-push"']) {
    // hunt 47: `cp .zshrc "$D"` (a protected-named source into a run-time folder) no longer asks, see hunt47-regress
    const r = asks(command, proj);
    assert.ok(r.length >= 1, command);
    assert.ok(r.every((t) => t.shell === true), command);
  }
});

test('1d ordinary writes, reads and perl -M modules stay unprotected', () => {
  const proj = tmp('h46-r-');
  const perms = { allow: ['Bash'], deny: [], ask: [] };
  for (const command of [
    'echo hi > out.txt', 'cd sub && echo hi > out.txt', 'F=$(mktemp); echo x > $F', 'cp ~/.zshrc $X/backup.txt',
    'touch -r ~/.zshrc out', 'curl https://example.test/x -o out.json', 'wget -qO- https://example.test/x', 'cat ~/.zshrc',
    'perl -MList::Util=sum -e "print sum(1)" ~/.zshrc', 'perl -Ilib -e 1 ~/.zshrc', 'chmod 644 out.txt', 'ls > /dev/null 2>&1',
    'echo x >> "$OUT"', 'F=~/.zshrc cat $F',
  ]) {
    assert.deepEqual(asks(command, proj), [], command);
    assert.equal(permissions.decide(perms, 'Bash', { command }, { cwd: proj, mode: 'bypass' }).decision, 'allow', command);
  }
  // perl -i is still found inside a switch cluster
  assert.ok(asks('perl -pi -e s/a/b/ ~/.zshrc', proj).length);
  assert.ok(asks('perl -Mstrict -i.bak -pe 1 ~/.zshrc', proj).length);
});

// ---- 2. update notification click ------------------------------------------------------------------------------

function fakeWin() {
  const w = { sent: [], shown: 0, focused: 0, restored: 0, min: true, destroyed: false };
  w.isDestroyed = () => w.destroyed;
  w.isMinimized = () => w.min;
  w.restore = () => { w.restored++; w.min = false; };
  w.show = () => { w.shown++; };
  w.focus = () => { w.focused++; };
  w.isVisible = () => false;
  w.isFocused = () => false;
  w.webContents = { send: (ch, ev) => w.sent.push([ch, ev]), isLoading: () => false };
  return w;
}

test('2a the update notification click focuses the window and opens Settings', () => {
  const w = fakeWin();
  const windows = new Set([w]);
  const deferred = [];
  const hooks = updater.updateNotifyWindowHooks({ windows, app: null, defer: (fn) => deferred.push(fn) });
  assert.equal(hooks.getMainWindow(), w);
  // through the real notification service: a click goes to focusMainWindow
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
  const r = svc.notify({ kind: 'update', title: 'Akron Code v9 available', body: 'x' });
  assert.equal(r.shown, true);
  notif.h.click();
  assert.equal(w.restored, 1);
  assert.equal(w.shown, 1);
  assert.equal(w.focused, 1);
  assert.ok(w.sent.some(([, e]) => e.type === 'notificationClick'), 'the click reached the window');
  deferred.forEach((fn) => fn());
  const last = w.sent[w.sent.length - 1][1];
  assert.deepEqual(last, { type: 'deeplink', url: 'akron://settings' }, 'Settings opens after the click');
});

test('2b with no window the click asks the app for one', () => {
  const emitted = [];
  const hooks = updater.updateNotifyWindowHooks({ windows: new Set(), app: { isReady: () => true, emit: (e) => emitted.push(e) } });
  assert.equal(hooks.focusMainWindow(), null);
  assert.deepEqual(emitted, ['activate']);
});

test('2c ipc-features-2 passes the window hooks and reports delivery', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  const block = src.slice(src.indexOf('onUpdateAvailable: (info) =>'), src.indexOf('const _tUpd'));
  assert.match(block, /\.\.\.updater\.updateNotifyWindowHooks\(\{ windows, app \}\)/);
  assert.match(block, /return reached > 0 \|\| shown;/);
});

// ---- 3. arm64 machines with only an x64 build -----------------------------------------------------------------

const only = (names) => names.map((name) => ({ name, browser_download_url: 'https://example.test/' + name }));

test('3a Windows and macOS on arm64 fall back to x64; never the reverse', () => {
  const win = updater.selectAssetForPlatform(only(['AkronCode-2.0.0-win-setup-x64.exe', 'SHA256SUMS.txt']), 'win32', 'arm64');
  assert.equal(win.installer.name, 'AkronCode-2.0.0-win-setup-x64.exe');
  assert.equal(win.emulated, true);
  assert.equal(win.archMismatch, false);
  assert.equal(win.sumsAsset.name, 'SHA256SUMS.txt');
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-x64.dmg', 'AkronCode-2.0.0-x64.zip']), 'darwin', 'arm64').installer.name, 'AkronCode-2.0.0-x64.dmg');
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-x64.zip']), 'darwin', 'arm64', { preferZip: true }).installer.name, 'AkronCode-2.0.0-x64.zip');
  // the native build still wins
  const both = only(['AkronCode-2.0.0-win-setup-x64.exe', 'AkronCode-2.0.0-win-setup-arm64.exe']);
  const pick = updater.selectAssetForPlatform(both, 'win32', 'arm64');
  assert.equal(pick.installer.name, 'AkronCode-2.0.0-win-setup-arm64.exe');
  assert.ok(!pick.emulated);
  // x64 machines never get arm64; Linux arm64 gets no x64 fallback
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-win-setup-arm64.exe']), 'win32', 'x64').installer, null);
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-arm64.dmg']), 'darwin', 'x64').installer, null);
  assert.equal(updater.selectAssetForPlatform(only(['AkronCode-2.0.0-linux-x86_64.AppImage']), 'linux', 'arm64').installer, null);
});

// ---- 4. announced only once delivered --------------------------------------------------------------------------

test('4 a version is marked announced only when the news reached a window or the OS notification', async () => {
  const file = path.join(AUTOBOT, 'update-announced-h46.json');
  const told = [];
  let deliver = false;
  const sched = updater.createUpdateScheduler({
    checkFn: async () => ({ ok: true, updateAvailable: true, latestVersion: '5.0.0' }),
    onUpdateAvailable: (r) => { told.push(r.latestVersion); return deliver; },
    announced: updater.announcedVersionStore(file),
  });
  await sched.runOnce();
  assert.equal(fs.existsSync(file), false, 'nobody got it: not marked');
  await sched.runOnce();
  assert.deepEqual(told, ['5.0.0', '5.0.0'], 'announced again next check');
  deliver = true;
  await sched.runOnce();
  assert.equal(updater.announcedVersionStore(file).last(), '5.0.0');
  await sched.runOnce();
  assert.equal(told.length, 3, 'once delivered, not again');
  // an async callback that resolves true counts; one that throws does not mark
  const file2 = path.join(AUTOBOT, 'update-announced-h46b.json');
  const s2 = updater.createUpdateScheduler({ checkFn: async () => ({ ok: true, updateAvailable: true, latestVersion: '6.0.0' }), onUpdateAvailable: () => { throw new Error('x'); }, announced: updater.announcedVersionStore(file2) });
  await s2.runOnce();
  assert.equal(fs.existsSync(file2), false);
  const s3 = updater.createUpdateScheduler({ checkFn: async () => ({ ok: true, updateAvailable: true, latestVersion: '6.0.0' }), onUpdateAvailable: async () => true, announced: updater.announcedVersionStore(file2) });
  await s3.runOnce();
  assert.equal(updater.announcedVersionStore(file2).last(), '6.0.0');
});

// ---- 5. slash commands named like root folders -----------------------------------------------------------------

test('5 registered commands named /dev or /home still run; both call sites pass the command names', async () => {
  const { isSlashCommandText } = await import('../src/utils/imageAttach.js');
  const names = [{ name: 'dev', aliases: ['home'] }, { name: 'goal' }].flatMap((x) => [x && x.name, ...((x && x.aliases) || [])]);
  assert.equal(isSlashCommandText('/dev start'), false, 'a bare root folder path is not a command');
  assert.equal(isSlashCommandText('/dev start', names), true);
  assert.equal(isSlashCommandText('/home', names), true);
  assert.equal(isSlashCommandText('/tmp/x.log', names), false);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'InputBarView.jsx'), 'utf8');
  const calls = src.match(/isSlashCommandText\([^\n]*\)\) \{/g) || [];
  assert.equal(calls.length, 2);
  for (const c of calls) assert.match(c, /isSlashCommandText\(text, \(slashActions \|\| \[\]\)\.flatMap\(\(x\) => \[x && x\.name, \.\.\.\(\(x && x\.aliases\) \|\| \[\]\)\]\)\)/);
});

// ---- 6. the protected-config pass ends even when the tool throws ----------------------------------------------

test('6 agent-loop revokes the pass in a finally around runTool; post-write capture only on success', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  const line = src.split('\n').find((l) => /capturePostWrites\(opts\.convId/.test(l));
  assert.ok(line, 'call site present');
  assert.match(line, /try \{ r = await runTool\(name, args, \{ \.\.\.ctx, currentToolId: tc\.id \}\); _runOk = true; \} finally \{ if \(WRITE_TOOLS\.has\(name\)\)/);
  assert.match(line, /require\('\.\/sandbox'\)\.revokeConfigWrite\(pw\)/);
  assert.match(line, /if \(_runOk && opts\.convId\) require\('\.\/checkpoints'\)\.capturePostWrites\(opts\.convId, pw/);
  assert.ok(line.indexOf('revokeConfigWrite(pw)') > line.indexOf('finally {'), 'the revoke sits in the finally');
});
