'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The chat's environment picker and the sidebar's Run elsewhere list dev containers and WSL distros
// (1.8.1; src/utils/envSwitch.js, src/components/chat/EnvExecRows.jsx): the rows, their labels and icons,
// the switch plumbing (a dev container is brought up for its folder first; WSL is set directly), and main
// then running the agent's shell inside (electron/exec-env.js). No docker or wsl.exe runs here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const esm = () => import(path.join(ROOT, 'src', 'utils', 'envSwitch.js'));
const sidebar = () => import(path.join(ROOT, 'src', 'components', 'sidebar', 'sidebarView.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-envpick-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(tmp, 'environments.json');
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });

const proj = path.join(tmp, 'web-app');
const state = (active = { kind: 'local' }) => ({
  active,
  sshProfiles: [],
  remoteProfiles: [],
  sshConfigHosts: [],
  containers: [
    { id: 'dc_aaa', label: 'Web app', folder: proj, cli: 'docker', workspaceFolder: '/workspaces/web-app', containerId: 'c1', cliPath: '/usr/local/bin/docker' },
    { id: 'dc_bbb', label: '', folder: path.join(tmp, 'api'), cli: 'podman', workspaceFolder: '/work' },
    { id: 'dc_aaa', label: 'dup', folder: proj },
    { id: 'dc_nofolder', label: 'x' },
  ],
  wsl: { available: true, distros: [{ name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true }, { name: 'Debian', state: 'Stopped', version: 2 }, { name: 'Ubuntu-24.04' }] },
});

test('containerChoices: one row per saved dev container, labelled, with Docker/Podman and the mapping', async () => {
  const m = await esm();
  assert.deepEqual(m.containerChoices(null), []);
  const rows = m.containerChoices(state({ kind: 'container', id: 'dc_bbb' }));
  assert.deepEqual(rows.map((r) => [r.kind, r.id, r.label, r.sub, r.icon, r.on]), [
    ['container', 'dc_aaa', 'Web app', 'Docker · web-app → /workspaces/web-app', 'Box', false],
    ['container', 'dc_bbb', 'api', 'Podman · api → /work', 'Box', true],
  ]);
  assert.equal(rows[0].cwd, proj, 'the chat keeps the project folder on this computer');
});

test('wslChoices: distros only when WSL is available (Windows), once each, with version, state, default', async () => {
  const m = await esm();
  assert.deepEqual(m.wslChoices({ wsl: { available: false, distros: [{ name: 'Ubuntu' }] } }), [], 'not on macOS / Linux');
  const rows = m.wslChoices(state({ kind: 'wsl', id: 'Debian' }));
  assert.deepEqual(rows.map((r) => [r.kind, r.id, r.label, r.sub, r.icon, r.on]), [
    ['wsl', 'Ubuntu-24.04', 'Ubuntu-24.04', 'WSL 2 · Running · default', 'CommandLinePrompt', false],
    ['wsl', 'Debian', 'Debian', 'WSL 2 · Stopped', 'CommandLinePrompt', true],
  ]);
});

test('icons and remote-files rule: a container or WSL keeps this computer\'s folder', async () => {
  const m = await esm();
  assert.deepEqual(['local', 'ssh', 'remote', 'container', 'wsl'].map(m.envIcon), ['Window', 'CommandLine', 'Globe', 'Box', 'CommandLinePrompt']);
  assert.equal(m.filesAreRemote({ kind: 'ssh' }), true);
  assert.equal(m.filesAreRemote({ kind: 'remote' }), true);
  assert.equal(m.filesAreRemote({ kind: 'container' }), false);
  assert.equal(m.filesAreRemote({ kind: 'wsl' }), false);
  assert.equal(m.filesAreRemote(null), false);
});

test('Run elsewhere (sidebar) lists dev containers and WSL distros after SSH hosts and servers', async () => {
  const v = await sidebar();
  const list = v.envChoices(state({ kind: 'wsl', id: 'Ubuntu-24.04' }));
  assert.deepEqual(list.map((e) => [e.kind, e.id, e.on]), [
    ['local', null, false],
    ['container', 'dc_aaa', false],
    ['container', 'dc_bbb', false],
    ['wsl', 'Ubuntu-24.04', true],
    ['wsl', 'Debian', false],
  ]);
});

test('envSwitchPlan: a dev container is brought up for its folder; the rest are set directly', async () => {
  const m = await esm();
  const st = state();
  assert.deepEqual(m.envSwitchPlan({ kind: 'container', id: 'dc_aaa' }, st), { action: 'up', cwd: proj });
  assert.equal(m.envSwitchPlan({ kind: 'container', id: 'gone' }, st).action, 'error');
  assert.deepEqual(m.envSwitchPlan({ kind: 'wsl', id: 'Debian' }, st), { action: 'set', spec: { kind: 'wsl', id: 'Debian', cwd: '' } });
  assert.deepEqual(m.envSwitchPlan({ kind: 'local', id: 'x' }, st), { action: 'set', spec: { kind: 'local' } });
  assert.deepEqual(m.envSwitchPlan(null, st), { action: 'set', spec: { kind: 'local' } });
});

test('switchEnvironmentTo: devcontainerUp for a container, envSetActive for WSL; errors come back plainly', async () => {
  const m = await esm();
  const calls = [];
  const after = state({ kind: 'container', id: 'dc_aaa', label: 'Dev container: Web app', cwd: proj });
  const api = {
    envSetActive: async (spec) => { calls.push(['set', spec]); return { ok: true, active: { kind: spec.kind, id: spec.id, label: `WSL: ${spec.id}`, cwd: '' }, state: state({ kind: spec.kind, id: spec.id }) }; },
    devcontainerUp: async (p) => { calls.push(['up', p]); return { ok: true, label: 'Web app', active: after.active }; },
    envGetState: async () => after,
  };
  const r1 = await m.switchEnvironmentTo({ kind: 'container', id: 'dc_aaa' }, { api, st: state() });
  assert.deepEqual(calls.shift(), ['up', { cwd: proj }]);
  assert.equal(r1.ok, true);
  assert.equal(r1.active.kind, 'container');
  assert.equal(r1.active.cwd, proj);
  assert.equal(r1.state, after);
  const r2 = await m.switchEnvironmentTo({ kind: 'wsl', id: 'Debian' }, { api, st: state() });
  assert.deepEqual(calls.shift(), ['set', { kind: 'wsl', id: 'Debian', cwd: '' }]);
  assert.equal(r2.active.label, 'WSL: Debian');
  // Docker down: the error from devcontainerUp, nothing activated.
  const down = { ...api, devcontainerUp: async () => ({ ok: false, error: 'Docker is installed but not running.' }) };
  assert.deepEqual(await m.switchEnvironmentTo({ kind: 'container', id: 'dc_aaa' }, { api: down, st: state() }), { ok: false, error: 'Docker is installed but not running.' });
  assert.equal((await m.switchEnvironmentTo({ kind: 'container', id: 'nope' }, { api, st: state() })).ok, false);
  assert.equal((await m.switchEnvironmentTo({ kind: 'wsl', id: 'x' }, { api: null })).ok, false);
  assert.equal(calls.length, 0);
  // No state given (the sidebar): it is asked from main; onStarting is called before the container comes up.
  const seen = [];
  const r3 = await m.switchEnvironmentTo({ kind: 'container', id: 'dc_aaa' }, { api: { ...api, envGetState: async () => { seen.push('state'); return state(); } }, onStarting: () => seen.push('starting') });
  assert.equal(r3.ok, true);
  assert.deepEqual(seen, ['state', 'starting', 'state']);
  assert.deepEqual(calls.shift(), ['up', { cwd: proj }]);
});

test('main: a picked container or WSL distro becomes active and the agent\'s shell runs inside it', () => {
  const environments = require('../electron/environments');
  const execEnv = require('../electron/exec-env');
  const wsl = require('../electron/wsl-env');
  environments.saveContainerProfile({ id: 'dc_aaa', label: 'Web app', folder: proj, containerId: 'c0ffee', cli: 'docker', cliPath: '/usr/local/bin/docker', workspaceFolder: '/workspaces/web-app', user: 'node', remoteEnv: { A: '1' } });
  const r = environments.setActive({ kind: 'container', id: 'dc_aaa' });
  assert.equal(r.ok, true);
  assert.equal(r.active.cwd, proj);
  assert.equal(environments.isRemoteActive(), false, 'files stay local');
  const w = execEnv.active();
  assert.equal(w.kind, 'container');
  const { bin, args } = w.commandArgv('npm test', path.join(proj, 'src'));
  assert.equal(bin, '/usr/local/bin/docker');
  assert.deepEqual(args, ['exec', '-i', '-u', 'node', '-e', 'A=1', '-w', '/workspaces/web-app/src', 'c0ffee', 'sh', ...require('../electron/devcontainer').loginShellArgv('npm test')]);
  wsl._setProbe({ available: () => true, exePath: () => 'C:\\Windows\\System32\\wsl.exe', listSync: () => [{ name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true }] });
  try {
    assert.equal(environments.setActive({ kind: 'wsl', id: 'Ubuntu-24.04' }).ok, true);
    const ww = execEnv.active();
    assert.equal(ww.kind, 'wsl');
    assert.equal(ww.label, 'WSL: Ubuntu-24.04');
    assert.equal(environments.getState().wsl.distros[0].name, 'Ubuntu-24.04', 'the picker gets the distros from getState');
    assert.equal(environments.setActive({ kind: 'wsl', id: 'Nope' }).ok, false);
  } finally {
    wsl._setProbe(null);
    environments.setActive({ kind: 'local' });
  }
  assert.equal(execEnv.active(), null);
});

test('picker rows render: Dev Containers always (with a way to set one up), WSL only when available', async () => {
  const esbuild = require('esbuild');
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const out = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'components', 'chat', 'EnvExecRows.jsx')],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.js': 'jsx', '.jsx': 'jsx', '.json': 'json', '.svg': 'text' }, logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const { EnvExecRows } = mod.exports;
  const html = (props) => renderToStaticMarkup(React.createElement(EnvExecRows, { onToggle() {}, onPick() {}, ...props }));
  const closed = html({ envState: state(), openKind: '' });
  assert.match(closed, /Dev Containers/);
  assert.match(closed, /Runs inside the project&#x27;s container/);
  assert.match(closed, /data-testid="env-wsl"/);
  assert.doesNotMatch(closed, /env-flyout/);
  const dcOpen = html({ envState: state({ kind: 'container', id: 'dc_aaa' }), openKind: 'container' });
  assert.match(dcOpen, /Web app/);
  assert.match(dcOpen, /Docker · web-app → \/workspaces\/web-app/);
  assert.match(dcOpen, /Set up a dev container…/);
  assert.equal((dcOpen.match(/data-testid="env-container-row"/g) || []).length, 2);
  const wslOpen = html({ envState: state(), openKind: 'wsl' });
  assert.match(wslOpen, /WSL Distros/);
  assert.match(wslOpen, /Ubuntu-24\.04/);
  const mac = html({ envState: { ...state(), wsl: { available: false, distros: [] }, containers: [] }, openKind: '' });
  assert.doesNotMatch(mac, /env-wsl/);
  assert.match(mac, /Set one up in Settings › Environments/);
});

test('wired: the composer picker, App\'s switch, the sidebar and the cwd bar', () => {
  const wv = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(wv, /import \{ EnvExecRows \} from '\.\/EnvExecRows\.jsx';/);
  assert.match(wv, /<EnvExecRows\s+envState=\{envState\}\s+openKind=\{execOpen\}/);
  assert.match(wv, /<Icon name=\{envIcon\(active\.kind\)\} size=\{12\} \/>/);
  const app = read('src', 'App.jsx');
  assert.match(app, /const r = await switchEnvironmentTo\(spec, \{ api: window\.autobot, onStarting: \(\) => setNotice\('Starting the dev container…'\) \}\);/);
  assert.match(read('src', 'utils', 'appHelpers.jsx'), /export \{ switchEnvironmentTo \} from '\.\/envSwitch\.js';/);
  const sb = read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx');
  assert.match(sb, /env\.kind === 'container'\s*\? await switchEnvironmentTo\(\{ kind: 'container', id: env\.id \}, \{ api: window\.autobot \}\)/);
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /\{!filesAreRemote\(envState && envState\.active\) \? \(/);
});
