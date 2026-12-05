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
    urls,
  };
}

function archMatchesAssetName(nameLower, platform, arch) {
  if (platform === 'linux') {
    if (arch === 'arm64') return nameLower.includes('arm64') || nameLower.includes('aarch64');
    return nameLower.includes('x86_64') || nameLower.includes('x64') || nameLower.includes('amd64');
  }
  if (arch === 'x64') {
    return nameLower.includes('x64') || (!nameLower.includes('arm64') && nameLower.includes('x86_64'));
  }
  return nameLower.includes(String(arch || '').toLowerCase());
}

function selectAssetForPlatform(assets = [], platform = process.platform, arch = process.arch, opts = {}) {
  const list = Array.isArray(assets) ? assets : [];
  const names = list.map((a) => ({ raw: a, name: String((a && a.name) || '').toLowerCase() }));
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
    installer = findBy((x) => x.name.endsWith('.exe') && x.name.includes('setup') && archMatchesAssetName(x.name, platform, arch))
      || findBy((x) => x.name.endsWith('.exe') && archMatchesAssetName(x.name, platform, arch) && !x.name.includes('portable'))
      || findBy((x) => x.name.endsWith('.exe') && x.name.includes('setup'))
      || findBy((x) => x.name.endsWith('.exe'));
  } else {
    const hasAppImage = Boolean(opts.appImagePath || process.env.APPIMAGE);
    installer = (hasAppImage
      ? (findBy((x) => x.name.endsWith('.appimage') && archMatchesAssetName(x.name, platform, arch))
        || findBy((x) => x.name.endsWith('.appimage')))
      : null)
      || findBy((x) => x.name.endsWith('.appimage') && archMatchesAssetName(x.name, platform, arch))
      || findBy((x) => x.name.endsWith('.tar.gz') && archMatchesAssetName(x.name, platform, arch))
      || findBy((x) => x.name.endsWith('.appimage'))
      || findBy((x) => x.name.endsWith('.tar.gz'));
  }
  const sumsAsset = findBy((x) => x.name === 'sha256sums.txt' || x.name.includes('sha256'));
  return { installer, sumsAsset };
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

  // 1. Resolve latest tag via HTML redirect (exempt from 60 req/hr REST API limit)
  let latestTag = '';
  try {
    const r = await fetchImpl(`${webBase}/releases/latest`, {
      method: 'HEAD',
      redirect: 'follow',
      headers: uaHdrs,
      signal: AbortSignal.timeout(10000),
    });
    const m = /\/releases\/tag\/(v?[\d.]+(?:-[\w.]+)?)/i.exec(String(r.url || ''));
    if (m) latestTag = m[1];
  } catch (_) {}

  // 2. Fetch latest-*.yml from `/releases/latest/download/`
  let ymlMeta = null;
  const ymlName = ymlFilenameForPlatform(platform);
  try {
    const yr = await fetchImpl(`${webBase}/releases/latest/download/${ymlName}`, {
      redirect: 'follow',
      headers: uaHdrs,
      signal: AbortSignal.timeout(10000),
    });
    if (yr.ok) ymlMeta = parseLatestYml(await yr.text());
  } catch (_) {}

  const latestVersion = String((ymlMeta && ymlMeta.version) || latestTag || '').replace(/^v/i, '');
  if (!latestVersion) return null;

  const syntheticAssets = buildFallbackReleaseAssets(latestVersion, webBase);
  if (ymlMeta) {
    const candidates = [ymlMeta.path, ...(ymlMeta.urls || [])].filter(Boolean);
    for (const cName of candidates) {
      const base = path.basename(cName);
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
    : (platform === 'darwin' && canWriteMacAppTarget('/Applications/Akron Code.app'));
  let { installer, sumsAsset } = selectAssetForPlatform(
    syntheticAssets,
    platform,
    arch,
    { preferZip: wantZip }
  );
  // Prefer existing asset by checking HEAD on the candidate URL
  if (installer) {
    try {
      const head = await fetchImpl(installer.browser_download_url, { method: 'HEAD', redirect: 'follow', headers: uaHdrs, signal: AbortSignal.timeout(8000) });
      if (!head.ok && platform === 'darwin') {
        const altExt = installer.name.endsWith('.zip') ? '.dmg' : '.zip';
        const alt = syntheticAssets.find((a) => a.name.endsWith(altExt) && archMatchesAssetName(a.name.toLowerCase(), platform, arch))
          || syntheticAssets.find((a) => a.name.endsWith(altExt));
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
    asset: installer ? {
      name: installer.name,
      size: installer.size || 0,
      downloadUrl: installer.browser_download_url,
    } : null,
    sumsUrl: sumsAsset ? sumsAsset.browser_download_url : `${webBase}/releases/download/v${latestVersion}/SHA256SUMS.txt`,
  };
}

async function checkForUpdates({
  currentVersion = '1.0.0',
  platform = process.platform,
  arch = process.arch,
  channel = 'stable',
  feedUrl = DEFAULT_FEED_URL,
  preferZip,
  headers = {},
  fetchImpl = global.fetch,
} = {}) {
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

    const payload = await res.json();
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
      : (platform === 'darwin' && canWriteMacAppTarget('/Applications/Akron Code.app'));
    const { installer, sumsAsset } = selectAssetForPlatform(rel.assets || [], platform, arch, {
      preferZip: wantZip,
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
} = {}) {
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
  let keepMap = null; // saves this release's map next to it (the base of the next update) and drops older installers
  if (delta) {
    const mapUrl = asset.downloadUrl + '.blockmap';
    if (isAllowedUpdateUrl(mapUrl, allowedOrigins)) newMap = await updateDelta.fetchBlockmap(mapUrl, { fetchImpl, headers });
    keepMap = () => {
      if (!newMap) return;
      try { fs.writeFileSync(finalPath + '.blockmap', newMap, { mode: 0o600 }); updateDelta.pruneOlder(destDir, safeName, versionFromAssetName, isNewerVersion); } catch (_) {}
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
      redirect: 'follow',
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
        if (!out.write(buf)) {
          await new Promise((r) => out.once('drain', r));
        }
        if (typeof onProgress === 'function') {
          onProgress({ received, total, percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0 });
        }
      }
    } finally {
      await new Promise((r) => out.end(r));
    }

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
  fs.copyFileSync(stagedPath, copy);
  if (sha256File(copy) !== want) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: 'The update file changed after it was verified, so it was not installed. Download it again.' };
  }
  return { ok: true, path: copy, dir };
}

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

function applyUpdate(stagedPath, opts = {}) {
  if (!stagedPath || !fs.existsSync(stagedPath)) {
    return { ok: false, error: 'Update file not found on disk' };
  }
  const platform = opts.platform || process.platform;
  const quitApp = typeof opts.quitApp === 'function' ? opts.quitApp : null;
  try {
    if (opts.expectSha256) {
      const copy = stageVerifiedCopy(stagedPath, opts.expectSha256);
      if (!copy.ok) return copy;
      stagedPath = copy.path;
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
          const sh = [
            'set -e',
            'sleep 1',
            'ditto -x -k "$2" "$1"',
            'APP_SRC=$(find "$1" -maxdepth 2 -name "Akron Code.app" -type d | head -n 1)',
            'if [ -n "$APP_SRC" ]; then',
            '  rm -rf "$3.bak" || true',
            '  if [ -d "$3" ]; then mv "$3" "$3.bak"; fi',
            '  ditto "$APP_SRC" "$3"',
            '  open -n "$3"',
            '  rm -rf "$3.bak" || true',
            'fi',
            'rm -rf "$1" || true',
          ].join('\n');
          spawn('/bin/zsh', ['-c', sh, 'akron-update', tmpExtract, stagedPath, targetApp], { detached: true, stdio: 'ignore' }).unref();
          if (quitApp) quitApp();
          return { ok: true, launched: targetApp, strategy: 'mac-zip-swap' };
        }
        // Reveal .zip in Finder rather than auto-unzipping beside updates/ (keeps single Spotlight app)
        spawn('open', ['-R', stagedPath], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true, launched: stagedPath, strategy: 'mac-reveal' };
      }
      spawn('open', [stagedPath], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, launched: stagedPath, strategy: 'mac-open' };
    } else if (platform === 'win32') {
      spawn(stagedPath, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
      if (quitApp) quitApp();
      return { ok: true, launched: stagedPath, strategy: 'win-nsis' };
    } else {
      if (/\.tar\.gz$/i.test(stagedPath)) {
        const unpackDir = path.join(path.dirname(stagedPath), 'unpacked');
        fs.mkdirSync(unpackDir, { recursive: true });
        spawn('tar', ['-xzf', stagedPath, '-C', unpackDir], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true, launched: unpackDir, strategy: 'linux-targz' };
      }
      const swapped = applyLinuxAppImageSwap(stagedPath, opts.appImagePath);
      if (swapped.swapped) {
        spawn(swapped.target, [], { detached: true, stdio: 'ignore' }).unref();
        if (quitApp) quitApp();
        return swapped;
      }
      fs.chmodSync(stagedPath, 0o755);
      spawn(stagedPath, [], { detached: true, stdio: 'ignore' }).unref();
      if (quitApp) quitApp();
    }
    return { ok: true, launched: stagedPath };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function createUpdateScheduler({
  intervalMs = 4 * 60 * 60 * 1000,
  checkFn = checkForUpdates,
  getOptions = () => ({}),
  onUpdateAvailable = () => {},
  shouldRun = () => true,
} = {}) {
  let timer = null;
  let lastResult = null;

  async function runOnce() {
    // Settings › Runtimes & Updates (automatic checks) and Network & Privacy can turn it off.
    try { if (!shouldRun()) return { ok: false, skipped: true }; } catch (_) {}
    try {
      const res = await checkFn(getOptions());
      lastResult = res;
      if (res && res.ok && res.updateAvailable) {
        onUpdateAvailable(res);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  function start() {
    if (timer) return;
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
  versionFromAssetName,
  isNewerVersion,
  isPrereleaseVersion,
  isAllowedUpdateUrl,
  stageVerifiedCopy,
  sha256File,
  verifyReleaseSignature,
  signedShaFor,
  DEFAULT_FEED_URL,
  DEFAULT_WEB_BASE,
  parseSemver,
  compareSemver,
  parseLatestYml,
  selectAssetForPlatform,
  parseSha256Sums,
  checkViaWebFallback,
  checkForUpdates,
  downloadAndVerifyUpdate,
  applyUpdate,
  applyLinuxAppImageSwap,
  createUpdateScheduler,
};
