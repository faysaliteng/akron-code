'use strict';
/**
 * Akron Doctor check: the folders Akron Code works in (project folders and the
 * plugin repos) are reachable and writable. Catches a folder that points at an
 * unplugged drive (a symlink whose target is gone), a read-only or full volume,
 * or a file where a folder should be. Works the same on macOS, Windows, Linux.
 *
 * It cannot plug a drive back in, so a problem is reported (manual), never
 * "fixed" by deleting the owner's link. Chats keep working meanwhile: the
 * workspace module falls back to a local folder and moves it home later.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

function inspect(dir) {
  let lst;
  try { lst = fs.lstatSync(dir); } catch (_) { return { ok: true, absent: true }; } // created on first use
  let target = '';
  if (lst.isSymbolicLink()) {
    try { target = fs.readlinkSync(dir); } catch (_) {}
    if (!fs.existsSync(dir)) return { ok: false, why: 'points at ' + (target || 'a location') + ', which is not available (is its drive unplugged?)', target };
  }
  let st;
  try { st = fs.statSync(dir); } catch (e) { return { ok: false, why: 'cannot be opened (' + (e.code || 'error') + ')', target }; }
  if (!st.isDirectory()) return { ok: false, why: 'is a file, not a folder', target };
  const probe = path.join(dir, '.akron-doctor-' + process.pid);
  try { fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe); } catch (e) {
    const code = e && e.code;
    return { ok: false, why: code === 'ENOSPC' ? 'is on a full drive' : 'is not writable (' + (code || 'error') + ')', target };
  }
  return { ok: true, target };
}

function createFolderCheck({ folders } = {}) {
  const list = () => (typeof folders === 'function' ? folders() : folders) || [];
  return {
    id: 'project-folders',
    title: 'Project folders',
    os: ['darwin', 'win32', 'linux'],
    auto: true,
    async check() {
      const bad = [];
      const external = [];
      for (const f of list()) {
        if (!f || !f.dir) continue;
        const r = inspect(f.dir);
        if (!r.ok) bad.push(f.label + ' (' + f.dir + ') ' + r.why);
        else if (r.target) external.push(f.label + ' → ' + r.target);
      }
      if (bad.length) {
        return {
          ok: false,
          level: 'fail',
          manual: true,
          detail: bad.join('; ') + '. Chats keep working in a local folder until it is back; reconnect the drive, or move the folder back to this computer.',
        };
      }
      return { ok: true, detail: external.length ? 'Reachable and writable. Linked elsewhere: ' + external.join(', ') + '.' : 'Reachable and writable on this computer.' };
    },
    async fix() {
      return { ok: false, manual: true, detail: 'Reconnect the drive that holds these folders, or move them back to this computer. Akron does not delete your links.' };
    },
  };
}

function defaultFolders(home) {
  let wsRoot = path.join(os.homedir(), 'Akron Bot');
  try { wsRoot = require('./workspace').ROOT || wsRoot; } catch (_) {}
  return [
    { label: 'Project folder root', dir: wsRoot },
    { label: 'Plugin repos', dir: path.join(home, 'plugins-git') },
  ];
}

module.exports = { inspect, createFolderCheck, defaultFolders };
