'use strict';
// Terminal shell integration (OSC 133 / OSC 633), in the style of VS Code's shellIntegration scripts.
//
// For zsh, bash, fish and PowerShell we write small integration scripts into a private temp dir and
// point the shell at them through env vars / startup args. The user's own rc files are only ever
// *sourced*; they are never read for rewriting, written, moved or replaced.
//
// Sequences emitted (BEL-terminated):
//   OSC 133;A            prompt start
//   OSC 133;B            prompt end / command input start
//   OSC 133;C            command executed (output starts)
//   OSC 133;D;<exit>     command finished
//   OSC 633;E;<cmdline>  the command line (escaped: \\ -> \\\\, ; -> \\x3b, control chars -> \\xHH)
//   OSC 633;P;Cwd=<dir>  current working directory (same escaping)
// Every sequence ends with a per-terminal secret nonce as its last ';' field (env AKRON_SI_NONCE, read once and
// unset by the script). Output printed by a program (cat of a file) cannot know it, so the renderer drops
// sequences without it and nobody can forge a 'command finished' or a command line.

const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = 3;

const ZSH_ESC = `__akron_esc() {
  local s="$1"
  s=\${s//\\\\/\\\\\\\\}
  s=\${s//;/\\\\x3b}
  s=\${s//$'\\n'/\\\\x0a}
  s=\${s//$'\\r'/\\\\x0d}
  s=\${s//$'\\a'/\\\\x07}
  s=\${s//$'\\e'/\\\\x1b}
  builtin print -rn -- "$s"
}`;

function zshEnvForward(fileName) {
  // .zshenv is the first file zsh reads from our ZDOTDIR: take the nonce into a plain shell variable and drop it
  // from the environment before any of the user's startup files (or the programs they start) can inherit it.
  const early = fileName === '.zshenv' ? `if [[ -n "$AKRON_SI_NONCE" ]]; then
  typeset -g +x __akron_nonce_early="$AKRON_SI_NONCE"
  unset AKRON_SI_NONCE
fi
` : '';
  return `# Akron Code shell integration (generated, v${VERSION}). Your own ${fileName} is sourced unchanged.
${early}if [[ -f "$AKRON_USER_ZDOTDIR/${fileName}" ]]; then
  AKRON_ZDOTDIR=$ZDOTDIR
  ZDOTDIR=$AKRON_USER_ZDOTDIR
  . "$AKRON_USER_ZDOTDIR/${fileName}"
  AKRON_USER_ZDOTDIR=$ZDOTDIR
  ZDOTDIR=$AKRON_ZDOTDIR
fi
`;
}

const ZSH_RC = `# Akron Code shell integration for zsh (generated, v${VERSION}).
# Your own .zshrc is sourced unchanged; nothing in your home directory is modified.
AKRON_ZDOTDIR=$ZDOTDIR
if [[ -f "$AKRON_USER_ZDOTDIR/.zshrc" ]]; then
  ZDOTDIR=$AKRON_USER_ZDOTDIR
  . "$AKRON_USER_ZDOTDIR/.zshrc"
  AKRON_USER_ZDOTDIR=$ZDOTDIR
fi
# Give ZDOTDIR back to the user so nested shells (and .zlogin) behave normally.
if [[ -n "$AKRON_ZDOTDIR_WAS_SET" || "$AKRON_USER_ZDOTDIR" != "$HOME" ]]; then
  ZDOTDIR=$AKRON_USER_ZDOTDIR
else
  unset ZDOTDIR
fi
unset AKRON_ZDOTDIR AKRON_ZDOTDIR_WAS_SET

if [[ -z "$AKRON_SHELL_INTEGRATION_LOADED" && -o interactive ]]; then
  typeset -g AKRON_SHELL_INTEGRATION_LOADED=1
  # No reverse-video "%" partial-line marker at the top of a new terminal (output still ends on its own line).
  typeset -g PROMPT_EOL_MARK=''
  typeset -g __akron_started=0
  # +x: a user's "setopt allexport" / "set -a" must never export the nonce to child processes.
  typeset -g +x __akron_nonce="\${__akron_nonce_early:-$AKRON_SI_NONCE}"
  typeset +x __akron_nonce
  unset AKRON_SI_NONCE __akron_nonce_early
  typeset -g +x __akron_pb="%{"$'\\e]133;B;'"$__akron_nonce"$'\\a'"%}"
  typeset +x __akron_pb
  ${ZSH_ESC.replace(/\n/g, '\n  ')}
  __akron_precmd() {
    local ret=$?
    if (( __akron_started )); then
      builtin printf '\\e]133;D;%s;%s\\a' "$ret" "$__akron_nonce"
      __akron_started=0
    fi
    builtin printf '\\e]633;P;Cwd=%s;%s\\a' "$(__akron_esc "$PWD")" "$__akron_nonce"
    builtin printf '\\e]133;A;%s\\a' "$__akron_nonce"
  }
  __akron_precmd_last() {
    # Runs after prompt themes so the B marker survives PS1 rewrites.
    if [[ "$PS1" != *"$__akron_pb"* ]]; then
      # PS1 now carries the nonce: under allexport the assignment would export it, so undo that unless it was exported before.
      local __akron_px=0
      [[ "\${(t)PS1}" == *export* ]] && __akron_px=1
      PS1="$PS1$__akron_pb"
      (( __akron_px )) || typeset +x PS1
    fi
  }
  __akron_preexec() {
    builtin printf '\\e]633;E;%s;%s\\a' "$(__akron_esc "$1")" "$__akron_nonce"
    builtin printf '\\e]133;C;%s\\a' "$__akron_nonce"
    __akron_started=1
  }
  typeset -ga precmd_functions preexec_functions
  precmd_functions=(__akron_precmd \${precmd_functions[@]} __akron_precmd_last)
  preexec_functions+=(__akron_preexec)
fi
`;

const BASH_RC = `# Akron Code shell integration for bash (generated, v${VERSION}).
# Loaded with --init-file instead of ~/.bashrc; your own startup files are sourced unchanged.
# First: take the nonce out of the environment so the user's startup files and what they start never inherit it.
__akron_nonce_early="$AKRON_SI_NONCE"
declare +x __akron_nonce_early
unset AKRON_SI_NONCE
if [ -r /etc/bash.bashrc ]; then . /etc/bash.bashrc; fi
if [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi

if [ -z "$AKRON_SHELL_INTEGRATION_LOADED" ] && [[ $- == *i* ]]; then
  AKRON_SHELL_INTEGRATION_LOADED=1
  __akron_status=0
  __akron_armed=0
  __akron_started=0
  __akron_hist_last=''
  __akron_nonce="$__akron_nonce_early"
  declare +x __akron_nonce  # a user's "set -a" must never export the nonce
  unset __akron_nonce_early AKRON_SI_NONCE
  __akron_pb='\\[\\e]133;B;'"$__akron_nonce"'\\a\\]'
  declare +x __akron_pb
  __akron_esc() {
    local s="$1"
    s=\${s//\\\\/\\\\\\\\}
    s=\${s//;/\\\\x3b}
    s=\${s//$'\\n'/\\\\x0a}
    s=\${s//$'\\r'/\\\\x0d}
    s=\${s//$'\\a'/\\\\x07}
    s=\${s//$'\\e'/\\\\x1b}
    builtin printf '%s' "$s"
  }
  __akron_hist_entry() {
    local h
    h=$(HISTTIMEFORMAT= builtin history 1 2>/dev/null)
    builtin printf '%s' "$h"
  }
  __akron_save_status() {
    __akron_status=$?
    __akron_armed=0
  }
  __akron_preexec() {
    if [ "$__akron_armed" != 1 ]; then return 0; fi
    if [ -n "\${COMP_LINE-}" ]; then return 0; fi
    case "$BASH_COMMAND" in __akron_save_status*|__akron_precmd*) return 0;; esac
    __akron_armed=0
    __akron_started=1
    local cmd h
    h=$(__akron_hist_entry)
    if [ -n "$h" ] && [ "$h" != "$__akron_hist_last" ] && [[ "$h" =~ ^[[:space:]]*[0-9]+[*]?[[:space:]]+(.*)$ ]]; then
      cmd=\${BASH_REMATCH[1]}
    else
      cmd=$BASH_COMMAND
    fi
    builtin printf '\\e]633;E;%s;%s\\a\\e]133;C;%s\\a' "$(__akron_esc "$cmd")" "$__akron_nonce" "$__akron_nonce"
    return 0
  }
  __akron_precmd() {
    if [ "$__akron_started" = 1 ]; then
      builtin printf '\\e]133;D;%s;%s\\a' "$__akron_status" "$__akron_nonce"
    fi
    __akron_started=0
    __akron_hist_last=$(__akron_hist_entry)
    builtin printf '\\e]633;P;Cwd=%s;%s\\a\\e]133;A;%s\\a' "$(__akron_esc "$PWD")" "$__akron_nonce" "$__akron_nonce"
    case "$PS1" in
      *"$__akron_pb"*) ;;
      *)
        # Under "set -a" the assignment would export PS1 (and the nonce in it): undo that unless it was exported before.
        __akron_px=1; case "$(declare -p PS1 2>/dev/null)" in "declare -"*x*) ;; *) __akron_px=0 ;; esac
        PS1="$PS1$__akron_pb"
        [ "$__akron_px" = 1 ] || export -n PS1 ;;
    esac
    __akron_armed=1
  }
  if [ -n "\${bash_preexec_imported:-}\${__bp_imported:-}" ]; then
    # bash-preexec owns the DEBUG trap; hook in through its arrays.
    __akron_bp_preexec() { __akron_armed=1; __akron_preexec; }
    __akron_bp_precmd() { __akron_status=$?; __akron_armed=0; __akron_precmd; __akron_armed=0; }
    precmd_functions=(__akron_bp_precmd "\${precmd_functions[@]}")
    preexec_functions+=(__akron_bp_preexec)
  else
    # Keep any DEBUG trap the user already had and run it after ours.
    __akron_orig_debug=''
    __akron_capture_trap() { __akron_orig_debug="$2"; }
    __akron_trap_line=$(trap -p DEBUG)
    if [ -n "$__akron_trap_line" ]; then eval "__akron_capture_trap\${__akron_trap_line#trap}"; fi
    unset __akron_trap_line
    if [ -n "$__akron_orig_debug" ]; then
      trap '__akron_preexec "$_"; '"$__akron_orig_debug" DEBUG
    else
      trap '__akron_preexec "$_"; :' DEBUG
    fi
    if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
      PROMPT_COMMAND=(__akron_save_status "\${PROMPT_COMMAND[@]}" __akron_precmd)
    elif [ -n "\${PROMPT_COMMAND-}" ]; then
      PROMPT_COMMAND="__akron_save_status"$'\\n'"$PROMPT_COMMAND"$'\\n'"__akron_precmd"
    else
      PROMPT_COMMAND="__akron_save_status"$'\\n'"__akron_precmd"
    fi
  fi
fi
`;

const FISH_RC = `# Akron Code shell integration for fish (generated, v${VERSION}).
# Run via --init-command after your own config.fish, which is left untouched.
if status is-interactive; and not set -q AKRON_SHELL_INTEGRATION_LOADED
  set -g AKRON_SHELL_INTEGRATION_LOADED 1
  set -g __akron_nonce $AKRON_SI_NONCE
  set -e AKRON_SI_NONCE
  function __akron_esc
    set -l s (string join \\n -- $argv | string collect)
    set s (string replace -a -- '\\\\' '\\\\\\\\' $s | string collect)
    set s (string replace -a -- ';' '\\\\x3b' $s | string collect)
    set s (string replace -a -- \\n '\\\\x0a' $s | string collect)
    set s (string replace -a -- \\r '\\\\x0d' $s | string collect)
    set s (string replace -a -- \\e '\\\\x1b' $s | string collect)
    set s (string replace -a -- \\a '\\\\x07' $s | string collect)
    printf '%s' $s
  end
  function __akron_preexec --on-event fish_preexec
    printf '\\e]633;E;%s;%s\\a\\e]133;C;%s\\a' (__akron_esc $argv) $__akron_nonce $__akron_nonce
    set -g __akron_started 1
  end
  function __akron_postexec --on-event fish_postexec
    set -g __akron_status $status
  end
  function __akron_prompt_start --on-event fish_prompt
    if set -q __akron_started
      printf '\\e]133;D;%s;%s\\a' $__akron_status $__akron_nonce
      set -e __akron_started
    end
    printf '\\e]633;P;Cwd=%s;%s\\a\\e]133;A;%s\\a' (__akron_esc $PWD) $__akron_nonce $__akron_nonce
  end
  if functions -q fish_prompt
    functions -c fish_prompt __akron_orig_fish_prompt
    function fish_prompt
      __akron_orig_fish_prompt
      printf '\\e]133;B;%s\\a' $__akron_nonce
    end
  end
end
`;

const PWSH_RC = `# Akron Code shell integration for PowerShell (generated, v${VERSION}).
# Loaded with -NoExit -EncodedCommand; your $PROFILE is untouched and still loads normally.
if ($Global:__AkronShellIntegrationLoaded) { return }
$Global:__AkronShellIntegrationLoaded = $true
$Global:__AkronStarted = $false
$Global:__AkronLastHistId = -1
$Global:__AkronE = [char]0x1b
$Global:__AkronBel = [char]0x07
$Global:__AkronN = $env:AKRON_SI_NONCE
Remove-Item Env:AKRON_SI_NONCE -ErrorAction SilentlyContinue

function Global:__AkronEsc([string]$s) {
  if ($null -eq $s) { return '' }
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $s.ToCharArray()) {
    $code = [int]$ch
    if ($ch -eq '\\') { [void]$sb.Append('\\\\') }
    elseif ($ch -eq ';') { [void]$sb.Append('\\x3b') }
    elseif ($code -lt 0x20 -or $code -eq 0x7f) { [void]$sb.Append('\\x' + $code.ToString('x2')) }
    else { [void]$sb.Append($ch) }
  }
  return $sb.ToString()
}

$Global:__AkronOrigPrompt = $function:prompt
$Global:__AkronHasReadLine = $false

function Global:prompt {
  $ok = $global:?
  $lec = $global:LASTEXITCODE
  $e = $Global:__AkronE
  $b = $Global:__AkronBel
  $out = ''
  if (-not $Global:__AkronHasReadLine) {
    $h = Get-History -Count 1
    if ($h -and $h.Id -ne $Global:__AkronLastHistId -and $Global:__AkronLastHistId -ne -1) {
      $out += "$e]633;E;$(__AkronEsc $h.CommandLine);$($Global:__AkronN)$b$e]133;C;$($Global:__AkronN)$b"
      $Global:__AkronStarted = $true
    }
    $Global:__AkronLastHistId = if ($h) { $h.Id } else { 0 }
  }
  if ($Global:__AkronStarted) {
    if ($ok) { $code = 0 } elseif ($lec -is [int] -and $lec -ne 0) { $code = $lec } else { $code = 1 }
    $out += "$e]133;D;$code;$($Global:__AkronN)$b"
    $Global:__AkronStarted = $false
  }
  $out += "$e]633;P;Cwd=$(__AkronEsc $executionContext.SessionState.Path.CurrentLocation.Path);$($Global:__AkronN)$b$e]133;A;$($Global:__AkronN)$b"
  if ($Global:__AkronOrigPrompt) { $orig = & $Global:__AkronOrigPrompt } else { $orig = "PS $($executionContext.SessionState.Path.CurrentLocation)> " }
  $out += (@($orig) -join '')
  $out += "$e]133;B;$($Global:__AkronN)$b"
  $global:LASTEXITCODE = $lec
  return $out
}

if (Get-Module -Name PSReadLine) {
  $Global:__AkronHasReadLine = $true
  $Global:__AkronOrigReadLine = $function:PSConsoleHostReadLine
  function Global:PSConsoleHostReadLine {
    $line = & $Global:__AkronOrigReadLine
    if ($line -and $line.Trim()) {
      $Global:__AkronStarted = $true
      [Console]::Write("$($Global:__AkronE)]633;E;$(__AkronEsc $line);$($Global:__AkronN)$($Global:__AkronBel)$($Global:__AkronE)]133;C;$($Global:__AkronN)$($Global:__AkronBel)")
    }
    return $line
  }
}
`;

const PWSH_LOADER = 'try { . ([ScriptBlock]::Create([IO.File]::ReadAllText($env:AKRON_SHELL_INTEGRATION_SCRIPT))) } catch {}';

function scripts() {
  return {
    zsh: {
      '.zshenv': zshEnvForward('.zshenv'),
      '.zprofile': zshEnvForward('.zprofile'),
      '.zshrc': ZSH_RC,
    },
    bash: { 'akron.bash': BASH_RC },
    fish: { 'akron.fish': FISH_RC },
    pwsh: { 'akron.ps1': PWSH_RC },
  };
}

/** zsh | bash | fish | pwsh | null, from a shell path or name. */
function shellKind(shellBin) {
  const base = String(shellBin || '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
  if (base === 'zsh' || base.startsWith('zsh-')) return 'zsh';
  if (base === 'bash' || base.startsWith('bash-')) return 'bash';
  if (base === 'fish') return 'fish';
  if (base === 'pwsh' || base === 'powershell' || base.startsWith('pwsh-')) return 'pwsh';
  return null;
}

function currentUid() {
  try { return typeof process.getuid === 'function' ? process.getuid() : null; } catch (_) { return null; }
}

function isPrivateDir(dir) {
  try {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    const uid = currentUid();
    if (uid != null && st.uid !== uid) return false;
    if (process.platform !== 'win32' && (st.mode & 0o022)) return false;
    return true;
  } catch (_) {
    return false;
  }
}

let cachedDir = null;
/** A per-user private temp dir for the generated scripts (never inside the user's home config). */
function integrationDir(baseDir) {
  if (baseDir) {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    return baseDir;
  }
  if (cachedDir && isPrivateDir(cachedDir)) return cachedDir;
  const uid = currentUid();
  const preferred = path.join(os.tmpdir(), `akron-shell-integration-${uid == null ? 'user' : uid}`);
  try {
    fs.mkdirSync(preferred, { recursive: true, mode: 0o700 });
  } catch (_) {}
  cachedDir = isPrivateDir(preferred) ? preferred : fs.mkdtempSync(path.join(os.tmpdir(), 'akron-si-'));
  return cachedDir;
}

function writeIfChanged(file, content) {
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return;
  } catch (_) {}
  fs.writeFileSync(file, content, { mode: 0o600 });
}

/** Writes the scripts for one shell kind and returns their directory. */
function writeScripts(kind, baseDir) {
  const all = scripts();
  const files = all[kind];
  if (!files) return null;
  const dir = path.join(integrationDir(baseDir), `v${VERSION}`, kind);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, content] of Object.entries(files)) writeIfChanged(path.join(dir, name), content);
  return dir;
}

function encodePwshCommand(cmd) {
  return Buffer.from(cmd, 'utf16le').toString('base64');
}

function isDisabled(env, opts) {
  if (opts && opts.shellIntegration === false) return true;
  const v = env && env.AKRON_DISABLE_SHELL_INTEGRATION;
  return v === '1' || v === 'true';
}

/**
 * Returns the args / env to launch `shellBin` with shell integration.
 * Falls back to { enabled: false, args: defaultArgs, env } for unsupported shells or on any error.
 */
function newNonce() { return require('crypto').randomBytes(16).toString('hex'); }

function prepareShellIntegration({ shellBin, env = process.env, defaultArgs = ['-i'], baseDir = null, opts = {}, nonce = null } = {}) {
  const baseEnv = { ...(env || {}) };
  delete baseEnv.AKRON_SI_NONCE; // never inherit a parent terminal's nonce
  const off = { enabled: false, kind: null, args: defaultArgs.slice(), env: baseEnv, nonce: null };
  if (isDisabled(baseEnv, opts)) return off;
  const kind = shellKind(shellBin);
  if (!kind) return off;
  try {
    const dir = writeScripts(kind, baseDir);
    if (!dir) return off;
    const siNonce = nonce && /^[0-9a-f]{16,}$/.test(nonce) ? nonce : newNonce();
    const outEnv = { ...baseEnv, AKRON_SHELL_INTEGRATION: '1', AKRON_SI_NONCE: siNonce };
    if (kind === 'zsh') {
      const home = baseEnv.HOME || os.homedir();
      outEnv.AKRON_USER_ZDOTDIR = baseEnv.ZDOTDIR || home;
      if (baseEnv.ZDOTDIR) outEnv.AKRON_ZDOTDIR_WAS_SET = '1';
      outEnv.ZDOTDIR = dir;
      return { enabled: true, kind, dir, nonce: siNonce, args: ['-i'], env: outEnv };
    }
    if (kind === 'bash') {
      const file = path.join(dir, 'akron.bash');
      outEnv.AKRON_SHELL_INTEGRATION_SCRIPT = file;
      return { enabled: true, kind, dir, nonce: siNonce, args: ['--init-file', file, '-i'], env: outEnv };
    }
    if (kind === 'fish') {
      const file = path.join(dir, 'akron.fish');
      outEnv.AKRON_SHELL_INTEGRATION_SCRIPT = file;
      return { enabled: true, kind, dir, nonce: siNonce, args: ['-i', '--init-command', 'source "$AKRON_SHELL_INTEGRATION_SCRIPT"'], env: outEnv };
    }
    if (kind === 'pwsh') {
      const file = path.join(dir, 'akron.ps1');
      outEnv.AKRON_SHELL_INTEGRATION_SCRIPT = file;
      const lead = defaultArgs.filter((a) => /^-nologo$/i.test(a));
      return { enabled: true, kind, dir, nonce: siNonce, args: [...(lead.length ? lead : ['-NoLogo']), '-NoExit', '-EncodedCommand', encodePwshCommand(PWSH_LOADER)], env: outEnv };
    }
  } catch (_) {}
  return off;
}

module.exports = { prepareShellIntegration, newNonce, shellKind, scripts, writeScripts, integrationDir, encodePwshCommand, PWSH_LOADER, VERSION };
