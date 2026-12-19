'use strict';
// The python3 to use for helper processes (debugger, notebooks): Homebrew/system first, then PATH.
const fs = require('fs');

function resolvePythonBin() {
  const cands = process.platform === 'win32'
    ? ['python.exe', 'python3.exe']
    : ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3', 'python3', 'python'];
  for (const c of cands) {
    if (!c.includes('/')) return c;
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return 'python3';
}

module.exports = { resolvePythonBin };
