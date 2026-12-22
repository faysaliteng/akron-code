# Akron Deepdive: Windows native helper (UI Automation + SendInput / PostMessage).
# The same JSON-lines protocol as the macOS helper (native/computer-helper): one request per line on stdin,
# one answer per line on stdout. Commands: ping, front, ax_tree, ax_node, click, move, type, key, scroll,
# activity, activate. With a `pid`, click / type / key / scroll are posted to that process's window
# (PostMessage: the user's pointer never moves); without one they go through SendInput (Drive mode).
# Windows PowerShell 5.1 (part of Windows) or PowerShell 7. No install, no admin.
[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
$HELPER_VERSION = '1.0.0'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class AkronDd {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
  [DllImport("user32.dll")] public static extern short VkKeyScan(char c);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
  public const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  public const uint MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004, MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010, MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x1000, MOUSEEVENTF_ABSOLUTE = 0x8000, MOUSEEVENTF_VIRTUALDESK = 0x4000;
  public const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
  public static void Mouse(uint flags, int dx, int dy, uint data) {
    INPUT[] a = new INPUT[1]; a[0].type = INPUT_MOUSE; a[0].u.mi.dwFlags = flags; a[0].u.mi.dx = dx; a[0].u.mi.dy = dy; a[0].u.mi.mouseData = data; SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void Key(ushort vk, bool up) {
    INPUT[] a = new INPUT[1]; a[0].type = INPUT_KEYBOARD; a[0].u.ki.wVk = vk; a[0].u.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0; SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void Unicode(char c) {
    INPUT[] a = new INPUT[2];
    a[0].type = INPUT_KEYBOARD; a[0].u.ki.wScan = c; a[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
    a[1].type = INPUT_KEYBOARD; a[1].u.ki.wScan = c; a[1].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
    SendInput(2, a, Marshal.SizeOf(typeof(INPUT)));
  }
}
"@
[void][AkronDd]::SetProcessDPIAware()

$script:snaps = @{}
$script:snapOrder = New-Object System.Collections.ArrayList
$script:snapSeq = 0
$script:lastPostTick = 0
$script:baseCursor = $null
$VK = @{ return = 0x0D; enter = 0x0D; tab = 0x09; escape = 0x1B; esc = 0x1B; space = 0x20; backspace = 0x08; delete = 0x2E; forwarddelete = 0x2E; up = 0x26; down = 0x28; left = 0x25; right = 0x27; home = 0x24; end = 0x23; pageup = 0x21; pagedown = 0x22; f1 = 0x70; f2 = 0x71; f3 = 0x72; f4 = 0x73; f5 = 0x74; f6 = 0x75; f7 = 0x76; f8 = 0x77; f9 = 0x78; f10 = 0x79; f11 = 0x7A; f12 = 0x7B }
$MODS = @{ cmd = 0x11; command = 0x11; ctrl = 0x11; control = 0x11; alt = 0x12; option = 0x12; shift = 0x10; win = 0x5B; super = 0x5B; meta = 0x5B }

function Out-Json($o) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $o -Compress -Depth 10)); [Console]::Out.Flush() }
function Fail($code, $msg) { return @{ ok = $false; code = $code; error = $msg } }
function Num($v, $d) { if ($null -eq $v -or $v -eq '') { return $d }; try { return [double]$v } catch { return $d } }
function Str($v) { if ($null -eq $v) { return '' }; return [string]$v }
function Tick() { return [AkronDd]::GetTickCount() }
function Mark() { $script:lastPostTick = Tick(); $p = New-Object AkronDd+POINT; [void][AkronDd]::GetCursorPos([ref]$p); $script:baseCursor = @{ x = $p.X; y = $p.Y } }

function App-Info($pid) {
  try { $pr = Get-Process -Id $pid -ErrorAction Stop; return @{ name = $pr.ProcessName; bundleId = ''; pid = [int]$pid; kind = 'native'; title = [string]$pr.MainWindowTitle } }
  catch { return @{ name = ''; bundleId = ''; pid = [int]$pid; kind = 'native' } }
}
function Front-App() {
  $h = [AkronDd]::GetForegroundWindow(); $p = [uint32]0; [void][AkronDd]::GetWindowThreadProcessId($h, [ref]$p)
  return @{ info = (App-Info $p); hwnd = $h }
}
function Find-Process($name) {
  $n = Str $name
  if (-not $n) { return $null }
  $n = $n -replace '\.exe$', ''
  $c = @(Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and ($_.ProcessName -ieq $n -or $_.MainWindowTitle -like "*$n*" -or $_.ProcessName -like "*$n*") } | Sort-Object { if ($_.ProcessName -ieq $n) { 0 } else { 1 } })
  if ($c.Count -gt 0) { return $c[0] }
  return $null
}
function Target-App($req) {
  $name = Str $req.app
  if ($name) { $pr = Find-Process $name; if (-not $pr) { throw "no_app|No running app named `"$name`"" }; return @{ info = (App-Info $pr.Id); hwnd = $pr.MainWindowHandle } }
  return Front-App
}

$CT = [System.Windows.Automation.AutomationElement]
function Actions-Of($el) {
  $acts = New-Object System.Collections.ArrayList
  try {
    foreach ($p in $el.GetSupportedPatterns()) {
      $n = $p.ProgrammaticName
      if ($n -like 'InvokePattern*') { [void]$acts.Add('Press') }
      elseif ($n -like 'TogglePattern*') { [void]$acts.Add('Press'); [void]$acts.Add('Toggle') }
      elseif ($n -like 'SelectionItemPattern*') { [void]$acts.Add('Press'); [void]$acts.Add('Select') }
      elseif ($n -like 'ExpandCollapsePattern*') { [void]$acts.Add('ShowMenu') }
      elseif ($n -like 'ValuePattern*') { [void]$acts.Add('SetValue') }
      elseif ($n -like 'ScrollPattern*') { [void]$acts.Add('Scroll') }
    }
  } catch {}
  return @($acts | Select-Object -Unique)
}
function Node-Dict($el, $i, $p, $d, $focusedEl) {
  $c = $el.Current
  $n = @{ i = $i; p = $p; d = $d; role = [string]$c.ControlType.ProgrammaticName.Replace('ControlType.', '') }
  $r = $c.BoundingRectangle
  if (-not $r.IsEmpty -and $r.Width -gt 0 -and $r.Height -gt 0) { $n.x = [int]$r.X; $n.y = [int]$r.Y; $n.w = [int]$r.Width; $n.h = [int]$r.Height }
  $t = [string]$c.Name; if ($t) { $n.title = $t.Substring(0, [Math]::Min(120, $t.Length)) }
  $h = [string]$c.HelpText; if ($h) { $n.desc = $h.Substring(0, [Math]::Min(120, $h.Length)) }
  $id = [string]$c.AutomationId; if ($id) { $n.ident = $id }
  if ($c.IsPassword) { $n.subrole = 'AXSecureTextField' }
  elseif ($n.x -ne $null) {
    $vp = $null
    try { if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $v = [string]$vp.Current.Value; if ($v) { $n.value = $v.Substring(0, [Math]::Min(120, $v.Length)) } } } catch {}
  }
  if (-not $c.IsEnabled) { $n.enabled = $false }
  if ($focusedEl -ne $null) { try { if ([System.Windows.Automation.Automation]::Compare($el, $focusedEl)) { $n.focused = $true } } catch {} }
  if ($n.x -ne $null) { $a = Actions-Of $el; if ($a.Count -gt 0) { $n.actions = $a } }
  return $n
}
function Ax-Tree($req) {
  $started = Tick()
  $t = Target-App $req
  $budget = [Math]::Min(15000, [Math]::Max(200, (Num $req.budgetMs 2500)))
  $maxNodes = [int][Math]::Min(20000, [Math]::Max(50, (Num $req.maxNodes 3000)))
  $deadline = $started + $budget
  $roots = New-Object System.Collections.ArrayList
  if ($t.hwnd -ne [IntPtr]::Zero) { [void]$roots.Add($CT::FromHandle($t.hwnd)) }
  $fg = [AkronDd]::GetForegroundWindow(); $fp = [uint32]0; [void][AkronDd]::GetWindowThreadProcessId($fg, [ref]$fp)
  if ($fg -ne $t.hwnd -and [int]$fp -eq [int]$t.info.pid) { [void]$roots.Add($CT::FromHandle($fg)) }
  $focusedEl = $null; try { $focusedEl = $CT::FocusedElement } catch {}
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $els = New-Object System.Collections.ArrayList; $parents = New-Object System.Collections.ArrayList; $depths = New-Object System.Collections.ArrayList
  foreach ($r in $roots) { [void]$els.Add($r); [void]$parents.Add(-1); [void]$depths.Add(0) }
  $nodes = New-Object System.Collections.ArrayList
  $secure = New-Object System.Collections.ArrayList
  $head = 0; $timedOut = $false; $truncated = $false; $focusSeen = $false
  while ($head -lt $els.Count) {
    if ((Tick()) -gt $deadline) { $timedOut = $true; break }
    if ($head -ge $maxNodes) { $truncated = $true; break }
    $el = $els[$head]
    try {
      $n = Node-Dict $el $head $parents[$head] $depths[$head] $focusedEl
      if ($n.focused) { $focusSeen = $true }
      if ($n.subrole -eq 'AXSecureTextField' -and $n.x -ne $null) { [void]$secure.Add(@{ x = $n.x; y = $n.y; w = $n.w; h = $n.h }) }
      [void]$nodes.Add($n)
      $ch = $walker.GetFirstChild($el); $k = 0
      while ($ch -ne $null -and $k -lt 2000) { [void]$els.Add($ch); [void]$parents.Add($head); [void]$depths.Add($depths[$head] + 1); $ch = $walker.GetNextSibling($ch); $k++ }
    } catch {}
    $head++
  }
  $script:snapSeq++; $snap = "w$($script:snapSeq)"
  $script:snaps[$snap] = $els; [void]$script:snapOrder.Add($snap)
  while ($script:snapOrder.Count -gt 6) { $old = $script:snapOrder[0]; $script:snapOrder.RemoveAt(0); $script:snaps.Remove($old) }
  $out = @{ ok = $true; snap = $snap; nodes = $nodes; inspected = $head; timedOut = $timedOut; truncated = $truncated; elapsedMs = [int]((Tick()) - $started); app = $t.info; secureFrames = $secure; focusKnown = ($focusedEl -ne $null) }
  if ($focusedEl -ne $null) {
    try {
      $fc = $focusedEl.Current
      $f = @{ role = [string]$fc.ControlType.ProgrammaticName.Replace('ControlType.', ''); subrole = $(if ($fc.IsPassword) { 'AXSecureTextField' } else { '' }); inTree = $focusSeen; secure = [bool]$fc.IsPassword }
      if ($fc.Name) { $f.title = [string]$fc.Name }
      $fr = $fc.BoundingRectangle; if (-not $fr.IsEmpty) { $f.x = [int]$fr.X; $f.y = [int]$fr.Y; $f.w = [int]$fr.Width; $f.h = [int]$fr.Height }
      $out.focus = $f
    } catch {}
  }
  try { $out.focusedWindow = [string]$t.info.title } catch {}
  return $out
}
function Ax-Node($req) {
  $snap = Str $req.snap
  if (-not $script:snaps.ContainsKey($snap)) { return Fail 'snap_gone' "snapshot $snap is no longer held (take a new one)" }
  $els = $script:snaps[$snap]; $idx = [int](Num $req.index -1)
  if ($idx -lt 0 -or $idx -ge $els.Count) { return Fail 'bad_index' "no element $idx in snapshot $snap" }
  $el = $els[$idx]
  try { $node = Node-Dict $el $idx -1 0 $null } catch { return Fail 'stale' "element $idx of $snap is gone" }
  $action = Str $req.action; if (-not $action) { $action = 'press' }
  $out = @{ ok = $true; snap = $snap; index = $idx; node = $node }
  switch ($action) {
    'refresh' { return $out }
    'focus' { try { $el.SetFocus(); $out.via = 'uia-focus'; return $out } catch { return Fail 'ax_error' "could not focus the element" } }
    'setValue' {
      $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $vp.SetValue((Str $req.value)); $out.via = 'uia-set-value'; $out.valueLen = (Str $req.value).Length; return $out }
      return Fail 'no_action' 'the element offers no SetValue'
    }
    default {
      $p = $null
      try {
        if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); $out.via = 'uia-invoke'; $out.action = 'Press'; return $out }
        if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); $out.via = 'uia-toggle'; $out.action = 'Press'; return $out }
        if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); $out.via = 'uia-select'; $out.action = 'Press'; return $out }
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { $p.Expand(); $out.via = 'uia-expand'; $out.action = 'ShowMenu'; return $out }
      } catch { return Fail 'ax_error' "$action failed: $($_.Exception.Message)" }
      return Fail 'no_action' "the element offers no $action"
    }
  }
}

function Abs-Coords($x, $y) {
  $w = [AkronDd]::GetSystemMetrics(78); $h = [AkronDd]::GetSystemMetrics(79); $l = [AkronDd]::GetSystemMetrics(76); $t = [AkronDd]::GetSystemMetrics(77)
  return @([int](($x - $l) * 65535 / [Math]::Max(1, $w - 1)), [int](($y - $t) * 65535 / [Math]::Max(1, $h - 1)))
}
function Hwnd-At($x, $y, $pid) {
  $pt = New-Object AkronDd+POINT; $pt.X = [int]$x; $pt.Y = [int]$y
  $h = [AkronDd]::WindowFromPoint($pt)
  if ($h -eq [IntPtr]::Zero) { throw "no_window|no window at $x,$y" }
  $p = [uint32]0; [void][AkronDd]::GetWindowThreadProcessId($h, [ref]$p)
  if ([int]$p -ne [int]$pid) { throw "not_target|the window at $x,$y belongs to another process ($p), not $pid" }
  return $h
}
function LParam($x, $y) { return [IntPtr]((([int]$y -band 0xFFFF) -shl 16) -bor ([int]$x -band 0xFFFF)) }
function Do-Click($req) {
  $x = [int](Num $req.x 0); $y = [int](Num $req.y 0); $button = Str $req.button; if (-not $button) { $button = 'left' }
  $clicks = [int][Math]::Max(1, [Math]::Min(3, (Num $req.clicks 1))); $pid = [int](Num $req.pid 0)
  if ($pid -gt 0) {
    $h = Hwnd-At $x $y $pid
    $pt = New-Object AkronDd+POINT; $pt.X = $x; $pt.Y = $y; [void][AkronDd]::ScreenToClient($h, [ref]$pt)
    $lp = LParam $pt.X $pt.Y
    $down = $(if ($button -eq 'right') { 0x204 } else { 0x201 }); $up = $(if ($button -eq 'right') { 0x205 } else { 0x202 }); $wp = [IntPtr]$(if ($button -eq 'right') { 2 } else { 1 })
    [void][AkronDd]::PostMessage($h, 0x200, [IntPtr]0, $lp)
    for ($k = 0; $k -lt $clicks; $k++) { [void][AkronDd]::PostMessage($h, $(if ($k -eq 1) { 0x203 } else { $down }), $wp, $lp); [void][AkronDd]::PostMessage($h, $up, [IntPtr]0, $lp) }
    Mark
    return @{ ok = $true; via = 'post-message'; pid = $pid }
  }
  $a = Abs-Coords $x $y
  [AkronDd]::Mouse(([AkronDd]::MOUSEEVENTF_MOVE -bor [AkronDd]::MOUSEEVENTF_ABSOLUTE -bor [AkronDd]::MOUSEEVENTF_VIRTUALDESK), $a[0], $a[1], 0)
  Start-Sleep -Milliseconds 15
  $down = $(if ($button -eq 'right') { [AkronDd]::MOUSEEVENTF_RIGHTDOWN } else { [AkronDd]::MOUSEEVENTF_LEFTDOWN }); $up = $(if ($button -eq 'right') { [AkronDd]::MOUSEEVENTF_RIGHTUP } else { [AkronDd]::MOUSEEVENTF_LEFTUP })
  for ($k = 0; $k -lt $clicks; $k++) { [AkronDd]::Mouse($down, 0, 0, 0); [AkronDd]::Mouse($up, 0, 0, 0); if ($k -lt $clicks - 1) { Start-Sleep -Milliseconds 60 } }
  Mark
  return @{ ok = $true; via = 'send-input' }
}
function Do-Move($req) { [void][AkronDd]::SetCursorPos([int](Num $req.x 0), [int](Num $req.y 0)); Mark; return @{ ok = $true } }
function Focused-Hwnd($pid) {
  $fe = $null; try { $fe = $CT::FocusedElement } catch {}
  if ($fe -ne $null) { $h = [IntPtr]$fe.Current.NativeWindowHandle; if ($h -ne [IntPtr]::Zero) { $p = [uint32]0; [void][AkronDd]::GetWindowThreadProcessId($h, [ref]$p); if ([int]$p -eq [int]$pid) { return $h } } }
  $fg = [AkronDd]::GetForegroundWindow(); $p2 = [uint32]0; [void][AkronDd]::GetWindowThreadProcessId($fg, [ref]$p2)
  if ([int]$p2 -eq [int]$pid) { return $fg }
  throw "not_target|the focused window is not process $pid"
}
function Do-Type($req) {
  $text = Str $req.text; $pid = [int](Num $req.pid 0); $delay = [int][Math]::Max(0, [Math]::Min(200, (Num $req.keyDelayMs 8)))
  if ($pid -gt 0) {
    $h = Focused-Hwnd $pid
    foreach ($ch in $text.ToCharArray()) {
      if ($ch -eq "`n") { [void][AkronDd]::PostMessage($h, 0x100, [IntPtr]0x0D, [IntPtr]0); [void][AkronDd]::PostMessage($h, 0x101, [IntPtr]0x0D, [IntPtr]0) }
      elseif ($ch -ne "`r") { [void][AkronDd]::PostMessage($h, 0x102, [IntPtr][int]$ch, [IntPtr]0) }
      if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
    }
    Mark
    return @{ ok = $true; via = 'post-message'; chars = $text.Length }
  }
  foreach ($ch in $text.ToCharArray()) {
    if ($ch -eq "`n") { [AkronDd]::Key(0x0D, $false); [AkronDd]::Key(0x0D, $true) } elseif ($ch -ne "`r") { [AkronDd]::Unicode($ch) }
    if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
  }
  Mark
  return @{ ok = $true; via = 'send-input'; chars = $text.Length }
}
function Parse-Combo($combo) {
  $mods = New-Object System.Collections.ArrayList; $key = 0
  foreach ($part in ((Str $combo).ToLower() -split '[\+\-]' | Where-Object { $_ })) {
    if ($MODS.ContainsKey($part)) { [void]$mods.Add($MODS[$part]) }
    elseif ($VK.ContainsKey($part)) { $key = $VK[$part] }
    elseif ($part.Length -eq 1) { $key = ([AkronDd]::VkKeyScan([char]$part) -band 0xFF) }
    else { throw "bad_key|unknown key `"$part`"" }
  }
  if ($key -eq 0) { throw 'bad_key|no key in the combo' }
  return @{ mods = $mods; key = $key }
}
function Do-Key($req) {
  $c = Parse-Combo $req.combo; $pid = [int](Num $req.pid 0); $hold = [int][Math]::Max(0, [Math]::Min(2000, (Num $req.holdMs 0)))
  if ($pid -gt 0) {
    if ($c.mods.Count -gt 0) { return Fail 'bg_modifier' 'A key combination with modifiers cannot be posted to a background window on Windows; use Drive mode for it.' }
    $h = Focused-Hwnd $pid
    [void][AkronDd]::PostMessage($h, 0x100, [IntPtr]$c.key, [IntPtr]0); if ($hold -gt 0) { Start-Sleep -Milliseconds $hold }; [void][AkronDd]::PostMessage($h, 0x101, [IntPtr]$c.key, [IntPtr]0)
    Mark
    return @{ ok = $true; via = 'post-message' }
  }
  foreach ($m in $c.mods) { [AkronDd]::Key([uint16]$m, $false) }
  [AkronDd]::Key([uint16]$c.key, $false); if ($hold -gt 0) { Start-Sleep -Milliseconds $hold }; [AkronDd]::Key([uint16]$c.key, $true)
  foreach ($m in @($c.mods | Sort-Object -Descending)) { [AkronDd]::Key([uint16]$m, $true) }
  Mark
  return @{ ok = $true; via = 'send-input' }
}
function Do-Scroll($req) {
  $dx = [int](Num $req.dx 0); $dy = [int](Num $req.dy 0); $pid = [int](Num $req.pid 0)
  $p = New-Object AkronDd+POINT; [void][AkronDd]::GetCursorPos([ref]$p)
  if ($pid -gt 0) {
    $h = Hwnd-At $p.X $p.Y $pid
    $lp = LParam $p.X $p.Y
    if ($dy -ne 0) { [void][AkronDd]::PostMessage($h, 0x20A, [IntPtr]((-$dy * 120) -shl 16), $lp) }
    if ($dx -ne 0) { [void][AkronDd]::PostMessage($h, 0x20E, [IntPtr](($dx * 120) -shl 16), $lp) }
    Mark
    return @{ ok = $true; via = 'post-message' }
  }
  if ($dy -ne 0) { [AkronDd]::Mouse([AkronDd]::MOUSEEVENTF_WHEEL, 0, 0, [uint32](-$dy * 120)) }
  if ($dx -ne 0) { [AkronDd]::Mouse([AkronDd]::MOUSEEVENTF_HWHEEL, 0, 0, [uint32]($dx * 120)) }
  Mark
  return @{ ok = $true; via = 'send-input' }
}
function Do-Activity($req) {
  $li = New-Object AkronDd+LASTINPUTINFO; $li.cbSize = 8; [void][AkronDd]::GetLastInputInfo([ref]$li)
  $now = Tick(); $idle = [int]($now - $li.dwTime); $sincePost = [int]($now - $script:lastPostTick)
  $p = New-Object AkronDd+POINT; [void][AkronDd]::GetCursorPos([ref]$p)
  if ($req.rebaseline -eq $true -or $script:baseCursor -eq $null) { $script:baseCursor = @{ x = $p.X; y = $p.Y } }
  $moved = ([Math]::Abs($p.X - $script:baseCursor.x) -gt 2 -or [Math]::Abs($p.Y - $script:baseCursor.y) -gt 2)
  $window = [int](Num $req.windowMs 1200)
  # Windows has one idle clock for all input: it counts as the user's only when it is newer than our last post.
  $userInput = ($idle -lt $window) -and ($li.dwTime -gt ($script:lastPostTick + 50))
  return @{ ok = $true; sincePostMs = $sincePost; mouseIdleMs = $idle; keyIdleMs = $idle; clickIdleMs = $idle; scrollIdleMs = $idle; cursor = @{ x = $p.X; y = $p.Y }; pointerMoved = $moved; userInput = ($userInput -or ($moved -and $sincePost -gt 300)) }
}
function Do-Activate($req) {
  $pr = Find-Process $req.app
  if (-not $pr) { return Fail 'no_app' "No running app named `"$($req.app)`"" }
  [void][AkronDd]::SetForegroundWindow($pr.MainWindowHandle); Start-Sleep -Milliseconds 150
  return @{ ok = $true; app = (App-Info $pr.Id) }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $req = $null
  try { $req = ConvertFrom-Json -InputObject $line } catch { Out-Json (Fail 'bad_json' 'not JSON'); continue }
  $cmd = Str $req.cmd
  $res = $null
  try {
    switch ($cmd) {
      'ping' { $res = @{ ok = $true; version = $HELPER_VERSION; trusted = $true; platform = 'win32'; layout = 'uia' } }
      'front' { $res = @{ ok = $true; app = (Front-App).info } }
      'ax_tree' { $res = Ax-Tree $req }
      'ax_node' { $res = Ax-Node $req }
      'click' { $res = Do-Click $req }
      'move' { $res = Do-Move $req }
      'type' { $res = Do-Type $req }
      'key' { $res = Do-Key $req }
      'scroll' { $res = Do-Scroll $req }
      'activity' { $res = Do-Activity $req }
      'activate' { $res = Do-Activate $req }
      'signal' { $res = @{ ok = $true } }
      default { $res = Fail 'bad_cmd' "unknown command $cmd" }
    }
  } catch {
    $m = $_.Exception.Message
    if ($m -match '^([a-z_]+)\|(.*)$') { $res = Fail $Matches[1] $Matches[2] } else { $res = Fail 'error' $m }
  }
  if ($req.id -ne $null) { $res.id = $req.id }
  Out-Json $res
}
