'use strict';
/**
 * Akron Code auto-updater (releases served by akroncode.dev, GitHub-compatible).
 *
 * Resilient multi-strategy updater across macOS, Windows, and Linux:
 *   1. Primary: release JSON API (`https://akroncode.dev/api/releases/latest`).
 *   2. Zero-Rate-Limit Fallback: When GitHub API returns 403/429 or fails, resolves
 *      the latest tag via `https://akroncode.dev/releases/latest`
 *      redirect + `latest-mac.yml` / `latest.yml` / `latest-linux.yml` + `SHA256SUMS.txt`.
 *   3. Verifies SHA-256 checksums before staging or launching installers:
 *      - macOS: extracts `.zip` and swaps writable `/Applications/Akron Code.app` atomically
 *        (relaunching cleanly after app quit) or mounts `.dmg` via `open`.
 *      - Windows: launches NSIS setup `.exe` and schedules app quit to release file locks.
 *      - Linux: performs atomic `.bak`/`.new` `.AppImage` replacement or extracts `.tar.gz`.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const updateDelta = require('./update-delta');

// Updates come from akroncode.dev (the source repositories are private). The server speaks
// GitHub's release JSON and URL scheme (website/app/routes/releases.js), so both the API path
// and the web fallback below work against it unchanged.
// A Microsoft Store copy (Electron's process.windowsStore; a Mac App Store copy would be process.mas) gets its
// updates from the Store: the in-app updater neither checks, downloads nor installs anything there (19 Dec 2026,
// the Store build in scripts/release/store.js). Every entry point below returns storeManaged instead.
/**
 * A Mac whose keychain holds the builder's own signing key (scripts/harden-fuses.js uses the same name) signs the new
 * app with it before it is put in place, so that macOS takes it for the same app and keeps its permissions. The
 * releases so far are signed ad hoc, and on every other Mac these lines do nothing. A release with Apple's signature is
 * never signed over: macOS knows it by its team already, and its notarization would be lost. The signing happens on a copy
 * in the private temp folder ($1): a key that cannot be used (a locked keychain, a question nobody answers within a
 * minute) or a signature that does not verify leaves $APP_SRC the app as it was downloaded.
 */
const LOCAL_SIGN_IDENTITY = 'Akron Code Local Signing';
const LOCAL_SIGN_LINES = [
  `if security find-identity -p codesigning 2>/dev/null | grep -qF '"${LOCAL_SIGN_IDENTITY}"' && ! codesign -dvv "$APP_SRC" 2>&1 | grep -q '^Authority=Developer ID Application: '; then`,
  '  OWN="$1/own/Akron Code.app"; ENT="$1/own/entitlements.plist"; mkdir -p "$1/own"',
  '  if cp -Rc "$APP_SRC" "$OWN" 2>/dev/null && codesign -d --entitlements "$ENT" --xml "$OWN" 2>/dev/null && [ -s "$ENT" ]; then',
  `    codesign --force --sign '${LOCAL_SIGN_IDENTITY}' --entitlements "$ENT" "$OWN" >/dev/null 2>&1 &`,
  '    SIGNER=$!; n=0; while kill -0 "$SIGNER" 2>/dev/null && [ "$n" -lt 300 ]; do sleep 0.2; n=$((n+1)); done',
  '    kill "$SIGNER" 2>/dev/null || true',
  '    if wait "$SIGNER" 2>/dev/null && codesign --verify --strict "$OWN" 2>/dev/null; then APP_SRC="$OWN"; fi',
  '  fi',
  'fi',
];

// A test build of the Rust version (docs/RUST-PORT.md) is treated the same way: it has another name and identifier than
// the released app, which every release would put in its place. src-tauri/sidecar/boot.js sets both marks.
const isTestBuild = (proc = process) => proc.akronTauri === true && proc.akronRelease !== true;
function isStoreInstall(proc = process) { return Boolean(proc && (proc.windowsStore || proc.mas || isTestBuild(proc))); }
const STORE_MANAGED_MESSAGE = 'This copy of Akron Code came from the Microsoft Store; updates arrive through the Store.';
const TEST_BUILD_MESSAGE = 'This is a test build of Akron Code; it does not update itself. Install a newer one by hand.';
const managedMessage = () => (isTestBuild() ? TEST_BUILD_MESSAGE : STORE_MANAGED_MESSAGE);
const storeManagedCheck = (currentVersion) => ({ ok: true, updateAvailable: false, storeManaged: true, currentVersion, latestVersion: currentVersion, message: managedMessage() });
const storeManagedRefusal = () => ({ ok: false, storeManaged: true, error: managedMessage() });

const UPDATE_HOST = 'https://akroncode.dev';
const DEFAULT_FEED_URL = `${UPDATE_HOST}/api/releases/latest`;
const DEFAULT_WEB_BASE = UPDATE_HOST;

function parseSemver(v) {
  const clean = String(v || '').trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((n) => parseInt(n, 10));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function repoWebBaseFromFeed(feedUrl = DEFAULT_FEED_URL) {
  const f = String(feedUrl || '');
  const m = /^https?:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)/i.exec(f);
  if (m) return `https://github.com/${m[1]}`;
  // Self-hosted feed: https://host/api/releases/latest → https://host
  const h = /^(https?:\/\/[^/]+)\/api\/releases(?:\/|$)/i.exec(f);
  return h ? h[1] : DEFAULT_WEB_BASE;
}

function ymlFilenameForPlatform(platform = process.platform) {
  if (platform === 'darwin') return 'latest-mac.yml';
  if (platform === 'win32') return 'latest.yml';
  return 'latest-linux.yml';
}

function parseLatestYml(text) {
  const src = String(text || '');
  const verMatch = /^version:\s*['"]?([^\s'"]+)/m.exec(src);
  const pathMatch = /^path:\s*['"]?([^\r\n'"]+)/m.exec(src);
  const shaMatch = /^sha512:\s*['"]?([^\r\n'"]+)/m.exec(src);
  const macMatch = /^minimumMacOS:\s*['"]?(\d+(?:\.\d+)*)/m.exec(src);
  const dateMatch = /^releaseDate:\s*['"]?([^\r\n'"]+)/m.exec(src);
  const urls = [];
  for (const m of src.matchAll(/-\s*url:\s*['"]?([^\r\n'"]+)/g)) {
    urls.push(m[1].trim());
  }
  return {
    version: verMatch ? verMatch[1].replace(/^v/i, '') : '',
    path: pathMatch ? pathMatch[1].trim() : '',
    sha512: shaMatch ? shaMatch[1].trim() : '',
    releaseDate: dateMatch ? dateMatch[1].trim() : '',
    minimumMacOS: macMatch ? macMatch[1] : '',
    urls,
  };
}

function archMatchesAssetName(nameLower, platform, arch) {
  if (platform === 'darwin' && nameLower.includes('universal')) return true; // one build for both Mac processors
  if (platform === 'linux') {
    if (arch === 'arm64') return nameLower.includes('arm64') || nameLower.includes('aarch64');
    return nameLower.includes('x86_64') || nameLower.includes('x64') || nameLower.includes('amd64');
  }
  if (arch === 'x64') {
    return nameLower.includes('x64') || (!nameLower.includes('arm64') && nameLower.includes('x86_64'));
  }
  return nameLower.includes(String(arch || '').toLowerCase());
}

// Linux install kind: 'appimage' (APPIMAGE set), 'deb' or 'rpm' (system package manager present), else 'other'.
// The .deb and .rpm install the app under /opt/<product>/, those of the Rust version under /usr/bin and /usr/lib. A tar.gz
// unpacked anywhere else (a home folder) on a Debian or Fedora system is not a package install: offering it a .deb told the
// user to `sudo apt install` a second copy instead of updating the one they run. With `execPath` given, only these count.
function detectLinuxInstallKind(env = process.env, exists = fs.existsSync, execPath) {
  if (env && env.APPIMAGE) return 'appimage';
  if (typeof execPath === 'string' && execPath && !/^\/(opt|usr\/(bin|lib))\//.test(execPath)) return 'other';
  try {
    if (exists('/usr/bin/dpkg') || exists('/bin/dpkg')) return 'deb';
    if (exists('/usr/bin/rpm') || exists('/bin/rpm')) return 'rpm';
  } catch (_) { /* unknown */ }
  return 'other';
}

// A Windows portable copy (electron-builder's portable launcher sets PORTABLE_EXECUTABLE_FILE), on this machine.
const isLiveWinPortable = (platform, env = process.env) => platform === 'win32' && process.platform === 'win32' && Boolean(env && env.PORTABLE_EXECUTABLE_FILE);

// Any processor named in a file name. A name with none of these says nothing about the processor.
const ARCH_TOKEN = /(arm64|aarch64|x64|x86_64|amd64|ia32|i386|armv7l|universal)/;
const NO_BUILD_FOR_CPU = "There is no build of this version for your computer's processor yet. Akron Code will offer it when one is published.";

function selectAssetForPlatform(assets = [], platform = process.platform, arch = process.arch, opts = {}) {
  const list = Array.isArray(assets) ? assets : [];
  const all = list.map((a) => ({ raw: a, name: String((a && a.name) || '').toLowerCase() }));
  // Hunt 45: a file built for another processor is never picked (an Intel Mac was offered the arm64 .dmg, which
  // does not run there). Files that name this processor (or "universal" on macOS), or none at all, stay.
  const names = all.filter((x) => !ARCH_TOKEN.test(x.name) || archMatchesAssetName(x.name, platform, arch));
  const findBy = (pred) => (names.find(pred) || {}).raw || null;

  let installer = null;
  if (platform === 'darwin') {
    const preferZip = opts.preferZip !== undefined ? !!opts.preferZip : false;
    if (preferZip) {
      installer = findBy((x) => x.name.endsWith('.zip') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.zip'))
        || findBy((x) => x.name.endsWith('.dmg') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.dmg'));
    } else {
      installer = findBy((x) => x.name.endsWith('.dmg') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.dmg'))
        || findBy((x) => x.name.endsWith('.zip') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.zip'));
    }
  } else if (platform === 'win32') {
    // Hunt 60: a portable copy gets the portable build (the setup installed a second copy under AppData while the
    // portable .exe the user starts stayed old and kept offering the same update).
    installer = (opts.winPortable
      ? (findBy((x) => x.name.endsWith('.exe') && x.name.includes('portable') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.exe') && x.name.includes('portable')))
      : null)
      || findBy((x) => x.name.endsWith('.exe') && x.name.includes('setup') && archMatchesAssetName(x.name, platform, arch))
      || findBy((x) => x.name.endsWith('.exe') && archMatchesAssetName(x.name, platform, arch) && !x.name.includes('portable'))
      || findBy((x) => x.name.endsWith('.exe') && x.name.includes('setup'))
      || findBy((x) => x.name.endsWith('.exe'));
  } else {
    const hasAppImage = Boolean(opts.appImagePath || process.env.APPIMAGE);
    const pkgExt = !hasAppImage && (opts.linuxPackage === 'deb' || opts.linuxPackage === 'rpm') ? '.' + opts.linuxPackage : '';
    installer = (pkgExt
      ? (findBy((x) => x.name.endsWith(pkgExt) && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith(pkgExt)))
      : null)
      || (hasAppImage
      ? (findBy((x) => x.name.endsWith('.appimage') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.appimage')))
      : null)
      // Neither an AppImage nor a /opt package: the app was unpacked from the tar.gz, so the update is the tar.gz
      // (an AppImage download could only be reported with a package-manager hint that does not apply to it).
      || (!hasAppImage && opts.linuxPackage === 'other'
      ? (findBy((x) => x.name.endsWith('.tar.gz') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.tar.gz')))
      : null)
      || findBy((x) => x.name.endsWith('.appimage') && archMatchesAssetName(x.name, platform, arch))
      || findBy((x) => x.name.endsWith('.tar.gz') && archMatchesAssetName(x.name, platform, arch))
      || findBy((x) => x.name.endsWith('.appimage'))
      || findBy((x) => x.name.endsWith('.tar.gz'));
  }
  // Hunt 53: the exact SHA256SUMS.txt first; never its signature (SHA256SUMS.txt.sig also contains "sha256", and a
  // feed that listed the .sig first handed the updater the signature as the checksum list).
  const sumsAsset = findBy((x) => x.name === 'sha256sums.txt')
    || findBy((x) => x.name.includes('sha256') && !x.name.endsWith('.sig'));

  // Hunt 46: an arm64 Windows PC runs x64 programs (built-in emulation) and an arm64 Mac runs them under Rosetta, so
  // with no arm64 or universal build the x64 one is the last choice. Never the reverse: an x64 machine cannot run arm64.
  if (!installer && arch === 'arm64' && (platform === 'win32' || platform === 'darwin') && !opts.noEmulatedFallback) {
    const x = selectAssetForPlatform(list, platform, 'x64', { ...opts, noEmulatedFallback: true });
    if (x.installer) return { installer: x.installer, sumsAsset: sumsAsset || x.sumsAsset, archMismatch: false, emulated: true };
  }
  // Installers for this system exist, only for another processor: the caller says so instead of offering nothing.
  const ext = platform === 'darwin' ? /\.(dmg|zip)$/ : platform === 'win32' ? /\.exe$/ : /\.(appimage|tar\.gz|deb|rpm)$/;
  const archMismatch = !installer && all.some((x) => ext.test(x.name));
  return { installer, sumsAsset, archMismatch };
}

function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m) {
      const hash = m[1].toLowerCase();
      const base = path.basename(m[2].trim());
      map.set(base, hash);
      map.set(m[2].trim(), hash);
    }
  }
  return map;
}

function buildFallbackReleaseAssets(version, webBase) {
  const v = String(version || '').replace(/^v/i, '');
  if (!v) return [];
  const dlBase = `${webBase}/releases/download/v${v}`;
  const fileNames = [
    `AkronCode-${v}-arm64.dmg`,
    `AkronCode-${v}-arm64.zip`,
    `AkronCode-${v}-x64.dmg`,
    `AkronCode-${v}-x64.zip`,
    `AkronCode-${v}-win-setup-x64.exe`,
    `AkronCode-${v}-win-setup-arm64.exe`,
    `AkronCode-${v}-win-portable-x64.exe`,
    `AkronCode-${v}-linux-x86_64.AppImage`,
    `AkronCode-${v}-linux-x64.tar.gz`,
    `AkronCode-${v}-linux-x86_64.tar.gz`,
    `AkronCode-${v}-linux-arm64.AppImage`,
    `AkronCode-${v}-linux-arm64.tar.gz`,
    `AkronCode-${v}-linux-amd64.deb`,
    `AkronCode-${v}-linux-arm64.deb`,
    `AkronCode-${v}-linux-x86_64.rpm`,
    `AkronCode-${v}-linux-aarch64.rpm`,
    'SHA256SUMS.txt',
  ];
  return fileNames.map((name) => ({
    name,
    size: 0,
    browser_download_url: `${dlBase}/${name}`,
  }));
}

async function checkViaWebFallback({
  currentVersion,
  platform,
  arch,
  channel,
  feedUrl,
  preferZip,
  headers = {},
  fetchImpl = global.fetch,
}) {
  const webBase = repoWebBaseFromFeed(feedUrl);
  const uaHdrs = { 'User-Agent': 'Akron-Code-Updater/1.5', ...headers };
  const rawFetch = fetchImpl;
  fetchImpl = makeSafeFetch(rawFetch, [webBase, UPDATE_HOST]);
  // akroncode.dev keeps the newest stable and the newest test release side by side; its "latest" links
  // answer with the test release only when asked for the pre-release channel (GitHub ignores the query).
  const chq = String(channel || '').toLowerCase() === 'prerelease' ? '?channel=prerelease' : '';

  // 1. Resolve latest tag via HTML redirect (exempt from 60 req/hr REST API limit)
  let latestTag = '';
  try {
    const r = await fetchImpl(`${webBase}/releases/latest${chq}`, {
      method: 'HEAD',
      redirect: 'follow',
      headers: uaHdrs,
      signal: AbortSignal.timeout(10000),
    });
    // Hunt 53: akroncode.dev answers /releases/latest → /releases/tag/vX → /changelog#vX, and the safe fetch
    // follows every hop, so the final URL never holds /releases/tag/. The tag is read from any hop of the
    // chain, or from the changelog anchor the chain ends on.
    const seen = [...((r && r.redirects) || []), String((r && r.url) || '')].map(String);
    for (const u of seen) {
      const m = /\/releases\/tag\/(v?[\d.]+(?:-[\w.]+)?)/i.exec(u) || /\/changelog#(v?[\d.]+(?:-[\w.]+)?)$/i.exec(u);
      if (m && isStrictSemver(m[1].replace(/^v/i, ''))) { latestTag = m[1]; break; }
    }
  } catch (_) {}

  // 2. Fetch latest-*.yml from `/releases/latest/download/`
  let ymlMeta = null;
  const ymlName = ymlFilenameForPlatform(platform);
  try {
    const yr = await fetchImpl(`${webBase}/releases/latest/download/${ymlName}${chq}`, {
      redirect: 'follow',
      headers: uaHdrs,
      signal: AbortSignal.timeout(10000),
    });
    if (yr.ok) ymlMeta = parseLatestYml(await yr.text());
  } catch (_) {}

  // The version goes into download URLs: only a strict semver from the yml or the tag is used, never a free-form string.
  const ymlVersion = ymlMeta ? String(ymlMeta.version || '').replace(/^v/i, '') : '';
  const latestVersion = isStrictSemver(ymlVersion) ? ymlVersion : String(latestTag || '').replace(/^v/i, '');
  if (!isStrictSemver(latestVersion)) return null;

  const syntheticAssets = buildFallbackReleaseAssets(latestVersion, webBase);
  if (ymlMeta) {
    const candidates = [ymlMeta.path, ...(ymlMeta.urls || [])].filter(Boolean);
    for (const cName of candidates) {
      const base = path.basename(cName);
      if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(base)) continue; // a name from the yml also goes into a URL
      if (!syntheticAssets.some((a) => a.name === base)) {
        syntheticAssets.unshift({
          name: base,
          size: 0,
          browser_download_url: `${webBase}/releases/download/v${latestVersion}/${base}`,
        });
      }
    }
  }

  const wantZip = typeof preferZip === 'boolean'
    ? preferZip
    : (platform === 'darwin' && canWriteMacAppTarget(runningMacBundle(platform)));
  let { installer, sumsAsset, archMismatch } = selectAssetForPlatform(
    syntheticAssets,
    platform,
    arch,
    { preferZip: wantZip, winPortable: isLiveWinPortable(platform), linuxPackage: platform === 'linux' && platform === process.platform ? detectLinuxInstallKind(process.env, fs.existsSync, process.execPath) : '' }
  );
  // Prefer existing asset by checking HEAD on the candidate URL
  if (installer) {
    try {
      const head = await fetchImpl(installer.browser_download_url, { method: 'HEAD', redirect: 'follow', headers: uaHdrs, signal: AbortSignal.timeout(8000) });
      if (!head.ok && platform === 'darwin') {
        const altExt = installer.name.endsWith('.zip') ? '.dmg' : '.zip';
        const alt = syntheticAssets.find((a) => a.name.endsWith(altExt) && archMatchesAssetName(a.name.toLowerCase(), platform, arch));
        if (alt) installer = alt;
      }
    } catch (_) {}
  }

  const updateAvailable = isNewerVersion(latestVersion, currentVersion)
    && (String(channel || '').toLowerCase() === 'prerelease' || !isPrereleaseVersion(latestVersion));
  return {
    ok: true,
    via: 'github-web-fallback',
    currentVersion,
    latestVersion,
    channel: String(channel || 'stable').toLowerCase() === 'prerelease' ? 'prerelease' : 'stable',
    prerelease: false,
    updateAvailable,
    releaseNotes: ymlMeta && ymlMeta.releaseDate ? `Published ${ymlMeta.releaseDate}` : '',
    htmlUrl: `${webBase}/releases/tag/v${latestVersion}`,
    publishedAt: (ymlMeta && ymlMeta.releaseDate) || '',
    ...(ymlMeta ? { minimumMacOS: ymlMeta.minimumMacOS } : {}),
    asset: installer ? {
      name: installer.name,
      size: installer.size || 0,
      downloadUrl: installer.browser_download_url,
    } : null,
    ...(!installer && archMismatch ? { noBuildForCpu: true, message: NO_BUILD_FOR_CPU } : {}),
    sumsUrl: sumsAsset ? sumsAsset.browser_download_url : `${webBase}/releases/download/v${latestVersion}/SHA256SUMS.txt`,
  };
}

/** This Mac's macOS ("13.3"); empty elsewhere and when it cannot be asked. */
function macVersion() {
  if (process.platform !== 'darwin') return '';
  try { if (typeof process.getSystemVersion === 'function') return String(process.getSystemVersion() || ''); } catch (_) { /* ask below */ }
  try { return require('child_process').execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 }).trim(); } catch (_) { return ''; }
}

/**
 * Nothing is offered that this Mac cannot run. The release says the oldest macOS in its latest-mac.yml. A list that
 * cannot be read, or without that line, holds nobody up: the new version itself still says it (src-tauri/src/older.rs).
 */
async function onlyWhatRuns(found, { platform, feedUrl, headers, fetchImpl, macOS }) {
  if (platform !== 'darwin' || !found || !found.updateAvailable) return found;
  const has = macOS === undefined ? macVersion() : macOS; if (!/^\d/.test(has)) return found;
  let needs = found.minimumMacOS;
  if (needs === undefined) {
    try {
      const r = await fetchImpl(`${repoWebBaseFromFeed(feedUrl)}/releases/download/v${found.latestVersion}/latest-mac.yml`, { redirect: 'follow', headers: { 'User-Agent': 'Akron-Code-Updater/1.5', ...headers }, signal: AbortSignal.timeout(10000) });
      if (r.ok) needs = parseLatestYml(await r.text()).minimumMacOS;
    } catch (_) { /* as without the line */ }
  }
  if (!needs || compareSemver(has, needs) >= 0) return found;
  return { ...found, updateAvailable: false, asset: null, needsMacOS: needs, message: `Akron Code ${found.latestVersion} needs macOS ${needs} or later. This Mac has macOS ${has}, so this version stays.` };
}

async function checkForUpdates(o = {}) {
  const { platform = process.platform, feedUrl = DEFAULT_FEED_URL, headers = {}, fetchImpl = global.fetch, macOS } = o;
  return onlyWhatRuns(await findUpdate(o), { platform, feedUrl, headers, fetchImpl, macOS });
}

async function findUpdate({
  currentVersion = '1.0.0',
  platform = process.platform,
  arch = process.arch,
  channel = 'stable',
  feedUrl = DEFAULT_FEED_URL,
  preferZip,
  headers = {},
  fetchImpl = global.fetch,
  storeInstall = isStoreInstall(),
} = {}) {
  if (storeInstall) return storeManagedCheck(currentVersion);
  try {
    const usePrerelease = String(channel || 'stable').toLowerCase() === 'prerelease';
    const targetUrl = usePrerelease
      ? feedUrl.replace(/\/releases\/latest\b/i, '/releases')
      : feedUrl;
    let res = null;
    try {
      res = await fetchImpl(targetUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Akron-Code-Updater/1.5',
          ...headers,
        },
        signal: AbortSignal.timeout(12000),
      });
    } catch (_) {
      res = null;
    }

    if (!res || !res.ok) {
      const fb = await checkViaWebFallback({ currentVersion, platform, arch, channel, feedUrl, preferZip, headers, fetchImpl });
      if (fb) return fb;
      const status = res ? res.status : 0;
      return {
        ok: false,
        status,
        currentVersion,
        channel: usePrerelease ? 'prerelease' : 'stable',
        updateAvailable: false,
        error: status === 404
          ? 'No published GitHub Releases yet.'
          : (status ? `GitHub Releases returned HTTP ${status}` : 'Unable to reach GitHub Releases'),
      };
    }

    // Hunt 60: a 200 answer that is not release JSON (a captive portal or proxy page, a cut-off body) ended the check
    // with the parser's "Unexpected token '<'" text; it now goes to the web fallback like a failed request.
    let payload = null;
    try { payload = await res.json(); } catch (_) { payload = null; }
    if (!payload || typeof payload !== 'object') {
      const fb = await checkViaWebFallback({ currentVersion, platform, arch, channel, feedUrl, preferZip, headers, fetchImpl });
      if (fb) return fb;
      return { ok: false, status: res.status, currentVersion, channel: usePrerelease ? 'prerelease' : 'stable', updateAvailable: false,
        error: 'The update server sent an answer that is not a release list. Try again later.' };
    }
    let rel = payload;
    if (Array.isArray(payload)) {
      const candidates = usePrerelease ? payload : payload.filter((r) => !r.prerelease);
      rel = candidates.find((r) => !r.draft) || candidates[0] || {};
    }
    const latestVersion = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
    // a test release is offered only on the pre-release channel, and 1.8.0-rc.1 → 1.8.0 counts as newer
    const updateAvailable = !!latestVersion && isNewerVersion(latestVersion, currentVersion)
      && (usePrerelease || (!rel.prerelease && !isPrereleaseVersion(latestVersion)));
    const wantZip = typeof preferZip === 'boolean'
      ? preferZip
      : (platform === 'darwin' && canWriteMacAppTarget(runningMacBundle(platform)));
    const { installer, sumsAsset, archMismatch } = selectAssetForPlatform(rel.assets || [], platform, arch, {
      preferZip: wantZip,
      winPortable: isLiveWinPortable(platform),
      linuxPackage: platform === 'linux' && platform === process.platform ? detectLinuxInstallKind(process.env, fs.existsSync, process.execPath) : '',
    });
    return {
      ok: true,
      via: 'github-api',
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      channel: usePrerelease ? 'prerelease' : 'stable',
      prerelease: !!rel.prerelease,
      updateAvailable,
      releaseNotes: String(rel.body || '').slice(0, 4000),
      htmlUrl: rel.html_url || '',
      publishedAt: rel.published_at || '',
      asset: installer ? {
        name: installer.name,
        size: installer.size || 0,
        downloadUrl: installer.browser_download_url || installer.url || '',
      } : null,
      ...(!installer && archMismatch ? { noBuildForCpu: true, message: NO_BUILD_FOR_CPU } : {}),
      sumsUrl: sumsAsset ? (sumsAsset.browser_download_url || sumsAsset.url || '') : '',
    };
  } catch (e) {
    return {
      ok: false,
      currentVersion,
      updateAvailable: false,
      error: e && e.message ? e.message : String(e),
    };
  }
}

/** 46v: true when `sig` (base64 or raw bytes) is a valid Ed25519 signature over `text` by `publicKeyPem`. */
function verifyReleaseSignature(text, sig, publicKeyPem = require('./release-key').RELEASE_PUBLIC_KEY_PEM) {
  try {
    const sigBuf = Buffer.isBuffer(sig) ? sig : Buffer.from(String(sig || '').trim(), 'base64');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, Buffer.from(String(text), 'utf8'), crypto.createPublicKey(publicKeyPem), sigBuf);
  } catch (_) {
    return false;
  }
}

/**
 * 46v: fetches SHA256SUMS.txt and SHA256SUMS.txt.sig and returns the expected hash of `name` only when the list is
 * signed by the release key. Anything else (no list, no signature, a bad signature, no line for the file) refuses.
 */
async function signedShaFor(name, sumsUrl, { headers = {}, fetchImpl = global.fetch, publicKeyPem } = {}) {
  if (!sumsUrl) return { ok: false, error: 'This release has no checksum list, so it was not installed.' };
  const get = async (u) => {
    const r = await fetchImpl(u, { headers: { 'User-Agent': 'Akron-Code-Updater/1.5', ...headers }, signal: AbortSignal.timeout(12000) });
    if (!r.ok || Number(r.headers && r.headers.get && r.headers.get('content-length')) > MAX_SUMS_BYTES) return null;
    const t = await r.text();
    return t.length > MAX_SUMS_BYTES ? null : t;
  };
  let sums = null; let sig = null;
  try { sums = await get(sumsUrl); sig = await get(sumsUrl + '.sig'); } catch (_) {}
  if (!sums) return { ok: false, error: 'Could not read the release checksum list, so the update was not installed.' };
  if (!sig || !verifyReleaseSignature(sums, sig, publicKeyPem)) {
    return { ok: false, error: 'This update is not signed by Akron Logic, so it was not installed.' };
  }
  const sha = parseSha256Sums(sums).get(name) || '';
  if (!sha) return { ok: false, error: `The signed checksum list has no entry for ${name}, so it was not installed.` };
  return { ok: true, sha };
}

// 46v: the version is read from the file name, which is inside the signed checksum list, so a server cannot hand
// an older (but validly signed) build out as "the latest" and roll the app back to a version with known faults.
// After X.Y.Z every "-word" is part of the version (a pre-release tag such as -dev.1 or -rc.2) until the first
// platform word (-arm64, -win, -linux…), so "1.7.45-dev.1" is never read as the final 1.7.45.
const ASSET_EXT_RE = /\.(?:dmg|zip|exe|appimage|deb|rpm|tar\.gz|blockmap|yml)$/i;
const PLATFORM_WORDS = new Set(['arm64', 'x64', 'x86_64', 'amd64', 'aarch64', 'ia32', 'x86', 'armv7l', 'universal', 'win', 'windows', 'mac', 'macos', 'darwin', 'osx', 'linux', 'setup', 'portable', 'installer', 'nsis', 'full', 'delta']);
function versionFromAssetName(name) {
  const base = String(name || '').replace(ASSET_EXT_RE, '');
  const m = /(?:^|[-_ ])v?(\d+\.\d+\.\d+)((?:-[0-9A-Za-z.]+)*)$/i.exec(base) || /(?:^|[-_ ])v?(\d+\.\d+\.\d+)((?:-[0-9A-Za-z.]+)*)/i.exec(base);
  if (!m) return '';
  const pre = [];
  for (const part of String(m[2] || '').split('-').slice(1)) {
    if (!part || PLATFORM_WORDS.has(part.toLowerCase())) break;
    if (!/^[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*$/.test(part)) return '';
    pre.push(part);
  }
  return pre.length ? `${m[1]}-${pre.join('-')}` : m[1];
}
const isPrereleaseVersion = (v) => String(v || '').replace(/^v/i, '').includes('-');

// 46v: update files and their checksum list may only come from the update server over HTTPS (not from whatever
// address a feed names), and the list is small; the installer has an idle timeout and a size cap.
const MAX_SUMS_BYTES = 64 * 1024;
const MAX_UPDATE_BYTES = 4 * 1024 * 1024 * 1024;
function isAllowedUpdateUrl(u, allowedOrigins = [UPDATE_HOST]) {
  try {
    const url = new URL(String(u || ''));
    return (allowedOrigins || []).some((o) => { try { return new URL(o).origin === url.origin; } catch (_) { return false; } })
      && (url.protocol === 'https:' || /^(?:127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname));
  } catch (_) {
    return false;
  }
}
// A version that goes into a URL or a folder name must be plain semver (no slashes, dots-dots, query or fragment).
const STRICT_SEMVER_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const isStrictSemver = (v) => typeof v === 'string' && v.length <= 64 && STRICT_SEMVER_RE.test(v);

/**
 * fetch that follows redirects itself: every hop must stay on an allowed origin, and when a hop changes origin the
 * caller's extra headers (a token, say) are dropped, so they never travel to another host. The final response
 * reports the last URL it came from. (tested)
 */
function makeSafeFetch(fetchImpl, allowedOrigins = [UPDATE_HOST], maxHops = 5) {
  return async function safeFetch(url, init = {}) {
    let cur = String(url);
    let opts = { ...init };
    delete opts.redirect;
    const hops = []; // every URL the chain passed through, in order (hunt 53: callers read the tag from it)
    for (let hop = 0; hop <= maxHops; hop += 1) {
      const res = await fetchImpl(cur, { ...opts, redirect: 'manual' });
      const status = Number(res && res.status);
      const loc = status >= 300 && status < 400 && res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : '';
      if (!loc) {
        if (cur !== String(url) && res) { try { Object.defineProperty(res, 'url', { value: cur, configurable: true }); } catch (_) {} }
        if (res) { try { Object.defineProperty(res, 'redirects', { value: hops.slice(), configurable: true }); } catch (_) {} }
        return res;
      }
      hops.push(cur);
      let next;
      try { next = new URL(loc, cur).toString(); } catch (_) { throw new Error('The update server sent an invalid redirect.'); }
      if (!isAllowedUpdateUrl(next, allowedOrigins)) throw new Error('The update server redirected to a host that is not allowed.');
      try { if (res.body && typeof res.body.cancel === 'function') res.body.cancel(); } catch (_) {}
      if (new URL(next).origin !== new URL(cur).origin) {
        const keep = {};
        for (const [k, v] of Object.entries(opts.headers || {})) if (/^(user-agent|accept|range)$/i.test(k)) keep[k] = v;
        opts = { ...opts, headers: keep };
      }
      cur = next;
    }
    throw new Error('The update server redirected too many times.');
  };
}
function isNewerVersion(candidate, current) {
  const c = compareSemver(candidate, current);
  if (c !== 0) return c > 0;
  // same numbers: a final release replaces its own pre-release; between pre-releases, compare their tags
  const preOf = (v) => { const t = String(v || '').replace(/^v/i, ''); const i = t.indexOf('-'); return i < 0 ? '' : t.slice(i + 1); };
  const a = preOf(candidate); const b = preOf(current);
  if (!a || !b) return !a && !!b;
  const pa = a.split('.'); const pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return false;
    if (pb[i] === undefined) return true;
    const na = /^\d+$/.test(pa[i]); const nb = /^\d+$/.test(pb[i]);
    if (na && nb && Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) > Number(pb[i]);
    if (na !== nb) return !na; // numbers sort before words
    if (!na && pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

async function downloadAndVerifyUpdate({
  asset,
  sumsUrl = '',
  destDir = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'updates'),
  headers = {},
  fetchImpl = global.fetch,
  onProgress,
  releasePublicKeyPem,
  currentVersion = '',
  expectVersion = '',
  channel = 'stable',
  allowedOrigins = [UPDATE_HOST],
  idleTimeoutMs = 60000,
  delta = true,
  storeInstall = isStoreInstall(),
} = {}) {
  if (storeInstall) return storeManagedRefusal();
  if (!asset || !asset.downloadUrl || !asset.name) {
    return { ok: false, error: 'Missing release asset download URL' };
  }
  if (!isAllowedUpdateUrl(asset.downloadUrl, allowedOrigins) || (sumsUrl && !isAllowedUpdateUrl(sumsUrl, allowedOrigins))) {
    return { ok: false, error: 'This update does not come from akroncode.dev over HTTPS, so it was not installed.' };
  }
  if (currentVersion) {
    const fileVersion = versionFromAssetName(path.basename(asset.name));
    const want = String(expectVersion || '').replace(/^v/i, '');
    if (!fileVersion) return { ok: false, error: 'This update file does not say which version it is, so it was not installed.', downgrade: true };
    if (want && fileVersion !== want) return { ok: false, error: `The update file is version ${fileVersion}, not the ${want} that was offered, so it was not installed.`, downgrade: true };
    if (!isNewerVersion(fileVersion, currentVersion)) return { ok: false, error: `Version ${fileVersion} is not newer than this app (${currentVersion}), so it was not installed.`, downgrade: true };
    if (isPrereleaseVersion(fileVersion) && String(channel || '').toLowerCase() !== 'prerelease') {
      return { ok: false, error: `Version ${fileVersion} is a test release and this app takes stable releases only, so it was not installed.`, downgrade: true };
    }
  }
  // Redirects are followed here, hop by hop, on allowed origins only, without the caller's headers on another host.
  fetchImpl = makeSafeFetch(fetchImpl, allowedOrigins);
  await fsp.mkdir(destDir, { recursive: true });
  const safeName = path.basename(asset.name);
  const finalPath = path.join(destDir, safeName);
  const partPath = finalPath + '.part';

  // 46v: the expected hash comes only from a checksum list signed with the release key (a caller can no longer
  // pass one in, and an unsigned or missing list means no install).
  const signed = await signedShaFor(safeName, sumsUrl, { headers, fetchImpl, publicKeyPem: releasePublicKeyPem });
  if (!signed.ok) return { ok: false, error: signed.error, unsigned: true };
  const wantSha = signed.sha;

  // Item 80 (d): download only the changed part when an earlier update is still here (electron/update-delta.js).
  // Anything that goes wrong on that path falls back to the whole file below; the hash check is the same.
  let newMap = null;
  // Drops older installers once this one is verified, with or without a blockmap
  // (owner's Windows 11 report, 9 Dec 2026: 8 old installers, ~3 GB, were left behind).
  const pruneOld = () => { try { updateDelta.pruneOlder(destDir, safeName, versionFromAssetName, isNewerVersion); } catch (_) {} };
  let keepMap = pruneOld; // saves this release's map next to it (the base of the next update) and drops older installers
  if (delta) {
    const mapUrl = asset.downloadUrl + '.blockmap';
    if (isAllowedUpdateUrl(mapUrl, allowedOrigins)) newMap = await updateDelta.fetchBlockmap(mapUrl, { fetchImpl, headers });
    keepMap = () => {
      if (newMap) { try { fs.writeFileSync(finalPath + '.blockmap', newMap, { mode: 0o600 }); } catch (_) {} }
      pruneOld();
    };
    const base = newMap ? updateDelta.findBase(destDir, safeName, versionFromAssetName, isNewerVersion) : null;
    let plan = null;
    try { if (base) plan = updateDelta.planDelta(updateDelta.parseBlockmap(fs.readFileSync(base.mapPath)), updateDelta.parseBlockmap(newMap)); } catch (_) { plan = null; }
    if (plan && updateDelta.worthIt(plan)) {
      const ac = new AbortController();
      let idle = null;
      const poke = () => { clearTimeout(idle); idle = setTimeout(() => ac.abort(new Error('stalled')), idleTimeoutMs); };
      try {
        poke();
        const got = await updateDelta.assemble({ url: asset.downloadUrl, baseFile: base.path, plan, outFile: partPath, fetchImpl, headers, signal: ac.signal,
          onProgress: (p) => { poke(); if (typeof onProgress === 'function') onProgress({ ...p, base: base.version }); } });
        if (got.sha256 === wantSha) {
          await fsp.rename(partPath, finalPath);
          keepMap();
          return { ok: true, path: finalPath, name: safeName, bytes: got.bytes, sha256: got.sha256, verified: true, signed: true,
            delta: { from: base.version, fetchedBytes: got.fetched, reusedBytes: got.bytes - got.fetched, totalBytes: got.bytes } };
        }
      } catch (_) { /* fall back to the whole file */ } finally { clearTimeout(idle); }
      try { fs.unlinkSync(partPath); } catch (_) {}
    }
  }

  const ac = new AbortController();
  let idle = null;
  const poke = () => { clearTimeout(idle); idle = setTimeout(() => ac.abort(new Error('The download stalled for a minute, so it was stopped.')), idleTimeoutMs); };
  try {
    poke();
    const res = await fetchImpl(asset.downloadUrl, {
      headers: { Accept: 'application/octet-stream', 'User-Agent': 'Akron-Code-Updater/1.5', ...headers },
      signal: ac.signal,
    });
    if (!res.ok || !res.body) {
      return { ok: false, error: `Download failed (HTTP ${res.status})` };
    }
    const total = Number(res.headers.get('content-length')) || Number(asset.size) || 0;
    if (total > MAX_UPDATE_BYTES) return { ok: false, error: 'The update file is larger than any Akron Code release, so it was not downloaded.' };
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(partPath, { mode: 0o600 });
    // A write error (disk full, file locked by a scanner) used to leave the download waiting for 'drain'
    // forever, with the window stuck at a partial percent (hunt, 12 Dec 2026).
    let writeErr = null;
    out.on('error', (err) => { writeErr = writeErr || err; });
    let received = 0;

    const reader = res.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        poke();
        const buf = Buffer.from(value);
        received += buf.length;
        if (received > MAX_UPDATE_BYTES) throw new Error('The update file is larger than any Akron Code release, so the download was stopped.');
        hash.update(buf);
        if (writeErr) throw writeErr;
        if (!out.write(buf)) {
          await new Promise((r, j) => {
            if (writeErr) { j(writeErr); return; }
            const onDrain = () => { out.off('error', onErr); r(); };
            const onErr = (err) => { out.off('drain', onDrain); j(err); };
            out.once('drain', onDrain);
            out.once('error', onErr);
          });
        }
        if (typeof onProgress === 'function') {
          onProgress({ received, total, percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0 });
        }
      }
    } finally {
      await new Promise((r) => { if (writeErr || out.destroyed) { r(); return; } out.once('error', () => r()); out.end(r); });
    }
    if (writeErr) throw new Error('Could not save the update file: ' + (writeErr.message || writeErr));

    const actualSha = hash.digest('hex').toLowerCase();
    if (actualSha !== wantSha) {
      try { fs.unlinkSync(partPath); } catch (_) {}
      return {
        ok: false,
        error: `SHA-256 verification failed for ${safeName} (expected ${wantSha.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…)`,
        expectedSha256: wantSha,
        actualSha256: actualSha,
      };
    }

    await fsp.rename(partPath, finalPath);
    if (keepMap) keepMap();
    return {
      ok: true,
      path: finalPath,
      name: safeName,
      bytes: received,
      sha256: actualSha,
      verified: true,
      signed: true,
    };
  } catch (e) {
    try { fs.unlinkSync(partPath); } catch (_) {}
    const why = ac.signal.aborted && ac.signal.reason && ac.signal.reason.message ? ac.signal.reason.message : (e && e.message ? e.message : String(e));
    return { ok: false, error: why };
  } finally {
    clearTimeout(idle);
  }
}

/**
 * Startup: delete downloaded installers (and their blockmaps) for versions older
 * than the running app. The running version's own installer stays: it is the
 * base the next update downloads only the changed parts against.
 */
function pruneInstalledUpdates({
  currentVersion,
  dir = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'updates'),
} = {}) {
  const cur = String(currentVersion || '').replace(/^v/i, '');
  const removed = [];
  if (!cur) return removed;
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return removed; }
  for (const n of names) {
    const base = n.replace(/\.(blockmap|part)$/i, '');
    const v = versionFromAssetName(base);
    if (!v || !isNewerVersion(cur, v)) continue;
    try { fs.unlinkSync(path.join(dir, n)); removed.push(n); } catch (_) {}
  }
  return removed;
}

function sha256File(p) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(n === buf.length ? buf : buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex').toLowerCase();
}

/**
 * 46v: the file downloaded earlier sat in ~/.autobot/updates until you pressed Install, so it is copied into a new
 * private folder and its SHA-256 is checked again on that copy; only the copy is opened. A file changed after the
 * download (by anything) is refused.
 */
function stageVerifiedCopy(stagedPath, expectSha256) {
  const want = String(expectSha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) return { ok: false, error: 'No verified checksum for this update file.' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-upd-'));
  try { fs.chmodSync(dir, 0o700); } catch (_) {}
  const copy = path.join(dir, path.basename(stagedPath));
  // The copy is a whole installer (often several GB): whatever goes wrong here (a full disk part-way through the
  // copy, a read error, the hash step failing), the private folder must not be left behind.
  const drop = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} };
  try {
    fs.copyFileSync(stagedPath, copy);
    if (sha256File(copy) !== want) {
      drop();
      return { ok: false, error: 'The update file changed after it was verified, so it was not installed. Download it again.' };
    }
  } catch (e) {
    drop();
    return { ok: false, error: 'Could not prepare the update file (' + (e && e.message ? e.message : String(e)) + ').' };
  }
  return { ok: true, path: copy, dir };
}

/**
 * The verified installer copies (akron-upd-*) hold a full installer. macOS removes its own at the end of the swap script;
 * on Windows and Linux the installer runs from the copy, so older folders are removed at the next start. Only folders
 * older than maxAgeMs (1 day) go, so a running installer's copy is never touched.
 */
function cleanStaleUpdateCopies({ dir = os.tmpdir(), maxAgeMs = 24 * 60 * 60 * 1000, now = Date.now() } = {}) {
  let removed = 0;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return 0; }
  for (const e of ents) {
    if (!e.isDirectory() || !/^akron-upd-/.test(e.name)) continue;
    const p = path.join(dir, e.name);
    try {
      if (now - fs.statSync(p).mtimeMs < maxAgeMs) continue;
      fs.rmSync(p, { recursive: true, force: true });
      removed += 1;
    } catch (_) { /* in use or not ours: leave it */ }
  }
  return removed;
}

// The Rust version is two programs: this Node and the shell that started it, which lives on for a moment and holds the
// window, the program file and the place of "the one copy that may run". An update has to wait for both.
const ownPids = (proc = process) => [proc.pid, ...(proc.akronTauri === true && proc.ppid > 1 ? [proc.ppid] : [])].map(String);

// Waits (up to 60 s) for the old process to exit, then runs the new AppImage. Paths are arguments, never interpolated.
// $1 and, for the Rust version, $3: what has to be gone first.
const LINUX_RELAUNCH_SCRIPT = 'i=0; while { kill -0 "$1" 2>/dev/null || { [ -n "$3" ] && kill -0 "$3" 2>/dev/null; }; } && [ $i -lt 300 ]; do sleep 0.2; i=$((i+1)); done; exec "$2"';

function applyLinuxAppImageSwap(stagedPath, currentAppImagePath = process.env.APPIMAGE) {
  if (!stagedPath || !fs.existsSync(stagedPath)) {
    return { ok: false, error: 'Staged AppImage not found' };
  }
  fs.chmodSync(stagedPath, 0o755);
  if (currentAppImagePath && fs.existsSync(path.dirname(currentAppImagePath))) {
    const backup = currentAppImagePath + '.bak';
    try {
      if (fs.existsSync(currentAppImagePath)) {
        try { fs.unlinkSync(backup); } catch (_) {}
        fs.copyFileSync(currentAppImagePath, backup);
      }
      fs.copyFileSync(stagedPath, currentAppImagePath + '.new');
      fs.chmodSync(currentAppImagePath + '.new', 0o755);
      fs.renameSync(currentAppImagePath + '.new', currentAppImagePath);
      return { ok: true, swapped: true, target: currentAppImagePath, launched: currentAppImagePath };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }
  return { ok: true, swapped: false, launched: stagedPath };
}

// Hunt 60: applyUpdate swaps the running bundle (ipc passes execPath/../../..), so the zip-or-dmg choice asks about
// that bundle, not /Applications. A copy run from the mounted .dmg or a translocated (read-only) path while
// /Applications was writable got the .zip, which applyUpdate could only reveal in Finder: unzipping it made a second
// Akron Code.app beside the download and the copy in use stayed old. Such a copy now gets the .dmg (drag to Applications).
function runningMacBundle(platform = process.platform, execPath = process.execPath, hostPlatform = process.platform) {
  if (platform === 'darwin' && hostPlatform === 'darwin') {
    const bundle = path.resolve(String(execPath || '/'), '..', '..', '..');
    if (bundle.endsWith('.app')) return bundle;
  }
  return '/Applications/Akron Code.app';
}

function canWriteMacAppTarget(appPath) {
  try {
    if (!appPath || !appPath.endsWith('.app')) return false;
    fs.accessSync(path.dirname(appPath), fs.constants.W_OK);
    if (fs.existsSync(appPath)) fs.accessSync(appPath, fs.constants.W_OK);
    return true;
  } catch (_) {
    return false;
  }
}

// Work that an install would kill: replies still being written (live-runs.json) and background commands.
// Returns the number of running items; deps are injectable for tests.
function countRunningWork(deps = {}) {
  let n = 0;
  try {
    const live = deps.liveRuns ? deps.liveRuns() : require('./live-runs').list();
    n += Object.keys(live || {}).length;
  } catch (_) {}
  try {
    const jobs = deps.bgJobs ? deps.bgJobs() : require('./bg').listJobs();
    n += (jobs || []).filter((j) => j && j.status === 'running').length;
  } catch (_) {}
  return n;
}

// Starts the installer and waits briefly: a refused or cancelled start (SmartScreen block, UAC, bad file) must not
// quit the app. A UAC prompt cancelled later, inside the elevated installer, cannot be seen from here.
function launchInstaller(file, opts, strategy, extra, args = []) {
  const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : spawn;
  const waitMs = Number.isFinite(opts.startCheckMs) ? opts.startCheckMs : 1500;
  const quitApp = typeof opts.quitApp === 'function' ? opts.quitApp : null;
  return new Promise((resolve) => {
    let child = null; let failed = ''; let settled = false;
    const done = (r) => { if (settled) return; settled = true; resolve(r); };
    const fail = (why) => done({ ok: false, error: `The installer did not start (${why})`, strategy });
    try {
      child = spawnFn(file, args, { detached: true, stdio: 'ignore', ...extra });
    } catch (e) { return fail(e && e.message ? e.message : String(e)); }
    if (child && typeof child.once === 'function') {
      child.once('error', (e) => { failed = (e && e.message) || 'error'; fail(failed); });
      child.once('exit', (code) => { if (code) { failed = `exit code ${code}`; fail(failed); } });
    }
    setTimeout(() => {
      if (settled) return;
      if (failed) return fail(failed);
      try { child && child.unref && child.unref(); } catch (_) {}
      if (quitApp) quitApp();
      done({ ok: true, launched: file, strategy });
    }, waitMs);
  });
}

function linuxManualInstall(file, copyDir, strategy) {
  if (copyDir) { try { fs.rmSync(copyDir, { recursive: true, force: true }); } catch (_) {} }
  try { spawn('xdg-open', [path.dirname(file)], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch (_) {}
  const base = path.basename(file);
  const hint = /\.rpm$/i.test(base) ? 'sudo dnf install ./' + base : /\.deb$/i.test(base) ? 'sudo apt install ./' + base : 'sudo apt install ./<package>';
  return { ok: true, launched: file, path: file, strategy, manualInstall: true, installed: false,
    message: 'Downloaded ' + base + '. Install it with your package manager (for example: ' + hint + '), then restart Akron.' };
}

function applyUpdate(stagedPath, opts = {}) {
  if (opts.storeInstall != null ? opts.storeInstall : isStoreInstall()) return storeManagedRefusal();
  if (typeof opts.getRunning === 'function' && !opts.force) {
    const running = opts.getRunning();
    if (running > 0) return { ok: false, busy: true, running };
  }
  if (!stagedPath || !fs.existsSync(stagedPath)) {
    return { ok: false, error: 'Update file not found on disk' };
  }
  const platform = opts.platform || process.platform;
  const quitApp = typeof opts.quitApp === 'function' ? opts.quitApp : null;
  let copyDir = '';
  let handedOff = false; // a spawned process (the mac swap script, Finder on the opened image) now owns the copy
  // Removes the private installer copy (a multi-GB file) when nothing spawned will use it.
  const dropCopy = () => { if (copyDir && !handedOff) { try { fs.rmSync(copyDir, { recursive: true, force: true }); } catch (_) {} } };
  try {
    const verifiedOriginal = stagedPath;
    if (opts.expectSha256) {
      const copy = stageVerifiedCopy(stagedPath, opts.expectSha256);
      if (!copy.ok) return copy;
      stagedPath = copy.path;
      copyDir = copy.dir;
    }
    if (platform === 'darwin') {
      const targetApp = opts.appBundlePath && opts.appBundlePath.endsWith('.app')
        ? opts.appBundlePath
        : '/Applications/Akron Code.app';
      if (/\.zip$/i.test(stagedPath)) {
        if (canWriteMacAppTarget(targetApp)) {
          // A new private folder (mkdtemp, 0700), and every path goes in as an argument ($1 $2 $3), never as text
          // inside the script, so no folder name can change what the shell runs.
          const tmpExtract = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-upd-x-'));
          // Runs after the app quit. Any failure (a bad unzip, no app inside, a failed copy) reaches the EXIT trap, which puts
          // the old app back and opens it, so a failed update never leaves the user with no app. $4 is the private copy
          // folder made by stageVerifiedCopy (empty when no copy was made), removed at the end either way.
          const sh = [
            'set -e',
            'DONE=0',
            // A shell function sees its own arguments, not the script's, so the trap works on copies taken first.
            'T_EXTRACT="$1"; T_APP="$3"; T_COPY="$4"; PID="$5"; SHELL_PID="$6"',
            'alive() { kill -0 "$PID" 2>/dev/null || { [ -n "$SHELL_PID" ] && kill -0 "$SHELL_PID" 2>/dev/null; }; }',
            'finish() {',
            '  if [ "$DONE" != 1 ]; then',
            '    if [ -d "$T_APP.bak" ]; then rm -rf "$T_APP" || true; mv "$T_APP.bak" "$T_APP" || true; fi',
            '    open "$T_APP" || true',
            '  fi',
            '  rm -rf "$T_EXTRACT" || true',
            '  if [ -n "$T_COPY" ]; then rm -rf "$T_COPY" || true; fi',
            '}',
            'trap finish EXIT',
            // Wait for the running app to really exit (it may hold back its quit to close terminals), up to 60 s.
            // If it is still alive then, leave the old app alone: never swap a bundle under a running process.
            'i=0; while alive && [ "$i" -lt 300 ]; do sleep 0.2; i=$((i+1)); done',
            'if alive; then',
            '  echo "$(date) akron update: the app is still running after 60 s; the update was not installed" >> "${TMPDIR:-/tmp}/akron-update.log" || true',
            '  DONE=1; exit 0',
            'fi',
            'ditto -x -k "$2" "$1"',
            'APP_SRC=$(find "$1" -maxdepth 2 -name "Akron Code.app" -type d | head -n 1)',
            'if [ -z "$APP_SRC" ]; then exit 1; fi',
            ...LOCAL_SIGN_LINES,
            'rm -rf "$3.bak" || true',
            'if [ -d "$3" ]; then mv "$3" "$3.bak"; fi',
            'ditto "$APP_SRC" "$3"',
            'DONE=1',
            'open "$3" || true',
            'rm -rf "$3.bak" || true',
          ].join('\n');
          spawn('/bin/zsh', ['-c', sh, 'akron-update', tmpExtract, stagedPath, targetApp, copyDir, ...(opts.pid ? [String(opts.pid)] : ownPids())], { detached: true, stdio: 'ignore' }).unref();
          handedOff = true;
          // The script above waits for this app to end. Packages a person added to the Python or Node inside it are kept first.
          if (quitApp) Promise.race([require('./own-packages').keep(path.join(targetApp, 'Contents', 'Resources')), new Promise((r) => { setTimeout(r, 20000).unref(); })]).then(quitApp, quitApp);
          return { ok: true, launched: targetApp, strategy: 'mac-zip-swap' };
        }
        // Reveal .zip in Finder rather than auto-unzipping beside updates/ (keeps single Spotlight app)
        // Show the verified file in the updates folder, not the private temp copy, and remove that copy (a full installer).
        try { spawn('open', ['-R', verifiedOriginal], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch (_) { /* no Finder: the path is still reported */ }
        if (copyDir) { try { fs.rmSync(copyDir, { recursive: true, force: true }); } catch (_) {} }
        return { ok: true, launched: verifiedOriginal, strategy: 'mac-reveal' };
      }
      spawn('open', [stagedPath], { detached: true, stdio: 'ignore' }).unref();
      handedOff = true;
      return { ok: true, launched: stagedPath, strategy: 'mac-open' };
    } else if (platform === 'win32') {
      // Hunt 60: the portable build is not an installer. Run from the temp copy it would start a second Akron and
      // replace nothing (the running portable .exe is locked), so it is shown in Explorer to put in place by hand.
      if (/portable/i.test(path.basename(verifiedOriginal))) {
        dropCopy();
        try { (typeof opts.spawn === 'function' ? opts.spawn : spawn)('explorer.exe', ['/select,' + verifiedOriginal], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch (_) {}
        return { ok: true, launched: verifiedOriginal, path: verifiedOriginal, strategy: 'win-portable', manualInstall: true, installed: false,
          message: 'Downloaded ' + path.basename(verifiedOriginal) + '. This is the portable Akron Code: quit Akron, then use this file in place of the old portable .exe.' };
      }
      // The Rust version updates itself without questions: a bar, then the app again (/P /R), the shortcuts as they are.
      const quiet = process.akronTauri === true ? ['/P', '/R', '/UPDATE'] : [];
      return launchInstaller(stagedPath, opts, 'win-nsis', { windowsHide: false }, quiet).then((r) => { if (!r.ok) dropCopy(); return r; });
    } else {
      if (/\.tar\.gz$/i.test(stagedPath)) {
        // Extract next to the verified download (the updates folder), never inside the temp copy folder that is deleted later.
        const updatesDir = path.dirname(verifiedOriginal);
        const unpackDir = path.join(updatesDir, path.basename(verifiedOriginal).replace(/\.tar\.gz$/i, '') + '-unpacked');
        fs.mkdirSync(unpackDir, { recursive: true });
        // The folder is reported and opened only after tar exits 0; a missing tar or a failed extract is reported as such.
        return new Promise((resolve) => {
          let done = false;
          const fail = (why) => {
            if (done) return; done = true;
            dropCopy();
            resolve({ ok: false, error: 'Could not unpack the update (' + why + '). The download is at ' + verifiedOriginal + '; unpack it by hand.' });
          };
          let child;
          try { child = spawn('tar', ['-xzf', stagedPath, '-C', unpackDir], { stdio: 'ignore' }); } catch (e) { return fail(e && e.message ? e.message : String(e)); }
          child.on('error', (e) => fail(e && e.message ? e.message : String(e)));
          child.on('exit', (code, signal) => {
            if (done) return;
            if (code !== 0) return fail(code == null ? 'tar was stopped by ' + signal : 'tar exited with code ' + code);
            done = true;
            try { spawn('xdg-open', [unpackDir], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch (_) {}
            resolve({ ok: true, launched: unpackDir, strategy: 'linux-targz', manualInstall: true, installed: false,
              message: 'The update was unpacked to ' + unpackDir + '. It is not installed yet: finish the install by hand from that folder.' });
          });
        });
      }
      if (/\.(deb|rpm)$/i.test(stagedPath)) {
        return linuxManualInstall(verifiedOriginal, copyDir, 'linux-package');
      }
      const swapped = applyLinuxAppImageSwap(stagedPath, opts.appImagePath);
      if (!swapped.ok) { dropCopy(); return swapped; }
      if (!swapped.swapped && !opts.appImagePath && !process.env.APPIMAGE) {
        // Not an AppImage install: running the new build from a temp folder installs nothing, so never launch or quit.
        return linuxManualInstall(verifiedOriginal, copyDir, 'linux-manual');
      }
      if (swapped.swapped) {
        // The old app still holds the single-instance lock: start the new copy only once this PID is gone.
        const [pid, ...shell] = ownPids();
        spawn('/bin/sh', ['-c', LINUX_RELAUNCH_SCRIPT, 'sh', pid, swapped.target, ...shell], { detached: true, stdio: 'ignore' }).unref();
        if (quitApp) quitApp();
        return swapped;
      }
      fs.chmodSync(stagedPath, 0o755);
      return launchInstaller(stagedPath, opts, 'linux-binary', {}).then((r) => { if (!r.ok) dropCopy(); return r; });
    }
    return { ok: true, launched: stagedPath };
  } catch (e) {
    // A throw means no process owns the copy: the mac swap script (which removes it itself) is only spawned
    // as the last step before returning, and the installer launches return their own result.
    dropCopy();
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/**
 * Hunt 45: the last version the background check announced, kept in a small file under AKRON's data folder so each
 * version is announced once (two schedulers announced the same version every 4 hours, forever).
 */
function announcedVersionStore(file = path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'update-announced.json')) {
  const read = () => { try { const v = String(JSON.parse(fs.readFileSync(file, 'utf8')).version || ''); return isStrictSemver(v) ? v : ''; } catch (_) { return ''; } };
  return {
    file,
    last: read,
    has: (version) => { const last = read(); return Boolean(last) && !isNewerVersion(String(version || ''), last); },
    mark: (version) => {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify({ version: String(version || ''), at: new Date().toISOString() }), { mode: 0o600 });
        fs.renameSync(tmp, file);
        return true;
      } catch (_) { return false; }
    },
  };
}

/**
 * Hunt 46: getMainWindow/focusMainWindow for the update notification's own notification service (it had none, so a
 * click did nothing). The click brings the first open window forward and, after the service's notificationClick
 * (which shows the chats), opens Settings, where Runtimes & Updates installs it. With no window open it asks the app
 * for one ('activate' opens a window) and the service delivers the click once it has loaded.
 */
function updateNotifyWindowHooks({ windows, app = null, defer = setImmediate } = {}) {
  const getMainWindow = () => {
    for (const w of windows || []) { try { if (w && !w.isDestroyed()) return w; } catch (_) {} }
    return null;
  };
  const focusMainWindow = () => {
    const w = getMainWindow();
    if (!w) { try { if (app && (typeof app.isReady !== 'function' || app.isReady())) app.emit('activate'); } catch (_) {} return null; }
    try { if (typeof w.isMinimized === 'function' && w.isMinimized()) w.restore(); } catch (_) {}
    try { w.show(); } catch (_) {}
    try { w.focus(); } catch (_) {}
    return w;
  };
  // Hunt 47: Settings opens once the click itself reached a renderer (the notification service calls this at once
  // for a ready window, or after a new or reloading window has loaded), so a window opened by 'activate' still gets it.
  const onClickDelivered = (w) => {
    defer(() => { try { if (w && !w.isDestroyed()) w.webContents.send('autobot:event', { type: 'deeplink', url: 'akron://settings' }); } catch (_) {} });
  };
  return { getMainWindow, focusMainWindow, onClickDelivered };
}

function createUpdateScheduler({
  intervalMs = 4 * 60 * 60 * 1000,
  checkFn = checkForUpdates,
  getOptions = () => ({}),
  onUpdateAvailable = () => {},
  shouldRun = () => true,
  announced = null, // { has(version), mark(version) }: announce each version once (announcedVersionStore())
  storeInstall = isStoreInstall(),
} = {}) {
  let timer = null;
  let lastResult = null;

  async function runOnce() {
    // A Store copy never checks: the Store delivers updates.
    if (storeInstall) return { ok: false, skipped: true, storeManaged: true };
    // Settings › Runtimes & Updates (automatic checks) and Network & Privacy can turn it off.
    try { if (!shouldRun()) return { ok: false, skipped: true }; } catch (_) {}
    try {
      const res = await checkFn(getOptions());
      lastResult = res;
      if (res && res.ok && res.updateAvailable) {
        let seen = false;
        try { seen = Boolean(announced && announced.has(res.latestVersion)); } catch (_) { seen = false; }
        if (!seen) {
          // Hunt 46: marked only when the news reached someone (onUpdateAvailable returns true when a window got
          // the event or the OS notification was shown); with no window yet it is announced again next check.
          let delivered = false;
          try { delivered = Boolean(await onUpdateAvailable(res)); } catch (_) { delivered = false; }
          try { if (announced && delivered) announced.mark(res.latestVersion); } catch (_) {}
        }
      }
      return res;
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  function start() {
    if (timer) return;
    // Also on macOS now: .dmg and reveal copies are not removed by the zip-swap script; only copies older than a day go.
    try { cleanStaleUpdateCopies(); } catch (_) {}
    timer = setInterval(() => { runOnce(); }, Math.max(60000, Number(intervalMs) || 4 * 60 * 60 * 1000));
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    start,
    stop,
    runOnce,
    isRunning: () => !!timer,
    getLastResult: () => lastResult,
  };
}

module.exports = {
  LOCAL_SIGN_LINES,
  isStoreInstall,
  STORE_MANAGED_MESSAGE,
  TEST_BUILD_MESSAGE,
  LINUX_RELAUNCH_SCRIPT,
  makeSafeFetch,
  isStrictSemver,
  versionFromAssetName,
  isNewerVersion,
  isPrereleaseVersion,
  isAllowedUpdateUrl,
  stageVerifiedCopy,
  cleanStaleUpdateCopies,
  sha256File,
  pruneInstalledUpdates,
  verifyReleaseSignature,
  signedShaFor,
  DEFAULT_FEED_URL,
  DEFAULT_WEB_BASE,
  parseSemver,
  compareSemver,
  parseLatestYml,
  selectAssetForPlatform,
  detectLinuxInstallKind,
  runningMacBundle,
  parseSha256Sums,
  checkViaWebFallback,
  checkForUpdates,
  downloadAndVerifyUpdate,
  applyUpdate,
  countRunningWork,
  applyLinuxAppImageSwap,
  createUpdateScheduler,
  announcedVersionStore,
  updateNotifyWindowHooks,
  NO_BUILD_FOR_CPU,
};
