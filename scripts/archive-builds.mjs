#!/usr/bin/env node
// Owner, 3 Dec 01:05: "always remember MacSSD to put your builds." After every build, installers and
// zips of older versions move from release/ to MacSSD ("Akron Code builds/release-archive"); only the
// version just built stays on the Mac (84 GB of old builds had filled the Mac's drive). Nothing is
// deleted; when MacSSD is not plugged in, nothing moves and the build still succeeds.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REL = path.join(ROOT, 'release');
const SSD = process.env.AKRON_BUILD_ARCHIVE || '/Volumes/MacSSD/Akron Code builds/release-archive';
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

export function oldBuilds(names, current) {
  return names.filter((n) => /^AkronCode-\d+\.\d+\.\d+/.test(n) && !n.startsWith(`AkronCode-${current}-`) && !n.startsWith(`AkronCode-${current}.`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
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
