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
        try { fs.renameSync(tmp, out); resolve(out); } catch (_) { resolve(null); }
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

const labelled = new Set();
/** Give the project folder a low integrity label so low processes may write in it. */
function labelWorkspace(dir, { exec = execFileSync, execAsync = null } = {}) {
  const abs = path.resolve(dir);
  if (labelled.has(abs.toLowerCase())) return true;
  if (isUnsafeToLabel(abs)) return false;
  try {
    exec('icacls', [abs, '/setintegritylevel', '(OI)(CI)L'], { timeout: 15000, stdio: 'ignore', windowsHide: true });
    labelled.add(abs.toLowerCase());
  } catch (_) {
    return false;
  }
  // Hunt 58: the folder's label is inherited only by files made after it, so every file already in the project
  // stayed Medium and the low process could not change it. The whole tree is labelled too (/T), in the background
  // so a large project never holds up the main thread; /L labels links themselves, never what they point to
  // outside the project; /C goes on past a locked file.
  const runAsync = execAsync || (process.platform === 'win32' ? execFile : null);
  if (runAsync) {
    try {
      const child = runAsync('icacls', [abs, '/setintegritylevel', '(OI)(CI)L', '/T', '/C', '/L', '/Q'], { timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 1024 * 1024 }, () => {});
      if (child && typeof child.unref === 'function') child.unref();
    } catch (_) {}
  }
  return true;
}

// PowerShell's -EncodedCommand takes the script as base64 UTF-16LE, so nothing
// in the command needs quoting inside the Windows command line.
// Hunt 58: base64 of UTF-16LE is about 2.7 times the script, so a command over about 12,000 characters made the
// helper's command line pass the 32,767-character Windows limit and failed with exit 125. A long script goes in a
// file in the sandbox's own temp folder instead, and a short encoded stub reads it, deletes it and runs it
// (a script block, so the execution policy that applies to -File does not get in the way).
const MAX_INLINE_COMMAND = 24000;
function encodedPowerShell(cmd, { tmpDir = null, writeFile = fs.writeFileSync } = {}) {
  // Progress records would arrive on stderr as CLIXML noise when output is piped.
  const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${String(cmd)}`;
  const line = (s) => `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(s, 'utf16le').toString('base64')}`;
  const inline = line(script);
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
  if (profile !== 'read-only' && !writable) notes.push('the project folder could not be made writable for the sandbox (a drive root or the home folder is never labelled)');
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

module.exports = { HELPER_SOURCE, helperPath, lowTempDir, cscCandidates, ensureHelper, ensureHelperAsync, isUnsafeToLabel, labelWorkspace, encodedPowerShell, wrap, MAX_INLINE_COMMAND };
