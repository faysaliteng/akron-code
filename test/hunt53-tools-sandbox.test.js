'use strict';
require('./helpers/seal-home');
// Hunt 53: the file tools and the OS sandbox (tools.js, sandbox.js, os-sandbox.js, tool-bridge.js, bridge-turn.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tools = require('../electron/tools');
const sandbox = require('../electron/sandbox');
const osSandbox = require('../electron/os-sandbox');
const store = require('../electron/store');
const bridge = require('../electron/tool-bridge');
const bridgeTurn = require('../electron/bridge-turn');
const permissions = require('../electron/permissions');

const home = os.homedir();
const autobot = path.resolve(process.env.AUTOBOT_HOME || path.join(home, '.autobot'));
const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt53-ws-')));
fs.writeFileSync(path.join(ws, 'plain.txt'), 'hello\nworld\n');
process.on('exit', () => { try { fs.rmSync(ws, { recursive: true, force: true }); } catch (_) {} });
const posix = process.platform !== 'win32';

function withSettings(settings, fn) {
  const real = store.getSettings;
  store.getSettings = () => settings;
  try { return fn(); } finally { store.getSettings = real; }
}
async function withSettingsAsync(settings, fn) {
  const real = store.getSettings;
  store.getSettings = () => settings;
  try { return await fn(); } finally { store.getSettings = real; }
}

// ── 1. read_file and the other readers refuse a device instead of hanging ──────────────────────────
test('read_file refuses a character device at once (a normal file still reads)', { skip: !posix }, async () => {
  const t0 = Date.now();
  const out = await tools.executors.read_file({ path: '/dev/null' });
  assert.ok(Date.now() - t0 < 2000, 'answered without blocking');
  assert.match(String(out), /character device, not a regular file/);
  const ok = await tools.executors.read_file({ path: path.join(ws, 'plain.txt') });
  assert.match(String(ok), /hello/);
  // directories keep their own message
  assert.match(String(await tools.executors.read_file({ path: ws })), /is a directory/);
});

test('edit_file, multi_edit, grep and notebook_read refuse a device too', { skip: !posix }, async () => {
  const mt = new Map();
  assert.match(String(await tools.executors.edit_file({ path: '/dev/null', old_string: 'a', new_string: 'b', _readMtimes: mt })), /not a regular file/);
  assert.match(String(await tools.executors.multi_edit({ path: '/dev/null', edits: [{ old_string: 'a', new_string: 'b' }], _readMtimes: mt })), /not a regular file/);
  assert.match(String(await tools.executors.grep({ pattern: 'x', path: '/dev/null' })), /not a regular file/);
  assert.match(String(await tools.executors.notebook_read({ notebook_path: '/dev/null' })), /not a regular file/);
});

// ── 2. Seatbelt: ~ expansion, globs as regex rules, link variants for denyWrite ────────────────────
test('Seatbelt profile expands ~ in denyRead/denyWrite and turns a glob into a regex rule', () => {
  const sb = osSandbox.buildSeatbeltProfile({ cwd: ws, profile: 'workspace-write', denyRead: ['~/secret', '~/keys/*.pem'], denyWrite: ['~/outbox', '$HOME/drop/**'] });
  assert.ok(sb.includes(`(deny file-read* (subpath "${path.join(home, 'secret')}"))`), 'denyRead ~ expanded');
  assert.ok(!sb.includes('~/'), 'no literal ~ left in the profile: ' + sb);
  assert.ok(!sb.includes(path.join(ws, '~')), 'never resolved against the project folder');
  assert.ok(sb.includes(`(deny file-read* (regex #"^${path.join(home, 'keys')}/[^/]*\\.pem$"))`), 'glob is a regex rule: ' + sb);
  assert.ok(!sb.includes('*.pem"'), 'glob is not a literal subpath');
  assert.ok(sb.includes(`(deny file-write* (subpath "${path.join(home, 'outbox')}"))`), 'denyWrite ~ expanded');
  assert.ok(sb.includes(`(deny file-write* (regex #"^${path.join(home, 'drop')}(/.*)?$"))`), '$HOME and /** handled');
});

test('Seatbelt denyWrite covers the link-resolved variant of a path', { skip: !posix }, () => {
  const realDir = path.join(ws, 'realdir');
  fs.mkdirSync(realDir, { recursive: true });
  const link = path.join(ws, 'link');
  fs.symlinkSync(realDir, link);
  const sb = osSandbox.buildSeatbeltProfile({ cwd: ws, profile: 'workspace-write', denyWrite: [link], denyRead: [link] });
  assert.ok(sb.includes(`(deny file-write* (subpath "${link}"))`));
  assert.ok(sb.includes(`(deny file-write* (subpath "${fs.realpathSync(realDir)}"))`), 'the real folder is denied too');
  assert.ok(sb.includes(`(deny file-read* (subpath "${fs.realpathSync(realDir)}"))`));
});

test('globToRegexSource escapes regex characters and never emits a raw quote', () => {
  const src = osSandbox.globToRegexSource('/a/b.c/x(1)+"y"/*.key');
  assert.equal(src, '^/a/b\\.c/x\\(1\\)\\+.y./[^/]*\\.key$');
  assert.ok(new RegExp(src).test('/a/b.c/x(1)+"y"/id.key'));
  assert.ok(!new RegExp(src).test('/a/bXc/x(1)+"y"/id.key'));
});

// ── 3. Linux: an enabled sandbox with no saved profile still uses bwrap when it is installed ───────
test('wrapShell on Linux with sandbox.enabled and no profile builds the bwrap wrapper when bwrap works', () => {
  fs.mkdirSync(path.join(home, 'secret'), { recursive: true });
  const settings = { sandbox: { enabled: true, filesystem: { denyRead: ['~/secret'], denyWrite: [] } } };
  const haveBwrap = (file) => { if (file === 'which') return '/usr/bin/bwrap\n'; return ''; };
  withSettings(settings, () => {
    const w = sandbox.wrapShell('echo hi', { cwd: ws, _platform: 'linux', _probe: { exec: haveBwrap, fresh: true } });
    assert.equal(w.sandboxed, true);
    assert.equal(w.backend, 'bubblewrap');
    assert.equal(w.file, 'bwrap');
    const i = w.args.indexOf('--tmpfs', w.args.indexOf('--tmpfs') + 1);
    assert.ok(w.args.includes(path.join(home, 'secret')), 'denyRead ~ is enforced through bwrap: ' + w.args.join(' '));
    assert.ok(i > 0);
    for (const f of ['--unshare-pid', '--die-with-parent', '--new-session']) assert.ok(w.args.includes(f), f);
  });
  const noBwrap = () => { throw new Error('not found'); };
  withSettings(settings, () => {
    const w = sandbox.wrapShell('echo hi', { cwd: ws, _platform: 'linux', _probe: { exec: noBwrap, fresh: true } });
    assert.equal(w.sandboxed, false);
    assert.ok(w.note, 'says it ran unsandboxed');
  });
  // the policy that applies is the same as the saved-profile path: a home cwd is refused
  withSettings(settings, () => {
    assert.throws(() => sandbox.wrapShell('echo hi', { cwd: home, _platform: 'linux', _probe: { exec: haveBwrap, fresh: true } }), { code: 'SANDBOX_CWD_TOO_BROAD' });
  });
});

// ── 4. bwrap: pid namespace, die with parent, own session; globs mounted over ──────────────────────
test('buildBwrapArgs isolates pids and expands deny globs to the files that exist', () => {
  const keys = path.join(home, 'keys');
  const outbox = path.join(home, 'outbox');
  const present = new Set([keys, path.join(keys, 'a.pem'), path.join(keys, 'readme.md'), outbox, path.join(outbox, 'n.txt'), path.join(outbox, 'sub'), path.join(outbox, 'sub', 'deep.txt')]);
  const dirs = new Set([keys, outbox, path.join(outbox, 'sub')]);
  const tree = {
    [keys]: [{ name: 'a.pem', dir: false }, { name: 'readme.md', dir: false }],
    [outbox]: [{ name: 'n.txt', dir: false }, { name: 'sub', dir: true }],
    [path.join(outbox, 'sub')]: [{ name: 'deep.txt', dir: false }],
  };
  const args = osSandbox.buildBwrapArgs('true', {
    cwd: ws, profile: 'workspace-write',
    denyRead: ['~/keys/*.pem'], denyWrite: ['~/outbox/**/*.txt'],
    exists: (p) => present.has(p) || fs.existsSync(p), isDir: (p) => dirs.has(p), readdir: (d) => tree[d] || [],
  });
  const procAt = args.indexOf('--proc');
  assert.ok(procAt >= 0);
  for (const f of ['--unshare-pid', '--die-with-parent', '--new-session']) assert.ok(args.includes(f), f);
  const pairs = []; for (let i = 0; i < args.length - 2; i++) pairs.push(args.slice(i, i + 3).join(' '));
  assert.ok(pairs.includes(`--ro-bind /dev/null ${path.join(keys, 'a.pem')}`), 'matched key hidden: ' + args.join(' '));
  assert.ok(!args.includes(path.join(keys, 'readme.md')), 'unmatched sibling untouched');
  assert.ok(!args.includes(keys), 'the parent folder itself is not hidden');
  assert.ok(pairs.includes(`--ro-bind ${path.join(outbox, 'n.txt')} ${path.join(outbox, 'n.txt')}`), 'denyWrite glob match read-only');
  assert.ok(pairs.includes(`--ro-bind ${path.join(outbox, 'sub', 'deep.txt')} ${path.join(outbox, 'sub', 'deep.txt')}`), '** reaches nested files');
  assert.equal(args[args.length - 1], 'true');
});

// ── 5. the bridge applies deny rules and Plan mode like the main loop ─────────────────────────────
const call = (name, args = {}) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
// runTool as main.js wires it: tools.gateToolCall runs on the context the bridge built, then the tool.
const gatedRunTool = (ran) => async (n, a, ctx) => { const g = await tools.gateToolCall(n, a, ctx); if (!g.ok) return g.result; ran.push(n); return 'RAN'; };

test('a tool listed in permissions.deny is refused through the bridge', async () => {
  const realLoad = permissions.loadPermissions;
  permissions.loadPermissions = () => ({ allow: [], deny: ['ext_browser', 'GenerateImage'], ask: [], customRules: [], additionalDirectories: [], sources: [], raw: {} });
  try {
    const ran = [];
    const out = await bridge.handleRpc(call('ext_browser', { action: 'click' }), { runTool: gatedRunTool(ran), cwd: ws });
    assert.equal(out.result.isError, true);
    assert.match(out.result.content[0].text, /Blocked: ext_browser/);
    assert.deepEqual(ran, []);
    const ok = await bridge.handleRpc(call('browser_snapshot', {}), { runTool: gatedRunTool(ran), cwd: ws });
    assert.equal(ok.result.isError, false);
    assert.deepEqual(ran, ['browser_snapshot']);
  } finally { permissions.loadPermissions = realLoad; }
});

test('Plan mode in the bound chat refuses a changing tool through the bridge, read-only ones pass', async () => {
  const unbind = bridge.bindApprover('hunt53-plan', async () => true, ws, { convId: 'conv53plan', permissionMode: 'plan' });
  try {
    const ran = [];
    const deps = { runTool: gatedRunTool(ran), cwd: ws, conv: 'conv53plan' };
    const out = await bridge.handleRpc(call('ext_browser', { action: 'click' }), deps);
    assert.equal(out.result.isError, true);
    assert.match(out.result.content[0].text, /Plan mode/);
    const img = await bridge.handleRpc(call('GenerateImage', { prompt: 'x' }), deps);
    assert.match(img.result.content[0].text, /Plan mode/);
    const ok = await bridge.handleRpc(call('browser_snapshot', {}), deps);
    assert.equal(ok.result.isError, false);
    assert.deepEqual(ran, ['browser_snapshot']);
  } finally { unbind(); }
  // the same gate for a write tool: only the plan file may be written
  const check = bridgeTurn.makeCheckDeny(ws, 'plan');
  assert.match(String(check('Write', { path: 'src/a.js' })), /Plan mode: source files are read-only/);
  assert.equal(check('Write', { path: 'PLAN.md' }), null);
  assert.equal(check('Read', { path: 'src/a.js' }), null);
  assert.equal(bridgeTurn.makeCheckDeny(ws, 'auto')('Write', { path: 'src/a.js' }), null);
});

test('the bridge hands the chat approver to changing tools in the asking modes, once per call', async () => {
  let asked = 0;
  const approve = async () => { asked += 1; return true; };
  // Auto: the main loop runs changing tools without a card, so no approveTool is attached.
  assert.equal(bridgeTurn.toolContext({ permissionMode: 'auto' }, ws, { approve }).approveTool, undefined);
  assert.equal(typeof bridgeTurn.toolContext({ permissionMode: 'ask' }, ws, { approve }).approveTool, 'function');
  assert.equal(typeof bridgeTurn.toolContext(null, ws).checkDeny, 'function', 'deny rules apply with no chat bound too');
  const unbind = bridge.bindApprover('hunt53-ask', approve, ws, { convId: 'conv53ask', permissionMode: 'ask' });
  try {
    const ran = [];
    const out = await bridge.handleRpc(call('CreateCustomTool', { name: 'x' }), { runTool: gatedRunTool(ran), cwd: ws, conv: 'conv53ask' });
    assert.equal(out.result.isError, false);
    assert.deepEqual(ran, ['CreateCustomTool']);
    assert.equal(asked, 1, 'the bridge gate asked; the tool context did not ask again');
    asked = 0;
    const img = await bridge.handleRpc(call('GenerateImage', { prompt: 'x' }), { runTool: gatedRunTool(ran), cwd: ws, conv: 'conv53ask' });
    assert.equal(img.result.isError, false);
    assert.equal(asked, 1, 'a changing tool outside the bridge gate is asked about in Ask mode');
  } finally { unbind(); }
});

// ── 6. a link under spills no longer bypasses denyRead ────────────────────────────────────────────
test('isReadAllowed: a symlink under ~/.autobot/spills to a denied file is refused; a real spill stays readable', { skip: !posix }, async () => {
  const secretDir = path.join(home, 'secret53');
  fs.mkdirSync(secretDir, { recursive: true });
  const secret = path.join(secretDir, 'token.txt');
  fs.writeFileSync(secret, 'shh');
  const spills = path.join(autobot, 'spills');
  fs.mkdirSync(spills, { recursive: true });
  const link = path.join(spills, 'looks-like-a-spill.txt');
  try { fs.unlinkSync(link); } catch (_) {}
  fs.symlinkSync(secret, link);
  const spill = path.join(spills, 'real-spill.txt');
  fs.writeFileSync(spill, 'big tool output');
  const settings = { sandbox: { enabled: true, filesystem: { denyRead: [secretDir], denyWrite: [], allowRead: [ws], allowManagedReadPathsOnly: false } } };
  await withSettingsAsync(settings, async () => {
    const viaLink = sandbox.isReadAllowed(link);
    assert.notEqual(viaLink, true);
    assert.match(viaLink.reason, /denied by policy/);
    assert.equal(sandbox.isReadAllowed(spill), true, 'a real spill file is readable even under an allow-list');
    assert.equal(sandbox.isReadAllowed(path.join(ws, 'plain.txt')), true, 'the project stays readable');
    assert.notEqual(sandbox.isReadAllowed(secret), true);
    // and the Read tool follows the verdict
    assert.match(String(await tools.executors.read_file({ path: link })), /denied by policy/);
  });
});

// ── 7. Windows fallback: the folder is a single-quoted PowerShell literal ──────────────────────────
test('Windows policy fallback quotes the cwd as a single-quoted literal (no $ expansion)', () => {
  const w = osSandbox.wrapWithProfile('dir', { cwd: "C:\\Users\\x\\$proj\\it's", profile: 'read-only', platform: 'win32' });
  if (w.backend !== 'powershell-policy') return; // the low-integrity helper is compiled here: that path has no string wrapping
  const text = w.args[w.args.length - 1];
  assert.match(text, /Set-Location -LiteralPath '[^"]*\$proj[^"]*it''s' -ErrorAction Stop; try \{ [^"]* \} catch \{\}; dir\n;if \(-not \$\?\)/, text); // the UTF-8 line (fix65) comes before the command
  assert.ok(!/-LiteralPath "/.test(text), 'never a double-quoted path');
});
