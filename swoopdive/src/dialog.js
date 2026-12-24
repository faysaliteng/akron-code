'use strict';
/**
 * Approval as a dialog of the system (macOS, Windows), for hosts without a window of their own (the MCP server). The words go in as
 * arguments, never as script. No is the default button; closing it, an error, a timeout or another platform is a No.
 */
const { spawn } = require('child_process');
// No `activate`: the box floats above the other windows anyway, and with it it came up 2 s later.
const SCRIPT = ['on run argv',
  'set r to display dialog (item 2 of argv) with title (item 1 of argv) buttons {"No", "Allow"} default button "No" cancel button "No" with icon caution giving up after 115',
  'if gave up of r then return "No"', 'return button returned of r', 'end run'];

function askWithDialog({ title = 'SwoopDive', lines = [], signal } = {}, { platform = process.platform, run = spawn } = {}) {
  if (!['darwin', 'win32'].includes(platform) || (signal && signal.aborted)) return Promise.resolve(false);
  return new Promise((res) => {
    let out = ''; let p;
    const text = lines.join('\n').slice(0, 3000);
    if (platform === 'win32') {
      const w = require('./win-helper');
      try { p = w.spawnWin(w.scriptPath(), ['--ask'], { stdio: ['pipe', 'pipe', 'ignore'] }, run); p.stdin.on('error', () => {}); p.stdin.end(`${JSON.stringify({ title: String(title), text })}\n`); } catch (_) { return res(false); }
    } else try { p = run('/usr/bin/osascript', [...SCRIPT.flatMap((l) => ['-e', l]), '--', String(title), text], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { return res(false); }
    const off = () => { try { p.kill(); } catch (_) {} };
    if (signal) signal.addEventListener('abort', off, { once: true });
    const end = (ok) => { if (signal) signal.removeEventListener('abort', off); res(ok); };
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => end(false));
    p.on('close', (code) => end(code === 0 && (platform === 'win32' ? /^\{"answer":"Allow"\}$/m.test(out.replace(/\r/g, '')) : out.trim() === 'Allow')));
  });
}
module.exports = { askWithDialog };
