# akron-drive.ps1 - the Windows hands and eyes of the Akron end-to-end robot.
#
# Same commands and the same one-line JSON answers as akron-drive.swift (macOS) and
# akron-drive.py (Linux). Finds controls through UI Automation (every top-level window of the
# app's processes, Chromium's web content included) and drives them with real SendInput mouse and
# keyboard events at a human pace. e2e/robot/platform.mjs maps the scenarios' macOS roles to the
# UI Automation names used here, and cmd+ to ctrl+.
#
#   akron-drive.ps1 trusted
#   akron-drive.ps1 front
#   akron-drive.ps1 activate <processName>
#   akron-drive.ps1 find  <processName> [--role R[,R2]] [--title T] [--contains C] [--password] [--all]
#   akron-drive.ps1 click <processName> [same filters] [--nth N]
#   akron-drive.ps1 clickxy <x> <y>
#   akron-drive.ps1 type  <processName> <text>    refuses when another app is in front (keystrokes are global)
#   akron-drive.ps1 key   <processName> <combo>   e.g. return, escape, ctrl+a, shift+tab, f5
#   akron-drive.ps1 texts <processName> [--limit N]
#   akron-drive.ps1 setvalue <processName> [filters]   value from AKRON_DRIVE_VALUE (never on the command line)
#   akron-drive.ps1 windows <processName>
#   akron-drive.ps1 screenshot <file.png> [x y w h]
#   akron-drive.ps1 closewindow <hwnd>
#
# Needs an interactive, unlocked desktop session (UI Automation and SendInput do not reach a
# service session or a locked screen). Run with Windows PowerShell 5.1 (on every Windows 10/11).
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Emit($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  [Console]::Out.WriteLine($json)
  if ($obj.ContainsKey('ok') -and -not $obj['ok']) { exit 1 }
  exit 0
}
function Fail([string]$msg) { Emit @{ ok = $false; error = $msg } }

try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
} catch { Fail "UI Automation assemblies are not available: $($_.Exception.Message)" }

if (-not ('AkronNative' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class AkronNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  const uint KEYEVENTF_KEYUP = 0x2, KEYEVENTF_UNICODE = 0x4, KEYEVENTF_EXTENDEDKEY = 0x1;
  const uint MOUSEEVENTF_LEFTDOWN = 0x2, MOUSEEVENTF_LEFTUP = 0x4;

  static void Send(INPUT i) { SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT Mouse(uint flags) { var i = new INPUT(); i.type = INPUT_MOUSE; i.u.mi.dwFlags = flags; return i; }
  static INPUT Kbd(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = INPUT_KEYBOARD; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  static bool Extended(ushort vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B; }

  // A real click: move, press ~60 ms, release, like a person.
  public static void Click(int x, int y) {
    SetCursorPos(x, y); Thread.Sleep(40);
    Send(Mouse(MOUSEEVENTF_LEFTDOWN)); Thread.Sleep(60);
    Send(Mouse(MOUSEEVENTF_LEFTUP)); Thread.Sleep(80);
  }
  public static void Key(ushort vk, bool up) {
    uint f = (up ? KEYEVENTF_KEYUP : 0) | (Extended(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
    Send(Kbd(vk, 0, f));
  }
  // Any character on any keyboard layout: a Unicode key event (Return and Tab as their real keys).
  public static void TypeText(string s) {
    foreach (char c in s) {
      if (c == '\n' || c == '\r') { Key(0x0D, false); Thread.Sleep(15); Key(0x0D, true); Thread.Sleep(35); continue; }
      if (c == '\t') { Key(0x09, false); Thread.Sleep(15); Key(0x09, true); Thread.Sleep(35); continue; }
      Send(Kbd(0, (ushort)c, KEYEVENTF_UNICODE)); Thread.Sleep(15);
      Send(Kbd(0, (ushort)c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)); Thread.Sleep(35);
    }
  }
  public static void Combo(ushort[] mods, ushort main) {
    foreach (var m in mods) { Key(m, false); Thread.Sleep(20); }
    Key(main, false); Thread.Sleep(40); Key(main, true); Thread.Sleep(20);
    for (int i = mods.Length - 1; i >= 0; i--) { Key(mods[i], true); Thread.Sleep(20); }
    Thread.Sleep(40);
  }
}
'@
}

# UI Automation rectangles and SendInput coordinates must both be physical pixels.
[void][AkronNative]::SetProcessDPIAware()

$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]

function Parse-Filter($list) {
  $f = @{ roles = @(); title = $null; contains = $null; nth = 0; all = $false; limit = 400; password = $false; subrole = $null }
  $i = 0
  while ($i -lt $list.Count) {
    $a = [string]$list[$i]; $v = if ($i + 1 -lt $list.Count) { [string]$list[$i + 1] } else { '' }
    switch ($a) {
      '--role' { $f.roles = @($v.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }); $i += 2 }
      '--subrole' { $f.subrole = $v; $i += 2 }
      '--title' { $f.title = $v; $i += 2 }
      '--contains' { $f.contains = $v; $i += 2 }
      '--nth' { $f.nth = [int]$v; $i += 2 }
      '--limit' { $f.limit = [int]$v; $i += 2 }
      '--all' { $f.all = $true; $i += 1 }
      '--password' { $f.password = $true; $i += 1 }
      default { $i += 1 }
    }
  }
  return $f
}

function Get-AppPids([string]$name) {
  $n = $name -replace '\.exe$', ''
  return @(Get-Process -Name $n -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
}

function Get-TopWindows($pids) {
  $root = $AE::RootElement
  $cond = [System.Windows.Automation.Condition]::TrueCondition
  $out = @()
  foreach ($w in $root.FindAll($TS::Children, $cond)) {
    try { if ($pids -contains $w.Current.ProcessId) { $out += $w } } catch {}
  }
  return $out
}

function Cached($e, $prop) {
  try { $v = $e.GetCachedPropertyValue($prop, $true) } catch { return $null }
  if ($v -eq $AE::NotSupported) { return $null }
  return $v
}

# One node per element: role (ControlType), localized role, label parts, frame, password flag.
function Walk-App([string]$name, [int]$limit = 20000) {
  $pids = Get-AppPids $name
  if ($pids.Count -eq 0) { Fail "app not running: $name" }
  $cr = New-Object System.Windows.Automation.CacheRequest
  $cr.TreeScope = $TS::Element
  $cr.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::Full
  foreach ($p in @($AE::NameProperty, $AE::ControlTypeProperty, $AE::LocalizedControlTypeProperty, $AE::BoundingRectangleProperty,
      $AE::HelpTextProperty, $AE::IsPasswordProperty, $AE::ProcessIdProperty,
      [System.Windows.Automation.ValuePattern]::ValueProperty,
      [System.Windows.Automation.SelectionItemPattern]::IsSelectedProperty,
      [System.Windows.Automation.TogglePattern]::ToggleStateProperty)) { $cr.Add($p) }
  $nodes = New-Object System.Collections.ArrayList
  $cr.Push()
  try {
    foreach ($w in (Get-TopWindows $pids)) {
      $all = $w.FindAll($TS::Subtree, [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($e in $all) {
        if ($nodes.Count -ge $limit) { break }
        $ct = Cached $e $AE::ControlTypeProperty
        $role = if ($ct) { ($ct.ProgrammaticName -replace '^ControlType\.', '') } else { '' }
        $lrole = [string](Cached $e $AE::LocalizedControlTypeProperty)
        $parts = New-Object System.Collections.ArrayList
        $nm = [string](Cached $e $AE::NameProperty)
        $help = [string](Cached $e $AE::HelpTextProperty)
        $val = [string](Cached $e ([System.Windows.Automation.ValuePattern]::ValueProperty))
        foreach ($s in @($nm, $help, $val)) { if ($s -and -not $parts.Contains($s)) { [void]$parts.Add($s) } }
        # Like AXValue on a Mac: a radio button or check box ends its label with 1 (on) or 0 (off).
        if ($role -eq 'RadioButton' -or $role -eq 'CheckBox') {
          $sel = Cached $e ([System.Windows.Automation.SelectionItemPattern]::IsSelectedProperty)
          $tog = Cached $e ([System.Windows.Automation.TogglePattern]::ToggleStateProperty)
          $on = ($sel -eq $true) -or ($tog -ne $null -and [string]$tog -eq 'On')
          [void]$parts.Add($(if ($on) { '1' } else { '0' }))
        }
        $r = Cached $e $AE::BoundingRectangleProperty
        $frame = $null
        if ($r -and -not $r.IsEmpty -and -not [double]::IsInfinity($r.Width)) { $frame = @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height } }
        [void]$nodes.Add(@{ el = $e; role = $role; lrole = $lrole; label = ($parts -join ' | '); frame = $frame; password = ((Cached $e $AE::IsPasswordProperty) -eq $true) })
      }
    }
  } finally { $cr.Pop() }
  return $nodes
}

function Test-Match($n, $f) {
  if ($f.roles.Count -gt 0) {
    $hit = $false
    foreach ($r in $f.roles) { if ($n.role -ieq $r -or $n.lrole -ieq $r) { $hit = $true; break } }
    if (-not $hit) { return $false }
  }
  if ($f.password -and -not $n.password) { return $false }
  if ($f.title) {
    $hit = $false
    foreach ($p in ($n.label -split ' \| ')) { if ($p -ieq $f.title) { $hit = $true; break } }
    if (-not $hit) { return $false }
  }
  if ($f.contains -and ($n.label.IndexOf($f.contains, [StringComparison]::OrdinalIgnoreCase) -lt 0)) { return $false }
  if (-not $n.frame -or $n.frame.w -le 0 -or $n.frame.h -le 0) { return $false }
  return $true
}

function Describe($n) {
  $l = $n.label; if ($l.Length -gt 200) { $l = $l.Substring(0, 200) }
  return @{ role = $n.role; label = $l; x = $n.frame.x; y = $n.frame.y; w = $n.frame.w; h = $n.frame.h }
}

function Get-Hits($nodes, $f) {
  $seen = @{}
  $hits = New-Object System.Collections.ArrayList
  foreach ($n in $nodes) {
    if (-not (Test-Match $n $f)) { continue }
    $k = "$($n.role)|$($n.label)|$($n.frame.x),$($n.frame.y),$($n.frame.w),$($n.frame.h)"
    if ($seen.ContainsKey($k)) { continue }
    $seen[$k] = 1; [void]$hits.Add($n)
  }
  return ,$hits
}

function Get-ForegroundPid {
  $h = [AkronNative]::GetForegroundWindow(); $fpid = [uint32]0
  [void][AkronNative]::GetWindowThreadProcessId($h, [ref]$fpid)
  return [int]$fpid
}

function Get-VisibleWindows($pids) {
  $script:found = New-Object System.Collections.ArrayList
  $script:enumPids = @($pids)
  $cb = [AkronNative+EnumProc]{
    param($h, $l)
    $wpid = [uint32]0
    [void][AkronNative]::GetWindowThreadProcessId($h, [ref]$wpid)
    if ($script:enumPids -contains [int]$wpid -and [AkronNative]::IsWindowVisible($h) -and -not [AkronNative]::IsIconic($h)) {
      $ex = [AkronNative]::GetWindowLong($h, -20)
      $owner = [AkronNative]::GetWindow($h, 4)  # GW_OWNER: menus and tooltips are owned popups
      if (($ex -band 0x80) -eq 0 -and $owner -eq [IntPtr]::Zero) {   # not WS_EX_TOOLWINDOW
        $r = New-Object AkronNative+RECT
        [void][AkronNative]::GetWindowRect($h, [ref]$r)
        $w = $r.Right - $r.Left; $hh = $r.Bottom - $r.Top
        if ($w -gt 0 -and $hh -gt 0) { [void]$script:found.Add(@{ id = $h.ToInt64(); x = $r.Left; y = $r.Top; w = $w; h = $hh }) }
      }
    }
    return $true
  }
  [void][AkronNative]::EnumWindows($cb, [IntPtr]::Zero)
  return ,$script:found
}

# Item 5: SendInput goes to whatever window is in front, so type and key refuse unless the target app is.
function Require-Front([string]$name) {
  $pids = Get-AppPids $name
  if ($pids.Count -eq 0) { Fail "app not running: $name" }
  $fpid = Get-ForegroundPid
  if (-not ($pids -contains $fpid)) {
    $front = ''; try { $front = (Get-Process -Id $fpid).ProcessName } catch {}
    Fail "another app is in front: $front (wanted $name); nothing was typed"
  }
}
# Item 12: a click lands only inside one of the app's own windows.
function Test-InsideAppWindow($pids, [int]$x, [int]$y) {
  foreach ($w in (Get-VisibleWindows $pids)) {
    if ($x -ge $w.x -and $x -lt ($w.x + $w.w) -and $y -ge $w.y -and $y -lt ($w.y + $w.h)) { return $true }
  }
  return $false
}

function Activate-App([string]$name) {
  $pids = Get-AppPids $name
  if ($pids.Count -eq 0) { Fail "app not running: $name" }
  $wins = Get-VisibleWindows $pids
  $h = if ($wins.Count -gt 0) { [IntPtr]$wins[0].id } else { (Get-Process -Id $pids | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle }
  if (-not $h -or $h -eq [IntPtr]::Zero) { Fail "no window for $name" }
  if ([AkronNative]::IsIconic($h)) { [void][AkronNative]::ShowWindow($h, 9) }
  # Windows only lets the foreground app hand over focus; a tap of Alt counts as user input.
  [AkronNative]::Key(0x12, $false); [AkronNative]::Key(0x12, $true)
  [void][AkronNative]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 400
}

$NAMED = @{ 'return' = 0x0D; 'enter' = 0x0D; 'tab' = 0x09; 'space' = 0x20; 'delete' = 0x08; 'backspace' = 0x08; 'escape' = 0x1B; 'esc' = 0x1B;
  'left' = 0x25; 'up' = 0x26; 'right' = 0x27; 'down' = 0x28; 'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22; 'forwarddelete' = 0x2E;
  ',' = 0xBC; '.' = 0xBE; '/' = 0xBF; '-' = 0xBD; '=' = 0xBB; ';' = 0xBA; "'" = 0xDE; '[' = 0xDB; ']' = 0xDD; '\' = 0xDC; '`' = 0xC0 }
$MODS = @{ 'ctrl' = 0x11; 'control' = 0x11; 'cmd' = 0x11; 'command' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'option' = 0x12; 'win' = 0x5B; 'super' = 0x5B; 'meta' = 0x5B }

function Press-Combo([string]$combo) {
  $mods = @(); $main = $null
  foreach ($p in $combo.ToLower().Split('+')) {
    if ($MODS.ContainsKey($p)) { $mods += [uint16]$MODS[$p] } else { $main = $p }
  }
  if (-not $main) { Fail "no key in combo: $combo" }
  $vk = $null
  if ($NAMED.ContainsKey($main)) { $vk = $NAMED[$main] }
  elseif ($main -match '^f([1-9]|1[0-2])$') { $vk = 0x6F + [int]$Matches[1] }
  elseif ($main.Length -eq 1 -and $main -match '[a-z0-9]') { $vk = [int][char]$main.ToUpper() }
  if ($null -eq $vk) { Fail "unknown key: $main" }
  [AkronNative]::Combo([uint16[]]$mods, [uint16]$vk)
}

# ---------------------------------------------------------------- commands
if ($args.Count -lt 1) { Fail 'usage: akron-drive.ps1 <command> ...' }
$cmd = [string]$args[0]
$rest = @($args | Select-Object -Skip 1)

switch ($cmd) {
  'trusted' {
    # No permission prompt on Windows, but UI Automation needs a real interactive desktop.
    $ok = [Environment]::UserInteractive
    $desk = $null
    try { $desk = $AE::RootElement.Current.Name } catch { $ok = $false }
    Emit @{ ok = $true; trusted = [bool]$ok; desktop = [string]$desk }
  }
  'front' {
    $fpid = Get-ForegroundPid
    $name = ''
    try { $name = (Get-Process -Id $fpid).ProcessName } catch {}
    Emit @{ ok = $true; bundleId = $name; pid = $fpid }
  }
  'activate' {
    if ($rest.Count -lt 1) { Fail 'activate needs a process name' }
    Activate-App $rest[0]
    $name = ''; try { $name = (Get-Process -Id (Get-ForegroundPid)).ProcessName } catch {}
    Emit @{ ok = $true; front = $name }
  }
  { $_ -in 'find', 'click', 'texts' } {
    if ($rest.Count -lt 1) { Fail "$cmd needs a process name" }
    $name = $rest[0]
    $f = Parse-Filter @($rest | Select-Object -Skip 1)
    $nodes = Walk-App $name
    if ($cmd -eq 'texts') {
      $texts = @($nodes | Where-Object { ($_.role -in 'Text', 'Edit', 'Document' -or $_.lrole -ieq 'heading') -and $_.label } | ForEach-Object { $_.label })
      $tail = if ($texts.Count -gt $f.limit) { $texts[($texts.Count - $f.limit)..($texts.Count - 1)] } else { $texts }
      Emit @{ ok = $true; count = $texts.Count; texts = @($tail) }
    }
    $hits = Get-Hits $nodes $f
    if ($cmd -eq 'find') {
      $list = if ($f.all) { $hits } else { @($hits | Select-Object -First 25) }
      Emit @{ ok = $true; count = $hits.Count; matches = @($list | ForEach-Object { Describe $_ }) }
    }
    if ($f.nth -ge $hits.Count) { Fail "no element matches $($rest -join ' ')" }
    $n = $hits[$f.nth]
    $pids = Get-AppPids $name
    if (-not ($pids -contains (Get-ForegroundPid))) { Activate-App $name }
    $cx = [int]($n.frame.x + $n.frame.w / 2); $cy = [int]($n.frame.y + $n.frame.h / 2)
    if (-not (Test-InsideAppWindow $pids $cx $cy)) { Fail "element centre ($cx, $cy) is outside every window of ${name}: not clicked" }
    [AkronNative]::Click($cx, $cy)
    Emit @{ ok = $true; clicked = (Describe $n) }
  }
  'setvalue' {
    # Password boxes and long text: set through UI Automation. The value comes from the
    # environment so it never shows in the process list or a log.
    if ($rest.Count -lt 1) { Fail 'setvalue needs a process name' }
    $value = [string]$env:AKRON_DRIVE_VALUE
    $f = Parse-Filter @($rest | Select-Object -Skip 1)
    $hits = Get-Hits (Walk-App $rest[0]) $f
    if ($f.nth -ge $hits.Count) { Fail "no element matches $($rest -join ' ')" }
    $el = $hits[$f.nth].el
    try {
      $el.SetFocus()
      $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $vp.SetValue($value)
    } catch { Fail "could not set value ($($_.Exception.Message))" }
    Emit @{ ok = $true }
  }
  'windows' {
    if ($rest.Count -lt 1) { Fail 'windows needs a process name' }
    $pids = Get-AppPids $rest[0]
    $wins = if ($pids.Count) { Get-VisibleWindows $pids } else { @() }
    Emit @{ ok = $true; windows = @($wins) }
  }
  'clickxy' {
    if ($rest.Count -lt 2) { Fail 'clickxy needs x y' }
    [AkronNative]::Click([int][double]$rest[0], [int][double]$rest[1])
    Emit @{ ok = $true }
  }
  'type' {
    if ($rest.Count -lt 1) { Fail 'type needs a process name and the text' }
    Require-Front $rest[0]
    [AkronNative]::TypeText((@($rest | Select-Object -Skip 1) -join ' '))
    Emit @{ ok = $true }
  }
  'key' {
    if ($rest.Count -lt 2) { Fail 'key needs a process name and a combo' }
    Require-Front $rest[0]
    Press-Combo $rest[1]
    Emit @{ ok = $true }
  }
  'screenshot' {
    if ($rest.Count -lt 1) { Fail 'screenshot needs a file' }
    $file = $rest[0]
    if ($rest.Count -ge 5) { $x = [int]$rest[1]; $y = [int]$rest[2]; $w = [int]$rest[3]; $h = [int]$rest[4] }
    else { $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen; $x = $vs.X; $y = $vs.Y; $w = $vs.Width; $h = $vs.Height }
    if ($w -le 0 -or $h -le 0) { Fail 'empty screenshot area' }
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try { $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size); $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png) }
    catch { Fail "screenshot failed ($($_.Exception.Message))" }
    finally { $g.Dispose(); $bmp.Dispose() }
    Emit @{ ok = $true; file = $file }
  }
  'closewindow' {
    if ($rest.Count -lt 1) { Fail 'closewindow needs a window id' }
    [void][AkronNative]::PostMessage([IntPtr][int64]$rest[0], 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)  # WM_CLOSE
    Emit @{ ok = $true }
  }
  default { Fail "unknown command $cmd" }
}
