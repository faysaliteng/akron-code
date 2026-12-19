'use strict';
// Item 57f: the ports the Cmd+J palette can jump to. Only a port whose process runs inside one
// of the user's project folders counts (a dev server, a preview, an API), never an agent CLI or
// another app that happens to listen (devserver.js has the same rule for "this project's server").

const path = require('path');
const devserver = require('./devserver');

/** Listener rows -> the ones that belong to a project folder, one per port, lowest port first. */
function portsForFolders(rows, folders, { selfPid = process.pid } = {}) {
  const dirs = [...new Set((Array.isArray(folders) ? folders : []).filter(Boolean).map((f) => path.resolve(String(f))))];
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const port = Number(r && r.port);
    if (!port || seen.has(port) || Number(r.pid) === selfPid) continue;
    if (devserver.NOT_A_DEV_SERVER.test(String(r.command || ''))) continue;
    const dir = dirs.find((d) => (r.cwd ? devserver.insideProject(r.cwd, d) : devserver.cmdlineInProject(r.cmdline, d)));
    if (!dir) continue;
    seen.add(port);
    out.push({ port, pid: Number(r.pid) || 0, command: String(r.command || ''), cwd: r.cwd || dir });
  }
  return out.sort((a, b) => a.port - b.port).slice(0, 40);
}

// Hunt 58 (d2): the blocking listenersByOwner() ran two `lsof` calls (netstat + PowerShell on Windows) of up to
// 2 s each with execFileSync on the main thread every time the Cmd+J palette opened, freezing the window. The
// async form (shared with devserver.detect, cached for 2 s) asks without blocking; autobot:jumpPorts awaits it.
async function listPorts(folders) {
  const rows = await devserver.listenersByOwnerAsync();
  if (!rows) return { ok: true, ports: [], note: 'Port owners cannot be read on this system.' };
  return { ok: true, ports: portsForFolders(rows, folders) };
}

module.exports = { portsForFolders, listPorts };
