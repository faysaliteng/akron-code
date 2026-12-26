'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
const { macSigningPlan } = require('./release/signing');
const speechEngine = require('./speech-engine');

/**
 * How the macOS bundle is signed after the fuses flip (the fuse flip breaks the old signature):
 *   developer-id  a Developer ID is configured (scripts/release/signing.js): sign nothing here.
 *                 electron-builder signs right after this hook with codesign --options runtime and
 *                 --timestamp on every binary (build/entitlements.mac*.plist), then
 *                 scripts/release/notarize.js notarizes and staples.
 *   local         the stable local identity (AKRON_SIGN_IDENTITY, default "Akron Code Local Signing")
 *                 is in the keychain: keeps macOS TCC grants across rebuilds.
 *   adhoc         neither: ad-hoc signature, as every build had before Phase 1.
 */
function macSignStep(env = process.env, identitiesText = '') {
  if (macSigningPlan(env).mode === 'developer-id') return { mode: 'developer-id', identity: null };
  const ident = env.AKRON_SIGN_IDENTITY || 'Akron Code Local Signing';
  if (String(identitiesText).includes(`"${ident}"`)) return { mode: 'local', identity: ident };
  return { mode: 'adhoc', identity: '-' };
}

function resolveTargetBinary(context) {
  const platform = context.electronPlatformName;
  const appOutDir = context.appOutDir;
  const productFilename = context.packager.appInfo.productFilename;
  if (platform === 'darwin') {
    return path.join(appOutDir, `${productFilename}.app`);
  }
  if (platform === 'win32') {
    return path.join(appOutDir, `${productFilename}.exe`);
  }
  const exeName = context.packager.executableName || productFilename || 'akronbot';
  return path.join(appOutDir, exeName);
}

function normalizeWinAsarIntegrityPath(exePath) {
  let resedit = null;
  try {
    resedit = require('resedit');
  } catch (_) {
    return;
  }
  const buf = fs.readFileSync(exePath);
  const exe = resedit.NtExecutable.from(buf);
  const res = resedit.NtExecutableResource.from(exe);
  let changed = false;
  for (const entry of res.entries) {
    if (entry.type === 'INTEGRITY' && entry.id === 'ELECTRONASAR') {
      const list = JSON.parse(Buffer.from(entry.bin).toString('utf8'));
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item.file === 'string' && item.file.includes('/')) {
            item.file = item.file.replace(/\//g, '\\');
            changed = true;
          }
        }
        if (changed) {
          entry.bin = Buffer.from(JSON.stringify(list));
        }
      }
    }
  }
  if (changed) {
    res.outputResource(exe);
    fs.writeFileSync(exePath, Buffer.from(exe.generate()));
    console.log(`[harden-fuses] Normalized ELECTRONASAR PE path separators in ${exePath}`);
  }
}

const resourcesOf = (context) => (context.electronPlatformName === 'darwin'
  ? path.join(resolveTargetBinary(context), 'Contents', 'Resources')
  : path.join(path.dirname(resolveTargetBinary(context)), 'resources'));

function ensureUnpackedIcons(context) {
  const platform = context.electronPlatformName;
  const targetPath = resolveTargetBinary(context);
  const resDir = platform === 'darwin'
    ? path.join(targetPath, 'Contents', 'Resources')
    : path.join(path.dirname(targetPath), 'resources');
  if (!fs.existsSync(resDir)) return;
  const projectRoot = path.resolve(__dirname, '..');
  for (const name of ['icon.png', 'icon.ico']) {
    const src = path.join(projectRoot, 'build', name);
    const dest = path.join(resDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
    }
  }
}

// A package must carry tools built for its own platform. Building the Windows installer on a Mac
// (2 Dec 2026) copied this Mac's vendor/runtimes into it: Mach-O Claude, Codex, Node, Git, Python
// inside a Windows app, 2.4 GB that cannot run there. Stop the build instead of shipping that.
// Platform only: Windows on ARM runs the x64 tools CI bundles, and so does a Mac through Rosetta.
function checkRuntimesMatchPlatform(context) {
  const platform = context.electronPlatformName;
  const targetPath = resolveTargetBinary(context);
  const resDir = platform === 'darwin'
    ? path.join(targetPath, 'Contents', 'Resources')
    : path.join(path.dirname(targetPath), 'resources');
  const rt = path.join(resDir, 'runtimes');
  if (!fs.existsSync(rt)) return;
  const wrong = [];
  for (const id of fs.readdirSync(rt)) {
    const dir = path.join(rt, id);
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'META.json'), 'utf8')); } catch (_) {}
    if (meta && typeof meta.host === 'string' && meta.host && meta.host.split('-')[0] !== platform) wrong.push(`${id} (built for ${meta.host})`);
  }
  const expect = platform === 'win32'
    ? { node: ['node.exe'], git: ['cmd', 'git.exe'], python: ['python.exe'] }
    : { node: ['bin', 'node'], git: ['bin', 'git'], python: ['bin', 'python3'] };
  for (const [id, rel] of Object.entries(expect)) {
    const dir = path.join(rt, id);
    if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, ...rel))) wrong.push(`${id} (no ${rel.join('/')} for ${platform})`);
  }
  if (wrong.length && process.env.AKRON_ALLOW_FOREIGN_RUNTIMES !== '1') {
    throw new Error(`[runtimes] Packaging for ${platform}, but these bundled tools were made for another computer: ${wrong.join(', ')}. Build this platform on its own OS (the CI matrix does), or vendor its tools first.`);
  }
}

exports.default = async function afterPackHardenFuses(context) {
  const platform = context.electronPlatformName;
  const targetPath = resolveTargetBinary(context);
  checkRuntimesMatchPlatform(context);
  ensureUnpackedIcons(context);
  await speechEngine.intoPackage(context, resourcesOf(context));
  console.log(`[harden-fuses] Flipping Electron Fuses on ${platform}: ${targetPath}`);

  if (platform === 'win32') {
    normalizeWinAsarIntegrityPath(targetPath);
  }

  await flipFuses(targetPath, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: platform === 'darwin',
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: platform === 'darwin' || platform === 'win32',
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });

  if (platform === 'darwin' && macSignStep(process.env).mode === 'developer-id') {
    // Extended attributes make codesign refuse a bundle; electron-builder signs next.
    try { execFileSync('xattr', ['-cr', targetPath]); } catch (_) {}
    console.log('[harden-fuses] Developer ID configured: electron-builder signs next (hardened runtime, --timestamp), then notarize.js notarizes and staples.');
  } else if (platform === 'darwin') {
    // A stable signing identity keeps the macOS TCC grants (Screen Recording,
    // Accessibility) valid across rebuilds; ad-hoc signatures change their
    // code hash every build, so macOS silently drops the grants each time.
    let identities = '';
    try { identities = execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' }); } catch (_) { identities = ''; }
    const step = macSignStep(process.env, identities);
    const haveIdent = step.mode === 'local';
    const ident = step.identity;
    const signAs = step.identity;
    const entPath = path.resolve(__dirname, '..', 'build', 'entitlements.mac.plist');
    console.log(`[harden-fuses] Re-signing macOS bundle (${haveIdent ? ident : 'ad-hoc'}): ${targetPath}`);
    try { execFileSync('xattr', ['-cr', targetPath]); } catch (_) {}
    const unpackedEsbuild = path.join(targetPath, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', '@esbuild');
    if (fs.existsSync(unpackedEsbuild)) {
      for (const archDir of fs.readdirSync(unpackedEsbuild)) {
        const binPath = path.join(unpackedEsbuild, archDir, 'bin', 'esbuild');
        if (fs.existsSync(binPath)) {
          try { execFileSync('codesign', ['--force', '--sign', signAs, binPath], { stdio: 'inherit' }); } catch (_) {}
        }
      }
    }
    // The Computer Use helper is a plain Mach-O in Resources: --deep does not reach
    // it, so sign it on its own (same identity) before sealing the bundle.
    const cuHelper = path.join(targetPath, 'Contents', 'Resources', 'computer-helper', 'akron-computer-helper');
    if (fs.existsSync(cuHelper)) {
      try { execFileSync('codesign', ['--force', '--sign', signAs, cuHelper], { stdio: 'inherit' }); } catch (_) {}
    }
    speechEngine.sign(resourcesOf(context), signAs);
    execFileSync('codesign', ['--force', '--deep', '--sign', signAs, targetPath], { stdio: 'inherit' });
    if (fs.existsSync(entPath)) {
      const fwDir = path.join(targetPath, 'Contents', 'Frameworks');
      if (fs.existsSync(fwDir)) {
        for (const entry of fs.readdirSync(fwDir)) {
          if (entry.endsWith('.app')) {
            execFileSync('codesign', ['--force', '--sign', signAs, '--entitlements', entPath, path.join(fwDir, entry)], { stdio: 'inherit' });
          }
        }
      }
      execFileSync('codesign', ['--force', '--sign', signAs, '--entitlements', entPath, targetPath], { stdio: 'inherit' });
    }
  }
  console.log('[harden-fuses] Completed.');
};

exports.checkRuntimesMatchPlatform = checkRuntimesMatchPlatform;
exports.macSignStep = macSignStep;
