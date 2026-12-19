'use strict';
// Start-up helpers kept out of main.js: the single-instance decision, the interruption-safe
// user-data migration, and the deep-link queue (re-hunt 11).
const fs = require('fs');
const path = require('path');

const MARKER = '.migrated';

// A losing second process must do nothing at all (no window, protocol, scheduler, migrations).
function shouldRunStartup({ gotLock, coldBootCheck }) {
  return Boolean(gotLock) || coldBootCheck === '1';
}

// Copy `src` into `dest` file by file: never overwrite an existing file, write each file to a
// temp name and rename it in, so an interrupted copy leaves only whole files. A file that fails is
// skipped (its temp removed) and counted, so one unreadable file never makes the copy repeat forever.
function copyMissing(src, dest, skip, errors = [], roots = { src, dest }) {
  const rootSrc = roots.src, rootDest = roots.dest;
  let st;
  try { st = fs.lstatSync(src); } catch (e) { errors.push(src); return errors; }
  if (st.isDirectory()) {
    try { fs.mkdirSync(dest, { recursive: true }); } catch (e) { errors.push(dest); return errors; }
    let names = [];
    try { names = fs.readdirSync(src); } catch (e) { errors.push(src); return errors; }
    for (const name of names) {
      if (skip && skip(name)) continue;
      copyMissing(path.join(src, name), path.join(dest, name), skip, errors, roots);
    }
  } else if (st.isSymbolicLink()) {
    if (!fs.existsSync(dest)) {
      try {
        // A link into the old profile is re-pointed at the same place in the new one (the old one goes stale).
        let target = fs.readlinkSync(src);
        const absTarget = path.resolve(path.dirname(src), target);
        if (rootSrc && (absTarget === rootSrc || absTarget.startsWith(rootSrc + path.sep))) target = path.join(rootDest, path.relative(rootSrc, absTarget));
        fs.symlinkSync(target, dest);
      } catch (_) {}
    }
  } else if (st.isFile() && !fs.existsSync(dest)) {
    const tmp = dest + '.akron-tmp';
    try { fs.copyFileSync(src, tmp); fs.renameSync(tmp, dest); } catch (e) { errors.push(src); try { fs.unlinkSync(tmp); } catch (_) {} }
  }
  return errors;
}

// Caches and lock files are rebuilt by Chromium; copying them only slows the first start.
const SKIP_NAMES = /^(Singleton.*|Cache|Code Cache|GPUCache|DawnCache|DawnGraphiteCache|DawnWebGPUCache|ShaderCache|GrShaderCache|GraphiteDawnCache|Crashpad|blob_storage|.*\.akron-tmp)$/;
const IN_PROGRESS = '.migrating';

// base = appData. Moves Helio Bot -> Akron Bot, then copies "Akron Bot" into "Akron Code" once.
// Round 12: an install that already has its own data (and no unfinished copy) is only marked done:
// filling it from the old folder would bring back files the user deleted or signed out of.
// A copy started (IN_PROGRESS written first) but not finished is resumed; the done marker is written
// even when some files failed, so the copy never repeats on every start.
function migrateUserData(base) {
  const codeDir = path.join(base, 'Akron Code');
  const akronDir = path.join(base, 'Akron Bot');
  const helioDir = path.join(base, 'Helio Bot');
  if (!fs.existsSync(akronDir) && fs.existsSync(helioDir)) fs.renameSync(helioDir, akronDir);
  if (!fs.existsSync(akronDir)) return 'no-source';
  const done = path.join(codeDir, MARKER);
  const started = path.join(codeDir, IN_PROGRESS);
  if (fs.existsSync(done)) return 'done';
  const hasOwnData = fs.existsSync(path.join(codeDir, 'Local Storage')) || fs.existsSync(path.join(codeDir, 'IndexedDB'));
  fs.mkdirSync(codeDir, { recursive: true });
  if (hasOwnData && !fs.existsSync(started)) { fs.writeFileSync(done, String(Date.now())); return 'existing'; }
  fs.writeFileSync(started, String(Date.now()));
  const errors = copyMissing(akronDir, codeDir, (n) => SKIP_NAMES.test(n));
  fs.writeFileSync(done, String(Date.now()));
  try { fs.unlinkSync(started); } catch (_) {}
  return errors.length ? 'copied-with-errors' : 'copied';
}

// Pending deep link: keeps the first parked link (a later boot argv never overwrites an open-url
// one) and hands it out only once the renderer is ready.
function createDeepLinkQueue() {
  let pending = '';
  let ready = false;
  return {
    park(url) { if (url && !pending) pending = url; },
    replace(url) { pending = url || ''; }, // a newer link while still booting
    markReady() { ready = true; },
    isReady() { return ready; },
    reset() { ready = false; },
    has() { return Boolean(pending); },
    take() { const u = pending; pending = ''; return u; },
  };
}

module.exports = { shouldRunStartup, migrateUserData, copyMissing, createDeepLinkQueue, MARKER };
