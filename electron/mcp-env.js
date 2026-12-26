'use strict';
// The environment an MCP stdio server starts with: a small allowlist of the app's own variables
// plus whatever the server's own config sets. The app's API keys and tokens are not passed on.
const EXACT = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 
  // Hunt 61: names, not secrets, that programs expect. Without a display a browser server cannot open its window on
  // Linux; the Windows ones are in the MCP SDK's own default list.
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'USERNAME', 'SYSTEMDRIVE', 'HOMEDRIVE', 'HOMEPATH', 'PROCESSOR_ARCHITECTURE', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY']);

function minimalEnv(src = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(src || {})) {
    const u = k.toUpperCase();
    if (v == null) continue;
    if (EXACT.has(u) || u.startsWith('LC_') || u.startsWith('XDG_')) out[k] = v;
  }
  return out;
}

module.exports = { minimalEnv };
