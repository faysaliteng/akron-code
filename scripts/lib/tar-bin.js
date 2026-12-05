'use strict';
// The tar to extract downloaded archives with. On Windows a bash step finds Git's
// GNU tar first, which reads "C:\..." as a remote host ("Cannot connect to C:
// resolve failed", 1.7.18 CI) and cannot open .zip files at all. Windows 10+
// ships bsdtar as System32\tar.exe, which reads .zip and .tar.gz with drive paths.
const fs = require('fs');
const path = require('path');

function tarBin(platform = process.platform, env = process.env, exists = fs.existsSync) {
  if (platform === 'win32') {
    const sys = path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'tar.exe');
    if (exists(sys)) return sys;
  }
  return 'tar';
}

// Rename, or copy and delete when the two paths are on different drives (EXDEV).
function moveSync(from, to) {
  try { fs.renameSync(from, to); } catch (e) {
    if (!e || e.code !== 'EXDEV') throw e;
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

module.exports = { tarBin, moveSync };
