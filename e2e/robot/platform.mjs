// Platform layer of the Akron robot: which native driver runs on this OS, how the scenarios'
// macOS accessibility roles and key combos map to Windows UI Automation and Linux AT-SPI, and how
// the app is launched, quit and handed a deep link on each OS.
//
// Pure functions plus one factory (createDriver) that takes its spawnSync as an argument, so
// test/e2e-robot-platforms.test.js checks every mapping and the command dispatch with fakes.
// Nothing here moves the mouse or presses a key on import.
import path from 'node:path';

export const PLATFORMS = ['darwin', 'win32', 'linux'];

/** Every command the three drivers answer, with the same arguments and the same JSON shape. */
export const COMMANDS = ['trusted', 'front', 'activate', 'find', 'click', 'clickxy', 'type', 'key', 'texts', 'setvalue', 'windows', 'screenshot', 'closewindow'];

/** The app the robot drives: a bundle id on macOS, a process name on Windows and Linux. */
export function appTarget(platform, env = {}) {
  if (env.AKRON_E2E_APP_NAME) return env.AKRON_E2E_APP_NAME;
  if (platform === 'darwin') return 'com.akronbot.app';
  if (platform === 'win32') return 'Akron Code'; // "Akron Code.exe" (electron-builder productName)
  return 'akronbot'; // the Linux executable (AppImage, deb and rpm all start it)
}

/**
 * The scenarios speak macOS accessibility roles (AXButton, AXTextArea...). These are the names the
 * same Chromium controls carry in UI Automation (ControlType or LocalizedControlType) and AT-SPI
 * (role name). The drivers accept a comma-separated list and match any of them.
 */
export const ROLE_MAP = {
  AXButton: { win32: ['Button'], linux: ['push button', 'toggle button', 'button'] },
  AXPopUpButton: { win32: ['Button', 'ComboBox', 'SplitButton'], linux: ['push button', 'combo box', 'toggle button'] },
  AXRadioButton: { win32: ['RadioButton'], linux: ['radio button', 'radio menu item'] },
  AXCheckBox: { win32: ['CheckBox'], linux: ['check box', 'check menu item'] },
  AXMenuItem: { win32: ['MenuItem'], linux: ['menu item', 'check menu item', 'radio menu item'] },
  AXTextArea: { win32: ['Edit', 'Document'], linux: ['entry', 'text'] },
  AXTextField: { win32: ['Edit'], linux: ['entry', 'password text'] },
  AXHeading: { win32: ['heading'], linux: ['heading'] },
  AXStaticText: { win32: ['Text'], linux: ['static', 'label', 'text'] },
  AXGroup: { win32: ['Group', 'Pane', 'Custom'], linux: ['panel', 'section', 'grouping', 'form'] },
  AXWindow: { win32: ['Window'], linux: ['frame', 'window', 'dialog'] },
  AXLink: { win32: ['Hyperlink'], linux: ['link'] },
  AXTabGroup: { win32: ['Tab'], linux: ['page tab list'] },
  AXTab: { win32: ['TabItem'], linux: ['page tab'] },
};

export function nativeRoles(axRole, platform) {
  if (!axRole) return null;
  if (platform === 'darwin') return [axRole];
  const m = ROLE_MAP[axRole];
  if (!m) throw new Error(`no ${platform} role for ${axRole}: add it to ROLE_MAP in e2e/robot/platform.mjs`);
  return m[platform];
}

/** The driver arguments for a scenario's element filter ({ role, subrole, title, contains }). */
export function filterArgs(o = {}, platform = 'darwin') {
  const a = [];
  if (platform === 'darwin') {
    if (o.role) a.push('--role', o.role);
    if (o.subrole) a.push('--subrole', o.subrole);
  } else if (o.subrole === 'AXSecureTextField') {
    // A password box: UI Automation flags it IsPassword; AT-SPI gives it its own role.
    if (platform === 'win32') a.push('--role', 'Edit', '--password');
    else a.push('--role', 'password text');
  } else {
    if (o.role) a.push('--role', nativeRoles(o.role, platform).join(','));
    if (o.subrole) a.push('--subrole', o.subrole);
  }
  if (o.title) a.push('--title', o.title);
  if (o.contains) a.push('--contains', o.contains);
  return a;
}

/** cmd+a on a Mac is ctrl+a on Windows and Linux; option is alt. Key names stay the same. */
export function mapCombo(combo, platform) {
  if (platform === 'darwin') return combo;
  return String(combo).split('+').map((p) => {
    const k = p.toLowerCase();
    if (k === 'cmd' || k === 'command') return 'ctrl';
    if (k === 'option') return 'alt';
    return p;
  }).join('+');
}

/** How to run the native driver on this OS: the program, the arguments before the command, and how to make it ready. */
export function driverFor(platform, { here, env = {} } = {}) {
  if (platform === 'darwin') {
    return { kind: 'ax-swift', exe: path.join(here, '.bin', 'akron-drive'), pre: [], src: path.join(here, 'akron-drive.swift') };
  }
  if (platform === 'win32') {
    // Windows PowerShell 5.1 is on every Windows 10/11 and carries the UIAutomationClient assemblies.
    return { kind: 'uia-powershell', exe: env.AKRON_E2E_POWERSHELL || 'powershell.exe', pre: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'akron-drive.ps1')] };
  }
  if (platform === 'linux') {
    // -I: the system Python with its own packages only (python3-gi / gir1.2-atspi-2.0), nothing from the working folder.
    return { kind: 'atspi-python', exe: env.AKRON_E2E_PYTHON || 'python3', pre: ['-I', path.join(here, 'akron-drive.py')] };
  }
  throw new Error(`the Akron robot has no driver for ${platform}`);
}

/** The last line a driver prints is one JSON object; anything else is reported as the error. */
export function parseOutput(stdout, stderr) {
  try {
    const line = String(stdout || '').trim().split('\n').pop() || '{}';
    return JSON.parse(line);
  } catch (_) {
    return { ok: false, error: String(stderr || stdout || 'no output').slice(0, 2000) };
  }
}

/**
 * The robot's hands: run(...args) runs one driver command and returns its JSON answer.
 * spawnSync is passed in so tests can check the exact program and arguments.
 */
export function createDriver({ platform, here, spawnSync, env = {}, timeout = 60000 }) {
  const d = driverFor(platform, { here, env });
  const call = (args, extraEnv) => {
    const r = spawnSync(d.exe, [...d.pre, ...args.map(String)], {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      env: extraEnv ? { ...env, ...extraEnv } : env,
    });
    if (r && r.error && !r.stdout) return { ok: false, error: `${d.exe}: ${r.error.message}` };
    return parseOutput(r && r.stdout, r && r.stderr);
  };
  return {
    kind: d.kind,
    info: d,
    run: (...args) => call(args),
    runWithEnv: (args, extraEnv) => call(args, extraEnv),
  };
}

/** Program and arguments that open a URL (akron://, helio://) with the OS's own handler. */
export function openUrlCommand(url, platform) {
  if (platform === 'darwin') return ['/usr/bin/open', [url]];
  if (platform === 'win32') return ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  return ['xdg-open', [url]];
}

/** Where the installed app is when AKRON_E2E_APP_PATH does not say. */
export function defaultAppPath(platform, env = {}) {
  if (env.AKRON_E2E_APP_PATH) return env.AKRON_E2E_APP_PATH;
  if (platform === 'darwin') return '/Applications/Akron Code.app';
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.win32.join(env.USERPROFILE || 'C:\\Users\\Default', 'AppData', 'Local');
    return path.win32.join(base, 'Programs', 'Akron Code', 'Akron Code.exe'); // NSIS per-user default
  }
  return 'akronbot'; // deb/rpm put it on PATH; for an AppImage set AKRON_E2E_APP_PATH
}

/**
 * Program, arguments and environment that start the installed app. extraEnv (for example the
 * local account server) is passed the way each OS can: `open --env` on a Mac, the child's
 * environment elsewhere. Windows and Linux start with --force-renderer-accessibility (Linux also
 * ACCESSIBILITY_ENABLED=1), or Chromium may hide its web content from UI Automation / AT-SPI.
 */
export function launchCommand(platform, { env = {}, extraEnv = {} } = {}) {
  const app = defaultAppPath(platform, env);
  if (platform === 'darwin') {
    const envArgs = Object.entries(extraEnv).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
    return { cmd: '/usr/bin/open', args: [...(env.AKRON_E2E_APP_PATH ? [app] : ['-a', 'Akron Code']), ...envArgs], env, detached: false };
  }
  // Chromium builds its web accessibility tree for UI Automation on demand; the switch makes it unconditional.
  if (platform === 'win32') return { cmd: app, args: ['--force-renderer-accessibility'], env: { ...env, ...extraEnv }, detached: true };
  return { cmd: app, args: ['--force-renderer-accessibility'], env: { ...env, ACCESSIBILITY_ENABLED: '1', ...extraEnv }, detached: true };
}

/** Program and arguments that ask the app to quit (gracefully: no kill -9). */
export function quitCommand(platform, env = {}) {
  if (platform === 'darwin') return ['/usr/bin/osascript', ['-e', 'quit app "Akron Code"']];
  if (platform === 'win32') return ['taskkill.exe', ['/IM', `${appTarget(platform, env)}.exe`]];
  return ['pkill', ['-TERM', '-x', appTarget(platform, env)]];
}

/**
 * Which scenarios run here. A scenario can opt out of an OS with skipOn: { win32: 'why' }; the
 * reason is printed and written to the report, so a skip is never silent.
 */
export function selectScenarios(list, { platform, only = null, noAi = false } = {}) {
  const run = [];
  const skipped = [];
  for (const s of list) {
    if (only && !s.name.includes(only)) continue;
    if (noAi && s.ai) { skipped.push({ name: s.name, title: s.title, reason: 'uses AI (--no-ai)' }); continue; }
    const why = s.skipOn && s.skipOn[platform];
    if (why) { skipped.push({ name: s.name, title: s.title, reason: why }); continue; }
    run.push(s);
  }
  return { run, skipped };
}

/** The message shown when the driver cannot see other apps yet, per OS. */
export function untrustedHelp(platform, answer = {}) {
  if (platform === 'darwin') return 'macOS has not given this terminal Accessibility permission (System Settings › Privacy & Security › Accessibility).';
  if (platform === 'win32') return `UI Automation cannot reach the desktop${answer.error ? ` (${answer.error})` : ''}. Run the robot in an interactive, unlocked user session (not as a service): see e2e/README.md › Windows.`;
  return `AT-SPI is not reachable${answer.error ? ` (${answer.error})` : ''}. Install python3-gi, gir1.2-atspi-2.0, at-spi2-core and xdotool, run on X11 (or Xvfb) with the accessibility bus up: see e2e/README.md › Linux.`;
}
