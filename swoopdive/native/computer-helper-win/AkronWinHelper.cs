// SwoopDive: the Windows native helper. The same JSON-lines protocol as the macOS helper
// (native/computer-helper/AkronComputerHelper.swift): one request per line on stdin, one answer per line on stdout.
//
//   ping, front, activate, open            which app is in front, bring one there, start one by its Start-menu name
//   ax_tree, ax_node, hit                  UI Automation: an app's controls, one control, the control under a point
//   click, drag, move, scroll, type, key   SendInput; with a `pid` posted to that process's window (the pointer stays)
//   paste                                  a long text at once, over the clipboard, which holds afterwards what it held
//   watch_start/_stop/_status, frame       the screen as a stream of pictures, with a clock of its changes
//   shapes                                 what stands on the picture as an area of one color
//   diary                                  what came and went on the screen since the last look: lights and colors, with their times
//   react_start/_stop/_status, turn        acts by itself the moment something happens on the screen; the mouse without a place
//   activity, signal
//   --monitor   the user's own keyboard and mouse, as it happens (what SwoopDive sends carries a mark and is left out)
//   --record    what the user does by hand, by the names of the controls, for as long as they show a job once
//   --badge     the sign at the top of the screen and SwoopDive's pointer; both stay out of every screen capture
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

namespace AkronSwoopDive {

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
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr HungWindowFromGhostWindow(IntPtr h);
  [DllImport("user32.dll", SetLastError = true, EntryPoint = "SendMessageTimeoutW")] public static extern IntPtr Nudge(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr res);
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
  [DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint ms);
  [DllImport("winmm.dll")] public static extern uint timeEndPeriod(uint ms);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanEx(char c, IntPtr layout);
  [DllImport("user32.dll")] public static extern uint MapVirtualKeyEx(uint code, uint type, IntPtr layout);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int ToUnicodeEx(uint vk, uint scan, byte[] state, StringBuilder b, int size, uint flags, IntPtr layout);
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll")] public static extern short GetKeyState(int vk);
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public int cbSize, flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public RECT rcCaret; }
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO i);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW")] public static extern IntPtr SendText(IntPtr h, uint msg, IntPtr w, string l, uint flags, uint ms, out IntPtr res);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW")] public static extern IntPtr AskText(IntPtr h, uint msg, IntPtr w, StringBuilder l, uint flags, uint ms, out IntPtr res);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] public static extern bool CloseClipboard();
  [DllImport("user32.dll")] public static extern bool EmptyClipboard();
  [DllImport("user32.dll", SetLastError = true)] public static extern uint EnumClipboardFormats(uint format);
  [DllImport("user32.dll")] public static extern IntPtr GetClipboardData(uint format);
  [DllImport("user32.dll")] public static extern IntPtr SetClipboardData(uint format, IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
  [DllImport("user32.dll")] public static extern IntPtr GetOpenClipboardWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "RegisterClipboardFormatW")] public static extern uint ClipboardFormat(string name);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClipboardFormatName(uint format, StringBuilder name, int n);
  [DllImport("user32.dll")] public static extern uint MsgWaitForMultipleObjectsEx(uint n, IntPtr handles, uint ms, uint wake, uint flags);
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalLock(IntPtr h);
  [DllImport("kernel32.dll")] public static extern bool GlobalUnlock(IntPtr h);
  [DllImport("kernel32.dll")] public static extern UIntPtr GlobalSize(IntPtr h);
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalFree(IntPtr h);
  [DllImport("gdi32.dll")] public static extern bool DeleteEnhMetaFile(IntPtr h);
  [DllImport("ole32.dll")] public static extern IntPtr OleDuplicateData(IntPtr h, ushort format, uint flags);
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
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr d);
  [DllImport("wtsapi32.dll", EntryPoint = "WTSQuerySessionInformationW")] public static extern bool WTSQuerySessionInformation(IntPtr server, int session, int what, out IntPtr buf, out int bytes);
  [DllImport("wtsapi32.dll")] public static extern void WTSFreeMemory(IntPtr buf);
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
  [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT at; }
  [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO i);
  [DllImport("user32.dll")] public static extern IntPtr LoadCursor(IntPtr inst, IntPtr id);
  [DllImport("user32.dll")] public static extern IntPtr CreateIconIndirect(ref ICONINFO i);
  [DllImport("user32.dll")] public static extern IntPtr CopyIcon(IntPtr i);
  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr i);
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
  [DllImport("dwmapi.dll")] public static extern int DwmFlush();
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
  public const string VERSION = "2.10.0"; // 2.10.0: its voice as a microphone for calls (`line`), and an app that is being opened is not waited for after a stop; 2.9.0: the sign draws on top of the screen (`draw`), and takes a picture or a film for the user (`shoot`); 2.8.0: a program of the AI looks at every picture and acts by itself (`eyes`, `hand`), and what moves is told with its speed (`moving`). `--record` tells what the user does by hand, by the names of the controls, so that it can be repeated as steps. 2.7.0: before every letter of a text it is looked whether the window and the field are still those of the first one, and `type` says how much went out (`sent`, `left`, `into`). 2.6.0: which screen; a question of Windows for a permission or a password is a window like any other, unless a request says `leave`. 2.4.0: a locked screen, or one on which Windows asks for a permission, is told as that, and no picture of before is given; no click and no key into a locked screen; `hide`, programs whose windows are black in every picture. 2.3.0: `paste`, a long text at once; the keys of a program that draws itself; Enter and the slash of the number pad
  // Every event SwoopDive sends carries this mark, so that its own monitor never takes it for the user.
  static readonly IntPtr MARK = new IntPtr(0x414B524E);
  static readonly object outLock = new object();
  static Stream stdout;

  // ---------------------------------------------------------------- words
  static JavaScriptSerializer Json() { JavaScriptSerializer j = new JavaScriptSerializer(); j.MaxJsonLength = int.MaxValue; j.RecursionLimit = 64; return j; }
  static void Send(Dictionary<string, object> o) {
    string pic = Get(o, "jpeg") as string; if (pic != null) o["jpeg"] = "*"; string line = Json().Serialize(o); if (pic != null) line = line.Replace("\"jpeg\":\"*\"", "\"jpeg\":\"" + pic + "\"");
    byte[] b = new UTF8Encoding(false).GetBytes(line + "\n");
    lock (outLock) { stdout.Write(b, 0, b.Length); stdout.Flush(); }
  }
  static Dictionary<string, object> D(params object[] kv) { Dictionary<string, object> d = new Dictionary<string, object>(); for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1]; return d; }
  static object Get(Dictionary<string, object> r, string k) { object v; return r != null && r.TryGetValue(k, out v) ? v : null; }
  static double Num(object v, double d) { if (v == null) return d; try { double x = Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture); return double.IsNaN(x) || double.IsInfinity(x) ? d : x; } catch (Exception) { return d; } }
  static double Num(Dictionary<string, object> r, string k, double d) { return Num(Get(r, k), d); }
  static string Str(Dictionary<string, object> r, string k) { object v = Get(r, k); return v == null ? "" : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture); }
  static bool Yes(Dictionary<string, object> r, string k) { object v = Get(r, k); return v is bool && (bool)v; }
  static double Clamp(double v, double lo, double hi) { return Math.Max(lo, Math.Min(hi, v)); }
  /// A text that is being written is told whole; of a very long one its beginning and its end, for what is added to it comes at the end.
  static string Written(string s) { return s.Length <= 920 ? s : s.Substring(0, 300) + " [\u2026] " + s.Substring(s.Length - 600); }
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
      try { if (mode == "--badge") Badge(); else if (mode == "--monitor") code = Monitor(); else if (mode == "--record") code = Recording.Start(args.Length > 1 ? args[1] : ""); else if (mode == "--ask") code = Ask(); else Serve(); }
      catch (Exception e) { Send(D("evt", "error", "code", "crash", "error", e.Message)); code = 1; }
    });
    t.SetApartmentState(mode == "" ? ApartmentState.MTA : ApartmentState.STA);
    t.Start(); t.Join();
    return code;
  }
  static StreamReader Input() { return new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false), false, 65536); }

  /// What comes in, read by a thread of its own. The eyes of a program (`eyes`) are answered beside everything else, and a look that takes long goes aside too, so that the hand of a program does not wait for it.
  /// All the rest keeps its order, and so does a look with what acts before and after it.
  sealed class Inbox {
    static readonly string[] LOOKS = { "ax_tree", "shapes" };
    [ThreadStatic] static bool aside;
    readonly object gate = new object(); bool over, byHand; int rings, hands, seen, seenHands, looking;
    readonly List<Dictionary<string, object>> main = new List<Dictionary<string, object>>(), eyes = new List<Dictionary<string, object>>(), looks = new List<Dictionary<string, object>>(), calls = new List<Dictionary<string, object>>();
    static bool IsLook(Dictionary<string, object> r) { return Array.IndexOf(LOOKS, Str(r, "cmd")) >= 0; }
    static void Begin(ThreadStart what) { Thread t = new Thread(what); t.SetApartmentState(ApartmentState.MTA); t.IsBackground = true; t.Start(); }
    public Inbox() {
      StreamReader input = Input(); SetStdHandle(-10, IntPtr.Zero); // a program that is opened from here must not get this pipe as its own: it would wait for as long as it is being read
      Begin(delegate () { Lane(eyes, false); }); Begin(delegate () { Lane(looks, true); }); Begin(delegate () { Lane(calls, false); });
      Begin(delegate () {
        JavaScriptSerializer json = Json(); try { string line; while ((line = input.ReadLine()) != null) Came(line, json); } catch (IOException) { }
        lock (gate) { over = true; System.Threading.Monitor.PulseAll(gate); }
      });
    }
    void Lane(List<Dictionary<string, object>> list, bool counted) {
      Dpi(); aside = true;
      for (;;) {
        Dictionary<string, object> r; lock (gate) { while (list.Count == 0) System.Threading.Monitor.Wait(gate); r = list[0]; list.RemoveAt(0); }
        Answer(r); if (counted) lock (gate) { looking--; System.Threading.Monitor.PulseAll(gate); }
      }
    }
    /// One line. An empty one is no request: it only calls off what is going on.
    void Came(string line, JavaScriptSerializer json) {
      if (line.Trim().Length == 0) { lock (gate) { rings++; hands++; } return; }
      Dictionary<string, object> r = null; try { r = json.DeserializeObject(line) as Dictionary<string, object>; } catch (Exception) { }
      if (r == null) { Send(D("ok", false, "code", "bad_json", "error", "request is not a JSON object")); return; }
      string cmd = Str(r, "cmd"); lock (gate) { if (cmd == "eyes") eyes.Add(r); else if (cmd == "line") calls.Add(r); else { main.Add(r); if (!IsLook(r)) rings++; if (cmd == "hand") hands++; } System.Threading.Monitor.PulseAll(gate); }
    }
    /// The next one for this thread, or null: whoever started this program is gone.
    public Dictionary<string, object> Next() {
      lock (gate) {
        for (;;) {
          while (main.Count == 0 && !over) System.Threading.Monitor.Wait(gate); if (main.Count == 0) return null;
          Dictionary<string, object> r = main[0]; bool look = IsLook(r), hand = Str(r, "cmd") == "hand"; if (!hand) while (looking > 0) System.Threading.Monitor.Wait(gate);
          main.RemoveAt(0); if (look) { looking++; looks.Add(r); System.Threading.Monitor.PulseAll(gate); continue; }
          byHand = hand; seen = rings; seenHands = hands; foreach (Dictionary<string, object> w in main) { if (!IsLook(w)) seen--; if (Str(w, "cmd") == "hand") seenHands--; } return r;
        }
      }
    }
    public bool Calls { get { lock (gate) { return over || (!aside && (byHand ? hands > seenHands : rings > seen)); } } }
  }
  // ---------------------------------------------------------------- its voice as a microphone, for calls
  /// Windows takes a microphone only from a driver. VB-CABLE by VB-Audio is one that people install for this: what is played into its loudspeaker comes out of its microphone. While a call goes on that microphone
  /// is the computer's, and before and after it everything is as the user had it: what they had is written down first, so it comes back after a crash too. The same words as the Mac's helper (`line`).
  static class Line {
    const string NAME = "SwoopDive Voice"; static readonly System.Text.RegularExpressions.Regex CABLE = new System.Text.RegularExpressions.Regex("^(\\d+- ?)?VB-Audio (Virtual Cable|Cable [A-D])$");
    [StructLayout(LayoutKind.Sequential)] struct Key { public Guid Of; public int Nr; public Key(string g, int n) { Of = new Guid(g); Nr = n; } }
    [StructLayout(LayoutKind.Sequential)] struct Value { public ushort Kind, A, B, C; public IntPtr P, Q; }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices { }
    [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class Policy { }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevices { [PreserveSig] int All(int flow, int states, out IList l); [PreserveSig] int Usual(int flow, int role, out IDevice d); [PreserveSig] int One([MarshalAs(UnmanagedType.LPWStr)] string id, out IDevice d); }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IList { [PreserveSig] int Count(out int n); [PreserveSig] int Item(int i, out IDevice d); }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevice { [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); [PreserveSig] int Props(int mode, out IProps p); [PreserveSig] int Id([MarshalAs(UnmanagedType.LPWStr)] out string id); [PreserveSig] int State(out int s); }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IProps { [PreserveSig] int Count(out int n); [PreserveSig] int At(int i, out Key k); [PreserveSig] int Get(ref Key k, out Value v); }
    [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IPolicy { [PreserveSig] int A(); [PreserveSig] int B(); [PreserveSig] int C(); [PreserveSig] int D1(); [PreserveSig] int E(); [PreserveSig] int F(); [PreserveSig] int G(); [PreserveSig] int H(); [PreserveSig] int I(); [PreserveSig] int J(); [PreserveSig] int Usual([MarshalAs(UnmanagedType.LPWStr)] string id, int role); [PreserveSig] int Show([MarshalAs(UnmanagedType.LPWStr)] string id, int on); }
    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ILoud { [PreserveSig] int A(); [PreserveSig] int B(); [PreserveSig] int C(); [PreserveSig] int D1(); [PreserveSig] int Put(float v, ref Guid by); [PreserveSig] int E(); [PreserveSig] int Get(out float v); [PreserveSig] int F(); [PreserveSig] int G(); [PreserveSig] int H(); [PreserveSig] int I(); [PreserveSig] int Mute(int on, ref Guid by); [PreserveSig] int Muted(out int on); }
    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ISounds { [PreserveSig] int A(); [PreserveSig] int B(); [PreserveSig] int All(out ISoundList l); }
    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ISoundList { [PreserveSig] int Count(out int n); [PreserveSig] int Item(int i, [MarshalAs(UnmanagedType.IUnknown)] out object s); }
    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ISound { [PreserveSig] int State(out int s); [PreserveSig] int A(); [PreserveSig] int B(); [PreserveSig] int C(); [PreserveSig] int D1(); [PreserveSig] int E(); [PreserveSig] int F(); [PreserveSig] int G(); [PreserveSig] int H(); [PreserveSig] int I(); [PreserveSig] int J(); [PreserveSig] int Pid(out uint p); }
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref Value v);
    [StructLayout(LayoutKind.Sequential)] struct Format { public ushort Tag, Channels; public uint Rate, Bytes; public ushort Block, Bits, More; }
    [StructLayout(LayoutKind.Sequential)] struct Head { public IntPtr Data; public uint Length, Recorded; public IntPtr User; public uint Flags, Loops; public IntPtr Next, Reserved; }
    [DllImport("winmm.dll")] static extern int waveOutGetNumDevs();
    [DllImport("winmm.dll")] static extern int waveOutMessage(IntPtr h, uint m, ref int a, IntPtr b);
    [DllImport("winmm.dll")] static extern int waveOutMessage(IntPtr h, uint m, IntPtr a, IntPtr b);
    [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr h, uint id, ref Format f, IntPtr cb, IntPtr inst, uint flags);
    [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr h, IntPtr head, int size);
    [DllImport("winmm.dll")] static extern int waveOutUnprepareHeader(IntPtr h, IntPtr head, int size);
    [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr h, IntPtr head, int size);
    [DllImport("winmm.dll")] static extern int waveOutReset(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveOutClose(IntPtr h);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Row { public int Size, Usage, Pid; public IntPtr Heap; public int Module, Threads, Parent, Base, Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File; }
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(int flags, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h, ref Row r);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr h, ref Row r);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    sealed class End { public string Id = "", Name = "", Of = ""; public int Form = 10; public bool Cable { get { return CABLE.IsMatch(Of); } } }
    const int PLAYS = 0, HEARS = 1; static bool on; static IntPtr way = IntPtr.Zero; static int rate; static readonly List<IntPtr> heads = new List<IntPtr>();
    static string Kept { get { return Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SwoopDive"), "call-line.txt"); } }
    static string Prop(IProps p, string g, int n) { Key k = new Key(g, n); Value v; if (p.Get(ref k, out v) != 0) return ""; try { return v.Kind == 31 && v.P != IntPtr.Zero ? Marshal.PtrToStringUni(v.P) : ""; } finally { PropVariantClear(ref v); } }
    /// What kind it is, as Windows has it from the driver: 2 a line, 4 a microphone, 5 a headset, 6 a handset, 8 and 9 digital, 10 nobody knows.
    static int FormOf(IProps p) { Key k = new Key("1da5d803-d492-4edd-8c23-e0c0ffee7f0e", 0); Value v; if (p.Get(ref k, out v) != 0) return 10; try { return v.Kind == 19 ? (int)(v.P.ToInt64() & 0xff) : 10; } finally { PropVariantClear(ref v); } }
    static End Of(IDevice d) { End e = new End(); if (d == null) return null; d.Id(out e.Id); IProps p; if (d.Props(0, out p) == 0 && p != null) { e.Name = Prop(p, "a45c254e-df1c-4efd-8020-67d146a850e0", 14); e.Of = Prop(p, "026e516e-b814-414b-83cd-856d6fef4822", 2); e.Form = FormOf(p); } return e; }
    static IDevices Sys() { return (IDevices)new Devices(); }
    static List<End> All(int flow) { List<End> all = new List<End>(); IList l; int n; if (Sys().All(flow, 1, out l) != 0 || l == null) return all; l.Count(out n); for (int i = 0; i < n; i++) { IDevice d; if (l.Item(i, out d) == 0 && d != null) all.Add(Of(d)); } return all; }
    static End Usual(int flow, int role) { IDevice d; return Sys().Usual(flow, role, out d) == 0 && d != null ? Of(d) : null; }
    static bool Make(string id, int role) { return ((IPolicy)new Policy()).Usual(id, role) == 0; }
    /// The two ends of the cable. A newer one has a second loudspeaker with 16 channels: the usual one is taken.
    static bool Find(out End plays, out End hears) {
      plays = null; hears = null; foreach (End e in All(HEARS)) if (e.Cable && hears == null) hears = e; if (hears == null) return false;
      foreach (End e in All(PLAYS)) if (e.Of == hears.Of && (plays == null || (plays.Name.IndexOf("16") >= 0 && e.Name.IndexOf("16") < 0))) plays = e; return plays != null;
    }
    static End Other(int flow) { foreach (End e in All(flow)) if (!e.Cable) return e; return null; }

    /// What the user had: written down before anything is changed, one line for each part that Windows tells apart, and the program that has changed it.
    static void Keep() {
      if (File.Exists(Kept)) return; StringBuilder b = new StringBuilder(); b.Append(Process.GetCurrentProcess().Id).Append('\n');
      foreach (int flow in new int[] { PLAYS, HEARS }) for (int role = 0; role < 3; role++) { End e = Usual(flow, role); if (e != null) b.Append(flow).Append(' ').Append(role).Append(' ').Append(e.Id).Append('\n'); }
      Directory.CreateDirectory(Path.GetDirectoryName(Kept)); File.WriteAllText(Kept, b.ToString());
    }
    static void Back() {
      string[] all; try { if (!File.Exists(Kept)) return; all = File.ReadAllLines(Kept); } catch (IOException) { return; }
      End plays, hears; bool there = Find(out plays, out hears);
      for (int i = 1; i < all.Length; i++) {
        string[] x = all[i].Split(new char[] { ' ' }, 3); if (x.Length < 3) continue; int flow = x[0] == "0" ? PLAYS : HEARS, role = x[1][0] - '0'; End now = Usual(flow, role);
        if (now != null && now.Id != x[2] && (flow == HEARS ? there && now.Id == hears.Id : moved.Contains(now.Id) || !on)) Make(x[2], role); // what the user has chosen themselves in the meantime stays
      }
      moved.Clear(); try { File.Delete(Kept); } catch (IOException) { }
    }
    static readonly List<string> moved = new List<string>();
    /// A program that was cut off in the middle of a call has left its microphone behind.
    static void Heal() { if (on) return; try { if (!File.Exists(Kept)) return; int pid; string[] l = File.ReadAllLines(Kept); if (l.Length > 0 && int.TryParse(l[0], out pid) && pid != Process.GetCurrentProcess().Id) { try { Process p = Process.GetProcessById(pid); if (!p.HasExited && p.ProcessName == Process.GetCurrentProcess().ProcessName) return; } catch (ArgumentException) { } } Back(); } catch (IOException) { } }

    static Dictionary<string, object> Open() {
      End plays, hears; if (!Find(out plays, out hears)) return D("ok", false, "there", false, "error", "VB-CABLE is not installed");
      End loud = Other(PLAYS); if (loud == null) return D("ok", false, "there", true, "error", "there is neither a loudspeaker nor headphones, so the other side could not be heard");
      if (!on) { Heal(); Keep(); }
      bool ok = true; for (int role = 0; role < 3; role++) {
        End m = Usual(HEARS, role); if (m == null || m.Id != hears.Id) ok = Make(hears.Id, role) && ok;
        End s = Usual(PLAYS, role); if (s != null && s.Cable) { moved.Add(loud.Id); Make(loud.Id, role); } // Windows likes to make a new one the usual one: then nobody hears the call, and the other side hears itself
      }
      End at = Usual(HEARS, 2); on = ok && at != null && at.Id == hears.Id; if (!on) { on = true; Back(); on = false; return D("ok", false, "there", true, "error", "Windows did not take it as the microphone"); }
      return D("ok", true, "there", true, "on", true);
    }
    static void Sweep(bool all) { int size = Marshal.SizeOf(typeof(Head)); for (int i = heads.Count - 1; i >= 0; i--) { Head h = (Head)Marshal.PtrToStructure(heads[i], typeof(Head)); if (!all && (h.Flags & 1) == 0) continue; waveOutUnprepareHeader(way, heads[i], size); Marshal.FreeHGlobal(h.Data); Marshal.FreeHGlobal(heads[i]); heads.RemoveAt(i); } }
    static void Shut() { if (way == IntPtr.Zero) return; waveOutReset(way); Sweep(true); waveOutClose(way); way = IntPtr.Zero; }
    static int Number(string id) {
      for (int i = 0; i < waveOutGetNumDevs(); i++) { int size = 0; if (waveOutMessage(new IntPtr(i), 0x812, ref size, IntPtr.Zero) != 0 || size <= 0) continue; IntPtr b = Marshal.AllocHGlobal(size + 2); try { if (waveOutMessage(new IntPtr(i), 0x811, b, new IntPtr(size)) == 0 && Marshal.PtrToStringUni(b) == id) return i; } finally { Marshal.FreeHGlobal(b); } }
      return -1;
    }
    static Dictionary<string, object> Say(string pcm, int hz) {
      if (!on) return D("ok", false, "error", "the line is not open"); long t = clock.ElapsedMilliseconds; byte[] b = Convert.FromBase64String(pcm); if (b.Length < 2) return D("ok", true, "ms", 0); if (hz < 8000 || hz > 192000) hz = 24000;
      if (way != IntPtr.Zero && rate != hz) Shut();
      if (way == IntPtr.Zero) {
        End plays, hears; if (!Find(out plays, out hears)) return D("ok", false, "error", "VB-CABLE is gone"); int n = Number(plays.Id); if (n < 0) return D("ok", false, "error", "VB-CABLE cannot be played to");
        Format f = new Format(); f.Tag = 1; f.Channels = 1; f.Rate = (uint)hz; f.Bytes = (uint)hz * 2; f.Block = 2; f.Bits = 16; int bad = waveOutOpen(out way, (uint)n, ref f, IntPtr.Zero, IntPtr.Zero, 0); if (bad != 0) { way = IntPtr.Zero; return D("ok", false, "error", "VB-CABLE did not open (" + bad + ")"); } rate = hz;
      }
      Sweep(false); int size = Marshal.SizeOf(typeof(Head)); Head h = new Head(); h.Data = Marshal.AllocHGlobal(b.Length); Marshal.Copy(b, 0, h.Data, b.Length); h.Length = (uint)b.Length; IntPtr at = Marshal.AllocHGlobal(size); Marshal.StructureToPtr(h, at, false);
      if (waveOutPrepareHeader(way, at, size) != 0) { Marshal.FreeHGlobal(h.Data); Marshal.FreeHGlobal(at); Shut(); return D("ok", false, "error", "the sound was not taken"); } heads.Add(at); if (waveOutWrite(way, at, size) != 0) { Shut(); return D("ok", false, "error", "the sound was not played"); }
      return D("ok", true, "ms", clock.ElapsedMilliseconds - t);
    }
    /// The program itself and everything it has started: a program made of web pages records in a process of its own.
    static Dictionary<int, int> Parents() { Dictionary<int, int> all = new Dictionary<int, int>(); IntPtr h = CreateToolhelp32Snapshot(2, 0); if (h == new IntPtr(-1)) return all; Row r = new Row(); r.Size = Marshal.SizeOf(typeof(Row)); if (Process32FirstW(h, ref r)) do all[r.Pid] = r.Parent; while (Process32NextW(h, ref r)); CloseHandle(h); return all; }
    static List<string> Uses(int pid) {
      List<string> uses = new List<string>(); Dictionary<int, int> up = Parents(); IList l; int n; if (Sys().All(HEARS, 1, out l) != 0 || l == null) return uses; l.Count(out n);
      for (int i = 0; i < n; i++) {
        IDevice d; if (l.Item(i, out d) != 0 || d == null) continue; Guid g = typeof(ISounds).GUID; object o; if (d.Activate(ref g, 23, IntPtr.Zero, out o) != 0 || o == null) continue; ISoundList s; int c; if (((ISounds)o).All(out s) != 0 || s == null) continue; s.Count(out c);
        for (int k = 0; k < c; k++) { object x; if (s.Item(k, out x) != 0) continue; ISound one = x as ISound; int st; uint p; if (one == null || one.State(out st) != 0 || st != 1 || one.Pid(out p) < 0) continue; int at = (int)p; for (int deep = 0; deep < 8 && at > 4; deep++) { if (at == pid) { End e = Of(d); string w = e.Cable ? NAME : e.Name; if (!uses.Contains(w)) uses.Add(w); break; } int above; if (!up.TryGetValue(at, out above) || above == at) break; at = above; } }
      }
      return uses;
    }
    static Dictionary<string, object> State(int pid) {
      Heal(); End plays, hears; bool there = Find(out plays, out hears); End m = Usual(HEARS, 2), s = Usual(PLAYS, 1);
      Dictionary<string, object> r = D("ok", true, "there", there, "on", on && there && m != null && m.Id == hears.Id, "mic", m == null ? "" : m.Cable ? NAME : m.Name, "deaf", !on && s != null && s.Cable && Other(PLAYS) != null);
      if (pid > 0) { List<string> u = Uses(pid); if (u.Count > 0) r["uses"] = u.ToArray(); } return r;
    }
    /// Asked for by the user: the loudspeaker and the microphone are their own again when Windows has made the cable the usual one.
    static Dictionary<string, object> Own() { if (on) return D("ok", false, "error", "a call is going on"); foreach (int flow in new int[] { PLAYS, HEARS }) { End o = Other(flow); if (o == null) continue; for (int role = 0; role < 3; role++) { End e = Usual(flow, role); if (e != null && e.Cable) Make(o.Id, role); } } return State(0); }
    // ---- the microphone that it hears the user with: what Windows knows about it, and what can be put right
    static ILoud Loud(IDevice d) { Guid g = typeof(ILoud).GUID; object o; return d.Activate(ref g, 23, IntPtr.Zero, out o) == 0 ? o as ILoud : null; }
    /// All of them, also those that are switched off or not plugged in (4, "not present", is what was once there: left out), never the cable for calls.
    static Dictionary<string, object> Mics() {
      List<object> all = new List<object>(); End u = Usual(HEARS, 0); IList l; int n;
      foreach (int state in new int[] { 1, 2, 8 }) {
        if (Sys().All(HEARS, state, out l) != 0 || l == null) continue; l.Count(out n);
        for (int i = 0; i < n; i++) {
          IDevice d; if (l.Item(i, out d) != 0 || d == null) continue; End e = Of(d); if (e.Cable) continue; int muted = 0; float loud = 1;
          if (state == 1) { ILoud v = Loud(d); if (v != null) { v.Muted(out muted); v.Get(out loud); } }
          all.Add(D("id", e.Id, "name", e.Name, "state", state == 1 ? "on" : state == 2 ? "off" : "unplugged", "usual", u != null && u.Id == e.Id, "form", e.Form, "muted", muted != 0, "loud", (int)Math.Round(loud * 100)));
        }
      }
      return D("ok", true, "mics", all.ToArray(), "off", Off().ToArray());
    }
    const string STORE = "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
    static string Reg(Microsoft.Win32.RegistryKey root, string at, string name) { try { using (Microsoft.Win32.RegistryKey k = root.OpenSubKey(at)) { object v = k == null ? null : k.GetValue(name); return v == null ? "" : v.ToString(); } } catch (Exception) { return ""; } }
    /// Which switches of Windows are off: "rule" (the administrator's), "all" (for everybody at this PC), "apps", "desktop".
    static List<string> Off() {
      List<string> off = new List<string>(); if (Reg(Microsoft.Win32.Registry.LocalMachine, "SOFTWARE\\Policies\\Microsoft\\Windows\\AppPrivacy", "LetAppsAccessMicrophone") == "2") off.Add("rule");
      if (Reg(Microsoft.Win32.Registry.LocalMachine, STORE, "Value") == "Deny") off.Add("all"); if (Reg(Microsoft.Win32.Registry.CurrentUser, STORE, "Value") == "Deny") off.Add("apps"); if (Reg(Microsoft.Win32.Registry.CurrentUser, STORE + "\\NonPackaged", "Value") == "Deny") off.Add("desktop"); return off;
    }
    /// One that is switched off is switched on, one that is muted or turned down is made audible. Only the one that is named.
    static Dictionary<string, object> Mend(string id) {
      IDevice d; if (Sys().One(id, out d) != 0 || d == null) return D("ok", false, "error", "this microphone is not there any more"); int state; d.State(out state); Guid by = Guid.Empty;
      if (state == 2) { ((IPolicy)new Policy()).Show(id, 1); for (int i = 0; i < 30 && state != 1; i++) { Thread.Sleep(100); d.State(out state); } }
      if (state != 1) return D("ok", false, "error", state == 8 ? "it is not plugged in" : "Windows did not switch it on");
      ILoud v = Loud(d); if (v != null) { int muted; float loud; if (v.Muted(out muted) == 0 && muted != 0) v.Mute(0, ref by); if (v.Get(out loud) == 0 && loud < 0.2f) v.Put(0.8f, ref by); v.Muted(out muted); if (muted != 0) return D("ok", false, "error", "Windows did not take the mute away"); } return D("ok", true);
    }
    /// The switches themselves, on the page of Windows: the user has asked for that with one press or one sentence. They are turned on from the top down, each is looked at again, and a page that we have opened is closed again.
    static Dictionary<string, object> Flip() {
      string[] names = new string[] { "SystemGlobal", "UserGlobal", "ClassicGlobal" }; bool was = Page() != null; Process.Start(new ProcessStartInfo("ms-settings:privacy-microphone") { UseShellExecute = true }); AutomationElement page = null; long t = clock.ElapsedMilliseconds;
      while (clock.ElapsedMilliseconds - t < 15000) { page = Page(); if (page != null && Switch(page, names[1]) != null) break; Thread.Sleep(150); } if (page == null) return D("ok", false, "error", "the settings of Windows did not open");
      List<string> done = new List<string>(), left = new List<string>(); bool master = false;
      for (int round = 0; round < 4; round++) {
        bool again = false;
        foreach (string n in names) {
          AutomationElement e = Switch(page, n); if (e == null || IsOn(e)) continue;
          // The one for the whole PC was turned on a moment ago: those below it come back by themselves, and who presses them too early switches them off.
          if (master && n != names[0]) { for (int i = 0; i < 40 && !IsOn(e); i++) { Thread.Sleep(100); e = Switch(page, n); if (e == null) break; } if (e == null || IsOn(e)) continue; }
          string name = e.Current.Name; again = true; if (Press(e)) { if (!done.Contains(name)) done.Add(name); if (n == names[0]) master = true; }
        }
        if (!again) break; master = master && round == 0;
      }
      foreach (string n in names) { AutomationElement e = Switch(page, n); if (e != null && !IsOn(e)) left.Add(e.Current.Name); }
      foreach (AutomationElement e in page.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsTogglePatternAvailableProperty, true))) { string n = ""; try { n = e.Current.Name; } catch (Exception) { } if (n.IndexOf("SwoopDive", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("WebView2", StringComparison.OrdinalIgnoreCase) >= 0) if (!IsOn(e)) { if (Press(e)) done.Add(n); else left.Add(n); } }
      if (!was && left.Count == 0) try { object w; if (page.TryGetCurrentPattern(WindowPattern.Pattern, out w)) ((WindowPattern)w).Close(); } catch (Exception) { }
      return D("ok", left.Count == 0, "done", done.ToArray(), "left", left.ToArray());
    }
    static AutomationElement Page() { foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ClassNameProperty, "ApplicationFrameWindow"))) try { if (Switch(w, "UserGlobal") != null) return w; } catch (ElementNotAvailableException) { } return null; }
    static AutomationElement Switch(AutomationElement page, string n) { return page.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "SystemSettings_CapabilityAccess_Microphone_" + n + "_ToggleSwitch")); }
    static bool IsOn(AutomationElement e) { try { object p; return e.TryGetCurrentPattern(TogglePattern.Pattern, out p) && ((TogglePattern)p).Current.ToggleState == ToggleState.On; } catch (ElementNotAvailableException) { return false; } }
    static bool Press(AutomationElement e) {
      try {
        object p; if (!e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) return false; for (int i = 0; i < 20 && !e.Current.IsEnabled; i++) Thread.Sleep(100); if (IsOn(e)) return true; // it came back while we waited
        ((TogglePattern)p).Toggle(); for (int i = 0; i < 40 && !IsOn(e); i++) Thread.Sleep(50); return IsOn(e);
      } catch (Exception) { return false; }
    }
    public static Dictionary<string, object> Do(Dictionary<string, object> r) {
      switch (Str(r, "do")) {
        case "mics": return Mics();
        case "mend": return Mend(Str(r, "mic"));
        case "flip": return Flip();
        case "state": return State((int)Num(r, "pid", 0));
        case "open": return Open();
        case "say": return Say(Str(r, "pcm"), (int)Num(r, "rate", 24000));
        case "hush": if (way != IntPtr.Zero) { waveOutReset(way); Sweep(false); } return D("ok", true);
        case "close": Close(); return D("ok", true);
        case "own": return Own();
        case "fresh": return D("ok", true, "restarted", new string[0]); // a program for calls asks Windows for the microphone at each call: none has to be started anew
        case "dress": return D("ok", true);
      }
      return D("ok", false);
    }
    public static void Close() { Shut(); if (on) Back(); on = false; }
  }

  static Inbox post;
  [DllImport("kernel32.dll")] static extern bool SetStdHandle(int n, IntPtr h);

  static void Answer(Dictionary<string, object> req) {
    Dictionary<string, object> res;
    try { if (Array.IndexOf(ACTS, Str(req, "cmd")) >= 0) { lock (acting) res = Handle(req); } else res = Handle(req); }
    catch (HelperError e) { res = D("ok", false, "code", e.Code, "error", e.Message); }
    catch (ElementNotAvailableException) { res = D("ok", false, "code", "stale", "error", "the element is gone"); }
    catch (Exception e) { res = D("ok", false, "code", "error", "error", e.Message); }
    res["id"] = Get(req, "id");
    Send(res);
  }

  static void Serve() {
    ReadMenu(); post = new Inbox();
    for (Dictionary<string, object> req; (req = post.Next()) != null; ) Answer(req);
    try { Line.Close(); } catch (Exception) { } // the user's own microphone is theirs again
    WatchStop(); lock (acting) { } // a click that a reflex has begun is brought to its end: no button stays down
    // A pointer that was cut off (see Badge) must not leave its arrow behind.
    Native.SystemParametersInfo(0x57, 0, IntPtr.Zero, 0);
  }

  static Dictionary<string, object> Handle(Dictionary<string, object> r) {
    string cmd = Str(r, "cmd"); if (watching && (cmd == "ax_tree" || cmd == "hit")) { goodUntil = 0; soon.Set(); }
    if (Array.IndexOf(HANDS, cmd) >= 0 && Dark() == "locked") throw new HelperError("locked", "the screen is locked"); // whatever was meant for a program would go to the field for the password
    leave = Equals(Get(r, "leave"), true); May(cmd, r);
    switch (cmd) {
      case "ping": return D("ok", true, "version", VERSION, "trusted", true, "platform", "win32", "layout", "uia", "pid", Process.GetCurrentProcess().Id);
      case "trusted": return D("ok", true, "trusted", true);
      case "browser": return D("ok", true, "name", Browser());
      case "caret": return CaretPlace();
      case "line": return Line.Do(r);
      case "keys": return Keys();
      case "front": return D("ok", true, "front", AppOf(FrontNow()), "secureInput", false);
      case "activate": return Activate(Str(r, "app"));
      case "open": return Open(Str(r, "app"), Yes(r, "fresh"));
      case "ax_tree": return Tree(r);
      case "ax_node": return NodeCmd(r);
      case "hit": return Hit(r);
      case "click": return Click(r);
      case "drag": return Drag(r);
      case "beside": return Beside(Yes(r, "on"));
      case "move": lock (hand) { Borrow(); MoveTo((int)Math.Round(Num(r, "x", 0)), (int)Math.Round(Num(r, "y", 0))); Native.GetCursorPos(out seen); Mark(); } return D("ok", true); // it stays there: what opens under it needs it
      case "hush": if (AskKeys()) return D("ok", true, "silent", true); lock (hand) { int[] ctrl = HoldKeys("ctrl"); Hold(ctrl, false); Thread.Sleep(20); Hold(ctrl, true); } return D("ok", true); // the key by which every screen reader falls silent
      case "scroll": return Scroll(r);
      case "shapes": return r.ContainsKey("boxes") ? Inks(r) : r.ContainsKey("cuts") ? Cuts(r) : Shapes(Is(Get(r, "all")), Is(Get(r, "marks")), Get(r, "area") as Dictionary<string, object>);
      case "react_start": return ReactStart(r);
      case "react_status": return ReactStatus();
      case "react_stop": return ReactStop();
      case "eyes": return Eyes(r);
      case "hand": return Hand(r);
      case "moving": return Movers.Tell(r);
      case "turn": return Turn(r);
      case "type": return TypeText(r);
      case "key": return Key(r);
      case "paste": return PasteText(r);
      case "activity": return Activity(r);
      case "watch_start": return WatchStart(r);
      case "watch_stop": WatchStop(); return D("ok", true);
      case "screens": return Screens();
      case "to_screen": return ToScreen(r);
      case "watch_status": return WatchStatus((int)Clamp(Num(r, "maxAge", 16), 0, 200));
      case "settle": return Settle(r);
      case "patch": return Patch(r);
      case "diary": return Diary.Tell(r);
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
    // Over a window that hangs Windows lays a picture of it, which belongs to Windows itself: what counts is the window beneath.
    if (ClassOf(h) == "Ghost") { try { IntPtr under = Native.HungWindowFromGhostWindow(h); if (under != IntPtr.Zero) h = under; } catch (Exception) { } }
    uint outer = PidOf(h), found = 0;
    if (ClassOf(h) != "ApplicationFrameWindow") return outer;
    Native.EnumChildWindows(h, delegate (IntPtr c, IntPtr l) { uint p = PidOf(c); if (p != outer && ClassOf(c) == "Windows.UI.Core.CoreWindow") { found = p; return false; } return true; }, IntPtr.Zero);
    return found != 0 ? found : outer;
  }
  static readonly Dictionary<uint, long> mute = new Dictionary<uint, long>();
  /// Does the program behind this window answer nobody? Then nothing may wait for it: UI Automation would, for as long as it hangs.
  static bool Mute(IntPtr h) {
    if (h == IntPtr.Zero) return false;
    if (Native.IsHungAppWindow(h)) return true;
    uint pid, thread = Native.GetWindowThreadProcessId(h, out pid); if (thread == 0 || thread == Native.GetCurrentThreadId()) return false;
    long until; lock (mute) if (mute.TryGetValue(thread, out until)) { if (clock.ElapsedMilliseconds < until) return true; mute.Remove(thread); }
    IntPtr res; if (Native.Nudge(h, 0, IntPtr.Zero, IntPtr.Zero, 2, 2500, out res) != IntPtr.Zero || Marshal.GetLastWin32Error() != 1460) return false; // 1460: no answer in time
    lock (mute) { if (mute.Count > 200) mute.Clear(); mute[thread] = clock.ElapsedMilliseconds + 3000; }
    return true;
  }
  static readonly Dictionary<uint, string[]> procs = new Dictionary<uint, string[]>();
  /// { the program's own name for itself, its file name }
  static string[] ProcOf(uint pid) {
    string[] a; lock (procs) if (procs.TryGetValue(pid, out a)) return a;
    string path = "";
    IntPtr p = Native.OpenProcess(0x1000, false, pid);
    if (p != IntPtr.Zero) { StringBuilder s = new StringBuilder(1024); uint n = 1024; if (Native.QueryFullProcessImageName(p, 0, s, ref n)) path = s.ToString(); Native.CloseHandle(p); }
    string file = path.Length > 0 ? Path.GetFileName(path).ToLowerInvariant() : "", name = "";
    try { if (path.Length > 0) name = (FileVersionInfo.GetVersionInfo(path).FileDescription ?? "").Trim(); } catch (Exception) { }
    if (name.Length == 0) name = Path.GetFileNameWithoutExtension(file);
    if (file == "explorer.exe") name = "File Explorer";
    a = new string[] { name, file };
    lock (procs) { if (procs.Count > 400) procs.Clear(); if (path.Length > 0) procs[pid] = a; }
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
      if (!Native.IsWindowVisible(h) || Cloaked(h) || Asks(h)) return true;
      if (TextOf(h).Length == 0) { Native.RECT r = RectOf(h); if (r.R - r.L < 300 || r.B - r.T < 200 || Native.GetWindow(h, 4) != IntPtr.Zero) return true; } // a welcome page can be without a title
      int ex = Native.GetWindowLong(h, -20);
      if ((ex & 0x80) != 0 || (ex & 0x08000000) != 0) return true; // tool windows, windows that never come to the front
      string c = ClassOf(h); if (c == "Progman" || c == "WorkerW") return true;
      l.Add(h); return true;
    }, IntPtr.Zero);
    return l;
  }
  // ---------------------------------------------------------------- questions of the system
  // Windows itself asks the person for a permission or a password, in a window that belongs to a program of its own. That answer is theirs, whatever the job says and whatever the AI
  // writes: nothing is clicked in such a window, no key goes to it, and it never counts as the app in front. `May` refuses a whole command before anything of it is done; `Mouse` and
  // `Press`, by which everything goes that is sent, are the last gate. A program is known by its file, never by the title of a window. On a screen of its own, as Windows shows the
  // question for an administrator's rights by default, nothing can be seen or pressed anyway (`Dark`).
  // Not known here, because their program does a lot more or could not be found out: the question whether an app may use the camera, the microphone or the place, that of the firewall,
  // and the warning about a program from the internet (SmartScreen).
  static readonly string[] ASKERS = { "consent.exe", "credentialuibroker.exe" };
  const string ASKS = "Windows asks the person something there, and that answer is theirs";
  static readonly string standIn = (Environment.GetEnvironmentVariable("SWOOPDIVE_TEST_ASKER") ?? "").ToLowerInvariant(); // only for the tests: the file name of a program that plays such a question; the app never hands it on
  static readonly string systemFolder = Environment.GetFolderPath(Environment.SpecialFolder.Windows).TrimEnd('\\') + "\\";
  static readonly Dictionary<uint, long> judged = new Dictionary<uint, long>(); // for a second only: Windows gives the number of a program that has ended to the next one
  static volatile bool leave; // the user answers these themselves (a setting, with every request); false, the default and the owner's decision: such a window is a window like any other
  static bool AsksPid(uint pid) {
    if (!leave || pid == 0) return false; long now = clock.ElapsedMilliseconds, v; lock (judged) if (judged.TryGetValue(pid, out v) && now < Math.Abs(v)) return v > 0;
    string path = "", file = ""; IntPtr p = Native.OpenProcess(0x1000, false, pid);
    if (p != IntPtr.Zero) { StringBuilder b = new StringBuilder(1024); uint n = 1024; if (Native.QueryFullProcessImageName(p, 0, b, ref n)) path = b.ToString(); Native.CloseHandle(p); }
    if (path.Length > 0) file = Path.GetFileName(path).ToLowerInvariant();
    else try { using (Process q = Process.GetProcessById((int)pid)) file = q.ProcessName.ToLowerInvariant() + ".exe"; } catch (Exception) { } // one with higher rights does not say where it lies, but its name can be had
    bool yes = (Array.IndexOf(ASKERS, file) >= 0 && (path.Length == 0 || path.StartsWith(systemFolder, StringComparison.OrdinalIgnoreCase))) || (standIn.Length > 0 && file == standIn);
    lock (judged) { if (judged.Count > 400) judged.Clear(); judged[pid] = yes ? now + 1000 : -(now + 1000); }
    return yes;
  }
  static bool Asks(IntPtr h) { return h != IntPtr.Zero && AsksPid(PidOf(h)); }
  static bool AskAt(int x, int y) { IntPtr h = RootAt(x, y); return h != IntPtr.Zero && (Asks(h) || Asks(Native.GetAncestor(h, 2))); }
  static bool AskKeys() { return Asks(Native.GetForegroundWindow()); }
  /// The app in front; when a question lies there, the one below it.
  static IntPtr FrontNow() { IntPtr f = Native.GetForegroundWindow(); if (!Asks(f)) return f; foreach (IntPtr h in AppWindows()) if (!Native.IsIconic(h)) return h; return IntPtr.Zero; }
  /// The question that is open, by the number of its window; null when there is none, or none of it can be seen.
  static object AskOpen() {
    IntPtr found = IntPtr.Zero;
    Native.EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!Native.IsWindowVisible(h) || Native.IsIconic(h) || Cloaked(h) || !Asks(h)) return true; Native.RECT w = RectOf(h); if (w.R - w.L < 40 || w.B - w.T < 30) return true;
      int mx = (w.L + w.R) / 2, my = (w.T + w.B) / 2; int[][] at = { new int[] { mx, my }, new int[] { w.L + 12, w.T + 12 }, new int[] { w.R - 12, w.T + 12 }, new int[] { w.L + 12, w.B - 12 }, new int[] { w.R - 12, w.B - 12 } };
      foreach (int[] q in at) if (AskAt(q[0], q[1])) { found = h; return false; } return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) return null; return D("id", found.ToInt64(), "keys", AskKeys());
  }
  /// Before a command: nothing of it is done when it would end in a question.
  static void May(string cmd, Dictionary<string, object> r) {
    bool no = false; double pid = Num(r, "pid", 0); int x = (int)Math.Round(Num(r, "x", 0)), y = (int)Math.Round(Num(r, "y", 0));
    if (pid > 0 && Array.IndexOf(new string[] { "click", "scroll", "type", "key" }, cmd) >= 0) no = AsksPid((uint)pid);
    else if (cmd == "click" || ((cmd == "scroll" || cmd == "react_start") && r.ContainsKey("x"))) no = AskAt(x, y);
    else if (cmd == "drag") {
      no = AskAt(x, y) || AskAt((int)Math.Round(Num(r, "x2", 0)), (int)Math.Round(Num(r, "y2", 0))); object[] through = Get(r, "through") as object[];
      if (!no && through != null) foreach (object o in through) { object[] q = o as object[]; if (q != null && q.Length >= 2 && AskAt((int)Num(q[0], 0), (int)Num(q[1], 0))) { no = true; break; } }
    }
    if (!no && (cmd == "type" || cmd == "key" || cmd == "paste" || (cmd == "react_start" && Str(r, "combo").Length > 0))) no = pid <= 0 && AskKeys();
    if (no) throw new HelperError("system_asks", ASKS);
  }
  static readonly Dictionary<string, IntPtr> opened = new Dictionary<string, IntPtr>(); // names that `open` was asked for -> the window that came
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  /// A title without the characters nobody sees: Edge has one in its own name.
  static string PlainTitle(string t) { StringBuilder s = new StringBuilder(t.Length); foreach (char c in t) if (char.GetUnicodeCategory(c) != System.Globalization.UnicodeCategory.Format) s.Append(c); return s.ToString(); }
  /// The program runs and has its window, but it is not to be seen yet: it is just starting, or Windows hides it for a moment. A second start would bring a second window.
  static bool Coming(string low) {
    string file = Path.GetFileNameWithoutExtension(Program(low) ?? "").ToLowerInvariant(); bool yes = false;
    Native.EnumWindows(delegate (IntPtr h, IntPtr x) {
      if (Native.IsWindowVisible(h) && !Cloaked(h) && TextOf(h).Length > 0) return true;
      Native.RECT r = RectOf(h); if (r.R - r.L < 300 || r.B - r.T < 200 || Native.GetWindow(h, 4) != IntPtr.Zero || (Native.GetWindowLong(h, -20) & 0x80) != 0) return true;
      string[] a = ProcOf(RealPid(h)); string own = Path.GetFileNameWithoutExtension(a[1]);
      if (own.Length > 0 && (own == file || own == low || a[0].ToLowerInvariant() == low)) { yes = true; return false; }
      return true;
    }, IntPtr.Zero);
    return yes;
  }
  static IntPtr WindowOf(string name) {
    string q = name.Trim(); if (q.Length == 0) return FrontNow();
    string low = q.ToLowerInvariant();
    IntPtr mine; if (opened.TryGetValue(low, out mine)) { if (IsWindow(mine) && !Cloaked(mine)) return mine; opened.Remove(low); }
    if (low.EndsWith(".exe")) low = low.Substring(0, low.Length - 4);
    List<IntPtr> all = AppWindows(); int pid;
    if (int.TryParse(q, out pid)) { foreach (IntPtr h in all) if (RealPid(h) == pid) return h; }
    for (int pass = 0; pass < 6; pass++) foreach (IntPtr h in all) {
      string[] a = ProcOf(RealPid(h)); string file = Path.GetFileNameWithoutExtension(a[1]), n = a[0].ToLowerInvariant(), t = PlainTitle(TextOf(h)).ToLowerInvariant();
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
  /// The open Start menu, the search and the panels at the edge lie over every window and keep the keyboard, until Escape closes them.
  static void CloseMenus() {
    for (int k = 0; k < 3; k++) {
      IntPtr f = Native.GetForegroundWindow(); if (f == IntPtr.Zero) return; string name = ProcOf(PidOf(f))[1].ToLowerInvariant();
      if (name.IndexOf("searchhost") < 0 && name.IndexOf("startmenuexperiencehost") < 0 && name.IndexOf("shellexperiencehost") < 0 && name.IndexOf("searchapp") < 0 && name.IndexOf("shellhost") < 0) return;
      Press(KeyInput(0x1B, false), KeyInput(0x1B, true)); Mark(); for (int i = 0; i < 40 && Native.GetForegroundWindow() == f; i++) Thread.Sleep(10);
    }
  }
  static bool Raise(IntPtr h) {
    if (AskKeys()) return false; // the question keeps its place until the person has answered it
    if (!Front(h)) try { CloseMenus(); } catch (HelperError) { }
    bool silent = Mute(h); if (Native.IsIconic(h)) { if (silent) Native.ShowWindowAsync(h, 9); else Native.ShowWindow(h, 9); }
    for (int k = 0; k < (silent ? 2 : 4) && !Front(h); k++) {
      if (k == 0) Native.SetForegroundWindow(h);
      else if (k == 1) { Mouse(0, 0, 0, 0); Native.SetForegroundWindow(h); } // Windows lets the process that made the last input do this
      else {
        uint other = 0, mine = Native.GetCurrentThreadId(), p; IntPtr f = Native.GetForegroundWindow();
        if (f != IntPtr.Zero) other = Native.GetWindowThreadProcessId(f, out p);
        if (Mute(f)) other = 0; // tied to a program that hangs, this one would hang with it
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
    if (app.Trim().ToLowerInvariant() == "notes") { // Windows has no app of that name: its own is Notepad, unless one called Notes is installed
      int exact; StartMenu("notes"); InMenu("notes", out exact); if (exact != 0) { Dictionary<string, object> d = OpenApp("Notepad", fresh); d["as"] = "Notepad"; return d; }
    }
    return OpenApp(app, fresh);
  }
  static Dictionary<string, object> OpenApp(string app, bool fresh) {
    string q = app.Trim(), low = q.ToLowerInvariant();
    if (q.Length == 0 || q.Length > 120 || q.IndexOfAny(new char[] { '/', '\\', ':', '"', '<', '>', '|', '~', '\n', '\r' }) >= 0) throw new HelperError("bad_target", "apps are opened by name only");
    if (!fresh) {
      long came = clock.ElapsedMilliseconds; IntPtr h = WindowOf(q);
      if (h == IntPtr.Zero && Coming(low)) while (h == IntPtr.Zero && clock.ElapsedMilliseconds - came < 1500) { Thread.Sleep(25); h = WindowOf(q); }
      if (h != IntPtr.Zero) { bool was = Front(h) && !Native.IsIconic(h), ok = Raise(h); return D("ok", true, "via", "running", "front", ok, "was", was, "app", AppOf(h), "waited", (int)(clock.ElapsedMilliseconds - came)); }
    }
    long began = clock.ElapsedMilliseconds; HashSet<IntPtr> before = new HashSet<IntPtr>(AppWindows());
    string via;
    if (fresh && Array.IndexOf(SHELLS, low) >= 0) {
      // A console window of SwoopDive's own, never a tab in the user's terminal. Through the shell: it must not inherit this
      // process's pipes, a console host that finds pipes serves those instead of a window.
      ProcessStartInfo s = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "conhost.exe"), low == "cmd" || low == "command prompt" ? "cmd.exe" : "powershell.exe -NoLogo");
      s.UseShellExecute = true; s.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
      Process.Start(s); via = "console";
    } else {
      string id = StartMenu(low), exe = id == null ? Program(low) : null;
      if (id == null && exe == null) throw new HelperError("not_found", "no app named \"" + q + "\" in the Start menu");
      if (id != null) StartApp(id); else Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true });
      via = id != null ? "start-menu" : "program";
    }
    // The window that is new now is the app's, whatever the program calls itself.
    long asked = clock.ElapsedMilliseconds; // a browser's very first start takes ten seconds and more
    string program = low.IndexOf("edge") >= 0 ? "msedge" : low.IndexOf("chrome") >= 0 ? "chrome" : low.IndexOf("brave") >= 0 ? "brave" : low.IndexOf("firefox") >= 0 ? "firefox" : null; bool again = false;
    for (int k = 0; clock.ElapsedMilliseconds - asked < (again ? 22000 : 15000); k++) {
      Thread.Sleep(15); if (post != null && post.Calls) break; // the job was stopped: nobody waits for this app any more
      // Once in a while Windows starts a browser and nothing comes of it, not even a process: then it is asked a second time.
      if (!again && !fresh && program != null && clock.ElapsedMilliseconds - asked > 5000) { again = true; if (Process.GetProcessesByName(program).Length == 0) { string id2 = StartMenu(low), exe2 = id2 == null ? Program(low) : null; if (id2 != null) StartApp(id2); else if (exe2 != null) Process.Start(new ProcessStartInfo(exe2) { UseShellExecute = true }); via += ", twice"; } }
      foreach (IntPtr h in AppWindows()) if (!before.Contains(h)) {
        Native.RECT r = RectOf(h); if (r.R - r.L < 60 || r.B - r.T < 40) continue;
        opened[low] = h; bool ok = Raise(h);
        return D("ok", true, "via", via, "front", ok, "app", AppOf(h), "askedMs", (int)(asked - began), "windowMs", (int)(clock.ElapsedMilliseconds - asked));
      }
      if (clock.ElapsedMilliseconds - asked > 1000 && !fresh) { IntPtr h = WindowOf(q); if (h != IntPtr.Zero) { bool ok = Raise(h); return D("ok", true, "via", via, "front", ok, "app", AppOf(h)); } } // it reused a window
    }
    return D("ok", true, "via", via, "front", false, "app", null);
  }
  /// Starts it as a click in the Start menu does; through the Explorer only where Windows does not take the address itself.
  static void StartApp(string id) {
    try { Process.Start(new ProcessStartInfo("shell:AppsFolder\\" + id) { UseShellExecute = true, ErrorDialog = false }); }
    catch (Exception) { menuAt = -30001; Process.Start(new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + id + "\"") { UseShellExecute = true }); }
  }
  /// What the Start menu holds, read once when the helper starts: reading it takes a quarter of a second, and every open waited for it.
  static volatile List<string[]> menu; static Thread menuReader; static long menuAt;
  static void ReadMenu() {
    Thread t = new Thread(delegate () {
      List<string[]> items = new List<string[]>();
      try {
        Type st = Type.GetTypeFromProgID("Shell.Application"); object sh = Activator.CreateInstance(st);
        object folder = st.InvokeMember("NameSpace", BindingFlags.InvokeMethod, null, sh, new object[] { "shell:AppsFolder" });
        object list = folder.GetType().InvokeMember("Items", BindingFlags.InvokeMethod, null, folder, null);
        foreach (object i in (IEnumerable)list) items.Add(new string[] { (string)i.GetType().InvokeMember("Name", BindingFlags.GetProperty, null, i, null), (string)i.GetType().InvokeMember("Path", BindingFlags.GetProperty, null, i, null) });
      } catch (Exception) { }
      if (items.Count > 0) { menu = items; menuAt = clock.ElapsedMilliseconds; }
    });
    t.SetApartmentState(ApartmentState.STA); t.IsBackground = true; menuReader = t; t.Start();
  }
  /// The id of the app with this name; an app installed since the menu was read is found too.
  static string StartMenu(string low) {
    if (menuReader == null) ReadMenu(); menuReader.Join(6000);
    int rank; string id = InMenu(low, out rank); long age = clock.ElapsedMilliseconds - menuAt;
    if (menu == null || rank > 0 && age > 30000) { ReadMenu(); menuReader.Join(6000); id = InMenu(low, out rank); }
    return id;
  }
  static readonly System.Text.RegularExpressions.Regex PAPER = new System.Text.RegularExpressions.Regex("\\.(txt|md|rtf|pdf|html?|url|chm|hlp|docx?|log|ini|xml|xps)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
  static string InMenu(string low, out int rank) {
    List<string[]> items = menu ?? new List<string[]>();
    string best = null; int len = 0; rank = 99;
    foreach (string[] i in items.ToArray()) {
      string n = (i[0] ?? "").ToLowerInvariant(), id = i[1] ?? "";
      if (id.Length == 0 || id.IndexOf('"') >= 0 || id.StartsWith("http", StringComparison.OrdinalIgnoreCase)) continue;
      if (n != low && PAPER.IsMatch(id)) continue; // "Release Notes" beside a program is a text, no app
      int k = n == low ? 0 : n == "microsoft " + low || n == "windows " + low || n == "google " + low ? 1 : n.StartsWith(low + " ") ? 2 : n.EndsWith(" " + low) ? 3 : 99;
      if (k < rank || (k == rank && k < 99 && n.Length < len)) { rank = k; best = id; len = n.Length; }
    }
    return best;
  }
  /// The person's default browser by its program name ("msedge"): what opens a web address. Edge when Windows does not say.
  static string Browser() {
    try {
      string id = Microsoft.Win32.Registry.GetValue("HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice", "ProgId", null) as string;
      string cmd = string.IsNullOrEmpty(id) ? null : Microsoft.Win32.Registry.GetValue("HKEY_CLASSES_ROOT\\" + id + "\\shell\\open\\command", null, null) as string;
      if (!string.IsNullOrEmpty(cmd)) {
        int end = cmd.IndexOf(".exe", StringComparison.OrdinalIgnoreCase); string p = end < 0 ? "" : cmd.Substring(0, end + 4).Trim('"', ' '); string n = p.Length == 0 ? "" : Path.GetFileNameWithoutExtension(p);
        if (n.Length > 0 && Program(n.ToLowerInvariant()) != null) return n;
      }
    } catch (Exception) { }
    return "msedge";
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
      AutomationElement.AutomationIdProperty, AutomationElement.IsPasswordProperty, AutomationElement.FrameworkIdProperty, AutomationElement.IsEnabledProperty, AutomationElement.IsOffscreenProperty, AutomationElement.RuntimeIdProperty, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, RangeValuePattern.ValueProperty, RangeValuePattern.MinimumProperty, RangeValuePattern.MaximumProperty }) c.Add(p);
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
      s = Cached(e, AutomationElement.NameProperty) as string; if (!string.IsNullOrEmpty(s)) n["title"] = Clip(s, RoleOf(e) == "Text" ? 600 : 120); // what a page says is told whole
      s = Cached(e, AutomationElement.HelpTextProperty) as string; if (!string.IsNullOrEmpty(s)) n["desc"] = Clip(s, 120);
    }
    s = Cached(e, AutomationElement.AutomationIdProperty) as string; if (!string.IsNullOrEmpty(s)) n["ident"] = Clip(s, 120);
    if (Is(Cached(e, AutomationElement.IsPasswordProperty))) {
      n["subrole"] = "AXSecureTextField";
      // Only whether something stands in it: neither the text nor its length leaves here.
      if (!string.IsNullOrEmpty(Cached(e, ValuePattern.ValueProperty) as string)) n["filled"] = true;
    }
    else if (seen) {
      s = Cached(e, ValuePattern.ValueProperty) as string;
      if (string.IsNullOrEmpty(s)) { object t = Cached(e, TogglePattern.ToggleStateProperty); if (t != null && Is(Cached(e, AutomationElement.IsTogglePatternAvailableProperty))) s = t.ToString() == "On" ? "1" : t.ToString() == "Off" ? "0" : "mixed"; }
      if (string.IsNullOrEmpty(s)) { object t = Cached(e, RangeValuePattern.ValueProperty); if (t is double && RoleOf(e) != "ScrollBar" && ((double)t) != 0) s = ((double)t).ToString(System.Globalization.CultureInfo.InvariantCulture); }
      if (!string.IsNullOrEmpty(s)) n["value"] = RoleOf(e) == "Edit" || RoleOf(e) == "Document" ? Written(s) : Clip(s, 120);
      // How far a slider goes: without it nobody knows where on it a value lies.
      if (RoleOf(e) == "Slider" || RoleOf(e) == "Spinner") {
        object lo = Cached(e, RangeValuePattern.MinimumProperty), hi = Cached(e, RangeValuePattern.MaximumProperty);
        if (lo is double && hi is double && !double.IsNaN((double)lo) && !double.IsNaN((double)hi) && !double.IsInfinity((double)lo) && !double.IsInfinity((double)hi) && (double)hi > (double)lo) { n["min"] = lo; n["max"] = hi; if (string.IsNullOrEmpty(s)) n["value"] = "0"; }
      }
    }
    // Where a page comes from, by the browser's own word: a saved password is typed only there. Never the rest of its address.
    if (RoleOf(e) == "Document") {
      string f = Cached(e, AutomationElement.FrameworkIdProperty) as string; Uri u;
      if ((f == "Chrome" || f == "Gecko") && Uri.TryCreate(Cached(e, ValuePattern.ValueProperty) as string, UriKind.Absolute, out u) && !string.IsNullOrEmpty(u.Host)) n["url"] = u.Scheme + "://" + u.Authority;
    }
    object en = Cached(e, AutomationElement.IsEnabledProperty); if (en is bool && !(bool)en) n["enabled"] = false;
    if (focus != null && Same(Cached(e, AutomationElement.RuntimeIdProperty) as int[], focus)) n["focused"] = true;
    if (seen) { List<string> a = new List<string>(); foreach (object[] p in PATTERNS) if (Is(Cached(e, (AutomationProperty)p[0])) && !a.Contains((string)p[1])) a.Add((string)p[1]); if (a.Count > 0) n["actions"] = a; }
    return n;
  }
  static bool Same(int[] a, int[] b) { if (a == null || b == null || a.Length != b.Length) return false; for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false; return true; }
  static bool Secure(Dictionary<string, object> n) { return (Get(n, "subrole") as string) == "AXSecureTextField"; }

  /// How many elements a window had when it was last read, element by element. A small one is asked for whole the next time:
  /// one question instead of hundreds. A large one never is, since such a question cannot be broken off.
  static readonly Dictionary<IntPtr, int> sizes = new Dictionary<IntPtr, int>();
  /// An open menu or list is a window of its own over the one it belongs to, without a title bar.
  static bool Hangs(IntPtr h, IntPtr front) {
    if (h == front || h == IntPtr.Zero) return false; string c = ClassOf(h); if (c == "#32768" || c == "ComboLBox") return true;
    if (c.StartsWith("tooltips_class") || (Native.GetWindowLong(h, -16) & 0xC00000) == 0xC00000) return false;
    IntPtr o = h; for (int i = 0; i < 6 && (o = Native.GetWindow(o, 4)) != IntPtr.Zero; i++) if (o == front) return true; // 4: the window it belongs to
    return false;
  }
  static Dictionary<string, object> Tree(Dictionary<string, object> r) { Names.Reads(true); try { return TreeNow(r); } finally { Names.Reads(false); } }
  static Dictionary<string, object> TreeNow(Dictionary<string, object> r) {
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
    AutomationElement fe = null; int[] fid = null; Dictionary<string, object> focus = null; CacheRequest one = Ask(TreeScope.Element), kids = Ask(TreeScope.Element | TreeScope.Children), all = null;
    HashSet<IntPtr> silent = new HashSet<IntPtr>(); foreach (IntPtr h in wins) if (Mute(h)) silent.Add(h);
    if (!Mute(fg)) try { fe = AutomationElement.FocusedElement; if (fe != null) { fe = fe.GetUpdatedCache(one); fid = Cached(fe, AutomationElement.RuntimeIdProperty) as int[]; } } catch (Exception) { fe = null; }
    List<AutomationElement> els = new List<AutomationElement>(); List<int> parents = new List<int>(), depths = new List<int>();
    List<bool> whole = new List<bool>(); List<int> roots = new List<int>(); bool plain = Yes(r, "plain"); if (sizes.Count > 200) sizes.Clear();
    List<IntPtr> there = new List<IntPtr>(); // a window that closed in between is left out, so the lists stay in step
    foreach (IntPtr h in wins) { try { els.Add(silent.Contains(h) ? null : AutomationElement.FromHandle(h)); parents.Add(-1); depths.Add(0); whole.Add(false); roots.Add(els.Count - 1); there.Add(h); } catch (Exception) { } }
    if (there.Count > 0) wins = there;
    int[] count = new int[els.Count];
    List<object> nodes = new List<object>(), secure = new List<object>();
    int head = 0; bool timedOut = false, truncated = false, inTree = false; string focusedWindow = TextOf(wins[0]);
    for (; head < els.Count; head++) {
      if (clock.ElapsedMilliseconds > deadline) { timedOut = true; if (!whole[head] && !(parents[head] < 0 && Hangs(wins[head], fg))) continue; } // an open menu is always read to its end: it is small, and it is what matters now
      if (head >= maxNodes) { truncated = true; break; }
      if (els[head] == null) { // a window of a program that hangs: its name and its place, from Windows
        Native.RECT w = RectOf(wins[head]); nodes.Add(D("i", head, "p", -1, "d", 0, "role", "Window", "title", Clip(TextOf(wins[head]), 120), "x", w.L, "y", w.T, "w", w.R - w.L, "h", w.B - w.T)); if (head == 0) deadline = clock.ElapsedMilliseconds + budget; continue;
      }
      try {
        AutomationElement e = els[head]; int known;
        if (parents[head] < 0 && !plain && (sizes.TryGetValue(wins[head], out known) ? known <= 400 : head > 0 && Hangs(wins[head], fg))) { if (all == null) all = Ask(TreeScope.Subtree); e = e.GetUpdatedCache(all); whole[head] = true; }
        else if (!whole[head]) e = e.GetUpdatedCache(kids);
        els[head] = e; count[roots[head]]++;
        Dictionary<string, object> n = Node(e, head, parents[head], depths[head], fid);
        if (parents[head] < 0) {
          n["role"] = "Window"; int k = 0; foreach (IntPtr h in wins) if (k++ == head) { if (Hangs(h, fg)) n["popup"] = true; Native.RECT w = RectOf(h); n["x"] = w.L; n["y"] = w.T; n["w"] = w.R - w.L; n["h"] = w.B - w.T; }
        }
        if (n.ContainsKey("focused")) inTree = true;
        if (Secure(n) && n.ContainsKey("x")) secure.Add(D("x", n["x"], "y", n["y"], "w", n["w"], "h", n["h"]));
        nodes.Add(n);
        AutomationElementCollection ch = e.CachedChildren; int m = 0;
        if (ch != null) foreach (AutomationElement c in ch) { if (m++ >= 2000) break; els.Add(c); parents.Add(head); depths.Add(depths[head] + 1); whole.Add(whole[head]); roots.Add(roots[head]); }
      } catch (Exception) { }
      // The budget is for reading: an app's very first answer can take seconds on a slow PC, and must not leave the list empty.
      if (head == 0) deadline = clock.ElapsedMilliseconds + budget;
    }
    if (!timedOut && !truncated) for (int k = 0; k < count.Length && k < wins.Count; k++) if (count[k] > 0) sizes[wins[k]] = count[k];
    Names.Read(els, t0);
    Dictionary<string, object> res = D("ok", true, "snap", Keep(els), "nodes", nodes, "inspected", head, "timedOut", timedOut, "truncated", truncated, "elapsedMs", (int)(clock.ElapsedMilliseconds - t0),
      "app", app, "secureFrames", secure, "focusKnown", fe != null, "focusedWindow", focusedWindow);
    if (silent.Contains(wins[0])) res["silent"] = true;
    if (fe != null) {
      focus = Node(fe, -1, -1, 0, null); focus["inTree"] = inTree; focus["secure"] = Secure(focus); foreach (string k in new string[] { "i", "p", "d", "actions", "value" }) focus.Remove(k);
      if (!focus.ContainsKey("subrole")) focus["subrole"] = "";
      res["focus"] = focus;
    }
    return res;
  }
  static readonly System.Text.RegularExpressions.Regex ISLAND = new System.Text.RegularExpressions.Regex("SiteBridge|ContentBridge|InputSite|WindowedPopup|PopupHost"), HOLLOW = new System.Text.RegularExpressions.Regex("^(Pane|Group|Custom|Image|Text|Separator)$"),
    WHOLE = new System.Text.RegularExpressions.Regex("^(Button|SplitButton|Edit|CheckBox|RadioButton|ComboBox|Hyperlink|ListItem|MenuItem|TabItem|TreeItem|DataItem)$");
  /// What lies at a point. In the newer apps of Windows 11 (File Explorer's bars among them) a part of the window is an island of its own, and Windows names
  /// only the empty frame around it ("PopupHost" for an open menu): so it is looked for inside, from the topmost child down.
  static AutomationElement At(int x, int y) {
    AutomationElement entry = Listed(x, y); if (entry != null) return entry;
    AutomationElement e = AutomationElement.FromPoint(new System.Windows.Point(x, y)); if (e == null) return null; e = e.GetUpdatedCache(Ask(TreeScope.Element));
    // Chrome, Edge and every app built on them (SwoopDive's own too) end at an empty frame as well, once their window was put away and came back.
    try { string role = RoleOf(e), kind = e.Current.ClassName ?? "", name = e.Current.Name ?? ""; if ((role != "Pane" && role != "Window") || !(ISLAND.IsMatch(kind) || ISLAND.IsMatch(name) || (role == "Pane" && name.Length == 0 && Chromium(x, y)))) return e; int asks = 60; AutomationElement d = Inside(e, x, y, ref asks); if (d != null) return d; } catch (Exception) { return e; }
    // The frame that a point gives may know nothing of what is in it; the same window, asked for by its handle, does: that is how the menu was read.
    try { Native.POINT p; p.X = x; p.Y = y; IntPtr h = Native.WindowFromPoint(p), root = h == IntPtr.Zero ? h : Native.GetAncestor(h, 2);
      foreach (IntPtr w in new IntPtr[] { h, root }) { if (w == IntPtr.Zero) continue; int asks = 90; AutomationElement d = Inside(AutomationElement.FromHandle(w), x, y, ref asks); if (d != null) return d; if (h == root) break; }
    } catch (Exception) { }
    return e;
  }
  /// The open list of a field in a page (a quantity, a country) is a window of its own in Chrome and Edge, but a point in it names what the page has
  /// underneath, a button perhaps. The keyboard is in the list then: the entry is the one of its neighbours whose line the point is in.
  static AutomationElement Listed(int x, int y) {
    try {
      Native.POINT p; p.X = x; p.Y = y; IntPtr h = Native.WindowFromPoint(p), root = h == IntPtr.Zero ? h : Native.GetAncestor(h, 2); if (root == IntPtr.Zero) return null;
      IntPtr owner = Native.GetWindow(root, 4); // 4: the window it belongs to; 0x08000000: it never takes the keyboard, as a list or a hint
      if (owner == IntPtr.Zero || !ClassOf(root).StartsWith("Chrome_WidgetWin", StringComparison.Ordinal) || (Native.GetWindowLong(root, -20) & 0x08000000) == 0 || !Hangs(root, owner)) return null;
      AutomationElement up = AutomationElement.FocusedElement; if (up == null || RoleOf(up.GetUpdatedCache(Ask(TreeScope.Element))) != "ListItem") return null;
      Native.RECT w = RectOf(root); Condition items = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem);
      for (int i = 0; i < 3; i++) { // an entry may stand in a group of the list
        up = TreeWalker.ControlViewWalker.GetParent(up); if (up == null) return null; AutomationElementCollection all; using (Ask(TreeScope.Element).Activate()) all = up.FindAll(TreeScope.Descendants, items);
        foreach (AutomationElement e in all) {
          object v = Cached(e, AutomationElement.BoundingRectangleProperty); if (!(v is System.Windows.Rect)) continue; System.Windows.Rect b = (System.Windows.Rect)v;
          if (!b.IsEmpty && b.Height > 0 && y >= b.Top && y < b.Bottom && b.Left >= w.L - 2 && b.Right <= w.R + 2) return e;
        }
        if (RoleOf(up.GetUpdatedCache(Ask(TreeScope.Element))) == "ComboBox") return null;
      }
    } catch (Exception) { }
    return null;
  }
  static bool Chromium(int x, int y) { Native.POINT p; p.X = x; p.Y = y; return ClassOf(Native.WindowFromPoint(p)).StartsWith("Chrome_WidgetWin", StringComparison.Ordinal); }
  static AutomationElement Inside(AutomationElement e, int x, int y, ref int asks) {
    if (asks-- <= 0) return null; AutomationElementCollection ch = e.GetUpdatedCache(Ask(TreeScope.Element | TreeScope.Children)).CachedChildren; if (ch == null) return null;
    for (int i = ch.Count - 1; i >= 0; i--) {
      AutomationElement c = ch[i]; object v = Cached(c, AutomationElement.BoundingRectangleProperty); string role = RoleOf(c); if (!HOLLOW.IsMatch(role) && role != "Window" && Is(Cached(c, AutomationElement.IsOffscreenProperty))) continue; // the frames themselves may say they are not on the screen
      System.Windows.Rect b = v is System.Windows.Rect ? (System.Windows.Rect)v : System.Windows.Rect.Empty; bool none = b.IsEmpty || b.Width <= 0 || b.Height <= 0; if (!none && !b.Contains(x, y)) continue;
      AutomationElement d = Inside(c, x, y, ref asks);
      if (d != null) return WHOLE.IsMatch(role) && HOLLOW.IsMatch(RoleOf(d)) ? c : d; // the words on a button are the button
      if (!none && (!HOLLOW.IsMatch(role) || !string.IsNullOrEmpty(Cached(c, AutomationElement.NameProperty) as string))) return c;
    }
    return null;
  }
  static Dictionary<string, object> Hit(Dictionary<string, object> r) {
    Native.POINT p; p.X = (int)Num(r, "x", 0); p.Y = (int)Num(r, "y", 0);
    if (AskAt(p.X, p.Y)) { Dictionary<string, object> below = AppOf(FrontNow()); return D("ok", true, "hit", false, "asks", true, "app", below, "pid", below["pid"]); } // whose window it is, and nothing of what stands in it
    IntPtr h = Native.WindowFromPoint(p), root = h == IntPtr.Zero ? h : Native.GetAncestor(h, 2);
    AutomationElement e = null;
    if (!Mute(root)) try { e = At(p.X, p.Y); } catch (Exception) { e = null; }
    Dictionary<string, object> app = AppOf(root != IntPtr.Zero ? root : FrontNow());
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
    AutomationElement e; if (els[i] == null) throw new HelperError("busy", "the program does not answer");
    try { e = els[i].GetUpdatedCache(Ask(TreeScope.Element)); } catch (Exception) { throw new HelperError("stale", "element " + i + " of " + snap + " is gone"); }
    Dictionary<string, object> n = Node(e, i, -1, 0, null), res = D("ok", true, "snap", snap, "index", i, "node", n);
    string action = Str(r, "action"); object p; bool theirs = false; try { theirs = AsksPid((uint)e.Current.ProcessId); } catch (Exception) { } if (theirs && action != "refresh" && action != "text") throw new HelperError("system_asks", ASKS);
    switch (action) {
      case "refresh": return res;
      case "show": // scrolled out of view: its app brings it there. Nothing is pressed.
        if (!e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out p)) throw new HelperError("no_action", "the element cannot be scrolled to");
        ((ScrollItemPattern)p).ScrollIntoView(); Thread.Sleep(60);
        res["node"] = Node(els[i].GetUpdatedCache(Ask(TreeScope.Element)), i, -1, 0, null); return res;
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
    if ((flags & (0x02u | 0x08u | 0x20u | 0x0800u | 0x1000u)) != 0) { Native.POINT q; if (Native.GetCursorPos(out q) && AskAt(q.X, q.Y)) throw new HelperError("system_asks", ASKS); } // a button that goes down, or the wheel; one that comes up always may
    Native.INPUT[] a = new Native.INPUT[1]; a[0].type = 0; a[0].u.mi.dwFlags = flags; a[0].u.mi.dx = dx; a[0].u.mi.dy = dy; a[0].u.mi.mouseData = unchecked((uint)data); a[0].u.mi.dwExtraInfo = MARK;
    if (Native.SendInput(1, a, INPUT_SIZE) != 1) throw new HelperError("blocked", "Windows did not take the input (is the screen locked, or an administrator window in front?)");
  }
  static void MoveTo(int x, int y) {
    int l = Native.GetSystemMetrics(76), t = Native.GetSystemMetrics(77), w = Math.Max(1, Native.GetSystemMetrics(78)), h = Math.Max(1, Native.GetSystemMetrics(79));
    Mouse(0x0001 | 0x8000 | 0x4000, (int)(((long)(x - l) * 65536 + w - 1) / w), (int)(((long)(y - t) * 65536 + h - 1) / h), 0);
    Native.POINT p; if (Native.GetCursorPos(out p) && (p.X != x || p.Y != y)) Native.SetCursorPos(x, y);
  }
  /// Where the next letter goes, when the app has a caret of Windows' own; empty otherwise.
  static Dictionary<string, object> CaretPlace() {
    uint whose; uint thread = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out whose);
    Native.GUITHREADINFO g = new Native.GUITHREADINFO(); g.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO));
    if (thread == 0 || !Native.GetGUIThreadInfo(thread, ref g) || g.caret == IntPtr.Zero || g.rcCaret.B - g.rcCaret.T < 4) return D("ok", true);
    Native.POINT c; c.X = g.rcCaret.L; c.Y = g.rcCaret.T; if (!Native.ClientToScreen(g.caret, ref c)) return D("ok", true);
    return D("ok", true, "caret", true, "x", c.X, "y", c.Y, "w", 1, "h", g.rcCaret.B - g.rcCaret.T);
  }
  // The mouse is the person's. It is borrowed for the moment of a click, and it is back where they left it as soon as they
  // need it: at once while they are using it, otherwise at their first move, or when the job is over.
  static readonly object hand = new object(); static bool beside = false, lent = false; static int handRun = 0; static Native.POINT theirs, seen, from, goal; static long movedAt = -100000, backAt = -100000;
  /// A move of the hand that was on its way while the mouse was put back can land after it, at the place of the click: the pointer would stay there, as if they had gone there.
  static bool Slipped(Native.POINT p) { return clock.ElapsedMilliseconds - backAt < 200 && Near(p, from, 40) && !Near(goal, from, 100); }
  static bool Near(Native.POINT a, Native.POINT b, int d) { return Math.Abs(a.X - b.X) <= d && Math.Abs(a.Y - b.Y) <= d; }
  static Dictionary<string, object> Beside(bool on) {
    lock (hand) {
      if (on == beside) return D("ok", true);
      beside = on; int run = ++handRun; movedAt = -100000;
      if (!on) { GiveBack(0, 0); return D("ok", true); }
      lent = false; Native.GetCursorPos(out seen);
      Thread t = new Thread(delegate () { Follow(run); }); t.IsBackground = true; t.Start();
    }
    return D("ok", true);
  }
  static void Follow(int run) {
    for (;;) {
      Thread.Sleep(12);
      lock (hand) {
        if (run != handRun) return;
        Native.POINT p; if (!Native.GetCursorPos(out p)) continue;
        if (gripped) { if (p.X != handX || p.Y != handY) { movedAt = clock.ElapsedMilliseconds; try { MoveTo(handX, handY); } catch (HelperError) { } Native.GetCursorPos(out seen); } continue; } // a program holds the button there
        int dx = p.X - seen.X, dy = p.Y - seen.Y; if (dx == 0 && dy == 0 && (lent || !Slipped(p))) continue;
        if (!lent && Slipped(p)) { Native.SetCursorPos(goal.X, goal.Y); Native.GetCursorPos(out seen); movedAt = clock.ElapsedMilliseconds; continue; }
        movedAt = clock.ElapsedMilliseconds; if (lent) GiveBack(dx, dy); else seen = p;
      }
    }
  }
  static void Borrow() { if (beside && !lent) { Native.GetCursorPos(out theirs); if (Slipped(theirs)) theirs = goal; lent = true; } }
  static void GiveBack(int dx, int dy) { if (!lent) return; lent = false; Native.GetCursorPos(out from); goal.X = theirs.X + dx; goal.Y = theirs.Y + dy; backAt = clock.ElapsedMilliseconds;
    for (int k = 0; k < 5; k++) { Native.SetCursorPos(goal.X, goal.Y); Native.GetCursorPos(out seen); if (!Slipped(seen)) break; Thread.Sleep(1); }
  }
  /// After a click, a drag or the wheel: the app has a moment to take it, then the mouse goes back to a hand that is on it.
  static void Used() {
    Native.GetCursorPos(out seen); if (!beside || clock.ElapsedMilliseconds - movedAt > 4000) return;
    Thread.Sleep(15); Native.POINT p; Native.GetCursorPos(out p); GiveBack(p.X - seen.X, p.Y - seen.Y);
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
    Repay();
  }
  /// Alt+F4 or a click can bring an administrator's window or Windows' own question to the front, and "key up" is then dropped without a word: Alt
  /// would stay down for the person too, and every letter after it would be a shortcut. Such a key is let go as soon as Windows takes input again.
  static readonly HashSet<int> owed = new HashSet<int>(); static bool collector = false;
  static bool Shut() { IntPtr h = Native.GetForegroundWindow(); if (h == IntPtr.Zero) return true; if (myLevel == -2) myLevel = Integrity((uint)Process.GetCurrentProcess().Id); return myLevel > 0 && Integrity(PidOf(h)) > myLevel; }
  static void LetGo(int vk) {
    bool sure = !Shut(); try { Press(KeyInput(vk, true)); } catch (HelperError) { sure = false; } if (sure && !Shut()) return;
    lock (owed) { owed.Add(vk); if (collector) return; collector = true; }
    Thread t = new Thread(delegate () { for (int k = 0; ; k++) { Thread.Sleep(k < 60 ? 50 : 250); lock (owed) if (Repay() || k > 14000) { owed.Clear(); collector = false; return; } } }); t.IsBackground = true; t.Start();
  }
  static bool Repay() { lock (owed) { if (owed.Count == 0) return true; if (Shut()) return false; try { foreach (int vk in owed) Press(KeyInput(vk, true)); } catch (HelperError) { return false; } owed.Clear(); return true; } }
  static IntPtr RootAt(int x, int y) { Native.POINT p; p.X = x; p.Y = y; IntPtr h = Native.WindowFromPoint(p); return h; }
  static IntPtr Target(int x, int y, int pid) {
    IntPtr h = RootAt(x, y); if (h == IntPtr.Zero) throw new HelperError("no_window", "no window at " + x + "," + y);
    if (PidOf(h) != pid && RealPid(Native.GetAncestor(h, 2)) != pid) throw new HelperError("not_target", "the window at " + x + "," + y + " belongs to another app");
    return h;
  }
  static IntPtr LParam(int x, int y) { return new IntPtr(unchecked((int)(((uint)(y & 0xFFFF) << 16) | (uint)(x & 0xFFFF)))); }
  /// Keys held down during a click or a drag ("ctrl+shift"): several things are selected, a copy is dragged.
  static int[] HoldKeys(string s) {
    List<int> k = new List<int>(); foreach (string x in s.ToLowerInvariant().Split('+')) { int v = x == "ctrl" ? 0xA2 : x == "shift" ? 0xA0 : x == "alt" ? 0xA4 : 0; if (v != 0) k.Add(v); }
    return k.ToArray();
  }
  static void Hold(int[] keys, bool up) {
    if (keys.Length == 0) return; Native.INPUT[] a = new Native.INPUT[keys.Length];
    for (int i = 0; i < keys.Length; i++) a[i] = KeyInput(keys[up ? keys.Length - 1 - i : i], up);
    if (up) for (int i = keys.Length - 1; i >= 0; i--) LetGo(keys[i]); else Press(a); Thread.Sleep(15);
  }
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool PeekNamedPipe(IntPtr h, IntPtr b, uint n, IntPtr read, out uint there, IntPtr left);
  /// Something came in (the user has stopped it), or the program that started this one is gone.
  static bool Called() { if (post != null) return post.Calls; uint n; IntPtr h = GetStdHandle(-10); if (PeekNamedPipe(h, IntPtr.Zero, 0, IntPtr.Zero, out n, IntPtr.Zero)) return n > 0; int e = Marshal.GetLastWin32Error(); return e == 109 || e == 233; }
  /// The wait of a long press or a rest: the mouse stays where it is, also when the person's hand moves it, and it ends early when it is called off.
  static void Stay(int x, int y, int ms, bool hold) {
    for (long end = clock.ElapsedMilliseconds + ms, left; (left = end - clock.ElapsedMilliseconds) > 0 && !Called();) {
      Thread.Sleep((int)Math.Min(12, left)); Native.POINT q; if (hold && beside && Native.GetCursorPos(out q) && (q.X != x || q.Y != y)) { movedAt = clock.ElapsedMilliseconds; MoveTo(x, y); }
    }
  }
  static Dictionary<string, object> Click(Dictionary<string, object> r) {
    int x = (int)Math.Round(Num(r, "x", 0)), y = (int)Math.Round(Num(r, "y", 0)), clicks = (int)Clamp(Num(r, "clicks", 1), 1, 3), pid = (int)Num(r, "pid", 0), press = (int)Clamp(Num(r, "pressMs", 0), 0, 10000);
    bool right = Str(r, "button") == "right", middle = Str(r, "button") == "middle";
    if (pid > 0) {
      IntPtr h = Target(x, y, pid); Native.POINT c; c.X = x; c.Y = y; Native.ScreenToClient(h, ref c); IntPtr lp = LParam(c.X, c.Y);
      uint d = right ? 0x204u : middle ? 0x207u : 0x201u;
      Native.PostMessage(h, 0x200, IntPtr.Zero, lp);
      for (int k = 0; k < clicks; k++) { Native.PostMessage(h, k == 1 ? d + 2 : d, new IntPtr(right ? 2 : middle ? 16 : 1), lp); if (press > 0 && k == clicks - 1) Stay(x, y, press, false); Native.PostMessage(h, d + 1, IntPtr.Zero, lp); }
      Mark(); return D("ok", true, "via", "post-message", "pid", pid);
    }
    Stopwatch sw = Stopwatch.StartNew(); List<object> took = new List<object>(); Reachable(RootAt(x, y)); took.Add(sw.ElapsedMilliseconds);
    uint down = middle ? 0x20u : right != (Native.GetSystemMetrics(23) != 0) ? 0x08u : 0x02u; // 23: the user has swapped the buttons
    int[] keys = HoldKeys(Str(r, "hold"));
    lock (hand) {
      Borrow(); MoveTo(x, y); took.Add(sw.ElapsedMilliseconds); Thread.Sleep(8); took.Add(sw.ElapsedMilliseconds); Hold(keys, false); if (keys.Length > 0) Thread.Sleep(25); // a busy window has to have the key before the button, and the button before the key is let go
      try { for (int k = 0; k < clicks; k++) {
        if (k > 0) Thread.Sleep(50); if (beside) { Native.POINT c; if (Native.GetCursorPos(out c) && (c.X != x || c.Y != y)) { movedAt = clock.ElapsedMilliseconds; MoveTo(x, y); } } // their hand is moving it this very moment
        Mouse(down, 0, 0, 0); took.Add(sw.ElapsedMilliseconds); try { if (k == clicks - 1 && press > 12) Stay(x, y, press, true); else Thread.Sleep(12); } finally { took.Add(sw.ElapsedMilliseconds); Mouse(down * 2, 0, 0, 0); took.Add(sw.ElapsedMilliseconds); }
      } if (keys.Length > 0) Thread.Sleep(40); } finally { Hold(keys, true); }
      Used(); Mark();
    }
    return D("ok", true, "via", "send-input", "took", took);
  }
  static double Far(double[] a, double[] b) { return Math.Sqrt(Math.Pow(b[0] - a[0], 2) + Math.Pow(b[1] - a[1], 2)); }
  static Dictionary<string, object> Drag(Dictionary<string, object> r) {
    int x = (int)Math.Round(Num(r, "x", 0)), y = (int)Math.Round(Num(r, "y", 0)), x2 = (int)Math.Round(Num(r, "x2", 0)), y2 = (int)Math.Round(Num(r, "y2", 0));
    Reachable(RootAt(x, y));
    uint down = (Str(r, "button") == "right") != (Native.GetSystemMetrics(23) != 0) ? 0x08u : 0x02u;
    int n = (int)Clamp(Math.Sqrt(Math.Pow(x2 - x, 2) + Math.Pow(y2 - y, 2)) / 12, 8, 24);
    // `through`: the points of a line that is drawn, in order; without them it is one straight pull.
    List<double[]> way = new List<double[]>(); way.Add(new double[] { x, y }); object[] through = Get(r, "through") as object[];
    if (through != null) foreach (object o in through) { object[] q = o as object[]; if (q != null && q.Length >= 2 && way.Count < 81) way.Add(new double[] { Num(q[0], 0), Num(q[1], 0) }); }
    way.Add(new double[] { x2, y2 }); double length = 0; for (int i = 1; i < way.Count; i++) length += Far(way[i - 1], way[i]);
    double ms = Clamp(Num(r, "ms", 0), 0, 10000), pace = ms > 0 ? Math.Max(0.5, length / (ms / 10)) : Math.Max(10, length / 300); int[] keys = HoldKeys(Str(r, "hold"));
    lock (hand) {
      Borrow(); MoveTo(x, y); Thread.Sleep(20); Hold(keys, false); if (keys.Length > 0) Thread.Sleep(25);
      try {
        Mouse(down, 0, 0, 0); Thread.Sleep(40);
        try {
          if (way.Count == 2) for (int k = 1; k <= n; k++) { MoveTo(x + (x2 - x) * k / n, y + (y2 - y) * k / n); Thread.Sleep(10); }
          else { bool off = false; for (int i = 1; i < way.Count && !off; i++) { int m = Math.Max(1, (int)Math.Ceiling(Far(way[i - 1], way[i]) / pace)); for (int k = 1; k <= m && !(off = Called()); k++) { MoveTo((int)Math.Round(way[i - 1][0] + (way[i][0] - way[i - 1][0]) * k / m), (int)Math.Round(way[i - 1][1] + (way[i][1] - way[i - 1][1]) * k / m)); Thread.Sleep(8); } } } // called off, the line ends where it is
          int rest = (int)Clamp(Num(r, "restMs", 0), 0, 10000); if (rest > 40) Stay(x2, y2, rest, true); else Thread.Sleep(40);
        } finally { Mouse(down * 2, 0, 0, 0); if (keys.Length > 0) Thread.Sleep(40); }
      } finally { Hold(keys, true); Used(); Mark(); }
    }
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
    bool at = r.ContainsKey("x") && r.ContainsKey("y"); if (at) { p.X = (int)Math.Round(Num(r, "x", 0)); p.Y = (int)Math.Round(Num(r, "y", 0)); }
    Reachable(RootAt(p.X, p.Y));
    lock (hand) {
    if (at) { Borrow(); MoveTo(p.X, p.Y); Thread.Sleep(8); }
    foreach (int[] a in new int[][] { new int[] { 0x0800, v }, new int[] { 0x1000, hz } }) for (int left = a[1]; left != 0;) { int s = Math.Abs(left) > 120 ? Math.Sign(left) * 120 : left; Mouse((uint)a[0], 0, 0, s); left -= s; }
    if (at) Used(); Mark();
    }
    return D("ok", true, "via", "send-input");
  }
  static readonly HashSet<int> EXTENDED = new HashSet<int>(new int[] { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB3, PAD_ENTER });
  const int PAD_ENTER = 0x10D; // Enter of the number pad: the same key code as Return, told apart by the mark of an extended key alone
  static Native.INPUT KeyInput(int vk, bool up) {
    Native.INPUT a = new Native.INPUT(); a.type = 1; a.u.ki.wVk = (ushort)(vk & 0xFF); a.u.ki.wScan = (ushort)Native.MapVirtualKey((uint)(vk & 0xFF), 0); a.u.ki.dwFlags = (up ? 2u : 0u) | (EXTENDED.Contains(vk) ? 1u : 0u); a.u.ki.dwExtraInfo = MARK; return a;
  }
  static void Press(params Native.INPUT[] a) { if (AskKeys()) foreach (Native.INPUT i in a) if ((i.u.ki.dwFlags & 2) == 0) throw new HelperError("system_asks", ASKS); if (Native.SendInput((uint)a.Length, a, INPUT_SIZE) != a.Length) throw new HelperError("blocked", "Windows did not take the keys (is the screen locked, or an administrator window in front?)"); }
  static IntPtr Focused(int pid) {
    if (!Mute(Native.GetForegroundWindow())) try { AutomationElement fe = AutomationElement.FocusedElement; if (fe != null) { IntPtr h = new IntPtr(fe.Current.NativeWindowHandle); if (h != IntPtr.Zero && PidOf(h) == pid) return h; } } catch (Exception) { }
    IntPtr fg = Native.GetForegroundWindow(); if (fg != IntPtr.Zero && RealPid(fg) == pid) return fg;
    throw new HelperError("not_target", "the focused window is not process " + pid);
  }
  static Native.INPUT CharInput(char c, bool up) { Native.INPUT a = new Native.INPUT(); a.type = 1; a.u.ki.wScan = c; a.u.ki.dwFlags = up ? 6u : 4u; a.u.ki.dwExtraInfo = MARK; return a; }
  static IntPtr KeysGo() { Native.GUITHREADINFO g = new Native.GUITHREADINFO(); g.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO)); return !Native.GetGUIThreadInfo(0, ref g) ? IntPtr.Zero : g.focus != IntPtr.Zero ? g.focus : g.active; }
  /// Waits until the window with the keyboard has taken what was sent. A window that is behind (Notepad of Windows 11) otherwise
  /// writes the newest letter for every one it has not come to yet: "Shopping: milk" became "Shopping:aaaaa". An answer comes
  /// between two of its messages, so the third one says that the letter before is through.
  static void Taken() { IntPtr h = KeysGo(), res; if (h == IntPtr.Zero) return; for (int k = 0; k < 3; k++) if (Native.Nudge(h, 0, IntPtr.Zero, IntPtr.Zero, 2, 400, out res) == IntPtr.Zero) return; }
  /// A window can be in front before its program takes keys: Windows puts up the frame of a Store app while the app itself still starts, and
  /// Notepad of Windows 11 shows its window before its text field is there. Until then letters go nowhere, or come garbled. 0: they arrive;
  /// 1: the part inside that will have the keyboard is still to come, which is worth a short wait; 2: nobody is there who could take them.
  /// Asked until it was so once for each window: later its own menus and fields may have the keyboard for as long as they like.
  static readonly Dictionary<IntPtr, uint> awake = new Dictionary<IntPtr, uint>();
  static IntPtr soonFor; static long soonFrom; // whoever asks, the short wait is there once
  static bool Most(IntPtr part, IntPtr whole) { Native.RECT a = RectOf(part), b = RectOf(whole); return 2.0 * (a.R - a.L) * (a.B - a.T) > (double)(b.R - b.L) * (b.B - b.T); } // File Explorer has only its bars in such a part, and its list never gives the keyboard to it
  static int Asleep(IntPtr f) {
    if (f == IntPtr.Zero) return 1; uint pid = PidOf(f), known; lock (awake) if (awake.TryGetValue(f, out known) && known == pid) return 0;
    IntPtr h = KeysGo(); int left = 0;
    if (!Answers(h == IntPtr.Zero ? f : h) || (ClassOf(f) == "ApplicationFrameWindow" && (h == IntPtr.Zero || PidOf(h) == pid))) left = 2;
    else if (h == IntPtr.Zero || h == f) { bool island = ClassOf(f) == "Notepad"; if (!island) Native.EnumChildWindows(f, delegate (IntPtr c, IntPtr l) { if (Native.IsWindowVisible(c) && CONTENT.IsMatch(ClassOf(c)) && Most(c, f)) { island = true; return false; } return true; }, IntPtr.Zero);
      if (island) { long t = clock.ElapsedMilliseconds; if (soonFor != f) { soonFor = f; soonFrom = t; } if (t - soonFrom < 1500) left = 1; } }
    if (left == 0) lock (awake) { if (awake.Count > 300) awake.Clear(); awake[f] = pid; }
    return left;
  }
  static bool Answers(IntPtr h) { IntPtr res; return Native.Nudge(h, 0, IntPtr.Zero, IntPtr.Zero, 2, 300, out res) != IntPtr.Zero || Marshal.GetLastWin32Error() == 5; } // 5: a program of an administrator, which is told in its own words
  static readonly System.Text.RegularExpressions.Regex CONTENT = new System.Text.RegularExpressions.Regex("DesktopChildSiteBridge|DesktopWindowContentBridge|InputSiteWindow");
  static void Rested(IntPtr f) { if (f != IntPtr.Zero) lock (awake) awake[f] = PidOf(f); }
  /// Does the window in front take keys? Answered at once, so whoever waits for it can still be stopped.
  static Dictionary<string, object> Keys() { IntPtr f = FrontNow(); int left = Asleep(f); return D("ok", true, "ready", left == 0, "soon", left == 1, "window", f.ToInt64(), "app", AppOf(f)); }
  /// Before keys are sent, whoever asks for them: what is still to come gets a moment. Never into a window where nobody is there to take them.
  static void Awake() {
    IntPtr f = IntPtr.Zero; int left; long first = clock.ElapsedMilliseconds, from = first;
    for (;;) {
      IntPtr g = Native.GetForegroundWindow(); long t = clock.ElapsedMilliseconds; if (g != f) { f = g; from = t; }
      left = Asleep(f); if (left == 0 || t - from >= (left == 1 ? 1500 : 2500) || t - first >= 3000) break; Thread.Sleep(10);
    }
    if (left == 1) Rested(f); else if (left == 2 && f != IntPtr.Zero) throw new HelperError("not_ready", (TextOf(f).Length > 0 ? TextOf(f) : "The app in front") + " is open but does not take any keys yet, so nothing was typed");
  }
  static bool allMarked = false; // Ctrl+A was the last thing sent
  /// The keys that write this letter on the keyboard of the window in front: { key, 1 with Shift }; null when it has none of its own
  /// (an accent key, AltGr, another script), or when what is typed is put together into signs first (Chinese, Japanese, Korean).
  static int[] KeyOf(char c, IntPtr layout, bool caps) {
    if (c < ' ' || c > '~') return null; int lang = (int)(layout.ToInt64() & 0x3FF); if (lang == 0x04 || lang == 0x11 || lang == 0x12) return null;
    short k = Native.VkKeyScanEx(c, layout); if (k == -1) return null; int vk = k & 0xFF;
    for (int shift = 0; shift < 2; shift++) {
      byte[] state = new byte[256]; if (shift == 1) state[0x10] = state[0xA0] = 0x80; if (caps) state[0x14] = 1; StringBuilder b = new StringBuilder(8);
      if (Native.ToUnicodeEx((uint)vk, Native.MapVirtualKeyEx((uint)vk, 0, layout), state, b, 8, 4, layout) == 1 && b.Length > 0 && b[0] == c) return new int[] { vk, shift };
    }
    return null;
  }
  static bool Caps() {
    uint p, mine = Native.GetCurrentThreadId(); IntPtr f = Native.GetForegroundWindow(); uint other = f == IntPtr.Zero || Mute(f) ? 0 : Native.GetWindowThreadProcessId(f, out p);
    bool tied = other != 0 && other != mine && Native.AttachThreadInput(mine, other, true); try { return (Native.GetKeyState(0x14) & 1) != 0; } finally { if (tied) Native.AttachThreadInput(mine, other, false); }
  }
  static string WholeText(IntPtr h) {
    IntPtr n; if (Native.AskText(h, 0x0E, IntPtr.Zero, null, 2, 1000, out n) == IntPtr.Zero || n.ToInt64() > 400000) return null;
    StringBuilder b = new StringBuilder((int)n + 2); IntPtr got; return Native.AskText(h, 0x0D, new IntPtr(b.Capacity), b, 2, 1000, out got) == IntPtr.Zero ? null : b.ToString();
  }
  /// Is something marked in this text field? EM_GETSEL answers with the start in the lower half and the end in the upper one.
  static bool Marked(IntPtr h) { IntPtr r; if (Native.AskText(h, 0xB0, IntPtr.Zero, null, 2, 1000, out r) == IntPtr.Zero) return false; long v = r.ToInt64(); return (v & 0xFFFF) != ((v >> 16) & 0xFFFF); }
  /// Windows' own text fields (Notepad, WordPad, most dialogs) take a piece of text at the cursor in one go, as undoable as
  /// typing. Notepad needs seven seconds for 1200 keystrokes. False: not such a field, or it did not take it; then keys are sent.
  static bool Insert(string s) {
    Native.GUITHREADINFO g = new Native.GUITHREADINFO(); g.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO)); if (!Native.GetGUIThreadInfo(0, ref g) || g.focus == IntPtr.Zero) return false;
    string c = ClassOf(g.focus).ToLowerInvariant(); if (c != "edit" && !c.StartsWith("richedit") && !c.StartsWith("windowsforms10.edit") && !c.StartsWith("windowsforms10.richedit")) return false;
    int style = Native.GetWindowLong(g.focus, -16); // password, read-only, digits only, upper or lower case, disabled: keys; a single line takes no line end
    if ((style & (0x20 | 0x800 | 0x2000 | 0x18 | 0x08000000)) != 0 || ((style & 4) == 0 && s.IndexOf('\n') >= 0)) return false;
    // A text handed over directly would overtake the keys still on their way: Ctrl+A, and then the text beside the old one.
    Taken(); string before = WholeText(g.focus); if (before == null) return false;
    if (allMarked && before.Trim().Length > 0) for (int k = 0; k < 40 && !Marked(g.focus); k++) Thread.Sleep(10); else if (posted && unchecked((int)(Native.GetTickCount() - lastPost)) < 60) { Thread.Sleep(30); Taken(); before = WholeText(g.focus); }
    bool marked = Marked(g.focus);
    IntPtr res; if (Native.SendText(g.focus, 0xC2, new IntPtr(1), s.Replace("\n", "\r\n"), 2, 3000, out res) == IntPtr.Zero) throw new HelperError("busy", "the app does not answer; look before typing again"); // it may still take the text: typing it again would write it twice
    return WholeText(g.focus) != before || (marked && !Marked(g.focus)); // the same text typed over itself: only the marking is gone
  }
  // ---------------------------------------------------------------- letters stay where they began
  /// Typing takes a while, and meanwhile a window opens by itself, the person changes to another one, or the job is stopped. So before every letter it is asked whether the window in front and the
  /// part of it with the keyboard are still those of the first letter, and whether something came in. With the first doubt nothing more is sent; windows that change places for a moment get a
  /// short while to come back. The answer says how much really went out (`sent`, counted as the text of the request is), why it ended (`left`: stop, window, field) and where it went (`into`),
  /// so that the caller can come back there (`back`) and type the rest. `secret`: only into a field for passwords.
  sealed class SamePlace {
    static IntPtr lastFront, lastFocus; static long lastTurned = -9999; static bool lastMarked, lastEnded;
    public string left = ""; public int sent = 0;
    readonly string raw; readonly bool posted, secret; IntPtr front, focus; long turned = -9999; bool ended; string why = "";
    public SamePlace(Dictionary<string, object> r, bool toOne) { raw = Str(r, "text"); posted = toOne; secret = Yes(r, "secret"); front = Native.GetForegroundWindow(); focus = KeysGo(); }
    static bool Edit(IntPtr h) { string c = ClassOf(h).ToLowerInvariant(); return c == "edit" || c.StartsWith("richedit") || c.StartsWith("windowsforms10.edit") || c.StartsWith("windowsforms10.richedit"); }
    static bool Near(IntPtr a, IntPtr b) { Native.RECT x = RectOf(a), y = RectOf(b); return Native.GetAncestor(a, 1) == Native.GetAncestor(b, 1) && ClassOf(a) == ClassOf(b) && x.R - x.L < 160 && Math.Abs((x.R - x.L) - (y.R - y.L)) < 4 && Math.Abs(x.T - y.T) < 4; } // the next small box of a code or a serial number
    /// What is typed into the Start menu goes on in the window for searching, which takes its place.
    static bool Search(IntPtr h) { string n = ProcOf(PidOf(h))[1]; return n == "startmenuexperiencehost.exe" || n == "searchhost.exe" || n == "searchapp.exe" || n == "searchui.exe" || n == "shellexperiencehost.exe"; }
    /// Is this a field for passwords? 1 yes, 0 no, -1 it does not say.
    static int Secret(IntPtr k) {
      if (Edit(k)) return (Native.GetWindowLong(k, -16) & 0x20) != 0 ? 1 : 0; if (Mute(Native.GetForegroundWindow())) return -1;
      try { AutomationElement e = AutomationElement.FocusedElement; return e == null ? -1 : e.Current.IsPassword ? 1 : 0; } catch (Exception) { return -1; }
    }
    static void Split(string into, out long a, out long b) { a = b = 0; string[] p = into.Split(':'); if (p.Length == 2 && long.TryParse(p[0], out a)) long.TryParse(p[1], out b); }
    /// Before the first letter. False: nothing may be typed, and `left` says why.
    public bool Begin(Dictionary<string, object> r) {
      if (posted) return true; long a, b; Split(Str(r, "into"), out a, out b);
      if (a != 0) { front = new IntPtr(a); focus = new IntPtr(b); turned = lastEnded ? clock.ElapsedMilliseconds : lastTurned; if (!GoesOn()) return false; }
      if (secret) for (long end = clock.ElapsedMilliseconds + 300; Secret(KeysGo()) == 0; Thread.Sleep(20)) if (clock.ElapsedMilliseconds > end) { left = "field"; return false; }
      if (a == 0) focus = KeysGo(); return true;
    }
    bool Same() {
      IntPtr f = Native.GetForegroundWindow(), k = KeysGo();
      if (f != front) { if (f != IntPtr.Zero && Search(front) && Search(f)) { front = f; focus = k; return true; } why = "window"; return false; }
      if (k == focus || focus == IntPtr.Zero) { if (secret && !Edit(k) && Secret(k) == 0) { why = "field"; return false; } return true; } // a page has one window for all of its fields
      why = "field"; if (k == IntPtr.Zero) return false; if (secret) { if (Secret(k) != 1 || !Near(focus, k)) return false; }
      else if (Edit(focus) && !Near(focus, k) && clock.ElapsedMilliseconds - turned > 600) return false; // out of a list into a field, or a cell that opens for writing: that is how it goes on by itself
      focus = k; return true;
    }
    /// Before every letter.
    public bool GoesOn() {
      if (left.Length > 0) return false;
      for (long end = clock.ElapsedMilliseconds + 180;; Thread.Sleep(4)) {
        if (Called()) { left = "stop"; return false; } if (posted || Same()) return true;
        if (clock.ElapsedMilliseconds > end) { left = why; return false; }
      }
    }
    public void Went(int n, bool turn) { sent += n; ended = turn; if (turn) turned = clock.ElapsedMilliseconds; }
    public Dictionary<string, object> End(Dictionary<string, object> d) {
      int n = 0; for (int k = 0; n < raw.Length && k < sent; k++) n += raw[n] == '\r' && n + 1 < raw.Length && raw[n + 1] == '\n' ? 2 : 1; // a line end of two signs was typed as one
      d["sent"] = n; if (posted) { if (left.Length > 0) d["left"] = left; return d; }
      d["into"] = front.ToInt64() + ":" + focus.ToInt64(); lastFront = front; lastFocus = focus; lastTurned = turned; lastEnded = ended; if (left.Length == 0) return d;
      d["left"] = left; lastMarked = !secret && Edit(focus) && Marked(focus); if (left == "window") d["by"] = TextOf(Native.GetForegroundWindow()); return d;
    }
    /// Back to the window that was typed into, after another one has come up by itself.
    public static void GoBack(string into) {
      long a, b; Split(into, out a, out b); IntPtr f = new IntPtr(a), k = new IntPtr(b), res; if (a == 0 || !Native.IsWindowVisible(f)) return;
      if (Native.GetForegroundWindow() != f) Raise(f); for (int i = 0; i < 40 && b != 0 && KeysGo() != k; i++) Thread.Sleep(10);
      if (f == lastFront && k == lastFocus && !lastMarked && b != 0 && KeysGo() == k && Edit(k) && Marked(k)) Native.Nudge(k, 0xB1, new IntPtr(-1), new IntPtr(-1), 2, 400, out res); // some mark all of their text when they get the keyboard: the next letter would take its place
    }
  }
  /// A long text, up to 32 characters handed to Windows at a time, which keeps them in order; line ends and tabs stay real keys.
  static Dictionary<string, object> TypeChunks(string s, SamePlace stay) {
    List<Native.INPUT> part = new List<Native.INPUT>();
    for (int i = 0; i <= s.Length; i++) {
      char c = i < s.Length ? s[i] : '\0'; bool end = i == s.Length, key = !end && (c == '\n' || c == '\r' || c == '\t');
      if (part.Count > 0 && (end || key || (part.Count >= 64 && !char.IsLowSurrogate(c)))) { if (!stay.GoesOn()) break; Press(part.ToArray()); stay.Went(part.Count / 2, false); part.Clear(); lastPost = Native.GetTickCount(); posted = true; Thread.Sleep(8); Taken(); }
      if (end) break;
      if (key) { if (!stay.GoesOn()) break; int vk = c == '\t' ? 0x09 : 0x0D; Press(KeyInput(vk, false), KeyInput(vk, true)); stay.Went(1, true); Thread.Sleep(12); }
      else { part.Add(CharInput(c, false)); part.Add(CharInput(c, true)); }
    }
    Mark(); return stay.End(D("ok", true, "via", "send-input", "chars", stay.sent, "chunks", true));
  }
  /// One key, down for so long, with Shift where the letter needs it. What went down comes up, whatever happens in between.
  static void Tap(int vk, bool shift, int ms) {
    try { if (shift) Press(KeyInput(0x10, false), KeyInput(vk, false)); else Press(KeyInput(vk, false)); Thread.Sleep(ms); }
    finally { LetGo(vk); if (shift) LetGo(0x10); }
  }
  static Dictionary<string, object> TypeText(Dictionary<string, object> r) {
    string s = Str(r, "text").Replace("\r\n", "\n"); int pid = (int)Num(r, "pid", 0), delay = (int)Clamp(Num(r, "keyDelayMs", 8), 0, 200), hold = (int)Clamp(Num(r, "holdMs", 0), 0, 200); bool keys = pid <= 0 && Yes(r, "keys");
    IntPtr h = pid > 0 ? Focused(pid) : IntPtr.Zero; if (pid <= 0 && Yes(r, "back")) SamePlace.GoBack(Str(r, "into"));
    if (pid <= 0) { Reachable(Native.GetForegroundWindow()); Awake(); }
    SamePlace stay = new SamePlace(r, pid > 0); if (!stay.Begin(r) || s.Length == 0) return stay.End(D("ok", true, "via", "send-input", "chars", 0));
    bool whole = Yes(r, "chunks"); if (pid <= 0 && !whole && !keys && s != "\n" && s != "\t") whole = ClassOf(KeysGo()).StartsWith("RichEditD2D", StringComparison.OrdinalIgnoreCase); // Notepad of Windows 11: 5 ms for a sentence instead of a second
    if (pid <= 0 && whole) { try { if (Insert(s)) { Mark(); stay.Went(s.Length, false); return stay.End(D("ok", true, "via", "insert", "chars", s.Length)); } } finally { allMarked = false; } if (Yes(r, "chunks")) return TypeChunks(s, stay); }
    // PowerShell throws letters away that come without a key of their own: a terminal gets the real keys. So does a program that draws itself (`keys`: a
    // 3D program, a game), which counts keys and not letters; there each one is down for `holdMs`, as many look only now and then at what is pressed.
    IntPtr layout = IntPtr.Zero; bool caps = false, real = false;
    if (pid <= 0) { uint p; IntPtr f = Native.GetForegroundWindow(); string kind = ClassOf(f); real = kind == "ConsoleWindowClass" || kind == "CASCADIA_HOSTING_WINDOW_CLASS" || keys; if (real) { layout = Native.GetKeyboardLayout(Native.GetWindowThreadProcessId(f, out p)); caps = Caps(); } }
    allMarked = false; if (pid <= 0) Native.timeBeginPeriod(1); try {
    foreach (char c in s) {
      if (!char.IsLowSurrogate(c) && !stay.GoesOn()) break;
      int vk = c == '\n' || c == '\r' ? 0x0D : c == '\t' ? 0x09 : 0; int[] own = null;
      if (pid > 0) { if (vk != 0) { Native.PostMessage(h, 0x100, new IntPtr(vk), IntPtr.Zero); Native.PostMessage(h, 0x101, new IntPtr(vk), IntPtr.Zero); } else Native.PostMessage(h, 0x102, new IntPtr(c), IntPtr.Zero); }
      else if (vk != 0) { if (hold > 0) Tap(vk, false, hold); else Press(KeyInput(vk, false), KeyInput(vk, true)); }
      else if (real && (own = KeyOf(c, layout, caps)) != null) { if (hold > 0) Tap(own[0], own[1] == 1, hold); else if (own[1] == 1) Press(KeyInput(0x10, false), KeyInput(own[0], false), KeyInput(own[0], true), KeyInput(0x10, true)); else Press(KeyInput(own[0], false), KeyInput(own[0], true)); }
      else {
        Native.INPUT d = new Native.INPUT(), u = new Native.INPUT(); d.type = u.type = 1; d.u.ki.wScan = u.u.ki.wScan = c; d.u.ki.dwFlags = 4; u.u.ki.dwFlags = 6; d.u.ki.dwExtraInfo = u.u.ki.dwExtraInfo = MARK;
        Press(d, u);
      }
      lastPost = Native.GetTickCount(); posted = true; stay.Went(1, vk != 0);
      if (delay > 0) Thread.Sleep(delay); if (pid <= 0 && !(keys && (vk != 0 || own != null))) Taken(); // real keys keep their order, and a program that draws sixty pictures a second would answer only three pictures later
    }
    } finally { if (pid <= 0) Native.timeEndPeriod(1); }
    Mark(); return stay.End(D("ok", true, "via", pid > 0 ? "post-message" : "send-input", "chars", stay.sent));
  }

  // ---------------------------------------------------------------- a long text at once
  const uint TEXT = 13; // CF_UNICODETEXT
  /// Programs that keep a history of the clipboard, Windows' own (Win+V) and its copy on other devices leave out what bears these.
  static readonly string[] UNSEEN = { "ExcludeClipboardContentFromMonitorProcessing", "CanIncludeInClipboardHistory", "CanUploadToCloudClipboard", "Clipboard Viewer Ignore" };
  static IntPtr Memory(byte[] b) { IntPtr h = Native.GlobalAlloc(0x42, new UIntPtr((uint)Math.Max(1, b.Length))); if (h == IntPtr.Zero) return h; IntPtr p = Native.GlobalLock(h); Marshal.Copy(b, 0, p, b.Length); Native.GlobalUnlock(h); return h; }
  static void Give(uint format, IntPtr h) { if (h != IntPtr.Zero && Native.SetClipboardData(format, h) == IntPtr.Zero) FreeHeld(new Held(format, h)); }
  static void Unseen(List<Held> there) { foreach (string n in UNSEEN) { uint f = Native.ClipboardFormat(n); if (f != 0 && (there == null || !there.Exists(delegate (Held k) { return k.format == f; }))) Give(f, Memory(new byte[4])); } }
  sealed class Held { public readonly uint format; public readonly IntPtr data; public Held(uint f, IntPtr d) { format = f; data = d; } }
  static void FreeHeld(Held k) { if (k.format == 2 || k.format == 9) Native.DeleteObject(k.data); else if (k.format == 14) Native.DeleteEnhMetaFile(k.data); else Native.GlobalFree(k.data); }
  static string FormatName(uint f) { StringBuilder n = new StringBuilder(200); return Native.GetClipboardFormatName(f, n, 200) > 0 ? n.ToString() : "#" + f; }
  /// Copies what lies on the open clipboard, in every form it is there. The answer says what cannot be kept, and then nothing was touched: files that only
  /// their program can hand over (an attachment), files that were cut, a form that belongs to one program, more than fits, or a program that takes its time.
  static string Keep(List<Held> kept) {
    long until = clock.ElapsedMilliseconds + 400, size = 0; bool files = false, moved = false; int before = 0;
    for (uint f = Native.EnumClipboardFormats(0); f != 0; f = Native.EnumClipboardFormats(f)) {
      if (++before > 200) return "too many forms"; string name = f >= 0xC000 ? FormatName(f) : "#" + f;
      if ((f >= 0x80 && f < 0xC000) || name == "FileContents" || name.StartsWith("FileGroupDescriptor")) return name;
      // Windows makes one form of a picture out of another by itself.
      if ((f == 2 && kept.Exists(delegate (Held k) { return k.format == 8 || k.format == 17; })) || (f == 8 && kept.Exists(delegate (Held k) { return k.format == 17; }))) continue;
      IntPtr h = Native.GetClipboardData(f), copy; if (h == IntPtr.Zero) return name + " is empty";
      if (f == 2 || f == 3 || f == 9 || f == 14) copy = Native.OleDuplicateData(h, (ushort)f, 2);
      else {
        ulong n = Native.GlobalSize(h).ToUInt64(); size += (long)n; if (n == 0 || size > 160000000) return name + (n == 0 ? " cannot be read" : " is too large");
        byte[] b = new byte[n]; IntPtr p = Native.GlobalLock(h); if (p == IntPtr.Zero) return name + " cannot be read"; Marshal.Copy(p, b, 0, b.Length); Native.GlobalUnlock(h);
        if (name == "DataObject") Array.Clear(b, 0, b.Length); // names the window of the program it came from, which gives nothing any more
        if (f == 15) files = true; if (name == "Preferred DropEffect" && b.Length > 0 && (b[0] & 2) != 0) moved = true;
        copy = Memory(b);
      }
      if (copy == IntPtr.Zero) return name + " cannot be copied"; kept.Add(new Held(f, copy)); if (clock.ElapsedMilliseconds > until) return "it takes too long";
    }
    return Marshal.GetLastWin32Error() != 0 ? "it cannot be read" : files && moved ? "files that were cut" : null;
  }
  /// The text is only promised to the clipboard: the program asks for it in the moment it pastes, so it is certain that it has it, and nothing waits longer
  /// than that. Whoever else asks, a program that watches the clipboard, gets nothing. Some ask without a window, Edge too, and then nobody can tell who it
  /// is: that counts only right after the keys, or while the program is still busy.
  sealed class Handover : NativeWindow {
    readonly byte[] words; readonly HashSet<uint> may = new HashSet<uint>(); public long asked = -1, since = -1, soon = 300; public int refused = 0;
    public Handover(string s) {
      words = Encoding.Unicode.GetBytes(s.Replace("\n", "\r\n") + "\0"); IntPtr f = Native.GetForegroundWindow(), k = KeysGo(); may.Add(PidOf(f)); may.Add(RealPid(f)); if (k != IntPtr.Zero) may.Add(PidOf(k)); // a page inside a program belongs to a process of its own
      CreateParams c = new CreateParams(); c.Parent = new IntPtr(-3); CreateHandle(c);
    }
    protected override void WndProc(ref Message m) {
      if (m.Msg != 0x305) { base.WndProc(ref m); return; } // WM_RENDERFORMAT
      m.Result = IntPtr.Zero; if (m.WParam.ToInt64() != TEXT) return;
      IntPtr who = Native.GetOpenClipboardWindow(); if (since < 0 || (who == IntPtr.Zero ? clock.ElapsedMilliseconds - since > soon : !may.Contains(PidOf(who)))) { refused++; return; }
      Give(TEXT, Memory(words)); if (asked < 0) asked = clock.ElapsedMilliseconds;
    }
    /// Waits up to `ms`, and answers meanwhile.
    public void Pump(int ms) { long end = clock.ElapsedMilliseconds + ms; do { Native.MsgWaitForMultipleObjectsEx(0, IntPtr.Zero, (uint)Math.Max(0, Math.Min(10, end - clock.ElapsedMilliseconds)), 0x4FF, 4); Application.DoEvents(); } while (clock.ElapsedMilliseconds < end); }
    public bool Open(int ms) { for (long end = clock.ElapsedMilliseconds + ms; !Native.OpenClipboard(Handle);) { if (clock.ElapsedMilliseconds >= end) return false; Pump(5); } return true; }
  }
  /// Puts back what was there. When somebody has copied something meanwhile, that stays.
  static bool PutBack(Handover hand, List<Held> kept) {
    bool mine = Native.GetClipboardOwner() == hand.Handle, open = mine && hand.Open(3000);
    if (open) try { mine = Native.GetClipboardOwner() == hand.Handle; if (mine) { Native.EmptyClipboard(); foreach (Held k in kept) Give(k.format, k.data); if (kept.Count > 0) Unseen(kept); kept.Clear(); } } finally { Native.CloseClipboard(); }
    foreach (Held k in kept) FreeHeld(k); kept.Clear(); return open || !mine;
  }
  /// A long text, code above all, goes in at once and the clipboard holds afterwards what it held before. `pasted` false: nothing was typed, and `why` says
  /// whether the clipboard could not be kept or the program did not take it; then it is typed.
  static Dictionary<string, object> PasteText(Dictionary<string, object> r) {
    string s = Str(r, "text").Replace("\r\n", "\n").Replace('\r', '\n'); int wait = (int)Clamp(Num(r, "waitMs", 2500), 100, 8000), rest = (int)Clamp(Num(r, "restMs", 120), 20, 2000); long began = clock.ElapsedMilliseconds;
    if (Num(r, "pid", 0) > 0) return D("ok", true, "pasted", false, "why", "not in front"); if (s.Length == 0 || s.IndexOf('\0') >= 0) return D("ok", true, "pasted", false, "why", "text");
    Reachable(Native.GetForegroundWindow()); Awake();
    try { if (Insert(s)) { Mark(); return D("ok", true, "pasted", true, "via", "insert", "typed", s.Length, "why", "", "ms", clock.ElapsedMilliseconds - began); } } finally { allMarked = false; } // Windows' own text fields take it without the clipboard
    IntPtr front = Native.GetForegroundWindow(); // reading the clipboard takes a moment: whatever came to the front in it does not get the text
    Dictionary<string, object> res = null; Exception bad = null; int stage = 0; // 0: the clipboard is read; 1: it is ours; 2: the reading was given up
    Thread t = new Thread(delegate () {
      Dpi(); Handover hand = null; List<Held> kept = new List<Held>(); string not = null; bool open = false;
      try {
        hand = new Handover(s); IntPtr owner = Native.GetClipboardOwner(); if (owner != IntPtr.Zero && !Answers(owner)) not = "its program does not answer"; else if (!(open = hand.Open(300))) not = "another program has it open";
        if (not == null) not = Keep(kept); if (not == null && Interlocked.CompareExchange(ref stage, 1, 0) != 0) not = "it takes too long";
        if (not != null) { res = D("ok", true, "pasted", false, "why", "clipboard", "detail", not); return; }
        Native.EmptyClipboard(); Native.SetClipboardData(TEXT, IntPtr.Zero); Unseen(null); Native.CloseClipboard(); open = false;
        hand.Pump(25); if (hand.Open(300)) Native.CloseClipboard(); // who watches the clipboard looks at it now: a program that finds it open at its paste does not ask a second time
        if (Native.GetForegroundWindow() != front) { PutBack(hand, kept); res = D("ok", true, "pasted", false, "why", "window"); return; }
        long pressed = clock.ElapsedMilliseconds, free = -1, look = 200, gone = 0; IntPtr to = KeysGo(); hand.since = pressed;
        try { Key(D("combo", "ctrl+v")); } catch (Exception) { PutBack(hand, kept); throw; }
        // A program that is busy comes to the keys later, and must not find then what the person had copied: only one that answers and still does not ask does not take it.
        while (hand.asked < 0) {
          hand.Pump(4); gone = clock.ElapsedMilliseconds - pressed;
          if (gone >= look) { look = gone + 100; if (to == IntPtr.Zero || Answers(to)) { if (free < 0) free = gone; } else { free = -1; hand.since = clock.ElapsedMilliseconds; hand.soon = 500; } }
          if ((free >= 0 && gone >= wait && gone - free >= 400) || gone >= 12000) break;
        }
        bool took = hand.asked >= 0; if (took) { for (int k = 0; k < 3 && to != IntPtr.Zero && clock.ElapsedMilliseconds - pressed < 12000;) if (Answers(to)) k++; else hand.Pump(20); hand.Pump(rest); } // it stays until the program has come past the keys, whoever asked first
        bool back = PutBack(hand, kept);
        if (!took && free < 0) throw new HelperError("busy", "the app does not answer; look before typing again");
        res = D("ok", true, "pasted", took, "typed", took ? s.Length : 0, "via", "clipboard", "why", took ? "" : "not taken", "kept", back, "refused", hand.refused, "takenMs", took ? hand.asked - pressed : -1, "ms", clock.ElapsedMilliseconds - began);
      } catch (Exception e) { bad = e; }
      finally { if (open) Native.CloseClipboard(); foreach (Held k in kept) FreeHeld(k); if (hand != null) hand.DestroyHandle(); Application.ExitThread(); }
    });
    t.SetApartmentState(ApartmentState.STA); t.IsBackground = true; t.Start();
    if (!t.Join(1500) && Interlocked.CompareExchange(ref stage, 2, 0) == 0) return D("ok", true, "pasted", false, "why", "clipboard", "detail", "it takes too long"); t.Join();
    if (bad is HelperError) throw bad; if (bad != null) throw new HelperError("error", bad.Message); Mark(); return res;
  }
  static readonly Dictionary<string, int> VK = new Dictionary<string, int> {
    { "return", 0x0D }, { "enter", 0x0D }, { "tab", 0x09 }, { "escape", 0x1B }, { "esc", 0x1B }, { "space", 0x20 }, { "backspace", 0x08 }, { "delete", 0x2E }, { "del", 0x2E }, { "forwarddelete", 0x2E }, { "insert", 0x2D },
    { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 }, { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 }, { "page_up", 0x21 }, { "page_down", 0x22 }, { "menu", 0x5D }, { "apps", 0x5D }, { "printscreen", 0x2C }, { "capslock", 0x14 },
    { "numpad0", 0x60 }, { "numpad1", 0x61 }, { "numpad2", 0x62 }, { "numpad3", 0x63 }, { "numpad4", 0x64 }, { "numpad5", 0x65 }, { "numpad6", 0x66 }, { "numpad7", 0x67 }, { "numpad8", 0x68 }, { "numpad9", 0x69 },
    { "numpadmultiply", 0x6A }, { "numpadadd", 0x6B }, { "numpadsubtract", 0x6D }, { "numpaddecimal", 0x6E }, { "numpaddivide", 0x6F }, { "numpadenter", PAD_ENTER },
    { "mute", 0xAD }, { "volumedown", 0xAE }, { "volumeup", 0xAF }, { "nexttrack", 0xB0 }, { "previoustrack", 0xB1 }, { "playpause", 0xB3 } }; // sound and music: they belong to the whole computer
  static readonly Dictionary<string, int> MODS = new Dictionary<string, int> {
    // A Mac shortcut from the model means the same thing here: cmd is Ctrl, option is Alt.
    { "cmd", 0x11 }, { "command", 0x11 }, { "ctrl", 0x11 }, { "control", 0x11 }, { "alt", 0x12 }, { "option", 0x12 }, { "opt", 0x12 }, { "shift", 0x10 }, { "win", 0x5B }, { "windows", 0x5B }, { "super", 0x5B }, { "meta", 0x5B } };
  static readonly Dictionary<string, string> SIGNS = new Dictionary<string, string> { { "comma", "," }, { "period", "." }, { "slash", "/" }, { "equals", "=" }, { "equal", "=" }, { "hyphen", "-" }, { "numpadequal", "=" } }; // the number pad of a PC has no = of its own
  static void Combo(string combo, List<int> mods, out int key) {
    string c = combo.Trim().ToLowerInvariant(); key = 0;
    List<string> parts = new List<string>();
    if (c == "+" || c.EndsWith("++")) { parts.AddRange(c.TrimEnd('+').Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries)); parts.Add("+"); }
    else parts.AddRange(c.Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries));
    if (parts.Count == 2 && (parts[0] == "cmd" || parts[0] == "command") && parts[1].Trim() == "tab") parts[0] = "alt";
    for (int i = 0; i < parts.Count; i++) {
      string p = parts[i].Trim(), sign; int v; if (SIGNS.TryGetValue(p, out sign)) p = sign;
      if (MODS.TryGetValue(p, out v)) { if (i == parts.Count - 1 && v == 0x5B && parts.Count == 1) key = v; else if (!mods.Contains(v)) mods.Add(v); continue; }
      if (key != 0) throw new HelperError("bad_key", "more than one key in \"" + combo + "\"");
      // The key of a digit is the same everywhere; on French or Czech keyboards the layout would add the Shift that types it, and Ctrl+Shift+1 is another shortcut than Ctrl+1.
      if (mods.Count > 0 && p.Length == 1 && p[0] >= '0' && p[0] <= '9') { key = p[0]; continue; }
      if (VK.TryGetValue(p, out v)) key = v;
      else if (p.Length > 1 && p[0] == 'f' && int.TryParse(p.Substring(1), out v) && v >= 1 && v <= 24) key = 0x6F + v;
      else if (p == "plus" || p == "minus" || p.Length == 1) {
        short k = Native.VkKeyScan(p == "plus" ? '+' : p == "minus" ? '-' : p[0]); if (k == -1 && p.Length == 1 && (p[0] >= 'a' && p[0] <= 'z' || p[0] >= '0' && p[0] <= '9')) k = (short)char.ToUpperInvariant(p[0]); // a layout without Latin letters keeps the Latin key codes: Ctrl+C is the C key there too
        if (k == -1) throw new HelperError("bad_key", "no key for \"" + p + "\" on this keyboard");
        key = k & 0xFF; int st = (k >> 8) & 0xFF; if ((st & 1) != 0 && !mods.Contains(0x10)) mods.Add(0x10); if ((st & 6) == 6) { if (!mods.Contains(0x11)) mods.Add(0x11); if (!mods.Contains(0x12)) mods.Add(0x12); }
      } else throw new HelperError("bad_key", "unknown key \"" + p + "\"");
    }
    if (key == 0 && mods.Count == 1) { key = mods[0]; mods.Clear(); } // Shift, Alt or Ctrl by itself, as a game wants it held
    if (key == 0) throw new HelperError("bad_key", "no key in \"" + combo + "\"");
  }
  static Dictionary<string, object> Key(Dictionary<string, object> r) {
    List<int> mods = new List<int>(); int key, pid = (int)Num(r, "pid", 0), hold = (int)Clamp(Num(r, "holdMs", 0), 0, 10000); Combo(Str(r, "combo"), mods, out key);
    if (pid > 0) {
      if (mods.Count > 0) throw new HelperError("bg_modifier", "a shortcut cannot be posted to a background window on Windows");
      IntPtr h = Focused(pid); Native.PostMessage(h, 0x100, new IntPtr(key & 0xFF), IntPtr.Zero); if (hold > 30) Stay(0, 0, hold, false); else if (hold > 0) Thread.Sleep(hold); Native.PostMessage(h, 0x101, new IntPtr(key & 0xFF), IntPtr.Zero);
      Mark(); return D("ok", true, "via", "post-message");
    }
    Reachable(Native.GetForegroundWindow()); if (!mods.Contains(0x5B) && key != 0x5B && !(mods.Contains(0x12) && key == 0x09)) Awake(); // the shortcuts of Windows itself need no app
    // Held for long it comes up as soon as it is called off. Not a tap: a reflex presses its keys from a thread of its own, while the next request may be there already.
    try { foreach (int m in mods) Press(KeyInput(m, false)); Press(KeyInput(key, false)); if (hold > 30) Stay(0, 0, hold, false); else Thread.Sleep(Math.Max(8, hold)); }
    finally { LetGo(key); mods.Reverse(); foreach (int m in mods) LetGo(m); Mark(); }
    allMarked = key == 0x41 && mods.Count == 1 && mods[0] == 0x11;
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
  static readonly AutoResetEvent soon = new AutoResetEvent(false); // a picture is wanted soon: take it while the caller is still busy
  static long goodUntil = 0; // until then the picture of `Settle` belongs to the controls it read
  static bool watching = false; static int watchRun = 0; static double fps = 15, scale = 1, maxSide = 0;
  static bool hasCrop; static Rectangle crop, area; static IntPtr memDc, dib, oldObj, bits;
  static ulong hash; static byte[] luma; static long frames, changeFrame, changeAt, frameAt, takenAt, keptAt; static int changedCells; static string watchError = "";
  static Rectangle MonitorRect(IntPtr m) { Native.MONITORINFO i = new Native.MONITORINFO(); i.cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO)); Native.GetMonitorInfo(m, ref i); return Rectangle.FromLTRB(i.rcMonitor.L, i.rcMonitor.T, i.rcMonitor.R, i.rcMonitor.B); }
  static readonly string[] HANDS = { "click", "drag", "scroll", "turn", "type", "key", "paste", "activate", "open", "react_start" };
  static readonly object darkLock = new object(); static long darkAt = -1000; static string darkWas = "";
  /// "locked"; "prompt" while Windows asks for a permission on a screen of its own, which no program can see; "" when it can be seen. Asked at most five times a second.
  static string Dark() {
    lock (darkLock) {
      long t = clock.ElapsedMilliseconds; if (t - darkAt < 200) return darkWas; string s = "";
      try { IntPtr buf; int n; if (Native.WTSQuerySessionInformation(IntPtr.Zero, -1, 25, out buf, out n)) { if (n >= 20 && Marshal.ReadInt32(buf, 0) == 1 && Marshal.ReadInt32(buf, 16) == 0) s = "locked"; Native.WTSFreeMemory(buf); } } catch (Exception) { } // WTSSessionInfoEx, its SessionFlags: 0 locked, 1 not
      if (s.Length == 0) { IntPtr d = Native.OpenInputDesktop(0, false, 1); if (d == IntPtr.Zero) s = "prompt"; else Native.CloseDesktop(d); }
      darkWas = s; darkAt = t; return s;
    }
  }
  /// There is nothing to see: whatever was seen before is forgotten, and the first picture afterwards is a new one. Under the lock of `watch`.
  static void Blind(string why) { watchError = why; hash = 0; luma = null; goodUntil = 0; looks.Clear(); given.Clear(); Diary.Forget(clock.ElapsedMilliseconds); ReactEnd("the picture of the screen ended"); }

  // ---------------------------------------------------------------- windows that stay hidden
  // `hide` of `watch_start` names programs by their file name without ".exe": password managers. Where a window of theirs can be seen in
  // the picture is black in it and left out of its shapes and of the diary. It is found out before and after each picture is taken,
  // because by the time somebody asks for it the window can have moved or gone. Everything here is under the lock of `watch`.
  static class Veil {
    static string[] starts = new string[0]; static readonly Dictionary<IntPtr, KeyValuePair<uint, string>> kinds = new Dictionary<IntPtr, KeyValuePair<uint, string>>(); // window -> its process, and the program's name when it stays hidden
    static Dictionary<IntPtr, Rectangle> boxes = new Dictionary<IntPtr, Rectangle>(); static readonly List<KeyValuePair<long, Rectangle>> trail = new List<KeyValuePair<long, Rectangle>>(); // where one stood a moment ago: Windows still draws it there while it moves, closes or shrinks
    public static List<Rectangle> places = new List<Rectangle>(); public static List<string> names = new List<string>(); // in the picture that is kept, in points of the screen
    public static void Begin(Dictionary<string, object> r) {
      List<string> l = new List<string>(); IEnumerable e = Get(r, "hide") as IEnumerable; if (e != null && !(e is string)) foreach (object o in e) { string s = o as string; if (!string.IsNullOrEmpty(s)) l.Add(s.ToLowerInvariant()); }
      starts = l.ToArray(); kinds.Clear(); boxes.Clear(); trail.Clear(); places = new List<Rectangle>(); names = new List<string>();
    }
    /// "keepass" is meant with everything that goes on with a dot, a line or a number, not "keepassxc".
    public static bool Belongs(string file, string[] starts) {
      if (file.EndsWith(".exe")) file = file.Substring(0, file.Length - 4);
      foreach (string s in starts) if (file == s || (file.StartsWith(s, StringComparison.Ordinal) && !char.IsLetter(file[s.Length]))) return true; return false;
    }
    static string KindOf(IntPtr h, uint pid) {
      KeyValuePair<uint, string> k; if (kinds.TryGetValue(h, out k) && k.Key == pid) return k.Value;
      uint real = RealPid(h); string[] a = ProcOf(real); string name = Belongs(a[1], starts) ? (a[0].Length > 0 ? a[0] : "a password manager") : "";
      if (kinds.Count > 4000) kinds.Clear(); if (a[1].Length > 0 && (name.Length > 0 || real != pid || ClassOf(h) != "ApplicationFrameWindow")) kinds[h] = new KeyValuePair<uint, string>(pid, name); // a Store app's frame that has no app in it yet is asked again
      return name;
    }
    /// What of `box` can be seen with the windows `over` it. Their round corners let through what lies behind.
    public static List<Rectangle> Uncovered(Rectangle box, List<Rectangle> over, double unit) {
      List<Rectangle> left = new List<Rectangle>(); left.Add(box); int a = (int)Math.Ceiling(12 * unit), b = (int)Math.Ceiling(4 * unit);
      foreach (Rectangle o in over) {
        if (!o.IntersectsWith(box)) continue;
        for (int pass = 0; pass < 3; pass++) {
          Rectangle cut = Rectangle.Inflate(o, pass == 0 ? 0 : pass == 1 ? -a : -b, pass == 0 ? -a : pass == 1 ? 0 : -b); if (cut.Width <= 0 || cut.Height <= 0) continue; List<Rectangle> next = new List<Rectangle>();
          foreach (Rectangle q in left) {
            Rectangle i = Rectangle.Intersect(q, cut); if (i.Width <= 0 || i.Height <= 0) { next.Add(q); continue; }
            if (i.Top > q.Top) next.Add(Rectangle.FromLTRB(q.Left, q.Top, q.Right, i.Top)); if (q.Bottom > i.Bottom) next.Add(Rectangle.FromLTRB(q.Left, i.Bottom, q.Right, q.Bottom));
            if (i.Left > q.Left) next.Add(Rectangle.FromLTRB(q.Left, i.Top, i.Left, i.Bottom)); if (q.Right > i.Right) next.Add(Rectangle.FromLTRB(i.Right, i.Top, q.Right, i.Bottom));
          }
          left = next;
        }
        if (left.Count > 300) { left.Clear(); left.Add(box); return left; }
      }
      return left;
    }
    /// Where they are just now. Nothing but the windows' numbers is asked for as long as there is none of them.
    public static void Look(long t) {
      if (starts.Length == 0) return; List<IntPtr> all = new List<IntPtr>(); List<string> whose = new List<string>(); bool some = false;
      Native.EnumWindows(delegate (IntPtr h, IntPtr x) { if (Native.IsWindowVisible(h)) { string n = KindOf(h, PidOf(h)); if (n.Length > 0) some = true; all.Add(h); whose.Add(n); } return true; }, IntPtr.Zero);
      List<Rectangle> found = new List<Rectangle>(); List<string> said = new List<string>(); Dictionary<IntPtr, Rectangle> next = new Dictionary<IntPtr, Rectangle>();
      if (some) {
        double unit = Dots(); List<Rectangle> over = new List<Rectangle>(); int seen = 0;
        for (int i = 0; i < all.Count; i++) {
          if (whose[i].Length == 0 || Native.IsIconic(all[i]) || Cloaked(all[i])) continue; Native.RECT r = RectOf(all[i]); Rectangle box = Rectangle.FromLTRB(r.L, r.T, r.R, r.B); if (box.Width <= 0 || box.Height <= 0) continue;
          for (; seen < i; seen++) { // the windows over it that are certainly in the picture and not clear
            IntPtr h = all[seen]; int ex = Native.GetWindowLong(h, -20); uint away; if (whose[seen].Length > 0 || (ex & 0x80020) != 0 || Native.IsIconic(h) || Cloaked(h) || (Native.GetWindowDisplayAffinity(h, out away) && away != 0)) continue;
            Native.RECT o = RectOf(h); if (o.R - o.L > 40 && o.B - o.T > 40) over.Add(Rectangle.FromLTRB(o.L, o.T, o.R, o.B));
          }
          next[all[i]] = box; foreach (Rectangle q in Uncovered(box, over, unit)) { found.Add(q); if (Math.Min(q.Width, q.Height) >= 30 * unit && !said.Contains(whose[i])) said.Add(whose[i]); }
        }
      }
      trail.RemoveAll(delegate (KeyValuePair<long, Rectangle> k) { return k.Key < t; });
      foreach (KeyValuePair<IntPtr, Rectangle> was in boxes) { Rectangle is_; if (!next.TryGetValue(was.Key, out is_)) trail.Add(new KeyValuePair<long, Rectangle>(t + 400, was.Value)); else if (is_ != was.Value) trail.Add(new KeyValuePair<long, Rectangle>(t + 400, Rectangle.Inflate(Rectangle.Union(is_, was.Value), 20, 20))); }
      boxes = next; foreach (KeyValuePair<long, Rectangle> k in trail) found.Add(k.Value); places = found; names = said;
    }
    public static bool Touches(Rectangle r) { foreach (Rectangle p in places) if (p.IntersectsWith(r)) return true; return false; }
    /// Does most of it lie in a window that stays hidden?
    public static bool Holds(Rectangle r) { return Holds(r, places); }
    static bool Holds(Rectangle r, List<Rectangle> places) { long a = 0; foreach (Rectangle p in places) { Rectangle i = Rectangle.Intersect(p, r); if (i.Width > 0 && i.Height > 0) a += (long)i.Width * i.Height; } return a * 2 > (long)r.Width * r.Height; }
    public static bool Holds(object shape) { return Holds(shape, places); }
    public static bool Holds(object shape, List<Rectangle> places) { Dictionary<string, object> d = shape as Dictionary<string, object>; return places.Count > 0 && d != null && Holds(new Rectangle((int)Num(d, "x", 0), (int)Num(d, "y", 0), (int)Num(d, "w", 0), (int)Num(d, "h", 0)), places); }
  }
  // ---------------------------------------------------------------- which screen
  // With two or more displays the person can give SwoopDive one of them. `screens` tells which there are; `display` of `watch_start` names one by its
  // key, and the pictures are of that one then, whatever window lies in front; `to_screen` brings the window of a program there. All places are pixels
  // of the desk that all displays make up: the main one begins at 0, 0, one to its left has negative x, and each may have another scale.
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MONITORINFOEX { public int cbSize; public Native.RECT rcMonitor; public Native.RECT rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct DISPLAYDEVICE { public int cb; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString; public uint StateFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey; }
  delegate bool MonitorProc(IntPtr m, IntPtr dc, IntPtr box, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc p, IntPtr l);
  [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfoEx(IntPtr m, ref MONITORINFOEX i);
  [DllImport("user32.dll", EntryPoint = "EnumDisplayDevicesW", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevices(string device, uint n, ref DISPLAYDEVICE d, uint f);
  [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr m, int kind, out uint x, out uint y);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  class Display { public IntPtr at; public Rectangle box, work; public bool main; public string key = "", name = ""; public double scale = 1; }
  static List<Display> Displays() {
    List<Display> l = new List<Display>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr m, IntPtr dc, IntPtr box, IntPtr x) {
      MONITORINFOEX i = new MONITORINFOEX(); i.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX)); if (!GetMonitorInfoEx(m, ref i)) return true;
      Display d = new Display(); d.at = m; d.main = (i.dwFlags & 1) != 0; d.key = i.szDevice;
      d.box = Rectangle.FromLTRB(i.rcMonitor.L, i.rcMonitor.T, i.rcMonitor.R, i.rcMonitor.B); d.work = Rectangle.FromLTRB(i.rcWork.L, i.rcWork.T, i.rcWork.R, i.rcWork.B);
      DISPLAYDEVICE v = new DISPLAYDEVICE(); v.cb = Marshal.SizeOf(typeof(DISPLAYDEVICE));
      if (EnumDisplayDevices(i.szDevice, 0, ref v, 1)) { if (!string.IsNullOrEmpty(v.DeviceID)) d.key = v.DeviceID; if (!string.IsNullOrEmpty(v.DeviceString) && v.DeviceString.IndexOf("PnP", StringComparison.OrdinalIgnoreCase) < 0) d.name = v.DeviceString; } // the key of the device itself: "DISPLAY2" can be another one after a restart
      uint px = 96, py = 96; try { if (GetDpiForMonitor(m, 0, out px, out py) == 0 && px > 0) d.scale = px / 96.0; } catch (Exception) { }
      l.Add(d); return true;
    }, IntPtr.Zero);
    return l;
  }
  static Dictionary<string, object> Screens() {
    List<object> l = new List<object>();
    foreach (Display d in Displays()) l.Add(D("key", d.key, "name", d.name, "main", d.main, "x", d.box.X, "y", d.box.Y, "w", d.box.Width, "h", d.box.Height, "scale", d.scale));
    return D("ok", true, "screens", l);
  }
  static string onDisplay = ""; static IntPtr displayAt = IntPtr.Zero; static long displayAsked = -10000;
  /// Where the display lies that the person has chosen. False: none is chosen, or it is not there any more. Under the lock of `watch`.
  static bool Chosen(out Rectangle box) {
    box = Rectangle.Empty; if (onDisplay.Length == 0) return false;
    if (displayAt != IntPtr.Zero) { MONITORINFOEX i = new MONITORINFOEX(); i.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX)); if (GetMonitorInfoEx(displayAt, ref i)) { box = Rectangle.FromLTRB(i.rcMonitor.L, i.rcMonitor.T, i.rcMonitor.R, i.rcMonitor.B); if (box.Width >= 40 && box.Height >= 40) return true; } }
    long t = clock.ElapsedMilliseconds; if (t - displayAsked < 500) return false; displayAsked = t; displayAt = IntPtr.Zero;
    foreach (Display d in Displays()) if (d.key == onDisplay) { displayAt = d.at; box = d.box; return true; }
    return false;
  }
  static bool LiesOn(IntPtr h, Rectangle box) { Native.RECT b = RectOf(h); return !Native.IsIconic(h) && box.Contains((b.L + b.R) / 2, (b.T + b.B) / 2); }
  /// Brings the window of a program to a display: as large as it is, or as large as fits there; one that filled its display fills that one. Says where it is then.
  static Dictionary<string, object> ToScreen(Dictionary<string, object> r) {
    string key = Str(r, "display"); Display to = null; foreach (Display d in Displays()) if (d.key == key) to = d;
    if (to == null) throw new HelperError("no_display", "that screen is not there any more");
    string app = Str(r, "app"); IntPtr h = app.Trim().Length == 0 ? IntPtr.Zero : WindowOf(app); if (h == IntPtr.Zero) return D("ok", true, "moved", false, "there", false);
    if (LiesOn(h, to.box)) return D("ok", true, "moved", false, "there", true);
    bool full = IsZoomed(h); if (full || Native.IsIconic(h)) { Native.ShowWindowAsync(h, 9); for (int i = 0; i < 20 && (IsZoomed(h) || Native.IsIconic(h)); i++) Thread.Sleep(15); }
    Native.RECT b = RectOf(h); int w = Math.Min(b.R - b.L, to.work.Width), t = Math.Min(b.B - b.T, to.work.Height);
    Native.SetWindowPos(h, IntPtr.Zero, to.work.X + (to.work.Width - w) / 2, to.work.Y + (to.work.Height - t) / 2, w, t, 0x4 | 0x10 | 0x4000); // its place in the pile and the keyboard stay as they are; a program that hangs is not waited for
    bool there = false; for (int i = 0; i < 20 && !there; i++) { Thread.Sleep(25); there = LiesOn(h, to.box); }
    if (full && there) Native.ShowWindowAsync(h, 3);
    return D("ok", true, "moved", there, "there", there);
  }
  static Rectangle WhereNow() {
    if (hasCrop) { Native.POINT c; c.X = crop.X + crop.Width / 2; c.Y = crop.Y + crop.Height / 2; Rectangle m = Rectangle.Intersect(crop, MonitorRect(Native.MonitorFromPoint(c, 2))); return m.Width >= 40 && m.Height >= 40 ? m : crop; }
    Rectangle given1; if (Chosen(out given1)) return given1;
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
    string dark = Dark(); if (dark.Length > 0) { takenAt = now; if (watchError.Length == 0 || luma != null) Blind(dark == "locked" ? "the screen is locked" : "Windows asks for a permission"); return; }
    Veil.Look(now); List<Rectangle> before = Veil.places;
    IntPtr screen = Native.GetDC(IntPtr.Zero); bool ok;
    try { ok = Native.BitBlt(memDc, 0, 0, a.Width, a.Height, screen, a.X, a.Y, 0x00CC0020); } finally { Native.ReleaseDC(IntPtr.Zero, screen); }
    takenAt = now;
    if (!ok) { Blind("Windows gives no picture of the screen right now"); return; }
    watchError = ""; Veil.Look(clock.ElapsedMilliseconds); foreach (Rectangle q in before) if (!Veil.places.Contains(q)) Veil.places.Add(q);
    ulong h = 14695981039346656037UL; int pairs = a.Width / 2; byte* p0 = (byte*)bits; int stride = a.Width * 4;
    for (int y = 0; y < a.Height; y++) { ulong* q = (ulong*)(p0 + (long)y * stride); for (int x = 0; x < pairs; x++) h = (h ^ q[x]) * 1099511628211UL; if ((a.Width & 1) != 0) h = (h ^ *(uint*)(p0 + (long)y * stride + stride - 4)) * 1099511628211UL; }
    if (h == hash && luma != null && !elsewhere) return;
    hash = h; frames++; frameAt = now; keptAt = NowMs(); if (Diary.on) Diary.See(p0, a.Width, a.Height, now); Movers.See(p0, a, Ms());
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
        onDisplay = Str(r, "display"); displayAt = IntPtr.Zero; displayAsked = -10000;
        frames = changeFrame = 0; takenAt = 0; changedCells = 0; luma = null; hash = 0; watchError = ""; Veil.Begin(r); changeAt = clock.ElapsedMilliseconds; watching = true; Native.timeBeginPeriod(1); // waits of 8 ms are 8 ms and not 16, as long as a job runs
        int run = ++watchRun;
        try { Grab(0); } catch (Exception) { watching = false; throw; }
        if (frames == 0) { watching = false; throw new HelperError(Dark().Length > 0 ? "locked" : "capture", watchError); }
        Thread t = new Thread(delegate () { Dpi(); while (true) { bool asked = soon.WaitOne((int)(1000 / Math.Min(fps, 8))); lock (watch) { if (!watching || run != watchRun) return; if (!asked && clock.ElapsedMilliseconds - pieceAt < 400) continue; /* a part is followed: the whole can wait */ try { Grab(asked ? 16 : 60); } catch (Exception e) { watchError = e.Message; } } } });
        t.IsBackground = true; t.Start();
      }
      return D("ok", true, "fps", fps, "width", area.Width, "height", area.Height, "pointsWidth", area.Width, "pointsHeight", area.Height, "originX", area.X, "originY", area.Y, "scope", hasCrop ? "window" : "display");
    }
  }
  static void WatchStop() { ReactEnd("the job ended"); HandOff(); lock (watch) { if (eye != null) eye.Dispose(); eye = null; Movers.Clear(); if (watching) Native.timeEndPeriod(1); watching = false; goodUntil = 0; watchRun++; FreeBits(); NoPiece(); takenAt = 0; looks.Clear(); given.Clear(); Diary.Off(); } }
  /// What the last pictures handed out looked like, every second pixel in grey: enough to tell whether a spot still looks the same.
  class Seen { public long id; public byte[] grey; public Rectangle area; }
  static readonly List<Seen> looks = new List<Seen>();
  static unsafe byte Grey(byte* p, int stride, int x, int y) { byte* c = p + (long)y * stride + x * 4; return (byte)((c[0] * 29 + c[1] * 150 + c[2] * 77) >> 8); }
  static unsafe void Remember() {
    if (looks.Count > 0 && looks[looks.Count - 1].id == frames) return;
    int w = area.Width / 2, h = area.Height / 2, stride = area.Width * 4; byte* p = (byte*)bits; Seen s = new Seen(); s.id = frames; s.area = area; s.grey = new byte[w * h];
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) s.grey[y * w + x] = Grey(p, stride, x * 2, y * 2);
    looks.Add(s); if (looks.Count > 6) looks.RemoveAt(0);
    int size = area.Width * area.Height * 4; Given g = given.Count >= 2 ? given[0] : new Given(); if (given.Count >= 2) given.RemoveAt(0); if (g.px == null || g.px.Length != size) g.px = new byte[size]; // the older one's memory is used again: it is 8 to 33 MB each time
    Marshal.Copy(bits, g.px, 0, size); g.id = frames; g.area = area; given.Add(g);
  }
  /// `patch` {x, y, w, h, frame}: how much of that spot looks different now than in the picture with that id, 0 to 1.
  static unsafe Dictionary<string, object> Patch(Dictionary<string, object> r) {
    lock (watch) {
      if (!watching) return D("ok", true, "known", false);
      Grab(40); long id = (long)Num(r, "frame", -1); if (id == frames) return D("ok", true, "known", true, "diff", 0.0, "frameId", id);
      Seen s = looks.Find(delegate (Seen q) { return q.id == id; }); if (s == null || s.area != area) return D("ok", true, "known", false);
      int w = area.Width / 2, h = area.Height / 2, x0 = (int)Clamp((Num(r, "x", 0) - area.X) / 2, 0, w), y0 = (int)Clamp((Num(r, "y", 0) - area.Y) / 2, 0, h), x1 = (int)Math.Min(w, x0 + Math.Max(2, Num(r, "w", 0) / 2)), y1 = (int)Math.Min(h, y0 + Math.Max(2, Num(r, "h", 0) / 2)), n = 0, off = 0, stride = area.Width * 4; byte* p = (byte*)bits;
      for (int y = y0; y < y1; y++) for (int x = x0; x < x1; x++) { n++; if (Math.Abs(Grey(p, stride, x * 2, y * 2) - s.grey[y * w + x]) > 28) off++; }
      return n == 0 ? D("ok", true, "known", false) : D("ok", true, "known", true, "diff", (double)off / n, "frameId", frames);
    }
  }
  // ---------------------------------------------------------------- the diary
  // Between two looks of the AI the screen goes on: a light goes on and off, a color stands there for a second. Each small cell of the
  // screen remembers when it changed last, so when something changes it is known how long that which stood there had stood. `diary` tells
  // what came and went since the last screen that was told, oldest first. The same as on the Mac, only that the words come
  // from the programs themselves (`Names`): Windows PowerShell has no reader of pictures. In memory only, for a moment only; everything here is under the lock of `watch`.
  class Came { public int x0, y0, x1, y1; public long began, ended; public int[] color; public bool told; }
  static class Diary {
    public static bool on = false; static byte[] cells, old; static long[] last; static int gw = 0, gh = 0, pw = 0, ph = 0; static long since = 0; static List<Came> events = new List<Came>(); static Rectangle home = Rectangle.Empty; // home: the window it is about; old: the picture before this one
    const int SHORT = 120; // what stands for less than that is a movement, nothing that came and went
    public static void Forget(long t) { if (on) { cells = null; old = null; Clear(t); } }
    static void Clear(long t) { events.Clear(); Names.Forget(); since = t; if (last != null) for (int i = 0; i < last.Length; i++) last[i] = t; }
    public static void Off() { on = false; events.Clear(); Names.Forget(); cells = null; old = null; last = null; home = Rectangle.Empty; }
    /// What most of a box looks like.
    static unsafe int[] Ground(byte* p, int stride, int x0, int y0, int x1, int y1) {
      Dictionary<int, int[]> many = new Dictionary<int, int[]>(); int sx = Math.Max(1, (x1 - x0) / 24), sy = Math.Max(1, (y1 - y0) / 16); int[] top = null;
      for (int y = y0; y <= y1; y += sy) for (int x = x0; x <= x1; x += sx) { byte* c = p + (long)y * stride + x * 4; int k = (c[2] >> 5) << 6 | (c[1] >> 5) << 3 | c[0] >> 5; int[] m; if (!many.TryGetValue(k, out m)) many[k] = m = new int[4]; m[0]++; m[1] += c[2]; m[2] += c[1]; m[3] += c[0]; if (top == null || m[0] > top[0]) top = m; }
      return top == null ? new int[] { 0, 0, 0 } : new int[] { top[1] / top[0], top[2] / top[0], top[3] / top[0] };
    }
    /// A new picture. Called by `Grab` for each one that is different from the one before.
    public static unsafe void See(byte* p, int w, int h, long t) {
      int c = Math.Max(8, w / 120), nw = w / c, nh = h / c, stride = w * 4, q = Math.Max(1, c / 4); if (nw < 4 || nh < 4) return; byte[] now = new byte[nw * nh * 3];
      for (int gy = 0; gy < nh; gy++) for (int gx = 0; gx < nw; gx++) {
        int r = 0, g = 0, b = 0, n = 0; for (int y = gy * c + q / 2; y < (gy + 1) * c; y += q) for (int x = gx * c + q / 2; x < (gx + 1) * c; x += q) { byte* a = p + (long)y * stride + x * 4; b += a[0]; g += a[1]; r += a[2]; n++; }
        int k = (gy * nw + gx) * 3; now[k] = (byte)(r / n); now[k + 1] = (byte)(g / n); now[k + 2] = (byte)(b / n);
      }
      bool same = cells != null && old != null && pw == w && ph == h && old.Length == stride * h; byte[] was = cells; cells = now; gw = nw; gh = nh; pw = w; ph = h;
      if (!same) { last = new long[nw * nh]; Clear(t); } else Compare(p, was, now, w, h, c, t);
      if (old == null || old.Length != stride * h) old = new byte[stride * h]; Marshal.Copy(new IntPtr(p), old, 0, old.Length);
    }
    static unsafe void Compare(byte* p, byte[] was, byte[] now, int w, int h, int c, long t) {
      bool[] mark = new bool[gw * gh]; int some = 0; for (int k = 0; k < mark.Length; k++) { int j = k * 3; if (Math.Abs(was[j] - now[j]) + Math.Abs(was[j + 1] - now[j + 1]) + Math.Abs(was[j + 2] - now[j + 2]) > 24) { mark[k] = true; some++; } }
      if (some == 0) return; int there = 0, room = 0;
      for (int y = Math.Max(0, home.Top / c); y < Math.Min(gh, home.Bottom / c); y++) for (int x = Math.Max(0, home.Left / c); x < Math.Min(gw, home.Right / c); x++) { room++; if (mark[y * gw + x]) there++; }
      if (some * 3 > mark.Length || (room > 0 && there * 5 > room * 2)) { Clear(t); return; } // another page: what was before belongs to that one
      Stack<int> todo = new Stack<int>(); int found = 0;
      for (int k = 0; k < mark.Length; k++) {
        if (!mark[k]) continue; int x0 = gw, x1 = 0, y0 = gh, y1 = 0; List<int> mine = new List<int>(); mark[k] = false; todo.Push(k);
        while (todo.Count > 0) {
          int i = todo.Pop(), x = i % gw, y = i / gw; mine.Add(i); x0 = Math.Min(x0, x); x1 = Math.Max(x1, x); y0 = Math.Min(y0, y); y1 = Math.Max(y1, y);
          for (int dy = -1; dy <= 1; dy++) for (int dx = -2; dx <= 2; dx++) { int a = x + dx, b = y + dy; if (a >= 0 && b >= 0 && a < gw && b < gh && mark[b * gw + a]) { mark[b * gw + a] = false; todo.Push(b * gw + a); } }
        }
        List<long> times = new List<long>(); foreach (int i in mine) { times.Add(last[i]); last[i] = t; } times.Sort(); long stood = times[times.Count / 2];
        if (++found <= 60 && (x1 - x0 + 1) * (y1 - y0 + 1) * 8 < mark.Length) { Rectangle part = new Rectangle(area.X + x0 * c, area.Y + y0 * c, (x1 - x0 + 1) * c, (y1 - y0 + 1) * c); if ((home.Width <= 0 || home.IntersectsWith(new Rectangle(x0 * c, y0 * c, part.Width, part.Height))) && !Veil.Touches(part)) Names.Want(part, t); }
        if (found <= 60 && t - stood >= SHORT) fixed (byte* o = old) Note(p, o, w, Math.Max(0, x0 * c - 2), Math.Max(0, y0 * c - 2), Math.Min(w - 1, (x1 + 1) * c + 1), Math.Min(h - 1, (y1 + 1) * c + 1), stood, t);
      }
    }
    static unsafe void Note(byte* p, byte* o, int w, int a0, int b0, int a1, int b1, long began, long t) {
      bool told = began < since; if (told && t - began > 5000) return; // it stood on the screen that was told: only of use where one light follows the other
      int x0 = a1, x1 = a0, y0 = b1, y1 = b0, s = (a1 - a0) * (b1 - b0) > 60000 ? 3 : 1, stride = w * 4; // exactly where it changed: the caret that blinks in a field is thinner than any sign
      for (int y = b0; y <= b1; y += s) { byte* a = p + (long)y * stride + a0 * 4; byte* b = o + (long)y * stride + a0 * 4; for (int x = a0; x <= a1; x += s, a += 4 * s, b += 4 * s) if (Math.Abs(a[0] - b[0]) + Math.Abs(a[1] - b[1]) + Math.Abs(a[2] - b[2]) > 60) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
      if (x1 - x0 < 5 || y1 - y0 < 5 || Veil.Touches(new Rectangle(area.X + x0 - 4, area.Y + y0 - 4, x1 - x0 + 8, y1 - y0 + 8))) return; Came e = new Came(); e.x0 = x0; e.y0 = y0; e.x1 = x1; e.y1 = y1; e.began = began; e.ended = t; e.told = told; e.color = Ground(o, stride, x0, y0, x1, y1); events.Add(e); if (events.Count > 200) events.RemoveRange(0, events.Count - 200);
    }
    static Rectangle Box(object o) { Dictionary<string, object> d = o as Dictionary<string, object>; return d == null ? Rectangle.Empty : new Rectangle((int)Num(d, "x", 0), (int)Num(d, "y", 0), (int)Num(d, "w", 0), (int)Num(d, "h", 0)); }
    /// `mark`: this screen is told now; what comes and goes from here on belongs to the next one. `ago`: so many ms ago its reading began.
    public static unsafe Dictionary<string, object> Tell(Dictionary<string, object> r) {
      lock (watch) {
        List<object> res = new List<object>(); long t = clock.ElapsedMilliseconds; if (!watching || bits == IntPtr.Zero) return D("ok", true, "events", res.ToArray());
        Rectangle about = Box(Get(r, "area")); if (about.Width > 0) home = new Rectangle(about.X - area.X, about.Y - area.Y, about.Width, about.Height);
        if (!on) { on = true; cells = null; See((byte*)bits, area.Width, area.Height, t); return D("ok", true, "events", res.ToArray()); }
        List<Rectangle> masks = new List<Rectangle>(); IEnumerable hidden = Get(r, "mask") as IEnumerable; if (hidden != null) foreach (object m in hidden) masks.Add(Box(m));
        if (old != null) fixed (byte* p = old) foreach (Came e in events) {
          Rectangle b = new Rectangle(area.X + e.x0, area.Y + e.y0, e.x1 - e.x0, e.y1 - e.y0); if (masks.Exists(delegate (Rectangle m) { return m.IntersectsWith(b); }) || (about.Width > 0 && !about.Contains(b.X + b.Width / 2, b.Y + b.Height / 2))) continue;
          Dictionary<string, object> d = D("x", b.X, "y", b.Y, "w", b.Width, "h", b.Height, "ms", e.ended - e.began, "ago", t - e.ended, "color", e.color, "now", Ground(p, pw * 4, e.x0, e.y0, Math.Min(pw - 1, e.x1), Math.Min(ph - 1, e.y1))); if (e.told) d["told"] = true; res.Add(d);
        }
        long now = Yes(r, "mark") ? t - (long)Clamp(Num(r, "ago", 0), 0, 3000) : 0;
        if (old != null) fixed (byte* p = old) foreach (Word e in Names.Gone(since, now)) {
          Rectangle b = e.at, q = Rectangle.Intersect(b, area); if (q.Width <= 0 || q.Height <= 0 || masks.Exists(delegate (Rectangle m) { return m.IntersectsWith(b); }) || (about.Width > 0 && !about.Contains(b.X + b.Width / 2, b.Y + b.Height / 2))) continue;
          int[] ground = Ground(p, pw * 4, q.X - area.X, q.Y - area.Y, Math.Min(pw, q.Right - area.X) - 1, Math.Min(ph, q.Bottom - area.Y) - 1); Dictionary<string, object> d = D("x", b.X, "y", b.Y, "w", b.Width, "h", b.Height, "ms", e.over - e.first, "ago", Math.Max(0, t - e.over), "color", ground, "now", ground, "text", e.said); if (e.told) d["told"] = true; res.Add(d);
        }
        if (res.Count > 80) res.RemoveRange(0, res.Count - 80); if (now > 0) { events.Clear(); since = now; }
        return D("ok", true, "events", res.ToArray());
      }
    }
  }
  // ---------------------------------------------------------------- what stood there for a moment, in words
  // To the diary a card that turns back, or a message that flashes up, is a change of color. So where something small has changed, the things
  // that stand there are asked for their names, a few times from then on: those the last reading knew, and whatever lies in the middle, which may
  // be new. When a name has gone before anybody read the screen, it is still known. A thread of its own does that, nobody waits for it, and it
  // makes way for a reading. Only names, never what stands in a field; in memory only, for a moment only.
  class Word { public Rectangle at; public string said; public long first, last, over; public bool told; } // over: when something else stood there; told: it was there when the screen was told
  static class Names {
    sealed class Known { public Rectangle at; public AutomationElement e; public string said; }
    class Place { public Rectangle at; public AutomationElement e; public int asks, turns; public long since, due, begun; }
    static readonly int[] PACE = { 25, 90, 200, 400, 800 }; // ms after a change: a program has its names ready a little later than its picture
    const int MOST = 12, SHORT = 120, LATE = 1600;
    static readonly System.Text.RegularExpressions.Regex HOLDS = new System.Text.RegularExpressions.Regex("^(Document|Window|Pane|Edit|ComboBox|ScrollBar|Thumb|Slider|Spinner|TitleBar|Menu|MenuBar|ToolBar|Tab|List|Tree|Table|DataGrid|Separator)$");
    static readonly List<Place> places = new List<Place>(); static readonly List<Word> words = new List<Word>(); static readonly List<KeyValuePair<Rectangle, long>> fresh = new List<KeyValuePair<Rectangle, long>>();
    static readonly AutoResetEvent some = new AutoResetEvent(false); static bool runs = false; static int reading = 0;
    static List<AutomationElement> read = null, told = null; static long readAt = 0; // the last reading, and the one of the screen that was told last
    static readonly List<KeyValuePair<List<AutomationElement>, long>> reads = new List<KeyValuePair<List<AutomationElement>, long>>(); static readonly List<Rectangle> moved = new List<Rectangle>(); // the readings since the screen was told, that one first; and what has changed since then
    public static void Forget() { lock (places) { places.Clear(); words.Clear(); fresh.Clear(); reads.Clear(); moved.Clear(); read = told = null; } }
    /// A reading begins, and is over: what it found is what stands there.
    public static void Reads(bool on) { if (on) Interlocked.Increment(ref reading); else Interlocked.Decrement(ref reading); }
    public static void Read(List<AutomationElement> els, long t) { if (Diary.on) lock (places) { read = els; readAt = t; reads.Add(new KeyValuePair<List<AutomationElement>, long>(els, t)); if (reads.Count > 6) reads.RemoveAt(1); } }
    /// Something has changed in this part of the screen.
    public static void Want(Rectangle box, long t) {
      lock (places) { if (moved.Count < 60) moved.Add(box); if (fresh.Count >= 24) return; fresh.Add(new KeyValuePair<Rectangle, long>(box, t)); if (!runs) { runs = true; Thread h = new Thread(Ask); h.SetApartmentState(ApartmentState.MTA); h.IsBackground = true; h.Start(); } }
      some.Set();
    }
    static Point Mid(Rectangle r) { return new Point(r.X + r.Width / 2, r.Y + r.Height / 2); }
    static long Area(Rectangle r) { return r.Width <= 0 || r.Height <= 0 ? 0 : (long)r.Width * r.Height; }
    static Rectangle BoxOf(AutomationElement e) { Dictionary<string, object> f = new Dictionary<string, object>(); return Frame(e, f) ? new Rectangle((int)f["x"], (int)f["y"], (int)f["w"], (int)f["h"]) : Rectangle.Empty; }
    static string NameOf(AutomationElement e) { return Is(Cached(e, AutomationElement.IsPasswordProperty)) ? "" : Clip((Cached(e, AutomationElement.NameProperty) as string ?? "").Trim(), 120); }
    static List<Known> Sorted(List<AutomationElement> els) {
      List<Known> l = new List<Known>(); if (els == null) return l; long most = Area(area) / 6;
      foreach (AutomationElement e in els) { if (e == null) continue; Rectangle r = BoxOf(e); if (Area(r) == 0 || Area(r) > most || HOLDS.IsMatch(RoleOf(e))) continue; Known k = new Known(); k.at = r; k.e = e; k.said = NameOf(e); if (k.said.Length > 0) l.Add(k); if (l.Count >= 1500) break; }
      return l;
    }
    /// Which things a changed part is about. What changes all the time is a film or a clock: it is left alone until it rests.
    static void Sort(Rectangle box, long t, List<Known> known, List<Known> before, long at) {
      List<Known> there = known.FindAll(delegate (Known k) { return Area(Rectangle.Intersect(k.at, box)) * 10 >= Math.Min(Area(k.at), Area(box)) * 4; }); bool middle = false; int n = 0;
      there.Sort(delegate (Known a, Known b) { return Area(Rectangle.Intersect(b.at, box)).CompareTo(Area(Rectangle.Intersect(a.at, box))); });
      foreach (Known k in there) {
        if (n++ >= 6) break; if (k.at.Contains(Mid(box))) middle = true; Point c = Mid(k.at); Word w = words.FindLast(delegate (Word q) { return q.over == 0 && q.at.Contains(c); });
        if (w == null || (w.said != k.said && w.last < at)) { w = new Word(); w.at = k.at; w.said = k.said; w.first = w.last = at; w.told = before.Exists(delegate (Known q) { return q.said == k.said && q.at.Contains(c); }); Add(w); } // what it was called until now
        Take(k.at, k.e, t);
      }
      if (!middle) Take(new Rectangle(Mid(box).X - 2, Mid(box).Y - 2, 4, 4), null, t);
    }
    static void Take(Rectangle at, AutomationElement e, long t) {
      Place p = places.Find(delegate (Place q) { return Math.Abs(q.at.X - at.X) <= 4 && Math.Abs(q.at.Y - at.Y) <= 4 && Math.Abs(q.at.Width - at.Width) <= 6 && Math.Abs(q.at.Height - at.Height) <= 6; });
      if (p == null) { if (places.Count >= MOST) { p = places.Find(delegate (Place q) { return q.asks >= PACE.Length; }); if (p == null) return; places.Remove(p); } p = new Place(); p.at = at; p.begun = t; places.Add(p); }
      if (e != null) p.e = e; if (t - p.begun > 2000) { p.begun = t; p.turns = 0; } p.turns++; p.since = t; p.asks = p.turns > 10 ? PACE.Length : 0; p.due = t + PACE[0];
    }
    static void Add(Word w) { foreach (Word q in words) if (q.over == 0 && q.at.Contains(Mid(w.at))) q.over = w.first; words.Add(w); if (words.Count > 300) words.RemoveRange(0, 100); }
    static void Ask() {
      Dpi(); long idle = clock.ElapsedMilliseconds; List<AutomationElement> a = null, b = null; List<Known> known = new List<Known>(), before = known;
      while (true) {
        long at0 = 0; bool more; List<AutomationElement> a1, b1; lock (places) { a1 = read; b1 = told; at0 = readAt; more = fresh.Count > 0; } if (more && b1 != b) { before = b1 == a ? known : Sorted(b1); b = b1; } if (more && a1 != a) { known = a1 == b ? before : Sorted(a1); a = a1; }
        Place p = null; AutomationElement e = null; long t = clock.ElapsedMilliseconds, since = 0; int wait = 1000;
        lock (places) {
          if (more) { foreach (KeyValuePair<Rectangle, long> f in fresh) Sort(f.Key, f.Value, known, before, at0); fresh.Clear(); }
          foreach (Place q in places) { // first what nobody has asked about yet; and on a slow computer a second question that comes late is of no use any more
            if (q.asks > 0 && t - q.since > LATE) q.asks = PACE.Length; if (q.asks < PACE.Length && (p == null || (q.asks == 0) != (p.asks == 0) ? p == null || q.asks == 0 : q.due < p.due)) p = q;
          }
          if (p != null) { idle = t; if (p.due > t) { wait = (int)Math.Min(1000, p.due - t); p = null; } else { e = p.e; since = p.since; } }
          else if (fresh.Count == 0 && (t - idle > 20000 || !watching)) { runs = false; return; }
        }
        if (p == null) { some.WaitOne(wait); continue; }
        for (int i = 0; i < 10 && Thread.VolatileRead(ref reading) > 0; i++) Thread.Sleep(6);
        t = clock.ElapsedMilliseconds; Rectangle at = p.at; string said = null;
        if (e != null) try { e = e.GetUpdatedCache(Wants(TreeScope.Element)); at = BoxOf(e); said = at.IsEmpty ? null : NameOf(e); } catch (Exception) { said = null; }
        if (said == null) { e = null; at = p.at; try { said = Said(Mid(p.at).X, Mid(p.at).Y, ref at); } catch (Exception) { } } // it is no longer there, or nobody knew it: what is there now?
        long end = clock.ElapsedMilliseconds; if (said != null) lock (watch) if (Veil.Holds(at) || Veil.Touches(new Rectangle(Mid(at).X - 1, Mid(at).Y - 1, 2, 2))) said = null;
        lock (places) {
          if (e == null) p.e = null; if (p.since == since) { p.asks++; if (p.asks < PACE.Length) p.due = Math.Max(end + 10, p.since + PACE[p.asks]); }
          if (said != null) { Word w = words.FindLast(delegate (Word q) { return q.over == 0 && q.at.Contains(Mid(at)); }); if (w != null && w.said == said) w.last = end; else { w = new Word(); w.at = at; w.said = said; w.first = t; w.last = end; Add(w); } }
        }
        Thread.Sleep((int)Math.Max(4, Math.Min(100, (end - t) * 2))); // on a busy computer it asks less often
      }
    }
    static CacheRequest Wants(TreeScope scope) {
      CacheRequest q = new CacheRequest(); q.TreeScope = scope; q.TreeFilter = Automation.ControlViewCondition; q.AutomationElementMode = AutomationElementMode.Full;
      foreach (AutomationProperty p in new AutomationProperty[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsPasswordProperty }) q.Add(p); return q;
    }
    /// What stands at a point, by its name; "" for a place where nothing stands but the window or the page itself, null when nobody can tell.
    static string Said(int x, int y, ref Rectangle at) {
      IntPtr h = RootAt(x, y), root = h == IntPtr.Zero ? h : Native.GetAncestor(h, 2); if (root == IntPtr.Zero || Mute(root) || AskAt(x, y)) return null;
      AutomationElement e = AutomationElement.FromPoint(new System.Windows.Point(x, y)); if (e == null) return null; e = e.GetUpdatedCache(Wants(TreeScope.Element | TreeScope.Children)); if (Is(Cached(e, AutomationElement.IsPasswordProperty))) return null;
      string role = RoleOf(e), name = NameOf(e); Rectangle r = BoxOf(e); if (r.IsEmpty) return null; if (HOLDS.IsMatch(role) && role != "Pane") return ""; if (name.Length > 0 && role != "Pane") { at = r; return name; }
      // A box without a name of its own says what the texts in it say.
      StringBuilder b = new StringBuilder(); int n = 0, others = 0; if (e.CachedChildren != null) foreach (AutomationElement c in e.CachedChildren) { if (n++ >= 12 || others > 2 || b.Length > 120) break; string s = NameOf(c); if (RoleOf(c) != "Text") others++; else if (s.Length > 0) b.Append(b.Length > 0 ? " " : "").Append(s); }
      if (n > 12 || others > 2 || b.Length == 0) return ""; at = r; return Clip(b.ToString(), 120);
    }
    /// The things of a reading that lie where something has changed.
    static List<Known> Moved(List<AutomationElement> els) {
      List<Known> l = new List<Known>(); long most = Area(area) / 6;
      foreach (AutomationElement e in els) { if (e == null) continue; Rectangle r = BoxOf(e); if (Area(r) == 0 || Area(r) > most || !moved.Exists(delegate (Rectangle m) { return m.IntersectsWith(r); }) || HOLDS.IsMatch(RoleOf(e))) continue; Known k = new Known(); k.at = r; k.said = NameOf(e); if (k.said.Length > 0) l.Add(k); if (l.Count >= 200) break; }
      return l;
    }
    /// A step reads the screen several times and tells the last reading. What an earlier one has seen and the last one has not is known
    /// without asking anybody, also when the picture was busy and nobody could notice that it had changed again.
    static void Between() {
      if (reads.Count < 2 || moved.Count == 0) return; List<List<Known>> all = new List<List<Known>>(); foreach (KeyValuePair<List<AutomationElement>, long> q in reads) all.Add(Moved(q.Key));
      int n = reads.Count - 1; long end = reads[n].Value;
      foreach (Word w in words) if (w.over == 0 && w.last < end) { Known k = all[n].Find(delegate (Known q) { return q.at.Contains(Mid(w.at)) && w.at.Contains(Mid(q.at)); }); if (k != null && k.said != w.said) w.over = end; }
      for (int i = reads[0].Key == told ? 1 : 0; i < n; i++) foreach (Known k in all[i]) {
        Known c = all[i + 1].Find(delegate (Known q) { return q.at == k.at; }); long t = reads[i].Value; if (c == null || c.said == k.said || words.Exists(delegate (Word q) { return q.said == k.said && q.at.Contains(Mid(k.at)) && (q.over == 0 || q.over >= t); })) continue;
        Word w = new Word(); w.at = k.at; w.said = k.said; w.first = w.last = t; w.over = reads[i + 1].Value; w.told = reads[0].Key == told && all[0].Exists(delegate (Known q) { return q.said == k.said && q.at == k.at; }); words.Add(w);
      }
    }
    /// What has gone since then, oldest first. `now`: this screen is told, and its reading began then: what stands there has been told with it, unless something has just changed there.
    public static List<Word> Gone(long since, long now) {
      lock (places) {
        Between(); List<Word> l = words.FindAll(delegate (Word w) { return w.over >= since && w.over > 0 && w.said.Length > 0 && w.over - w.first >= SHORT; }); List<Word> res = new List<Word>();
        foreach (Word w in l) { Word c = new Word(); c.at = w.at; c.said = w.said; c.first = w.first; c.over = w.over; c.told = w.told; res.Add(c); }
        if (now > 0) { told = read; moved.Clear(); if (reads.Count > 1) reads.RemoveRange(0, reads.Count - 1); } if (now > 0) foreach (Word w in words) if (w.over > 0 || (w.first < now && !places.Exists(delegate (Place p) { return p.since > w.last && w.at.IntersectsWith(p.at); }) && !fresh.Exists(delegate (KeyValuePair<Rectangle, long> f) { return f.Key.IntersectsWith(w.at); }))) w.told = true;
        return res;
      }
    }
  }
  // ---------------------------------------------------------------- reflexes
  // `react_start`: SwoopDive acts by itself the moment something happens on the screen, without a question to the AI. The rule comes
  // from the AI and has passed the same checks as a click. `like`: clicks each thing that looks like the one at a given point as soon as
  // it appears. `change`: clicks a point or presses a key as soon as a place looks different (or has a given color). It ends after
  // `times`, after `ms`, when another app comes to the front, or with `react_stop` (the person's hand).
  class Thing { public int x0, y0, x1, y1, n; public double at; public int X { get { return (x0 + x1) / 2; } } public int Y { get { return (y0 + y1) / 2; } } public bool Holds(int x, int y) { return x >= x0 && x <= x1 && y >= y0 && y <= y1; } }
  class Given { public long id; public byte[] px; public Rectangle area; }
  static readonly List<Given> given = new List<Given>(); // the last two pictures handed out, in color; under the lock of `watch`
  /// One reflex: its rule, and what came of it. Its thread and the commands share it: `lock` on it for what changes.
  class Reflex {
    public volatile bool on = true; public bool change, then, inFront; public string combo = "", why = ""; public int x, y, thenX, thenY, left, done, missed, grain = 1; public uint pid; public long began, until; public double lead, dots = 1;
    public int[] color; public Thing like; public Rectangle area; public System.Text.RegularExpressions.Regex never; public byte[] mask; // area: in pixels of the screen, fixed when it begins
    public readonly List<int> lags = new List<int>(); public readonly List<object> spots = new List<object>();
    public void End(string reason) { lock (this) if (on) { on = false; why = reason; } ask.Set(); }
    public volatile bool looked = true; public volatile AutomationElement page; public IntPtr pane; public readonly AutoResetEvent ask = new AutoResetEvent(false); public long answered = -1; // the web page it belongs to, and the window of its own that it is drawn in (`pane`); until `looked` it is not known which one that is; answered: when the page was asked last whether it is still there
  }
  static volatile Reflex reflex; // the newest one
  static readonly object acting = new object(); // one hand: a reflex and a command of the loop never act at the same time
  static readonly string[] ACTS = { "click", "drag", "beside", "move", "scroll", "turn", "type", "key", "paste", "ax_node", "activate", "open", "activity", "react_start" };
  const int GRAIN = 700; // about so many points are looked at across a picture
  /// How far ahead of the picture a moving thing is clicked, in ms, on top of the time since the picture was taken (`lead` of
  /// `react_start`): what an app draws reaches a picture one or two refreshes later, and the click needs some ms to reach the app.
  /// 28 as on the Mac, though the pictures come another way here. At 60 Hz the right number is about 20 when a picture shows what
  /// Windows has just put together, and about 36 when it shows what the display has already; which of them it is depends on Windows
  /// and the graphics driver, and 28 still hits a ball of 28 pixels at 900 pixels a second in both cases.
  const double LEAD = 28;
  static double Ms() { return clock.Elapsed.TotalMilliseconds; }
  static double Dots() { try { using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) return Math.Max(1.0, g.DpiX / 96.0); } catch (Exception) { return 1; } }
  static int Off(int[] a, int[] b) { return Math.Abs(a[0] - b[0]) + Math.Abs(a[1] - b[1]) + Math.Abs(a[2] - b[2]); }
  static unsafe int[] Mean(byte* p, int w, int h, int x, int y, int r) {
    int a = 0, b = 0, c = 0, n = 0;
    for (int yy = Math.Max(0, y - r); yy <= Math.Min(h - 1, y + r); yy++) for (int xx = Math.Max(0, x - r); xx <= Math.Min(w - 1, x + r); xx++) { byte* q = p + ((long)yy * w + xx) * 4; a += q[2]; b += q[1]; c += q[0]; n++; }
    n = Math.Max(1, n); return new int[] { a / n, b / n, c / n };
  }
  /// The things of one color in a part `a` of a picture that is `w` wide, as boxes; every `s`th pixel is looked at, `n`: how many of those they have.
  static unsafe List<Thing> Things(byte* p, int w, int s, int[] c, Rectangle a, ref byte[] mask) {
    int gw = a.Width / s, gh = a.Height / s, size = gw * gh; List<Thing> res = new List<Thing>(); if (gw < 1 || gh < 1) return res;
    if (mask == null || mask.Length < size) mask = new byte[size]; else Array.Clear(mask, 0, size); // kept: sixty new ones a second would keep the garbage collector busy
    int c0 = c[0], c1 = c[1], c2 = c[2];
    for (int gy = 0; gy < gh; gy++) { byte* q = p + ((long)(a.Y + gy * s) * w + a.X) * 4; int row = gy * gw; for (int gx = 0; gx < gw; gx++, q += s * 4) if (Math.Abs(q[2] - c0) + Math.Abs(q[1] - c1) + Math.Abs(q[0] - c2) <= 66) mask[row + gx] = 1; }
    Stack<int> todo = new Stack<int>();
    for (int k = 0; k < size; k++) {
      if (mask[k] != 1) continue; Thing b = new Thing(); b.x0 = b.x1 = k % gw; b.y0 = b.y1 = k / gw; mask[k] = 2; todo.Push(k);
      while (todo.Count > 0) {
        int q = todo.Pop(), x = q % gw, y = q / gw; b.n++; b.x0 = Math.Min(b.x0, x); b.x1 = Math.Max(b.x1, x); b.y0 = Math.Min(b.y0, y); b.y1 = Math.Max(b.y1, y);
        if (x > 0 && mask[q - 1] == 1) { mask[q - 1] = 2; todo.Push(q - 1); } if (x + 1 < gw && mask[q + 1] == 1) { mask[q + 1] = 2; todo.Push(q + 1); }
        if (y > 0 && mask[q - gw] == 1) { mask[q - gw] = 2; todo.Push(q - gw); } if (y + 1 < gh && mask[q + gw] == 1) { mask[q + gw] = 2; todo.Push(q + gw); }
      }
      if (b.n >= 4) { b.x0 = a.X + b.x0 * s; b.x1 = a.X + b.x1 * s; b.y0 = a.Y + b.y0 * s; b.y1 = a.Y + b.y1 * s; res.Add(b); }
    }
    return res;
  }
  /// `shapes`: what stands on the picture as an area of one color, for a model that cannot see: a ball, a tile, a piece on a board.
  /// The colors the words in these places are painted in, when they are colors: the ground is what most of a place looks like, the ink
  /// what differs from it most. Black, white and gray words say nothing.
  static unsafe Dictionary<string, object> Inks(Dictionary<string, object> r) {
    List<object> res = new List<object>(); IEnumerable boxes = r["boxes"] as IEnumerable; if (boxes == null) return D("ok", true, "inks", res.ToArray());
    lock (watch) {
      if (!watching) throw new HelperError("no_frame", "no frame yet"); Grab(16); if (frames == 0 || watchError.Length > 0) throw new HelperError("no_frame", watchError.Length > 0 ? watchError : "no frame yet");
      int w = area.Width, h = area.Height; byte* p = (byte*)bits;
      foreach (object o in boxes) {
        Dictionary<string, object> b = o as Dictionary<string, object>; if (b == null) { res.Add(null); continue; }
        Rectangle q = Rectangle.Intersect(new Rectangle((int)Num(b, "x", 0) - area.X, (int)Num(b, "y", 0) - area.Y, (int)Num(b, "w", 0), (int)Num(b, "h", 0)), new Rectangle(0, 0, w, h)); if (q.Width < 6 || q.Height < 6) { res.Add(null); continue; }
        int sx = Math.Max(1, q.Width / 90), sy = Math.Max(1, q.Height / 24), top = 0, most = 0; List<int[]> dots = new List<int[]>(); Dictionary<int, int> many = new Dictionary<int, int>();
        for (int y = q.Y; y < q.Bottom; y += sy) for (int x = q.X; x < q.Right; x += sx) { byte* c = p + ((long)y * w + x) * 4; int k = (c[2] >> 4) << 8 | (c[1] >> 4) << 4 | c[0] >> 4, n; many.TryGetValue(k, out n); many[k] = n + 1; if (n + 1 > most) { most = n + 1; top = k; } dots.Add(new int[] { c[2], c[1], c[0] }); }
        int g0 = (top >> 8) * 16 + 8, g1 = (top >> 4 & 15) * 16 + 8, g2 = (top & 15) * 16 + 8, far = 0; foreach (int[] c in dots) far = Math.Max(far, Math.Abs(c[0] - g0) + Math.Abs(c[1] - g1) + Math.Abs(c[2] - g2)); if (far <= 90) { res.Add(null); continue; }
        int r0 = 0, r1 = 0, r2 = 0, m = 0; foreach (int[] c in dots) if ((Math.Abs(c[0] - g0) + Math.Abs(c[1] - g1) + Math.Abs(c[2] - g2)) * 5 >= far * 4) { r0 += c[0]; r1 += c[1]; r2 += c[2]; m++; }
        r0 /= m; r1 /= m; r2 /= m; res.Add(Math.Max(r0, Math.Max(r1, r2)) - Math.Min(r0, Math.Min(r1, r2)) >= 60 ? new int[] { r0, r1, r2 } : null);
      }
    }
    return D("ok", true, "inks", res.ToArray());
  }
  static Look piece; static long pieceAt = -10000; // `area` of `shapes`, and when it was looked at last. Under the lock of `watch`
  static void NoPiece() { if (piece != null) piece.Dispose(); piece = null; pieceAt = -10000; }
  /// all: also the ground that things stand on; marks: also small drawings that stand alone. part: only this part of the screen, for something that is followed picture by picture;
  /// it is copied by itself, which takes a small part of the time, and the picture for the AI stays as it is.
  static Dictionary<string, object> Shapes(bool all, bool marks, Dictionary<string, object> part) {
    int[] m; Rectangle place; long frame; List<Rectangle> hid; // hid: the windows that stay hidden, as they stood in this very picture
    lock (watch) { // only the copy is made here: while it is gone through new pictures come, and what changes meanwhile is noticed
      if (!watching) throw new HelperError("no_frame", "no frame yet"); Rectangle a = part == null ? Rectangle.Empty : Rectangle.Intersect(new Rectangle((int)Num(part, "x", 0), (int)Num(part, "y", 0), (int)Num(part, "w", 0), (int)Num(part, "h", 0)), WhereNow()); frame = frames;
      if (a.Width < 40 || a.Height < 40) { Grab(16); if (frames == 0 || watchError.Length > 0) throw new HelperError("no_frame", watchError.Length > 0 ? watchError : "no frame yet"); m = Points(bits, area); place = area; frame = frames; hid = new List<Rectangle>(Veil.places); }
      else {
        if (Dark().Length > 0) throw new HelperError("no_frame", "there is no picture of the screen right now"); List<Rectangle> kept = Veil.places; List<string> named = Veil.names;
        try {
          long now = clock.ElapsedMilliseconds; Veil.Look(now); List<Rectangle> before = Veil.places; if (piece == null || piece.X != a.X || piece.Y != a.Y || piece.W != a.Width || piece.H != a.Height) { NoPiece(); piece = new Look(a); }
          if (!piece.Take()) throw new HelperError("no_frame", "Windows gives no picture of the screen right now"); pieceAt = now; Veil.Look(clock.ElapsedMilliseconds); foreach (Rectangle q in before) if (!Veil.places.Contains(q)) Veil.places.Add(q);
          m = Points(piece.Mem, a); place = a; hid = new List<Rectangle>(Veil.places);
        } finally { Veil.places = kept; Veil.names = named; } // those belong to the picture that is kept
      }
    }
    return ShapesOn(m, place, frame, hid, all, marks);
  }
  static unsafe int[] Points(IntPtr from, Rectangle area) { // the picture as `shapes` goes through it: every point, or every second one of a large screen
    int w = area.Width, s = Math.Max(1, w / 1100), gw = w / s, gh = area.Height / s; byte* p = (byte*)from; int[] m = new int[gw * gh];
    for (int y = 0; y < gh; y++) { int* c = (int*)(p + (long)y * s * w * 4); for (int x = 0, o = y * gw; x < gw; x++, o++) m[o] = c[x * s] & 0xffffff; } return m;
  }
  static bool Near(int v, int seed, int r, int g, int b) { return v == seed || (v >= 0 && Math.Abs((v >> 16) - r) + Math.Abs(((v >> 8) & 255) - g) + Math.Abs((v & 255) - b) <= 48); }
  static unsafe Dictionary<string, object> ShapesOn(int[] m, Rectangle area, long frame, List<Rectangle> hid, bool all, bool marks) {
    int s = Math.Max(1, area.Width / 1100), gw = area.Width / s, gh = area.Height / s;
    List<KeyValuePair<int, object>> found = new List<KeyValuePair<int, object>>(); int[] todo = new int[4096]; List<int> sizes = new List<int>(); // how large each area is; what was seen carries the number of its area, below zero
    double unit = marks ? Dots() / s : 1; List<int[]> bent = new List<int[]>();
    fixed (int* at = m) for (int k = 0; k < m.Length; k++) {
      if (at[k] < 0) continue; int seed = at[k], r = seed >> 16, g = (seed >> 8) & 255, b = seed & 255, x0 = k % gw, x1 = x0, y0 = k / gw, y1 = y0, n = 0, part = -1 - sizes.Count, count = 0; todo[count++] = k;
      while (count > 0) { // a whole stretch of a row at a time: the same points as one by one, several times as fast
        int q = todo[--count]; if (!Near(at[q], seed, r, g, b)) continue; int y = q / gw, row = y * gw, end = row + gw - 1, a = q, z = q; while (a > row && Near(at[a - 1], seed, r, g, b)) a--; while (z < end && Near(at[z + 1], seed, r, g, b)) z++;
        for (int i = a; i <= z; i++) at[i] = part; n += z - a + 1; if (a - row < x0) x0 = a - row; if (z - row > x1) x1 = z - row; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (int side = -1; side <= 1; side += 2) {
          if (side < 0 ? y == 0 : y + 1 == gh) continue; int d = side * gw; bool on = false;
          for (int i = a + d; i <= z + d; i++) { bool near = Near(at[i], seed, r, g, b); if (near && !on) { if (count == todo.Length) Array.Resize(ref todo, count * 2); todo[count++] = i; } on = near; }
        }
      }
      sizes.Add(n);
      int bw = (x1 - x0 + 1) * s, bh = (y1 - y0 + 1) * s; double fill = (double)n / ((x1 - x0 + 1) * (y1 - y0 + 1)); if (marks && fill < 0.72 && n >= 1200 * unit * unit && n <= m.Length / 5 && Math.Max(x1 - x0, y1 - y0) >= 90 * unit) bent.Add(new int[] { part, n, x0, y0, x1, y1, r, g, b }); if (n < 24 || bw < 9 || bh < 9 || fill < 0.4 || (!all && n > m.Length / 5)) continue;
      found.Add(new KeyValuePair<int, object>(n, D("x", area.X + x0 * s, "y", area.Y + y0 * s, "w", bw, "h", bh, "fill", Math.Round(fill, 2), "color", new int[] { r, g, b })));
    }
    found.Sort(delegate (KeyValuePair<int, object> one, KeyValuePair<int, object> other) { return other.Key.CompareTo(one.Key); }); List<object> res = new List<object>(); for (int i = 0; i < found.Count && i < 700; i++) res.Add(found[i].Value);
    res.RemoveAll(delegate (object q) { return Veil.Holds(q, hid); }); Dictionary<string, object> said = D("ok", true, "frameId", frame, "shapes", res.ToArray()); if (!marks) return said;
    object[] bands = Bands(m, gw, bent, area, s, unit, hid); if (bands.Length > 0) said["bands"] = bands;
    List<object> alone = new List<object>(); foreach (Thing b in MarksOn(m, sizes, gw, gh, unit)) alone.Add(D("x", area.X + b.x0 * s, "y", area.Y + b.y0 * s, "w", (b.x1 - b.x0 + 1) * s, "h", (b.y1 - b.y0 + 1) * s)); alone.RemoveAll(delegate (object q) { return Veil.Holds(q, hid); }); said["marks"] = alone.ToArray(); return said;
  }
  /// `bands` of `shapes`: a long area that bends says nothing with its box, so it comes as rows, one for every few points: from, to, from, to.
  /// What it is, a way between walls or only the frame of a window, is worked out in ways.js, the same for every computer.
  static object[] Bands(int[] m, int gw, List<int[]> bent, Rectangle area, int s, double unit, List<Rectangle> hid) {
    bent.Sort(delegate (int[] one, int[] other) { return other[1].CompareTo(one[1]); }); List<object> res = new List<object>(); int step = Math.Max(1, (int)Math.Round(3 * unit));
    for (int i = 0; i < bent.Count && i < 6; i++) {
      int[] a = bent[i]; List<object> rows = new List<object>(); int cuts = 0;
      for (int y = a[3]; y <= a[5]; y += step) { List<int> row = new List<int>(); bool on = false; for (int x = a[2]; x <= a[4] + 1; x++) { bool here = x <= a[4] && m[y * gw + x] == a[0]; if (here != on) { row.Add(area.X + x * s); on = here; } } cuts += row.Count; rows.Add(row.ToArray()); }
      Dictionary<string, object> one = D("x", area.X + a[2] * s, "y", area.Y + a[3] * s, "w", (a[4] - a[2] + 1) * s, "h", (a[5] - a[3] + 1) * s, "color", new int[] { a[6], a[7], a[8] }, "step", step * s, "rows", rows.ToArray());
      if (cuts <= rows.Count * 12 && !Veil.Holds(one, hid)) res.Add(one);
    }
    return res.ToArray();
  }
  /// `marks` of `shapes`: small drawings that stand alone, an icon of thin lines for example. Whatever is no large even ground is drawn
  /// on it, and what lies close together is one drawing. A word is none: its letters follow each other closely.
  /// `m`: for each point the number of its area, below zero. `unit`: how many points of this grid make one point of the screen at 100 %.
  static List<Thing> MarksOn(int[] m, List<int> sizes, int gw, int gh, double unit) {
    int ground = (int)(500 * unit * unit), r = Math.Max(1, (int)Math.Round(1.6 * unit, MidpointRounding.AwayFromZero)); List<Thing> all = new List<Thing>(), res = new List<Thing>(); Stack<int> todo = new Stack<int>(4096);
    for (int k = 0; k < m.Length; k++) m[k] = m[k] < 0 && sizes[-1 - m[k]] < ground ? 1 : 0;
    for (int k = 0; k < m.Length; k++) {
      if (m[k] != 1) continue; Thing b = new Thing(); b.x0 = b.x1 = k % gw; b.y0 = b.y1 = k / gw; m[k] = 2; todo.Push(k);
      while (todo.Count > 0) {
        int q = todo.Pop(), x = q % gw, y = q / gw; b.n++; b.x0 = Math.Min(b.x0, x); b.x1 = Math.Max(b.x1, x); b.y0 = Math.Min(b.y0, y); b.y1 = Math.Max(b.y1, y);
        for (int yy = Math.Max(0, y - r); yy <= Math.Min(gh - 1, y + r); yy++) for (int xx = Math.Max(0, x - r); xx <= Math.Min(gw - 1, x + r); xx++) { int o = yy * gw + xx; if (m[o] == 1) { m[o] = 2; todo.Push(o); } }
      }
      if (b.n >= 3) all.Add(b);
    }
    // Sorted from left to right, so that each one is compared only with what can be near it.
    all.Sort(delegate (Thing p, Thing q) { return p.x0 != q.x0 ? p.x0.CompareTo(q.x0) : p.y0.CompareTo(q.y0); }); double most = 48 * unit; List<Thing> wide = all.FindAll(delegate (Thing b) { return b.x1 - b.x0 + 1 > most; }), part = all.FindAll(delegate (Thing b) { return b.x1 - b.x0 + 1 <= most; }), free = new List<Thing>();
    foreach (Thing b in part) {
      if (b.y1 - b.y0 + 1 > most) continue; bool word = false; foreach (Thing o in wide) if (Letters(b, o, unit)) { word = true; break; }
      for (int k = From(part, b.x0 - most - 5 * unit); !word && k < part.Count && part[k].x0 <= b.x1 + 5 * unit; k++) word = Letters(b, part[k], unit); if (!word) free.Add(b);
    }
    Dictionary<Thing, bool> used = new Dictionary<Thing, bool>();
    foreach (Thing a in free) {
      if (used.ContainsKey(a)) continue; Thing u = new Thing(); u.x0 = a.x0; u.y0 = a.y0; u.x1 = a.x1; u.y1 = a.y1; u.n = a.n; List<Thing> mine = new List<Thing>(); mine.Add(a);
      for (bool more = true; more;) {
        more = false; int to = u.x1; for (int k = From(free, u.x0 - most - 4 * unit); k < free.Count && free[k].x0 <= to + 4 * unit; k++) {
          Thing o = free[k]; if (used.ContainsKey(o) || mine.Contains(o) || Math.Max(o.x0 - u.x1, u.x0 - o.x1) - 1 >= 3.5 * unit || Math.Max(o.y0 - u.y1, u.y0 - o.y1) - 1 >= 3.5 * unit) continue;
          int x0 = Math.Min(u.x0, o.x0), y0 = Math.Min(u.y0, o.y0), x1 = Math.Max(u.x1, o.x1), y1 = Math.Max(u.y1, o.y1); if (Math.Max(x1 - x0, y1 - y0) + 1 > 32 * unit) continue; u.x0 = x0; u.y0 = y0; u.x1 = x1; u.y1 = y1; u.n += o.n; mine.Add(o); more = true;
        }
      }
      if (Fits(u, unit)) { res.Add(u); foreach (Thing o in mine) used[o] = true; } else foreach (Thing o in mine) if (Fits(o, unit)) { res.Add(o); used[o] = true; }
    }
    // Three small dots of one size in a row are one drawing as well.
    List<Thing> tiny = all.FindAll(delegate (Thing b) { int bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1; return Math.Max(bw, bh) <= 6 * unit && Math.Abs(bw - bh) <= 2 && !used.ContainsKey(b); });
    for (int down = 0; down < 2; down++) foreach (Thing a in tiny) {
      if (Beside(tiny, a, down == 1, -1, unit) != null) continue; Thing b = Beside(tiny, a, down == 1, 1, unit); if (b == null) continue; Thing c = Beside(tiny, b, down == 1, 1, unit); if (c == null || Beside(tiny, c, down == 1, 1, unit) != null) continue;
      if (Math.Abs(down == 1 ? c.y0 - 2 * b.y0 + a.y0 : c.x0 - 2 * b.x0 + a.x0) > 1) continue;
      if (Beside(tiny, b, down == 0, -1, unit) != null || Beside(tiny, b, down == 0, 1, unit) != null) continue; // two rows of dots are a handle to drag by, not "more"
      Thing d = new Thing(); d.x0 = Math.Min(a.x0, c.x0); d.y0 = Math.Min(a.y0, c.y0); d.x1 = Math.Max(a.x1, c.x1); d.y1 = Math.Max(a.y1, c.y1); d.n = 3; res.Add(d);
    }
    if (res.Count > 200) res.RemoveRange(200, res.Count - 200); return res;
  }
  static bool Fits(Thing b, double unit) { double bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, along = Math.Max(bw, bh); return along >= 9 * unit && along <= 48 * unit && Math.Min(bw, bh) >= along * 0.42; }
  /// Do these two follow each other as letters do? What lies one above the other, or one in the other, is no word but one drawing: an arrow over a tray; so is a dot before a line, the picture of a list.
  static bool Letters(Thing b, Thing o, double unit) {
    double oh = o.y1 - o.y0 + 1, bh = b.y1 - b.y0 + 1; return o != b && oh >= bh * 0.35 && oh <= bh * 2 && Math.Max(oh, bh) >= 5 * unit && Math.Min(o.y1, b.y1) - Math.Max(o.y0, b.y0) + 1 > Math.Min(oh, bh) * 0.5 && Math.Max(o.x0 - b.x1, b.x0 - o.x1) - 1 < 4.5 * unit && Math.Min(o.x1, b.x1) - Math.Max(o.x0, b.x0) + 1 <= Math.Min(o.x1 - o.x0 + 1, b.x1 - b.x0 + 1) * 0.3;
  }
  /// The first one that begins at `x` or to the right of it.
  static int From(List<Thing> list, double x) { int a = 0, b = list.Count; while (a < b) { int c = (a + b) / 2; if (list[c].x0 < x) a = c + 1; else b = c; } return a; }
  /// The nearest dot of the same size in the same row, or, going down, in the same column.
  static Thing Beside(List<Thing> tiny, Thing a, bool down, int way, double unit) {
    Thing best = null; int least = int.MaxValue;
    foreach (Thing o in tiny) {
      int d = ((down ? o.y0 : o.x0) - (down ? a.y0 : a.x0)) * way; if (d <= 0 || d > 9 * unit || d >= least) continue;
      if (Math.Abs((down ? o.x0 : o.y0) - (down ? a.x0 : a.y0)) > 1 || Math.Abs((o.x1 - o.x0) - (a.x1 - a.x0)) > 1 || Math.Abs((o.y1 - o.y0) - (a.y1 - a.y0)) > 1) continue; least = d; best = o;
    }
    return best;
  }
  /// `cuts` of `shapes`: small parts of the picture, each at most 64 pixels on a side, for the recogniser of icons in SwoopDive's own
  /// process on this computer. Red, green, blue; with the place that was really cut out.
  static unsafe Dictionary<string, object> Cuts(Dictionary<string, object> r) {
    List<object> res = new List<object>(); IEnumerable boxes = r["cuts"] as IEnumerable; if (boxes == null) return D("ok", true, "cuts", res.ToArray());
    lock (watch) {
      if (!watching) throw new HelperError("no_frame", "no frame yet"); Grab(300); /* the picture the drawings were found on, not a new one */ if (frames == 0 || watchError.Length > 0) throw new HelperError("no_frame", watchError.Length > 0 ? watchError : "no frame yet");
      int w = area.Width, h = area.Height; byte* p = (byte*)bits;
      foreach (object one in boxes) {
        if (res.Count >= 64) break; Dictionary<string, object> b = one as Dictionary<string, object>; if (b == null) { res.Add(null); continue; }
        Rectangle q = Rectangle.Intersect(new Rectangle((int)Num(b, "x", 0) - area.X, (int)Num(b, "y", 0) - area.Y, (int)Num(b, "w", 0), (int)Num(b, "h", 0)), new Rectangle(0, 0, w, h)); if (q.Width < 8 || q.Height < 8 || Veil.Touches(new Rectangle(area.X + q.X, area.Y + q.Y, q.Width, q.Height))) { res.Add(null); continue; }
        int s = (Math.Max(q.Width, q.Height) + 63) / 64, cw = q.Width / s, ch = q.Height / s, n = s * s; if (cw < 4 || ch < 4) { res.Add(null); continue; } byte[] px = new byte[cw * ch * 3];
        for (int y = 0; y < ch; y++) for (int x = 0; x < cw; x++) {
          int c0 = 0, c1 = 0, c2 = 0, i = (y * cw + x) * 3; for (int yy = 0; yy < s; yy++) for (int xx = 0; xx < s; xx++) { byte* c = p + ((long)(q.Y + y * s + yy) * w + q.X + x * s + xx) * 4; c0 += c[2]; c1 += c[1]; c2 += c[0]; }
          px[i] = (byte)((c0 + n / 2) / n); px[i + 1] = (byte)((c1 + n / 2) / n); px[i + 2] = (byte)((c2 + n / 2) / n);
        }
        res.Add(D("x", area.X + q.X, "y", area.Y + q.Y, "w", cw * s, "h", ch * s, "pw", cw, "ph", ch, "px", Convert.ToBase64String(px)));
      }
    }
    return D("ok", true, "cuts", res.ToArray());
  }
  /// One place of the screen, copied again and again onto a surface of its own: the pictures for the AI stay as they are, a small
  /// place takes less time than the whole screen, and `react_stop` never waits for a picture.
  class Look : IDisposable {
    public readonly int X, Y, W, H; IntPtr dc, old, mem; readonly IntPtr picture;
    public Look(Rectangle r) { X = r.X; Y = r.Y; W = r.Width; H = r.Height; picture = Surface(W, H, out dc, out old, out mem); }
    public unsafe byte* Px { get { return (byte*)mem; } } public IntPtr Mem { get { return mem; } }
    public bool Take() { IntPtr screen = Native.GetDC(IntPtr.Zero); try { return Native.BitBlt(dc, 0, 0, W, H, screen, X, Y, 0x00CC0020); } finally { Native.ReleaseDC(IntPtr.Zero, screen); } }
    /// Only this part of it, in points of the screen.
    public bool Take(Rectangle r) { IntPtr screen = Native.GetDC(IntPtr.Zero); try { return Native.BitBlt(dc, r.X - X, r.Y - Y, r.Width, r.Height, screen, r.X, r.Y, 0x00CC0020); } finally { Native.ReleaseDC(IntPtr.Zero, screen); } }
    public void Dispose() { Native.SelectObject(dc, old); Native.DeleteObject(picture); Native.DeleteDC(dc); }
  }
  static bool Fits(Reflex f, Thing b) {
    double bw = b.x1 - b.x0, bh = b.y1 - b.y0; if (f.like == null) return bw >= 8 * f.dots && bh >= 8 * f.dots && bw < 400 * f.dots && bh < 400 * f.dots;
    double lw = f.like.x1 - f.like.x0 + f.grain, lh = f.like.y1 - f.like.y0 + f.grain; bw += f.grain; bh += f.grain;
    return b.n > f.like.n * 0.3 && b.n < f.like.n * 3.2 && bw > lw * 0.45 && bw < lw * 2.2 && bh > lh * 0.45 && bh < lh * 2.2;
  }
  static bool Unmoved(List<Thing> a, List<Thing> b) {
    if (a.Count != b.Count) return false;
    for (int i = 0; i < a.Count; i++) if (a[i].x0 != b[i].x0 || a[i].y0 != b[i].y0 || a[i].x1 != b[i].x1 || a[i].y1 != b[i].y1 || a[i].n != b[i].n) return false;
    return true;
  }
  /// The name of the control at a point, quickly or not at all: UI Automation has no time limit of its own, and an app that does not answer must not hold the reflex.
  static string NameAt(int x, int y) {
    string[] got = new string[] { "" };
    Thread t = new Thread(delegate () {
      Dpi();
      try {
        AutomationElement e = At(x, y); if (e == null) return;
        CacheRequest q = new CacheRequest(); q.TreeFilter = Automation.RawViewCondition; q.Add(AutomationElement.NameProperty); q.Add(AutomationElement.HelpTextProperty); q.Add(AutomationElement.IsPasswordProperty); e = e.GetUpdatedCache(q);
        // A plain password box can give what was typed as its name (see `Node`): it is told by what it is.
        got[0] = Is(Cached(e, AutomationElement.IsPasswordProperty)) ? "password" : ((Cached(e, AutomationElement.NameProperty) as string ?? "") + " " + (Cached(e, AutomationElement.HelpTextProperty) as string ?? "")).Trim();
      } catch (Exception) { }
    });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start(); return t.Join(80) ? got[0] : "";
  }
  /// The web page at a point, or nothing: the outermost, since a frame in it may change by itself.
  static AutomationElement PageAt(int x, int y) {
    AutomationElement e = At(x, y), page = null; for (int i = 0; e != null && i < 60; i++) { try { if (e.Current.ControlType == ControlType.Document) page = e; } catch (ElementNotAvailableException) { return null; } e = TreeWalker.RawViewWalker.GetParent(e); } return page;
  }
  /// Has the browser gone on to another page? Then it no longer knows the old one, or it keeps the old one for the way back and answers for
  /// it as before: so its place (`holder`) is asked as well which page is there now. That it is busy and does not answer means nothing.
  static bool IsGone(AutomationElement page, AutomationElement holder) {
    try {
      System.Windows.Rect b = page.Current.BoundingRectangle; if (b.IsEmpty || page.Current.IsOffscreen) return true; if (holder == null) return false; bool other = false; TreeWalker w = TreeWalker.RawViewWalker; int n = 0;
      for (AutomationElement c = w.GetFirstChild(holder); c != null && n < 20; c = w.GetNextSibling(c), n++) { if (Automation.Compare(c, page)) return false; try { if (c.Current.ControlType == ControlType.Document) other = true; } catch (ElementNotAvailableException) { } }
      return other;
    } catch (ElementNotAvailableException) { return true; } catch (Exception) { return false; }
  }
  static bool Hidden(Reflex f) { return f.pane != IntPtr.Zero && !Native.IsWindowVisible(f.pane); } // Chrome and Edge give each page a window of its own and hide the one of the page before
  /// Asks the page of a reflex whether it is still there: ten times a second, and at once before each click. A thread of its own, because an app that does not answer must not hold the reflex.
  static void Guard(Reflex f, int x, int y) {
    f.looked = false; Thread t = new Thread(delegate () {
      Dpi(); AutomationElement holder = null; // one that is not to be seen from the beginning says nothing
      try { AutomationElement p = PageAt(x, y); if (p != null && !IsGone(p, null)) { holder = TreeWalker.RawViewWalker.GetParent(p); int[] id = p.GetRuntimeId(); if (id.Length > 2 && id[0] == 42 && Native.IsWindowVisible(new IntPtr(id[1]))) f.pane = new IntPtr(id[1]); f.page = p; } } catch (Exception) { }
      f.looked = true; long seen = clock.ElapsedMilliseconds; int others = 0; bool hurry = false;
      while (f.on && f.page != null) {
        long from = clock.ElapsedMilliseconds; if (Hidden(f) || IsGone(f.page, holder)) { f.End("another page came up"); return; } Interlocked.Exchange(ref f.answered, from);
        // Where neither tells: which page is at that point now? Twice another one, and it is gone. That takes longer, so it is asked when nothing is waiting for the answer.
        if (!hurry && from - seen >= 300) { try { AutomationElement p = PageAt(x, y); others = p == null || Automation.Compare(p, f.page) || p.Current.ProcessId != f.page.Current.ProcessId ? 0 : others + 1; } catch (Exception) { } seen = clock.ElapsedMilliseconds; if (others > 1) { f.End("another page came up"); return; } }
        hurry = f.ask.WaitOne(100);
      }
    });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start();
  }
  /// Is the page of the reflex still the one it began on? Asked now, and answered within 80 ms or taken for yes; which page it is has to be known before the first click.
  static bool SamePage(Reflex f) {
    long t0 = clock.ElapsedMilliseconds; while (f.on && !f.looked && clock.ElapsedMilliseconds - t0 < 200) Thread.Sleep(2); if (f.page == null) return f.on; if (Hidden(f)) { f.End("another page came up"); return false; }
    long t = clock.ElapsedMilliseconds; f.ask.Set(); while (f.on && Interlocked.Read(ref f.answered) < t && clock.ElapsedMilliseconds - t < 80) Thread.Sleep(1); if (f.on && Hidden(f)) f.End("another page came up"); return f.on;
  }
  static unsafe Dictionary<string, object> ReactStart(Dictionary<string, object> r) {
    ReactEnd("a new one began");
    Reflex f = new Reflex(); f.change = Str(r, "to") == "change"; f.combo = Str(r, "combo"); f.lead = Clamp(Num(r, "lead", LEAD), -50, 200); f.dots = Dots();
    bool at = Get(r, "x") != null && Get(r, "y") != null, keys = f.combo.Length > 0; f.x = (int)Math.Round(Num(r, "x", 0)); f.y = (int)Math.Round(Num(r, "y", 0));
    f.then = Get(r, "x2") != null && Get(r, "y2") != null; f.thenX = (int)Math.Round(Num(r, "x2", 0)); f.thenY = (int)Math.Round(Num(r, "y2", 0));
    object[] c = Get(r, "color") as object[]; if (c != null && c.Length >= 3) f.color = new int[] { (int)Num(c[0], 0), (int)Num(c[1], 0), (int)Num(c[2], 0) };
    if (!at && (f.change || f.color == null)) throw new HelperError("bad_request", "a reflex needs a place, or a color");
    string never = Str(r, "never");
    try { if (never.Length > 0) f.never = new System.Text.RegularExpressions.Regex(never, System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant); }
    catch (ArgumentException) { throw new HelperError("bad_never", "the words to stay away from could not be read"); }
    if (keys) { int key; Combo(f.combo, new List<int>(), out key); } // a key that this keyboard does not have is told now, not in the moment it is needed
    // The app it is for: the one at the place where it acts, else the one in front. Its clicks bring it to the front by themselves, keys go to the one that is there.
    IntPtr own = !keys && f.then ? RootAt(f.thenX, f.thenY) : at ? RootAt(f.x, f.y) : IntPtr.Zero; if (own != IntPtr.Zero) own = Native.GetAncestor(own, 2); if (own == IntPtr.Zero) own = Native.GetForegroundWindow();
    f.pid = (uint)Math.Max(0.0, Num(r, "pid", 0));
    if (f.pid == 0) { f.pid = RealPid(own); if (keys && f.pid != 0 && RealPid(Native.GetForegroundWindow()) != f.pid && !Raise(own)) throw new HelperError("not_front", "the app did not come to the front, and the key would go to another one"); }
    lock (watch) {
      if (!watching) throw new HelperError("no_frame", "no frame yet"); Grab(0); if (frames == 0 || watchError.Length > 0) throw new HelperError("no_frame", watchError.Length > 0 ? watchError : "no frame yet");
      int w = area.Width, h = area.Height, s = Math.Max(1, w / GRAIN), px = (int)Clamp(f.x - area.X, 0, w - 1), py = (int)Clamp(f.y - area.Y, 0, h - 1); Rectangle part = new Rectangle(0, 0, w, h);
      Dictionary<string, object> a = Get(r, "area") as Dictionary<string, object>; if (a != null && Num(a, "w", 0) >= 20 && Num(a, "h", 0) >= 20) part.Intersect(new Rectangle((int)Num(a, "x", 0) - area.X, (int)Num(a, "y", 0) - area.Y, (int)Num(a, "w", 0), (int)Num(a, "h", 0)));
      if (f.change) part = Rectangle.FromLTRB(Math.Max(0, px - 4), Math.Max(0, py - 4), Math.Min(w, px + 5), Math.Min(h, py + 5));
      else if (part.Width < s || part.Height < s) throw new HelperError("no_area", "the window is not on the screen that is being watched");
      f.grain = s; f.area = new Rectangle(area.X + part.X, area.Y + part.Y, part.Width, part.Height);
      if (!f.change && (f.color == null || at)) {
        // How the thing looks: as in the picture the AI saw, or as it is now.
        long asked = (long)Num(r, "frame", -1); Given old = given.Find(delegate (Given q) { return q.id == asked; }); byte[] shot = old != null && old.area == area ? old.px : null;
        fixed (byte* o = shot) {
          byte* p = shot != null ? o : (byte*)bits; if (f.color == null) f.color = Mean(p, w, h, px, py, 2);
          f.like = Things(p, w, s, f.color, part, ref f.mask).Find(delegate (Thing b) { return px >= b.x0 - s && px <= b.x1 + s && py >= b.y0 - s && py <= b.y1 + s; });
        }
        if (f.like == null) throw new HelperError("no_thing", "nothing of one color stands at that point");
        if ((long)(f.like.x1 - f.like.x0) * (f.like.y1 - f.like.y0) > (long)part.Width * part.Height / 6) throw new HelperError("no_thing", "at that point is the background, not a thing of its own");
      }
    }
    f.left = (int)Clamp(Num(r, "times", 1), 1, 500); f.inFront = f.pid != 0 && RealPid(Native.GetForegroundWindow()) == f.pid; f.began = clock.ElapsedMilliseconds; f.until = f.began + (long)Clamp(Num(r, "ms", 10000), 200, 120000); reflex = f;
    Dictionary<string, object> home = Get(r, "page") as Dictionary<string, object>; if (home != null) Guard(f, (int)Num(home, "x", 0), (int)Num(home, "y", 0));
    Thread t = new Thread(delegate () { Dpi(); try { React(f); } catch (Exception e) { f.End(e.Message); } }); t.IsBackground = true; t.Priority = ThreadPriority.AboveNormal; t.SetApartmentState(ApartmentState.MTA); t.Start();
    return D("ok", true, "kind", f.change ? "change" : "like", "color", f.color ?? new int[] { 0, 0, 0 });
  }
  /// The thread of a reflex: picture after picture, until it has ended. What stands there already counts as the first one.
  static unsafe void React(Reflex f) {
    List<Thing> spent = new List<Thing>(), was = new List<Thing>(); int[] first = null; double wasAt = -1000, waits = -1, last = -1000; bool movers = false, opening = true; // waits: since when a new thing is looked at to learn its way
    List<double> checks = new List<double>(), paces = new List<double>(); int struck = 0, again = 0; // when the clicks on things that roll went out of which nothing has been seen yet; how fast the things usually go
    using (Look look = new Look(f.area)) while (f.on) {
      if (clock.ElapsedMilliseconds > f.until) { f.End("time"); return; }
      // The way of a thing is measured from picture to picture: each is taken right after Windows has put the screen together, so
      // that the time between two of them is the time between what they show. A place that only has to look different is simply asked often.
      if (f.change) Thread.Sleep(3); else if (Native.DwmFlush() != 0 || Ms() - last < 3) Thread.Sleep(4);
      double shown = Ms(), since = shown, x = 0, y = 0, vx = 0, vy = 0; last = shown; bool act = false; // since: when it was first seen
      if (!look.Take()) { Thread.Sleep(30); continue; } // a locked screen, a permission prompt
      if (f.change) {
        int[] c = Mean(look.Px, look.W, look.H, look.W / 2, look.H / 2, 4);
        act = first != null && (f.color != null ? Off(c, f.color) <= 130 && Off(first, f.color) > 130 : Off(c, first) > 60);
        if (act || first == null || f.color != null) first = c;
        x = f.then ? f.thenX : f.x; y = f.then ? f.thenY : f.y;
      } else {
        List<Thing> all = Things(look.Px, look.W, f.grain, f.color, new Rectangle(0, 0, look.W, look.H), ref f.mask);
        List<Thing> clicked = new List<Thing>(spent);
        spent.RemoveAll(delegate (Thing q) { return shown - q.at > 900 || !all.Exists(delegate (Thing b) { return q.Holds(b.X, b.Y); }); });
        List<Thing> mine = all.FindAll(delegate (Thing b) { return Fits(f, b); }), before = was; double dt = shown - wasAt; bool fresh = !Unmoved(mine, was); if (fresh) { was = mine; wasAt = shown; }
        // Whoever hits a rolling ball sees it leave its way: it goes, or stands somewhere else. One that just rolls on was missed. That does not count,
        // and it is clicked once more: as long as others showed that a hit is seen here.
        if (fresh && dt > 0 && dt < 500) {
          List<double> usual = new List<double>(paces); usual.Sort(); double reach = Math.Max(10, (usual.Count == 0 ? 0.6 : usual[usual.Count / 2]) * dt * 1.6 + 6) * f.dots; int came = 0, went = 0;
          foreach (Thing b in mine) { double far = Gap(b, before); if (far > reach) came++; if (far / f.dots / dt < 2.5) { paces.Add(far / f.dots / dt); if (paces.Count > 25) paces.RemoveAt(0); } }
          foreach (Thing b in before) if (Gap(b, mine) > reach) went++;
          for (int off = Math.Max(came, went), i = 0; i < checks.Count && off > 0; ) { double age = shown - checks[i]; if (age > 5 && age < 220) { checks.RemoveAt(i); off--; struck++; } else i++; }
        }
        for (int i = checks.Count - 1; i >= 0; i--) if (shown - checks[i] >= 220) { checks.RemoveAt(i); if (movers) lock (f) f.missed++; }
        if (f.missed > again && struck > again) { int more = Math.Min(f.missed, struck) - again; again += more; lock (f) { f.left += more; f.done -= more; } }
        if (f.left <= 0) { if (checks.Count == 0 || !movers) { f.End("done"); return; } continue; }
        Thing hit = mine.Find(delegate (Thing b) { return !spent.Exists(delegate (Thing q) { return q.Holds(b.X, b.Y); }); });
        if (hit == null) waits = -1;
        else {
          // A thing that moves is clicked where it will be: its way since the last picture says how fast it goes.
          bool known = false;
          if (fresh && dt >= 4 && dt <= 80 && !f.then) {
            Thing near = null; double best = double.MaxValue; foreach (Thing o in before) { double far = Math.Sqrt(Math.Pow(o.X - hit.X, 2) + Math.Pow(o.Y - hit.Y, 2)); if (far < best) { best = far; near = o; } }
            // What was just clicked and stands close by now has jumped, it does not roll; and nothing rolls faster than 2500 points in a second.
            if (near != null && !clicked.Exists(delegate (Thing q) { return q.Holds(near.X, near.Y); }) && best < Math.Max(40 * f.dots, (hit.x1 - hit.x0) * 2.5) && best / f.dots / dt < 2.5 && Math.Abs(near.n - hit.n) * 3 < hit.n) { known = true; if (best > f.grain) { vx = (hit.X - near.X) / dt; vy = (hit.Y - near.Y) / dt; movers = true; } }
          }
          // Where things move, or nobody knows yet whether they do, a new one is looked at for one picture more, which tells where it is going. When none comes, it stands still.
          act = known || !(movers || opening) || f.then || (waits >= 0 && shown - waits >= 55);
          if (!act) { if (waits < 0) waits = shown; }
          else { opening = false; if (!known && waits >= 0) since = waits; waits = -1; hit.at = shown; spent.Add(hit); bool there = f.then && f.combo.Length == 0; x = there ? f.thenX : look.X + hit.X; y = there ? f.thenY : look.Y + hit.Y; }
        }
      }
      if (!act) continue;
      string stop; lock (acting) stop = Act(f, x, y, vx, vy, shown, since);
      if (stop.Length > 0) { f.End(stop); return; }
      if (f.combo.Length == 0 && !f.change && !f.then) checks.Add(Ms());
      bool over; lock (f) over = f.left <= 0 && (checks.Count == 0 || !movers); if (over) f.End("done"); // the last one is looked after for a moment
    }
  }
  /// How far the nearest of them is from a thing.
  static double Gap(Thing a, List<Thing> l) { double best = double.MaxValue; foreach (Thing b in l) best = Math.Min(best, Math.Sqrt(Math.Pow(b.X - a.X, 2) + Math.Pow(b.Y - a.Y, 2))); return best; }
  /// Where a thing seen at x, y is by the time the click arrives; a moving one never outside the place that is watched.
  static void Ahead(Reflex f, double x, double y, double vx, double vy, double shown, out int px, out int py) {
    if (vx != 0 || vy != 0) { double t = Ms() - shown + f.lead; x = Clamp(x + vx * t, f.area.X, f.area.Right - 1); y = Clamp(y + vy * t, f.area.Y, f.area.Bottom - 1); }
    px = (int)Math.Round(x); py = (int)Math.Round(y);
  }
  /// The click or the key; what stood in the way, or nothing. Under the lock of `acting`.
  static string Act(Reflex f, double x, double y, double vx, double vy, double shown, double since) {
    if (!SamePage(f)) return ""; bool keys = f.combo.Length > 0; int px, py; Ahead(f, x, y, vx, vy, shown, out px, out py);
    if (keys ? AskKeys() : AskAt(px, py)) return ASKS;
    uint front = RealPid(Native.GetForegroundWindow()); // 0: just changing
    if (f.pid != 0 && front == f.pid) f.inFront = true; else if (f.pid != 0 && front != 0 && (keys || f.inFront)) return "another app came to the front";
    if (!keys) {
      IntPtr h = RootAt(px, py); if (h == IntPtr.Zero) return "there is no window at that point";
      if (f.pid != 0 && PidOf(h) != f.pid && RealPid(Native.GetAncestor(h, 2)) != f.pid) return "another window lies over that place";
      Reachable(h);
      if (f.never != null) { string n = NameAt(px, py); if (n.Length > 0 && f.never.IsMatch(n)) return "there is \"" + Clip(n, 60) + "\" at that place now"; }
    }
    lock (f) { if (!f.on) return ""; f.done++; f.left--; } // stopped by the person's hand while it was looking
    int lag = (int)Math.Round(Math.Max(0, Ms() - since));
    try { if (keys) Key(D("combo", f.combo, "holdMs", 17)); else { Ahead(f, x, y, vx, vy, shown, out px, out py); QuickClick(px, py); } }
    catch (Exception) { lock (f) { f.done--; f.left++; } throw; } // Windows did not take it: it does not count
    lock (f) { f.lags.Add(lag); f.spots.Add(new object[] { px, py, (int)(clock.ElapsedMilliseconds - f.began) }); }
    return "";
  }
  /// A click as short as a page that draws 60 pictures a second still sees.
  static void QuickClick(int x, int y) {
    uint down = Native.GetSystemMetrics(23) != 0 ? 0x08u : 0x02u; // 23: the user has swapped the buttons
    lock (hand) {
      Borrow(); MoveTo(x, y); Thread.Sleep(2);
      if (beside) { Native.POINT c; if (Native.GetCursorPos(out c) && (c.X != x || c.Y != y)) { movedAt = clock.ElapsedMilliseconds; MoveTo(x, y); } } // their hand is moving it this very moment
      Mouse(down, 0, 0, 0); try { Thread.Sleep(17); } finally { Mouse(down * 2, 0, 0, 0); }
      Used(); Mark();
    }
  }
  static void ReactEnd(string why) { Reflex f = reflex; if (f != null) f.End(why); }
  static Dictionary<string, object> ReactStatus() {
    Reflex f = reflex; if (f == null) return D("ok", true, "on", false, "done", 0, "why", "", "lagMs", 0, "lagMax", 0, "spots", new object[0]);
    if (clock.ElapsedMilliseconds > f.until) f.End("time");
    lock (f) { List<int> l = new List<int>(f.lags); l.Sort(); int from = Math.Max(0, f.spots.Count - 40); return D("ok", true, "on", f.on, "done", f.done, "why", f.why, "page", f.page != null, "missed", f.missed, "lagMs", l.Count == 0 ? 0 : l[l.Count / 2], "lagMax", l.Count == 0 ? 0 : l[l.Count - 1], "spots", f.spots.GetRange(from, f.spots.Count - from).ToArray()); }
  }
  static Dictionary<string, object> ReactStop() { ReactEnd("stopped"); return ReactStatus(); }
  // ---------------------------------------------------------------- the eyes and hands of a small program
  // One that the AI has written (plays.js) for a stretch in which everything goes by the hundredth of a second. `eyes` tells where the areas of a color are right now, what color stands at
  // a point, and when that was seen; `hand` presses, moves and lets go, at a moment of the clock when one is given. Only the part of the screen that is asked for is copied.
  static Look eye; static long eyeFrame = 0, eyeSeen = 0; static double eyeTaken = -1000; static Rectangle eyePart; static List<Rectangle> eyeHid = new List<Rectangle>(); static byte[] eyeMask = new byte[0]; // under the lock of `watch`
  static bool Within(List<Rectangle> l, double x, double y) { foreach (Rectangle q in l) if (q.Contains((int)Math.Floor(x), (int)Math.Floor(y))) return true; return false; }
  /// `after`: a newer picture than this one is wanted; it is there when Windows has put the screen together once more.
  static unsafe Dictionary<string, object> Eyes(Dictionary<string, object> r) {
    object[] asks = Get(r, "ask") as object[]; if (asks == null) asks = new object[0]; bool next = Get(r, "after") != null && Num(r, "after", -1) >= eyeFrame;
    if (next && Num(r, "after", -1) > eyeFrame + 1e9) { // only a wait, to the millisecond: the last bit of a longer one, where the clock is exact
      double end = Ms() + Clamp(Num(r, "wait", 0), 0, 100); for (double left; (left = end - Ms()) > 0.3 && !Called(); ) { if (left > 3) Thread.Sleep(1); else Thread.SpinWait(500); } return D("ok", true, "frame", eyeFrame, "at", eyeSeen, "now", NowMs(), "saw", new object[0]);
    }
    if (next) { double was = eyeTaken; long until = clock.ElapsedMilliseconds + (long)Clamp(Num(r, "wait", 0), 0, 100); do { if (Native.DwmFlush() != 0) Thread.Sleep(8); } while (Ms() - was < 3 && clock.ElapsedMilliseconds < until); }
    lock (watch) {
      if (!watching) throw new HelperError("no_frame", "no frame yet"); if (Dark().Length > 0) throw new HelperError("no_frame", "there is no picture of the screen right now");
      Rectangle all = WhereNow(), part = Rectangle.Empty; int many = Math.Min(12, asks.Length); Rectangle[] where = new Rectangle[many]; bool pieces = false; double old = Clamp(Num(r, "old", 6), 6, 40);
      for (int i = 0; i < many; i++) {
        Dictionary<string, object> q = asks[i] as Dictionary<string, object>; if (q == null) continue; Dictionary<string, object> g = Get(q, "within") as Dictionary<string, object>, piece = Get(q, "part") as Dictionary<string, object>;
        if (piece != null) pieces = true; Rectangle a = piece != null ? Piece(piece) : Get(q, "color") == null ? new Rectangle((int)Math.Floor(Num(q, "x", 0)) - 2, (int)Math.Floor(Num(q, "y", 0)) - 2, 5, 5) : g == null ? all
          : Rectangle.FromLTRB((int)Math.Floor(Num(g, "x", 0)), (int)Math.Floor(Num(g, "y", 0)), (int)Math.Ceiling(Num(g, "x", 0) + Num(g, "w", 0)), (int)Math.Ceiling(Num(g, "y", 0) + Num(g, "h", 0)));
        a.Intersect(all); if (a.Width < 1 || a.Height < 1) continue; where[i] = a; part = part.IsEmpty ? a : Rectangle.Union(part, a);
      }
      if (pieces && !part.IsEmpty) part = all; // whoever asks for one piece asks for its neighbours next: one picture for all of them
      if (eye == null || eye.X != all.X || eye.Y != all.Y || eye.W != all.Width || eye.H != all.Height) { if (eye != null) eye.Dispose(); eye = new Look(all); eyePart = Rectangle.Empty; }
      if (part.IsEmpty) { if (next) { eyeFrame++; eyeTaken = Ms(); eyeSeen = NowMs(); eyePart = Rectangle.Empty; } }
      else if (next || Ms() - eyeTaken > old || !eyePart.Contains(part)) {
        List<Rectangle> kept = Veil.places; List<string> named = Veil.names;
        try {
          Veil.Look(clock.ElapsedMilliseconds); List<Rectangle> before = Veil.places; if (!eye.Take(part)) throw new HelperError("no_frame", "Windows gives no picture of the screen right now");
          eyeTaken = Ms(); eyeSeen = NowMs(); eyePart = part; eyeFrame++; Veil.Look(clock.ElapsedMilliseconds); eyeHid = new List<Rectangle>(Veil.places); foreach (Rectangle q in before) if (!eyeHid.Contains(q)) eyeHid.Add(q);
        } finally { Veil.places = kept; Veil.names = named; } // those belong to the picture that is kept
      }
      List<Rectangle> hid = new List<Rectangle>(eyeHid); hid.AddRange(Rects(Get(r, "mask"))); List<object> saw = new List<object>();
      for (int i = 0; i < many; i++) {
        Dictionary<string, object> q = asks[i] as Dictionary<string, object>; if (q == null) { saw.Add(null); continue; } object[] c = Get(q, "color") as object[]; Rectangle a = where[i]; bool none = a.Width < 1 || a.Height < 1;
        if ((Get(q, "part") as Dictionary<string, object>) != null) { // every point of a small part at once, three bytes each: whoever follows an edge asks for hundreds of them
          Rectangle g = Piece((Dictionary<string, object>)Get(q, "part")); bool covered = none || g.Width < 1 || g.Height < 1 || (long)g.Width * g.Height > 20000; foreach (Rectangle h in hid) if (h.IntersectsWith(g)) covered = true; if (covered) { saw.Add(null); continue; }
          byte[] d = new byte[g.Width * g.Height * 3]; int k = 0; for (int y = 0; y < g.Height; y++) for (int x = 0; x < g.Width; x++) { int[] m = Mean(eye.Px, eye.W, eye.H, Math.Min(all.Right - 1, Math.Max(all.X, g.X + x)) - eye.X, Math.Min(all.Bottom - 1, Math.Max(all.Y, g.Y + y)) - eye.Y, 1); d[k++] = (byte)m[0]; d[k++] = (byte)m[1]; d[k++] = (byte)m[2]; }
          saw.Add(D("x", g.X, "y", g.Y, "w", g.Width, "h", g.Height, "rgb", Convert.ToBase64String(d))); continue;
        }
        if (c == null) { double x = Num(q, "x", 0), y = Num(q, "y", 0); saw.Add(none || !all.Contains((int)Math.Floor(x), (int)Math.Floor(y)) || Within(hid, x, y) ? null : Mean(eye.Px, eye.W, eye.H, (int)Math.Floor(x) - eye.X, (int)Math.Floor(y) - eye.Y, 2)); continue; }
        if (none || c.Length < 3) { saw.Add(new object[0]); continue; } a.Offset(-eye.X, -eye.Y);
        saw.Add(Areas(eye.Px, eye.W, new int[] { (int)Num(c[0], 0), (int)Num(c[1], 0), (int)Num(c[2], 0) }, Num(q, "wide", 0), a, hid));
      }
      return D("ok", true, "frame", eyeFrame, "at", eyeSeen, "now", NowMs(), "saw", saw.ToArray());
    }
  }
  static Rectangle Piece(Dictionary<string, object> g) { return new Rectangle((int)Math.Floor(Num(g, "x", 0)), (int)Math.Floor(Num(g, "y", 0)), (int)Num(g, "w", 0), (int)Num(g, "h", 0)); }
  /// Is it a shade of the same color, lighter, darker or paler? `wide`: how many degrees apart they may stand on the wheel of colors.
  static bool Shade(int c0, int c1, int c2, int[] w, double wide) {
    int m1, d1, m2, d2; double a = Hue(c0, c1, c2, out d1, out m1), b = Hue(w[0], w[1], w[2], out d2, out m2), off = Math.Abs(a - b); return d1 >= 40 && m1 >= m2 - 40 && Math.Min(off, 360 - off) <= wide;
  }
  static double Hue(int r, int g, int b, out int d, out int most) {
    most = Math.Max(r, Math.Max(g, b)); d = most - Math.Min(r, Math.Min(g, b)); if (d == 0) return 0; double k = d, h = most == r ? (g - b) / k : most == g ? (b - r) / k + 2 : (r - g) / k + 4; return (h < 0 ? h + 6 : h) * 60;
  }
  /// The areas of a color in a part `a` of the picture that is `w` wide, the largest first: x and y of the middle, left, top, right, bottom, size, in points of the screen. Every second point where the part is large.
  static unsafe object[] Areas(byte* p, int w, int[] want, double wide, Rectangle a, List<Rectangle> hid) {
    double dots = Dots(); long size = (long)a.Width * a.Height; int s = size > 6000000 ? 3 : size > 90000 * dots * dots ? 2 : 1, gw = a.Width / s, gh = a.Height / s; if (gw < 1 || gh < 1) return new object[0];
    int n = gw * gh; if (eyeMask.Length < n) eyeMask = new byte[n]; else Array.Clear(eyeMask, 0, n); byte[] m = eyeMask; int c0 = want[0], c1 = want[1], c2 = want[2];
    for (int y = 0; y < gh; y++) { byte* q = p + ((long)(a.Y + y * s) * w + a.X) * 4; int row = y * gw; for (int x = 0; x < gw; x++, q += s * 4) if (Math.Abs(q[2] - c0) + Math.Abs(q[1] - c1) + Math.Abs(q[0] - c2) <= 90 || (wide > 0 && Shade(q[2], q[1], q[0], want, wide))) m[row + x] = 1; }
    List<double[]> found = new List<double[]>(); Stack<int> todo = new Stack<int>();
    for (int k = 0; k < n; k++) {
      if (m[k] != 1) continue; int many = 0, x0 = gw, x1 = 0, y0 = gh, y1 = 0; long sx = 0, sy = 0; m[k] = 2; todo.Push(k);
      while (todo.Count > 0) {
        int q = todo.Pop(), x = q % gw, y = q / gw; many++; sx += x; sy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (int v = Math.Max(0, y - 1); v <= Math.Min(gh - 1, y + 1); v++) for (int u = Math.Max(0, x - 1); u <= Math.Min(gw - 1, x + 1); u++) { int o = v * gw + u; if (m[o] == 1) { m[o] = 2; todo.Push(o); } }
      }
      if (many < 3) continue; int ox = eye.X + a.X, oy = eye.Y + a.Y;
      found.Add(new double[] { Math.Round(ox + ((double)sx / many + 0.5) * s, 1), Math.Round(oy + ((double)sy / many + 0.5) * s, 1), ox + x0 * s, oy + y0 * s, ox + (x1 + 1) * s, oy + (y1 + 1) * s, (double)many * s * s });
    }
    found.Sort(delegate (double[] one, double[] other) { return other[6].CompareTo(one[6]); }); List<object> res = new List<object>(); foreach (double[] f in found) { if (res.Count >= 40) break; if (!Within(hid, f[0], f[1])) res.Add(f); }
    return res.ToArray();
  }
  // What the hand of a program holds: the button, and the keys by their names. Under the lock of `hand` for the button, of `acting` for the keys.
  static bool gripped = false, handKnown = false; static int handX, handY; static readonly Dictionary<string, List<int>> pressed = new Dictionary<string, List<int>>();
  static uint MainButton() { return Native.GetSystemMetrics(23) != 0 ? 0x08u : 0x02u; } // 23: the user has swapped the buttons
  static void Lift() { lock (hand) { if (!gripped) return; gripped = false; try { Mouse(MainButton() * 2, 0, 0, 0); } finally { Used(); Mark(); } } }
  static void KeyOff(string name) { List<int> k; lock (acting) { if (!pressed.TryGetValue(name, out k)) return; pressed.Remove(name); for (int i = k.Count - 1; i >= 0; i--) LetGo(k[i]); Mark(); } }
  /// Nothing stays pressed: at the end of a program, and when whoever started it is gone.
  static void HandOff() { try { Lift(); } catch (HelperError) { } foreach (string k in new List<string>(pressed.Keys)) try { KeyOff(k); } catch (HelperError) { } handKnown = false; }
  /// Has that moment come? It is waited for; when something comes in meanwhile, it is asked for again.
  static bool TooEarly(Dictionary<string, object> r) {
    if (Get(r, "when") == null) return false; double t = Num(r, "when", 0); long end = clock.ElapsedMilliseconds + 4000;
    for (double left; (left = t - NowMs()) > 1 && clock.ElapsedMilliseconds < end && !Called(); ) { if (left > 3) Thread.Sleep(1); else Thread.SpinWait(2000); } return t - NowMs() > 2;
  }
  /// One deed. Another program in front, a question of the computer, or something with a name that is never pressed unasked stands in the way of it, and is said.
  static Dictionary<string, object> Hand(Dictionary<string, object> r) {
    string what = Str(r, "do"); int x = (int)Math.Round(Num(r, "x", 0)), y = (int)Math.Round(Num(r, "y", 0)); uint pid = (uint)Math.Max(0.0, Num(r, "pid", 0)); if (what == "off") { HandOff(); return D("ok", true); }
    if (what == "keyup") { TooEarly(r); KeyOff(Str(r, "key").ToLowerInvariant()); return D("ok", true); } if (what == "up" && !gripped) return D("ok", true, "did", NowMs());
    if (what != "up" && Dark() == "locked") { HandOff(); throw new HelperError("locked", "the screen is locked"); } if (TooEarly(r)) return D("ok", true, "early", true);
    if (what == "keydown") {
      string name = Str(r, "key").ToLowerInvariant(); if (pressed.ContainsKey(name)) return D("ok", true); uint front = RealPid(Native.GetForegroundWindow());
      if (pid != 0 && front != 0 && front != pid) { HandOff(); throw new HelperError("elsewhere", "another app came to the front"); } if (AskKeys()) throw new HelperError("system_asks", ASKS);
      List<int> keys = new List<int>(); int key; Combo(name, keys, out key); keys.Add(key); Reachable(Native.GetForegroundWindow());
      lock (acting) { pressed[name] = keys; try { foreach (int k in keys) Press(KeyInput(k, false)); } catch (HelperError) { KeyOff(name); throw; } Mark(); } return D("ok", true, "did", NowMs());
    }
    if (what != "click" && what != "down" && what != "move" && what != "up") throw new HelperError("bad_request", "this is no deed of the hand: " + what);
    if (what == "click" || what == "down") {
      IntPtr h = RootAt(x, y); if (h == IntPtr.Zero) throw new HelperError("in_the_way", "there is no window at that point"); if (AskAt(x, y)) { HandOff(); throw new HelperError("system_asks", ASKS); }
      if (pid != 0 && PidOf(h) != pid && RealPid(Native.GetAncestor(h, 2)) != pid) { HandOff(); throw new HelperError("elsewhere", "another window lies over that place"); } Reachable(h); string never = Str(r, "never");
      if (never.Length > 0) { string n = NameAt(x, y); try { if (n.Length > 0 && System.Text.RegularExpressions.Regex.IsMatch(n, never, System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant)) throw new HelperError("never", "there is \"" + Clip(n, 60) + "\" at that place"); } catch (ArgumentException) { throw new HelperError("bad_never", "the words to stay away from could not be read"); } }
    }
    if (what == "click") { Lift(); lock (acting) QuickClick(x, y); }
    else if (what == "down") { if (!gripped) lock (hand) { Borrow(); MoveTo(x, y); Thread.Sleep(3); Mouse(MainButton(), 0, 0, 0); handX = x; handY = y; gripped = true; Native.GetCursorPos(out seen); Mark(); } }
    else if (what == "up") { lock (hand) { MoveTo(x, y); handX = x; handY = y; } Thread.Sleep(4); Lift(); }
    else { // over: as evenly as a hand, in so many ms
      Native.POINT c; int fx = handX, fy = handY; if (!handKnown && !gripped && Native.GetCursorPos(out c)) { fx = c.X; fy = c.Y; } int n = Math.Max(1, (int)(Clamp(Num(r, "ms", 0), 0, 3000) / 8));
      for (int i = 1; i <= n && (i == 1 || !Called()); i++) { lock (hand) { if (i == 1) Borrow(); int px = fx + (int)Math.Round((x - fx) * (double)i / n), py = fy + (int)Math.Round((y - fy) * (double)i / n); MoveTo(px, py); handX = px; handY = py; Native.GetCursorPos(out seen); Mark(); } if (n > 1) Thread.Sleep(8); }
      handKnown = true; return D("ok", true, "did", NowMs());
    }
    handX = x; handY = y; handKnown = true; return D("ok", true, "did", NowMs());
  }
  // What moves: the AI gets a picture now and then, and in one picture nothing moves. So a few pictures of the last second are kept, small, and when it is asked the areas of one color in them are compared:
  // the same thing, a little further in each of them, moves. Its place and its speed are told in numbers, which any AI can use, also one that cannot see. In memory only; under the lock of `watch`.
  static class Movers {
    class Small { public double at; public int w, h, s; public int[] px; public Rectangle area; }
    class Blob { public double x, y; public int w, h, n, r, g, b; public bool edge; }
    static readonly List<Small> kept = new List<Small>();
    public static void Clear() { kept.Clear(); }
    static unsafe Small Shrunk(byte* p, Rectangle a, double now) {
      Small s = new Small(); s.s = Math.Max(2, (int)Math.Round(a.Width / 900.0)); s.w = a.Width / s.s; s.h = a.Height / s.s; s.area = a; s.at = now; s.px = new int[s.w * s.h]; long line = (long)a.Width * 4; int half = s.s / 2;
      for (int y = 0; y < s.h; y++) { byte* q = p + (long)y * s.s * line; int o = y * s.w; for (int x = 0; x < s.w; x++, q += s.s * 4) { byte* b = q + half * 4, c = q + half * line, d = c + half * 4; s.px[o + x] = ((q[2] + b[2] + c[2] + d[2]) >> 2) << 16 | ((q[1] + b[1] + c[1] + d[1]) >> 2) << 8 | ((q[0] + b[0] + c[0] + d[0]) >> 2); } } return s;
    }
    public static unsafe void See(byte* p, Rectangle a, double now) {
      if (kept.Count > 0 && kept[kept.Count - 1].area != a) kept.Clear(); if (kept.Count > 0 && now - kept[kept.Count - 1].at < 190) return;
      kept.Add(Shrunk(p, a, now)); while (kept.Count > 7 || (kept.Count > 1 && now - kept[0].at > 1400)) kept.RemoveAt(0);
    }
    /// The areas of about one color, but for the large ones that things stand on.
    static List<Blob> Blobs(Small s) {
      int w = s.w, h = s.h; int[] m = (int[])s.px.Clone(); List<Blob> res = new List<Blob>(); Stack<int> todo = new Stack<int>(4096);
      for (int k = 0; k < m.Length; k++) {
        if (m[k] < 0) continue; int c = m[k], r = c >> 16, g = (c >> 8) & 255, b = c & 255, n = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; long sx = 0, sy = 0; m[k] = -1; todo.Push(k);
        while (todo.Count > 0) {
          int q = todo.Pop(), x = q % w, y = q / w; n++; sx += x; sy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          for (int side = 0; side < 4; side++) { int o = side == 0 ? (x > 0 ? q - 1 : -1) : side == 1 ? (x + 1 < w ? q + 1 : -1) : side == 2 ? (y > 0 ? q - w : -1) : (y + 1 < h ? q + w : -1); if (o < 0) continue; int v = m[o]; if (v >= 0 && Math.Abs((v >> 16) - r) + Math.Abs(((v >> 8) & 255) - g) + Math.Abs((v & 255) - b) <= 60) { m[o] = -1; todo.Push(o); } }
        }
        int bw = x1 - x0 + 1, bh = y1 - y0 + 1; if (n < 20 || bw < 4 || bh < 4 || bw > w / 3 || bh > h / 2 || n < 0.35 * bw * bh) continue;
        Blob f = new Blob(); f.x = (double)sx / n; f.y = (double)sy / n; f.w = bw; f.h = bh; f.n = n; f.r = r; f.g = g; f.b = b; f.edge = x0 == 0 || y0 == 0 || x1 == w - 1 || y1 == h - 1; res.Add(f);
      }
      return res;
    }
    static bool Same(Blob a, Blob b) { return Math.Abs(a.r - b.r) + Math.Abs(a.g - b.g) + Math.Abs(a.b - b.b) <= 70 && Math.Abs(a.w - b.w) <= Math.Max(2, b.w / 4) && Math.Abs(a.h - b.h) <= Math.Max(2, b.h / 4) && a.n * 10 <= b.n * 14 && b.n * 10 <= a.n * 14; }
    static double Far(Blob a, double x, double y) { return Math.Sqrt((a.x - x) * (a.x - x) + (a.y - y) * (a.y - y)); }
    static bool Any(List<Blob> l, Blob like, double x, double y, double within) { foreach (Blob o in l) if (Same(o, like) && Far(o, x, y) < within) return true; return false; }
    /// What was a little further back in each of the last pictures, in points of the screen and points a second; the largest first.
    public static unsafe Dictionary<string, object> Tell(Dictionary<string, object> r) {
      Small last, first = null, mid = null; List<Rectangle> hid; double t;
      lock (watch) {
        if (!watching) throw new HelperError("no_frame", "no frame yet"); Grab(16); if (frames == 0 || watchError.Length > 0) return D("ok", true, "moves", new object[0]); t = Ms(); last = Shrunk((byte*)bits, area, t); hid = new List<Rectangle>(Veil.places); hid.AddRange(Rects(Get(r, "mask")));
        foreach (Small s in kept) if (first == null && t - s.at >= 350 && t - s.at <= 1400 && s.area == area) first = s; if (first == null) return D("ok", true, "moves", new object[0]); double half = (t - first.at) / 2;
        foreach (Small s in kept) if (s.at > first.at && s.area == area && t - s.at >= half / 2 && (mid == null || Math.Abs(t - s.at - half) < Math.Abs(t - mid.at - half))) mid = s;
      }
      double span = t - first.at; List<Blob> a = Blobs(first), b = Blobs(last), c = mid == null ? null : Blobs(mid); List<KeyValuePair<int, object>> found = new List<KeyValuePair<int, object>>();
      foreach (Blob q0 in b) {
        Blob q = q0; if (q.edge || Any(a, q, q.x, q.y, 1.2)) continue; // it stands there as before
        List<Blob> from = a.FindAll(delegate (Blob p) { return Same(p, q) && Far(p, q.x, q.y) <= last.w * 0.5 && !Any(b, p, p.x, p.y, 1.2); }); from.Sort(delegate (Blob one, Blob other) { return Far(one, q.x, q.y).CompareTo(Far(other, q.x, q.y)); }); Blob was = null;
        // Of several of one kind each is the one that was halfway there in between.
        foreach (Blob p in from) { double way = Far(p, q.x, q.y); if (c == null) { if (way < q.w + q.h) was = p; } else { double f = (mid.at - first.at) / span; if (Any(c, q, p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f, 2 + 0.2 * way)) was = p; } if (was != null) break; }
        if (was == null) continue; double x = last.area.X + (q.x + 0.5) * last.s, y = last.area.Y + (q.y + 0.5) * last.s; if (Within(hid, x, y)) continue;
        found.Add(new KeyValuePair<int, object>(q.n, D("x", Math.Round(x), "y", Math.Round(y), "w", q.w * last.s, "h", q.h * last.s, "vx", Math.Round((q.x - was.x) * last.s * 1000 / span), "vy", Math.Round((q.y - was.y) * last.s * 1000 / span), "color", new int[] { q.r, q.g, q.b })));
      }
      found.Sort(delegate (KeyValuePair<int, object> one, KeyValuePair<int, object> other) { return other.Key.CompareTo(one.Key); }); List<object> res = new List<object>(); for (int i = 0; i < found.Count && i < 16; i++) res.Add(found[i].Value); return D("ok", true, "moves", res.ToArray(), "span", (int)span);
    }
  }
  /// `turn` {dx, dy, ms}: the mouse moves without a place, as a 3D game wants it that holds the pointer.
  static Dictionary<string, object> Turn(Dictionary<string, object> r) {
    double dx = Num(r, "dx", 0), dy = Num(r, "dy", 0), ms = Clamp(Num(r, "ms", 0), 0, 5000); int n = (int)Clamp(Math.Ceiling(Math.Max(ms / 8, Math.Max(Math.Abs(dx), Math.Abs(dy)) / 30)), 1, 400), ax = 0, ay = 0;
    Reachable(Native.GetForegroundWindow());
    lock (hand) {
      lent = false; // `Follow` would take these moves for the person's hand and put the mouse back, and the game would see that as a jerk. A game that holds the pointer leaves no place to bring it back to
      for (int i = 1; i <= n && (i == 1 || !Called()); i++) { int x = (int)Math.Round(dx * i / n), y = (int)Math.Round(dy * i / n); Mouse(0x0001, x - ax, y - ay, 0); ax = x; ay = y; if (i < n) Thread.Sleep(8); }
      Native.GetCursorPos(out seen); Mark();
    }
    return D("ok", true);
  }

  /// What an action did: waits, from picture to picture, until something is different from picture `since` and has been at rest for
  /// `quietMs`; nothing different within `firstMs` ends it too. Meanwhile the controls are read, so that they are there with the
  /// picture; they come along when nothing moved after they were read.
  static Dictionary<string, object> Settle(Dictionary<string, object> r) {
    long since = (long)Num(r, "since", -1), t0 = clock.ElapsedMilliseconds, began = -1, id, t = t0, still; int quiet = (int)Clamp(Num(r, "quietMs", 60), 0, 2000), first = (int)Clamp(Num(r, "firstMs", 150), 0, 2000), budget = (int)Clamp(Num(r, "budgetMs", 500), 0, 4000), polls = 0;
    Dictionary<string, object> ask = Get(r, "tree") as Dictionary<string, object>, got = null; Thread reader = null; long readAt = -1; bool settled;
    while (true) {
      lock (watch) { if (!watching) throw new HelperError("no_frame", "no picture is being watched"); Grab(0); t = clock.ElapsedMilliseconds; id = frames; still = t - changeAt; }
      polls++; if (began < 0 && id != since) began = t;
      if (ask != null && began >= 0 && readAt != id && (reader == null || !reader.IsAlive)) {
        readAt = id; got = null; reader = new Thread(delegate () { Dpi(); try { got = Tree(ask); } catch (Exception) { } }); reader.SetApartmentState(ApartmentState.MTA); reader.IsBackground = true; reader.Start();
      }
      if (began >= 0 ? t - began >= quiet && still >= quiet : t - t0 >= first) { settled = true; break; }
      if (t - t0 >= budget) { settled = false; break; }
      Thread.Sleep(6);
    }
    if (reader != null) reader.Join(3000);
    Dictionary<string, object> res = Status(); res["settled"] = settled; res["changed"] = began >= 0; res["waitedMs"] = (int)(t - t0); res["polls"] = polls;
    if (got != null && readAt == id && !reader.IsAlive) { res["tree"] = got; lock (watch) goodUntil = clock.ElapsedMilliseconds + 80; }
    return res;
  }
  static Dictionary<string, object> WatchStatus(int age) { lock (watch) if (watching) Grab(age); return Status(); }
  static Dictionary<string, object> Status() {
    object asks = watching ? AskOpen() : null;
    lock (watch) {
      long now = clock.ElapsedMilliseconds;
      return D("ok", true, "watching", watching, "frames", frames, "changedCells", changedCells, "stillMs", (int)(now - changeAt), "frameAgeMs", frames > 0 ? (int)(now - frameAt) : -1, "fps", fps, "width", area.Width, "height", area.Height,
        "pointsWidth", area.Width, "pointsHeight", area.Height, "originX", area.X, "originY", area.Y, "error", watchError, "dark", watching ? (Dark().Length > 0 ? Dark() : watchError.Length > 0 ? "broken" : "") : "", "changeId", changeFrame, "frameId", watchError.Length > 0 ? 0 : frames, "capturedAt", keptAt, "asks", asks);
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
      if (clock.ElapsedMilliseconds >= goodUntil) Grab(8); goodUntil = 0;
      if (frames == 0 || watchError.Length > 0) throw new HelperError("no_frame", watchError.Length > 0 ? watchError : "no frame yet");
      Remember();
      // Password fields are blacked out here, before any pixel leaves (`keep`: everything but these rectangles).
      using (Graphics g = Graphics.FromHdc(memDc)) {
        List<Rectangle> keep = Rects(Get(r, "keep")), mask = Rects(Get(r, "mask"));
        if (keep.Count > 0) using (Region rest = new Region(new Rectangle(0, 0, area.Width, area.Height))) { foreach (Rectangle k in keep) rest.Exclude(k); g.FillRegion(Brushes.Black, rest); }
        foreach (Rectangle v in Veil.places) mask.Add(Rectangle.Inflate(new Rectangle(v.X - area.X, v.Y - area.Y, v.Width, v.Height), 1, 1)); // and the windows that stay hidden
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
          Dictionary<string, object> res = D("ok", true, "jpeg", Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length), "width", w, "height", h, "pointsWidth", src.Width, "pointsHeight", src.Height, "originX", area.X + src.X, "originY", area.Y + src.Y, "scale", (double)w / src.Width, "frameId", frames, "capturedAt", keptAt); if (Veil.names.Count > 0) res["hidden"] = Veil.names.ToArray(); return res;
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

  // ---------------------------------------------------------------- --record <pid,pid>
  // The person shows a job once by hand. This only listens, sends nothing itself, and says what was done, one line each, in the same words as the Mac's helper (Record.swift):
  // start and app (which program is in front), click (with the name of what was clicked), drag, scroll, key, text (what was typed into one field, once it is over), secret (something was typed
  // into a field for a password: what, is not read), page (the address the browser went to), end. The programs whose numbers are given, SwoopDive's own, are left out.
  static class Recording {
    static readonly HashSet<uint> hides = new HashSet<uint>(); static readonly Queue<Action> works = new Queue<Action>(); static volatile bool closing = false;
    static void Do(Action a) { lock (works) { if (works.Count < 2000) works.Enqueue(a); System.Threading.Monitor.Pulse(works); } }
    class Seen { public string Role = "", Name = "", Of = "", File = "", App = "", Title = ""; public List<string> Way = new List<string>(); public bool Secure; public object On; public uint Pid; public System.Windows.Rect Box = System.Windows.Rect.Empty; public AutomationElement El; public IntPtr Root; }
    class Typing { public Seen S = new Seen(); public string Before, Now, Keys = "", After = ""; public bool Loose, Typed, Secret; }
    static Typing field; static IntPtr frontWas; static uint frontPid; static Seen overWhat; static int overX, overY; static long overAt; static Seen downOn; static int downX, downY, clicks; static long downAt = -10000; static int wheelY, wheelX, turns; static string fileWas = ""; static long fileAt = -10000; static int stirred;
    static readonly System.Text.RegularExpressions.Regex HOLDS = new System.Text.RegularExpressions.Regex("^(Button|SplitButton|Hyperlink|MenuItem|ComboBox|CheckBox|RadioButton|Edit|Document|TabItem|ListItem|TreeItem|Slider|Spinner)$"), SPACES = new System.Text.RegularExpressions.Regex("\\s+");
    static string Line(string s, int n) { return Clip(SPACES.Replace(s ?? "", " ").Trim(), n); }
    /// The words of this helper for a control, as the Mac says them, so that one reader understands both.
    static string Said(string role, AutomationElement e) {
      if (role == "Edit") { object n = Cached(e, AutomationElement.NativeWindowHandleProperty); int h = 0; try { h = n is int ? (int)n : e.Current.NativeWindowHandle; } catch (Exception) { } if (h != 0 && ClassOf(new IntPtr(h)).StartsWith("Edit", StringComparison.OrdinalIgnoreCase) && (Native.GetWindowLong(new IntPtr(h), -16) & 0x4) != 0) return "AXTextArea"; return "AXTextField"; } // 0x4: several lines
      switch (role) { case "Document": return "AXTextArea"; case "Button": case "SplitButton": return "AXButton"; case "Hyperlink": return "AXLink"; case "ComboBox": return "AXPopUpButton"; case "CheckBox": return "AXCheckBox"; case "RadioButton": return "AXRadioButton"; case "TabItem": return "AXTab"; case "MenuItem": return "AXMenuItem"; case "Slider": return "AXSlider"; case "Text": return "AXStaticText"; case "Image": return "AXImage"; case "Window": return "AXWindow"; default: return "AX" + role; }
    }
    static string NameFor(AutomationElement e, string role) {
      string n = ""; try { n = Line(e.Current.Name, 120); } catch (Exception) { }
      if (n.Length == 0 && (role == "Edit" || role == "ComboBox")) try { AutomationElement l = e.Current.LabeledBy; if (l != null) n = Line(l.Current.Name, 120); if (n.Length == 0) n = Line(e.Current.HelpText, 120); } catch (Exception) { }
      return role == "Document" || role == "Pane" || role == "Window" || role == "Group" ? "" : n;
    }
    static Seen Look(AutomationElement leaf, IntPtr root) {
      Seen s = new Seen(); s.Root = root; if (root != IntPtr.Zero) { Dictionary<string, object> a = AppOf(root); s.App = Str(a, "name"); s.Title = Str(a, "title"); s.Pid = RealPid(root); }
      if (leaf == null) return s; AutomationElement e = leaf, hold = null; string role = "";
      for (int i = 0; i < 6 && e != null; i++) { e = e.GetUpdatedCache(Ask(TreeScope.Element)); role = RoleOf(e); if (HOLDS.IsMatch(role)) { hold = e; break; } if (role == "Window") break; e = TreeWalker.ControlViewWalker.GetParent(e); }
      AutomationElement t = hold ?? leaf.GetUpdatedCache(Ask(TreeScope.Element)); role = RoleOf(t); s.El = t; s.Role = Said(role, t); s.Name = NameFor(t, role); object b = Cached(t, AutomationElement.BoundingRectangleProperty); if (b is System.Windows.Rect) s.Box = (System.Windows.Rect)b;
      s.Secure = Is(Cached(t, AutomationElement.IsPasswordProperty)); if (role == "CheckBox") { object g = Cached(t, TogglePattern.ToggleStateProperty); if (g is ToggleState && (ToggleState)g != ToggleState.Indeterminate) s.On = (ToggleState)g == ToggleState.On; }
      string kind = ClassOf(root); if (kind == "Shell_TrayWnd" || kind == "Shell_SecondaryTrayWnd") { s.Role = "taskbar"; int cut = s.Name.LastIndexOf(" - ", StringComparison.Ordinal); if (cut > 0) s.Name = s.Name.Substring(0, cut); }
      else if (role == "MenuItem") { // the way to it: File > Save as
        s.Way.Add(s.Name); try { AutomationElement q = TreeWalker.ControlViewWalker.GetParent(t); bool bar = false; for (int i = 0; i < 10 && q != null; i++) { string r = RoleOf(q.GetUpdatedCache(Ask(TreeScope.Element))); if (r == "MenuItem") s.Way.Insert(0, NameFor(q, r)); else if (r == "MenuBar") { bar = true; break; } else if (r == "Window") break; q = TreeWalker.ControlViewWalker.GetParent(q); } if (bar && s.Way.Count == 1) s.Role = "AXMenuBarItem"; } catch (Exception) { }
        if (s.Role == "AXMenuBarItem") menuAt = s.Name; else if (s.Way.Count == 1 && menuAt.Length > 0) { s.Way.Insert(0, menuAt); } // the open menu of an old program is a window of its own and does not know whose it is
      }
      else if (role == "ListItem") { // an entry of an open list: the field it belongs to
        try { AutomationElement q = TreeWalker.ControlViewWalker.GetParent(t); for (int i = 0; i < 4 && q != null; i++) { string r = RoleOf(q.GetUpdatedCache(Ask(TreeScope.Element))); if (r == "ComboBox") { s.Of = NameFor(q, r); break; } if (r == "Window") break; q = TreeWalker.ControlViewWalker.GetParent(q); } } catch (Exception) { }
        if (s.Of.Length == 0 && kind == "ComboLBox" && field != null) s.Of = field.S.Name; s.Role = s.Of.Length > 0 ? "AXMenuItem" : "AXStaticText"; if (s.Of.Length > 0) s.Way.Add(s.Name);
      }
      if (s.Role != "AXMenuItem" && s.Role != "AXMenuBarItem") menuAt = ""; return s;
    }
    static string menuAt = "";
    static Seen LookAt(int x, int y) {
      IntPtr root = Native.GetAncestor(RootAt(x, y), 2); uint pid = root == IntPtr.Zero ? 0 : RealPid(root); if (hides.Contains(pid) || Mute(root)) { Seen o = new Seen(); o.Pid = pid; o.Root = root; return o; }
      AutomationElement e = null; try { e = At(x, y); } catch (Exception) { } try { return Look(e, root); } catch (Exception) { return Look(null, root); }
    }
    static bool Ours(Seen s) { return s != null && hides.Contains(s.Pid); }
    /// Which one of several with the same name, counted as one reads; 0: there is only one, or it takes too long to know. The only control among mere words is the only one: a display shows "7" as soon as the key "7" is pressed.
    static int Nth(Seen s) {
      if (s.Name.Length == 0 || s.Box.IsEmpty || s.Root == IntPtr.Zero || s.Role.StartsWith("AXMenu", StringComparison.Ordinal) || s.Role == "taskbar") return 0; int found = 0; AutoResetEvent ready = new AutoResetEvent(false);
      Thread t = new Thread(delegate () { try { Dpi(); AutomationElementCollection all; using (Ask(TreeScope.Element).Activate()) all = AutomationElement.FromHandle(s.Root).FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.NameProperty, s.El.Current.Name)); List<System.Windows.Rect> l = new List<System.Windows.Rect>(), works = new List<System.Windows.Rect>();
        foreach (AutomationElement e in all) { object v = Cached(e, AutomationElement.BoundingRectangleProperty); if (!(v is System.Windows.Rect) || Is(Cached(e, AutomationElement.IsOffscreenProperty))) continue; System.Windows.Rect b = (System.Windows.Rect)v; if (b.IsEmpty || b.Width <= 0 || b.Height <= 0) continue; double mx = b.X + b.Width / 2, my = b.Y + b.Height / 2; bool same = false; if (HOLDS.IsMatch(RoleOf(e))) works.Add(b); foreach (System.Windows.Rect o in l) if (Math.Abs(o.X + o.Width / 2 - mx) < 20 && Math.Abs(o.Y + o.Height / 2 - my) < 20) same = true; if (!same) l.Add(b); }
        if (l.Count > 1 && !(works.Count == 1 && works[0].IntersectsWith(s.Box))) { l.Sort(delegate (System.Windows.Rect a, System.Windows.Rect c) { double over = Math.Min(a.Bottom, c.Bottom) - Math.Max(a.Top, c.Top); return over >= Math.Min(a.Height, c.Height) * 0.5 ? a.X.CompareTo(c.X) : a.Y.CompareTo(c.Y); }); for (int i = 0; i < l.Count; i++) if (l[i].IntersectsWith(s.Box)) { found = i + 1; break; } } } catch (Exception) { } ready.Set(); });
      t.IsBackground = true; t.Start(); return ready.WaitOne(350) ? found : 0;
    }
    /// The file under a click in the Explorer: the folder of that window and what is chosen in it.
    static string FileIn(IntPtr root, string name) {
      string kind = ClassOf(root); if (name.Length == 0) return ""; if (kind == "Progman" || kind == "WorkerW") return OnDisk(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), name); if (kind != "CabinetWClass") return "";
      try {
        Type t = Type.GetTypeFromProgID("Shell.Application"); object shell = Activator.CreateInstance(t), all = t.InvokeMember("Windows", BindingFlags.InvokeMethod, null, shell, null); int n = Convert.ToInt32(Of(all, "Count"));
        for (int i = 0; i < n; i++) { object w = all.GetType().InvokeMember("Item", BindingFlags.InvokeMethod, null, all, new object[] { i }); if (w == null || Convert.ToInt64(Of(w, "HWND")) != root.ToInt64()) continue; object folder = Of(Of(Of(w, "Document"), "Folder"), "Self"); string at = OnDisk(Convert.ToString(Of(folder, "Path")), name); if (at.Length > 0) return at; } // several tabs of one window have one number: the one with that file in it
      } catch (Exception) { }
      return "";
    }
    static object Of(object o, string name) { return o.GetType().InvokeMember(name, BindingFlags.GetProperty, null, o, null); }
    static string OnDisk(string dir, string name) {
      try { string p = Path.Combine(dir, name); if (Directory.Exists(p)) return p + "/"; if (File.Exists(p)) return p; string[] l = Directory.GetFiles(dir, name + ".*"); return l.Length == 1 ? l[0] : ""; } catch (Exception) { return ""; } // the Explorer hides the ending of a file
    }
    static string Address(IntPtr root) { // the address of the page in a browser
      try { if (!System.Text.RegularExpressions.Regex.IsMatch(ProcOf(RealPid(root))[1], "^(chrome|msedge|brave|vivaldi|opera|firefox)\\.exe$")) return ""; AutomationElement e = AutomationElement.FromHandle(root).FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit)); if (e == null) return ""; string v = (ValueOf(e) ?? "").Trim(); return v.Length == 0 || v.IndexOf(' ') >= 0 ? "" : v.IndexOf("://", StringComparison.Ordinal) > 0 ? v : "https://" + v; } catch (Exception) { return ""; }
    }
    static string ValueOf(AutomationElement e) { object p; try { return e.TryGetCurrentPattern(ValuePattern.Pattern, out p) ? Clip(((ValuePattern)p).Current.Value ?? "", 200000) : null; } catch (Exception) { return null; } }
    static void Came(IntPtr h, string evt) {
      if (h == IntPtr.Zero) return; uint pid = RealPid(h); if (hides.Contains(pid) || (pid == frontPid && evt == "app")) { frontWas = h; return; } string kind = ClassOf(h); if (kind == "Shell_TrayWnd" || kind == "ForegroundStaging" || kind == "XamlExplorerHostIslandWindow" || kind == "MultitaskingViewFrame" || kind == "TaskSwitcherWnd") return;
      string file = ProcOf(pid)[1]; if (file == "searchhost.exe" || file == "searchapp.exe" || file == "startmenuexperiencehost.exe" || file == "shellexperiencehost.exe") return; // the Start menu is the way to a program, and no program
      EndText("left"); frontWas = h; frontPid = pid; Dictionary<string, object> a = AppOf(h); Send(D("evt", evt, "app", Str(a, "name"), "bundle", Str(a, "bundleId"), "title", Line(Str(a, "title"), 120), "url", Address(h)));
    }
    static void Pressed(int x, int y, string button) {
      EndWheel(); EndText("click"); Seen s = LookAt(x, y); Seen o = overWhat; if (o != null && Math.Abs(overX - x) < 6 && Math.Abs(overY - y) < 6) { if (s.Name.Length == 0 || (o.Role == "AXMenuItem" && s.Role != "AXMenuItem")) s = o; else if (s.Role == o.Role && s.Name == o.Name && s.On != null && o.On != null) s.On = o.On; } // as it stood before the click
      long now = clock.ElapsedMilliseconds; clicks = button == "left" && now - downAt < SystemInformation.DoubleClickTime && Math.Abs(downX - x) < 5 && Math.Abs(downY - y) < 5 ? clicks + 1 : 1; downAt = now; downX = x; downY = y; downOn = s; if (Ours(s)) return;
      Clicked(s, x, y, button);
    }
    static void Clicked(Seen s, int x, int y, string button) {
      if (s.Root != IntPtr.Zero && s.Role != "taskbar") { IntPtr owner = Native.GetWindow(s.Root, 4); Came(owner == IntPtr.Zero ? s.Root : Native.GetAncestor(owner, 2), "app"); }
      Dictionary<string, object> e = D("evt", "click", "button", button, "count", clicks, "app", s.App, "title", Line(s.Title, 120), "role", s.Role, "name", s.Name); if (s.Way.Count > 0 && s.Role.StartsWith("AXMenu", StringComparison.Ordinal)) e["path"] = s.Way; if (s.Of.Length > 0) e["of"] = s.Of; if (s.On != null) e["on"] = s.On; if (s.Secure) e["secure"] = true;
      if (clicks == 1) { fileWas = s.Role == "taskbar" ? "" : FileIn(s.Root, s.Name); fileAt = clock.ElapsedMilliseconds; int n = Nth(s); if (n > 0) e["nth"] = n; } else if (fileWas.Length > 0 && clock.ElapsedMilliseconds - fileAt < 1500) e["file"] = fileWas;
      if (s.Root != IntPtr.Zero) { Native.RECT w = RectOf(s.Root); e["x"] = x - w.L; e["y"] = y - w.T; } Send(e);
    }
    static void Lifted(int x, int y) {
      Seen s = downOn; downOn = null; if (s == null || Ours(s)) return; if (Math.Abs(downX - x) + Math.Abs(downY - y) > 14) { Seen to = LookAt(x, y); Send(D("evt", "drag", "from", s.Name, "role", s.Role, "to", to.Name, "toRole", to.Role, "app", s.App)); }
      Thread.Sleep(60); Watch();
    }
    static void EndWheel() { if (Math.Abs(wheelY) + Math.Abs(wheelX) > 0 && !hides.Contains(frontPid)) Send(D("evt", "scroll", "dy", wheelY, "dx", wheelX)); wheelY = wheelX = 0; }
    /// Which field has the keyboard. What stands in it is read before the first key, never in a field for a password.
    static void Watch() {
      IntPtr f = Native.GetForegroundWindow(); if (f != frontWas && f != IntPtr.Zero) Came(f, "app"); if (f == IntPtr.Zero || hides.Contains(RealPid(f)) || Mute(f)) return; AutomationElement e = null; try { e = AutomationElement.FocusedElement; } catch (Exception) { } if (e == null) return;
      try {
        if (field != null && field.S.El != null && Automation.Compare(field.S.El, e)) { if (field.Typed && !field.Secret) ReadNow(field); return; }
        if (hides.Contains((uint)e.Current.ProcessId)) return; EndText("left"); Typing t = new Typing(); e = e.GetUpdatedCache(Ask(TreeScope.Element)); string role = RoleOf(e); t.S.El = e; t.S.Role = Said(role, e); t.S.Secure = e.Current.IsPassword; t.Secret = t.S.Secure; t.S.Name = NameFor(e, role); Dictionary<string, object> a = AppOf(f); t.S.App = Str(a, "name"); t.S.Title = Str(a, "title"); if (!t.Secret && t.S.Role == "AXTextField") t.Before = ValueOf(e); t.Now = t.Before; field = t;
      } catch (Exception) { }
    }
    static void ReadNow(Typing t) { if (t.Before == null) return; string v = ValueOf(t.S.El); if (v != null) { t.Now = v; t.After = ""; } }
    static string Letters(uint vk, uint scan) {
      byte[] st = new byte[256]; foreach (int k in new int[] { 0x10, 0x11, 0x12, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5 }) if ((GetAsyncKeyState(k) & 0x8000) != 0) st[k] = 0x80; if ((Native.GetKeyState(0x14) & 1) != 0) st[0x14] = 1; uint pid; IntPtr lay = Native.GetKeyboardLayout(Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out pid));
      StringBuilder b = new StringBuilder(8); int n = Native.ToUnicodeEx(vk, scan, st, b, 8, 4, lay); return n > 0 ? b.ToString(0, n) : ""; // 4: the state of the keyboard stays as it is, or an accent that waits for its letter would be lost
    }
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int k);
    static string KeyName(uint vk, string letters) {
      foreach (KeyValuePair<string, int> k in VK) if (k.Value == (int)vk && k.Key != "enter" && k.Key != "esc" && k.Key != "del" && k.Key != "forwarddelete" && k.Key != "apps") return k.Key;
      if ((vk >= 0x41 && vk <= 0x5A) || (vk >= 0x30 && vk <= 0x39)) return ((char)vk).ToString().ToLowerInvariant(); if (vk >= 0x70 && vk <= 0x7B) return "f" + (vk - 0x6F); return letters.Trim().ToLowerInvariant();
    }
    static bool Named(uint vk) { return vk < 0x30 && vk != 0x20 || vk == 0x5D || (vk >= 0x70 && vk <= 0x87); }
    static void Pressed(uint vk, string letters, bool ctrl, bool alt, bool shift, bool win) {
      EndWheel(); if (hides.Contains(RealPid(Native.GetForegroundWindow()))) return; if (field == null) Watch(); if (field == null) field = new Typing(); Typing f = field; bool graph = ctrl && alt && letters.Length > 0 && letters[0] >= 32, hard = (ctrl || alt || win) && !graph; string name = KeyName(vk, letters);
      if (f.Secret) { if (name == "return" || name == "tab") { EndText("key"); Send(D("evt", "key", "combo", name)); } else if (!hard) f.Typed = true; return; }
      if (!hard && !Named(vk) && letters.Length > 0 && letters[0] >= 32) { f.Typed = true; f.Keys += letters; f.After += letters; Later(f); return; }
      if (vk == 0x08 && f.Typed && !hard && f.Keys.Length > 0) { f.Keys = f.Keys.Substring(0, f.Keys.Length - 1); if (f.After.Length > 0) f.After = f.After.Substring(0, f.After.Length - 1); Later(f); return; }
      if (f.Typed && !hard && vk >= 0x23 && vk <= 0x2E) { f.Loose = true; Later(f); return; } // the arrows, Home, End and Delete, inside of what is typed
      if (name.Length == 0) return; string combo = (win ? "win+" : "") + (ctrl ? "ctrl+" : "") + (alt ? "alt+" : "") + (shift ? "shift+" : "") + name;
      if (f.Typed && f.Before != null && (combo == "ctrl+v" || combo == "ctrl+z" || combo == "ctrl+y")) { f.Loose = true; Later(f); return; }
      if (combo == "ctrl+v" && f.Before != null) { Thread.Sleep(220); string v = ValueOf(f.S.El), put = ""; if (v != null && v != f.Before) { put = Differs(f.Before, v); f.Before = f.Now = v; } Send(D("evt", "key", "combo", combo, "put", Clip(put, 4000), "name", f.S.Name, "role", f.S.Role)); return; }
      EndText("key"); Send(D("evt", "key", "combo", combo)); if (vk == 0x0D && f.S.Role == "AXTextField") { IntPtr h = Native.GetForegroundWindow(); After(1200, delegate { if (Native.GetForegroundWindow() != h) return; string u = Address(h); if (u.Length > 0) Send(D("evt", "page", "url", u)); }); } After(150, Watch);
    }
    static void After(int ms, Action a) { Thread t = new Thread(delegate () { Thread.Sleep(ms); Do(a); }); t.IsBackground = true; t.Start(); }
    static void Later(Typing f) { int me = ++stirred; After(70, delegate { if (me == stirred && field == f) ReadNow(f); }); }
    static string Differs(string a, string b) { int i = 0; while (i < a.Length && i < b.Length && a[i] == b[i]) i++; int j = 0; while (j < a.Length - i && j < b.Length - i && a[a.Length - 1 - j] == b[b.Length - 1 - j]) j++; return b.Substring(i, b.Length - j - i); }
    static void EndText(string how) {
      Typing f = field; if (f == null) return; field = null; if (!f.Typed) return; if (f.Secret) { Send(D("evt", "secret", "name", f.S.Name, "app", f.S.App, "by", how, "title", Line(f.S.Title, 120))); return; }
      Dictionary<string, object> e = D("evt", "text", "name", f.S.Name, "role", f.S.Role, "app", f.S.App, "title", Line(f.S.Title, 120), "by", how, "keys", Clip(f.Keys, 20000)); if (f.Before != null && f.Now != null) { string put = Differs(f.Before, f.Now); e["put"] = Clip(put + f.After, 20000); e["cut"] = f.Before.Length - (f.Now.Length - put.Length); if (f.Now.Length <= 400) e["whole"] = f.Now + f.After; e["empty"] = f.Before.Length == 0; } if (f.Loose) e["loose"] = true; Send(e);
    }
    public static int Start(string own) {
      foreach (string p in own.Split(',')) { uint n; if (uint.TryParse(p, out n)) hides.Add(n); } bool winAlone = false;
      keyProc = delegate (int code, IntPtr w, IntPtr l) {
        if (code >= 0) {
          Native.KBDLLHOOKSTRUCT k = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(l, typeof(Native.KBDLLHOOKSTRUCT)); int m = w.ToInt32(); uint vk = (uint)k.vkCode;
          if (k.dwExtraInfo != MARK) {
            if (vk == 0x5B || vk == 0x5C) { if (m == 0x100 || m == 0x104) winAlone = true; else if (winAlone) { winAlone = false; Do(delegate { EndText("key"); Send(D("evt", "key", "combo", "win")); }); } }
            else if ((m == 0x100 || m == 0x104) && !(vk >= 0xA0 && vk <= 0xA5) && vk != 0x10 && vk != 0x11 && vk != 0x12 && vk != 0x14) {
              winAlone = false; string s = Letters(vk, (uint)k.scanCode); bool ctrl = (GetAsyncKeyState(0x11) & 0x8000) != 0, alt = (GetAsyncKeyState(0x12) & 0x8000) != 0, shift = (GetAsyncKeyState(0x10) & 0x8000) != 0, win = ((GetAsyncKeyState(0x5B) | GetAsyncKeyState(0x5C)) & 0x8000) != 0; Do(delegate { Pressed(vk, s, ctrl, alt, shift, win); });
            }
          }
        }
        return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
      };
      mouseProc = delegate (int code, IntPtr w, IntPtr l) {
        if (code >= 0) {
          Native.MSLLHOOKSTRUCT k = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(l, typeof(Native.MSLLHOOKSTRUCT)); int m = w.ToInt32(); int x = k.pt.X, y = k.pt.Y;
          if (k.dwExtraInfo != MARK) {
            if (m == 0x200) { long now = clock.ElapsedMilliseconds; overAt = now; int[] at = new int[] { x, y }; restAt = at; }
            else if (m == 0x201) Do(delegate { Pressed(x, y, "left"); }); else if (m == 0x204) Do(delegate { Pressed(x, y, "right"); }); else if (m == 0x202) Do(delegate { Lifted(x, y); });
            else if (m == 0x20A || m == 0x20E) { int d = (short)((uint)k.mouseData >> 16); bool across = m == 0x20E; Do(delegate { if (across) wheelX -= d; else wheelY += d; }); }
          }
        }
        return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
      };
      IntPtr mod = Native.GetModuleHandle(null);
      if (Native.SetWindowsHookEx(13, keyProc, mod, 0) == IntPtr.Zero || Native.SetWindowsHookEx(14, mouseProc, mod, 0) == IntPtr.Zero) { Send(D("evt", "error", "code", "no_hook", "error", "Windows did not allow watching the input")); return 2; }
      // The hooks only note. Everything that asks a program happens here, one after the other, in the order it was done, so that nothing slows the person's mouse.
      Thread work = new Thread(delegate () {
        Dpi(); int[] looked = null; long next = 0; Send(D("evt", "ready", "version", VERSION, "pid", Process.GetCurrentProcess().Id, "browser", Browser())); try { Came(Native.GetForegroundWindow(), "start"); Watch(); } catch (Exception) { }
        while (true) {
          Action a = null; lock (works) { if (works.Count == 0 && !closing) System.Threading.Monitor.Wait(works, 60); if (works.Count > 0) a = works.Dequeue(); }
          try {
            if (a != null) a(); else if (closing) { EndWheel(); EndText("stop"); Send(D("evt", "end")); Environment.Exit(0); }
            else { int[] at = restAt; long now = clock.ElapsedMilliseconds; if (at != null && at != looked && now - overAt > 90 && downOn == null) { looked = at; Seen s = LookAt(at[0], at[1]); if (!Ours(s)) { overWhat = s; overX = at[0]; overY = at[1]; } } else if (now > next) { next = now + 250; Watch(); } } // while the pointer rests on something its name is read, because a click can make it go away at once
          } catch (Exception) { }
        }
      });
      work.IsBackground = true; work.SetApartmentState(ApartmentState.MTA); work.Start();
      Thread till = new Thread(delegate () { StreamReader i = Input(); try { while (i.ReadLine() != null) { } } catch (Exception) { } closing = true; lock (works) System.Threading.Monitor.Pulse(works); Thread.Sleep(1200); Environment.Exit(0); }); till.IsBackground = true; till.Start();
      Application.Run(); return 0;
    }
    static volatile int[] restAt;
  }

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

  // ---------------------------------------------------------------- a picture or a film for the user
  /// An MP4 with the part of Windows for films (Media Foundation), without sound. Its objects are called by their place in the interface: no type library is needed for them.
  sealed unsafe class Film : IDisposable {
    [DllImport("mfplat.dll")] static extern int MFStartup(uint version, uint flags);
    [DllImport("mfplat.dll")] static extern int MFCreateMediaType(out IntPtr t);
    [DllImport("mfplat.dll")] static extern int MFCreateSample(out IntPtr s);
    [DllImport("mfplat.dll")] static extern int MFCreateMemoryBuffer(uint most, out IntPtr b);
    [DllImport("mfreadwrite.dll", CharSet = CharSet.Unicode)] static extern int MFCreateSinkWriterFromURL(string file, IntPtr stream, IntPtr attributes, out IntPtr writer);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Plain(IntPtr o);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int SetInt(IntPtr o, ref Guid key, uint v);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int SetLong(IntPtr o, ref Guid key, ulong v);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int SetId(IntPtr o, ref Guid key, ref Guid v);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Stream(IntPtr o, IntPtr type, out uint index);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Input3(IntPtr o, uint index, IntPtr type, IntPtr more);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Hold(IntPtr o, out IntPtr p, out uint most, out uint now);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Size(IntPtr o, uint n);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Join(IntPtr o, IntPtr other);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Moment(IntPtr o, long t);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Write(IntPtr o, uint index, IntPtr sample);
    static Delegate At(IntPtr o, int place, Type t) { return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(o), place * IntPtr.Size), t); }
    static void Do(int r, string what) { if (r < 0) throw new HelperError("film", "Windows cannot write the film (" + what + ", 0x" + r.ToString("X8") + ")"); }
    static void Int(IntPtr t, string key, uint v) { Guid k = new Guid(key); Do(((SetInt)At(t, 21, typeof(SetInt)))(t, ref k, v), "its form"); }
    static void Long(IntPtr t, string key, uint high, uint low) { Guid k = new Guid(key); Do(((SetLong)At(t, 22, typeof(SetLong)))(t, ref k, (ulong)high << 32 | low), "its size"); }
    static void Id(IntPtr t, string key, string v) { Guid k = new Guid(key), i = new Guid(v); Do(((SetId)At(t, 24, typeof(SetId)))(t, ref k, ref i), "its kind"); }
    static void Free(IntPtr o) { if (o != IntPtr.Zero) Marshal.Release(o); }
    IntPtr writer; readonly uint index; readonly int w, h; readonly long each; public long Written; Write put;
    public Film(string file, int width, int height, int rate) {
      w = width; h = height; each = 10000000 / rate; IntPtr to = IntPtr.Zero, from = IntPtr.Zero;
      try {
        try { Do(MFStartup(0x20070, 1), "the start"); Do(MFCreateSinkWriterFromURL(file, IntPtr.Zero, IntPtr.Zero, out writer), "the file"); }
        catch (DllNotFoundException) { throw new HelperError("film", "this Windows has no part for films (it is an N edition): Microsoft's Media Feature Pack, among the optional features in the settings of Windows, adds it"); }
        Do(MFCreateMediaType(out to), "its kind"); Do(MFCreateMediaType(out from), "its kind");
        foreach (IntPtr t in new IntPtr[] { to, from }) {
          Id(t, "48eba18e-f8c9-4687-bf11-0a74c9f96a8f", "73646976-0000-0010-8000-00aa00389b71"); // a film
          Long(t, "1652c33d-d6b2-4012-b834-72030849a37d", (uint)w, (uint)h); Long(t, "c459a2e8-3d2c-4e44-b132-fee5156c7bb0", (uint)rate, 1); Long(t, "c6376a1e-8d0a-4027-be45-6d9a0ad39bb6", 1, 1); Int(t, "e2724bb8-e676-4806-b4b2-a8d6efb44ccd", 2);
        }
        Id(to, "f7e34c9a-42e8-4714-b74b-cb29d72c35e5", "34363248-0000-0010-8000-00aa00389b71"); Int(to, "20332624-fb0d-4d9e-bd0d-cbf6786c102e", (uint)Math.Min(12000000, Math.Max(1500000, (long)w * h * 5))); // H.264
        Id(from, "f7e34c9a-42e8-4714-b74b-cb29d72c35e5", "00000016-0000-0010-8000-00aa00389b71"); Int(from, "644b4e48-1e02-4516-b0eb-c01ca9d49ac6", (uint)(w * 4)); // RGB, the top row first
        Do(((Stream)At(writer, 3, typeof(Stream)))(writer, to, out index), "H.264"); Do(((Input3)At(writer, 4, typeof(Input3)))(writer, index, from, IntPtr.Zero), "its pictures"); Do(((Plain)At(writer, 5, typeof(Plain)))(writer), "the beginning");
        put = (Write)At(writer, 6, typeof(Write));
      } catch (Exception) { Dispose(); throw; } finally { Free(to); Free(from); }
    }
    /// The next picture; `px`: its top left point, `row` bytes to the next line.
    public void Add(byte* px, long row) {
      IntPtr b = IntPtr.Zero, s = IntPtr.Zero;
      try {
        uint all = (uint)(w * h * 4), most, now; IntPtr p; Do(MFCreateMemoryBuffer(all, out b), "memory"); Do(((Hold)At(b, 3, typeof(Hold)))(b, out p, out most, out now), "memory");
        for (int y = 0; y < h; y++) Buffer.MemoryCopy(px + y * row, (byte*)p + (long)y * w * 4, w * 4, w * 4);
        ((Plain)At(b, 4, typeof(Plain)))(b); Do(((Size)At(b, 6, typeof(Size)))(b, all), "memory"); Do(MFCreateSample(out s), "a picture"); Do(((Join)At(s, 42, typeof(Join)))(s, b), "a picture");
        Do(((Moment)At(s, 36, typeof(Moment)))(s, Written * each), "a picture"); Do(((Moment)At(s, 38, typeof(Moment)))(s, each), "a picture"); Do(put(writer, index, s), "a picture"); Written++;
      } finally { Free(s); Free(b); }
    }
    public void End() { Do(((Plain)At(writer, 11, typeof(Plain)))(writer), "the end"); }
    public void Dispose() { Free(writer); writer = IntPtr.Zero; }
  }
  /// `{shoot: {film, seconds, area {x,y,w,h}, out, hide, clip}}` to the process of the sign: a picture (PNG) or a film (MP4) of one part of the screen, as a file and in the clipboard. No capture shows
  /// SwoopDive's windows; what it has drawn is let in for that moment, and the windows of password managers are black. `{cut: true}` ends a film.
  static unsafe class Shooting {
    public static volatile bool Cut; static int busy;
    static bool OnClipboard(List<KeyValuePair<uint, byte[]>> what) {
      NativeWindow n = new NativeWindow(); CreateParams c = new CreateParams(); c.Parent = new IntPtr(-3); n.CreateHandle(c);
      try {
        for (long end = clock.ElapsedMilliseconds + 2500; !Native.OpenClipboard(n.Handle);) { if (clock.ElapsedMilliseconds >= end) return false; Thread.Sleep(15); }
        try { if (!Native.EmptyClipboard()) return false; bool all = true; foreach (KeyValuePair<uint, byte[]> k in what) { IntPtr h = Memory(k.Value); if (h == IntPtr.Zero || Native.SetClipboardData(k.Key, h) == IntPtr.Zero) all = false; } return all; } finally { Native.CloseClipboard(); }
      } finally { n.DestroyHandle(); }
    }
    static List<KeyValuePair<uint, byte[]>> Kinds(params object[] kv) { List<KeyValuePair<uint, byte[]>> l = new List<KeyValuePair<uint, byte[]>>(); for (int i = 0; i < kv.Length; i += 2) l.Add(new KeyValuePair<uint, byte[]>((uint)kv[i], (byte[])kv[i + 1])); return l; }
    /// The place as it is now; what is to stay hidden is black, as it stood before and after.
    static void Take(Look look, Rectangle a) {
      string dark = Dark(); if (dark.Length > 0) throw new HelperError("locked", dark == "locked" ? "the screen is locked" : "Windows asks for a permission");
      Veil.Look(clock.ElapsedMilliseconds); List<Rectangle> hid = new List<Rectangle>(Veil.places); if (!look.Take()) throw new HelperError("capture", "Windows gives no picture of the screen right now"); Veil.Look(clock.ElapsedMilliseconds); hid.AddRange(Veil.places);
      foreach (Rectangle v in hid) { Rectangle q = Rectangle.Intersect(Rectangle.Inflate(v, 1, 1), a); for (int y = q.Top; y < q.Bottom && q.Width > 0; y++) { uint* p = (uint*)(look.Px + ((long)(y - a.Y) * a.Width + q.X - a.X) * 4); for (int x = 0; x < q.Width; x++) p[x] = 0; } }
    }
    /// The same picture as every program takes it: 24 bits, the last row first.
    static byte[] Dib(Look look, int w, int h) {
      int row = (w * 3 + 3) / 4 * 4; byte[] b = new byte[40 + row * h]; Buffer.BlockCopy(BitConverter.GetBytes(40), 0, b, 0, 4); Buffer.BlockCopy(BitConverter.GetBytes(w), 0, b, 4, 4); Buffer.BlockCopy(BitConverter.GetBytes(h), 0, b, 8, 4); b[12] = 1; b[14] = 24; Buffer.BlockCopy(BitConverter.GetBytes(row * h), 0, b, 20, 4);
      fixed (byte* to = b) for (int y = 0; y < h; y++) { byte* p = look.Px + (long)(h - 1 - y) * w * 4, q = to + 40 + (long)y * row; for (int x = 0; x < w; x++, p += 4, q += 3) { q[0] = p[0]; q[1] = p[1]; q[2] = p[2]; } } return b;
    }
    static Dictionary<string, object> Make(Dictionary<string, object> r) {
      Dictionary<string, object> c = Get(r, "area") as Dictionary<string, object>; if (c == null) throw new HelperError("area", "which part of the screen?");
      Rectangle a = Rectangle.Intersect(new Rectangle((int)Num(c, "x", 0), (int)Num(c, "y", 0), (int)Num(c, "w", 0), (int)Num(c, "h", 0)), SystemInformation.VirtualScreen); if (a.Width < 4 || a.Height < 4) throw new HelperError("area", "that part is on no screen");
      string file = Str(r, "out"); bool clip = Yes(r, "clip"); Veil.Begin(r); for (int i = 0; i < 3; i++) if (Native.DwmFlush() != 0) Thread.Sleep(20); // until the drawing is let in
      using (Look look = new Look(a)) {
        Take(look, a);
        if (!Yes(r, "film")) {
          byte[] png; using (Bitmap b = new Bitmap(a.Width, a.Height, a.Width * 4, PixelFormat.Format32bppRgb, look.Mem)) using (MemoryStream m = new MemoryStream()) { b.Save(m, ImageFormat.Png); png = m.ToArray(); }
          try { File.WriteAllBytes(file, png); } catch (Exception e) { throw new HelperError("file", "the picture cannot be saved: " + e.Message); }
          return D("ok", true, "width", a.Width, "height", a.Height, "bytes", png.Length, "clip", clip && OnClipboard(Kinds(Native.ClipboardFormat("PNG"), png, 8u, Dib(look, a.Width, a.Height))));
        }
        // As large as it is on the screen, but no side over 1920; the encoder wants even numbers and nothing under 48.
        double f = Math.Min(1.0, 1920.0 / Math.Max(a.Width, a.Height)); f = Math.Max(f, 48.0 / Math.Min(a.Width, a.Height)); int w = Math.Min(4096, (int)Math.Round(a.Width * f) & ~1), h = Math.Min(2304, (int)Math.Round(a.Height * f) & ~1); bool same = w == (a.Width & ~1) && h == (a.Height & ~1);
        const int RATE = 25; double seconds = Clamp(Num(r, "seconds", 3), 0.5, 120); long began, until, ran;
        try { if (File.Exists(file)) File.Delete(file); } catch (Exception) { }
        using (Film film = new Film(file, w, h, RATE)) using (Bitmap from = new Bitmap(a.Width, a.Height, a.Width * 4, PixelFormat.Format32bppRgb, look.Mem)) using (Bitmap small = same ? null : new Bitmap(w, h, PixelFormat.Format32bppRgb)) {
          Action<long> add = delegate (long count) {
            if (film.Written >= count) return; if (same) { while (film.Written < count) film.Add(look.Px, a.Width * 4L); return; }
            using (Graphics g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBilinear; g.PixelOffsetMode = PixelOffsetMode.Half; g.CompositingMode = CompositingMode.SourceCopy; g.DrawImage(from, new Rectangle(0, 0, w, h), 0, 0, a.Width, a.Height, GraphicsUnit.Pixel); }
            BitmapData d = small.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb); try { while (film.Written < count) film.Add((byte*)d.Scan0, d.Stride); } finally { small.UnlockBits(d); }
          };
          Native.timeBeginPeriod(1); began = clock.ElapsedMilliseconds; until = began + (long)(seconds * 1000); add(1); Send(D("evt", "going"));
          for (;;) {
            long next = began + film.Written * 1000 / RATE; while (!Cut && clock.ElapsedMilliseconds < Math.Min(next, until)) Thread.Sleep(2); if (Cut || clock.ElapsedMilliseconds >= until) break;
            Take(look, a); add((clock.ElapsedMilliseconds - began) * RATE / 1000 + 1); // one that came late stands for those that were missed
          }
          ran = Math.Min(clock.ElapsedMilliseconds, until) - began; add(Math.Max(1, ran * RATE / 1000)); film.End();
        }
        byte[] name = Encoding.Unicode.GetBytes(file + "\0\0"), drop = new byte[20 + name.Length]; drop[0] = 20; drop[16] = 1; Buffer.BlockCopy(name, 0, drop, 20, name.Length); // a file, as Explorer copies it
        return D("ok", true, "width", w, "height", h, "bytes", new FileInfo(file).Length, "seconds", Math.Round(ran / 1000.0, 2), "clip", clip && OnClipboard(Kinds(15u, drop, Native.ClipboardFormat("Preferred DropEffect"), new byte[] { 1, 0, 0, 0 })));
      }
    }
    /// On the thread of the sign's windows.
    public static void Begin(Dictionary<string, object> r, Overlay board, bool visible) {
      if (Interlocked.Exchange(ref busy, 1) != 0) { Send(D("evt", "shot", "ok", false, "code", "busy", "error", "a film is still being taken")); return; }
      Cut = false; if (!visible) Native.SetWindowDisplayAffinity(board.Handle, 0);
      Thread t = new Thread(delegate () {
        Dictionary<string, object> res; try { Dpi(); res = Make(r); } catch (HelperError e) { res = D("ok", false, "code", e.Code, "error", e.Message); } catch (Exception e) { res = D("ok", false, "code", "error", "error", e.GetType().Name + ": " + e.Message); }
        try { if (!visible) board.Invoke((Action)delegate { Native.SetWindowDisplayAffinity(board.Handle, 0x11); }); } catch (Exception) { } busy = 0; res["evt"] = "shot"; Send(res);
      });
      t.SetApartmentState(ApartmentState.STA); t.IsBackground = true; t.Start();
    }
  }

  // ---------------------------------------------------------------- --badge
  static readonly Color TEAL = Color.FromArgb(0x1A, 0xCC, 0xB8), DEEP = Color.FromArgb(0x08, 0x2E, 0x6B);
  /// A picture that floats above everything: clicks go through it, it never takes the focus, and no capture shows it.
  /// Windows 10 does not hide a window with soft edges from captures; there it is painted plainly, one color standing for "nothing here".
  class Overlay : Form {
    static readonly Color NOTHING = Color.FromArgb(9, 17, 35);
    bool plain; public bool Hidden; public bool Bare { get { return plain; } }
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
  /// What SwoopDive draws on top of the screen (src/drawing.js makes the strokes): one picture as large as it needs, and where it lies. `bare`: nothing half-clear is possible there.
  static Bitmap DrawingPicture(object[] shapes, bool bare, out int left, out int top) {
    RectangleF all = RectangleF.Empty; left = top = 0; List<RectangleF> boxes = new List<RectangleF>(); Rectangle whole = SystemInformation.VirtualScreen;
    using (Font font = new Font("Segoe UI Semibold", 15 * ui, GraphicsUnit.Pixel)) {
      using (Bitmap tmp = new Bitmap(1, 1)) using (Graphics g = Smooth(tmp)) foreach (object o in shapes) {
        Dictionary<string, object> s = o as Dictionary<string, object>; RectangleF b = RectangleF.Empty; object[] words = s == null ? null : Get(s, "t") as object[];
        if (words != null) {
          float w = 0; foreach (object l in words) w = Math.Max(w, g.MeasureString(Convert.ToString(l), font).Width); w += 18 * ui; float h = words.Length * 20 * ui + 12 * ui; bool mid = Str(s, "a") == "c";
          Native.POINT p; p.X = (int)Num(Get(s, "x"), 0); p.Y = (int)Num(Get(s, "y"), 0); Rectangle m = MonitorRect(Native.MonitorFromPoint(p, 2)); float x = p.X - (mid ? w / 2 : 0), y = p.Y - (mid ? h / 2 : 0);
          b = new RectangleF((float)Math.Round(Math.Max(m.Left + 4, Math.Min(x, m.Right - w - 4))), (float)Math.Round(Math.Max(m.Top + 4, Math.Min(y, m.Bottom - h - 4))), w, h);
        } else if (s != null) {
          float edge = (float)Num(Get(s, "w"), 4) / 2 + 4; foreach (object l in (Get(s, "l") as object[]) ?? new object[0]) foreach (object q in (l as object[]) ?? new object[0]) { object[] p = q as object[]; if (p == null || p.Length < 2) continue; RectangleF d = new RectangleF((float)Num(p[0], 0) - edge, (float)Num(p[1], 0) - edge, 2 * edge, 2 * edge); b = b.IsEmpty ? d : RectangleF.Union(b, d); }
        }
        boxes.Add(b); if (!b.IsEmpty) all = all.IsEmpty ? b : RectangleF.Union(all, b);
      }
      Rectangle r = Rectangle.Intersect(Rectangle.Ceiling(RectangleF.Inflate(all, 2, 2)), whole); if (all.IsEmpty || r.Width < 2 || r.Height < 2) return null; left = r.X; top = r.Y;
      Bitmap pic = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppPArgb);
      using (Graphics g = Smooth(pic)) { g.TranslateTransform(-r.X, -r.Y);
        for (int i = 0; i < shapes.Length; i++) {
          Dictionary<string, object> s = shapes[i] as Dictionary<string, object>; if (s == null || boxes[i].IsEmpty) continue; object[] c = Get(s, "c") as object[]; Color k = c != null && c.Length > 2 ? Color.FromArgb((int)Num(c[0], 255), (int)Num(c[1], 59), (int)Num(c[2], 48)) : Color.Red; object[] words = Get(s, "t") as object[];
          if (words != null) {
            RectangleF b = boxes[i]; float d = 16 * ui; using (GraphicsPath box = new GraphicsPath()) using (Brush back = new SolidBrush(Color.FromArgb(235, 8, 18, 36))) using (Pen edge = new Pen(k, 1.5f * ui)) using (StringFormat f = new StringFormat()) {
              RectangleF q = RectangleF.Inflate(b, -1, -1); box.AddArc(q.X, q.Y, d, d, 180, 90); box.AddArc(q.Right - d, q.Y, d, d, 270, 90); box.AddArc(q.Right - d, q.Bottom - d, d, d, 0, 90); box.AddArc(q.X, q.Bottom - d, d, d, 90, 90); box.CloseFigure(); g.FillPath(back, box); g.DrawPath(edge, box);
              bool mid = Str(s, "a") == "c"; f.Alignment = mid ? StringAlignment.Center : StringAlignment.Near; f.LineAlignment = StringAlignment.Center; f.FormatFlags = StringFormatFlags.NoWrap;
              for (int n = 0; n < words.Length; n++) g.DrawString(Convert.ToString(words[n]), font, Brushes.White, new RectangleF(b.X + (mid ? 0 : 9 * ui), b.Y + 6 * ui + n * 20 * ui, b.Width - (mid ? 0 : 9 * ui), 20 * ui), f);
            }
            continue;
          }
          float w = (float)Num(Get(s, "w"), 4), full = (float)Num(Get(s, "f"), 0);
          foreach (object l in (Get(s, "l") as object[]) ?? new object[0]) {
            List<PointF> p = new List<PointF>(); foreach (object q in (l as object[]) ?? new object[0]) { object[] v = q as object[]; if (v != null && v.Length > 1) p.Add(new PointF((float)Num(v[0], 0), (float)Num(v[1], 0))); } if (p.Count < 2) continue; PointF[] a = p.ToArray();
            if (full > 0 && !bare) using (Brush b = new SolidBrush(Color.FromArgb((int)(255 * full), k))) g.FillPolygon(b, a);
            if (full > 0 && bare) using (Pen t = new Pen(k, 3 * ui)) g.DrawPolygon(t, a);
            if (w > 0) using (Pen under = new Pen(Color.FromArgb(97, 0, 0, 0), w + 3 * ui)) using (Pen t = new Pen(k, w)) { under.StartCap = under.EndCap = t.StartCap = t.EndCap = LineCap.Round; under.LineJoin = t.LineJoin = LineJoin.Round; g.DrawLines(under, a); g.DrawLines(t, a); }
          }
        }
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
  /// While SwoopDive works, the system's own arrow is SwoopDive's: there is one pointer on the screen, at the real place.
  static bool arrowIsOurs = false;
  /// Every pointer the system has: arrow, text, busy, cross, up, the five for sizes, no, hand, starting, help.
  static readonly uint[] SHAPES = { 32512, 32513, 32514, 32515, 32516, 32642, 32643, 32644, 32645, 32646, 32648, 32649, 32650, 32651 };
  static void OurArrow(bool on) {
    if (on == arrowIsOurs) return; arrowIsOurs = on;
    if (!on) { Native.SystemParametersInfo(0x57, 0, IntPtr.Zero, 0); return; } // the user's own pointers, as they set them
    int side = (int)(34 * ui); int tip = (int)(4 * ui);
    using (Bitmap b = new Bitmap(side, side, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Smooth(b)) DrawArrow(g, tip, tip, false); // a pointer has hard edges
      IntPtr c = b.GetHbitmap(Color.FromArgb(0)), m; using (Bitmap mono = new Bitmap(side, side, PixelFormat.Format1bppIndexed)) m = mono.GetHbitmap();
      Native.ICONINFO i = new Native.ICONINFO(); i.fIcon = false; i.xHotspot = i.yHotspot = tip; i.hbmColor = c; i.hbmMask = m;
      IntPtr cur = Native.CreateIconIndirect(ref i); Native.DeleteObject(c); Native.DeleteObject(m);
      if (cur != IntPtr.Zero) { foreach (uint id in SHAPES) Native.SetSystemCursor(Native.CopyIcon(cur), id); Native.DestroyIcon(cur); } // each call takes its copy; this one is ours to free, beside the person there is a new one with every click
    }
  }
  static void Badge() {
    Native.SystemParametersInfo(0x57, 0, IntPtr.Zero, 0);
    using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) ui = Math.Max(1, g.DpiX / 96f);
    Overlay board = new Overlay(), sign = new Overlay(), wave = new Overlay();
    bool calm = !SystemInformation.IsMenuAnimationEnabled && !SystemInformation.UIEffectsEnabled;
    string title = "", note = null; Rectangle at = Rectangle.Empty;
    Action<string, string> show = delegate (string t, string n) {
      if (t == title && n == note) return; title = t; note = n;
      Native.POINT o; o.X = 0; o.Y = 0; Rectangle m = MonitorRect(Native.MonitorFromPoint(o, 1));
      using (Bitmap b = SignPicture(t, n)) { at = new Rectangle(m.X + (m.Width - b.Width) / 2, m.Y + (int)(3 * ui), b.Width, b.Height); sign.Paint(b, at.X, at.Y, 255); }
    };
    // The arrow on its way to the next click, and wherever the system does not show ours; and a wave at every click. Each wave has
    // a window of its own, so that quick clicks do not take each other's wave away.
    int side = (int)(80 * ui); double[] from = { 0, 0 }, to = { 0, 0 }; long glideAt = -1, clickAt = -1; int glide = 0; bool placed = false, resting = false, strong = false;
    const int WAVE = 400; Overlay[] rings = new Overlay[6]; long[] ringAt = new long[6]; double[][] ringTo = new double[6][]; bool[] told = new bool[6]; int next = 0;
    for (int i = 0; i < rings.Length; i++) { rings[i] = new Overlay(); ringAt[i] = -1; ringTo[i] = to; }
    Dictionary<IntPtr, bool> known = new Dictionary<IntPtr, bool>(); foreach (uint id in SHAPES) { IntPtr h = Native.LoadCursor(IntPtr.Zero, new IntPtr((int)id)); if (h != IntPtr.Zero) known[h] = true; }
    int[] drawn = null; // where the arrow stands now, and how strong
    bool two = false; long hereSince = -1; // two pointers: the person's own arrow, and this one, which stays where SwoopDive works
    Action<Overlay> clear = delegate (Overlay o) { using (Bitmap e = new Bitmap(1, 1, PixelFormat.Format32bppPArgb)) o.Paint(e, 0, 0, 0); };
    System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer(); tick.Interval = 15; int beat = 0;
    // Where the arrow is on its way at that moment.
    Func<long, double[]> way = delegate (long when) { double k = glideAt >= 0 && when - glideAt < glide ? (when - glideAt) / (double)glide : 1; k = k * k * (3 - 2 * k); return new double[] { from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k }; };
    Action draw = delegate {
      if (resting) return; long now = clock.ElapsedMilliseconds; bool gliding = glideAt >= 0 && now - glideAt < glide, moving = gliding; int[] want = null;
      if (two) {
        // The mouse is lying where this pointer is, untouched: then they are one. When the person has it, both are seen.
        Native.POINT m; bool here = placed && !gliding && Native.GetCursorPos(out m) && Math.Abs(m.X - to[0]) + Math.Abs(m.Y - to[1]) <= 3; if (!here) hereSince = -1; else if (hereSince < 0) hereSince = now;
        bool one = here && now - hereSince >= 150; if (one != arrowIsOurs) OurArrow(one);
      }
      if (gliding) { double[] w = way(now); want = new int[] { (int)Math.Round(w[0]), (int)Math.Round(w[1]), strong ? 255 : 150 }; }
      else if (arrowIsOurs) {
        Native.CURSORINFO c = new Native.CURSORINFO(); c.cbSize = Marshal.SizeOf(typeof(Native.CURSORINFO)); bool got = Native.GetCursorInfo(ref c);
        // A click without the mouse has its arrow where it clicks. An app with a pointer of its own, or none, gets ours drawn over it.
        bool away = placed && clickAt >= 0 && now - clickAt > glide + 80 && now - clickAt < 1500 && got && Math.Abs(c.at.X - to[0]) + Math.Abs(c.at.Y - to[1]) > 3;
        if (away) want = new int[] { (int)to[0], (int)to[1], 255 }; else if (got && (c.flags != 1 || !known.ContainsKey(c.hCursor))) { want = new int[] { c.at.X, c.at.Y, 255 }; moving = drawn == null || drawn[0] != want[0] || drawn[1] != want[1]; }
      }
      if (want == null && two && placed && !arrowIsOurs) want = new int[] { (int)to[0], (int)to[1], 255 };
      if (want == null) { if (drawn != null) { clear(wave); drawn = null; } }
      else if (drawn == null || drawn[0] != want[0] || drawn[1] != want[1] || drawn[2] != want[2]) {
        using (Bitmap b = new Bitmap(side, side, PixelFormat.Format32bppPArgb)) { using (Graphics g = Smooth(b)) DrawArrow(g, side / 2f, side / 2f, true); wave.Paint(b, want[0] - side / 2, want[1] - side / 2, (byte)want[2]); }
        drawn = want;
      }
      for (int r = 0; r < rings.Length; r++) {
        if (ringAt[r] < 0 || now < ringAt[r]) { if (ringAt[r] >= 0) moving = true; continue; }
        if (now - ringAt[r] >= WAVE && told[r]) { ringAt[r] = -1; clear(rings[r]); continue; }
        moving = true; bool first = !told[r]; if (calm && !first) continue; // without motion: one still ring
        using (Bitmap b = new Bitmap(side, side, PixelFormat.Format32bppPArgb)) {
          using (Graphics g = Smooth(b)) {
            double p = calm ? 0 : Math.Min(0.98, (now - ringAt[r]) / (double)WAVE), e = calm ? 0.7 : 1 - (1 - p) * (1 - p), rr = 12 * ui * (0.3 + 0.85 * e); PointF[] ring = new PointF[90];
            for (int i = 0; i < ring.Length; i++) { double a = i * 2 * Math.PI / ring.Length, q = rr + 0.9 * ui * Math.Sin(a * 9); ring[i] = new PointF((float)(side / 2 + Math.Cos(a) * q), (float)(side / 2 + Math.Sin(a) * q)); }
            using (Pen t = new Pen(Color.FromArgb((int)(255 * (1 - p)), TEAL), 1.8f * ui)) g.DrawPolygon(t, ring);
          }
          rings[r].Paint(b, (int)Math.Round(ringTo[r][0]) - side / 2, (int)Math.Round(ringTo[r][1]) - side / 2, 255);
        }
        if (first) { told[r] = true; rings[r].OnTop(); if (ringTo[r].Length == 3) Send(D("evt", "click", "x", ringTo[r][0], "y", ringTo[r][1])); }
      }
      int pace = moving ? 15 : 60; if (tick.Interval != pace) tick.Interval = pace;
    };
    tick.Tick += delegate { draw(); if (++beat % 5 == 0) { board.OnTop(); sign.OnTop(); wave.OnTop(); } };
    Action<double[], long> ripples = delegate (double[] at2, long when) { int r = next; next = (next + 1) % rings.Length; ringTo[r] = at2; ringAt[r] = when; told[r] = false; };
    Action<double, double, bool, double> go = delegate (double x, double y, bool click, double over) {
      long now = clock.ElapsedMilliseconds; bool same = placed && Math.Abs(to[0] - x) < 1 && Math.Abs(to[1] - y) < 1; strong = click;
      if (!same) { Native.POINT c; Native.GetCursorPos(out c); double[] here = way(now); from = placed ? here : new double[] { c.X, c.Y }; to = new double[] { x, y }; glide = calm ? 0 : (int)(over > 0 ? over : click ? 40 : Math.Min(240, 90 + Math.Sqrt(Math.Pow(x - from[0], 2) + Math.Pow(y - from[1], 2)) / 5)); glideAt = now; placed = true; }
      if (click) { clickAt = now; ripples(new double[] { x, y, 1 }, Math.Max(now, glideAt + glide)); } else clickAt = -1; // three numbers: a click, and it is reported
      if (!two) OurArrow(true); tick.Interval = 15; draw();
    };
    Action rest = delegate { OurArrow(false); placed = false; resting = true; tick.Stop(); title = ""; note = null; clear(board); clear(sign); clear(wave); drawn = null; for (int r = 0; r < rings.Length; r++) { ringAt[r] = -1; clear(rings[r]); } };
    Action wake = delegate { if (!resting) return; resting = false; tick.Interval = 15; tick.Start(); };
    bool visible = Environment.GetEnvironmentVariable("SWOOPDIVE_SHOW_IN_CAPTURE") == "1";
    board.Show(); sign.Show(); wave.Show(); foreach (Overlay o in rings) o.Show(); clear(board); board.KeepOut(visible); show("SwoopDive is using this PC", ""); sign.KeepOut(visible); wave.KeepOut(visible); foreach (Overlay o in rings) o.KeepOut(visible);
    title = ""; show("SwoopDive is using this PC", ""); clear(board); clear(wave); foreach (Overlay o in rings) clear(o); draw(); tick.Start();
    IntPtr hwnd = sign.Handle; Action close = delegate { OurArrow(false); };
    Thread reader = new Thread(delegate () {
      StreamReader i = Input(); string l; JavaScriptSerializer j = Json();
      try {
        while ((l = i.ReadLine()) != null) {
          Dictionary<string, object> o; try { o = j.DeserializeObject(l) as Dictionary<string, object>; } catch (Exception) { continue; } if (o == null) continue;
          sign.BeginInvoke((Action)delegate {
            if (Yes(o, "cut")) { Shooting.Cut = true; return; } if (Get(o, "shoot") is Dictionary<string, object>) { Shooting.Begin((Dictionary<string, object>)Get(o, "shoot"), board, visible); return; }
            if (Yes(o, "hide")) { rest(); return; } if (!Yes(o, "dim") && !(Get(o, "cursor") is bool && !(bool)Get(o, "cursor"))) wake();
            if (Get(o, "text") is string) show(o.ContainsKey("title") ? Clip(Str(o, "title"), 40) : "SwoopDive is using this PC", Clip(Str(o, "text"), 60));
            if (Get(o, "sign") is bool && !(bool)Get(o, "sign")) { title = ""; note = null; clear(sign); }
            object[] pic = Get(o, "draw") as object[]; if (pic != null) { int px = 0, py = 0; Bitmap b = null; try { b = DrawingPicture(pic, board.Bare, out px, out py); } catch (Exception) { } if (b == null) clear(board); else using (b) { board.Paint(b, px, py, 255); board.OnTop(); wave.OnTop(); } }
            object[] c = Get(o, "click") as object[]; if (c != null && c.Length == 2) go(Num(c[0], 0), Num(c[1], 0), true, 0);
            c = Get(o, "move") as object[]; if (c != null && c.Length == 2) go(Num(c[0], 0), Num(c[1], 0), false, Math.Min(1000, Num(o, "ms", 0)));
            if (Yes(o, "pulse") && !calm) { Native.POINT p; Native.GetCursorPos(out p); ripples(placed ? new double[] { to[0], to[1] } : new double[] { p.X, p.Y }, clock.ElapsedMilliseconds); tick.Interval = 15; }
            if (Yes(o, "dim")) { OurArrow(false); placed = false; }
            if (Get(o, "beside") is bool) { two = (bool)Get(o, "beside"); if (two) OurArrow(false); }
            object cu = Get(o, "cursor"); if (cu is bool) { OurArrow((bool)cu && !two); if (!(bool)cu) placed = false; }
          });
        }
      } catch (Exception) { }
      try { sign.Invoke(close); } catch (Exception) { }
      Environment.Exit(0); // the parent closed it, or is gone
    });
    reader.IsBackground = true; reader.Start();
    Send(D("evt", "ready", "pid", Process.GetCurrentProcess().Id, "ui", ui, "hidden", board.Hidden && sign.Hidden && wave.Hidden && Array.TrueForAll(rings, delegate (Overlay o) { return o.Hidden; })));
    try { Application.Run(); } finally { OurArrow(false); }
  }
}
}
