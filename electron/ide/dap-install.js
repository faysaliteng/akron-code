'use strict';

// One-click install of the Node / TypeScript debug adapter (vscode-js-debug's
// standalone DAP server, MIT, published by Microsoft on GitHub Releases). Runs only
// when the user clicks Install. The download is checked against the SHA-256 digest
// GitHub publishes for the release asset before anything is extracted.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const REPO = 'microsoft/vscode-js-debug';
const UA = { 'User-Agent': 'Akron-Code', Accept: 'application/vnd.github+json' };

function adaptersHome() {
  return process.env.AKRON_DEBUG_ADAPTERS_DIR || path.join(os.homedir(), '.akron', 'debug-adapters');
}

/** Pick the standalone DAP tarball from a GitHub release (pure; tested). */
function pickJsDebugAsset(release) {
  const assets = (release && Array.isArray(release.assets)) ? release.assets : [];
  const a = assets.find((x) => /^js-debug-dap-v[\d.]+\.tar\.gz$/.test(String(x && x.name)));
  if (!a) return null;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(String(a.digest || ''));
  return { name: a.name, url: a.browser_download_url, size: Number(a.size) || 0, sha256: m ? m[1].toLowerCase() : '', version: String(release.tag_name || '').replace(/^v/, '') };
}

// One install at a time in this process: two at once raced on removing and renaming js-debug/ and the second threw.
let inFlight = null;
function installJsDebug(opts = {}) {
  if (inFlight) return inFlight;
  inFlight = installJsDebugOnce(opts).catch((e) => ({ ok: false, error: `js-debug could not be installed: ${(e && e.message) || e}` }))
    .finally(() => { inFlight = null; });
  return inFlight;
}

async function installJsDebugOnce({ fetchImpl = globalThis.fetch, onProgress, lookupTimeoutMs = 30000, downloadTimeoutMs = 300000 } = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'No network access in this build.' };
  const say = (m) => { try { onProgress && onProgress(m); } catch (_) {} };
  say('Looking up the latest js-debug release…');
  // Every request has a deadline: a stalled connection used to keep the Install button spinning forever.
  const rel = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: UA, signal: AbortSignal.timeout(lookupTimeoutMs) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const asset = pickJsDebugAsset(rel);
  if (!asset) return { ok: false, error: 'Could not find the js-debug download on GitHub. Try again later.' };
  if (!asset.sha256) return { ok: false, error: 'GitHub did not publish a checksum for this js-debug release, so Akron will not install it automatically.' };
  say(`Downloading js-debug ${asset.version}…`);
  const failed = { ok: false, error: 'The js-debug download failed. Check your connection and try again.' };
  const signal = AbortSignal.timeout(downloadTimeoutMs); // covers the body too, not only the headers
  const res = await fetchImpl(asset.url, { headers: { 'User-Agent': 'Akron-Code' }, redirect: 'follow', signal }).catch(() => null);
  if (!res || !res.ok) return failed;
  let buf;
  try { buf = Buffer.from(await res.arrayBuffer()); } catch (_) { return failed; }
  if (asset.size && buf.length !== asset.size) return { ok: false, error: 'The js-debug download was incomplete.' };
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== asset.sha256) return { ok: false, error: 'The js-debug download did not match its published checksum, so it was not installed.' };

  const home = adaptersHome();
  fs.mkdirSync(home, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(home, '.js-debug-'));
  const tarball = path.join(tmp, asset.name);
  fs.writeFileSync(tarball, buf);
  say('Extracting…');
  const extracted = await new Promise((resolve) => {
    // Windows: the tar of Git takes the "D:" of a full path for the name of another computer. The one of Windows itself,
    // and a name without a path, work whichever comes first (seen on a Windows machine, 28 Dec 2026).
    const own = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFile(process.platform === 'win32' && fs.existsSync(own) ? own : 'tar', ['-xzf', asset.name], { cwd: tmp, timeout: 120000, windowsHide: true }, (err) => resolve(!err));
  });
  try { fs.rmSync(tarball, { force: true }); } catch (_) {}
  // The archive holds js-debug/src/dapDebugServer.js.
  const inner = path.join(tmp, 'js-debug');
  if (!extracted || !fs.existsSync(path.join(inner, 'src', 'dapDebugServer.js'))) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: 'The js-debug archive could not be extracted.' };
  }
  const dest = path.join(home, 'js-debug');
  try { fs.rmSync(dest, { recursive: true, force: true }); } catch (_) {}
  try { fs.renameSync(inner, dest); } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: `js-debug could not be put in place: ${(e && e.message) || e}` };
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  say(`js-debug ${asset.version} installed.`);
  return { ok: true, version: asset.version, path: dest };
}

async function installAdapter(id, opts = {}) {
  if (id === 'js-debug') return installJsDebug(opts);
  return { ok: false, error: `Akron cannot install ${id} automatically yet. Follow the hint shown next to it.` };
}

module.exports = { installAdapter, installJsDebug, pickJsDebugAsset, adaptersHome };
