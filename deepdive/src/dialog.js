'use strict';
/**
 * Approval as a macOS dialog, for hosts without a window of their own (the MCP server). The words go in as
 * arguments, never as script. No is the default button; closing it, an error, a timeout or another platform is a No.
 */
const { spawn } = require('child_process');
// No `activate`: the box floats above the other windows anyway, and with it it came up 2 s later.
const SCRIPT = ['on run argv',
  'set r to display dialog (item 2 of argv) with title (item 1 of argv) buttons {"No", "Allow"} default button "No" cancel button "No" with icon caution giving up after 115',
  'if gave up of r then return "No"', 'return button returned of r', 'end run'];

function askWithDialog({ title = 'Deepdive', lines = [], signal } = {}, { platform = process.platform, run = spawn } = {}) {
  if (platform !== 'darwin' || (signal && signal.aborted)) return Promise.resolve(false);
  return new Promise((res) => {
    let out = ''; let p;
    try { p = run('/usr/bin/osascript', [...SCRIPT.flatMap((l) => ['-e', l]), '--', String(title), lines.join('\n').slice(0, 3000)], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { return res(false); }
    const off = () => { try { p.kill(); } catch (_) {} };
    if (signal) signal.addEventListener('abort', off, { once: true });
    const end = (ok) => { if (signal) signal.removeEventListener('abort', off); res(ok); };
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => end(false));
    p.on('close', (code) => end(code === 0 && out.trim() === 'Allow'));
  });
}
module.exports = { askWithDialog };
