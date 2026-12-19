'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 4 Dec 04:06 ("check if demos and our real application terminals are ok"): a new
// terminal could keep the start size (100x28) while the panel showed about 50 columns, because
// the shell side of the pty helper set its own size after the app's first resize. Claude Code
// in the Terminal panel then drew 100-column lines into a 50-column screen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'pty-python-helper.js'), 'utf8'); // shared with the persistent terminal host
const HELPER = /const PY_PTY_HELPER = `([\s\S]*?)`;/.exec(SRC)[1].replace(/\\\\/g, '\\');
const PY = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3']
  .find((p) => fs.existsSync(p) && spawnSync(p, ['-c', 'import pty'], { timeout: 5000 }).status === 0);
const skip = process.platform === 'win32' || !PY ? 'needs a POSIX python3' : false;

function run(script, { before = '', onReady } = {}) {
  return new Promise((resolve) => {
    const c = spawn(PY, ['-u', '-c', HELPER, '/bin/sh', '100', '28', '-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let ready = false;
    const timer = setTimeout(() => { try { c.kill('SIGKILL'); } catch (_) {} }, 8000);
    c.stdout.on('data', (d) => {
      out += d;
      if (!ready && onReady && out.includes('READY')) { ready = true; onReady(c); }
    });
    if (before) c.stdin.write(before);
    c.on('close', () => { clearTimeout(timer); resolve(out.replace(/\r/g, '')); });
  });
}

test('the first resize always wins over the start size', { skip }, async () => {
  for (let i = 0; i < 12; i++) {
    const out = await run('sleep 0.3; stty size', { before: '\x1b]777;resize;50,26\x07' });
    assert.strictEqual(out.trim(), '26 50', `run ${i + 1}`);
  }
});

test('typed text around a resize message reaches the shell in order, without the message', { skip }, async () => {
  const out = await run('read x; stty size; echo "got:$x"', { before: 'hel\x1b]777;resize;60,20\x07lo\n' });
  assert.match(out, /^20 60$/m);
  assert.match(out, /got:hello$/m);
  assert.doesNotMatch(out, /777|resize/);
});

test('a resize message cut at the end of a full read is joined, not typed into the shell', { skip }, async () => {
  const mark = '\x1b]777;resize;70,22\x07';
  const fill = 'x'.repeat(4096 - 5);
  const script = 'stty -icanon -echo min 0 time 3; echo READY; head -c ' + fill.length + ' >/dev/null; stty size; dd bs=1 count=64 2>/dev/null | od -c | head -2; echo END';
  const out = await run(script, { onReady: (c) => c.stdin.write(fill + mark) });
  assert.match(out, /^22 70$/m, out.slice(-300));
  assert.doesNotMatch(out.split('22 70')[1] || '', /\]|7\s+7\s+7/, 'no part of the message left for the shell');
});

test('the helper no longer sets the size from the shell side', () => {
  const child = /if pid == 0:\n([\s\S]*?)\n\n/.exec(HELPER)[1];
  assert.doesNotMatch(child, /TIOCSWINSZ/);
  assert.match(HELPER, /def keep_size\(\):/);
});

test('the terminal opens in an inner box the size of the visible area (no hidden last column)', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'TerminalPanel.jsx'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'ide.css'), 'utf8');
  assert.match(ui, /term\.open\(fitBoxRef\.current \|\| el\)/);
  assert.match(ui, /<div ref=\{fitBoxRef\} className="ide-xterm-fit" \/>/);
  assert.match(css, /\.ide-xterm-host \{[^}]*padding: 4px 6px;[^}]*position: relative;/);
  // The body's tight letter-spacing must not reach xterm: it measures cells with it but draws without it.
  assert.match(css, /\.ide-xterm-host \{[^}]*letter-spacing: normal;/);
  assert.match(css, /\.ide-xterm-fit \{ position: absolute; inset: 4px 6px; \}/);
});

test('only the settled size goes to the shell while the panel is resized; the first goes at once', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'TerminalPanel.jsx'), 'utf8');
  assert.match(ui, /sizeTimer = setTimeout\(sendSize, sizeSent \? 90 : 0\);/);
  assert.match(ui, /if \(sizeTimer\) \{ clearTimeout\(sizeTimer\); sizeTimer = null; \}/);
});

test('a command badge goes on a row with room, or on a solid background', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'TerminalPanel.jsx'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'ide.css'), 'utf8');
  assert.match(ui, /const spot = placeBadge\(cmdRows, out, full, badgeShortLabel\(rec, failed\)\);/);
  assert.match(ui, /if \(tight\) el\.classList\.add\('tight'\);/);
  assert.match(css, /\.ide-term-cmd-badge\.tight \{ background: var\(--ide-term-bg/);
  // Item 53: an Orca plugin terminal theme's background wins when one is chosen.
  assert.match(ui, /'--ide-term-bg': \(palette && palette\.background\) \|\| \(theme === 'light' \? '#fafafa' : '#0e0e11'\)/);
});
