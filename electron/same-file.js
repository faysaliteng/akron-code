'use strict';
/**
 * One file, several names. Every rule about files (sandbox.js, permissions.js) knows a file by its name, but the disk may
 * give the same file under other names too. So the path that is asked, and every folder above it, is also compared by
 * device and file number with the folders a rule names: `otherNames` gives the names by which the rule knows the file.
 * Nothing is kept here between two questions; `memo` (a Map) only saves asking the disk twice within one.
 */
const fs = require('fs');
const path = require('path');

// The file is not there, or nobody can open it by this path. Any other error means: it cannot be told.
const NOT_THERE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE']);
const LONGEST = 4096; // no system but Windows opens a longer path

/** What the disk says of a path: { st, id }, or null when nothing is there. Throws when it cannot be told. */
function look(p, memo) {
  if (process.platform !== 'win32' && p.length > LONGEST) return null;
  if (memo && memo.has(p)) return memo.get(p);
  let out = null;
  try {
    const st = fs.statSync(p, { bigint: true, throwIfNoEntry: false }); // whole numbers: rounded, two files could look like one
    if (st) out = { st, id: st.ino ? `${st.dev}:${st.ino}` : '' }; // a disk without file numbers: the name alone counts
  } catch (e) { if (!NOT_THERE.has(e.code)) throw e; }
  if (memo) memo.set(p, out);
  return out;
}

function* upwards(p) {
  for (let c = p; ;) { yield c; const up = path.dirname(c); if (up === c) return; c = up; }
}

/** The named files and folders and every folder above them: file number -> names. One that cannot be looked at is left out:
 *  Akron runs as the same person, so it cannot open that one by another name either. */
function known(names, memo) {
  const out = new Map();
  const done = new Set();
  for (const n of names) {
    for (const c of upwards(n)) {
      if (done.has(c)) break;
      done.add(c);
      let l = null;
      try { l = look(c, memo); } catch (_) {}
      if (l && l.id) out.set(l.id, [...(out.get(l.id) || []), c]);
    }
  }
  return out;
}

// FAT and ExFAT give all empty files one number: two of them are the same only with the same name in the same folder.
function sameEmpty(a, b, memo) {
  const [x, y] = [spelled(a), spelled(b)];
  if (foldLetters(path.basename(x)) !== foldLetters(path.basename(y))) return false;
  const [f, g] = [look(path.dirname(x), memo), look(path.dirname(y), memo)];
  return !!f && !!g && f.id === g.id;
}

/** The names under which `byId` (see known) knows p. `from`: only p from this folder of it upwards. */
function otherNames(p, byId, memo, from = p) {
  const out = new Set();
  for (const c of upwards(from)) {
    const l = look(c, memo);
    const empty = l && l.st.isFile() && l.st.size === 0n && l.st.nlink === 1n;
    for (const n of (l && byId.get(l.id)) || []) if (n !== c && !(empty && !sameEmpty(c, n, memo))) out.add(path.join(n, p.slice(c.length)));
  }
  return [...out];
}

/** Is p, or the first folder above it that is there, opened by a path that does not say in which folder it lies? Then no
 *  rule can be held against it. */
function hidesName(p, memo) {
  if (process.platform === 'win32') return false;
  for (const c of upwards(p)) {
    const l = look(c, memo);
    if (!l) continue;
    if (!(l.st.isFile() || l.st.isDirectory()) || path.dirname(c) === c) return false;
    if (process.platform === 'darwin' && l.st.isFile() && l.st.dev === look('/dev', memo).st.dev) return true;
    for (let i = 0; i < 2; i++) try { fs.realpathSync(c); return false; } catch (_) {} // twice: it may just have been made
    return true;
  }
  return false;
}

/** The numbers of the files in these folders, at any depth, that have a second name; `skip(file)` leaves one out. */
function linkedFiles(folders, skip = () => false) {
  const out = new Set();
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
      if (NOT_THERE.has(e.code) || e.code === 'EACCES' || e.code === 'EPERM') return; // not there, a file, or closed to us
      throw e;
    }
    for (const e of entries) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile() && !skip(f)) { const l = look(f); if (l && l.st.nlink > 1n) out.add(l.id); }
    }
  };
  for (const f of folders) walk(f);
  return out;
}
/** The .git folders of the repositories around these paths. */
const gitsAround = (...paths) => [...new Set(paths.flatMap((p) => [...upwards(p)]))].map((d) => path.join(d, '.git'));
/** Is this file, which has a second name, one of `folders`, or a hook or the config of one of the repositories `gits`? */
function isLinkedTo(l, folders, gits) {
  for (const g of gits) for (const f of ['config', 'config.worktree']) { const c = look(path.join(g, f)); if (c && c.id === l.id) return true; }
  return linkedFiles([...folders, ...gits.map((g) => path.join(g, 'hooks'))]).has(l.id);
}
const hasSecondName = (l) => !!(l && l.id && l.st.isFile() && l.st.nlink > 1n);

/** The name with the letters the disk has for it (its own spelling); p when it cannot be had. */
function spelled(p) {
  for (const c of upwards(p)) {
    if (c.length > LONGEST) continue;
    try { return path.join(fs.realpathSync.native(c), p.slice(c.length)); } catch (_) {}
  }
  return p;
}

// Letters that the Mac's disk takes for the same in the name of a file (compared with a real disk, letter by letter: its
// rule is the full case folding of Unicode). For names that are not there yet; one that exists is known by its number.
function foldLetters(s) {
  return String(s).split('\u0131').map((x) => x.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC')).join('\u0131');
}

module.exports = { look, known, otherNames, upwards, hidesName, linkedFiles, gitsAround, isLinkedTo, hasSecondName, spelled, foldLetters };
