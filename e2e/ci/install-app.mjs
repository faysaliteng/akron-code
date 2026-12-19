#!/usr/bin/env node
// Installs the Akron Code build that CI just packaged on a self-hosted e2e runner, so the robot
// drives exactly the installer users get (the e2e job in .github/workflows/build-desktop.yml).
//
//   node e2e/ci/install-app.mjs <artifacts-dir>
//
// macOS: the .zip's "Akron Code.app" replaces /Applications/Akron Code.app (old app deleted, never Trash).
// Windows: the NSIS setup for this machine's architecture runs silently (/S, per-user).
// Linux: the AppImage for this architecture is copied to ~/.local/opt/akron-e2e and made executable.
// The app path is written to $GITHUB_ENV as AKRON_E2E_APP_PATH for the robot step.
//
// Plan functions are pure (test/e2e-robot-platforms.test.js); only main() touches the machine.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALLER = {
  darwin: (arch) => new RegExp(`^AkronCode-[0-9][^-]*(?:-[A-Za-z0-9.]+)?-${arch === 'x64' ? 'x64' : 'arm64'}\\.zip$`),
  win32: (arch) => new RegExp(`^AkronCode-.+-win-setup-${arch === 'arm64' ? 'arm64' : 'x64'}\\.exe$`),
  linux: (arch) => new RegExp(`^AkronCode-.+-linux-${arch === 'arm64' ? 'arm64' : 'x86_64'}\\.AppImage$`),
};

/** The installer in a list of file names that fits this OS and CPU, or null. */
export function pickInstaller(files, platform, arch) {
  const re = INSTALLER[platform] && INSTALLER[platform](arch);
  if (!re) return null;
  const hits = files.filter((f) => re.test(f)).sort();
  return hits.length ? hits[hits.length - 1] : null;
}

/** The steps that install `file` (absolute path): [{ cmd, args }], plus the app path and extra env for the robot. */
export function installPlan(platform, file, { home = os.homedir(), localAppData = process.env.LOCALAPPDATA, tmp = os.tmpdir() } = {}) {
  if (platform === 'darwin') {
    const stage = path.join(tmp, 'akron-e2e-stage');
    const app = '/Applications/Akron Code.app';
    return {
      appPath: app,
      env: {},
      steps: [
        { cmd: '/usr/bin/osascript', args: ['-e', 'quit app "Akron Code"'], optional: true },
        { cmd: '/bin/rm', args: ['-rf', stage, app] },
        { cmd: '/usr/bin/ditto', args: ['-x', '-k', file, stage] },
        { cmd: '/usr/bin/ditto', args: [path.join(stage, 'Akron Code.app'), app] },
        { cmd: '/bin/rm', args: ['-rf', stage] },
      ],
    };
  }
  if (platform === 'win32') {
    const base = localAppData || path.win32.join(home, 'AppData', 'Local');
    return {
      appPath: path.win32.join(base, 'Programs', 'Akron Code', 'Akron Code.exe'),
      env: {},
      steps: [
        { cmd: 'taskkill.exe', args: ['/IM', 'Akron Code.exe', '/F'], optional: true },
        { cmd: file, args: ['/S'] },
      ],
    };
  }
  if (platform === 'linux') {
    const dir = path.join(home, '.local', 'opt', 'akron-e2e');
    const dest = path.join(dir, 'AkronCode.AppImage');
    return {
      appPath: dest,
      // Runners without FUSE 2 can still start an AppImage this way.
      env: { APPIMAGE_EXTRACT_AND_RUN: '1' },
      steps: [
        { cmd: 'pkill', args: ['-TERM', '-x', 'akronbot'], optional: true },
        { cmd: 'mkdir', args: ['-p', dir] },
        { cmd: 'cp', args: ['-f', file, dest] },
        { cmd: 'chmod', args: ['755', dest] },
      ],
    };
  }
  throw new Error(`no e2e install plan for ${platform}`);
}

function main() {
  const dir = path.resolve(process.argv[2] || 'artifacts');
  const files = fs.readdirSync(dir);
  const name = pickInstaller(files, process.platform, process.arch);
  if (!name) { console.error(`no ${process.platform}/${process.arch} installer in ${dir}: ${files.join(', ')}`); process.exit(1); }
  const plan = installPlan(process.platform, path.join(dir, name));
  console.log(`installing ${name} for the robot`);
  for (const s of plan.steps) {
    const r = spawnSync(s.cmd, s.args, { stdio: 'inherit' });
    if (r.status !== 0 && !s.optional) { console.error(`failed: ${s.cmd} ${s.args.join(' ')}`); process.exit(1); }
  }
  if (!fs.existsSync(plan.appPath)) { console.error(`the app is not at ${plan.appPath} after installing`); process.exit(1); }
  if (process.env.GITHUB_ENV) {
    const lines = [`AKRON_E2E_APP_PATH=${plan.appPath}`, ...Object.entries(plan.env).map(([k, v]) => `${k}=${v}`)];
    fs.appendFileSync(process.env.GITHUB_ENV, lines.join('\n') + '\n');
  }
  console.log(`installed: ${plan.appPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
