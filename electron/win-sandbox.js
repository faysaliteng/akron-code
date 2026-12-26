'use strict';
// Windows shell sandbox (audit claim 6, item 6 of docs/PRODUCTION-READY.md).
//
// macOS has Seatbelt and Linux bubblewrap; on Windows commands ran unsandboxed
// ("powershell-policy": only Akron's own command checks). Windows' own answer,
// used by Chrome's renderers and Internet Explorer's protected mode, is the
// integrity level: a process at LOW integrity cannot write to anything labelled
// medium, which is every ordinary file and folder of the user, the registry
// hive and other processes. No native module is needed: a ~60-line C# helper,
// compiled once with the .NET Framework compiler every Windows ships
// (csc.exe), lowers its own token and starts the command with it.
//
//   read-only        the command can write only to its own low temp folder
//   workspace-write  plus the project folder, which gets a low label (icacls)
//   strict-isolated  as workspace-write; network is NOT blocked (stated in `note`)
//
// The project folder's low label stays (it is what lets low processes write
// there). Akron never labels a drive root or the home folder itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, execFile } = require('child_process');

const HELPER_SOURCE = String.raw`using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

// akron-lowil <cwd> <command line>: runs the command at LOW integrity, same user,
// same console and standard handles, and exits with its exit code.
static class AkronLowIL {
  const uint TOKEN_ASSIGN_PRIMARY = 0x1, TOKEN_DUPLICATE = 0x2, TOKEN_QUERY = 0x8, TOKEN_ADJUST_DEFAULT = 0x80, TOKEN_ADJUST_SESSIONID = 0x100;
  const int SecurityImpersonation = 2, TokenPrimary = 1, TokenIntegrityLevel = 25;
  const uint SE_GROUP_INTEGRITY = 0x20, STARTF_USESTDHANDLES = 0x100, CREATE_UNICODE_ENVIRONMENT = 0x400, INFINITE = 0xFFFFFFFF;
  [StructLayout(LayoutKind.Sequential)] struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential)] struct TOKEN_MANDATORY_LABEL { public SID_AND_ATTRIBUTES Label; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr h, uint access, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr tok, uint access, IntPtr attrs, int level, int type, out IntPtr dup);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSidToSid(string sid, out IntPtr psid);
  [DllImport("advapi32.dll", SetLastError = true)] static extern int GetLengthSid(IntPtr sid);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr tok, int cls, ref TOKEN_MANDATORY_LABEL tml, int len);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr tok, string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static int Fail(string what) { Console.Error.WriteLine("akron-lowil: " + what + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message); return 125; }
  static int Main(string[] args) {
    if (args.Length < 2) { Console.Error.WriteLine("usage: akron-lowil <cwd> <command line>"); return 2; }
    IntPtr tok, low, sid;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT, out tok)) return Fail("OpenProcessToken");
    if (!DuplicateTokenEx(tok, TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out low)) return Fail("DuplicateTokenEx");
    if (!ConvertStringSidToSid("S-1-16-4096", out sid)) return Fail("ConvertStringSidToSid");
    TOKEN_MANDATORY_LABEL tml = new TOKEN_MANDATORY_LABEL();
    tml.Label.Sid = sid; tml.Label.Attributes = SE_GROUP_INTEGRITY;
    if (!SetTokenInformation(low, TokenIntegrityLevel, ref tml, Marshal.SizeOf(tml) + GetLengthSid(sid))) return Fail("SetTokenInformation");
    STARTUPINFO si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(si); si.dwFlags = (int)STARTF_USESTDHANDLES;
    si.hStdInput = GetStdHandle(-10); si.hStdOutput = GetStdHandle(-11); si.hStdError = GetStdHandle(-12);
    foreach (IntPtr h in new IntPtr[] { si.hStdInput, si.hStdOutput, si.hStdError })
      if (h != IntPtr.Zero && h != new IntPtr(-1)) SetHandleInformation(h, 1, 1);
    PROCESS_INFORMATION pi;
    if (!CreateProcessAsUser(low, null, new StringBuilder(args[1]), IntPtr.Zero, IntPtr.Zero, true, CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, args[0], ref si, out pi)) return Fail("CreateProcessAsUser");
    WaitForSingleObject(pi.hProcess, INFINITE);
    uint code; GetExitCodeProcess(pi.hProcess, out code);
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    return (int)code;
  }
}
`;

const HASH = crypto.createHash('sha256').update(HELPER_SOURCE).digest('hex').slice(0, 10);

function homeDir() { return process.env.USERPROFILE || os.homedir(); }
function binDir() {
  const base = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(homeDir(), '.autobot');
  return path.join(base, 'bin');
}
function helperPath() { return path.join(binDir(), `akron-lowil-${HASH}.exe`); }

// LocalLow is the one per-user folder that low-integrity processes may write.
function lowTempDir() { return path.join(homeDir(), 'AppData', 'LocalLow', 'AkronCode', 'tmp'); }

function cscCandidates() {
  const win = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const net = path.join(win, 'Microsoft.NET');
  return ['FrameworkArm64', 'Framework64', 'Framework'].map((f) => path.join(net, f, 'v4.0.30319', 'csc.exe'));
}

/** Compile the helper once (a second or two); returns its path, or null when it cannot be built. */
function ensureHelper({ exists = fs.existsSync, exec = execFileSync } = {}) {
  if (process.platform !== 'win32' && !ensureHelper._force) return null;
  const out = helperPath();
  if (exists(out)) return out;
  const csc = cscCandidates().find((p) => exists(p));
  if (!csc) return null;
  try {
    fs.mkdirSync(binDir(), { recursive: true });
    const src = path.join(binDir(), `akron-lowil-${HASH}.cs`);
    fs.writeFileSync(src, HELPER_SOURCE);
    const tmp = out + '.' + process.pid + '.tmp.exe';
    exec(csc, ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu', `/out:${tmp}`, src], { timeout: 60000, stdio: 'ignore', windowsHide: true });
    fs.renameSync(tmp, out);
    return out;
  } catch (_) {
    return null;
  }
}

/** The same as ensureHelper, without blocking the main process (run at startup). */
function ensureHelperAsync() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const out = helperPath();
  if (fs.existsSync(out)) return Promise.resolve(out);
  const csc = cscCandidates().find((p) => fs.existsSync(p));
  if (!csc) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      fs.mkdirSync(binDir(), { recursive: true });
      const src = path.join(binDir(), `akron-lowil-${HASH}.cs`);
      fs.writeFileSync(src, HELPER_SOURCE);
      const tmp = out + '.' + process.pid + '.tmp.exe';
      require('child_process').execFile(csc, ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu', `/out:${tmp}`, src], { timeout: 60000, windowsHide: true }, (err) => {
        if (err) return resolve(null);
        try { fs.renameSync(tmp, out); } catch (_) { return resolve(null); }
        // The first start of a new program waits for the virus scanner (0.7 s measured): off the main thread, and now.
        require('./runtimes').firstStart(out).then(() => resolve(out));
      });
    } catch (_) { resolve(null); }
  });
}

// A folder Akron must never lower: drive roots, the home folder itself, and the
// Windows and Program Files trees.
function isUnsafeToLabel(dir) {
  const abs = path.resolve(dir);
  const root = path.parse(abs).root;
  if (!abs || abs === root || abs.replace(/[\\/]+$/, '') === root.replace(/[\\/]+$/, '')) return true;
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  if (norm(abs) === norm(homeDir())) return true;
  const sys = [process.env.WINDIR, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData].filter(Boolean);
  return sys.some((s) => norm(abs) === norm(s) || norm(abs).startsWith(norm(s) + path.sep));
}

// The signed-in account as icacls takes it.
function ownAccount() {
  const { USERNAME: name, USERDOMAIN: domain } = process.env;
  return name ? (domain ? `${domain}\\${name}` : name) : '';
}

const labelled = new Set();
const refused = new Map(); // folder -> { at, code }: Windows said no; asked again after a minute
const REFUSED_FOR_MS = 60 * 1000;
/** Give the project folder a low integrity label so low processes may write in it. */
function labelWorkspace(dir, { exec = execFileSync, execAsync = null } = {}) {
  const abs = path.resolve(dir);
  if (labelled.has(abs.toLowerCase())) return true;
  if (isUnsafeToLabel(abs)) return false;
  const key = abs.toLowerCase();
  const no = refused.get(key);
  if (no && Date.now() - no.at < REFUSED_FOR_MS) return false;
  const quick = { timeout: 15000, stdio: 'ignore', windowsHide: true };
  const label = () => exec('icacls', [abs, '/setintegritylevel', '(OI)(CI)L'], quick);
  let own = '';
  try { label(); } catch (e) {
    // Outside the user folder (C:\dev\app, D:\projects) even the user's own folder refuses: setting the label needs the
    // right "take ownership", and such a folder gives "Modify" only. Windows lets the owner of a folder, and nobody
    // else without that right, add it without elevation. So this one right is added, for this account only; it changes
    // nothing on a folder of somebody else, where Windows refuses again.
    try {
      own = e && e.status === 5 ? ownAccount() : ''; // 5: access denied
      if (!own) throw e;
      exec('icacls', [abs, '/grant', `${own}:(WO)`], quick);
      label();
    } catch (again) {
      refused.set(key, { at: Date.now(), code: Number(again && again.status) || 0 });
      return false;
    }
  }
  labelled.add(key);
  refused.delete(key);
  // Hunt 58: the folder's label is inherited only by files made after it, so every file already in the project
  // stayed Medium and the low process could not change it. The whole tree is labelled too (/T), in the background
  // so a large project never holds up the main thread; /L labels links themselves, never what they point to
  // outside the project; /C goes on past a locked file.
  const runAsync = execAsync || (process.platform === 'win32' ? execFile : null);
  if (runAsync) {
    const later = (args, then = () => {}) => {
      try {
        const child = runAsync('icacls', args, { timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 1024 * 1024 }, then);
        if (child && typeof child.unref === 'function') child.unref();
      } catch (_) {}
    };
    const tree = () => later([abs, '/setintegritylevel', '(OI)(CI)L', '/T', '/C', '/L', '/Q']);
    if (own) later([abs, '/grant', `${own}:(OI)(CI)(WO)`, '/C', '/Q'], tree); // the files in it need the right as well
    else tree();
  }
  return true;
}

/** One plain sentence for a folder that did not get the label: what is so, and what the user can do. */
function notWritableNote(dir) {
  const abs = path.resolve(dir);
  if (isUnsafeToLabel(abs)) return 'commands cannot change files here while the sandbox is on, because a whole drive, your user folder itself and the folders of Windows and its programs are never opened to it: work in a project folder of its own';
  const { code = 0 } = refused.get(abs.toLowerCase()) || {};
  if (code === 5) return 'commands cannot change files in this folder while the sandbox is on, because it belongs to another account and Windows does not let yours open it: move the project into your user folder, or have its owner give you full control of it';
  return `the sandbox could not open this folder for changes${code ? ` (Windows error ${code})` : ''}, as happens on a network drive: if a command cannot write here, move the project to a folder on this PC`;
}

// Windows PowerShell 5.1 writes what it prints to a pipe in the OEM code page, and Akron reads UTF-8: "Müller.txt"
// arrived with a replacement character. Every shell command starts with this line (guarded: a process without a
// console cannot set it). `using` and `param` have to stay the first statement of a script.
const PS_UTF8 = 'try { [Console]::OutputEncoding = $OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}; ';
// ... and ends with this one. PowerShell ends with 0 or 1, whatever the last program said: `npm test` that ended with 3
// came back as 1, and `git fetch 2>&1` that went well came back as 1 too, because a program's line on stderr counts as an
// error there. So a failed end passes the program's own number on, and stderr alone is no failure.
// (`;` first: a command that ends in a backtick would swallow the line break.)
const PS_END = "\n;if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; if ($LASTEXITCODE -eq 0 -and $Error.Count -and ([string]$Error[0].FullyQualifiedErrorId) -like 'NativeCommandError*') { exit 0 }; exit 1 }";
/** A command of the user or the agent as the text for PowerShell. */
function psUtf8(cmd) {
  const s = String(cmd == null ? '' : cmd);
  return (/^\s*(?:using\s|param\s*\(|\[CmdletBinding\b)/i.test(s) ? s : PS_UTF8 + s) + PS_END;
}

// The script travels as base64 UTF-16LE inside a short -Command line, so nothing in it needs quoting on the Windows
// command line. Not with -EncodedCommand: PowerShell 5.1 then writes every error as XML ("#< CLIXML ...") instead of text.
// Hunt 58: base64 of UTF-16LE is about 2.7 times the script, so a command over about 12,000 characters made the
// helper's command line pass the 32,767-character Windows limit and failed with exit 125. A long script goes in a
// file in the sandbox's own temp folder instead, and the short line reads it, deletes it and runs it
// (a script block, so the execution policy that applies to -File does not get in the way).
const MAX_INLINE_COMMAND = 24000;
function encodedPowerShell(cmd, { tmpDir = null, writeFile = fs.writeFileSync } = {}) {
  const script = psUtf8(cmd);
  // Progress bars would arrive as noise when output is piped. Set outside the script: `using` has to stay first in it.
  // No $ErrorActionPreference='Stop' here: with it, the first line a program wrote to stderr ended `command 2>&1`.
  const line = (s) => `powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$ProgressPreference='SilentlyContinue'; ${s}"`;
  const inline = line(`. ([scriptblock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(script, 'utf16le').toString('base64')}'))))`);
  if (inline.length <= MAX_INLINE_COMMAND) return inline;
  const dir = tmpDir || lowTempDir();
  const file = path.join(dir, `akron-cmd-${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.ps1`);
  try {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    writeFile(file, '\ufeff' + script, { encoding: 'utf8', mode: 0o600 });
  } catch (_) {
    return inline; // no temp file: the long line is tried as before
  }
  const q = file.replace(/'/g, "''");
  return line(`$__akronScript = [IO.File]::ReadAllText('${q}'); Remove-Item -LiteralPath '${q}' -Force -ErrorAction SilentlyContinue; . ([scriptblock]::Create($__akronScript))`);
}

/**
 * Wrap a shell command to run at low integrity. Returns null when the helper is
 * not available (the caller falls back to running it unsandboxed, as before).
 */
function wrap(cmd, { cwd = process.cwd(), profile = 'workspace-write', helper = helperPath(), exists = fs.existsSync, exec = execFileSync, execAsync = null, tmpDir = null } = {}) {
  if (!exists(helper)) return null;
  const absCwd = path.resolve(cwd);
  let writable = false;
  if (profile !== 'read-only') writable = labelWorkspace(absCwd, { exec, execAsync });
  const tmp = tmpDir || lowTempDir();
  try { fs.mkdirSync(tmp, { recursive: true }); } catch (_) {}
  const notes = [];
  if (profile !== 'read-only' && !writable) notes.push(notWritableNote(absCwd));
  if (profile === 'strict-isolated') notes.push('network is not blocked by the Windows sandbox');
  return {
    file: helper,
    args: [absCwd, encodedPowerShell(cmd, { tmpDir: tmp })],
    env: { TEMP: tmp, TMP: tmp, npm_config_cache: path.join(path.dirname(tmp), 'npm-cache') },
    sandboxed: true,
    backend: 'windows-low-integrity',
    profile,
    ...(notes.length ? { note: notes.join('; ') } : {}),
  };
}

module.exports = { HELPER_SOURCE, helperPath, lowTempDir, cscCandidates, ensureHelper, ensureHelperAsync, isUnsafeToLabel, labelWorkspace, notWritableNote, psUtf8, PS_END, encodedPowerShell, wrap, MAX_INLINE_COMMAND };
