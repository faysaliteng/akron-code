'use strict';
// A file pulled with the real mouse from the window of another program onto a place on the screen, for the walk through the
// app (tour-stops.js) on GitHub's Windows and Linux machines. The other window stands at the top left, small, always on top;
// it offers the file the way the Explorer and the file managers do (CF_HDROP, text/uri-list). `paste` does the same with
// the clipboard and the keys. Never on a computer somebody uses.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const AREA = { x: 20, y: 60, width: 260, height: 180 };
const WINDOWS = `param([string]$File)
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$f = New-Object System.Windows.Forms.Form; $f.Text = 'Pull from here'; $f.StartPosition = 'Manual'; $f.TopMost = $true
$f.Location = New-Object System.Drawing.Point(${AREA.x},${AREA.y}); $f.Size = New-Object System.Drawing.Size(${AREA.width},${AREA.height})
$l = New-Object System.Windows.Forms.Label; $l.Dock = 'Fill'; $l.TextAlign = 'MiddleCenter'; $l.Text = [IO.Path]::GetFileName($File); $f.Controls.Add($l)
$l.Add_MouseDown({ $d = New-Object System.Windows.Forms.DataObject; $c = New-Object System.Collections.Specialized.StringCollection; [void]$c.Add($File); $d.SetFileDropList($c); [Console]::Out.WriteLine('pulled'); $r = $l.DoDragDrop($d, [System.Windows.Forms.DragDropEffects]'Copy,Move,Link'); [Console]::Out.WriteLine('taken as ' + $r) })
$f.Add_Shown({ $f.Activate(); [Console]::Out.WriteLine('open') })
[System.Windows.Forms.Application]::Run($f)
`;
const LINUX = `import sys, gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, Gdk, GLib
def say(t): print(t, flush=True)
w = Gtk.Window(title='Pull from here'); w.set_default_size(${AREA.width}, ${AREA.height}); w.set_keep_above(True); w.move(${AREA.x}, ${AREA.y})
b = Gtk.EventBox(); b.add(Gtk.Label(label=sys.argv[1].rsplit('/', 1)[-1])); w.add(b)
b.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [], Gdk.DragAction.COPY | Gdk.DragAction.MOVE | Gdk.DragAction.LINK); b.drag_source_add_uri_targets()
b.connect('drag-begin', lambda *_: say('pulled'))
b.connect('drag-data-get', lambda _w, _c, data, _i, _t: data.set_uris([GLib.filename_to_uri(sys.argv[1], None)]))
b.connect('drag-failed', lambda _w, _c, why: (say('failed: ' + str(why)), False)[1])
b.connect('drag-end', lambda *_: say('ended'))
w.connect('destroy', Gtk.main_quit); w.show_all(); GLib.timeout_add(500, lambda: say('open') and False)
Gtk.main()
`;

/** Pulls `file` to `to` (pixels of the screen). `during` is called while the mouse stands over the place with the button down. */
async function pull(file, to, during) {
  if (!process.env.GITHUB_ACTIONS) throw new Error('only on GitHub\'s machines');
  const win = process.platform === 'win32'; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pull-')); const script = path.join(dir, win ? 'pull.ps1' : 'pull.py');
  fs.writeFileSync(script, win ? WINDOWS : LINUX); let said = '';
  const other = win ? spawn('powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script, file], { stdio: ['ignore', 'pipe', 'pipe'] }) : spawn('/usr/bin/python3', [script, file], { stdio: ['ignore', 'pipe', 'pipe'] });
  other.stdout.on('data', (d) => { said += d; }); other.stderr.on('data', (d) => { said += d; }); other.on('error', (e) => { said += e.message; });
  const heard = async (word, ms) => { const end = Date.now() + ms; while (!said.includes(word)) { if (Date.now() > end) throw new Error(`the other window never said "${word}": ${said.slice(0, 600) || 'nothing'}`); await sleep(100); } };
  const from = { x: AREA.x + AREA.width / 2, y: AREA.y + AREA.height / 2 }; const steps = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => ({ x: Math.round(from.x + (to.x - from.x) * i / 10), y: Math.round(from.y + (to.y - from.y) * i / 10) }));
  try {
    await heard('open', 30000); await sleep(800);
    if (win) {
      // One program for the whole way: each start of PowerShell takes a second, and Windows lets the button go meanwhile for nobody.
      const { powershell } = require('./hands'); const M = "Add-Type -Namespace A -Name D -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x, int y); [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f, uint x, uint y, uint d, System.UIntPtr e);';"; const z = '[UIntPtr]::Zero';
      powershell(`${M} [void][A.D]::SetCursorPos(${from.x}, ${from.y}); Start-Sleep -Milliseconds 200; [A.D]::mouse_event(2,0,0,0,${z}); Start-Sleep -Milliseconds 300; ${steps.map((p) => `[void][A.D]::SetCursorPos(${p.x}, ${p.y}); [A.D]::mouse_event(1,1,0,0,${z}); Start-Sleep -Milliseconds 80;`).join(' ')} Start-Sleep -Milliseconds 700`);
      await heard('pulled', 5000); if (during) await during();
      powershell(`${M} [A.D]::mouse_event(1,1,0,0,${z}); Start-Sleep -Milliseconds 200; [A.D]::mouse_event(4,0,0,0,${z})`);
      await heard('taken as', 8000);
    } else {
      const x = (...a) => execFileSync('xdotool', a.map(String), { timeout: 10000 });
      x('mousemove', from.x, from.y); await sleep(200); x('mousedown', 1); await sleep(200); x('mousemove_relative', 12, 12); await sleep(150);
      for (const p of steps) { x('mousemove', p.x, p.y); await sleep(80); } await sleep(700);
      await heard('pulled', 5000);
      // A hand is never quite still, and the window below hears of the file only while the mouse moves.
      if (during) { let over = false; const wait = Promise.resolve(during()).finally(() => { over = true; }); wait.catch(() => {}); for (let i = 0; !over; i++) { x('mousemove', to.x + (i % 2 ? 0 : 3), to.y + (i % 2 ? 0 : 2)); await sleep(150); } await wait; }
      x('mousemove_relative', 2, 1); await sleep(200); x('mouseup', 1); await heard('ended', 8000);
    }
    return said.trim().split(/\s*\n\s*/).slice(1).join(', ');
  } catch (e) { throw new Error(`${e.message}; the other window said: ${said.trim().split(/\s*\n\s*/).join(', ')}`); } finally { if (!win) { try { execFileSync('xdotool', ['mouseup', '1'], { timeout: 10000 }); } catch (_) {} } /* else the next pull begins with a button that is down already */ other.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Copies `file` as the file managers do and presses the keys for pasting; the app has to be in front. */
async function paste(file) {
  if (!process.env.GITHUB_ACTIONS) throw new Error('only on GitHub\'s machines');
  if (process.platform === 'win32') { require('./hands').powershell(`Set-Clipboard -LiteralPath '${file.replace(/'/g, "''")}'; Start-Sleep -Milliseconds 300; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')`); return; }
  if (process.platform === 'darwin') {
    execFileSync('/usr/bin/osascript', ['-e', 'on run a', '-e', 'set the clipboard to (POSIX file (item 1 of a))', '-e', 'delay 0.3', '-e', 'tell application "System Events" to keystroke "v" using command down', '-e', 'end run', file], { timeout: 20000 }); return;
  }
  execFileSync('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list'], { input: `${require('url').pathToFileURL(file).href}\r\n`, timeout: 10000, stdio: ['pipe', 'ignore', 'ignore'] }); await sleep(300);
  execFileSync('xdotool', ['key', '--clearmodifiers', 'ctrl+v'], { timeout: 10000 });
}

module.exports = { pull, paste };
