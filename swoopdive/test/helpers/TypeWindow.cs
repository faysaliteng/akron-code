// The window of type-window.swift for Windows, with the same orders on its input, for test/typing-live.js. C# 5: the compiler that comes with .NET Framework builds it.
using System; using System.Collections.Generic; using System.Drawing; using System.Linq; using System.Runtime.InteropServices; using System.Threading; using System.Web.Script.Serialization; using System.Windows.Forms;
static class TypeWindow {
  [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  static readonly JavaScriptSerializer json = new JavaScriptSerializer(); static Form win, up; static TextBox page, field, secret, other; static readonly TextBox[] boxes = new TextBox[6];
  static int at = int.MaxValue, had; static string what = ""; static bool quiet; static DateTime began, last;
  static void Say(params object[] a) { Dictionary<string, object> d = new Dictionary<string, object>(); for (int i = 0; i + 1 < a.Length; i += 2) d[(string)a[i]] = a[i + 1]; Console.Out.WriteLine(json.Serialize(d)); Console.Out.Flush(); }
  static TextBox Box(Form f, int x, int y, int w, int h) { TextBox t = new TextBox(); t.SetBounds(x, y, w, h); if (h > 40) { t.Multiline = true; t.ScrollBars = ScrollBars.Vertical; } t.TextChanged += delegate { if (!quiet) Came(t); }; f.Controls.Add(t); return t; }
  static void Came(TextBox t) {
    last = DateTime.UtcNow; if (t == other) return; int k = Array.IndexOf(boxes, t), n = k >= 0 ? boxes.Sum(b => b.TextLength) : t.TextLength;
    if (k >= 0 && k < 5 && t.TextLength > 0) boxes[k + 1].Focus(); if (had == 0) began = last; had = n; if (n < at) return; at = int.MaxValue;
    if (what == "front") AllowSetForegroundWindow(-1); if (what == "stop" || what == "front") { Say("now", what); return; }
    up = new Form(); up.Text = "Just opened"; up.ClientSize = new Size(320, 90); up.StartPosition = FormStartPosition.CenterScreen; other = Box(up, 20, 30, 280, 24); Form f = up; Say("now", what);
    if (what == "sheet") win.BeginInvoke((Action)delegate { f.ShowDialog(win); }); else { f.Show(); f.Activate(); other.Focus(); }
  }
  static void Order(Dictionary<string, object> o) {
    string k = Convert.ToString(o["do"]);
    if (k == "at") { at = Convert.ToInt32(o["n"]); what = Convert.ToString(o["what"]); Say("ok", true); return; }
    if (k == "read") { Say("page", page.Text.Replace("\r\n", "\n"), "field", field.Text, "secret", secret.Text, "boxes", string.Concat(boxes.Select(b => b.Text)), "web", "", "asked", "", "other", other == null ? "" : other.Text, "ms", (last - began).TotalMilliseconds, "front", GetForegroundWindow() == win.Handle); return; }
    if (k != "come" && up != null) { up.Close(); up = null; }
    if (k != "come" && k != "shut") { quiet = true; at = int.MaxValue; had = 0; other = null; foreach (TextBox t in new[] { page, field, secret }.Concat(boxes)) t.Text = ""; quiet = false; }
    win.Activate(); SetForegroundWindow(win.Handle); (k == "field" ? field : k == "secret" ? secret : k == "boxes" ? boxes[0] : page).Focus(); Say("ok", true, "front", GetForegroundWindow() == win.Handle);
  }
  [STAThread] static void Main(string[] a) {
    win = new Form(); win.Text = a.Length > 0 ? a[0] : "SwoopDive typing test"; win.ClientSize = new Size(640, 400); win.StartPosition = FormStartPosition.CenterScreen;
    page = Box(win, 20, 20, 600, 260); field = Box(win, 20, 300, 280, 24); secret = Box(win, 320, 300, 300, 24); secret.UseSystemPasswordChar = true; for (int i = 0; i < 6; i++) boxes[i] = Box(win, 20 + i * 40, 350, 32, 24);
    win.Shown += delegate {
      win.Activate(); Say("ready", System.Diagnostics.Process.GetCurrentProcess().Id);
      Thread t = new Thread((ThreadStart)delegate { string l; while ((l = Console.In.ReadLine()) != null) { Dictionary<string, object> o = json.Deserialize<Dictionary<string, object>>(l); win.BeginInvoke((Action)delegate { Order(o); }); } Environment.Exit(0); }); t.IsBackground = true; t.Start();
    };
    Application.Run(win);
  }
}
