'use strict';
/**
 * Approval as a dialog of the system (macOS, Windows; Linux: zenity or kdialog, whichever is there), for hosts without a window of their own (the MCP server). The words go in as
 * arguments, never as script. No is the default button; closing it, an error, a timeout or another platform is a No.
 */
const { spawn } = require('child_process');
// No `activate`: the box floats above the other windows anyway, and with it it came up 2 s later.
const SCRIPT = ['on run argv',
  'set r to display dialog (item 2 of argv) with title (item 1 of argv) buttons {"No", "Allow"} default button "No" cancel button "No" with icon caution giving up after 115',
  'if gave up of r then return "No"', 'return button returned of r', 'end run'];

/**
 * Linux: zenity (GNOME, Xfce and most others bring it), else kdialog (KDE). In zenity "Allow" is a button of its own: only a click on it prints its
 * word, and with the code 1. Escape, closing it, the time and an error are a No. Without either program it is a No as well.
 */
function askOnLinux(title, text, signal, run) {
  const ways = [ // the words are shown as they are: no markup, and no backslash that stands for something else
    { cmd: 'zenity', args: ['--question', '--no-markup', '--width=460', '--timeout=115', `--title=${title}`, `--text=${text.replace(/\\/g, '\\\\')}`, '--switch', '--extra-button=No', '--extra-button=Allow'], yes: (code, out) => code === 1 && out === 'Allow' },
    { cmd: 'kdialog', args: ['--title', title, '--warningcontinuecancel', text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>'), '--continue-label', 'Allow', '--cancel-label', 'No'], yes: (code) => code === 0 },
  ];
  const one = (w) => new Promise((res) => {
    let p; let out = ''; let done = false; let late = null; try { p = run(w.cmd, w.args, { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { return res(null); }
    const off = () => { try { p.kill(); } catch (_) {} }; const end = (v) => { if (done) return; done = true; clearTimeout(late); if (signal) signal.removeEventListener('abort', off); res(v); };
    late = setTimeout(() => { off(); end(false); }, 118000); if (late.unref) late.unref();
    if (signal) signal.addEventListener('abort', off, { once: true });
    p.stdout.on('data', (d) => { out += d; }); p.on('error', () => end(null)); p.on('close', (code) => end(w.yes(code, out.trim())));
  });
  return (async () => { for (const w of ways) { if (signal && signal.aborted) return false; const v = await one(w); if (v !== null) return v; } return false; })();
}

function askWithDialog({ title = 'SwoopDive', lines = [], signal } = {}, { platform = process.platform, run = spawn } = {}) {
  if (!['darwin', 'win32', 'linux'].includes(platform) || (signal && signal.aborted)) return Promise.resolve(false);
  if (platform === 'linux') return askOnLinux(String(title), lines.join('\n').slice(0, 3000), signal, run);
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
