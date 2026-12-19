#!/usr/bin/env node
// One version for the phone app (hunt 57, item 16): mobile/package.json "version" is the source, and this writes it
// into the native shells, which electron-builder and Capacitor never touch on their own:
//   Android  mobile/android/app/build.gradle        versionName "<version>"   versionCode <number from the version>
//   iOS      mobile/ios/App/App.xcodeproj/project.pbxproj   MARKETING_VERSION = <version>; CURRENT_PROJECT_VERSION = <number>;
// (sed-style text edits, the same lines agvtool would set; nothing else in the pbxproj is touched.)
//
// It runs before every www build (mobile/scripts/build-www.mjs, so `npm run sync`, `android:debug` and `ios:sim`
// keep the shells in step), and can be run alone: node mobile/scripts/version-native.mjs [--check]
// --check only reports whether the shells match (exit 1 when not), for CI.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MOBILE = path.resolve(HERE, '..');
export const GRADLE = path.join(MOBILE, 'android', 'app', 'build.gradle');
export const PBXPROJ = path.join(MOBILE, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');

/** The build number both stores want to go up with every release: 1.8.49 → 10849 (major*10000 + minor*100 + patch). */
export function versionCodeOf(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(version || '').trim());
  if (!m) throw new Error(`not a version: ${version}`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (minor > 99 || patch > 99) throw new Error(`minor and patch must stay below 100 for the build number: ${version}`);
  return major * 10000 + minor * 100 + patch;
}

/** build.gradle text with versionName / versionCode set. Pure. */
export function applyGradle(text, version) {
  const code = versionCodeOf(version);
  let n = 0;
  let out = text.replace(/^(\s*)versionCode\s+\d+\s*$/m, (_, sp) => { n++; return `${sp}versionCode ${code}`; });
  out = out.replace(/^(\s*)versionName\s+"[^"]*"\s*$/m, (_, sp) => { n++; return `${sp}versionName "${version}"`; });
  if (n !== 2) throw new Error('build.gradle: versionCode / versionName lines not found');
  return out;
}

/** project.pbxproj text with MARKETING_VERSION / CURRENT_PROJECT_VERSION set in every configuration. Pure. */
export function applyPbxproj(text, version) {
  const code = versionCodeOf(version);
  let marketing = 0; let current = 0;
  let out = text.replace(/^(\s*)MARKETING_VERSION = [^;]*;/gm, (_, sp) => { marketing++; return `${sp}MARKETING_VERSION = ${version};`; });
  out = out.replace(/^(\s*)CURRENT_PROJECT_VERSION = [^;]*;/gm, (_, sp) => { current++; return `${sp}CURRENT_PROJECT_VERSION = ${code};`; });
  if (!marketing || !current) throw new Error('project.pbxproj: MARKETING_VERSION / CURRENT_PROJECT_VERSION not found');
  return out;
}

export function packageVersion(mobile = MOBILE) {
  return JSON.parse(fs.readFileSync(path.join(mobile, 'package.json'), 'utf8')).version;
}

/** Writes the version into both shells; returns what changed. With check: true nothing is written. */
export function syncNativeVersions({ version = packageVersion(), gradle = GRADLE, pbxproj = PBXPROJ, check = false } = {}) {
  const changed = [];
  for (const [file, apply] of [[gradle, applyGradle], [pbxproj, applyPbxproj]]) {
    const before = fs.readFileSync(file, 'utf8');
    const after = apply(before, version);
    if (after !== before) { changed.push(file); if (!check) fs.writeFileSync(file, after); }
  }
  return { version, versionCode: versionCodeOf(version), changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const r = syncNativeVersions({ check });
  if (check && r.changed.length) { console.error(`phone app shells are not at ${r.version}: ${r.changed.map((f) => path.relative(MOBILE, f)).join(', ')} (run node mobile/scripts/version-native.mjs)`); process.exit(1); }
  console.log(`phone app ${r.version} (build ${r.versionCode})${r.changed.length ? `: wrote ${r.changed.map((f) => path.relative(MOBILE, f)).join(', ')}` : ': shells already in step'}`);
}
