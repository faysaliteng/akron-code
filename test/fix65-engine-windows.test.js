'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Version 1.8.65, Windows: shell output arrives as UTF-8, `command 2>&1` is not cut off at the first line on
// stderr, and the strip behind the window buttons has the look of the page with theme Auto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ELECTRON = path.join(__dirname, '..', 'electron');
const src = (rel) => fs.readFileSync(path.join(ELECTRON, rel), 'utf8');
const END = require('../electron/win-sandbox').PS_END; // passes the exit code on (test/fix65-windows-vm.test.js)
const UTF8 = 'try { [Console]::OutputEncoding = $OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}; ';

test('PowerShell commands start with the UTF-8 line; `using` and `param` stay first', () => {
  const { psUtf8 } = require('../electron/win-sandbox');
  assert.equal(psUtf8('Get-ChildItem'), UTF8 + 'Get-ChildItem' + END);
  assert.ok(!UTF8.includes('"'), 'nothing in it needs quoting on the command line');
  for (const s of ['using namespace System.IO\n[File]::Exists("x")', 'param($a) $a', '  [CmdletBinding()] param()']) assert.equal(psUtf8(s), s + END);
  assert.equal(psUtf8('$using = 1'), UTF8 + '$using = 1' + END);
});

test('Bash on Windows: the same line with the sandbox off, with full access and without the helper', () => {
  const sandbox = require('../electron/sandbox');
  const osb = require('../electron/os-sandbox');
  const off = sandbox.wrapShell('git fetch 2>&1', { _platform: 'win32' });
  assert.equal(off.file, 'powershell.exe');
  assert.equal(off.args[off.args.length - 1], UTF8 + 'git fetch 2>&1' + END);
  const full = osb.wrapWithProfile('dir', { platform: 'win32', profile: 'full-access', cwd: os.tmpdir() });
  assert.equal(full.args[full.args.length - 1], UTF8 + 'dir' + END);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fix65-o'k-"));
  try {
    const low = osb.wrapWithProfile('git fetch 2>&1', { platform: 'win32', cwd });
    const script = low.sandboxed ? '' : low.args[low.args.length - 1];
    if (script) assert.equal(script, `$ProgressPreference='SilentlyContinue'; Set-Location -LiteralPath '${path.resolve(cwd).replace(/'/g, "''")}' -ErrorAction Stop; ${UTF8}git fetch 2>&1${END}`);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('no general ErrorActionPreference Stop around the user\'s command', () => {
  const ws = require('../electron/win-sandbox');
  const line = ws.encodedPowerShell('npm install 2>&1');
  assert.ok(line.includes(`"$ProgressPreference='SilentlyContinue'; `));
  const script = Buffer.from(/FromBase64String\('([^']+)'\)/.exec(line)[1], 'base64').toString('utf16le');
  assert.equal(script, `${UTF8}npm install 2>&1${END}`);
  for (const f of ['win-sandbox.js', 'os-sandbox.js']) assert.ok(!/`\$ErrorActionPreference='Stop'/.test(src(f)), f);
});

test('every place that starts PowerShell with a command of the user or the agent uses the line', () => {
  for (const f of ['sandbox.js', 'os-sandbox.js', 'tools.js', 'parity.js', 'hooks.js', 'customtools.js']) {
    const starts = src(f).split('\n').filter((l) => /'-NoProfile'.*'-Command', /.test(l) && !/, wrapped\]/.test(l));
    assert.ok(starts.length, f);
    for (const l of starts) assert.match(l, /'-Command', require\('\.\/win-sandbox'\)\.psUtf8\(/, `${f}: ${l.trim()}`);
  }
});

test('theme Auto: the strip behind the window buttons follows the computer, also when it switches', () => {
  const main = src('main.js');
  const fns = main.slice(main.indexOf('function isLightTheme('), main.indexOf("const sandbox = require('./sandbox');"));
  const nativeTheme = { shouldUseDarkColors: false };
  const overlay = vm.runInNewContext(`${fns}\nwinTitleBarOverlay`, { nativeTheme });
  assert.equal(overlay('auto').color, '#f8f8fa');
  assert.equal(overlay('auto').symbolColor, '#1f1f24');
  assert.equal(overlay('dark').color, '#18181c');
  assert.equal(overlay(undefined).color, '#18181c', 'no saved theme: the page is dark');
  nativeTheme.shouldUseDarkColors = true;
  assert.equal(overlay('auto').color, '#18181c');
  assert.equal(overlay('light').color, '#f8f8fa');
  assert.match(main, /backgroundColor: isLightTheme\(initTheme\) \? '#ffffff' : '#131316'/);

  // The handler, run with a fake window: it repaints for Auto only.
  const from = main.indexOf("if (process.platform === 'win32') nativeTheme.on('updated'");
  const handler = main.slice(from, main.indexOf('\n  });\n', from) + 6);
  const painted = [];
  let onUpdated = null;
  let theme = 'auto';
  const ctx = {
    process: { platform: 'win32' }, store: { getSettings: () => ({ theme }) },
    nativeTheme: { shouldUseDarkColors: false, on: (name, fn) => { if (name === 'updated') onUpdated = fn; } },
    windows: new Set([{ isDestroyed: () => false, setTitleBarOverlay: (o) => painted.push(o.color) }, { isDestroyed: () => true }]),
  };
  vm.runInNewContext(`${fns}\n${handler}`, ctx);
  onUpdated();
  ctx.nativeTheme.shouldUseDarkColors = true;
  onUpdated();
  theme = 'light';
  onUpdated();
  assert.deepEqual(painted, ['#f8f8fa', '#18181c']);
});

test('a run\'s events and its unread notes go to the window that has the run now, not the one it began in', () => {
  const main = src('main.js');
  const made = main.indexOf('const runEntry = {');
  assert.ok(main.lastIndexOf('const owner = winFor(event);', made) > 0 && /^const runEntry = \{[^\n]*\bowner \};/.test(main.slice(made)));
  const from = main.indexOf('  const send = (evt) => {', made);
  const send = main.slice(from, main.indexOf('\n  };\n', from) + 5);
  const win = () => { const got = []; return { got, gone: false, isDestroyed() { return this.gone; }, webContents: { send: (_ch, e) => got.push(e.type) } }; };
  const a = win(); const b = win();
  const runEntry = { owner: a, cancelled: false };
  const run = vm.runInNewContext(`${send}\nsend`, { runEntry, runId: 'r', convId: 'c', quietTap: null, usageTap: { see() {} }, phoneLink: { forward() {} }, slog: { append() {} } });
  run({ type: 'delta', text: 'x' });
  a.gone = true;
  run({ type: 'tool' }); // no window: nothing is thrown
  runEntry.owner = b; // autobot:activeRuns hands the run to the window that asks
  run({ type: 'done' });
  assert.deepEqual([a.got, b.got], [['delta'], ['done']]);
  const fin = main.slice(main.indexOf('questionGate.clearRun(runId, send);'));
  assert.ok(fin.indexOf('const owner = runEntry.owner;') > 0 && fin.indexOf('const owner = runEntry.owner;') < fin.indexOf('pauseCtrl.drainSteering()'));
});
