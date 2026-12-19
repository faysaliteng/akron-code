require('./helpers/seal-home');
// Phase 0.1: the robot's Windows (UI Automation) and Linux (AT-SPI) drivers, the per-OS mapping of roles and
// keys, the command dispatch, scenario skips, the CI install helper and the CI release gate. Everything runs
// with fakes: no test here starts a driver against the screen, moves the mouse or presses a key.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const ROBOT = path.join(ROOT, 'e2e', 'robot');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const load = () => import(path.join(ROBOT, 'platform.mjs'));

test('the app target is a bundle id on macOS and a process name on Windows and Linux', async () => {
  const p = await load();
  assert.strictEqual(p.appTarget('darwin'), 'com.akronbot.app');
  assert.strictEqual(p.appTarget('win32'), 'Akron Code');
  assert.strictEqual(p.appTarget('linux'), 'akronbot');
  assert.strictEqual(p.appTarget('linux', { AKRON_E2E_APP_NAME: 'akron-dev' }), 'akron-dev');
  // electron-builder names the Linux executable after package.json "name" and Windows after productName.
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.name, p.appTarget('linux'));
  assert.strictEqual(pkg.build.productName, p.appTarget('win32'));
});

test('macOS filters reach the Swift driver exactly as before', async () => {
  const p = await load();
  assert.deepStrictEqual(p.filterArgs({ role: 'AXButton', subrole: 'AXCloseButton', title: 'New chat', contains: 'x' }, 'darwin'),
    ['--role', 'AXButton', '--subrole', 'AXCloseButton', '--title', 'New chat', '--contains', 'x']);
  assert.deepStrictEqual(p.filterArgs({}, 'darwin'), []);
});

test('Windows and Linux get their own role names, and a password box maps to IsPassword / "password text"', async () => {
  const p = await load();
  assert.deepStrictEqual(p.filterArgs({ role: 'AXButton', title: 'New chat' }, 'win32'), ['--role', 'Button', '--title', 'New chat']);
  assert.deepStrictEqual(p.filterArgs({ role: 'AXButton', title: 'New chat' }, 'linux'), ['--role', 'push button,toggle button,button', '--title', 'New chat']);
  assert.deepStrictEqual(p.filterArgs({ role: 'AXHeading', contains: 'General' }, 'win32'), ['--role', 'heading', '--contains', 'General']);
  assert.deepStrictEqual(p.filterArgs({ role: 'AXTextField', subrole: 'AXSecureTextField' }, 'win32'), ['--role', 'Edit', '--password']);
  assert.deepStrictEqual(p.filterArgs({ role: 'AXTextField', subrole: 'AXSecureTextField' }, 'linux'), ['--role', 'password text']);
  assert.throws(() => p.filterArgs({ role: 'AXNoSuchRole' }, 'win32'), /ROLE_MAP/);
});

test('every role and subrole the scenarios use has a Windows and a Linux name', async () => {
  const p = await load();
  const src = read('e2e', 'robot', 'scenarios.mjs');
  const roles = new Set([...src.matchAll(/(?<!sub)role: '(AX[A-Za-z]+)'/g)].map((m) => m[1]));
  assert.ok(roles.size >= 8, `found ${[...roles].join(', ')}`);
  for (const r of roles) for (const plat of ['win32', 'linux']) {
    const names = p.nativeRoles(r, plat);
    assert.ok(Array.isArray(names) && names.length, `${r} on ${plat}`);
  }
  // Subroles other than the password box only matter on macOS; the close button has its own path (ctx.closeWindow).
  const subroles = new Set([...src.matchAll(/subrole: '(AX[A-Za-z]+)'/g)].map((m) => m[1]));
  for (const s of subroles) assert.ok(['AXSecureTextField', 'AXCloseButton'].includes(s), s);
});

test('Mac key combos become ctrl+ on Windows and Linux; named keys stay', async () => {
  const p = await load();
  assert.strictEqual(p.mapCombo('cmd+a', 'darwin'), 'cmd+a');
  assert.strictEqual(p.mapCombo('cmd+a', 'win32'), 'ctrl+a');
  assert.strictEqual(p.mapCombo('command+shift+p', 'linux'), 'ctrl+shift+p');
  assert.strictEqual(p.mapCombo('option+left', 'linux'), 'alt+left');
  assert.strictEqual(p.mapCombo('escape', 'win32'), 'escape');
});

test('the driver for each OS: Swift binary, PowerShell UI Automation script, Python AT-SPI script', async () => {
  const p = await load();
  const calls = [];
  const fake = (out) => (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 0, stdout: `noise\n${JSON.stringify(out)}\n`, stderr: '' }; };

  const mac = p.createDriver({ platform: 'darwin', here: ROBOT, spawnSync: fake({ ok: true, count: 2 }), env: {} });
  assert.deepStrictEqual(mac.run('find', 'com.akronbot.app', '--role', 'AXButton'), { ok: true, count: 2 });
  assert.strictEqual(calls[0].cmd, path.join(ROBOT, '.bin', 'akron-drive'));
  assert.deepStrictEqual(calls[0].args, ['find', 'com.akronbot.app', '--role', 'AXButton']);

  const win = p.createDriver({ platform: 'win32', here: ROBOT, spawnSync: fake({ ok: true }), env: {} });
  win.run('clickxy', 10, 20);
  assert.strictEqual(calls[1].cmd, 'powershell.exe');
  assert.deepStrictEqual(calls[1].args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROBOT, 'akron-drive.ps1'), 'clickxy', '10', '20']);
  assert.strictEqual(win.kind, 'uia-powershell');

  const lin = p.createDriver({ platform: 'linux', here: ROBOT, spawnSync: fake({ ok: true }), env: { AKRON_E2E_PYTHON: '/usr/bin/python3' } });
  lin.run('key', 'ctrl+a');
  assert.strictEqual(calls[2].cmd, '/usr/bin/python3');
  assert.deepStrictEqual(calls[2].args, ['-I', path.join(ROBOT, 'akron-drive.py'), 'key', 'ctrl+a']);

  assert.throws(() => p.createDriver({ platform: 'aix', here: ROBOT, spawnSync: fake({}) }), /no driver for aix/);
});

test('a value to type into a password box travels in the environment, never in the arguments', async () => {
  const p = await load();
  let seen;
  const d = p.createDriver({ platform: 'win32', here: ROBOT, env: { PATH: 'x' }, spawnSync: (cmd, args, opts) => { seen = { args, opts }; return { stdout: '{"ok":true}' }; } });
  d.runWithEnv(['setvalue', 'Akron Code', '--role', 'Edit', '--password'], { AKRON_DRIVE_VALUE: 'test-only-secret' });
  assert.ok(!seen.args.some((a) => a.includes('test-only-secret')));
  assert.strictEqual(seen.opts.env.AKRON_DRIVE_VALUE, 'test-only-secret');
  assert.strictEqual(seen.opts.env.PATH, 'x');
});

test('driver output: the last JSON line wins; garbage or a missing program becomes ok:false with the reason', async () => {
  const p = await load();
  assert.deepStrictEqual(p.parseOutput('warning\n{"ok":true,"n":1}\n', ''), { ok: true, n: 1 });
  assert.deepStrictEqual(p.parseOutput('not json', 'boom'), { ok: false, error: 'boom' });
  const d = p.createDriver({ platform: 'linux', here: ROBOT, env: {}, spawnSync: () => ({ error: new Error('spawn python3 ENOENT'), stdout: '' }) });
  const r = d.run('trusted');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /python3: spawn python3 ENOENT/);
});

test('all three drivers answer the same commands', async () => {
  const p = await load();
  const ps1 = read('e2e', 'robot', 'akron-drive.ps1');
  const py = read('e2e', 'robot', 'akron-drive.py');
  const swift = read('e2e', 'robot', 'akron-drive.swift');
  for (const c of p.COMMANDS) {
    assert.ok(new RegExp(`'${c}'`).test(ps1), `akron-drive.ps1 handles ${c}`);
    assert.ok(new RegExp(`cmd (==|in) .*'${c}'`).test(py), `akron-drive.py handles ${c}`);
    // macOS takes screenshots with screencapture and closes windows with their close button (run.mjs).
    if (!['screenshot', 'closewindow'].includes(c)) assert.ok(swift.includes(`"${c}"`), `akron-drive.swift handles ${c}`);
  }
  // The JSON the runner reads: front → bundleId, windows → windows[], find → count + matches[].
  for (const src of [ps1, py]) {
    assert.match(src, /bundleId/);
    assert.match(src, /matches/);
    assert.match(src, /windows/);
    assert.match(src, /AKRON_DRIVE_VALUE/);
  }
  // UI Automation coordinates and SendInput must agree on high-DPI screens.
  assert.match(ps1, /SetProcessDPIAware\(\)/);
  assert.match(ps1, /KEYEVENTF_UNICODE/);
  assert.match(py, /ATSPI\.CoordType\.SCREEN/);
});

const python = spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0;
test('the Linux driver maps keys like the runner expects (pure command, no screen)', { skip: python ? false : 'python3 not installed' }, () => {
  const py = path.join(ROBOT, 'akron-drive.py');
  const key = (c) => JSON.parse(spawnSync('python3', ['-I', py, 'keyspec', c], { encoding: 'utf8' }).stdout.trim());
  assert.deepStrictEqual(key('cmd+a'), { ok: true, key: 'ctrl+a' });
  assert.deepStrictEqual(key('return'), { ok: true, key: 'Return' });
  assert.deepStrictEqual(key('shift+tab'), { ok: true, key: 'shift+Tab' });
  assert.deepStrictEqual(key('delete'), { ok: true, key: 'BackSpace' });
  assert.deepStrictEqual(key('f5'), { ok: true, key: 'F5' });
  assert.strictEqual(key('ctrl+nosuchkey').ok, false);
  // Parse only (py_compile would leave a __pycache__ folder in the repository).
  const c = spawnSync('python3', ['-I', '-c', 'import ast, sys; ast.parse(open(sys.argv[1]).read())', py], { encoding: 'utf8' });
  assert.strictEqual(c.status, 0, c.stderr);
});

const pwsh = ['pwsh', 'powershell'].find((x) => spawnSync(x, ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0);
test('the Windows driver script parses', { skip: pwsh ? false : 'no PowerShell on this machine' }, () => {
  const file = path.join(ROBOT, 'akron-drive.ps1').replace(/'/g, "''");
  const r = spawnSync(pwsh, ['-NoProfile', '-Command', `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$e); if ($e.Count) { $e | % { $_.ToString() }; exit 1 }`], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('scenarios: Calculator Computer Use is skipped on Windows and Linux with a reason; the rest run everywhere', async () => {
  const p = await load();
  const { scenarios } = await import(path.join(ROBOT, 'scenarios.mjs'));
  const mac = p.selectScenarios(scenarios, { platform: 'darwin' });
  assert.strictEqual(mac.skipped.length, 0);
  assert.strictEqual(mac.run.length, scenarios.length);
  for (const plat of ['win32', 'linux']) {
    const s = p.selectScenarios(scenarios, { platform: plat });
    assert.deepStrictEqual(s.skipped.map((x) => x.name), ['computer-use']);
    assert.match(s.skipped[0].reason, /Phase 3/);
    assert.strictEqual(s.run.length, scenarios.length - 1);
  }
  const noAi = p.selectScenarios(scenarios, { platform: 'linux', noAi: true });
  assert.ok(noAi.run.every((s) => !s.ai));
  assert.ok(noAi.skipped.some((s) => s.reason === 'uses AI (--no-ai)'));
  assert.deepStrictEqual(p.selectScenarios(scenarios, { platform: 'win32', only: 'settings' }).run.map((s) => s.name), ['settings-panels']);
});

test('scenarios call no macOS-only program outside the macOS-only scenario', () => {
  const src = read('e2e', 'robot', 'scenarios.mjs');
  assert.doesNotMatch(src, /\/usr\/bin\/open/);
  assert.doesNotMatch(src, /'\.bin', 'akron-drive'/);
  const cu = src.slice(src.indexOf("name: 'computer-use'"), src.indexOf("name: 'image'"));
  assert.strictEqual((src.match(/osascript/g) || []).length, (cu.match(/osascript/g) || []).length, 'osascript only in computer-use');
});

test('launch, quit and deep links use each OS\'s own tools; Linux turns accessibility on', async () => {
  const p = await load();
  assert.deepStrictEqual(p.openUrlCommand('akron://settings', 'darwin'), ['/usr/bin/open', ['akron://settings']]);
  assert.deepStrictEqual(p.openUrlCommand('akron://settings', 'win32'), ['rundll32.exe', ['url.dll,FileProtocolHandler', 'akron://settings']]);
  assert.deepStrictEqual(p.openUrlCommand('akron://settings', 'linux'), ['xdg-open', ['akron://settings']]);

  const mac = p.launchCommand('darwin', { env: {}, extraEnv: { AKRON_ACCOUNT_API: 'http://127.0.0.1:8787' } });
  assert.deepStrictEqual([mac.cmd, mac.args], ['/usr/bin/open', ['-a', 'Akron Code', '--env', 'AKRON_ACCOUNT_API=http://127.0.0.1:8787']]);
  const win = p.launchCommand('win32', { env: { LOCALAPPDATA: 'C:\\Users\\r\\AppData\\Local' }, extraEnv: { A: '1' } });
  assert.strictEqual(win.cmd, 'C:\\Users\\r\\AppData\\Local\\Programs\\Akron Code\\Akron Code.exe');
  assert.strictEqual(win.env.A, '1');
  assert.deepStrictEqual(win.args, ['--force-renderer-accessibility']);
  const lin = p.launchCommand('linux', { env: { AKRON_E2E_APP_PATH: '/opt/x/AkronCode.AppImage' } });
  assert.deepStrictEqual([lin.cmd, lin.args, lin.env.ACCESSIBILITY_ENABLED], ['/opt/x/AkronCode.AppImage', ['--force-renderer-accessibility'], '1']);

  assert.deepStrictEqual(p.quitCommand('darwin'), ['/usr/bin/osascript', ['-e', 'quit app "Akron Code"']]);
  assert.deepStrictEqual(p.quitCommand('win32'), ['taskkill.exe', ['/IM', 'Akron Code.exe']]);
  assert.deepStrictEqual(p.quitCommand('linux'), ['pkill', ['-TERM', '-x', 'akronbot']]);
  for (const plat of ['darwin', 'win32', 'linux']) assert.ok(p.untrustedHelp(plat).length > 20);
});

test('the robot still refuses to start under node --test and without an explicit go, on every OS', () => {
  const run = path.join(ROBOT, 'run.mjs');
  for (const plat of ['darwin', 'win32', 'linux']) {
    const a = spawnSync(process.execPath, [run, '--yes'], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: 'child', AKRON_E2E_PLATFORM: plat } });
    assert.strictEqual(a.status, 2, plat);
    assert.match(a.stderr, /never runs under node --test/);
    const env = { ...process.env, AKRON_E2E_PLATFORM: plat };
    delete env.NODE_TEST_CONTEXT; delete env.AKRON_E2E;
    const b = spawnSync(process.execPath, [run], { encoding: 'utf8', env });
    assert.strictEqual(b.status, 2, plat);
    assert.match(b.stderr, /Start it on purpose/);
  }
  const env = { ...process.env, AKRON_E2E_PLATFORM: 'linux' };
  delete env.NODE_TEST_CONTEXT;
  const list = spawnSync(process.execPath, [run, '--list'], { encoding: 'utf8', env });
  assert.strictEqual(list.status, 0);
  assert.match(list.stdout, /computer-use .*skipped on linux: reads macOS Calculator/);
});

test('CI installs the right build for the runner: zip on macOS, silent NSIS on Windows, AppImage on Linux', async () => {
  const ci = await import(path.join(ROOT, 'e2e', 'ci', 'install-app.mjs'));
  const files = ['AkronCode-1.7.86-arm64.zip', 'AkronCode-1.7.86-arm64.dmg', 'AkronCode-1.7.86-x64.zip', 'AkronBrowserBot-1.6.18.zip',
    'AkronCode-1.7.86-win-setup-x64.exe', 'AkronCode-1.7.86-win-setup-arm64.exe', 'AkronCode-1.7.86-win-portable-x64.exe',
    'AkronCode-1.7.86-linux-x86_64.AppImage', 'AkronCode-1.7.86-linux-arm64.AppImage', 'AkronCode-1.7.86-linux-x64.tar.gz', 'AkronCode-1.7.86-linux-amd64.deb'];
  assert.strictEqual(ci.pickInstaller(files, 'darwin', 'arm64'), 'AkronCode-1.7.86-arm64.zip');
  assert.strictEqual(ci.pickInstaller(files, 'darwin', 'x64'), 'AkronCode-1.7.86-x64.zip');
  assert.strictEqual(ci.pickInstaller(files, 'win32', 'x64'), 'AkronCode-1.7.86-win-setup-x64.exe');
  assert.strictEqual(ci.pickInstaller(files, 'win32', 'arm64'), 'AkronCode-1.7.86-win-setup-arm64.exe');
  assert.strictEqual(ci.pickInstaller(files, 'linux', 'x64'), 'AkronCode-1.7.86-linux-x86_64.AppImage');
  assert.strictEqual(ci.pickInstaller(files, 'linux', 'arm64'), 'AkronCode-1.7.86-linux-arm64.AppImage');
  assert.strictEqual(ci.pickInstaller(['notes.txt'], 'linux', 'x64'), null);

  const mac = ci.installPlan('darwin', '/a/AkronCode-1.7.86-arm64.zip', { tmp: '/t' });
  assert.strictEqual(mac.appPath, '/Applications/Akron Code.app');
  assert.ok(mac.steps.some((s) => s.cmd === '/bin/rm' && s.args.includes('/Applications/Akron Code.app')), 'the old app is deleted, never moved to the Trash');
  assert.ok(mac.steps.some((s) => s.cmd === '/usr/bin/ditto' && s.args[0] === '-x'));
  const win = ci.installPlan('win32', 'C:\\a\\setup.exe', { localAppData: 'C:\\L' });
  assert.deepStrictEqual(win.steps.at(-1), { cmd: 'C:\\a\\setup.exe', args: ['/S'] });
  assert.strictEqual(win.appPath, 'C:\\L\\Programs\\Akron Code\\Akron Code.exe');
  const lin = ci.installPlan('linux', '/a/x.AppImage', { home: '/home/r' });
  assert.strictEqual(lin.appPath, '/home/r/.local/opt/akron-e2e/AkronCode.AppImage');
  assert.strictEqual(lin.env.APPIMAGE_EXTRACT_AND_RUN, '1');
  assert.ok(lin.steps.some((s) => s.cmd === 'chmod' && s.args[0] === '755'));
});

function jobBlock(wf, name) {
  const start = wf.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, `job ${name}`);
  const next = wf.slice(start + 3).search(/\n  [a-z][a-z0-9-]*:\n/);
  return next < 0 ? wf.slice(start) : wf.slice(start, start + 3 + next);
}

const ciFiles = [['.github', 'workflows', 'build-desktop.yml'], ['.github', 'release-runner', 'build.yml']].filter((p) => fs.existsSync(path.join(ROOT, ...p)));
test('CI: the robot gates the release on three self-hosted runners, only when E2E_GATE is on', () => {
  for (const f of ciFiles) {
    const wf = read(...f);
    const e2e = jobBlock(wf, 'e2e');
    assert.match(e2e, /needs: package/);
    assert.match(e2e, /vars\.E2E_GATE == 'on'/, f.join('/'));
    assert.match(e2e, /runs-on: \[self-hosted, '\$\{\{ matrix\.label \}\}'\]/);
    for (const label of ['akron-e2e-macos', 'akron-e2e-windows', 'akron-e2e-linux']) assert.match(e2e, new RegExp(`label: ${label}`));
    assert.match(e2e, /node e2e\/ci\/install-app\.mjs e2e-artifacts/);
    assert.match(e2e, /AKRON_E2E: '1'/);
    assert.match(e2e, /node e2e\/robot\/run\.mjs \$\{\{ vars\.E2E_AI != 'on' && '--no-ai' \|\| '' \}\}/);
    assert.match(e2e, /name: akron-e2e-report-\$\{\{ matrix\.platform \}\}[\s\S]*if: always\(\)|if: always\(\)[\s\S]*name: akron-e2e-report/);
    // The publishing job waits for the robot when the gate is on, and only then.
    const pub = jobBlock(wf, f[1] === 'workflows' ? 'release' : 'bundle');
    assert.match(pub, /needs: \[package, e2e\]/);
    assert.match(pub, /!cancelled\(\)/);
    assert.match(pub, /needs\.package\.result == 'success'/);
    assert.match(pub, /needs\.e2e\.result == 'success' \|\| \(needs\.e2e\.result == 'skipped' && vars\.E2E_GATE != 'on'\)/);
    // Only the installers are fetched for publishing (not the robot reports or the Linux repository).
    assert.match(pub, /pattern: akron-code-\*/);
  }
});

test('the robot README documents the runners and the gate switch', () => {
  const md = read('e2e', 'README.md');
  for (const s of ['akron-e2e-macos', 'akron-e2e-windows', 'akron-e2e-linux', 'E2E_GATE', 'E2E_AI', 'UI Automation', 'AT-SPI', 'xdotool', '--force-renderer-accessibility']) {
    assert.ok(md.includes(s), s);
  }
});
