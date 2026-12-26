'use strict';
/**
 * Settings › Runtimes & Updates: what the fetched parts (parts.js) take on this computer, "Get everything now" for
 * somebody who will be without internet, and taking them off again.
 *
 * Taking off: a part that a running program uses stays. Packages the person added to the fetched Python or Node are kept
 * and are there again with the next fetch, which then comes only when a job needs it. Where the part lay, its commands
 * lead to the stand-ins: an open terminal, or a project's Python environment, still finds them.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const cp = require('child_process');
const parts = require('./parts');
const own = require('./own-packages');

const WIN = process.platform === 'win32';
const at = (...p) => path.join(parts.root(), ...p);
const names = async (dir) => { try { return await fsp.readdir(dir); } catch (_) { return []; } };

async function bytesOf(dir) {
  let sum = 0;
  let all = [];
  try { all = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return 0; }
  for (const e of all) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) sum += await bytesOf(f); else if (e.isFile()) sum += (await fsp.stat(f).catch(() => ({ size: 0 }))).size;
  }
  return sum;
}

/** The parts neither the computer nor the app has. A server or the speech engine inside the app (a build with everything) is one it has. */
function lacking() {
  const inside = require('./ide/lsp-registry').bundledLspBinDir();
  const { engineDir } = require('./voice/engine');
  const has = (id) => (id === 'speech' ? engineDir({ packaged: true }) || engineDir() : parts.KINDS[id].servers && inside);
  return Object.keys(parts.KINDS).filter((id) => parts.missing(id) && !has(id));
}

const called = (id) => ({ id, name: parts.nameOf(id), lang: parts.KINDS[id].lang || '' });

let getting = null;
/** { here, missing: [names], toFetch, taken, getting }: bytes; `here` counts the fetched ones. */
async function status() {
  const missing = lacking();
  const here = Object.keys(parts.KINDS).filter((id) => parts.dirOf(id));
  return { ok: true, here: here.length, missing: missing.length, toFetch: missing.reduce((n, id) => n + parts.entry(id).size, 0), taken: await bytesOf(parts.root()), getting: Boolean(getting) };
}

/** One after the other. What stops one of them for good (no connection, turned off, a full disk) stops all; the rest goes on. */
function getAll() {
  if (!getting) {
    getting = (async () => {
      let error = '';
      for (const id of lacking()) {
        const r = await parts.need(id);
        if (r.ok) continue;
        error = error || r.error;
        if (['offline', 'off', 'ENOSPC'].includes(r.code)) break;
      }
      return { ok: !error, error };
    })().finally(() => { getting = null; });
  }
  return getting;
}

const said = (file, args) => new Promise((ok) => { cp.execFile(file, args, { maxBuffer: 64e6, timeout: 20000 }, (_, out) => ok(String(out || ''))); });
/** The parts a running program was started from or works with. On Windows the folder of such a part cannot be moved, which says it too. */
async function inUse() {
  if (WIN) return new Set();
  const real = fs.realpathSync(parts.root());
  const mac = process.platform === 'darwin';
  const [args, files] = await Promise.all([said('/bin/ps', ['-axww', '-o', 'args=']), mac ? said('/usr/sbin/lsof', ['-w', '-n', '-P', '-a', '-u', String(process.getuid()), '-d', 'txt', '-Fn']) : '']);
  const lines = `${args}\n${files}`.split('\n');
  for (const pid of mac ? [] : (await names('/proc')).filter((n) => /^\d+$/.test(n))) lines.push(await fsp.readlink(`/proc/${pid}/exe`).catch(() => ''));
  if (!args || (mac && !files)) throw new Error('Akron Code could not see which programs are running, so it removed nothing.');
  return new Set(Object.keys(parts.KINDS).filter((id) => [parts.root(), real].some((r) => { const p = path.join(r, id) + path.sep; return lines.some((l) => l.includes(p)); })));
}

/** <id>/current leads to a folder with the part's commands as links to its stand-ins, by every name they had. */
function leaveStandIns(id, was) {
  const { commands } = parts.KINDS[id];
  if (WIN || !commands) return;
  parts.standInDir(id);
  const left = at(id, '.gone');
  const link = (rel, c) => { const f = path.join(left, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.symlinkSync(at('bin', id, c), f); };
  const real = (f) => { try { return fs.realpathSync(f); } catch (_) { return ''; } };
  const seen = new Set();
  for (const [c, [rel]] of Object.entries(commands)) {
    const program = real(path.join(was, rel));
    const dir = path.dirname(rel);
    for (const n of [c, ...(fs.existsSync(path.join(was, dir)) ? fs.readdirSync(path.join(was, dir)) : [])]) {
      if (seen.has(n) || (n !== c && real(path.join(was, dir, n)) !== program)) continue;
      seen.add(n);
      link(path.join(dir, n), c);
    }
  }
  fs.symlinkSync('.gone', at(id, 'current'));
}

/** What the person added to this Python or Node goes to added/<id>, where parts.js takes it from at the next fetch. */
async function setAside(id) {
  const dir = parts.dirOf(id);
  const shipped = await own.noted(dir);
  if (!shipped) throw new Error('what came with it is not known');
  const fresh = at('added', `.new-${process.pid}-${id}`);
  await fsp.rm(fresh, { recursive: true, force: true });
  await own.carry(at('added', id), fresh, id, new Set(), at(id, 'current'));
  const added = await own.carry(dir, fresh, id, shipped, at(id, 'current'));
  if (!added.length) { await fsp.rm(fresh, { recursive: true, force: true }); return; }
  await fsp.writeFile(path.join(fresh, '.later'), '');
  await fsp.rm(at('added', id), { recursive: true, force: true });
  await fsp.rename(fresh, at('added', id));
}

/** Takes the fetched parts off this computer: { ok, freed, left: [those in use], stuck: [those that could not be removed] }, each { id, name, lang }. */
async function empty() {
  if (getting) return { ok: false, error: 'Akron Code is still fetching.' };
  const before = await bytesOf(parts.root());
  let used = null;
  try { used = await inUse(); } catch (e) { return { ok: false, error: e.message }; }
  const left = [];
  const stuck = [];
  const gone = [];
  parts.listen();
  for (const id of Object.keys(parts.KINDS)) {
    if (!(await names(at(id))).some((n) => n !== '.gone' && n !== 'current')) continue;
    if (used.has(id) || parts.busy(id)) { left.push(id); continue; }
    try {
      const dir = parts.dirOf(id);
      if (dir && own.IDS.includes(id) && !WIN) await setAside(id);
      const away = at('.downloads', `gone-${process.pid}-${id}`);
      await fsp.mkdir(at('.downloads'), { recursive: true });
      const was = dir ? fs.realpathSync(dir) : '';
      // From here to the event nothing else of this app runs, so nobody meets a half state.
      fs.renameSync(at(id), away);
      fs.rmSync(at('ready', id), { force: true });
      if (was) { fs.mkdirSync(at(id)); leaveStandIns(id, path.join(away, path.relative(fs.realpathSync(parts.root()), was).split(path.sep).slice(1).join(path.sep))); }
      parts.events.emit('part', { type: 'part', id, state: 'gone' });
      gone.push(away);
    } catch (e) { console.error(`${id} was not taken off:`, String(e && e.message).slice(0, 200)); stuck.push(id); }
  }
  for (const n of await names(at('.downloads'))) if (/\.part$/.test(n) && !fs.existsSync(at('.downloads', n.replace(/part$/, 'lock')))) gone.push(at('.downloads', n));
  for (const f of gone) await fsp.rm(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  return { ok: true, freed: Math.max(0, before - await bytesOf(parts.root())), left: left.map(called), stuck: stuck.map(called) };
}

module.exports = { status, getAll, empty, _inUse: inUse };
