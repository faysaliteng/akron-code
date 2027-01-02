'use strict';
// A real mouse and what other programs show on the screen (a banner of the system), for the proofs that run visible on
// GitHub's machines (page-proof.js, window-proof.js, system-proof.js with --show). Never on a computer somebody uses.
const { execFileSync } = require('child_process');

const powershell = (code, ms = 40000) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${code}`], { encoding: 'utf8', timeout: ms }).trim();
const jxa = (code, ms = 40000) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', code], { encoding: 'utf8', timeout: ms, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function alone() { if (!process.env.GITHUB_ACTIONS) throw new Error('only on GitHub\'s machines'); }

/** One click with the real mouse, in the pixels of the screen (Windows). */
function click(x, y) {
  alone();
  if (process.platform === 'darwin') { jxa(`ObjC.import('CoreGraphics'); const at = { x: ${Number(x)}, y: ${Number(y)} }; const e = (k) => { $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), k, at, $.kCGMouseButtonLeft)); delay(0.12); }; e($.kCGEventMouseMoved); e($.kCGEventLeftMouseDown); e($.kCGEventLeftMouseUp); ''`); return; }
  if (process.platform !== 'win32') throw new Error('Windows and macOS only');
  powershell(`Add-Type -Namespace A -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, System.UIntPtr e);'; [A.M]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null; Start-Sleep -Milliseconds 150; [A.M]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [A.M]::mouse_event(4,0,0,0,[UIntPtr]::Zero)`);
}

/** Windows: the window that lies at a point of the screen (its number, its class, the one it belongs to) and where the mouse stands, for the message of a click that did not count. */
function under(x, y) {
  alone();
  return powershell(`Add-Type -Namespace A -Name W -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; } [DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(P p); [DllImport("user32.dll")] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n); [DllImport("user32.dll")] public static extern System.IntPtr GetAncestor(System.IntPtr h, uint f); [DllImport("user32.dll")] public static extern bool GetCursorPos(out P p);'; $p = New-Object A.W+P; $p.X = ${Math.round(x)}; $p.Y = ${Math.round(y)}; $h = [A.W]::WindowFromPoint($p); $s = New-Object System.Text.StringBuilder 200; [void][A.W]::GetClassName($h, $s, 200); $c = New-Object A.W+P; [void][A.W]::GetCursorPos([ref]$c); "$h $s of $([A.W]::GetAncestor($h, 2)), the mouse at $($c.X),$($c.Y)"`);
}

/** Windows: the middle of the smallest thing on the screen whose name holds these words, or null. The windows of browsers are left out: their pages are long to search. */
function find(words) {
  alone();
  const out = powershell(`Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes; $all = [Windows.Automation.Condition]::TrueCondition; $best = $null; $size = 1e12; foreach ($w in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $all)) { if ($w.Current.ClassName -match '^(Chrome_WidgetWin|Progman|WorkerW|Tauri|ConsoleWindow|CASCADIA)') { continue } $n = @($w); try { $n += $w.FindAll('Descendants', $all) } catch {} foreach ($e in $n) { try { if (([string]$e.Current.Name).Contains('${words.replace(/'/g, "''")}')) { $r = $e.Current.BoundingRectangle; if (-not $r.IsEmpty -and $r.Width * $r.Height -gt 0 -and $r.Width * $r.Height -lt $size) { $size = $r.Width * $r.Height; $best = $r } } } catch {} } } if ($best) { '{0},{1}' -f [int]($best.X + $best.Width / 2), [int]($best.Y + $best.Height / 2) }`);
  const m = /^(-?\d+),(-?\d+)$/.exec(out); return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}
/** Windows: a point at the right edge of the screen, where banners and the list of notifications stand, whose thing (or what holds
 *  it) has these words in its name. Those windows are not among the children of the desktop, so find() does not come to them. */
function atEdge(words) {
  alone();
  const out = powershell(`Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms; $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $up = [Windows.Automation.TreeWalker]::RawViewWalker; $hit = ''; for ($y = 40; $y -lt $s.Height - 50 -and -not $hit; $y += 24) { foreach ($x in 300, 120) { $e = $null; try { $e = [Windows.Automation.AutomationElement]::FromPoint((New-Object Windows.Point(($s.Width - $x), $y))) } catch {}; for ($k = 0; $k -lt 6 -and $e -and -not $hit; $k += 1) { try { if ($e.Current.ClassName -match '^(Tauri|Chrome_WidgetWin)') { break }; if (([string]$e.Current.Name).Contains('${words.replace(/'/g, "''")}')) { $hit = '{0},{1}' -f ($s.Width - $x), $y }; $e = $up.GetParent($e) } catch { $e = $null } } if ($hit) { break } } } $hit`, 60000);
  const m = /^(-?\d+),(-?\d+)$/.exec(out); return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}
/** Windows: the names of what the windows of the system show, for the message of a check that did not find something. */
function shownNames() {
  alone();
  return powershell(`Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes; $all = [Windows.Automation.Condition]::TrueCondition; foreach ($w in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $all)) { $c = $w.Current; $k = 0; $s = @(); if ($c.ClassName -notmatch '^(Chrome_WidgetWin|Progman|WorkerW|Tauri|ConsoleWindow|CASCADIA)') { try { foreach ($e in $w.FindAll('Descendants', $all)) { if ($e.Current.Name -and $k -lt 40) { $s += $e.Current.Name; $k += 1 } } } catch {} } '{0} "{1}": {2}' -f $c.ClassName, $c.Name, ($s -join ' | ') }`).slice(0, 3000);
}

/** macOS: what the banners of the system say, and with `press` the first of `press`'s actions of the banner with `words`. A banner that went away while it was pressed was not pressed: the next one is tried. */
function banner(words, press = [], mouse = false) {
  alone();
  return JSON.parse(jxa(`const se = Application('System Events'); const seen = []; let did = null; let p = null;
    try { p = se.processes.whose({ bundleIdentifier: 'com.apple.notificationcenterui' })[0]; p.name(); } catch (e) { p = null; } // it starts with the first banner
    const safe = (f, or) => { try { return f(); } catch (e) { return or; } };
    const words = (e, deep) => [safe(() => e.title(), ''), safe(() => e.description(), ''), safe(() => String(e.value() || ''), ''), ...(deep ? safe(() => e.uiElements(), []).flatMap((x) => words(x, true)) : [])].filter(Boolean);
    let at = null; const walk = (e) => { const all = words(e, true).join(' | '); const acts = safe(() => e.actions(), []); const names = acts.map((a) => safe(() => a.name(), '') + ' ' + safe(() => a.description(), ''));
      if (names.length) seen.push({ says: all.slice(0, 300), can: names });
      for (const x of safe(() => e.uiElements(), [])) { walk(x); if (did) return; }
      if (!did && all.includes(${JSON.stringify(words)})) for (const w of ${JSON.stringify(press)}) { const i = names.findIndex((n) => n.includes(w) && !/Don|Nicht/.test(n)); if (i >= 0) { const p0 = safe(() => e.position(), null); const s0 = safe(() => e.size(), null); if (p0 && s0) at = { x: p0[0] + s0[0] / 2, y: p0[1] + s0[1] / 2 }; if (${mouse}) { if (!at) continue; } else { try { acts[i].perform(); } catch (e) { continue; } } did = names[i]; return; } } };
    // The widgets of the desktop are windows of the same program, and to read them takes longer than a banner stands (1 Jan: six of seven looks came too late). They are read only when there is no banner.
    const all = p ? safe(() => p.windows(), []) : []; const banners = all.filter((w) => /^(Notification Cent|Mitteilungszentrale)/.test(safe(() => w.title(), '')));
    for (const w of banners.length ? banners : all) walk(w); JSON.stringify({ seen, did, at, there: Boolean(p) });`));
}

/** macOS: the middle of a program's own sign at the right of the menu bar, or null. */
function sign(pid) {
  alone(); if (process.platform !== 'darwin') throw new Error('macOS only');
  return JSON.parse(jxa(`const p = Application('System Events').processes.whose({ unixId: ${Number(pid)} })[0]; let r = null; for (const b of p.menuBars()) for (const i of b.menuBarItems()) { let d = ''; try { d = String(i.subrole()); } catch (e) { d = ''; } if (d === 'AXMenuExtra') { const [q, s] = [i.position(), i.size()]; r = { x: q[0] + s[0] / 2, y: q[1] + s[1] / 2 }; } } JSON.stringify(r);`));
}

/** macOS: a key for the program in front, as from the keyboard (36 is Return, 53 is Esc). */
function key(code) { alone(); if (process.platform !== 'darwin') throw new Error('macOS only'); jxa(`Application('System Events').keyCode(${Number(code)}); ''`); }

/** Windows: the list of notifications (Windows key and N), where one lies that was not shown because nobody is to be disturbed. */
function notifications(how = 0) {
  alone(); if (how === 1) { powershell("Start-Process 'ms-actioncenter:'"); return; }
  const bell = how ? find('Notifications') : null; if (bell) { click(bell.x, bell.y); return; }
  powershell(`Add-Type -Namespace A -Name K -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'; [A.K]::keybd_event(0x5B,0,0,[UIntPtr]::Zero); [A.K]::keybd_event(0x4E,0,0,[UIntPtr]::Zero); [A.K]::keybd_event(0x4E,0,2,[UIntPtr]::Zero); [A.K]::keybd_event(0x5B,0,2,[UIntPtr]::Zero)`);
}

/** Windows: what lies in the list of notifications for a program, by its app user model id, and whether anything is let through at all. */
function listed(id) {
  alone();
  return powershell(`[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null; $n = @(); try { $n = @([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('${id}') | ForEach-Object { $_.Content.InnerText }) } catch { $n = @('error: ' + $_.Exception.Message) }; $s = ''; try { $s = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${id}').Setting } catch { $s = 'error: ' + $_.Exception.Message }; 'setting ' + $s + '; ' + $n.Count + ' in the list: ' + ($n -join ' | ')`);
}

/** Windows: which window has the keyboard right now, and what in it: "class | title | class of the field". A dialog of the system has the class #32770. */
function keyboardAt() {
  return powershell(`Add-Type -Namespace A -Name F -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct G { public int size; public int flags; public System.IntPtr active; public System.IntPtr focus; public System.IntPtr capture; public System.IntPtr menu; public System.IntPtr move; public System.IntPtr caret; public int l; public int t; public int r; public int b; } [DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, System.IntPtr p); [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint t, ref G g); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);'; $h = [A.F]::GetForegroundWindow(); $g = New-Object A.F+G; $g.size = [System.Runtime.InteropServices.Marshal]::SizeOf($g); [A.F]::GetGUIThreadInfo([A.F]::GetWindowThreadProcessId($h, [IntPtr]::Zero), [ref]$g) | Out-Null; $c = New-Object System.Text.StringBuilder 200; $w = New-Object System.Text.StringBuilder 200; $f = New-Object System.Text.StringBuilder 200; [A.F]::GetClassName($h, $c, 200) | Out-Null; [A.F]::GetWindowText($h, $w, 200) | Out-Null; [A.F]::GetClassName($g.focus, $f, 200) | Out-Null; "$c | $w | $f"`);
}
module.exports = { sign, listed, notifications, click, under, find, atEdge, shownNames, banner, key, powershell, keyboardAt };
