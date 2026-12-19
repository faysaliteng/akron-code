'use strict';
require('./helpers/seal-home');
// Computer Use bug hunt: PowerShell quoting/UTF-8, Linux open_app and key names,
// nested macOS menu paths, Windows horizontal scroll direction. Text only: nothing is launched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const wl = require('../electron/computer-win-linux');
const computer = require('../electron/computer');

test('psEscapeSingle doubles ASCII and curly single quotes', () => {
  assert.equal(wl.psEscapeSingle("it's"), "it''s");
  for (const q of ['‘', '’', '‚', '‛']) assert.equal(wl.psEscapeSingle(`a${q}b`), `a${q}${q}b`);
  assert.equal(wl.psEscapeSingle(null), '');
});

test('generated Windows scripts escape curly quotes in app filters and queries', () => {
  const ps = wl.buildWinAxPs({ app: 'Bob’s App', query: 'x‘y' });
  assert.ok(ps.includes("Bob’’s App"));
  assert.ok(ps.includes("x‘‘y"));
});

test('every PowerShell script starts with the UTF-8 console header', () => {
  const s = wl.buildPsScript('Get-Clipboard -Raw');
  assert.match(s, /^\[Console\]::InputEncoding = \[Console\]::OutputEncoding = New-Object System\.Text\.UTF8Encoding\(\$false\)\n/);
  assert.ok(s.endsWith('Get-Clipboard -Raw'));
});

test('runPS writes the script with a UTF-8 BOM and takes env', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'computer-win-linux.js'), 'utf8');
  assert.match(src, /writeFileSync\(tmp, '\\uFEFF' \+ buildPsScript\(script\)/);
  assert.match(src, /env: env \? \{ \.\.\.process\.env, \.\.\.env \}/);
});

test('openApp on Windows passes the target as data, not script text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'computer.js'), 'utf8');
  assert.match(src, /Start-Process -FilePath \$env:AKRON_TARGET/);
  assert.doesNotMatch(src, /Start-Process \$\{/);
  assert.doesNotMatch(src, /spawn\('sh'/);
});

test('linuxOpenCommand never builds a shell string', () => {
  assert.deepEqual(wl.linuxOpenCommand('firefox'), { cmd: 'firefox', args: [] });
  assert.deepEqual(wl.linuxOpenCommand('gedit notes.txt'), { cmd: 'gedit', args: ['notes.txt'] });
  assert.deepEqual(wl.linuxOpenCommand('https://example.com/a'), { cmd: 'xdg-open', args: ['https://example.com/a'] });
  assert.deepEqual(wl.linuxOpenCommand('/opt/app/run'), { cmd: 'xdg-open', args: ['/opt/app/run'] });
  const r = wl.linuxOpenCommand('calc; rm -rf x');
  assert.equal(r.cmd, 'calc;');
  assert.ok(!['sh', 'bash'].includes(r.cmd));
  assert.throws(() => wl.linuxOpenCommand('--evil'));
  assert.throws(() => wl.linuxOpenCommand('  '));
});

test('linuxKeyToken maps function keys and aliases to case-correct keysyms', () => {
  assert.equal(wl.linuxKeyToken('f5'), 'F5');
  assert.equal(wl.linuxKeyToken('F12'), 'F12');
  assert.equal(wl.linuxKeyToken('pgup'), 'Prior');
  assert.equal(wl.linuxKeyToken('PgDn'), 'Next');
  assert.equal(wl.linuxKeyToken('capslock'), 'Caps_Lock');
  assert.equal(wl.linuxKeyToken('Ctrl'), 'ctrl');
  assert.equal(wl.linuxKeyToken('pageup'), 'Page_Up');
});

test('macOS menu script keeps middle path segments and escapes strings', () => {
  const s = computer._internal.buildMacMenuScript('Text Edit', ['File', 'Open Recent', 'foo.txt']);
  assert.ok(s.includes('click menu item "foo.txt" of menu 1 of menu item "Open Recent" of menu 1 of menu bar item "File" of menu bar 1'));
  assert.ok(s.includes('process "Text Edit"'));
  const two = computer._internal.buildMacMenuScript('', ['File', 'Save']);
  assert.ok(two.includes('click menu item "Save" of menu 1 of menu bar item "File" of menu bar 1'));
  assert.ok(two.includes('first application process whose frontmost is true'));
  const q = computer._internal.buildMacMenuScript('', ['File', 'a "b" \\ c']);
  assert.ok(q.includes('menu item "a \\"b\\" \\\\ c"'));
});

test('Windows horizontal scroll uses the same sign as the direction map', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'computer.js'), 'utf8');
  assert.match(src, /const delta = d \* n \* 120;/);
  assert.doesNotMatch(src, /\(vertical \? d : -d\)/);
});
