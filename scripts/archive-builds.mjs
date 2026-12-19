#!/usr/bin/env node
// Owner, 3 Dec 01:05: "always remember MacSSD to put your builds." After every build, installers and
// zips of older versions move from release/ to MacSSD ("Akron Code builds/release-archive"); only the
// version just built stays on the Mac (84 GB of old builds had filled the Mac's drive). Nothing is
// deleted; when MacSSD is not plugged in, nothing moves and the build still succeeds.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REL = path.join(ROOT, 'release');
const SSD = process.env.AKRON_BUILD_ARCHIVE || '/Volumes/MacSSD/Akron Code builds/release-archive';
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

export function oldBuilds(names, current) {
  return names.filter((n) => /^AkronCode-\d+\.\d+\.\d+/.test(n) && !n.startsWith(`AkronCode-${current}-`) && !n.startsWith(`AkronCode-${current}.`));
}

// Owner, 5 Dec 23:29: "why 2 akron code?" Spotlight listed the build in release/ next to the
// installed app, and it was opened by mistake on real data. The built .app now lives in
// release/<dir>.noindex (Spotlight skips folders named *.noindex); a link stays at the old path, so
// release/mac-arm64/Akron Code.app still works for scripts.
export function hideMacBuilds(rel) {
  let hidden = 0;
  for (const dir of ['mac-arm64', 'mac', 'mac-universal', 'mac-x64']) {
    const from = path.join(rel, dir);
    let names = [];
    try { names = fs.readdirSync(from).filter((n) => n.endsWith('.app')); } catch (_) { continue; }
    for (const n of names) {
      const app = path.join(from, n);
      if (fs.lstatSync(app).isSymbolicLink()) continue;
      const to = path.join(rel, `${dir}.noindex`, n);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.rmSync(to, { recursive: true, force: true });
      fs.renameSync(app, to);
      fs.symlinkSync(path.join('..', `${dir}.noindex`, n), app);
      hidden += 1;
    }
  }
  return hidden;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform === 'darwin') { try { console.log(`archive-builds: ${hideMacBuilds(REL)} build(s) kept out of Spotlight`); } catch (e) { console.log(`archive-builds: could not hide the build from Spotlight: ${e.message}`); } }
  // Spotlight's app list also comes from Launch Services, which registers every .app it sees; take the build out of it.
  if (process.platform === 'darwin') {
    const LSR = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    for (const d of fs.existsSync(REL) ? fs.readdirSync(REL).filter((n) => n.endsWith('.noindex')) : []) {
      for (const n of fs.readdirSync(path.join(REL, d)).filter((x) => x.endsWith('.app'))) {
        try { execFileSync(LSR, ['-u', path.join(REL, d, n)], { stdio: 'ignore' }); } catch (_) {}
      }
    }
  }
  if (!fs.existsSync(path.dirname(SSD)) && !fs.existsSync(SSD)) {
    const vol = SSD.split(path.sep).slice(0, 3).join(path.sep);
    if (!fs.existsSync(vol)) { console.log(`archive-builds: ${vol} is not plugged in; nothing moved`); process.exit(0); }
  }
  fs.mkdirSync(SSD, { recursive: true });
  let moved = 0;
  for (const n of oldBuilds(fs.existsSync(REL) ? fs.readdirSync(REL) : [], version)) {
    const to = path.join(SSD, n);
    if (fs.existsSync(to)) continue;
    try { fs.renameSync(path.join(REL, n), to); moved += 1; }
    catch (_) { fs.copyFileSync(path.join(REL, n), to); fs.unlinkSync(path.join(REL, n)); moved += 1; } // across volumes
  }
  console.log(`archive-builds: ${moved} older build file(s) moved to ${SSD}`);
}
