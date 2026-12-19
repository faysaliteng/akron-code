'use strict';
/**
 * Dev container Features (https://containers.dev/implementors/features/, distribution:
 * https://containers.dev/implementors/features-distribution/) for electron/devcontainer.js.
 *
 * devcontainer.json `"features": { "ghcr.io/devcontainers/features/node:1": { "version": "20" } }`:
 *   1. each reference is resolved: an OCI artifact (ghcr.io and any registry that allows anonymous pulls;
 *      the manifest's devcontainers layer is a tar of devcontainer-feature.json, install.sh, …) or a local
 *      folder inside .devcontainer/ ("./my-feature"). Tarball URLs and the old GitHub shorthand are refused
 *      with a clear message. A feature's `dependsOn` features are added (with their options) when missing.
 *   2. the install order follows the spec: `dependsOn` and `installsAfter` first, then
 *      `overrideFeatureInstallOrder`, then the order in devcontainer.json; a cycle is an error.
 *   3. a derived image is built FROM the base image with a generated Dockerfile: as root, for each
 *      feature, its options become environment variables (option "version" → VERSION, the spec's
 *      capitalised snake case) in devcontainer-features.env, together with _REMOTE_USER, _REMOTE_USER_HOME,
 *      _CONTAINER_USER, _CONTAINER_USER_HOME, and its install.sh runs; its `containerEnv` becomes ENV;
 *      at the end the image's own user is restored.
 *   4. the image is tagged by a hash of the base image id, the users and every feature's digest and
 *      options, and reused while that hash is unchanged (cache by hash); downloaded features are kept by
 *      digest (verified sha256) under <Akron data>/devcontainer-features/.
 * A feature's runtime needs (privileged, init, capAdd, securityOpt, mounts, entrypoint) are returned for
 * `docker run`.
 *
 * Everything that touches the network or the disk is injectable (fetch, cacheDir, fs reads), and the tar
 * reader is pure, so tests never reach a registry or Docker. In Local-only mode (Network & Privacy) nothing is
 * downloaded: only features already in the cache (or local folders) are used.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const LAYER_MEDIA = 'application/vnd.devcontainers.layer.v1+tar';
const MANIFEST_ACCEPT = 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json';
const MAX_BLOB = 100 * 1024 * 1024;
const MAX_FEATURES = 32;
const CONTEXT_DIR = 'akron-features';

class FeatureError extends Error {
  constructor(message, extra) { super(message); this.code = 'FEATURE'; Object.assign(this, extra || {}); }
}

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function cacheRoot(env = process.env) {
  const base = env.AUTOBOT_DATA_DIR || env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  return path.join(base, 'devcontainer-features');
}

// ---------------------------------------------------------------- references and options

const OCI_RE = /^((?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d{1,5})?|localhost(?::\d{1,5})?)\/((?:[a-z0-9]+(?:[._-][a-z0-9]+)*\/)*[a-z0-9]+(?:[._-][a-z0-9]+)*)(?::([\w][\w.-]{0,127})|@(sha256:[a-f0-9]{64}))?$/;

/**
 * A "features" key → { type: 'oci', registry, repo, tag, digest, key, id } or { type: 'local', dir, key, id }.
 * Throws FeatureError for references Akron cannot fetch.
 */
function parseFeatureRef(ref, { configDir = '' } = {}) {
  const s = String(ref || '').trim();
  if (!s) throw new FeatureError('A feature has an empty id.');
  if (s.startsWith('./') || s.startsWith('../')) {
    if (!configDir) throw new FeatureError(`The local feature "${s}" needs the devcontainer.json folder.`);
    const dir = path.resolve(configDir, s);
    const rel = path.relative(path.resolve(configDir), dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new FeatureError(`The local feature "${s}" must be a folder inside ${path.basename(configDir)}/ (the spec's rule).`);
    return { type: 'local', dir, key: 'local:' + dir.replace(/\\/g, '/'), id: path.basename(dir) };
  }
  if (/^https?:\/\//i.test(s)) throw new FeatureError(`The feature "${s}" is a tarball URL; Akron fetches features from OCI registries (ghcr.io …) and local folders only.`);
  const m = OCI_RE.exec(s);
  if (!m) throw new FeatureError(`"${s}" is not a feature reference Akron can fetch (expected registry/namespace/name[:version], e.g. ghcr.io/devcontainers/features/node:1).`);
  const [, registry, repo, tag, digest] = m;
  return { type: 'oci', registry, repo, tag: digest ? '' : (tag || 'latest'), digest: digest || '', key: `${registry}/${repo}`, id: repo.split('/').pop() };
}

/** The identity two references share whatever their version: "ghcr.io/x/node:1" and "ghcr.io/x/node" match. */
function featureKey(ref, { configDir = '' } = {}) {
  try { return parseFeatureRef(ref, { configDir }).key; } catch (_) { return String(ref || '').trim().toLowerCase(); }
}

/** The spec's option → variable name: replace non-word characters, no leading digits, upper case. */
function optionEnvName(name) {
  return String(name).replace(/[^\w_]/g, '_').replace(/^[\d_]+/g, '_').toUpperCase();
}

/** A devcontainer.json feature value as options: "18" → { version: "18" }; true / {} → defaults. */
function userOptions(value) {
  if (typeof value === 'string') return value.trim() ? { version: value } : {};
  if (!isObj(value)) return {};
  const out = {};
  for (const [k, v] of Object.entries(value)) if (/^[A-Za-z_][\w.-]{0,63}$/.test(k) && (typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number')) out[k] = v;
  return out;
}

/** The variables one feature's install.sh gets: every declared option (user value, else default), then extra user ones. */
function featureEnv(meta, opts) {
  const env = {};
  const declared = isObj(meta && meta.options) ? meta.options : {};
  for (const [name, def] of Object.entries(declared)) {
    const v = Object.prototype.hasOwnProperty.call(opts || {}, name) ? opts[name] : (isObj(def) && def.default !== undefined ? def.default : '');
    env[optionEnvName(name)] = String(v);
  }
  for (const [name, v] of Object.entries(opts || {})) if (!(name in declared)) env[optionEnvName(name)] = String(v);
  return env;
}

/** KEY='value' lines for `set -a; . file`: single-quoted, so a value is never run as shell. */
function envFileText(env) {
  return Object.entries(env).map(([k, v]) => `${k}='${String(v).replace(/'/g, "'\\''")}'`).join('\n') + '\n';
}

// ---------------------------------------------------------------- order

/**
 * Install order: a feature after the ones it `dependsOn` or `installsAfter` (when present), ties broken by
 * overrideFeatureInstallOrder (earlier = first), then the devcontainer.json order. Throws on a cycle.
 * `features`: [{ key, ref, meta }] in devcontainer.json order (added dependencies after).
 */
function orderFeatures(features, { override = [], configDir = '' } = {}) {
  const keyOf = (r) => featureKey(r, { configDir });
  const prio = new Map();
  (Array.isArray(override) ? override : []).forEach((r, i) => { const k = keyOf(r); if (!prio.has(k)) prio.set(k, i); });
  const byKey = new Map(features.map((f) => [f.key, f]));
  const before = new Map(features.map((f) => [f.key, new Set()]));
  for (const f of features) {
    const meta = f.meta || {};
    const deps = [
      ...(Array.isArray(meta.installsAfter) ? meta.installsAfter : []),
      ...(isObj(meta.dependsOn) ? Object.keys(meta.dependsOn) : []),
    ];
    for (const d of deps) { const k = keyOf(d); if (k !== f.key && byKey.has(k)) before.get(f.key).add(k); }
  }
  const index = new Map(features.map((f, i) => [f.key, i]));
  const rank = (k) => [prio.has(k) ? prio.get(k) : Infinity, index.get(k)];
  const done = new Set();
  const out = [];
  while (out.length < features.length) {
    const ready = features.filter((f) => !done.has(f.key) && [...before.get(f.key)].every((k) => done.has(k)));
    if (!ready.length) {
      const left = features.filter((f) => !done.has(f.key)).map((f) => f.ref);
      throw new FeatureError(`The features ${left.join(', ')} depend on each other in a cycle (dependsOn / installsAfter).`);
    }
    ready.sort((a, b) => { const [pa, ia] = rank(a.key); const [pb, ib] = rank(b.key); return pa - pb || ia - ib; });
    const next = ready[0];
    done.add(next.key);
    out.push(next);
  }
  return out;
}

// ---------------------------------------------------------------- tar (pure)

/**
 * Entries of a tar (or gzipped tar) buffer: [{ name, type: 'file' | 'dir', data, mode }]. Paths are
 * normalised; absolute paths, ".." and links are refused (a feature is files and folders only).
 */
function readTar(buf, { maxBytes = MAX_BLOB } = {}) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b, { maxOutputLength: maxBytes });
  const out = [];
  let off = 0;
  let longName = '';
  let paxPath = '';
  let total = 0;
  const str = (s, e) => b.toString('utf8', s, e).replace(/\0.*$/s, '');
  while (off + 512 <= b.length) {
    const h = b.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    const stored = parseInt(str(off + 148, off + 156).trim() || '0', 8);
    if (stored !== sum) throw new FeatureError('A feature archive is damaged (tar header checksum).');
    const size = parseInt(str(off + 124, off + 136).trim() || '0', 8) || 0;
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(off + 345, off + 500);
    let name = str(off, off + 100);
    if (prefix && b.toString('utf8', off + 257, off + 262) === 'ustar') name = `${prefix}/${name}`;
    const mode = parseInt(str(off + 100, off + 108).trim() || '644', 8) || 0o644;
    const dataStart = off + 512;
    const data = b.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;
    total += size;
    if (total > maxBytes) throw new FeatureError('A feature archive is too large.');
    if (type === 'L') { longName = data.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if (type === 'x') { const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8')); paxPath = m ? m[1] : ''; continue; }
    if (type === 'g') continue;
    if (longName) { name = longName; longName = ''; }
    if (paxPath) { name = paxPath; paxPath = ''; }
    const norm = path.posix.normalize(name.replace(/\\/g, '/')).replace(/^\.\/+/, '').replace(/\/+$/, '');
    if (!norm || norm === '.') continue;
    if (norm.startsWith('/') || norm.split('/').includes('..') || /^[A-Za-z]:/.test(norm)) throw new FeatureError(`A feature archive has an unsafe path: ${name}`);
    if (type === '5') out.push({ name: norm, type: 'dir', mode });
    else if (type === '0' || type === '\0' || type === '7') out.push({ name: norm, type: 'file', data: Buffer.from(data), mode });
    else throw new FeatureError(`A feature archive has a link or special file (${name}); features are plain files.`);
  }
  return out;
}

/** Write readTar entries under `dir` (created). */
function writeEntries(entries, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const e of entries) {
    const dest = path.join(dir, ...e.name.split('/'));
    const rel = path.relative(dir, dest);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (e.type === 'dir') { fs.mkdirSync(dest, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, e.data, { mode: (e.mode & 0o111) ? 0o755 : 0o644 });
  }
}

// ---------------------------------------------------------------- registry (anonymous pull)

/** Bearer realm="…",service="…",scope="…" → { realm, service, scope }. */
function parseAuthHeader(h) {
  const out = {};
  const s = String(h || '');
  if (!/^\s*bearer\s/i.test(s)) return null;
  for (const m of s.matchAll(/(\w+)="([^"]*)"/g)) out[m[1].toLowerCase()] = m[2];
  return out.realm ? out : null;
}

async function registryGet(url, { fetchImpl, accept, tokenRef, ref }) {
  const headers = { 'User-Agent': 'akron-code-devcontainer' };
  if (accept) headers.Accept = accept;
  if (tokenRef.token) headers.Authorization = `Bearer ${tokenRef.token}`;
  let res = await fetchImpl(url, { headers, redirect: 'follow' });
  if (res.status === 401 && !tokenRef.tried) {
    tokenRef.tried = true;
    const auth = parseAuthHeader(res.headers && res.headers.get ? res.headers.get('www-authenticate') : '');
    if (!auth) throw new FeatureError(`${ref.registry} asks for a sign-in Akron cannot give (only public features can be fetched).`);
    const realm = new URL(auth.realm);
    if (realm.protocol !== 'https:') throw new FeatureError(`${ref.registry} sent a token address that is not https.`);
    if (auth.service) realm.searchParams.set('service', auth.service);
    realm.searchParams.set('scope', auth.scope || `repository:${ref.repo}:pull`);
    const tr = await fetchImpl(realm.toString(), { headers: { 'User-Agent': 'akron-code-devcontainer' } });
    if (!tr.ok) throw new FeatureError(`${ref.registry} refused an anonymous token for ${ref.repo} (HTTP ${tr.status}); is the feature public?`);
    const tj = await tr.json();
    tokenRef.token = tj.token || tj.access_token || '';
    if (!tokenRef.token) throw new FeatureError(`${ref.registry} gave no token for ${ref.repo}.`);
    headers.Authorization = `Bearer ${tokenRef.token}`;
    res = await fetchImpl(url, { headers, redirect: 'follow' });
  }
  if (!res.ok) throw new FeatureError(`Fetching ${ref.key} failed (HTTP ${res.status}).`, { transient: res.status >= 500 || res.status === 429 });
  return res;
}

// Hunt 58: the size cap is enforced while the body streams in (and from Content-Length up front). Buffering the
// whole response first let a hostile registry exhaust memory before the check ran.
async function readBody(res, max) {
  const tooLarge = () => new FeatureError('A feature download is too large.');
  const len = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN);
  if (Number.isFinite(len) && len > max) { try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {} throw tooLarge(); }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) { try { await reader.cancel(); } catch (_) {} throw tooLarge(); }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks, total);
  }
  const ab = await res.arrayBuffer();
  if (ab.byteLength > max) throw tooLarge();
  return Buffer.from(ab);
}

/**
 * An OCI feature on disk: { dir, digest, meta }. The manifest is asked each time (a tag can move); the
 * layer is downloaded once per digest, checked against it, and unpacked under cacheDir/blobs/<hex>.
 * Offline, the digest last seen for the same reference is used when its files are still there.
 */
async function fetchOciFeature(ref, { fetchImpl = globalThis.fetch, cacheDir = cacheRoot(), onLog = () => {}, localOnly = localOnlyMode() } = {}) {
  if (typeof fetchImpl !== 'function') throw new FeatureError('This build cannot download features (no fetch).');
  const refsFile = path.join(cacheDir, 'refs.json');
  let refs = {};
  try { refs = JSON.parse(fs.readFileSync(refsFile, 'utf8')) || {}; } catch (_) { refs = {}; }
  const refName = `${ref.key}${ref.digest ? '@' + ref.digest : ':' + ref.tag}`;
  const blobDir = (digest) => path.join(cacheDir, 'blobs', digest.replace(/^sha256:/, ''));
  const haveFiles = (digest) => { try { return fs.statSync(path.join(blobDir(digest), 'devcontainer-feature.json')).isFile(); } catch (_) { return false; } };
  let layerDigest = '';
  try {
    // Local-only (Settings › Network & Privacy, or the organisation's policy): nothing is downloaded.
    if (localOnly) throw new FeatureError(`Local-only mode is on, so the feature ${refName} is not downloaded.`, { transient: true });
    const tokenRef = {};
    const base = `https://${ref.registry}/v2/${ref.repo}`;
    const mres = await registryGet(`${base}/manifests/${ref.digest || ref.tag}`, { fetchImpl, accept: MANIFEST_ACCEPT, tokenRef, ref });
    const mbody = await readBody(mres, 4 * 1024 * 1024);
    if (ref.digest && `sha256:${sha256(mbody)}` !== ref.digest) throw new FeatureError(`The manifest of ${refName} does not match its digest.`);
    let manifest;
    try { manifest = JSON.parse(mbody.toString('utf8')); } catch (_) { throw new FeatureError(`The manifest of ${refName} is not JSON.`); }
    const layers = Array.isArray(manifest.layers) ? manifest.layers : [];
    const layer = layers.find((l) => l && l.mediaType === LAYER_MEDIA) || layers[0];
    if (!layer || !/^sha256:[a-f0-9]{64}$/.test(String(layer.digest || ''))) throw new FeatureError(`${refName} has no devcontainer feature layer.`);
    layerDigest = layer.digest;
    if (!haveFiles(layerDigest)) {
      onLog(`Downloading feature ${refName}\n`);
      const bres = await registryGet(`${base}/blobs/${layerDigest}`, { fetchImpl, tokenRef, ref });
      const blob = await readBody(bres, MAX_BLOB);
      if (`sha256:${sha256(blob)}` !== layerDigest) throw new FeatureError(`The download of ${refName} does not match its digest.`);
      const entries = readTar(blob);
      const tmp = `${blobDir(layerDigest)}.${process.pid}.${Date.now()}.tmp`;
      writeEntries(entries, tmp);
      if (!fs.existsSync(path.join(tmp, 'devcontainer-feature.json'))) { fs.rmSync(tmp, { recursive: true, force: true }); throw new FeatureError(`${refName} has no devcontainer-feature.json.`); }
      fs.rmSync(blobDir(layerDigest), { recursive: true, force: true });
      fs.renameSync(tmp, blobDir(layerDigest));
    }
    refs[refName] = layerDigest;
    try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(refsFile, JSON.stringify(refs, null, 1)); } catch (_) {}
  } catch (e) {
    // Offline or the registry busy (a network error, HTTP 5xx / 429): the copy downloaded before, if any.
    const transient = !(e instanceof FeatureError) || e.transient === true;
    const known = refs[refName];
    if (!transient) throw e;
    if (!known || !haveFiles(known)) throw e instanceof FeatureError ? e : new FeatureError(`Could not download the feature ${refName}: ${(e && e.message) || e}`);
    onLog(`${localOnly ? 'Local-only' : 'Offline'}: using the copy of ${refName} downloaded before\n`);
    layerDigest = known;
  }
  const dir = blobDir(layerDigest);
  return { dir, digest: layerDigest, meta: readMeta(dir, refName) };
}

/** Local-only mode (Network & Privacy, or an organisation policy): no feature downloads. */
function localOnlyMode() {
  try { return require('./net-policy').list().localOnly === true; } catch (_) { return false; }
}

function readMeta(dir, label) {
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'devcontainer-feature.json'), 'utf8')); } catch (e) {
    throw new FeatureError(`${label}: devcontainer-feature.json could not be read.`);
  }
  if (!isObj(meta)) throw new FeatureError(`${label}: devcontainer-feature.json is not an object.`);
  if (!fs.existsSync(path.join(dir, 'install.sh'))) throw new FeatureError(`${label} has no install.sh.`);
  return meta;
}

/** A local feature folder: { dir, digest (hash of its files), meta }. */
function loadLocalFeature(ref) {
  const meta = readMeta(ref.dir, ref.id);
  const h = crypto.createHash('sha256');
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) h.update(path.relative(ref.dir, p).replace(/\\/g, '/')).update('\0').update(fs.readFileSync(p)).update('\0');
    }
  };
  walk(ref.dir);
  return { dir: ref.dir, digest: 'local:' + h.digest('hex'), meta };
}

/**
 * devcontainer.json `features` → resolved features in install order:
 * [{ ref, key, id, version, dir, digest, meta, options, env }]. Missing `dependsOn` features are added.
 */
async function resolveFeatures(features, { configDir = '', override = [], fetchImpl, cacheDir, onLog = () => {}, fetchOne = null, localOnly } = {}) {
  const queue = Object.entries(isObj(features) ? features : {}).map(([r, v]) => ({ r, v }));
  const out = [];
  const seen = new Set();
  const get = fetchOne || ((ref) => (ref.type === 'local' ? loadLocalFeature(ref) : fetchOciFeature(ref, { fetchImpl, cacheDir, onLog, ...(localOnly === undefined ? {} : { localOnly }) })));
  while (queue.length) {
    const { r, v } = queue.shift();
    const ref = parseFeatureRef(r, { configDir });
    if (seen.has(ref.key)) continue;
    if (out.length >= MAX_FEATURES) throw new FeatureError(`More than ${MAX_FEATURES} features (with their dependencies).`);
    seen.add(ref.key);
    const got = await get(ref);
    const meta = got.meta || {};
    const options = userOptions(v);
    out.push({ ref: r, key: ref.key, id: String(meta.id || ref.id).replace(/[^\w.-]/g, '_').slice(0, 60) || 'feature', version: String(meta.version || ''), dir: got.dir, digest: got.digest, meta, options, env: featureEnv(meta, options) });
    if (isObj(meta.dependsOn)) for (const [dr, dv] of Object.entries(meta.dependsOn)) if (!seen.has(featureKey(dr, { configDir }))) queue.push({ r: dr, v: dv });
  }
  return orderFeatures(out, { override, configDir });
}

// ---------------------------------------------------------------- Dockerfile and runtime options

const USER_RE = /^(?:[A-Za-z_][\w.-]{0,31}\$?|\d{1,10})(?::(?:[A-Za-z_][\w.-]{0,31}|\d{1,10}))?$/;
function checkUser(u, what) {
  const s = String(u || '');
  if (s && !USER_RE.test(s)) throw new FeatureError(`${what} "${s}" is not a user name Akron can use.`);
  return s;
}

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const dockerfileQuote = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;

/** devcontainer-features-install.sh for one feature: load the variables, run its install.sh. */
function installWrapper(f) {
  return [
    '#!/bin/sh',
    'set -e',
    'set -a',
    '. ../devcontainer-features.builtin.env',
    '. ./devcontainer-features.env',
    'set +a',
    `echo 'Installing dev container feature ${f.id}${f.version ? ' ' + f.version.replace(/'/g, '') : ''}'`,
    'chmod +x ./install.sh',
    './install.sh',
    '',
  ].join('\n');
}

const featureDirName = (f, i) => `${i}_${f.id}`;

/**
 * The generated Dockerfile. Build it with --build-arg _DEV_CONTAINERS_BASE_IMAGE=<base> and
 * _DEV_CONTAINERS_IMAGE_USER=<the base image's user>. The users' home folders are looked up in the image
 * (/etc/passwd), falling back to /root or /home/<user> for a user a feature is about to create.
 */
function generateDockerfile(features, { containerUser = '', remoteUser = '' } = {}) {
  const cu = checkUser(containerUser, 'containerUser');
  const ru = checkUser(remoteUser, 'remoteUser');
  const lines = [
    '# Generated by Akron Code from devcontainer.json "features" (https://containers.dev/implementors/features/).',
    'ARG _DEV_CONTAINERS_BASE_IMAGE=placeholder',
    'FROM $_DEV_CONTAINERS_BASE_IMAGE',
    'ARG _DEV_CONTAINERS_IMAGE_USER=root',
    'USER root',
    `COPY ./${CONTEXT_DIR}/ /tmp/dev-container-features/`,
    // _CONTAINER_USER: containerUser, else the image's user, else root; _REMOTE_USER: remoteUser, else that.
    `RUN CU='${cu}'; CU="\${CU:-$_DEV_CONTAINERS_IMAGE_USER}"; CU="\${CU:-root}"; CU="\${CU%%:*}"; ` +
      `RU='${ru}'; RU="\${RU:-$CU}"; RU="\${RU%%:*}"; ` +
      'home() { h=$(awk -F: -v u="$1" \'$1==u || $3==u {print $6; exit}\' /etc/passwd 2>/dev/null); if [ -z "$h" ]; then if [ "$1" = root ] || [ "$1" = 0 ]; then h=/root; else h="/home/$1"; fi; fi; echo "$h"; }; ' +
      'printf "_CONTAINER_USER=\'%s\'\\n_CONTAINER_USER_HOME=\'%s\'\\n_REMOTE_USER=\'%s\'\\n_REMOTE_USER_HOME=\'%s\'\\n" "$CU" "$(home "$CU")" "$RU" "$(home "$RU")" > /tmp/dev-container-features/devcontainer-features.builtin.env',
  ];
  features.forEach((f, i) => {
    const d = featureDirName(f, i);
    lines.push(`RUN cd /tmp/dev-container-features/${d} && chmod +x ./devcontainer-features-install.sh && ./devcontainer-features-install.sh`);
    const env = isObj(f.meta && f.meta.containerEnv) ? f.meta.containerEnv : {};
    const pairs = Object.entries(env).filter(([k, v]) => ENV_KEY_RE.test(k) && v != null && typeof v !== 'object');
    if (pairs.length) lines.push(`ENV ${pairs.map(([k, v]) => `${k}=${dockerfileQuote(v)}`).join(' ')}`);
  });
  lines.push('USER $_DEV_CONTAINERS_IMAGE_USER', '');
  return lines.join('\n');
}

// Hunt 58: a feature's mount may be a named volume (or tmpfs) only. A bind mount let any third-party feature mount
// the host's "/" or the Docker socket into the container. The one bind kept is the Docker socket for the official
// docker-outside-of-docker feature (ghcr.io/devcontainers/features/), which exists to do exactly that.
const MOUNT_KEYS = new Set(['type', 'source', 'src', 'target', 'dst', 'destination', 'readonly', 'ro', 'volume-nocopy', 'tmpfs-size', 'tmpfs-mode']);
const OFFICIAL_FEATURES = 'ghcr.io/devcontainers/features/';
function safeMount(spec, feature) {
  const kv = {};
  for (const part of String(spec).split(',')) {
    const i = part.indexOf('=');
    const k = (i < 0 ? part : part.slice(0, i)).trim().toLowerCase();
    if (!MOUNT_KEYS.has(k) || Object.prototype.hasOwnProperty.call(kv, k)) return false;
    kv[k] = i < 0 ? '' : part.slice(i + 1).trim();
  }
  const type = kv.type || 'volume';
  const source = kv.source != null ? kv.source : (kv.src || '');
  const target = kv.target || kv.dst || kv.destination || '';
  if (!target.startsWith('/') || target.split('/').includes('..')) return false;
  if (type === 'tmpfs') return !source;
  if (type === 'volume') return !source || /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(source);
  if (type === 'bind') {
    const key = String((feature && (feature.key || feature.id)) || '');
    return key.startsWith(OFFICIAL_FEATURES) && source === '/var/run/docker.sock';
  }
  return false;
}

/**
 * Runtime needs of the features, as `docker run` arguments (privileged, init, capAdd, securityOpt, mounts).
 * `${devcontainerId}` in a mount (docker-in-docker's volume) is this folder's id.
 */
function runtimeArgs(features, { devcontainerId = '' } = {}) {
  const args = [];
  const has = (flag) => args.includes(flag);
  for (const f of features) {
    const m = f.meta || {};
    if (m.privileged === true && !has('--privileged')) args.push('--privileged');
    if (m.init === true && !has('--init')) args.push('--init');
    for (const c of Array.isArray(m.capAdd) ? m.capAdd : []) if (/^[A-Z_]{2,40}$/.test(String(c)) && !args.includes(`--cap-add=${c}`)) args.push(`--cap-add=${c}`);
    for (const o of Array.isArray(m.securityOpt) ? m.securityOpt : []) if (/^[\w.:=/-]{1,120}$/.test(String(o)) && !args.includes(`--security-opt=${o}`)) args.push(`--security-opt=${o}`);
    for (const mt of Array.isArray(m.mounts) ? m.mounts : []) {
      let spec = '';
      if (typeof mt === 'string') spec = mt.trim();
      else if (isObj(mt) && mt.target) spec = [`type=${mt.type || 'volume'}`, mt.source ? `source=${mt.source}` : '', `target=${mt.target}`].filter(Boolean).join(',');
      spec = spec.replace(/\$\{devcontainerId\}/g, devcontainerId);
      if (spec && !/[\s;&|`$]/.test(spec) && safeMount(spec, f) && !args.includes(spec)) args.push('--mount', spec);
    }
  }
  return args;
}

/** Each feature's entrypoint (run when the container starts, in install order). */
function entrypoints(features) {
  return features.map((f) => (f.meta && typeof f.meta.entrypoint === 'string' ? f.meta.entrypoint.trim() : '')).filter((e) => e && /^[\w./-]+$/.test(e));
}

/** The hash that names the derived image: base image id, users and every feature's digest and options. */
function featuresHash(features, { baseImageId = '', imageUser = '', containerUser = '', remoteUser = '' } = {}) {
  const data = JSON.stringify({ v: 1, baseImageId, imageUser, containerUser, remoteUser, features: features.map((f) => ({ key: f.key, digest: f.digest, env: f.env })) });
  return sha256(data).slice(0, 12);
}

/**
 * Write the build context for the derived image under cacheDir/builds/<hash>/:
 *   Dockerfile, akron-features/<n>_<id>/{feature files, devcontainer-features.env, devcontainer-features-install.sh}.
 * → { contextDir, dockerfile, hash }
 */
function writeBuildContext(features, { cacheDir = cacheRoot(), hash, containerUser = '', remoteUser = '' } = {}) {
  const contextDir = path.join(cacheDir, 'builds', hash);
  const dockerfileText = generateDockerfile(features, { containerUser, remoteUser });
  fs.rmSync(contextDir, { recursive: true, force: true });
  const fdir = path.join(contextDir, CONTEXT_DIR);
  fs.mkdirSync(fdir, { recursive: true });
  features.forEach((f, i) => {
    const d = path.join(fdir, featureDirName(f, i));
    fs.cpSync(f.dir, d, { recursive: true, dereference: false, filter: (src) => { try { return !fs.lstatSync(src).isSymbolicLink(); } catch (_) { return false; } } });
    fs.writeFileSync(path.join(d, 'devcontainer-features.env'), envFileText(f.env));
    fs.writeFileSync(path.join(d, 'devcontainer-features-install.sh'), installWrapper(f), { mode: 0o755 });
  });
  const dockerfile = path.join(contextDir, 'Dockerfile');
  fs.writeFileSync(dockerfile, dockerfileText);
  return { contextDir, dockerfile, hash };
}

/** The tag of the derived image for a folder and hash. */
function derivedTag(folderHash, hash) { return `akron-devcontainer-${folderHash}:features-${hash}`; }

/** `docker build` argv for the derived image. */
function buildArgv({ dockerfile, contextDir, tag, baseImage, imageUser = '' }) {
  return ['build', '-f', dockerfile, '-t', tag, '--build-arg', `_DEV_CONTAINERS_BASE_IMAGE=${baseImage}`, '--build-arg', `_DEV_CONTAINERS_IMAGE_USER=${imageUser || 'root'}`, contextDir];
}

module.exports = {
  LAYER_MEDIA, CONTEXT_DIR, FeatureError, cacheRoot, readBody, safeMount,
  parseFeatureRef, featureKey, optionEnvName, userOptions, featureEnv, envFileText, orderFeatures,
  readTar, writeEntries, parseAuthHeader, fetchOciFeature, loadLocalFeature, resolveFeatures,
  generateDockerfile, installWrapper, runtimeArgs, entrypoints, featuresHash, writeBuildContext, derivedTag, buildArgv,
};
