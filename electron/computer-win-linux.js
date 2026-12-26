'use strict';
/**
 * Cross-platform Windows 11/10 & Linux (X11 + Wayland) backends for Computer Use 2.0.
 * Zero native C++ addons (`npmRebuild: false` safe):
 *   - Windows (`win32`): PowerShell + .NET P/Invoke (`user32.dll` Per-Monitor DPI v2 +
 *                        `SendInput` Unicode + `System.Drawing` + `UIAutomationClient`)
 *   - Linux (`linux`):   X11 (`xdotool`, `wmctrl`, `scrot`, `import`, `xclip`) +
 *                        Wayland (`ydotool`, `wtype`, `grim`, `spectacle`, `wl-copy`) + AT-SPI2
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Windows PowerShell 5.1 reads a BOM-less .ps1 as ANSI and uses the OEM code
// page for stdin/stdout, so accents, CJK and emoji arrived as mojibake. Every
// script now starts with a UTF-8 console header and is written with a BOM.
const PS_UTF8_HEADER = '[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n';
function buildPsScript(script) { return PS_UTF8_HEADER + String(script); }

// PowerShell ends a single-quoted string at ASCII ' and at the curly quotes
// U+2018, U+2019, U+201A and U+201B; each is doubled to stay literal.
function psEscapeSingle(v) {
  return String(v == null ? '' : v).replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c);
}

// Linux open_app: never a shell. URLs and paths go to xdg-open; anything else is
// a command name plus literal arguments for spawn().
function linuxOpenCommand(target) {
  const t = String(target || '').trim();
  if (!t) throw new Error('open_app needs an app name, path or URL');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || t.startsWith('/') || t.startsWith('~') || t.startsWith('./')) {
    return { cmd: 'xdg-open', args: [t.replace(/^~(?=\/)/, os.homedir())] };
  }
  const parts = t.split(/\s+/);
  if (parts[0].startsWith('-')) throw new Error('open_app: invalid app name');
  return { cmd: parts[0], args: parts.slice(1) };
}

function runPS(script, { timeout = 20000, input, env } = {}) {
  const tmp = path.join(os.tmpdir(), `akron-cu-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.ps1`);
  fs.writeFileSync(tmp, '\uFEFF' + buildPsScript(script), 'utf8');
  try {
    const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp], {
      input: input != null ? String(input) : undefined,
      env: env ? { ...process.env, ...env } : undefined,
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error((r.stderr || r.stdout || `PowerShell exit ${r.status}`).trim());
    return String(r.stdout || '').trim();
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
  }
}

/**
 * 60Hz cubic ease-out trajectory (`1 - (1 - t)^3`), matching Claude Desktop `XOa`/`YOa`.
 * Returns intermediate points from `(x0, y0)` to `(x1, y1)` ending at `(x1, y1)`.
 */
function computeGlidePoints(x0, y0, x1, y1, { maxSteps = 14 } = {}) {
  const sx = Math.round(Number(x0) || 0);
  const sy = Math.round(Number(y0) || 0);
  const tx = Math.round(Number(x1) || 0);
  const ty = Math.round(Number(y1) || 0);
  const dist = Math.hypot(tx - sx, ty - sy);
  if (!Number.isFinite(dist) || dist < 12) return [{ x: tx, y: ty }];
  const steps = Math.min(Math.max(4, Math.round(dist / 65)), maxSteps);
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const ease = 1 - Math.pow(1 - i / steps, 3);
    pts.push({
      x: Math.round(sx + (tx - sx) * ease),
      y: Math.round(sy + (ty - sy) * ease),
    });
  }
  return pts;
}

const WIN_USER32_PREAMBLE = `
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class AkronWin32 {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public long pad1;
    [FieldOffset(8)] public long pad2;
    [FieldOffset(16)] public long pad3;
    [FieldOffset(24)] public long pad4;
  }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT {
    public uint type;
    public INPUTUNION U;
  }
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  public static void EnableDpi() {
    try {
      if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware();
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }
  public static void TypeUnicode(string text) {
    if (string.IsNullOrEmpty(text)) return;
    foreach (char ch in text) {
      if (ch == '\\r') continue;
      if (ch == '\\n') {
        keybd_event(0x0D, 0, 0, UIntPtr.Zero);
        keybd_event(0x0D, 0, 2, UIntPtr.Zero);
        continue;
      }
      var list = new INPUT[2];
      list[0].type = 1;
      list[0].U.ki.wScan = (ushort)ch;
      list[0].U.ki.dwFlags = 0x0004; // KEYEVENTF_UNICODE
      list[1].type = 1;
      list[1].U.ki.wScan = (ushort)ch;
      list[1].U.ki.dwFlags = 0x0004 | 0x0002; // KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
      SendInput(2, list, Marshal.SizeOf(typeof(INPUT)));
    }
  }
}
"@ -ErrorAction SilentlyContinue
`;

function winKeyCodeFor(token) {
  const t = String(token || '').toLowerCase().trim();
  const map = {
    ctrl: 0x11, control: 0x11, alt: 0x12, option: 0x12, shift: 0x10,
    win: 0x5B, meta: 0x5B, cmd: 0x5B, command: 0x5B, super: 0x5B,
    enter: 0x0D, return: 0x0D, tab: 0x09, space: 0x20, backspace: 0x08, delete: 0x08,
    forwarddelete: 0x2E, del: 0x2E, esc: 0x1B, escape: 0x1B,
    left: 0x25, up: 0x26, right: 0x27, down: 0x28,
    home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
    f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75,
    f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7A, f12: 0x7B,
    ';': 0xBA, semicolon: 0xBA, '=': 0xBB, '+': 0xBB, equal: 0xBB, plus: 0xBB,
    ',': 0xBC, comma: 0xBC, '-': 0xBD, '_': 0xBD, minus: 0xBD,
    '.': 0xBE, period: 0xBE, '/': 0xBF, slash: 0xBF, '`': 0xC0, grave: 0xC0,
    '[': 0xDB, bracketleft: 0xDB, '\\': 0xDC, backslash: 0xDC, ']': 0xDD, bracketright: 0xDD,
    "'": 0xDE, quote: 0xDE,
    insert: 0x2D, ins: 0x2D, pgup: 0x21, pgdn: 0x22, pgdown: 0x22, capslock: 0x14, numlock: 0x90, scrolllock: 0x91,
    printscreen: 0x2C, prtsc: 0x2C, pause: 0x13, menu: 0x5D, apps: 0x5D,
    arrowleft: 0x25, arrowup: 0x26, arrowright: 0x27, arrowdown: 0x28,
  };
  if (map[t] != null) return map[t];
  if (/^[a-z0-9]$/.test(t)) return t.toUpperCase().charCodeAt(0);
  return null;
}

function buildWinMousePs(kind, opts = {}) {
  const x = Math.round(Number(opts.x) || 0);
  const y = Math.round(Number(opts.y) || 0);
  const x2 = Math.round(Number(opts.x2 != null ? opts.x2 : x));
  const y2 = Math.round(Number(opts.y2 != null ? opts.y2 : y));
  const btn = opts.btn != null ? opts.btn : ({ left: 0, right: 1, middle: 2 }[opts.button] ?? 0);
  const downFlag = btn === 1 ? '0x0008' : btn === 2 ? '0x0020' : '0x0002';
  const upFlag = btn === 1 ? '0x0010' : btn === 2 ? '0x0040' : '0x0004';
  const clicks = opts.triple ? 3 : (opts.double ? 2 : 1);

  const glideSteps = (opts.glideFrom && (kind === 'move' || kind === 'click'))
    ? computeGlidePoints(opts.glideFrom.x, opts.glideFrom.y, x, y, { maxSteps: 10 })
      .slice(0, -1)
      .map((pt) => `[AkronWin32]::SetCursorPos(${pt.x}, ${pt.y}) | Out-Null\nStart-Sleep -Milliseconds 10`)
      .join('\n')
    : '';

  if (kind === 'move') {
    return `${WIN_USER32_PREAMBLE}\n[AkronWin32]::EnableDpi() | Out-Null\n${glideSteps ? glideSteps + '\n' : ''}[AkronWin32]::SetCursorPos(${x}, ${y}) | Out-Null\n"ok"`;
  }
  if (kind === 'down') {
    return `${WIN_USER32_PREAMBLE}\n[AkronWin32]::EnableDpi() | Out-Null\n[AkronWin32]::SetCursorPos(${x}, ${y}) | Out-Null\n[AkronWin32]::mouse_event(${downFlag}, 0, 0, 0, [UIntPtr]::Zero)\n"ok"`;
  }
  if (kind === 'up') {
    return `${WIN_USER32_PREAMBLE}\n[AkronWin32]::EnableDpi() | Out-Null\n[AkronWin32]::SetCursorPos(${x}, ${y}) | Out-Null\n[AkronWin32]::mouse_event(${upFlag}, 0, 0, 0, [UIntPtr]::Zero)\n"ok"`;
  }
  if (kind === 'drag') {
    const dragPts = computeGlidePoints(x, y, x2, y2, { maxSteps: 10 })
      .map((pt) => `[AkronWin32]::SetCursorPos(${pt.x}, ${pt.y}) | Out-Null\nStart-Sleep -Milliseconds 14`)
      .join('\n');
    return `${WIN_USER32_PREAMBLE}
[AkronWin32]::EnableDpi() | Out-Null
[AkronWin32]::SetCursorPos(${x}, ${y}) | Out-Null
Start-Sleep -Milliseconds 25
[AkronWin32]::mouse_event(${downFlag}, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 35
${dragPts}
Start-Sleep -Milliseconds 25
[AkronWin32]::mouse_event(${upFlag}, 0, 0, 0, [UIntPtr]::Zero)
"ok"`;
  }
  const clickCalls = Array.from({ length: clicks }, () => `[AkronWin32]::mouse_event(${downFlag}, 0, 0, 0, [UIntPtr]::Zero)\n[AkronWin32]::mouse_event(${upFlag}, 0, 0, 0, [UIntPtr]::Zero)`).join('\nStart-Sleep -Milliseconds 35\n');
  return `${WIN_USER32_PREAMBLE}\n[AkronWin32]::EnableDpi() | Out-Null\n${glideSteps ? glideSteps + '\n' : ''}[AkronWin32]::SetCursorPos(${x}, ${y}) | Out-Null\nStart-Sleep -Milliseconds 18\n${clickCalls}\n"ok"`;
}

function buildWinUnicodeTypePs() {
  return `${WIN_USER32_PREAMBLE}\n[AkronWin32]::EnableDpi() | Out-Null\n$txt = [Console]::In.ReadToEnd()\n[AkronWin32]::TypeUnicode($txt)\n"ok"`;
}

function buildWinKeyPs(keys, holdMs = 0) {
  const parts = String(keys || '').toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  const vks = parts.map(winKeyCodeFor);
  // Hunt 61: an unknown key was left out, so "shift+insert" pressed Shift alone and was reported as done.
  if (!vks.length || vks.some((n) => n == null)) throw new Error(`Unsupported Windows key chord: ${keys}`);
  const downs = vks.map((k) => `[AkronWin32]::keybd_event(${k}, 0, 0, [UIntPtr]::Zero)`).join('\n');
  const ups = [...vks].reverse().map((k) => `[AkronWin32]::keybd_event(${k}, 0, 2, [UIntPtr]::Zero)`).join('\n');
  const hold = holdMs > 0 ? `Start-Sleep -Milliseconds ${Math.min(Math.max(50, Math.round(holdMs)), 10000)}` : 'Start-Sleep -Milliseconds 25';
  return `${WIN_USER32_PREAMBLE}\n[AkronWin32]::EnableDpi() | Out-Null\n${downs}\n${hold}\n${ups}\n"ok"`;
}

function winScreenPointsSync(displayIndex = 0) {
  try {
    const idx = Math.max(0, Number(displayIndex) || 0);
    const out = runPS(`
Add-Type -AssemblyName System.Windows.Forms
${WIN_USER32_PREAMBLE}
$lw = [System.Windows.Forms.SystemInformation]::PrimaryMonitorSize.Width
[AkronWin32]::EnableDpi() | Out-Null
$screens = [System.Windows.Forms.Screen]::AllScreens
$idx = [Math]::Min(${idx}, $screens.Length - 1)
$bounds = $screens[$idx].Bounds
$scale = if ($idx -eq 0 -and $lw -gt 0) { [Math]::Round($bounds.Width / $lw, 2) } else { 1 }
ConvertTo-Json @{
  width = [int]$bounds.Width;
  height = [int]$bounds.Height;
  originX = [int]$bounds.X;
  originY = [int]$bounds.Y;
  displayCount = [int]$screens.Length;
  displayIndex = [int]$idx;
  scale = $scale
} -Compress
`, { timeout: 6000 });
    if (out) {
      const p = JSON.parse(out);
      return {
        width: Number(p.width) || 1920,
        height: Number(p.height) || 1080,
        originX: Number(p.originX) || 0,
        originY: Number(p.originY) || 0,
        displayCount: Number(p.displayCount) || 1,
        displayIndex: Number(p.displayIndex) || 0,
        scale: Number(p.scale) || 1,
      };
    }
  } catch (_) {}
  return { width: 1920, height: 1080, originX: 0, originY: 0, displayCount: 1, displayIndex: 0, scale: 1 };
}

function winScreenshot(file, region = null, displayIndex = 0) {
  const r = region
    ? { x: Math.round(region.x), y: Math.round(region.y), w: Math.max(1, Math.round(region.w)), h: Math.max(1, Math.round(region.h)) }
    : null;
  const escaped = psEscapeSingle(file);
  const out = runPS(`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
${WIN_USER32_PREAMBLE}
[AkronWin32]::EnableDpi() | Out-Null
$screens = [System.Windows.Forms.Screen]::AllScreens
$idx = [Math]::Min([Math]::Max(0, ${Number(displayIndex) || 0}), $screens.Length - 1)
$bounds = $screens[$idx].Bounds
${r
  ? `$rx = ${r.x}; $ry = ${r.y}; $rw = ${r.w}; $rh = ${r.h}`
  : `$rx = $bounds.X; $ry = $bounds.Y; $rw = $bounds.Width; $rh = $bounds.Height`}
$bmp = New-Object System.Drawing.Bitmap($rw, $rh)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($rx, $ry, 0, 0, (New-Object System.Drawing.Size($rw, $rh)))
$g.Dispose()
$bmp.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
ConvertTo-Json @{ width = [int]$rw; height = [int]$rh; originX = [int]$bounds.X; originY = [int]$bounds.Y } -Compress
`, { timeout: 20000 });
  return JSON.parse(out);
}

function winListWindows() {
  const out = runPS(`
${WIN_USER32_PREAMBLE}
[AkronWin32]::EnableDpi() | Out-Null
$rows = New-Object System.Collections.ArrayList
[AkronWin32]::EnumWindows({
  param($hWnd, $lParam)
  if (-not [AkronWin32]::IsWindowVisible($hWnd)) { return $true }
  $sb = New-Object System.Text.StringBuilder 512
  [void][AkronWin32]::GetWindowText($hWnd, $sb, $sb.Capacity)
  $title = $sb.ToString().Trim()
  if (-not $title) { return $true }
  $rect = New-Object AkronWin32+RECT
  [void][AkronWin32]::GetWindowRect($hWnd, [ref]$rect)
  $w = $rect.Right - $rect.Left; $h = $rect.Bottom - $rect.Top
  if ($w -lt 20 -or $h -lt 20) { return $true }
  [uint32]$wpid = 0
  [void][AkronWin32]::GetWindowThreadProcessId($hWnd, [ref]$wpid)
  $proc = Get-Process -Id $wpid -ErrorAction SilentlyContinue
  $appName = if ($proc) { $proc.ProcessName } else { "pid:$wpid" }
  [void]$rows.Add(@{ windowId = $hWnd.ToInt64(); app = $appName; title = $title; x = $rect.Left; y = $rect.Top; width = $w; height = $h })
  return $true
}, [IntPtr]::Zero) | Out-Null
ConvertTo-Json $rows -Compress
`);
  const parsed = out ? JSON.parse(out) : [];
  return Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
}

/**
 * UI Automation walk for ax_find / ax_click (pure script builder; tested). The old
 * loop read at most 350 elements; this one reads them all within a time budget
 * and pages with `offset`. With `pressNth` it presses that match through a UIA
 * pattern (Invoke, then Toggle, SelectionItem, ExpandCollapse) and reports which,
 * or `via: "none"` so the caller clicks the element's centre instead.
 */
function buildWinAxPs({ app = '', query = '', role = '', maxResults = 40, offset = 0, budgetMs = 4000, pressNth = null, double = false } = {}) {
  const esc = (v) => psEscapeSingle(v || '');
  const press = pressNth != null;
  return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
${WIN_USER32_PREAMBLE}
[AkronWin32]::EnableDpi() | Out-Null
$target = [AkronWin32]::GetForegroundWindow()
$appFilter = '${esc(app)}'
if ($appFilter) {
  Get-Process | Where-Object { $_.ProcessName -like "*$appFilter*" -and $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1 | ForEach-Object { $target = $_.MainWindowHandle }
}
if ($target -eq [IntPtr]::Zero) { ${press ? '"{}"' : '"[]"'}; exit 0 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($target)
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$budget = ${Math.min(15000, Math.max(200, Number(budgetMs) || 4000))}
$q = '${esc(query).toLowerCase()}'
$r = '${esc(role).toLowerCase()}'
$want = ${press ? 400 : Math.max(0, Number(offset) || 0) + Math.min(Math.max(1, Number(maxResults) || 40), 400)}
$res = New-Object System.Collections.ArrayList
$els = New-Object System.Collections.ArrayList
$exact = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt $all.Count; $i++) {
  if ($sw.ElapsedMilliseconds -gt $budget -or $res.Count -ge $want) { break }
  $el = $all.Item($i)
  try {
    $name = [string]$el.Current.Name
    $aid = [string]$el.Current.AutomationId
    $ctype = [string]$el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "")
    $rect = $el.Current.BoundingRectangle
  } catch { continue }
  if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { continue }
  if ($q -and ($name.ToLower().IndexOf($q) -lt 0) -and ($aid.ToLower().IndexOf($q) -lt 0)) { continue }
  if ($r -and ($ctype.ToLower().IndexOf($r) -lt 0)) { continue }
  if ($q -and (($name.Trim().ToLower() -eq $q) -or ($aid.Trim().ToLower() -eq $q))) { [void]$exact.Add($res.Count) }
  [void]$els.Add($el)
  [void]$res.Add(@{
    role = $ctype; title = $name; identifier = $aid; x = [int]$rect.X; y = [int]$rect.Y;
    width = [int]$rect.Width; height = [int]$rect.Height;
    centerX = [int]($rect.X + $rect.Width / 2); centerY = [int]($rect.Y + $rect.Height / 2)
  })
}
${press ? `$pool = if ($exact.Count -gt 0) { $exact } else { 0..($res.Count - 1) }
$nth = ${Math.max(0, Number(pressNth) || 0)}
if ($res.Count -eq 0 -or $nth -ge @($pool).Count) { "{}"; exit 0 }
$pick = @($pool)[$nth]
$hit = $els[$pick]
$via = 'none'; $action = ''
if (-not $${double ? 'true' : 'false'}) {
  $p = $null
  try {
    if ($hit.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); $via = 'uia-invoke'; $action = 'Invoke' }
    elseif ($hit.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); $via = 'uia-toggle'; $action = 'Toggle' }
    elseif ($hit.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); $via = 'uia-select'; $action = 'Select' }
    elseif ($hit.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { $p.Expand(); $via = 'uia-expand'; $action = 'Expand' }
  } catch { $via = 'none' }
}
ConvertTo-Json @{ via = $via; action = $action; item = $res[$pick]; matches = $res.Count } -Compress -Depth 4` : `$page = @($res | Select-Object -Skip ${Math.max(0, Number(offset) || 0)})
ConvertTo-Json $page -Compress`}
`;
}

function winAxFind({ app = '', query = '', role = '', maxResults = 40, offset = 0, budgetMs } = {}) {
  const out = runPS(buildWinAxPs({ app, query, role, maxResults, offset, budgetMs }), { timeout: 25000 });
  const parsed = out ? JSON.parse(out) : [];
  return Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
}

/** ax_click on Windows: { via, action, item, matches } — via "none" means click the item's centre. */
function winAxPress({ app = '', query = '', role = '', nth = 0, double = false, budgetMs } = {}) {
  const out = runPS(buildWinAxPs({ app, query, role, budgetMs, pressNth: Math.max(0, Number(nth) || 0), double }), { timeout: 25000 });
  const parsed = out ? JSON.parse(out) : {};
  return parsed && parsed.item ? parsed : null;
}

function winAppMenu({ app = '', menuPath = [] } = {}) {
  const segments = Array.isArray(menuPath) ? menuPath.map(String).filter(Boolean) : [];
  if (segments.length < 2) throw new Error('winAppMenu requires menuPath with at least [menuName, itemName].');
  const escapedApp = psEscapeSingle(app || '');
  const jsonPath = psEscapeSingle(JSON.stringify(segments));
  return runPS(`
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
${WIN_USER32_PREAMBLE}
$target = [AkronWin32]::GetForegroundWindow()
$appFilter = '${escapedApp}'
if ($appFilter) {
  Get-Process | Where-Object { $_.ProcessName -like "*$appFilter*" -and $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1 | ForEach-Object { $target = $_.MainWindowHandle }
}
if ($target -eq [IntPtr]::Zero) { throw "No target window found" }
$cur = [System.Windows.Automation.AutomationElement]::FromHandle($target)
$segs = ConvertFrom-Json '${jsonPath}'
for ($idx = 0; $idx -lt $segs.Count; $idx++) {
  $want = [string]$segs[$idx]
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)
  $items = $cur.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $hit = $null
  for ($j = 0; $j -lt $items.Count; $j++) {
    if ([string]$items.Item($j).Current.Name -eq $want) { $hit = $items.Item($j); break }
  }
  if (-not $hit) {
    for ($j = 0; $j -lt $items.Count; $j++) {
      if ([string]$items.Item($j).Current.Name -like "*$want*") { $hit = $items.Item($j); break }
    }
  }
  if (-not $hit) { throw "Menu item not found: $want" }
  if ($idx -lt ($segs.Count - 1)) {
    try { $hit.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand() }
    catch { $hit.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
    Start-Sleep -Milliseconds 90
    $cur = $hit
  } else {
    $hit.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  }
}
"ok"
`, { timeout: 15000 });
}

// ---------------------------------------------------------------------------
// Linux X11 + Wayland backend
// ---------------------------------------------------------------------------

function linuxHas(cmd) {
  try {
    const r = spawnSync('which', [cmd], { encoding: 'utf8', timeout: 1200 });
    return r.status === 0 && !!String(r.stdout || '').trim();
  } catch (_) { return false; }
}

function linuxExec(cmd, args, opts = {}) {
  // `noOutput`: xclip, xsel and wl-copy stay behind to serve the clipboard and keep our output pipes open, so waiting
  // for those pipes ran into the 15 s limit and a copy that had worked was reported as failed (hunt 61).
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: opts.timeout || 15000, input: opts.input, ...(opts.noOutput ? { stdio: ['pipe', 'ignore', 'ignore'] } : {}) });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `${cmd} exited ${r.status}`).trim());
  return String(r.stdout || '').trim();
}

function buildLinuxMouseCommand(kind, opts = {}) {
  const x = Math.round(Number(opts.x) || 0);
  const y = Math.round(Number(opts.y) || 0);
  const x2 = Math.round(Number(opts.x2 != null ? opts.x2 : x));
  const y2 = Math.round(Number(opts.y2 != null ? opts.y2 : y));
  const rawBtn = opts.btn != null ? opts.btn : ({ left: 0, right: 1, middle: 2 }[opts.button] ?? 0);
  const btnNum = rawBtn === 1 ? 3 : (rawBtn === 2 ? 2 : 1);

  if (kind === 'move') return ['mousemove', '--sync', String(x), String(y)];
  if (kind === 'down') return ['mousemove', '--sync', String(x), String(y), 'mousedown', String(btnNum)];
  if (kind === 'up') return ['mousemove', '--sync', String(x), String(y), 'mouseup', String(btnNum)];
  if (kind === 'drag') return ['mousemove', '--sync', String(x), String(y), 'mousedown', String(btnNum), 'mousemove', '--sync', String(x2), String(y2), 'mouseup', String(btnNum)];
  const repeat = opts.triple ? 3 : (opts.double ? 2 : 1);
  return ['mousemove', '--sync', String(x), String(y), 'click', '--repeat', String(repeat), String(btnNum)];
}

function linuxKeyToken(tok) {
  const t = String(tok || '').toLowerCase().trim();
  // xdotool keysyms are case-sensitive: f5 fails, F5 works.
  const fn = /^f(\d{1,2})$/.exec(t);
  if (fn) return 'F' + fn[1];
  const map = {
    pgup: 'Prior', pgdn: 'Next', pgdown: 'Next', capslock: 'Caps_Lock', numlock: 'Num_Lock',
    scrolllock: 'Scroll_Lock', insert: 'Insert', ins: 'Insert', printscreen: 'Print', prtsc: 'Print',
    pause: 'Pause', menu: 'Menu', apps: 'Menu',
    ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift',
    super: 'super', meta: 'super', cmd: 'super', command: 'super', win: 'super',
    enter: 'Return', return: 'Return', tab: 'Tab', space: 'space',
    backspace: 'BackSpace', delete: 'BackSpace', forwarddelete: 'Delete', del: 'Delete',
    esc: 'Escape', escape: 'Escape', left: 'Left', right: 'Right', up: 'Up', down: 'Down',
    home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down',
    arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down',
    // X11 names its punctuation keys: xdotool ignores `,` ("No such key name"), so ctrl+, pressed Ctrl alone (hunt 61).
    ',': 'comma', '.': 'period', '/': 'slash', ';': 'semicolon', "'": 'apostrophe', quote: 'apostrophe', '`': 'grave',
    '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', '-': 'minus', '=': 'equal', _: 'underscore',
  };
  return map[t] || t;
}

const LINUX_EVDEV_CODES = {
  esc: 1, escape: 1, '1': 2, '2': 3, '3': 4, '4': 5, '5': 6, '6': 7, '7': 8, '8': 9, '9': 10, '0': 11,
  '-': 12, '=': 13, backspace: 14, delete: 14, tab: 15, q: 16, w: 17, e: 18, r: 19, t: 20, y: 21,
  u: 22, i: 23, o: 24, p: 25, '[': 26, ']': 27, enter: 28, return: 28, ctrl: 29, control: 29,
  a: 30, s: 31, d: 32, f: 33, g: 34, h: 35, j: 36, k: 37, l: 38, ';': 39, "'": 40, '`': 41,
  shift: 42, '\\': 43, z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50, ',': 51, '.': 52, '/': 53,
  alt: 56, option: 56, space: 57, capslock: 58,
  f1: 59, f2: 60, f3: 61, f4: 62, f5: 63, f6: 64, f7: 65, f8: 66, f9: 67, f10: 68, f11: 87, f12: 88,
  home: 102, up: 103, pageup: 104, left: 105, right: 106, end: 107, down: 108, pagedown: 109,
  insert: 110, ins: 110, pgup: 104, pgdn: 109, pgdown: 109, arrowleft: 105, arrowright: 106, arrowup: 103, arrowdown: 108,
  minus: 12, equal: 13, plus: 13, comma: 51, period: 52, slash: 53, semicolon: 39, quote: 40, grave: 41, backslash: 43,
  bracketleft: 26, bracketright: 27,
  forwarddelete: 111, del: 111, super: 125, meta: 125, cmd: 125, command: 125, win: 125,
};

// Hunt 60 r22: Debian and Ubuntu ship ydotool 0.1.8, whose arguments differ from 1.x: `mousemove <x> <y>` is
// already absolute (no --absolute / -x / -y), `click <1|2|3>` is a whole click (no 0xC0-style codes, no
// --repeat, no press or release alone), `key ctrl+c` takes key names (not 29:1 codes) and there is no wheel.
// Every 1.x call failed there. The version is read once from its own help text and the matching syntax is used.
function ydotoolLegacyFromText(text) {
  const t = String(text || '');
  if (/mousemove_relative|\brecorder\b/.test(t)) return true;
  if (/--absolute|\bbakers\b|0x[cC]0/.test(t)) return false;
  if (/\bv?0\.1\.\d+/.test(t)) return true;
  return false; // unknown: the 1.x syntax, as before
}
let _ydotoolLegacy = null;
function ydotoolLegacy() {
  if (_ydotoolLegacy != null) return _ydotoolLegacy;
  let text = '';
  for (const args of [['--version'], ['help'], ['mousemove', '--help']]) {
    try {
      const r = spawnSync('ydotool', args, { encoding: 'utf8', timeout: 3000 });
      text += `\n${r.stdout || ''}\n${r.stderr || ''}`;
    } catch (_) { /* not runnable */ }
  }
  _ydotoolLegacy = ydotoolLegacyFromText(text);
  return _ydotoolLegacy;
}
function _setYdotoolLegacy(v) { _ydotoolLegacy = v == null ? null : Boolean(v); }

/** The ydotool calls (one argument list each) for a mouse action, in 1.x or 0.1.x syntax. (pure; tested) */
function buildYdotoolMouseSteps(kind, opts = {}, legacy = false) {
  const x = Math.round(Number(opts.x) || 0);
  const y = Math.round(Number(opts.y) || 0);
  const x2 = Math.round(Number(opts.x2 != null ? opts.x2 : x));
  const y2 = Math.round(Number(opts.y2 != null ? opts.y2 : y));
  const rawBtn = opts.btn != null ? opts.btn : ({ left: 0, right: 1, middle: 2 }[opts.button] ?? 0);
  const repeat = opts.triple ? 3 : (opts.double ? 2 : 1);
  if (legacy) {
    const move = (px, py) => ['mousemove', String(px), String(py)];
    if (kind === 'move') return [move(x, y)];
    if (kind === 'down' || kind === 'up' || kind === 'drag') {
      throw new Error('ydotool 0.1.x cannot hold a mouse button down (press, release or drag). Install ydotool 1.x, or xdotool on an X11 session.');
    }
    const btn = rawBtn === 1 ? '2' : rawBtn === 2 ? '3' : '1'; // 0.1.x: 1 left, 2 right, 3 middle
    const steps = [move(x, y)];
    for (let i = 0; i < repeat; i += 1) steps.push(['click', btn]);
    return steps;
  }
  const move = (px, py) => ['mousemove', '--absolute', '-x', String(px), '-y', String(py)];
  const downBtn = rawBtn === 1 ? '0x41' : rawBtn === 2 ? '0x42' : '0x40';
  const upBtn = rawBtn === 1 ? '0x81' : rawBtn === 2 ? '0x82' : '0x80';
  const clickBtn = rawBtn === 1 ? '0xC1' : rawBtn === 2 ? '0xC2' : '0xC0';
  if (kind === 'move') return [move(x, y)];
  if (kind === 'down') return [move(x, y), ['click', downBtn]];
  if (kind === 'up') return [move(x, y), ['click', upBtn]];
  if (kind === 'drag') {
    return [move(x, y), ['click', downBtn], ...computeGlidePoints(x, y, x2, y2, { maxSteps: 10 }).map((pt) => move(pt.x, pt.y)), ['click', upBtn]];
  }
  return [move(x, y), ['click', '--repeat', String(repeat), clickBtn]];
}

// ydotool 0.1.x key names, by evdev code: its lookup (libevdevPlus Table_ModifierKeys / Table_FunctionKeys) knows
// CTRL ALT SHIFT SUPER, ESC ENTER TAB… F1-F12, and single characters for letters, digits and punctuation. Any
// other word silently becomes its first letter ('leftctrl' would type 'l'), so only these names are used.
const LINUX_EVDEV_NAMES = {
  1: 'esc', 12: '-', 13: '=', 14: 'backspace', 15: 'tab', 26: '[', 27: ']', 28: 'enter', 29: 'ctrl', 39: ';',
  40: "'", 41: '`', 42: 'shift', 43: '\\', 51: ',', 52: '.', 53: '/', 56: 'alt', 57: ' ', 58: 'capslock',
  87: 'f11', 88: 'f12', 102: 'home', 103: 'up', 104: 'pageup', 105: 'left', 106: 'right', 107: 'end', 108: 'down',
  109: 'pagedown', 111: 'delete', 125: 'super',
};
/** The ydotool calls for a key chord (codes from LINUX_EVDEV_CODES), held for holdMs on 1.x. (pure; tested) */
function buildYdotoolKeySteps(parts, legacy = false, holdMs = 0) {
  const codes = (parts || []).map((p) => LINUX_EVDEV_CODES[String(p).toLowerCase()]);
  if (!codes.length || codes.some((c) => c == null)) return []; // never press the rest of a chord without its key (hunt 61)
  if (legacy) {
    const name = (c) => LINUX_EVDEV_NAMES[c] || (c >= 59 && c <= 68 ? `f${c - 58}` : Object.keys(LINUX_EVDEV_CODES).find((k) => LINUX_EVDEV_CODES[k] === c && /^[a-z0-9]$/.test(k)) || '');
    const names = codes.map(name);
    if (names.some((n) => !n)) return [];
    return [['key', names.join('+')]];
  }
  const down = codes.map((c) => `${c}:1`);
  const up = [...codes].reverse().map((c) => `${c}:0`);
  if (holdMs > 0) return [['key', ...down], { sleepMs: Math.round(holdMs) }, ['key', ...up]];
  return [['key', ...down, ...up]];
}

function linuxMouse(kind, opts = {}) {
  const x = Math.round(Number(opts.x) || 0);
  const y = Math.round(Number(opts.y) || 0);
  const x2 = Math.round(Number(opts.x2 != null ? opts.x2 : x));
  const y2 = Math.round(Number(opts.y2 != null ? opts.y2 : y));
  const rawBtn = opts.btn != null ? opts.btn : ({ left: 0, right: 1, middle: 2 }[opts.button] ?? 0);

  if (!process.env.WAYLAND_DISPLAY && linuxHas('xdotool')) {
    if (opts.glideFrom && (kind === 'move' || kind === 'click')) {
      for (const pt of computeGlidePoints(opts.glideFrom.x, opts.glideFrom.y, x, y, { maxSteps: 8 }).slice(0, -1)) {
        linuxExec('xdotool', ['mousemove', '--sync', String(pt.x), String(pt.y)]);
      }
    }
    if (kind === 'drag') {
      const btnNum = rawBtn === 1 ? '3' : rawBtn === 2 ? '2' : '1';
      linuxExec('xdotool', ['mousemove', '--sync', String(x), String(y), 'mousedown', btnNum]);
      for (const pt of computeGlidePoints(x, y, x2, y2, { maxSteps: 10 })) {
        linuxExec('xdotool', ['mousemove', '--sync', String(pt.x), String(pt.y)]);
      }
      linuxExec('xdotool', ['mouseup', btnNum]);
      return { ok: true, backend: 'xdotool' };
    }
    linuxExec('xdotool', buildLinuxMouseCommand(kind, opts));
    return { ok: true, backend: 'xdotool' };
  }
  if (linuxHas('ydotool')) {
    for (const args of buildYdotoolMouseSteps(kind, opts, ydotoolLegacy())) linuxExec('ydotool', args);
    return { ok: true, backend: 'ydotool' };
  }
  if (linuxHas('xdotool')) {
    linuxExec('xdotool', buildLinuxMouseCommand(kind, opts));
    return { ok: true, backend: 'xdotool' };
  }
  throw new Error('No Linux input automation tool found. Install `xdotool` (X11) or `ydotool` (Wayland).');
}

function linuxType(text) {
  const s = String(text);
  if (process.env.WAYLAND_DISPLAY && linuxHas('wtype')) {
    linuxExec('wtype', ['-d', '4', '-'], { input: s });
    return { ok: true, backend: 'wtype' };
  }
  if (!process.env.WAYLAND_DISPLAY && linuxHas('xdotool')) {
    linuxExec('xdotool', ['type', '--clearmodifiers', '--delay', '6', '--', s]);
    return { ok: true, backend: 'xdotool' };
  }
  if (linuxHas('ydotool')) {
    linuxExec('ydotool', ['type', s]);
    return { ok: true, backend: 'ydotool' };
  }
  if (linuxHas('xdotool')) {
    linuxExec('xdotool', ['type', '--clearmodifiers', '--delay', '6', '--', s]);
    return { ok: true, backend: 'xdotool' };
  }
  throw new Error('No Linux typing utility found (`xdotool`, `wtype`, or `ydotool`).');
}

/**
 * wtype runs its arguments in order, so the hold (-s) must come while the keys are down: -P presses, -p releases.
 * Hunt 60 r22: `-k` (press and release) came first and `-s` after the release, so nothing was held. (pure; tested)
 */
function buildWtypeKeyArgs(mods, normals, holdMs = 0) {
  const keys = normals && normals.length ? normals : ['Return'];
  const args = [];
  for (const m of mods) args.push('-M', m);
  if (holdMs > 0) {
    for (const k of keys) args.push('-P', k);
    args.push('-s', String(Math.round(holdMs)));
    for (const k of [...keys].reverse()) args.push('-p', k);
  } else {
    for (const k of keys) args.push('-k', k);
  }
  for (const m of [...mods].reverse()) args.push('-m', m);
  return args;
}

function linuxKey(keys, holdMs = 0) {
  const parts = String(keys || '').split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('keys is required');

  if (!process.env.WAYLAND_DISPLAY && linuxHas('xdotool')) {
    const combo = parts.map(linuxKeyToken).join('+');
    if (holdMs > 0) {
      linuxExec('xdotool', ['keydown', combo]);
      spawnSync('sleep', [String(holdMs / 1000)], { timeout: holdMs + 2000 });
      linuxExec('xdotool', ['keyup', combo]);
    } else {
      linuxExec('xdotool', ['key', '--clearmodifiers', combo]);
    }
    return { ok: true, backend: 'xdotool' };
  }
  if (process.env.WAYLAND_DISPLAY && linuxHas('wtype')) {
    const mods = [];
    const normals = [];
    const modMap = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', super: 'logo', meta: 'logo', cmd: 'logo', command: 'logo', win: 'logo' };
    for (const p of parts) {
      const low = p.toLowerCase();
      if (modMap[low]) mods.push(modMap[low]);
      else normals.push(linuxKeyToken(p));
    }
    linuxExec('wtype', buildWtypeKeyArgs(mods, normals, holdMs));
    return { ok: true, backend: 'wtype' };
  }
  if (linuxHas('ydotool')) {
    const steps = buildYdotoolKeySteps(parts, ydotoolLegacy(), holdMs);
    if (!steps.length) throw new Error(`ydotool could not map key chord: ${keys}`);
    for (const st of steps) {
      if (Array.isArray(st)) linuxExec('ydotool', st);
      else spawnSync('sleep', [String(st.sleepMs / 1000)], { timeout: st.sleepMs + 2000 });
    }
    return { ok: true, backend: 'ydotool' };
  }
  if (linuxHas('xdotool')) {
    const combo = parts.map(linuxKeyToken).join('+');
    linuxExec('xdotool', ['key', '--clearmodifiers', combo]);
    return { ok: true, backend: 'xdotool' };
  }
  throw new Error('No Linux key utility found (`xdotool`, `wtype`, or `ydotool`).');
}

function linuxScroll(direction = 'down', amount = 3) {
  const n = Math.max(1, Math.min(Number(amount) || 3, 60));
  if (!process.env.WAYLAND_DISPLAY && linuxHas('xdotool')) {
    const btn = direction === 'up' ? '4' : direction === 'down' ? '5' : direction === 'left' ? '6' : '7';
    linuxExec('xdotool', ['click', '--repeat', String(n), btn]);
    return { ok: true, backend: 'xdotool' };
  }
  if (linuxHas('ydotool')) {
    if (ydotoolLegacy()) throw new Error('ydotool 0.1.x cannot scroll. Install ydotool 1.x, or xdotool on an X11 session.');
    const wy = direction === 'up' ? n : (direction === 'down' ? -n : 0);
    const wx = direction === 'right' ? n : (direction === 'left' ? -n : 0);
    linuxExec('ydotool', ['mousemove', '--wheel', '-x', String(wx), '-y', String(wy)]);
    return { ok: true, backend: 'ydotool' };
  }
  if (process.env.WAYLAND_DISPLAY && linuxHas('wtype')) {
    const keyName = direction === 'up' ? 'Page_Up' : (direction === 'left' ? 'Left' : (direction === 'right' ? 'Right' : 'Page_Down'));
    for (let i = 0; i < Math.min(n, 10); i++) linuxExec('wtype', ['-k', keyName]);
    return { ok: true, backend: 'wtype' };
  }
  if (linuxHas('xdotool')) {
    const btn = direction === 'up' ? '4' : direction === 'down' ? '5' : direction === 'left' ? '6' : '7';
    linuxExec('xdotool', ['click', '--repeat', String(n), btn]);
    return { ok: true, backend: 'xdotool' };
  }
  throw new Error('xdotool or ydotool required for Linux scrolling.');
}

function linuxScreenPointsSync() {
  try {
    if (linuxHas('xdotool')) {
      const out = linuxExec('xdotool', ['getdisplaygeometry']);
      const m = /(\d+)\s+(\d+)/.exec(out);
      if (m) return { width: Number(m[1]), height: Number(m[2]), originX: 0, originY: 0, scale: 1 };
    }
    if (linuxHas('xrandr')) {
      const out = linuxExec('xrandr', ['--current']);
      const m = /current\s+(\d+)\s*x\s*(\d+)/.exec(out);
      if (m) return { width: Number(m[1]), height: Number(m[2]), originX: 0, originY: 0, scale: 1 };
    }
  } catch (_) {}
  return { width: 1920, height: 1080, originX: 0, originY: 0, scale: 1 };
}

function linuxScreenshot(file, region = null, windowId = null) {
  if (windowId && linuxHas('import')) {
    linuxExec('import', ['-window', String(windowId), file]);
    return;
  }
  if (region) {
    const { x, y, w, h } = region;
    if (process.env.WAYLAND_DISPLAY && linuxHas('grim')) {
      linuxExec('grim', ['-g', `${Math.round(x)},${Math.round(y)} ${Math.max(1, Math.round(w))}x${Math.max(1, Math.round(h))}`, file]);
      return;
    }
    if (linuxHas('import')) {
      linuxExec('import', ['-window', 'root', '-crop', `${Math.max(1, Math.round(w))}x${Math.max(1, Math.round(h))}+${Math.round(x)}+${Math.round(y)}`, file]);
      return;
    }
  }
  if (process.env.WAYLAND_DISPLAY && linuxHas('grim')) {
    linuxExec('grim', [file]);
    return;
  }
  if (process.env.WAYLAND_DISPLAY && linuxHas('spectacle')) {
    linuxExec('spectacle', ['-b', '-n', '-f', '-o', file]);
    return;
  }
  if (linuxHas('scrot')) {
    linuxExec('scrot', ['-o', file]);
    return;
  }
  if (linuxHas('import')) {
    linuxExec('import', ['-window', 'root', file]);
    return;
  }
  if (linuxHas('gnome-screenshot')) {
    linuxExec('gnome-screenshot', ['-f', file]);
    return;
  }
  throw new Error('No Linux screenshot utility found (install `grim`, `spectacle`, `scrot`, or `imagemagick`).');
}

function linuxListWindows() {
  if (linuxHas('wmctrl')) {
    const out = linuxExec('wmctrl', ['-lGpx']);
    return out.split(/\r?\n/).filter(Boolean).map((ln) => {
      const parts = ln.trim().split(/\s+/);
      if (parts.length < 9) return null;
      return {
        windowId: parts[0],
        x: Number(parts[3]) || 0,
        y: Number(parts[4]) || 0,
        width: Number(parts[5]) || 0,
        height: Number(parts[6]) || 0,
        app: parts[7] || 'window',
        title: parts.slice(9).join(' '),
      };
    }).filter(Boolean);
  }
  if (linuxHas('xdotool')) {
    const ids = linuxExec('xdotool', ['search', '--onlyvisible', '--name', '.*']).split(/\r?\n/).filter(Boolean).slice(0, 40);
    return ids.map((id) => {
      let title = '';
      try { title = linuxExec('xdotool', ['getwindowname', id]); } catch (_) {}
      return { windowId: id, app: 'X11', title, x: 0, y: 0, width: 0, height: 0 };
    }).filter((w) => w.title);
  }
  return [];
}

/**
 * AT-SPI walk for ax_find / ax_click (pure script; tested). The old walk stopped at
 * 240 elements, depth 4 and 40 children per node; this one is bounded by a time
 * budget and a 20 000-node guard and pages with an offset. In press mode it runs the
 * element's own action (click / press / activate / toggle) and prints which one, or
 * via "none" so the caller clicks the element's centre.
 */
const LINUX_AX_PY = `
import json, sys, time
try:
  import gi
  gi.require_version('Atspi', '2.0')
  from gi.repository import Atspi
except Exception:
  print('null')
  sys.exit(0)
app_q = sys.argv[1].lower()
txt_q = sys.argv[2].strip().lower()
role_q = sys.argv[3].lower()
limit = int(sys.argv[4])
offset = int(sys.argv[5])
budget = float(sys.argv[6]) / 1000.0
press_nth = int(sys.argv[7])
double = sys.argv[8] == '1'
deadline = time.time() + budget
want = 400 if press_nth >= 0 else offset + limit
desk = Atspi.get_desktop(0)
out = []
nodes = []
exact = []
inspected = 0
timed_out = False
for i in range(desk.get_child_count()):
  a = desk.get_child_at_index(i)
  if not a: continue
  aname = (a.get_name() or '').lower()
  if app_q and app_q not in aname: continue
  q = [(a, 0)]
  head = 0
  while head < len(q) and len(out) < want:
    if inspected >= 20000 or time.time() > deadline:
      timed_out = True
      break
    node, d = q[head]
    head += 1
    inspected += 1
    try:
      if d < 40:
        for k in range(min(node.get_child_count(), 2000)):
          ch = node.get_child_at_index(k)
          if ch: q.append((ch, d + 1))
      r = node.get_role_name() or ''
      t = node.get_name() or ''
      desc = node.get_description() or ''
      comp = node.get_component_iface()
      rect = comp.get_extents(Atspi.CoordType.SCREEN) if comp else None
      if rect and rect.width > 0 and rect.height > 0:
        if (not role_q or role_q in r.lower()) and (not txt_q or txt_q in t.lower() or txt_q in desc.lower()):
          if txt_q and (t.strip().lower() == txt_q or desc.strip().lower() == txt_q): exact.append(len(out))
          out.append({'role': r, 'title': t[:120], 'description': desc[:120], 'x': int(rect.x), 'y': int(rect.y), 'width': int(rect.width), 'height': int(rect.height), 'centerX': int(rect.x + rect.width/2), 'centerY': int(rect.y + rect.height/2)})
          nodes.append(node)
    except Exception:
      pass
  if timed_out: break
if press_nth < 0:
  print(json.dumps(out[offset:offset + limit]))
  sys.exit(0)
pool = exact if exact else list(range(len(out)))
if press_nth >= len(pool):
  print('{}')
  sys.exit(0)
pick = pool[press_nth]
via, action = 'none', ''
if not double:
  try:
    act = nodes[pick].get_action_iface()
    if act:
      names = [(act.get_action_name(k) or '').lower() for k in range(act.get_n_actions())]
      for wanted in ('click', 'press', 'activate', 'toggle', 'jump', 'open'):
        if wanted in names:
          if act.do_action(names.index(wanted)):
            via, action = 'atspi-action', wanted
          break
  except Exception:
    via = 'none'
print(json.dumps({'via': via, 'action': action, 'item': out[pick], 'matches': len(out)}))
`;

function runLinuxAx(args, budgetMs) {
  if (!linuxHas('python3')) return null;
  const r = spawnSync('python3', ['-c', LINUX_AX_PY, ...args.map(String)], { encoding: 'utf8', timeout: Math.min(15000, Math.max(200, Number(budgetMs) || 4000)) + 4000 });
  const txt = String(r.stdout || '').trim();
  if (r.status !== 0 || !txt || txt === 'null') return null;
  try { return JSON.parse(txt); } catch (_) { return null; }
}

function linuxAxFind({ app = '', query = '', role = '', maxResults = 40, offset = 0, budgetMs = 4000 } = {}) {
  const limit = Math.min(400, Math.max(1, Number(maxResults) || 40));
  const parsed = runLinuxAx([app || '', query || '', role || '', limit, Math.max(0, Number(offset) || 0), Math.min(15000, Math.max(200, Number(budgetMs) || 4000)), -1, 0], budgetMs);
  if (Array.isArray(parsed)) return parsed;
  return linuxListWindows().slice(0, maxResults).map((w) => ({
    role: 'window',
    title: `${w.app}: ${w.title}`,
    x: w.x,
    y: w.y,
    width: w.width,
    height: w.height,
    centerX: Math.round(w.x + w.width / 2),
    centerY: Math.round(w.y + w.height / 2),
  }));
}

/** ax_click on Linux: { via, action, item, matches } — via "none" means click the item's centre. */
function linuxAxPress({ app = '', query = '', role = '', nth = 0, double = false, budgetMs = 4000 } = {}) {
  const parsed = runLinuxAx([app || '', query || '', role || '', 1, 0, Math.min(15000, Math.max(200, Number(budgetMs) || 4000)), Math.max(0, Number(nth) || 0), double ? 1 : 0], budgetMs);
  return parsed && parsed.item ? parsed : null;
}

/**
 * Item 70: Settings asked for this on every open and it started PowerShell
 * synchronously each time (about a second on Windows, the window frozen). Windows
 * PowerShell 5.1 is part of Windows: the file is there, or it is not.
 */
function windowsPowerShellPresent({ env = process.env, exists = fs.existsSync } = {}) {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:\\Windows';
  return exists(path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
}

function probeWinLinuxCapabilities(platform = process.platform, deps = {}) {
  if (platform === 'win32') {
    const hasPs = windowsPowerShellPresent(deps);
    return {
      platform: 'win32',
      ready: hasPs,
      drivers: {
        powershell: hasPs,
        dpiAwareness: 'PerMonitorV2 (SetProcessDpiAwarenessContext -4)',
        input: 'SendInput Unicode + mouse_event',
        accessibility: 'UIAutomationClient',
        capture: 'System.Drawing + Electron desktopCapturer',
      },
    };
  }
  if (platform === 'linux') {
    const wayland = !!process.env.WAYLAND_DISPLAY;
    const tools = {
      xdotool: linuxHas('xdotool'),
      ydotool: linuxHas('ydotool'),
      wtype: linuxHas('wtype'),
      wmctrl: linuxHas('wmctrl'),
      grim: linuxHas('grim'),
      spectacle: linuxHas('spectacle'),
      scrot: linuxHas('scrot'),
      import: linuxHas('import'),
      wlCopy: linuxHas('wl-copy'),
      xclip: linuxHas('xclip'),
    };
    const inputReady = wayland ? (tools.ydotool || tools.wtype || tools.xdotool) : (tools.xdotool || tools.ydotool);
    return {
      platform: 'linux',
      session: wayland ? 'wayland' : 'x11',
      ready: inputReady,
      tools,
    };
  }
  return { platform };
}

module.exports = {
  runPS,
  buildPsScript,
  psEscapeSingle,
  linuxOpenCommand,
  windowsPowerShellPresent,
  WIN_USER32_PREAMBLE,
  computeGlidePoints,
  winKeyCodeFor,
  buildWinMousePs,
  buildWinUnicodeTypePs,
  buildWinKeyPs,
  winScreenPointsSync,
  winScreenshot,
  winListWindows,
  winAxFind,
  winAxPress,
  buildWinAxPs,
  winAppMenu,
  linuxHas,
  linuxExec,
  buildLinuxMouseCommand,
  linuxKeyToken,
  linuxMouse,
  ydotoolLegacyFromText,
  buildYdotoolMouseSteps,
  buildYdotoolKeySteps,
  buildWtypeKeyArgs,
  _setYdotoolLegacy,
  linuxType,
  linuxKey,
  linuxScroll,
  linuxScreenPointsSync,
  linuxScreenshot,
  linuxListWindows,
  linuxAxFind,
  linuxAxPress,
  LINUX_AX_PY,
  probeWinLinuxCapabilities,
};
