'use strict';
// Further folders of a project (the panel beside the chat): the agent works in them as it does in the project's own folder.
// They are kept per project folder in the app's own data and never in the project, so a cloned repository cannot add one,
// and only a folder that the user picked in the system's own window gets in (ipc-features.js, autobot:extraFolderAdd).
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX = 20;
const file = () => path.join(process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'), 'extra-folders.json');
const real = (p) => { try { return fs.realpathSync(path.resolve(String(p))); } catch (_) { return path.resolve(String(p)); } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const inside = (dir, base) => { const r = path.relative(base, dir); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

function readAll() {
  try { const all = JSON.parse(fs.readFileSync(file(), 'utf8')); return all && typeof all === 'object' && !Array.isArray(all) ? all : {}; } catch (_) { return {}; }
}
function writeAll(all) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

/** Every further folder of the project: [{ path, there }]. */
function list(cwd) {
  if (!String(cwd || '').trim()) return [];
  const own = readAll()[real(cwd)];
  return (Array.isArray(own) ? own : []).filter((p) => typeof p === 'string' && path.isAbsolute(p)).map((p) => ({ path: p, there: isDir(p) }));
}
/** The ones that exist now. */
const dirs = (cwd) => list(cwd).filter((f) => f.there).map((f) => f.path);

function add(cwd, dir) {
  if (!String(cwd || '').trim()) return { ok: false, error: 'Open a project folder in this chat first.' };
  const base = real(cwd); const p = real(dir);
  if (!isDir(p)) return { ok: false, error: 'That folder is not there.' };
  if (path.parse(p).root === p) return { ok: false, error: 'Pick a folder, not the whole disk.' };
  if (inside(p, base)) return { ok: false, error: 'That folder already belongs to the project.' };
  const all = readAll(); const own = Array.isArray(all[base]) ? all[base] : [];
  if (!own.includes(p)) {
    if (own.length >= MAX) return { ok: false, error: `A project can have ${MAX} further folders.` };
    writeAll({ ...all, [base]: [...own, p] });
  }
  return { ok: true, path: p, folders: list(cwd) };
}
function remove(cwd, dir) {
  const base = real(cwd); const all = readAll();
  const own = (Array.isArray(all[base]) ? all[base] : []).filter((p) => p !== String(dir));
  if (own.length) all[base] = own; else delete all[base];
  writeAll(all);
  return { ok: true, folders: list(cwd) };
}

/** One line for the AI, or nothing. */
function line(cwd) {
  const d = dirs(cwd);
  return d.length ? `Further folders of this project, to read and to change like the project folder: ${d.join(', ')}` : '';
}
/** The same for an official program that takes further folders by an option of its own. */
const args = (cwd, option = '--add-dir') => dirs(cwd).flatMap((d) => [option, d]);

module.exports = { list, dirs, add, remove, line, args, MAX };
