// Akron Deepdive: the Windows native helper. The same JSON-lines protocol as the macOS helper
// (native/computer-helper/AkronComputerHelper.swift): one request per line on stdin, one answer per line on stdout.
//
//   ping, front, activate, open            which app is in front, bring one there, start one by its Start-menu name
//   ax_tree, ax_node, hit                  UI Automation: an app's controls, one control, the control under a point
//   click, drag, move, scroll, type, key   SendInput; with a `pid` posted to that process's window (the pointer stays)
//   watch_start/_stop/_status, frame       the screen as a stream of pictures, with a clock of its changes
//   activity, signal
//   --monitor   the user's own keyboard and mouse, as it happens (what Deepdive sends carries a mark and is left out)
//   --badge     the sign at the top of the screen and Deepdive's pointer; both stay out of every screen capture
//   --ask       an approval window: No unless the user presses Allow
//
// Started by AkronUiaHelper.ps1, which compiles this file with the compiler that is part of Windows (C# 5, .NET 4).
// No install, no admin rights, no network, nothing written to disk. Coordinates are physical pixels.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

namespace AkronDeepdive {

public class HelperError : Exception { public string Code; public HelperError(string code, string message) : base(message) { Code = code; } }

public static class Native {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int W; public int H; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLENDFUNCTION { public byte Op; public byte Flags; public byte Alpha; public byte Format; }
  [StructLayout(LayoutKind.Sequential)] public struct KBDLLHOOKSTRUCT { public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
  [StructLayout(LayoutKind.Sequential)] public struct BITMAPINFOHEADER { public uint biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount; public uint biCompression; public uint biSizeImage; public int biXPels; public int biYPels; public uint biClrUsed; public uint biClrImportant; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  public delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);

  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char c);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("user32.dll")] public static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint f);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT p, uint f);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT p, ref SIZE s, IntPtr src, ref POINT sp, uint key, ref BLENDFUNCTION b, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookEx(int id, HookProc p, IntPtr mod, uint thread);
  [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetSystemCursor(IntPtr cur, uint id);
  [DllImport("user32.dll")] public static extern IntPtr CreateIconIndirect(ref ICONINFO i);
  [DllImport("user32.dll")] public static extern IntPtr CopyIcon(IntPtr i);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint a, uint b, IntPtr c, uint d);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER i, uint usage, out IntPtr bits, IntPtr sec, uint off);
  [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr o);
  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll", SetLastError = true)] public static extern bool BitBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, uint op);
  [DllImport("gdi32.dll")] public static extern bool StretchBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, int sw, int sh, uint op);
  [DllImport("gdi32.dll")] public static extern int SetStretchBltMode(IntPtr dc, int m);
  [DllImport("gdi32.dll")] public static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr p);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmGetWindowRect(IntPtr h, int a, out RECT v, int n);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr h, uint f, StringBuilder s, ref uint n);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string n);
  [DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr t);
  [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr t, int c, IntPtr buf, uint n, out uint need);
  [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthority(IntPtr sid, uint i);
  [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
}

public static class Helper {
  public const string VERSION = "2.0.0";
  // Every event Deepdive sends carries this mark, so that its own monitor never takes it for the user.
  static readonly IntPtr MARK = new IntPtr(0x414B524E);
  static readonly object outLock = new object();
  static Stream stdout;

  // ---------------------------------------------------------------- words
  static JavaScriptSerializer Json() { JavaScriptSerializer j = new JavaScriptSerializer(); j.MaxJsonLength = int.MaxValue; j.RecursionLimit = 64; return j; }
  static void Send(Dictionary<string, object> o) {
    byte[] b = new UTF8Encoding(false).GetBytes(Json().Serialize(o) + "\n");
    lock (outLock) { stdout.Write(b, 0, b.Length); stdout.Flush(); }
  }
  static Dictionary<string, object> D(params object[] kv) { Dictionary<string, object> d = new Dictionary<string, object>(); for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1]; return d; }
  static object Get(Dictionary<string, object> r, string k) { object v; return r != null && r.TryGetValue(k, out v) ? v : null; }
  static double Num(object v, double d) { if (v == null) return d; try { double x = Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture); return double.IsNaN(x) || double.IsInfinity(x) ? d : x; } catch (Exception) { return d; } }
  static double Num(Dictionary<string, object> r, string k, double d) { return Num(Get(r, k), d); }
  static string Str(Dictionary<string, object> r, string k) { object v = Get(r, k); return v == null ? "" : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture); }
  static bool Yes(Dictionary<string, object> r, string k) { object v = Get(r, k); return v is bool && (bool)v; }
  static double Clamp(double v, double lo, double hi) { return Math.Max(lo, Math.Min(hi, v)); }
  static string Clip(string s, int n) { return s.Length > n ? s.Substring(0, n) : s; }
  static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
  static readonly Stopwatch clock = Stopwatch.StartNew();

  /// Pixels are real pixels in every thread that measures, draws or clicks.
  static void Dpi() {
    try { Native.SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
  }

  public static int Run(string[] args) {
    stdout = Console.OpenStandardOutput();
    try { if (!Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) Native.SetProcessDPIAware(); } catch (Exception) { try { Native.SetProcessDPIAware(); } catch (Exception) { } }
    string mode = args.Length > 0 ? args[0] : "";
    if (mode == "--version") { byte[] v = Encoding.ASCII.GetBytes(VERSION + "\n"); stdout.Write(v, 0, v.Length); return 0; }
    int code = 0;
    // UI Automation wants a thread without windows of its own; windows want a single-threaded one.
    Thread t = new Thread(delegate () {
      Dpi();
      try { if (mode == "--badge") Badge(); else if (mode == "--monitor") code = Monitor(); else if (mode == "--ask") code = Ask(); else Serve(); }
      catch (Exception e) { Send(D("evt", "error", "code", "crash", "error", e.Message)); code = 1; }
    });
    t.SetApartmentState(mode == "" ? ApartmentState.MTA : ApartmentState.STA);
    t.Start(); t.Join();
    return code;
  }
  static StreamReader Input() { return new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false), false, 65536); }

  static void Serve() {
    StreamReader input = Input(); string line; JavaScriptSerializer json = Json();
    while ((line = input.ReadLine()) != null) {
      if (line.Trim().Length == 0) continue;
      Dictionary<string, object> req = null, res;
      try { req = json.DeserializeObject(line) as Dictionary<string, object>; } catch (Exception) { }
      if (req == null) { Send(D("ok", false, "code", "bad_json", "error", "request is not a JSON object")); continue; }
      try { res = Handle(req); }
      catch (HelperError e) { res = D("ok", false, "code", e.Code, "error", e.Message); }
      catch (ElementNotAvailableException) { res = D("ok", false, "code", "stale", "error", "the element is gone"); }
      catch (Exception e) { res = D("ok", false, "code", "error", "error", e.Message); }
      res["id"] = Get(req, "id");
      Send(res);
    }
    WatchStop();
    // A pointer that was cut off (see Badge) must not leave its arrow behind.
    Native.SystemParametersInfo(0x57, 0, IntPtr.Zero, 0);
  }

  static Dictionary<string, object> Handle(Dictionary<string, object> r) {
    switch (Str(r, "cmd")) {
      case "ping": return D("ok", true, "version", VERSION, "trusted", true, "platform", "win32", "layout", "uia", "pid", Process.GetCurrentProcess().Id);
      case "trusted": return D("ok", true, "trusted", true);
      case "front": return D("ok", true, "front", AppOf(Native.GetForegroundWindow()), "secureInput", false);
      case "activate": return Activate(Str(r, "app"));
      case "open": return Open(Str(r, "app"), Yes(r, "fresh"));
      case "ax_tree": return Tree(r);
      case "ax_node": return NodeCmd(r);
      case "hit": return Hit(r);
      case "click": return Click(r);
      case "drag": return Drag(r);
      case "move": MoveTo((int)Math.Round(Num(r, "x", 0)), (int)Math.Round(Num(r, "y", 0))); Mark(); return D("ok", true);
      case "scroll": return Scroll(r);
      case "type": return TypeText(r);
      case "key": return Key(r);
      case "activity": return Activity(r);
      case "watch_start": return WatchStart(r);
      case "watch_stop": WatchStop(); return D("ok", true);
      case "watch_status": return WatchStatus();
      case "frame": return Frame(r);
      case "signal": return D("ok", true);
      default: throw new HelperError("bad_cmd", "unknown command " + Str(r, "cmd"));
    }
  }

  // ---------------------------------------------------------------- windows and apps
  static string TextOf(IntPtr h) { StringBuilder s = new StringBuilder(512); Native.GetWindowText(h, s, 512); return s.ToString(); }
  static string ClassOf(IntPtr h) { StringBuilder s = new StringBuilder(256); Native.GetClassName(h, s, 256); return s.ToString(); }
  static uint PidOf(IntPtr h) { uint p; Native.GetWindowThreadProcessId(h, out p); return p; }
  static bool Cloaked(IntPtr h) { int v; try { return Native.DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; } catch (Exception) { return false; } }
  /// The window as it is seen: without the wide invisible border that Windows counts in.
  static Native.RECT RectOf(IntPtr h) { Native.RECT r; try { if (Native.DwmGetWindowRect(h, 9, out r, 16) == 0 && r.R > r.L) return r; } catch (Exception) { } Native.GetWindowRect(h, out r); return r; }
  /// A Store app's window belongs to Windows' frame host; the app itself is the process of the window inside.
  static uint RealPid(IntPtr h) {
    uint outer = PidOf(h), found = 0;
    if (ClassOf(h) != "ApplicationFrameWindow") return outer;
    Native.EnumChildWindows(h, delegate (IntPtr c, IntPtr l) { uint p = PidOf(c); if (p != outer && ClassOf(c) == "Windows.UI.Core.CoreWindow") { found = p; return false; } return true; }, IntPtr.Zero);
    return found != 0 ? found : outer;
  }
  static readonly Dictionary<uint, string[]> procs = new Dictionary<uint, string[]>();
  /// { the program's own name for itself, its file name }
  static string[] ProcOf(uint pid) {
    string[] a; if (procs.TryGetValue(pid, out a)) return a;
    string path = "";
    IntPtr p = Native.OpenProcess(0x1000, false, pid);
    if (p != IntPtr.Zero) { StringBuilder s = new StringBuilder(1024); uint n = 1024; if (Native.QueryFullProcessImageName(p, 0, s, ref n)) path = s.ToString(); Native.CloseHandle(p); }
    string file = path.Length > 0 ? Path.GetFileName(path).ToLowerInvariant() : "", name = "";
    try { if (path.Length > 0) name = (FileVersionInfo.GetVersionInfo(path).FileDescription ?? "").Trim(); } catch (Exception) { }
    if (name.Length == 0) name = Path.GetFileNameWithoutExtension(file);
    if (file == "explorer.exe") name = "File Explorer";
    a = new string[] { name, file };
    if (procs.Count > 400) procs.Clear();
    if (path.Length > 0) procs[pid] = a;
    return a;
  }
  static Dictionary<string, object> AppOf(IntPtr h) {
    if (h == IntPtr.Zero) return D("name", "", "bundleId", "", "pid", 0);
    uint pid = RealPid(h); string[] a = ProcOf(pid);
    string name = a[0];
    if (ClassOf(h) == "ApplicationFrameWindow" && TextOf(h).Length > 0) name = TextOf(h);
    return D("name", name, "bundleId", a[1], "pid", (int)pid, "kind", "native", "title", Clip(TextOf(h), 200));
  }
  /// Windows a person would call windows, front to back.
  static List<IntPtr> AppWindows() {
    List<IntPtr> l = new List<IntPtr>();
    Native.EnumWindows(delegate (IntPtr h, IntPtr x) {
      if (!Native.IsWindowVisible(h) || Cloaked(h)) return true;
      if (TextOf(h).Length == 0) { Native.RECT r = RectOf(h); if (r.R - r.L < 300 || r.B - r.T < 200 || Native.GetWindow(h, 4) != IntPtr.Zero) return true; } // a welcome page can be without a title
      int ex = Native.GetWindowLong(h, -20);
      if ((ex & 0x80) != 0 || (ex & 0x08000000) != 0) return true; // tool windows, windows that never come to the front
      string c = ClassOf(h); if (c == "Progman" || c == "WorkerW") return true;
      l.Add(h); return true;
    }, IntPtr.Zero);
    return l;
  }
  static readonly Dictionary<string, IntPtr> opened = new Dictionary<string, IntPtr>(); // names that `open` was asked for -> the window that came
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  static IntPtr WindowOf(string name) {
    string q = name.Trim(); if (q.Length == 0) return Native.GetForegroundWindow();
    string low = q.ToLowerInvariant();
    IntPtr mine; if (opened.TryGetValue(low, out mine)) { if (IsWindow(mine) && !Cloaked(mine)) return mine; opened.Remove(low); }
    if (low.EndsWith(".exe")) low = low.Substring(0, low.Length - 4);
    List<IntPtr> all = AppWindows(); int pid;
    if (int.TryParse(q, out pid)) { foreach (IntPtr h in all) if (RealPid(h) == pid) return h; }
    for (int pass = 0; pass < 6; pass++) foreach (IntPtr h in all) {
      string[] a = ProcOf(RealPid(h)); string file = Path.GetFileNameWithoutExtension(a[1]), n = a[0].ToLowerInvariant(), t = TextOf(h).ToLowerInvariant();
      if (pass == 0 && (n == low || file == low)) return h;
      if (pass == 1 && t == low) return h;
      if (pass == 2 && n.Contains(low)) return h;
      if (pass == 3 && t.EndsWith(" - " + low)) return h; // "Untitled - Notepad"
      if (pass == 4 && n.Length > 3 && low.Contains(n)) return h;
      if (pass == 5 && low.Length > 3 && t.Contains(low)) return h;
    }
    return IntPtr.Zero;
  }
  static bool Front(IntPtr h) {
    IntPtr f = Native.GetForegroundWindow();
    return f == h || Native.GetAncestor(f, 3) == h; // 3: the owner's root, so an app's dialog counts as the app
  }
  static bool Raise(IntPtr h) {
    if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
    for (int k = 0; k < 4 && !Front(h); k++) {
      if (k == 0) Native.SetForegroundWindow(h);
      else if (k == 1) { Mouse(0, 0, 0, 0); Native.SetForegroundWindow(h); } // Windows lets the process that made the last input do this
      else {
        uint other = 0, mine = Native.GetCurrentThreadId(), p; IntPtr f = Native.GetForegroundWindow();
        if (f != IntPtr.Zero) other = Native.GetWindowThreadProcessId(f, out p);
        if (other != 0 && other != mine) Native.AttachThreadInput(mine, other, true);
        Native.BringWindowToTop(h); Native.ShowWindow(h, 5); Native.SetForegroundWindow(h);
        if (other != 0 && other != mine) Native.AttachThreadInput(mine, other, false);
      }
      for (int i = 0; i < 15 && !Front(h); i++) Thread.Sleep(10);
    }
    return Front(h);
  }
  static Dictionary<string, object> Activate(string app) {
    IntPtr h = WindowOf(app);
    if (app.Trim().Length == 0 || h == IntPtr.Zero) throw new HelperError("not_running", "app not running: " + app);
    bool ok = Raise(h);
    return D("ok", true, "front", ok, "app", AppOf(h));
  }
  static readonly string[] SHELLS = { "terminal", "windows terminal", "powershell", "windows powershell", "command prompt", "cmd", "console" };
  /// Starts an app by the name it has in the Start menu, or brings the one that runs to the front. Never a path, a link or a command line.
  static Dictionary<string, object> Open(string app, bool fresh) {
    string q = app.Trim(), low = q.ToLowerInvariant();
    if (q.Length == 0 || q.Length > 120 || q.IndexOfAny(new char[] { '/', '\\', ':', '"', '<', '>', '|', '~', '\n', '\r' }) >= 0) throw new HelperError("bad_target", "apps are opened by name only");
    if (!fresh) { IntPtr h = WindowOf(q); if (h != IntPtr.Zero) { bool ok = Raise(h); return D("ok", true, "via", "running", "front", ok, "app", AppOf(h)); } }
    HashSet<IntPtr> before = new HashSet<IntPtr>(AppWindows());
    string via;
    if (fresh && Array.IndexOf(SHELLS, low) >= 0) {
      // A console window of Deepdive's own, never a tab in the user's terminal. Through the shell: it must not inherit this
      // process's pipes, a console host that finds pipes serves those instead of a window.
      ProcessStartInfo s = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "conhost.exe"), low == "cmd" || low == "command prompt" ? "cmd.exe" : "powershell.exe -NoLogo");
      s.UseShellExecute = true; s.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
      Process.Start(s); via = "console";
    } else {
      string id = StartMenu(low), exe = id == null ? Program(low) : null;
      if (id == null && exe == null) throw new HelperError("not_found", "no app named \"" + q + "\" in the Start menu");
      if (id != null) Process.Start(new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + id + "\"") { UseShellExecute = true }); else Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true });
      via = id != null ? "start-menu" : "program";
    }
    // The window that is new now is the app's, whatever the program calls itself.
    long asked = clock.ElapsedMilliseconds; // a browser's very first start takes ten seconds and more
    for (int k = 0; clock.ElapsedMilliseconds - asked < 15000; k++) {
      Thread.Sleep(50);
      foreach (IntPtr h in AppWindows()) if (!before.Contains(h)) {
        Native.RECT r = RectOf(h); if (r.R - r.L < 60 || r.B - r.T < 40) continue;
        opened[low] = h; bool ok = Raise(h);
        return D("ok", true, "via", via, "front", ok, "app", AppOf(h));
      }
      if (k > 20 && !fresh) { IntPtr h = WindowOf(q); if (h != IntPtr.Zero) { bool ok = Raise(h); return D("ok", true, "via", via, "front", ok, "app", AppOf(h)); } } // it reused a window
    }
    return D("ok", true, "via", via, "front", false, "app", null);
  }
  static string StartMenu(string low) {
    List<string[]> items = new List<string[]>();
    Thread t = new Thread(delegate () {
      try {
        Type st = Type.GetTypeFromProgID("Shell.Application"); object sh = Activator.CreateInstance(st);
        object folder = st.InvokeMember("NameSpace", BindingFlags.InvokeMethod, null, sh, new object[] { "shell:AppsFolder" });
        object list = folder.GetType().InvokeMember("Items", BindingFlags.InvokeMethod, null, folder, null);
        foreach (object i in (IEnumerable)list) items.Add(new string[] { (string)i.GetType().InvokeMember("Name", BindingFlags.GetProperty, null, i, null), (string)i.GetType().InvokeMember("Path", BindingFlags.GetProperty, null, i, null) });
      } catch (Exception) { }
    });
    t.SetApartmentState(ApartmentState.STA); t.Start(); t.Join(6000);
    string best = null; int rank = 99, len = 0;
    foreach (string[] i in items.ToArray()) {
      string n = (i[0] ?? "").ToLowerInvariant(), id = i[1] ?? "";
      if (id.Length == 0 || id.IndexOf('"') >= 0 || id.StartsWith("http", StringComparison.OrdinalIgnoreCase)) continue;
      int k = n == low ? 0 : n == "microsoft " + low || n == "windows " + low || n == "google " + low ? 1 : n.StartsWith(low + " ") ? 2 : n.EndsWith(" " + low) ? 3 : 99;
      if (k < rank || (k == rank && k < 99 && n.Length < len)) { rank = k; best = id; len = n.Length; }
    }
    return best;
  }
  /// Programs that Windows knows by their file name ("notepad", "calc", "msedge").
  static string Program(string low) {
    foreach (char c in low) if (!char.IsLetterOrDigit(c) && c != ' ' && c != '-' && c != '_' && c != '.' && c != '+') return null;
    if (low.StartsWith(".") || low.Contains("..")) return null;
    string alias = low == "calculator" ? "calc" : low == "paint" ? "mspaint" : low == "file explorer" ? "explorer" : low == "microsoft edge" || low == "edge" ? "msedge" : low == "google chrome" ? "chrome" : low;
    string exe = alias.EndsWith(".exe") ? alias : alias + ".exe";
    foreach (Microsoft.Win32.RegistryKey root in new Microsoft.Win32.RegistryKey[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine }) {
      try { using (Microsoft.Win32.RegistryKey k = root.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe)) { string p = k == null ? null : (k.GetValue("") as string); if (!string.IsNullOrEmpty(p)) { p = Environment.ExpandEnvironmentVariables(p.Trim('"')); if (File.Exists(p)) return p; } } } catch (Exception) { }
    }
    foreach (string d in new string[] { Environment.SystemDirectory, Environment.GetFolderPath(Environment.SpecialFolder.Windows) }) { string p = Path.Combine(d, exe); if (File.Exists(p)) return p; }
    return null;
  }

  // ---------------------------------------------------------------- UI Automation
  static readonly Dictionary<string, List<AutomationElement>> snaps = new Dictionary<string, List<AutomationElement>>();
  static readonly List<string> snapOrder = new List<string>();
  static int snapSeq = 0;
  static string Keep(List<AutomationElement> els) {
    string s = "w" + (++snapSeq); snaps[s] = els; snapOrder.Add(s);
    while (snapOrder.Count > 24) { snaps.Remove(snapOrder[0]); snapOrder.RemoveAt(0); }
    return s;
  }
  static readonly object[][] PATTERNS = {
    new object[] { AutomationElement.IsInvokePatternAvailableProperty, "Press" }, new object[] { AutomationElement.IsTogglePatternAvailableProperty, "Press" },
    new object[] { AutomationElement.IsSelectionItemPatternAvailableProperty, "Press" }, new object[] { AutomationElement.IsExpandCollapsePatternAvailableProperty, "ShowMenu" },
    new object[] { AutomationElement.IsValuePatternAvailableProperty, "SetValue" }, new object[] { AutomationElement.IsScrollPatternAvailableProperty, "Scroll" },
  };
  /// Everything about an element (and its children) in one question to its app instead of dozens.
  static CacheRequest Ask(TreeScope scope) {
    CacheRequest c = new CacheRequest(); c.TreeScope = scope; c.TreeFilter = Automation.ControlViewCondition; c.AutomationElementMode = AutomationElementMode.Full;
    foreach (AutomationProperty p in new AutomationProperty[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.HelpTextProperty,
      AutomationElement.AutomationIdProperty, AutomationElement.IsPasswordProperty, AutomationElement.FrameworkIdProperty, AutomationElement.IsEnabledProperty, AutomationElement.IsOffscreenProperty, AutomationElement.RuntimeIdProperty, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, RangeValuePattern.ValueProperty }) c.Add(p);
    foreach (object[] p in PATTERNS) c.Add((AutomationProperty)p[0]);
    return c;
  }
  static object Cached(AutomationElement e, AutomationProperty p) { try { object v = e.GetCachedPropertyValue(p, true); return v == AutomationElement.NotSupported ? null : v; } catch (Exception) { return null; } }
  static bool Is(object v) { return v is bool && (bool)v; }
  static string RoleOf(AutomationElement e) { ControlType t = Cached(e, AutomationElement.ControlTypeProperty) as ControlType; return t == null ? "Custom" : t.ProgrammaticName.Replace("ControlType.", ""); }
  static bool Frame(AutomationElement e, Dictionary<string, object> n) {
    object v = Cached(e, AutomationElement.BoundingRectangleProperty);
    if (!(v is System.Windows.Rect)) return false;
    System.Windows.Rect r = (System.Windows.Rect)v;
    if (r.IsEmpty || double.IsInfinity(r.Width) || double.IsInfinity(r.X) || r.Width <= 0 || r.Height <= 0) return false;
    n["x"] = (int)Math.Round(r.X); n["y"] = (int)Math.Round(r.Y); n["w"] = (int)Math.Round(r.Width); n["h"] = (int)Math.Round(r.Height);
    return true;
  }
  static readonly string[] NAMED = { "Chrome", "Gecko", "XAML", "WPF", "InternetExplorer" };
  static Dictionary<string, object> Node(AutomationElement e, int i, int parent, int depth, int[] focus) {
    Dictionary<string, object> n = D("i", i, "p", parent, "d", depth, "role", RoleOf(e));
    // What is scrolled out of view has a place, but not on the screen.
    bool seen = !Is(Cached(e, AutomationElement.IsOffscreenProperty)) && Frame(e, n);
    // A plain Windows password box without a label gives what was typed as its name: only toolkits that never do that are asked.
    bool hush = Is(Cached(e, AutomationElement.IsPasswordProperty)) && Array.IndexOf(NAMED, Cached(e, AutomationElement.FrameworkIdProperty) as string) < 0; string s;
    if (!hush) {
      s = Cached(e, AutomationElement.NameProperty) as string; if (!string.IsNullOrEmpty(s)) n["title"] = Clip(s, 120);
      s = Cached(e, AutomationElement.HelpTextProperty) as string; if (!string.IsNullOrEmpty(s)) n["desc"] = Clip(s, 120);
    }
    s = Cached(e, AutomationElement.AutomationIdProperty) as string; if (!string.IsNullOrEmpty(s)) n["ident"] = Clip(s, 120);
    if (Is(Cached(e, AutomationElement.IsPasswordProperty))) n["subrole"] = "AXSecureTextField";
    else if (seen) {
      s = Cached(e, ValuePattern.ValueProperty) as string;
      if (string.IsNullOrEmpty(s)) { object t = Cached(e, TogglePattern.ToggleStateProperty); if (t != null && Is(Cached(e, AutomationElement.IsTogglePatternAvailableProperty))) s = t.ToString() == "On" ? "1" : t.ToString() == "Off" ? "0" : "mixed"; }
      if (string.IsNullOrEmpty(s)) { object t = Cached(e, RangeValuePattern.ValueProperty); if (t is double && RoleOf(e) != "ScrollBar" && ((double)t) != 0) s = ((double)t).ToString(System.Globalization.CultureInfo.InvariantCulture); }
      if (!string.IsNullOrEmpty(s)) n["value"] = Clip(s, 120);
    }
    object en = Cached(e, AutomationElement.IsEnabledProperty); if (en is bool && !(bool)en) n["enabled"] = false;
    if (focus != null && Same(Cached(e, AutomationElement.RuntimeIdProperty) as int[], focus)) n["focused"] = true;
    if (seen) { List<string> a = new List<string>(); foreach (object[] p in PATTERNS) if (Is(Cached(e, (AutomationProperty)p[0])) && !a.Contains((string)p[1])) a.Add((string)p[1]); if (a.Count > 0) n["actions"] = a; }
    return n;
  }
  static bool Same(int[] a, int[] b) { if (a == null || b == null || a.Length != b.Length) return false; for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false; return true; }
  static bool Secure(Dictionary<string, object> n) { return (Get(n, "subrole") as string) == "AXSecureTextField"; }

  static Dictionary<string, object> Tree(Dictionary<string, object> r) {
    long t0 = clock.ElapsedMilliseconds;
    string name = Str(r, "app"); double pidAsked = Num(r, "pid", 0);
    IntPtr top = WindowOf(name.Length > 0 ? name : pidAsked > 0 ? ((int)pidAsked).ToString() : "");
    if (top == IntPtr.Zero) throw new HelperError("no_app", name.Length > 0 ? "no running app named \"" + name + "\"" : "no window is in front");
    Dictionary<string, object> app = AppOf(top); uint pid = (uint)(int)app["pid"];
    long budget = (long)Clamp(Num(r, "budgetMs", 2500), 200, 15000), deadline = long.MaxValue; int maxNodes = (int)Clamp(Num(r, "maxNodes", 3000), 50, 20000);
    // The app's windows, the one in front first: menus and lists that hang over it are windows of their own.
    List<IntPtr> wins = new List<IntPtr>(); IntPtr fg = Native.GetForegroundWindow();
    if (fg != IntPtr.Zero && RealPid(fg) == pid) wins.Add(fg);
    if (!wins.Contains(top)) wins.Add(top);
    Native.EnumWindows(delegate (IntPtr h, IntPtr x) {
      if (wins.Count >= 8 || wins.Contains(h) || !Native.IsWindowVisible(h) || Native.IsIconic(h) || Cloaked(h) || RealPid(h) != pid) return true;
      Native.RECT w = RectOf(h); if (w.R - w.L < 8 || w.B - w.T < 8 || (Native.GetWindowLong(h, -20) & 0x20) != 0) return true;
      string c = ClassOf(h); if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return true;
      wins.Add(h); return true;
    }, IntPtr.Zero);
    AutomationElement fe = null; int[] fid = null; Dictionary<string, object> focus = null; CacheRequest one = Ask(TreeScope.Element), kids = Ask(TreeScope.Element | TreeScope.Children);
    try { fe = AutomationElement.FocusedElement; if (fe != null) { fe = fe.GetUpdatedCache(one); fid = Cached(fe, AutomationElement.RuntimeIdProperty) as int[]; } } catch (Exception) { fe = null; }
    List<AutomationElement> els = new List<AutomationElement>(); List<int> parents = new List<int>(), depths = new List<int>();
    foreach (IntPtr h in wins) { try { els.Add(AutomationElement.FromHandle(h)); parents.Add(-1); depths.Add(0); } catch (Exception) { } }
    List<object> nodes = new List<object>(), secure = new List<object>();
    int head = 0; bool timedOut = false, truncated = false, inTree = false; string focusedWindow = TextOf(wins[0]);
    for (; head < els.Count; head++) {
      if (clock.ElapsedMilliseconds > deadline) { timedOut = true; break; }
      if (head >= maxNodes) { truncated = true; break; }
      try {
        AutomationElement e = els[head].GetUpdatedCache(kids); els[head] = e;
        Dictionary<string, object> n = Node(e, head, parents[head], depths[head], fid);
        if (parents[head] < 0) {
          n["role"] = "Window"; int k = 0; foreach (IntPtr h in wins) if (k++ == head) { Native.RECT w = RectOf(h); n["x"] = w.L; n["y"] = w.T; n["w"] = w.R - w.L; n["h"] = w.B - w.T; }
        }
        if (n.ContainsKey("focused")) inTree = true;
        if (Secure(n) && n.ContainsKey("x")) secure.Add(D("x", n["x"], "y", n["y"], "w", n["w"], "h", n["h"]));
        nodes.Add(n);
        AutomationElementCollection ch = e.CachedChildren; int m = 0;
        if (ch != null) foreach (AutomationElement c in ch) { if (m++ >= 2000) break; els.Add(c); parents.Add(head); depths.Add(depths[head] + 1); }
      } catch (Exception) { }
      // The budget is for reading: an app's very first answer can take seconds on a slow PC, and must not leave the list empty.
      if (head == 0) deadline = clock.ElapsedMilliseconds + budget;
    }
    Dictionary<string, object> res = D("ok", true, "snap", Keep(els), "nodes", nodes, "inspected", head, "timedOut", timedOut, "truncated", truncated, "elapsedMs", (int)(clock.ElapsedMilliseconds - t0),
      "app", app, "secureFrames", secure, "focusKnown", fe != null, "focusedWindow", focusedWindow);
    if (fe != null) {
      focus = Node(fe, -1, -1, 0, null); focus["inTree"] = inTree; focus["secure"] = Secure(focus); foreach (string k in new string[] { "i", "p", "d", "actions", "value" }) focus.Remove(k);
      if (!focus.ContainsKey("subrole")) focus["subrole"] = "";
      res["focus"] = focus;
    }
    return res;
  }
  static Dictionary<string, object> Hit(Dictionary<string, object> r) {
    Native.POINT p; p.X = (int)Num(r, "x", 0); p.Y = (int)Num(r, "y", 0);
    IntPtr h = Native.WindowFromPoint(p), root = h == IntPtr.Zero ? h : Native.GetAncestor(h, 2);
    AutomationElement e = null;
    try { e = AutomationElement.FromPoint(new System.Windows.Point(p.X, p.Y)); if (e != null) e = e.GetUpdatedCache(Ask(TreeScope.Element)); } catch (Exception) { e = null; }
    Dictionary<string, object> app = AppOf(root != IntPtr.Zero ? root : Native.GetForegroundWindow());
    if (e == null) return D("ok", true, "hit", false, "app", app, "pid", app["pid"]);
    List<AutomationElement> one = new List<AutomationElement>(); one.Add(e); string snap = Keep(one);
    Dictionary<string, object> n = Node(e, 0, -1, 0, null); n["snap"] = snap;
    if (!n.ContainsKey("x")) Frame(e, n);
    return D("ok", true, "hit", true, "snap", snap, "node", n, "app", app, "pid", app["pid"]);
  }
  static Dictionary<string, object> NodeCmd(Dictionary<string, object> r) {
    string snap = Str(r, "snap"); List<AutomationElement> els; int i = (int)Num(r, "index", -1);
    if (!snaps.TryGetValue(snap, out els)) throw new HelperError("snap_gone", "snapshot " + snap + " is no longer held (take a new one)");
    if (i < 0 || i >= els.Count) throw new HelperError("bad_index", "no element " + i + " in snapshot " + snap);
    AutomationElement e;
    try { e = els[i].GetUpdatedCache(Ask(TreeScope.Element)); } catch (Exception) { throw new HelperError("stale", "element " + i + " of " + snap + " is gone"); }
    Dictionary<string, object> n = Node(e, i, -1, 0, null), res = D("ok", true, "snap", snap, "index", i, "node", n);
    string action = Str(r, "action"); object p;
    switch (action) {
      case "refresh": return res;
      case "text":
        if (Secure(n)) throw new HelperError("secure", "a password field is never read");
        string t = "";
        if (e.TryGetCurrentPattern(TextPattern.Pattern, out p)) t = ((TextPattern)p).DocumentRange.GetText(-1);
        t = t.TrimEnd(); // a console hands over its whole buffer, thousands of empty lines at the end
        if (t.Length == 0 && e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) t = ((ValuePattern)p).Current.Value ?? "";
        if (t.Length == 0) t = e.Current.Name ?? "";
        res["text"] = t.Length > 20000 ? t.Substring(t.Length - 20000) : t; return res;
      case "focus": e.SetFocus(); res["via"] = "uia-focus"; return res;
      case "setValue":
        if (!e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) throw new HelperError("no_action", "the element offers no SetValue");
        ((ValuePattern)p).SetValue(Str(r, "value")); res["via"] = "uia-set-value"; res["valueLen"] = Str(r, "value").Length; return res;
    }
    res["action"] = "Press";
    if (e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { ((InvokePattern)p).Invoke(); res["via"] = "uia-invoke"; }
    else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); res["via"] = "uia-toggle"; }
    else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); res["via"] = "uia-select"; }
    else if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) { ((ExpandCollapsePattern)p).Expand(); res["via"] = "uia-expand"; res["action"] = "ShowMenu"; }
    else throw new HelperError("no_action", "the element offers no " + (action.Length > 0 ? action : "press"));
    Mark(); return res;
  }

  // ---------------------------------------------------------------- input
  static uint lastPost = 0; static bool posted = false; static Native.POINT lastPoint;
  static void Mark() { lastPost = Native.GetTickCount(); posted = true; Native.GetCursorPos(out lastPoint); }
  static readonly int INPUT_SIZE = Marshal.SizeOf(typeof(Native.INPUT));
  static void Mouse(uint flags, int dx, int dy, int data) {
    Native.INPUT[] a = new Native.INPUT[1]; a[0].type = 0; a[0].u.mi.dwFlags = flags; a[0].u.mi.dx = dx; a[0].u.mi.dy = dy; a[0].u.mi.mouseData = unchecked((uint)data); a[0].u.mi.dwExtraInfo = MARK;
    if (Native.SendInput(1, a, INPUT_SIZE) != 1) throw new HelperError("blocked", "Windows did not take the input (is the screen locked, or an administrator window in front?)");
  }
  static void MoveTo(int x, int y) {
    int l = Native.GetSystemMetrics(76), t = Native.GetSystemMetrics(77), w = Math.Max(1, Native.GetSystemMetrics(78)), h = Math.Max(1, Native.GetSystemMetrics(79));
    Mouse(0x0001 | 0x8000 | 0x4000, (int)(((long)(x - l) * 65536 + w - 1) / w), (int)(((long)(y - t) * 65536 + h - 1) / h), 0);
    Native.POINT p; if (Native.GetCursorPos(out p) && (p.X != x || p.Y != y)) Native.SetCursorPos(x, y);
  }
  static int Integrity(uint pid) {
    IntPtr p = Native.OpenProcess(0x1000, false, pid), t; if (p == IntPtr.Zero) return -1;
    try {
      if (!Native.OpenProcessToken(p, 0x8, out t)) return -1;
      try {
        uint need; Native.GetTokenInformation(t, 25, IntPtr.Zero, 0, out need); if (need == 0) return -1;
        IntPtr b = Marshal.AllocHGlobal((int)need);
        try { if (!Native.GetTokenInformation(t, 25, b, need, out need)) return -1; IntPtr sid = Marshal.ReadIntPtr(b); return Marshal.ReadInt32(Native.GetSidSubAuthority(sid, (uint)(Marshal.ReadByte(Native.GetSidSubAuthorityCount(sid)) - 1))); }
        finally { Marshal.FreeHGlobal(b); }
      } finally { Native.CloseHandle(t); }
    } finally { Native.CloseHandle(p); }
  }
  static int myLevel = -2;
  /// Windows drops input for a program that runs as administrator without a word: say it instead.
  static void Reachable(IntPtr h) {
    if (h == IntPtr.Zero) return;
    if (myLevel == -2) myLevel = Integrity((uint)Process.GetCurrentProcess().Id);
    uint pid = PidOf(h); int other = Integrity(pid);
    if (myLevel > 0 && other > myLevel) throw new HelperError("elevated", ProcOf(pid)[0] + " runs as administrator, and Windows keeps other programs from controlling it");
  }
  static IntPtr RootAt(int x, int y) { Native.POINT p; p.X = x; p.Y = y; IntPtr h = Native.WindowFromPoint(p); return h; }
  static IntPtr Target(int x, int y, int pid) {
    IntPtr h = RootAt(x, y); if (h == IntPtr.Zero) throw new HelperError("no_window", "no window at " + x + "," + y);
    if (PidOf(h) != pid && RealPid(Native.GetAncestor(h, 2)) != pid) throw new HelperError("not_target", "the window at " + x + "," + y + " belongs to another app");
    return h;
  }
  static IntPtr LParam(int x, int y) { return new IntPtr(unchecked((int)(((uint)(y & 0xFFFF) << 16) | (uint)(x & 0xFFFF)))); }
  static Dictionary<string, object> Click(Dictionary<string, object> r) {
    int x = (int)Math.Round(Num(r, "x", 0)), y = (int)Math.Round(Num(r, "y", 0)), clicks = (int)Clamp(Num(r, "clicks", 1), 1, 3), pid = (int)Num(r, "pid", 0);
    bool right = Str(r, "button") == "right", middle = Str(r, "button") == "middle";
    if (pid > 0) {
      IntPtr h = Target(x, y, pid); Native.POINT c; c.X = x; c.Y = y; Native.ScreenToClient(h, ref c); IntPtr lp = LParam(c.X, c.Y);
      uint d = right ? 0x204u : middle ? 0x207u : 0x201u;
      Native.PostMessage(h, 0x200, IntPtr.Zero, lp);
      for (int k = 0; k < clicks; k++) { Native.PostMessage(h, k == 1 ? d + 2 : d, new IntPtr(right ? 2 : middle ? 16 : 1), lp); Native.PostMessage(h, d + 1, IntPtr.Zero, lp); }
      Mark(); return D("ok", true, "via", "post-message", "pid", pid);
    }
    Reachable(RootAt(x, y));
    uint down = middle ? 0x20u : right != (Native.GetSystemMetrics(23) != 0) ? 0x08u : 0x02u; // 23: the user has swapped the buttons
    MoveTo(x, y); Thread.Sleep(12);
    for (int k = 0; k < clicks; k++) { if (k > 0) Thread.Sleep(50); Mouse(down, 0, 0, 0); Thread.Sleep(12); Mouse(down * 2, 0, 0, 0); }
    Mark(); return D("ok", true, "via", "send-input");
  }
  static Dictionary<string, object> Drag(Dictionary<string, object> r) {
    int x = (int)Math.Round(Num(r, "x", 0)), y = (int)Math.Round(Num(r, "y", 0)), x2 = (int)Math.Round(Num(r, "x2", 0)), y2 = (int)Math.Round(Num(r, "y2", 0));
    Reachable(RootAt(x, y));
    uint down = (Str(r, "button") == "right") != (Native.GetSystemMetrics(23) != 0) ? 0x08u : 0x02u;
    int n = (int)Clamp(Math.Sqrt(Math.Pow(x2 - x, 2) + Math.Pow(y2 - y, 2)) / 12, 8, 24);
    MoveTo(x, y); Thread.Sleep(20); Mouse(down, 0, 0, 0); Thread.Sleep(40);
    try { for (int k = 1; k <= n; k++) { MoveTo(x + (x2 - x) * k / n, y + (y2 - y) * k / n); Thread.Sleep(10); } Thread.Sleep(40); }
    finally { Mouse(down * 2, 0, 0, 0); Mark(); }
    return D("ok", true, "via", "send-input");
  }
  static Dictionary<string, object> Scroll(Dictionary<string, object> r) {
    int dx = (int)Math.Round(Num(r, "dx", 0)), dy = (int)Math.Round(Num(r, "dy", 0)), pid = (int)Num(r, "pid", 0);
    Native.POINT p; Native.GetCursorPos(out p);
    // Up is positive, one step is one line of the wheel: a notch (120) scrolls three.
    int v = dy * 40, hz = dx * 40;
    if (pid > 0) {
      IntPtr h = Target(p.X, p.Y, pid), lp = LParam(p.X, p.Y);
      if (v != 0) Native.PostMessage(h, 0x20A, new IntPtr(v << 16), lp); if (hz != 0) Native.PostMessage(h, 0x20E, new IntPtr(hz << 16), lp);
      Mark(); return D("ok", true, "via", "post-message");
    }
    Reachable(RootAt(p.X, p.Y));
    foreach (int[] a in new int[][] { new int[] { 0x0800, v }, new int[] { 0x1000, hz } }) for (int left = a[1]; left != 0;) { int s = Math.Abs(left) > 120 ? Math.Sign(left) * 120 : left; Mouse((uint)a[0], 0, 0, s); left -= s; }
    Mark(); return D("ok", true, "via", "send-input");
  }
  static readonly HashSet<int> EXTENDED = new HashSet<int>(new int[] { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D });
  static Native.INPUT KeyInput(int vk, bool up) {
    Native.INPUT a = new Native.INPUT(); a.type = 1; a.u.ki.wVk = (ushort)vk; a.u.ki.wScan = (ushort)Native.MapVirtualKey((uint)vk, 0); a.u.ki.dwFlags = (up ? 2u : 0u) | (EXTENDED.Contains(vk) ? 1u : 0u); a.u.ki.dwExtraInfo = MARK; return a;
  }
  static void Press(params Native.INPUT[] a) { if (Native.SendInput((uint)a.Length, a, INPUT_SIZE) != a.Length) throw new HelperError("blocked", "Windows did not take the keys (is the screen locked, or an administrator window in front?)"); }
  static IntPtr Focused(int pid) {
    try { AutomationElement fe = AutomationElement.FocusedElement; if (fe != null) { IntPtr h = new IntPtr(fe.Current.NativeWindowHandle); if (h != IntPtr.Zero && PidOf(h) == pid) return h; } } catch (Exception) { }
    IntPtr fg = Native.GetForegroundWindow(); if (fg != IntPtr.Zero && RealPid(fg) == pid) return fg;
    throw new HelperError("not_target", "the focused window is not process " + pid);
  }
  static Dictionary<string, object> TypeText(Dictionary<string, object> r) {
    string s = Str(r, "text").Replace("\r\n", "\n"); int pid = (int)Num(r, "pid", 0), delay = (int)Clamp(Num(r, "keyDelayMs", 8), 0, 200);
    IntPtr h = pid > 0 ? Focused(pid) : IntPtr.Zero;
    if (pid <= 0) Reachable(Native.GetForegroundWindow());
    foreach (char c in s) {
      int vk = c == '\n' || c == '\r' ? 0x0D : c == '\t' ? 0x09 : 0;
      if (pid > 0) { if (vk != 0) { Native.PostMessage(h, 0x100, new IntPtr(vk), IntPtr.Zero); Native.PostMessage(h, 0x101, new IntPtr(vk), IntPtr.Zero); } else Native.PostMessage(h, 0x102, new IntPtr(c), IntPtr.Zero); }
      else if (vk != 0) Press(KeyInput(vk, false), KeyInput(vk, true));
      else {
        Native.INPUT d = new Native.INPUT(), u = new Native.INPUT(); d.type = u.type = 1; d.u.ki.wScan = u.u.ki.wScan = c; d.u.ki.dwFlags = 4; u.u.ki.dwFlags = 6; d.u.ki.dwExtraInfo = u.u.ki.dwExtraInfo = MARK;
        Press(d, u);
      }
      lastPost = Native.GetTickCount(); posted = true;
      if (delay > 0) Thread.Sleep(delay);
    }
    Mark(); return D("ok", true, "via", pid > 0 ? "post-message" : "send-input", "chars", s.Length);
  }
  static readonly Dictionary<string, int> VK = new Dictionary<string, int> {
    { "return", 0x0D }, { "enter", 0x0D }, { "tab", 0x09 }, { "escape", 0x1B }, { "esc", 0x1B }, { "space", 0x20 }, { "backspace", 0x08 }, { "delete", 0x2E }, { "del", 0x2E }, { "forwarddelete", 0x2E }, { "insert", 0x2D },
    { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 }, { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 }, { "page_up", 0x21 }, { "page_down", 0x22 }, { "menu", 0x5D }, { "apps", 0x5D }, { "printscreen", 0x2C }, { "capslock", 0x14 } };
  static readonly Dictionary<string, int> MODS = new Dictionary<string, int> {
    // A Mac shortcut from the model means the same thing here: cmd is Ctrl, option is Alt.
    { "cmd", 0x11 }, { "command", 0x11 }, { "ctrl", 0x11 }, { "control", 0x11 }, { "alt", 0x12 }, { "option", 0x12 }, { "opt", 0x12 }, { "shift", 0x10 }, { "win", 0x5B }, { "windows", 0x5B }, { "super", 0x5B }, { "meta", 0x5B } };
  static void Combo(string combo, List<int> mods, out int key) {
    string c = combo.Trim().ToLowerInvariant(); key = 0;
    List<string> parts = new List<string>();
    if (c == "+" || c.EndsWith("++")) { parts.AddRange(c.TrimEnd('+').Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries)); parts.Add("+"); }
    else parts.AddRange(c.Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries));
    if (parts.Count == 2 && (parts[0] == "cmd" || parts[0] == "command") && parts[1].Trim() == "tab") parts[0] = "alt";
    for (int i = 0; i < parts.Count; i++) {
      string p = parts[i].Trim(); int v;
      if (MODS.TryGetValue(p, out v)) { if (i == parts.Count - 1 && v == 0x5B && parts.Count == 1) key = v; else if (!mods.Contains(v)) mods.Add(v); continue; }
      if (key != 0) throw new HelperError("bad_key", "more than one key in \"" + combo + "\"");
      if (VK.TryGetValue(p, out v)) key = v;
      else if (p.Length > 1 && p[0] == 'f' && int.TryParse(p.Substring(1), out v) && v >= 1 && v <= 24) key = 0x6F + v;
      else if (p == "plus" || p == "minus" || p.Length == 1) {
        short k = Native.VkKeyScan(p == "plus" ? '+' : p == "minus" ? '-' : p[0]); if (k == -1) throw new HelperError("bad_key", "no key for \"" + p + "\" on this keyboard");
        key = k & 0xFF; int st = (k >> 8) & 0xFF; if ((st & 1) != 0 && !mods.Contains(0x10)) mods.Add(0x10); if ((st & 6) == 6) { if (!mods.Contains(0x11)) mods.Add(0x11); if (!mods.Contains(0x12)) mods.Add(0x12); }
      } else throw new HelperError("bad_key", "unknown key \"" + p + "\"");
    }
    if (key == 0) throw new HelperError("bad_key", "no key in \"" + combo + "\"");
  }
  static Dictionary<string, object> Key(Dictionary<string, object> r) {
    List<int> mods = new List<int>(); int key, pid = (int)Num(r, "pid", 0), hold = (int)Clamp(Num(r, "holdMs", 0), 0, 10000); Combo(Str(r, "combo"), mods, out key);
    if (pid > 0) {
      if (mods.Count > 0) throw new HelperError("bg_modifier", "a shortcut cannot be posted to a background window on Windows");
      IntPtr h = Focused(pid); Native.PostMessage(h, 0x100, new IntPtr(key), IntPtr.Zero); if (hold > 0) Thread.Sleep(hold); Native.PostMessage(h, 0x101, new IntPtr(key), IntPtr.Zero);
      Mark(); return D("ok", true, "via", "post-message");
    }
    Reachable(Native.GetForegroundWindow());
    foreach (int m in mods) Press(KeyInput(m, false));
    try { Press(KeyInput(key, false)); Thread.Sleep(Math.Max(8, hold)); Press(KeyInput(key, true)); }
    finally { mods.Reverse(); foreach (int m in mods) { try { Press(KeyInput(m, true)); } catch (HelperError) { } } Mark(); }
    return D("ok", true, "via", "send-input");
  }
  static Dictionary<string, object> Activity(Dictionary<string, object> r) {
    if (Yes(r, "rebaseline")) posted = false;
    Native.LASTINPUTINFO li = new Native.LASTINPUTINFO(); li.cbSize = 8; Native.GetLastInputInfo(ref li);
    uint now = Native.GetTickCount(); int idle = unchecked((int)(now - li.dwTime)), since = posted ? unchecked((int)(now - lastPost)) : int.MaxValue;
    Native.POINT p; Native.GetCursorPos(out p);
    bool moved = posted && Math.Sqrt(Math.Pow(p.X - lastPoint.X, 2) + Math.Pow(p.Y - lastPoint.Y, 2)) > 8;
    // Windows has one clock for all input, ours included: it is the user's only when it is newer than our last event.
    bool user = idle < Clamp(Num(r, "windowMs", 1200), 200, 120000) && since > 80 && idle + 80 < since;
    return D("ok", true, "sincePostMs", since, "mouseIdleMs", idle, "keyIdleMs", idle, "clickIdleMs", idle, "scrollIdleMs", idle, "cursor", D("x", p.X, "y", p.Y), "pointerMoved", moved, "userInput", user || (moved && since > 80));
  }

  // ---------------------------------------------------------------- the screen as a stream
  // The newest picture is taken when it is asked for; between the questions a thread keeps the clock of changes.
  static readonly object watch = new object();
  static bool watching = false; static int watchRun = 0; static double fps = 15, scale = 1, maxSide = 0;
  static bool hasCrop; static Rectangle crop, area; static IntPtr memDc, dib, oldObj, bits;
  static ulong hash; static byte[] luma; static long frames, changeFrame, changeAt, frameAt, takenAt, keptAt; static int changedCells; static string watchError = "";
  static Rectangle MonitorRect(IntPtr m) { Native.MONITORINFO i = new Native.MONITORINFO(); i.cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO)); Native.GetMonitorInfo(m, ref i); return Rectangle.FromLTRB(i.rcMonitor.L, i.rcMonitor.T, i.rcMonitor.R, i.rcMonitor.B); }
  static Rectangle WhereNow() {
    if (hasCrop) { Native.POINT c; c.X = crop.X + crop.Width / 2; c.Y = crop.Y + crop.Height / 2; Rectangle m = Rectangle.Intersect(crop, MonitorRect(Native.MonitorFromPoint(c, 2))); return m.Width >= 40 && m.Height >= 40 ? m : crop; }
    // The whole screen: with more than one, the one that has the window in front.
    IntPtr f = Native.GetForegroundWindow(); Native.POINT o; o.X = 0; o.Y = 0;
    return MonitorRect(f != IntPtr.Zero && !Native.IsIconic(f) ? Native.MonitorFromWindow(f, 2) : Native.MonitorFromPoint(o, 1));
  }
  static void FreeBits() { if (memDc != IntPtr.Zero) { Native.SelectObject(memDc, oldObj); Native.DeleteObject(dib); Native.DeleteDC(memDc); memDc = IntPtr.Zero; dib = IntPtr.Zero; bits = IntPtr.Zero; } }
  static IntPtr Surface(int w, int h, out IntPtr dc, out IntPtr old, out IntPtr mem) {
    Native.BITMAPINFOHEADER bi = new Native.BITMAPINFOHEADER(); bi.biSize = 40; bi.biWidth = w; bi.biHeight = -h; bi.biPlanes = 1; bi.biBitCount = 32;
    dc = Native.CreateCompatibleDC(IntPtr.Zero); IntPtr b = Native.CreateDIBSection(IntPtr.Zero, ref bi, 0, out mem, IntPtr.Zero, 0);
    if (b == IntPtr.Zero) { Native.DeleteDC(dc); throw new HelperError("capture", "no memory for the picture"); }
    old = Native.SelectObject(dc, b); return b;
  }
  /// Takes a picture (at most every `minAge` ms) and notes whether anything is different. Under the lock.
  static unsafe void Grab(int minAge) {
    long now = clock.ElapsedMilliseconds; if (takenAt > 0 && now - takenAt < minAge) return;
    Rectangle a = WhereNow();
    if (memDc == IntPtr.Zero || a.Size != area.Size) { FreeBits(); dib = Surface(a.Width, a.Height, out memDc, out oldObj, out bits); luma = null; hash = 0; }
    bool elsewhere = a.Location != area.Location; area = a;
    IntPtr screen = Native.GetDC(IntPtr.Zero); bool ok;
    try { ok = Native.BitBlt(memDc, 0, 0, a.Width, a.Height, screen, a.X, a.Y, 0x00CC0020); } finally { Native.ReleaseDC(IntPtr.Zero, screen); }
    takenAt = now;
    if (!ok) { watchError = "Windows gives no picture right now (locked screen or a permission prompt)"; return; }
    watchError = "";
    ulong h = 14695981039346656037UL; int pairs = a.Width / 2; byte* p0 = (byte*)bits; int stride = a.Width * 4;
    for (int y = 0; y < a.Height; y++) { ulong* q = (ulong*)(p0 + (long)y * stride); for (int x = 0; x < pairs; x++) h = (h ^ q[x]) * 1099511628211UL; if ((a.Width & 1) != 0) h = (h ^ *(uint*)(p0 + (long)y * stride + stride - 4)) * 1099511628211UL; }
    if (h == hash && luma != null && !elsewhere) return;
    hash = h; frames++; frameAt = now; keptAt = NowMs();
    // A coarse look says how much of the screen moved: a blinking text cursor is a new picture, not a change.
    const int GW = 32, GH = 18; long[] sum = new long[GW * GH]; int[] cnt = new int[GW * GH]; int step = Math.Max(1, Math.Min(a.Width / GW, a.Height / GH) / 6);
    for (int y = 0; y < a.Height; y += step) { byte* row = p0 + (long)y * stride; int gy = Math.Min(GH - 1, y * GH / a.Height) * GW; for (int x = 0; x < a.Width; x += step) { byte* c = row + x * 4; int g = gy + Math.Min(GW - 1, x * GW / a.Width); sum[g] += (114 * c[0] + 587 * c[1] + 299 * c[2]) / 1000; cnt[g]++; } }
    byte[] l = new byte[GW * GH]; int changed = 0;
    for (int i = 0; i < l.Length; i++) { l[i] = cnt[i] > 0 ? (byte)Math.Min(255, sum[i] / cnt[i]) : (byte)0; if (luma == null || Math.Abs(l[i] - luma[i]) > 10) changed++; }
    luma = l; changedCells = changed; if (changed > 0) { changeAt = now; changeFrame = frames; }
  }
  static Dictionary<string, object> WatchStart(Dictionary<string, object> r) {
    lock (watch) {
      fps = Clamp(Num(r, "fps", 4), 1, 30); scale = Clamp(Num(r, "scale", 1), 0.1, 1); maxSide = Num(r, "maxSide", 0);
      if (!watching) {
        Dictionary<string, object> c = Get(r, "crop") as Dictionary<string, object>;
        hasCrop = c != null && Num(c, "w", 0) >= 40 && Num(c, "h", 0) >= 40;
        if (hasCrop) crop = new Rectangle((int)Num(c, "x", 0), (int)Num(c, "y", 0), (int)Num(c, "w", 0), (int)Num(c, "h", 0));
        frames = changeFrame = 0; takenAt = 0; changedCells = 0; luma = null; hash = 0; changeAt = clock.ElapsedMilliseconds; watching = true;
        int run = ++watchRun;
        try { Grab(0); } catch (Exception) { watching = false; throw; }
        if (frames == 0) { watching = false; throw new HelperError("capture", watchError); }
        Thread t = new Thread(delegate () { Dpi(); while (true) { Thread.Sleep((int)(1000 / Math.Min(fps, 8))); lock (watch) { if (!watching || run != watchRun) return; try { Grab(60); } catch (Exception e) { watchError = e.Message; } } } });
        t.IsBackground = true; t.Start();
      }
      return D("ok", true, "fps", fps, "width", area.Width, "height", area.Height, "pointsWidth", area.Width, "pointsHeight", area.Height, "originX", area.X, "originY", area.Y, "scope", hasCrop ? "window" : "display");
    }
  }
  static void WatchStop() { lock (watch) { watching = false; watchRun++; FreeBits(); takenAt = 0; } }
  static Dictionary<string, object> WatchStatus() {
    lock (watch) {
      if (watching) Grab(16);
      long now = clock.ElapsedMilliseconds;
      return D("ok", true, "watching", watching, "frames", frames, "changedCells", changedCells, "stillMs", (int)(now - changeAt), "frameAgeMs", frames > 0 ? (int)(now - frameAt) : -1, "fps", fps, "width", area.Width, "height", area.Height,
        "pointsWidth", area.Width, "pointsHeight", area.Height, "originX", area.X, "originY", area.Y, "error", watchError, "changeId", changeFrame, "frameId", frames, "capturedAt", keptAt);
    }
  }
  static List<Rectangle> Rects(object v) {
    List<Rectangle> l = new List<Rectangle>(); IEnumerable e = v as IEnumerable; if (e == null || v is string) return l;
    foreach (object o in e) { Dictionary<string, object> d = o as Dictionary<string, object>; if (d == null) continue; double w = Num(d, "w", 0), h = Num(d, "h", 0); if (w > 0 && h > 0) l.Add(Rectangle.FromLTRB((int)(Num(d, "x", 0) - area.X) - 1, (int)(Num(d, "y", 0) - area.Y) - 1, (int)Math.Ceiling(Num(d, "x", 0) - area.X + w) + 1, (int)Math.Ceiling(Num(d, "y", 0) - area.Y + h) + 1)); }
    return l;
  }
  static ImageCodecInfo jpegCodec;
  static Dictionary<string, object> Frame(Dictionary<string, object> r) {
    lock (watch) {
      if (!watching) throw new HelperError("no_frame", "no frame yet");
      Grab(8);
      if (frames == 0 || watchError.Length > 0) throw new HelperError("no_frame", watchError.Length > 0 ? watchError : "no frame yet");
      // Password fields are blacked out here, before any pixel leaves (`keep`: everything but these rectangles).
      using (Graphics g = Graphics.FromHdc(memDc)) {
        List<Rectangle> keep = Rects(Get(r, "keep")), mask = Rects(Get(r, "mask"));
        if (keep.Count > 0) using (Region rest = new Region(new Rectangle(0, 0, area.Width, area.Height))) { foreach (Rectangle k in keep) rest.Exclude(k); g.FillRegion(Brushes.Black, rest); }
        foreach (Rectangle m in mask) g.FillRectangle(Brushes.Black, m);
        if (keep.Count + mask.Count > 0) takenAt = 0; // the next question takes a fresh picture
      }
      Rectangle src = new Rectangle(0, 0, area.Width, area.Height); double f = Math.Min(1, maxSide > 0 ? maxSide / Math.Max(area.Width, area.Height) : scale);
      Dictionary<string, object> reg = Get(r, "region") as Dictionary<string, object>;
      if (reg != null && Num(reg, "w", 0) >= 8 && Num(reg, "h", 0) >= 8) {
        int x0 = (int)Clamp(Num(reg, "x", 0) - area.X, 0, area.Width - 8), y0 = (int)Clamp(Num(reg, "y", 0) - area.Y, 0, area.Height - 8);
        src = new Rectangle(x0, y0, (int)Math.Min(area.Width - x0, Num(reg, "w", 0)), (int)Math.Min(area.Height - y0, Num(reg, "h", 0))); f = 1;
      }
      double shortSide = Num(r, "shortSide", 0), grid = Num(r, "grid", 0);
      if (shortSide >= 200) f = Math.Min(shortSide / Math.Min(src.Width, src.Height), 2048.0 / Math.Max(src.Width, src.Height));
      int w = Math.Max(1, (int)Math.Round(src.Width * f)), h = Math.Max(1, (int)Math.Round(src.Height * f));
      IntPtr dc, old, mem, b = Surface(w, h, out dc, out old, out mem);
      try {
        if (w == src.Width && h == src.Height) Native.BitBlt(dc, 0, 0, w, h, memDc, src.X, src.Y, 0x00CC0020);
        else if (f < 1) { Native.SetStretchBltMode(dc, 4); Native.SetBrushOrgEx(dc, 0, 0, IntPtr.Zero); Native.StretchBlt(dc, 0, 0, w, h, memDc, src.X, src.Y, src.Width, src.Height, 0x00CC0020); }
        else using (Bitmap whole = new Bitmap(area.Width, area.Height, area.Width * 4, PixelFormat.Format32bppRgb, bits)) using (Graphics g = Graphics.FromHdc(dc)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.DrawImage(whole, new Rectangle(0, 0, w, h), src, GraphicsUnit.Pixel); }
        if (grid >= 20) DrawGrid(dc, w, h, (int)grid, Str(r, "gridUnit") == "k1000");
        using (Bitmap pic = new Bitmap(w, h, w * 4, PixelFormat.Format32bppRgb, mem)) using (MemoryStream ms = new MemoryStream()) using (EncoderParameters ep = new EncoderParameters(1)) {
          if (jpegCodec == null) foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpegCodec = c;
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Round(Clamp(Num(r, "quality", 0.6), 0.3, 0.95) * 100));
          pic.Save(ms, jpegCodec, ep);
          return D("ok", true, "jpeg", Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length), "width", w, "height", h, "pointsWidth", src.Width, "pointsHeight", src.Height, "originX", area.X + src.X, "originY", area.Y + src.Y, "scale", (double)w / src.Width, "frameId", frames, "capturedAt", keptAt);
        }
      } finally { Native.SelectObject(dc, old); Native.DeleteObject(b); Native.DeleteDC(dc); }
    }
  }
  static void DrawGrid(IntPtr dc, int w, int h, int grid, bool k1000) {
    using (Graphics g = Graphics.FromHdc(dc)) using (Brush line = new SolidBrush(Color.FromArgb(115, 0, 255, 255))) using (Brush back = new SolidBrush(Color.FromArgb(153, 0, 0, 0))) using (Font font = new Font("Segoe UI", 12, GraphicsUnit.Pixel)) {
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      for (int x = grid; x < w; x += grid) g.FillRectangle(line, x, 0, 1, h);
      for (int y = grid; y < h; y += grid) g.FillRectangle(line, 0, y, w, 1);
      for (int x = grid; x < w; x += grid) for (int y = grid; y < h; y += grid) {
        string s = k1000 ? Math.Round(x * 1000.0 / w) + "," + Math.Round(y * 1000.0 / h) : x + "," + y; SizeF z = g.MeasureString(s, font);
        g.FillRectangle(back, x + 1, y + 1, z.Width, z.Height); g.DrawString(s, font, Brushes.Cyan, x + 1, y + 1);
      }
    }
  }

  // ---------------------------------------------------------------- --monitor
  static Native.HookProc keyProc, mouseProc; // held, or they are collected while Windows still calls them
  static long lastEsc = -10000, lastMove = -1000; static bool escDown = false;
  static readonly Queue<Dictionary<string, object>> events = new Queue<Dictionary<string, object>>();
  static void Note(string evt, string key, string val) { lock (events) { if (events.Count < 500) events.Enqueue(D("evt", evt, key, val, "t", NowMs())); System.Threading.Monitor.Pulse(events); } }
  static int Monitor() {
    keyProc = delegate (int code, IntPtr w, IntPtr l) {
      if (code >= 0) {
        Native.KBDLLHOOKSTRUCT k = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(l, typeof(Native.KBDLLHOOKSTRUCT)); int m = w.ToInt32();
        if (k.dwExtraInfo != MARK) {
          bool down = m == 0x100 || m == 0x104;
          if (k.vkCode == 0x1B) { if (down && !escDown) { long now = clock.ElapsedMilliseconds; if (now - lastEsc < 1000) { Note("stop", "why", "esc2"); lastEsc = -10000; } else lastEsc = now; } escDown = down; }
          if (down) Note("input", "kind", "key"); // that a key was pressed, never which one
        }
      }
      return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
    };
    mouseProc = delegate (int code, IntPtr w, IntPtr l) {
      if (code >= 0) {
        Native.MSLLHOOKSTRUCT k = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(l, typeof(Native.MSLLHOOKSTRUCT)); int m = w.ToInt32();
        if (k.dwExtraInfo != MARK) {
          if (m == 0x200) { long now = clock.ElapsedMilliseconds; if (now - lastMove >= 50) { lastMove = now; Note("input", "kind", "mouse"); } }
          else if (m == 0x201 || m == 0x204 || m == 0x207) Note("input", "kind", "click");
          else if (m == 0x20A || m == 0x20E) Note("input", "kind", "scroll");
        }
      }
      return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
    };
    IntPtr mod = Native.GetModuleHandle(null);
    if (Native.SetWindowsHookEx(13, keyProc, mod, 0) == IntPtr.Zero || Native.SetWindowsHookEx(14, mouseProc, mod, 0) == IntPtr.Zero) { Send(D("evt", "error", "code", "no_hook", "error", "Windows did not allow watching the input")); return 2; }
    // The hooks only note; writing happens here, so that a slow reader never slows the user's mouse.
    Thread writer = new Thread(delegate () { while (true) { Dictionary<string, object> e; lock (events) { while (events.Count == 0) System.Threading.Monitor.Wait(events); e = events.Dequeue(); } try { Send(e); } catch (Exception) { Environment.Exit(0); } } });
    writer.IsBackground = true; writer.Start();
    EndWithParent(null);
    Send(D("evt", "ready", "version", VERSION, "pid", Process.GetCurrentProcess().Id));
    Application.Run();
    return 0;
  }
  static void EndWithParent(Action last) { Thread t = new Thread(delegate () { StreamReader i = Input(); try { while (i.ReadLine() != null) { } } catch (Exception) { } if (last != null) last(); Environment.Exit(0); }); t.IsBackground = true; t.Start(); }

  // ---------------------------------------------------------------- --ask
  // A program that was started hidden (no console window) has its first window hidden too, whatever it asks for: it is shown a second time.
  static int Ask() {
    Dictionary<string, object> o = Json().DeserializeObject(Input().ReadLine() ?? "{}") as Dictionary<string, object>;
    Application.EnableVisualStyles(); bool allow = false;
    using (Form f = new Form()) {
      f.Text = Clip(Str(o, "title"), 120); f.FormBorderStyle = FormBorderStyle.FixedDialog; f.MaximizeBox = f.MinimizeBox = false; f.TopMost = true; f.StartPosition = FormStartPosition.CenterScreen; f.ShowInTaskbar = true;
      f.Font = new Font("Segoe UI", 9.75f); f.AutoScaleMode = AutoScaleMode.Dpi; f.AutoSize = true; f.AutoSizeMode = AutoSizeMode.GrowAndShrink; f.Padding = new Padding(16);
      TableLayoutPanel t = new TableLayoutPanel(); t.AutoSize = true; t.ColumnCount = 1; t.Dock = DockStyle.Fill;
      Label l = new Label(); l.UseMnemonic = false; l.AutoSize = true; l.MaximumSize = new Size(520, 480); l.Text = Clip(Str(o, "text"), 3000); l.Margin = new Padding(3, 3, 3, 14);
      FlowLayoutPanel row = new FlowLayoutPanel(); row.AutoSize = true; row.FlowDirection = FlowDirection.RightToLeft; row.Anchor = AnchorStyles.Right;
      Button no = new Button(), yes = new Button(); no.Text = "No"; yes.Text = "Allow"; no.AutoSize = yes.AutoSize = true; no.Click += delegate { f.Close(); }; yes.Click += delegate { allow = true; f.Close(); };
      row.Controls.Add(no); row.Controls.Add(yes); t.Controls.Add(l); t.Controls.Add(row); f.Controls.Add(t); f.CancelButton = no; f.AcceptButton = no; f.ActiveControl = no;
      System.Windows.Forms.Timer end = new System.Windows.Forms.Timer(); end.Interval = (int)Clamp(Num(o, "timeoutMs", 115000), 500, 600000); end.Tick += delegate { f.Close(); }; end.Start();
      f.Shown += delegate { Native.ShowWindow(f.Handle, 5); Native.SetForegroundWindow(f.Handle); Send(D("evt", "ready", "pid", Process.GetCurrentProcess().Id)); };
      Application.Run(f);
    }
    Send(D("answer", allow ? "Allow" : "No"));
    return 0;
  }

  // ---------------------------------------------------------------- --badge
  static readonly Color TEAL = Color.FromArgb(0x1A, 0xCC, 0xB8), DEEP = Color.FromArgb(0x08, 0x2E, 0x6B);
  /// A picture that floats above everything: clicks go through it, it never takes the focus, and no capture shows it.
  /// Windows 10 does not hide a window with soft edges from captures; there it is painted plainly, one color standing for "nothing here".
  class Overlay : Form {
    static readonly Color NOTHING = Color.FromArgb(9, 17, 35);
    bool plain; public bool Hidden;
    public Overlay() { FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; StartPosition = FormStartPosition.Manual; }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { CreateParams c = base.CreateParams; c.ExStyle |= 0x80000 | 0x20 | 0x8 | 0x08000000 | 0x80; return c; } }
    protected override void OnPaintBackground(PaintEventArgs e) { }
    /// Once, after the first picture.
    public void KeepOut(bool show) {
      Native.ShowWindow(Handle, 8);
      Hidden = Native.SetWindowDisplayAffinity(Handle, 0x11);
      if (!Hidden) {
        int ex = Native.GetWindowLong(Handle, -20); Native.SetWindowLong(Handle, -20, ex & ~0x80000); Native.SetWindowLong(Handle, -20, ex);
        Native.SetLayeredWindowAttributes(Handle, (uint)(NOTHING.R | NOTHING.G << 8 | NOTHING.B << 16), 255, 1); plain = true;
        Hidden = Native.SetWindowDisplayAffinity(Handle, 0x11);
      }
      if (show) { Native.SetWindowDisplayAffinity(Handle, 0); Hidden = false; }
    }
    public void Paint(Bitmap b, int x, int y, byte alpha) {
      if (plain) {
        if (b.Width < 2) { Native.SetWindowPos(Handle, IntPtr.Zero, -32000, -32000, 0, 0, 0x1 | 0x4 | 0x10); return; }
        using (Bitmap flat = new Bitmap(b.Width, b.Height, PixelFormat.Format32bppRgb)) {
          using (Graphics g = Graphics.FromImage(flat)) { g.Clear(NOTHING); g.DrawImageUnscaled(b, 0, 0); }
          Harden(b, flat);
          Native.SetWindowPos(Handle, IntPtr.Zero, x, y, b.Width, b.Height, 0x4 | 0x10 | 0x100);
          using (Graphics g = Graphics.FromHwnd(Handle)) g.DrawImageUnscaled(flat, 0, 0);
        }
        return;
      }
      IntPtr screen = Native.GetDC(IntPtr.Zero), dc = Native.CreateCompatibleDC(screen), h = b.GetHbitmap(Color.FromArgb(0)), old = Native.SelectObject(dc, h);
      try { Native.POINT p, z; p.X = x; p.Y = y; z.X = 0; z.Y = 0; Native.SIZE s; s.W = b.Width; s.H = b.Height; Native.BLENDFUNCTION f; f.Op = 0; f.Flags = 0; f.Alpha = alpha; f.Format = 1; Native.UpdateLayeredWindow(Handle, screen, ref p, ref s, dc, ref z, 0, ref f, 2); }
      finally { Native.SelectObject(dc, old); Native.DeleteObject(h); Native.DeleteDC(dc); Native.ReleaseDC(IntPtr.Zero, screen); }
    }
    /// Half-clear pixels cannot be half clear here: they are drawn in full, or not at all.
    static unsafe void Harden(Bitmap from, Bitmap to) {
      Rectangle all = new Rectangle(0, 0, from.Width, from.Height);
      BitmapData a = from.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb), b = to.LockBits(all, ImageLockMode.WriteOnly, PixelFormat.Format32bppRgb);
      try { for (int y = 0; y < all.Height; y++) { uint* p = (uint*)((byte*)a.Scan0 + y * a.Stride), q = (uint*)((byte*)b.Scan0 + y * b.Stride); for (int x = 0; x < all.Width; x++) q[x] = (p[x] >> 24) < 90 ? (uint)NOTHING.ToArgb() : p[x] | 0xFF000000; } }
      finally { from.UnlockBits(a); to.UnlockBits(b); }
    }
    public void OnTop() { Native.SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40); }
  }
  static float ui = 1; // 1 at 100 % scaling
  static Graphics Smooth(Bitmap b) { Graphics g = Graphics.FromImage(b); g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias; g.Clear(Color.Transparent); return g; }
  static Bitmap SignPicture(string title, string note) {
    float h = 30 * ui;
    using (Font bold = new Font("Segoe UI Semibold", 12.5f * ui, GraphicsUnit.Pixel)) using (Font light = new Font("Segoe UI", 11.5f * ui, GraphicsUnit.Pixel)) {
      SizeF a, b; using (Bitmap tmp = new Bitmap(1, 1)) using (Graphics g = Smooth(tmp)) { a = g.MeasureString(title, bold); b = note.Length > 0 ? g.MeasureString(note, light) : SizeF.Empty; }
      Bitmap pic = new Bitmap((int)Math.Ceiling(31 * ui + a.Width + (note.Length > 0 ? 6 * ui + b.Width : 0) + 12 * ui), (int)Math.Ceiling(h), PixelFormat.Format32bppPArgb);
      using (Graphics g = Smooth(pic)) {
        using (GraphicsPath pill = new GraphicsPath()) using (Brush back = new SolidBrush(Color.FromArgb(235, 8, 18, 36))) using (Pen edge = new Pen(Color.FromArgb(140, TEAL), 1)) {
          float d = h - 1; pill.AddArc(0.5f, 0.5f, d - 1, d - 1, 90, 180); pill.AddArc(pic.Width - d - 0.5f, 0.5f, d - 1, d - 1, 270, 180); pill.CloseFigure(); g.FillPath(back, pill); g.DrawPath(edge, pill);
        }
        // The mark: a waterline and an arrow diving under it, on deep water.
        RectangleF r = new RectangleF(5 * ui, 5 * ui, 20 * ui, 20 * ui);
        using (LinearGradientBrush water = new LinearGradientBrush(new RectangleF(r.X, r.Y - 1, r.Width, r.Height + 2), TEAL, DEEP, 90f)) g.FillEllipse(water, r);
        using (Pen p = new Pen(Color.White, 1.6f * ui)) {
          p.StartCap = p.EndCap = LineCap.Round; p.LineJoin = LineJoin.Round; Func<float, float, PointF> at = delegate (float x, float y) { return new PointF(r.X + r.Width * x, r.Y + r.Height * (1 - y)); };
          g.DrawBeziers(p, new PointF[] { at(0.20f, 0.71f), at(0.30f, 0.81f), at(0.40f, 0.81f), at(0.50f, 0.71f), at(0.60f, 0.61f), at(0.70f, 0.61f), at(0.80f, 0.71f) });
          g.DrawLine(p, at(0.50f, 0.56f), at(0.50f, 0.22f)); g.DrawLines(p, new PointF[] { at(0.35f, 0.37f), at(0.50f, 0.22f), at(0.65f, 0.37f) });
        }
        g.DrawString(title, bold, Brushes.White, 30 * ui, (h - a.Height) / 2);
        if (note.Length > 0) using (Brush pale = new SolidBrush(Color.FromArgb(180, 255, 255, 255))) g.DrawString(note, light, pale, 34 * ui + a.Width, (h - b.Height) / 2);
      }
      return pic;
    }
  }
  /// The arrow of deep water with a wave through it, its tip at (cx, cy).
  static void DrawArrow(Graphics g, float cx, float cy, bool shadow) {
    float[][] pts = { new float[] { 0, 0 }, new float[] { 0, 20.5f }, new float[] { 4.8f, 16 }, new float[] { 8, 23.8f }, new float[] { 11.6f, 22.3f }, new float[] { 8.4f, 14.8f }, new float[] { 14.8f, 14.8f } };
    PointF[] p = new PointF[pts.Length]; for (int i = 0; i < p.Length; i++) p[i] = new PointF(cx + pts[i][0] * ui, cy + pts[i][1] * ui);
    using (GraphicsPath path = new GraphicsPath()) using (Pen white = new Pen(Color.White, 3 * ui)) using (LinearGradientBrush water = new LinearGradientBrush(new RectangleF(cx - 2, cy - 1, 20 * ui, 26 * ui), TEAL, DEEP, 90f)) using (Pen crest = new Pen(Color.FromArgb(230, 255, 255, 255), 1.4f * ui)) {
      path.AddPolygon(p); white.LineJoin = LineJoin.Round;
      if (shadow) using (GraphicsPath sh = (GraphicsPath)path.Clone()) using (Matrix m = new Matrix()) using (Pen dark = new Pen(Color.FromArgb(70, 0, 0, 0), 4 * ui)) { m.Translate(0, 1.2f * ui); sh.Transform(m); dark.LineJoin = LineJoin.Round; g.DrawPath(dark, sh); }
      g.DrawPath(white, path); g.FillPath(water, path); g.SetClip(path);
      List<PointF> w = new List<PointF>(); w.Add(new PointF(cx - 3 * ui, cy + 11.5f * ui)); for (int k = 0; k < 3; k++) { float x = cx + (-3 + k * 7) * ui; w.Add(new PointF(x + 2.3f * ui, cy + 8.3f * ui)); w.Add(new PointF(x + 4.7f * ui, cy + 14.7f * ui)); w.Add(new PointF(x + 7 * ui, cy + 11.5f * ui)); }
      g.DrawBeziers(crest, w.ToArray()); g.ResetClip();
    }
  }
  /// While Deepdive works, the system's own arrow is Deepdive's: there is one pointer on the screen, at the real place.
  static bool arrowIsOurs = false;
  static void OurArrow(bool on) {
    if (on == arrowIsOurs) return; arrowIsOurs = on;
    if (!on) { Native.SystemParametersInfo(0x57, 0, IntPtr.Zero, 0); return; } // the user's own pointers, as they set them
    int side = (int)(34 * ui); int tip = (int)(4 * ui);
    using (Bitmap b = new Bitmap(side, side, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Smooth(b)) DrawArrow(g, tip, tip, false); // a pointer has hard edges
      IntPtr c = b.GetHbitmap(Color.FromArgb(0)), m; using (Bitmap mono = new Bitmap(side, side, PixelFormat.Format1bppIndexed)) m = mono.GetHbitmap();
      Native.ICONINFO i = new Native.ICONINFO(); i.fIcon = false; i.xHotspot = i.yHotspot = tip; i.hbmColor = c; i.hbmMask = m;
      IntPtr cur = Native.CreateIconIndirect(ref i); Native.DeleteObject(c); Native.DeleteObject(m);
      if (cur != IntPtr.Zero) foreach (uint id in new uint[] { 32512, 32513, 32649, 32650, 32514 }) Native.SetSystemCursor(Native.CopyIcon(cur), id); // arrow, text, hand, starting, busy (each call takes its copy)
    }
  }
  static void Badge() {
    Native.SystemParametersInfo(0x57, 0, IntPtr.Zero, 0);
    using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) ui = Math.Max(1, g.DpiX / 96f);
    Overlay sign = new Overlay(), wave = new Overlay();
    bool calm = !SystemInformation.IsMenuAnimationEnabled && !SystemInformation.UIEffectsEnabled;
    string title = "", note = null; Rectangle at = Rectangle.Empty;
    Action<string, string> show = delegate (string t, string n) {
      if (t == title && n == note) return; title = t; note = n;
      Native.POINT o; o.X = 0; o.Y = 0; Rectangle m = MonitorRect(Native.MonitorFromPoint(o, 1));
      using (Bitmap b = SignPicture(t, n)) { at = new Rectangle(m.X + (m.Width - b.Width) / 2, m.Y + (int)(3 * ui), b.Width, b.Height); sign.Paint(b, at.X, at.Y, 255); }
    };
    // The way to the next click (a pale arrow gliding there) and the wave where it clicks or types.
    int side = (int)(80 * ui); double[] from = { 0, 0 }, to = { 0, 0 }; long glideAt = -1, waveAt = -1; int glide = 0; bool placed = false, clean = true;
    System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer(); tick.Interval = 15; int beat = 0;
    Action draw = delegate {
      long now = clock.ElapsedMilliseconds; bool gliding = glideAt >= 0 && now - glideAt < glide; double k = gliding ? (now - glideAt) / (double)glide : 1; k = k * k * (3 - 2 * k);
      double x = from[0] + (to[0] - from[0]) * k, y = from[1] + (to[1] - from[1]) * k; bool waving = waveAt >= 0 && now >= waveAt && now - waveAt < 400;
      if (!gliding && !waving) { if (!clean) { using (Bitmap e = new Bitmap(1, 1, PixelFormat.Format32bppPArgb)) wave.Paint(e, (int)to[0], (int)to[1], 0); clean = true; } if (waveAt < 0 || now - waveAt >= 400) tick.Interval = 200; return; }
      clean = false;
      using (Bitmap b = new Bitmap(side, side, PixelFormat.Format32bppPArgb)) {
        using (Graphics g = Smooth(b)) {
          if (waving) {
            double p = (now - waveAt) / 400.0, e = 1 - (1 - p) * (1 - p), rr = 12 * ui * (0.3 + 0.85 * e); PointF[] ring = new PointF[90];
            for (int i = 0; i < ring.Length; i++) { double a = i * 2 * Math.PI / ring.Length, q = rr + 0.9 * ui * Math.Sin(a * 9); ring[i] = new PointF((float)(side / 2 + Math.Cos(a) * q), (float)(side / 2 + Math.Sin(a) * q)); }
            using (Pen t = new Pen(Color.FromArgb((int)(255 * (1 - p)), TEAL), 1.8f * ui)) g.DrawPolygon(t, ring);
          }
          if (gliding) DrawArrow(g, side / 2f, side / 2f, true);
        }
        wave.Paint(b, (int)Math.Round(x) - side / 2, (int)Math.Round(y) - side / 2, gliding ? (byte)150 : (byte)255);
      }
    };
    tick.Tick += delegate { draw(); if (++beat % 5 == 0 || tick.Interval > 100) { sign.OnTop(); wave.OnTop(); } };
    Action<double, double, bool, double> go = delegate (double x, double y, bool ripple, double over) {
      long now = clock.ElapsedMilliseconds; bool same = placed && Math.Abs(to[0] - x) < 1 && Math.Abs(to[1] - y) < 1;
      if (!same) { Native.POINT c; Native.GetCursorPos(out c); from = placed ? new double[] { to[0], to[1] } : new double[] { c.X, c.Y }; to = new double[] { x, y }; glide = calm ? 0 : (int)(over > 0 ? over : Math.Min(240, 90 + Math.Sqrt(Math.Pow(x - from[0], 2) + Math.Pow(y - from[1], 2)) / 5)); glideAt = now; placed = true; }
      if (ripple && !calm) waveAt = Math.Max(now, glideAt + glide);
      OurArrow(true); tick.Interval = 15; draw();
    };
    bool visible = Environment.GetEnvironmentVariable("DEEPDIVE_SHOW_IN_CAPTURE") == "1";
    sign.Show(); wave.Show(); show("Deepdive is using this PC", ""); sign.KeepOut(visible); wave.KeepOut(visible);
    title = ""; show("Deepdive is using this PC", ""); clean = false; draw(); tick.Start();
    IntPtr hwnd = sign.Handle; Action close = delegate { OurArrow(false); };
    Thread reader = new Thread(delegate () {
      StreamReader i = Input(); string l; JavaScriptSerializer j = Json();
      try {
        while ((l = i.ReadLine()) != null) {
          Dictionary<string, object> o; try { o = j.DeserializeObject(l) as Dictionary<string, object>; } catch (Exception) { continue; } if (o == null) continue;
          sign.BeginInvoke((Action)delegate {
            if (Get(o, "text") is string) show(o.ContainsKey("title") ? Clip(Str(o, "title"), 40) : "Deepdive is using this PC", Clip(Str(o, "text"), 60));
            object[] c = Get(o, "click") as object[]; if (c != null && c.Length == 2) go(Num(c[0], 0), Num(c[1], 0), true, 0);
            c = Get(o, "move") as object[]; if (c != null && c.Length == 2) go(Num(c[0], 0), Num(c[1], 0), false, Math.Min(1000, Num(o, "ms", 0)));
            if (Yes(o, "pulse") && !calm) { if (!placed) { Native.POINT p; Native.GetCursorPos(out p); to = new double[] { p.X, p.Y }; from = to; placed = true; } waveAt = clock.ElapsedMilliseconds; tick.Interval = 15; }
            if (Yes(o, "dim")) { OurArrow(false); placed = false; }
            object cu = Get(o, "cursor"); if (cu is bool) { OurArrow((bool)cu); if (!(bool)cu) placed = false; }
          });
        }
      } catch (Exception) { }
      try { sign.Invoke(close); } catch (Exception) { }
      Environment.Exit(0); // the parent closed it, or is gone
    });
    reader.IsBackground = true; reader.Start();
    Send(D("evt", "ready", "pid", Process.GetCurrentProcess().Id, "hidden", sign.Hidden && wave.Hidden));
    try { Application.Run(); } finally { OurArrow(false); }
  }
}
}
