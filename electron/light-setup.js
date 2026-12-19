'use strict';
// Item 79d/79e/79f: "Setting up Akron" — the light build's first-launch download of everything the full
// installer carries (agent CLIs, Node / Git / Python, language servers, skills, plugins, Akron Tiny, the
// default settings, and the protected core).
//
//   1. register this computer's public keys (device-keys.js) with akroncode.dev,
//   2. fetch the signed manifest for this device, platform and architecture (signed request, 79e),
//      refuse it unless it is signed, for this device, unexpired and not older than the last one (79f),
//   3. download only the packages whose hash changed, in parallel, resumable (HTTP Range into a .part file),
//   4. check each file's size and SHA-256 against the signed manifest, and a protected package's own
//      signature, then fetch its device grant,
//   5. install next to the previous version and switch over only after every check passed: a package that
//      fails is never used and the previous one stays.
// Offline or blocked: the error says so, what is installed keeps working, and a retry resumes.
// Pure Node (no electron import); the IPC side is electron/ipc/ipc-light-setup.js.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const pc = require('./pkg-crypto');
const { packagesRoot } = require('./light-build');

const CONCURRENCY = 3;
const TOKEN_KEY = 'akron:account-token';

function platformArch(platform = process.platform, arch = process.arch) { return { platform, arch }; }

function createLightSetup(opts = {}) {
  const o = {
    root: opts.root || packagesRoot(),
    // Where Akron's settings live (~/.autobot): the defaults package fills in what the user has not set.
    dataDir: opts.dataDir || path.dirname(opts.root || packagesRoot()),
    apiBase: opts.apiBase || (() => String(process.env.AKRON_ACCOUNT_API || 'https://akroncode.dev').replace(/\/$/, '')),
    fetch: opts.fetch || ((...a) => globalThis.fetch(...a)),
    getToken: opts.getToken || (() => { try { return require('./secretstore').get(TOKEN_KEY) || ''; } catch (_) { return ''; } }),
    deviceId: opts.deviceId || (() => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(packagesRoot()), 'account.json'), 'utf8')).deviceId || ''; } catch (_) { return ''; } }),
    keys: opts.keys || require('./device-keys'),
    trustedKeys: opts.trustedKeys || (() => require('./protected-core').trustedKeys()),
    version: opts.version || '0.0.0',
    channel: opts.channel || 'stable',
    ...platformArch(opts.platform, opts.arch),
    onEvent: typeof opts.onEvent === 'function' ? opts.onEvent : () => {},
    // Settings › Network & Privacy: "Light installer package downloads" can be switched off (or Local-only).
    netAllowed: opts.netAllowed || (() => require('./net-policy').allowed('lightPackages')),
  };
  const stateFile = path.join(o.root, 'state.json');
  let running = null;
  let abort = null;
  let progress = {};
  let last = { phase: 'idle', error: '', code: '' };

  function readState() { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch (_) { return {}; } }
  function writeState(s) {
    fs.mkdirSync(o.root, { recursive: true });
    const tmp = stateFile + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, stateFile);
  }
  const emit = (ev) => { try { o.onEvent(ev); } catch (_) {} };
  function setPkg(id, patch) { progress[id] = { ...(progress[id] || { id }), ...patch }; emit({ type: 'package', pkg: progress[id] }); }

  const ua = () => `AkronCode/${o.version}`;
  async function api(method, pathname, body) {
    const token = o.getToken();
    if (!token) { const e = new Error('Sign in to your Akron account first.'); e.code = 'signed-out'; throw e; }
    const bodyText = body ? JSON.stringify(body) : undefined;
    let r;
    try {
      r = await o.fetch(o.apiBase() + pathname, {
        method,
        headers: { 'user-agent': ua(), authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}), ...o.keys.signedHeaders({ method, path: pathname, body: body || '' }) },
        body: bodyText,
        signal: abort ? abort.signal : undefined,
      });
    } catch (e) { throw netError(e); }
    let j = null;
    try { j = await r.json(); } catch (_) { j = null; }
    if (!r.ok) {
      const e = new Error((j && j.message) || `akroncode.dev answered ${r.status}${j && j.error ? ` (${j.error})` : ''}`);
      e.code = (j && j.error) || `http_${r.status}`; e.status = r.status;
      throw e;
    }
    return j || {};
  }
  function netError(e) {
    if (e && e.name === 'AbortError') { const x = new Error('Paused.'); x.code = 'paused'; return x; }
    const x = new Error("Can't reach akroncode.dev. Check your connection; the download resumes when you retry.");
    x.code = 'offline';
    return x;
  }

  async function registerKeys() {
    const pub = o.keys.publicKeys();
    return api('POST', '/api/app/device-keys', { x25519: pub.x25519, ed25519: pub.ed25519 });
  }

  async function fetchManifest() {
    const q = new URLSearchParams({ channel: o.channel, platform: o.platform, arch: o.arch }).toString();
    const j = await api('GET', `/api/app/packages/manifest?${q}`);
    const st = readState();
    return pc.checkManifest(j.manifest, { keys: o.trustedKeys(), did: o.deviceId(), platform: o.platform, arch: o.arch, lastSeq: st.seq || 0 });
  }

  /** Packages whose hash differs from what is installed (79f: only changed packages download). */
  function plan(manifest, st = readState()) {
    const inst = st.installed || {};
    return manifest.packages.filter((p) => !inst[p.id] || inst[p.id].sha256 !== p.sha256);
  }

  async function download(p) {
    const dir = path.join(o.root, '.downloads');
    await fsp.mkdir(dir, { recursive: true });
    const part = path.join(dir, p.sha256 + '.part');
    let have = 0;
    try { have = (await fsp.stat(part)).size; } catch (_) { have = 0; }
    if (have > p.size) { await fsp.rm(part, { force: true }); have = 0; }
    if (have < p.size || p.size === 0) {
      const url = /^https?:/.test(p.url) ? p.url : o.apiBase() + p.url;
      let r;
      try {
        r = await o.fetch(url, { headers: { 'user-agent': ua(), ...(have ? { range: `bytes=${have}-` } : {}) }, signal: abort ? abort.signal : undefined });
      } catch (e) { throw netError(e); }
      if (r.status === 200 && have) { have = 0; await fsp.rm(part, { force: true }); }
      else if (!(r.status === 200 || r.status === 206)) { const e = new Error(`Download of ${p.id} refused (${r.status}).`); e.code = r.status === 429 ? 'daily_limit' : `http_${r.status}`; throw e; }
      const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
      // Hunt 57: a write error (disk full, a folder that cannot be written) must reject the download with a
      // clear message, not crash main as an unhandled 'error' or leave the 'drain' wait pending forever.
      let writeErr = null;
      const diskError = (e) => Object.assign(new Error(`Can't write ${p.id} to disk (${(e && e.code) || (e && e.message) || 'write failed'}).`), { code: 'disk' });
      out.on('error', (e) => { writeErr = writeErr || e; });
      const drained = () => new Promise((res, rej) => {
        if (writeErr) { rej(writeErr); return; }
        const cleanup = () => { out.off('drain', onDrain); out.off('error', onErr); };
        const onDrain = () => { cleanup(); res(); };
        const onErr = (e) => { cleanup(); rej(e); };
        out.once('drain', onDrain); out.once('error', onErr);
      });
      const started = Date.now();
      let got = have;
      try {
        const reader = r.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          got += value.length;
          if (got > p.size) throw Object.assign(new Error(`${p.id} is larger than the manifest says.`), { code: 'bad_size' });
          if (writeErr) throw writeErr;
          if (!out.write(Buffer.from(value))) await drained();
          const secs = Math.max(0.001, (Date.now() - started) / 1000);
          setPkg(p.id, { state: 'downloading', received: got, size: p.size, speed: Math.round((got - have) / secs) });
        }
      } catch (e) {
        if (!out.destroyed) await new Promise((res) => out.end(res));
        if (writeErr) throw diskError(writeErr);
        if (e && e.code) throw e;
        throw netError(e);
      }
      try {
        await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())));
      } catch (e) { throw diskError(e); }
      if (writeErr) throw diskError(writeErr);
    }
    setPkg(p.id, { state: 'verifying' });
    const buf = await fsp.readFile(part);
    if (buf.length !== Number(p.size) || pc.sha256(buf) !== p.sha256) {
      await fsp.rm(part, { force: true }); // never used; the next try starts clean
      const e = new Error(`${p.id} failed its SHA-256 check and was not used.`); e.code = 'bad_hash'; throw e;
    }
    return { part, buf };
  }

  function extractZip(buf, dest) {
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(buf);
    const base = path.resolve(dest) + path.sep;
    for (const ent of zip.getEntries()) {
      const target = path.resolve(dest, ent.entryName);
      if (!target.startsWith(base)) throw Object.assign(new Error('package: unsafe path in archive'), { code: 'bad_archive' });
      if (ent.isDirectory) { fs.mkdirSync(target, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, ent.getData());
      const mode = (ent.attr >>> 16) & 0o777;
      if (mode & 0o111) { try { fs.chmodSync(target, mode); } catch (_) {} }
    }
  }

  const defaultsName = (p) => String((p.install && p.install.name) || p.file || p.id).replace(/[^\w.+-]/g, '_');

  async function installOne(p, manifest) {
    setPkg(p.id, { state: 'queued', size: p.size, received: 0, kind: p.kind, version: p.version, label: p.label || p.id });
    const { part, buf } = await download(p);
    const kind = String(p.kind || 'misc').replace(/[^a-z0-9_-]/g, '') || 'misc';
    const vdir = path.join(o.root, kind, p.id, p.version);
    const staging = vdir + '.staging-' + crypto.randomBytes(4).toString('hex');
    await fsp.rm(staging, { recursive: true, force: true });
    await fsp.mkdir(staging, { recursive: true });
    const entry = { id: p.id, kind, version: p.version, sha256: p.sha256, dir: vdir };
    try {
      setPkg(p.id, { state: 'installing' });
      if (p.protected) {
        const keys = o.trustedKeys();
        const header = pc.verifyPackage(buf, keys);
        if (header.id !== p.id || header.version !== p.version) throw Object.assign(new Error(`${p.id}: package does not match the manifest.`), { code: 'bad_package' });
        const g = await api('POST', '/api/app/packages/grant', { id: p.id, version: p.version, fileSha256: p.sha256 });
        pc.checkGrant(g.grant, { keys, did: manifest.did, id: p.id, version: p.version, fileSha256: p.sha256 });
        await fsp.writeFile(path.join(staging, 'package.akpkg'), buf);
        await fsp.writeFile(path.join(staging, 'grant.txt'), g.grant, { mode: 0o600 });
        entry.file = path.join(vdir, 'package.akpkg');
        entry.grantFile = path.join(vdir, 'grant.txt');
        entry.protected = true;
      } else if ((p.install && p.install.type) === 'zip') {
        extractZip(buf, staging);
      } else {
        await fsp.writeFile(path.join(staging, defaultsName(p)), buf);
      }
      if (kind === 'defaults') {
        // Checked like the rest (signed manifest, size, SHA-256); must be a defaults document before it is kept.
        let doc = null;
        try { doc = JSON.parse(await fsp.readFile(path.join(staging, defaultsName(p)), 'utf8')); } catch (_) { doc = null; }
        if (!doc || doc.format !== 'akron-defaults-v1') throw Object.assign(new Error(`${p.id}: not a defaults package.`), { code: 'bad_package' });
        entry.defaultsFile = path.join(vdir, defaultsName(p));
      }
      await fsp.writeFile(path.join(staging, 'VERSION'), p.version + '\n');
      await fsp.rm(vdir, { recursive: true, force: true });
      await fsp.rename(staging, vdir);
      await fsp.writeFile(path.join(path.dirname(vdir), 'current.ptr'), p.version + '\n');
    } catch (e) {
      await fsp.rm(staging, { recursive: true, force: true });
      throw e;
    }
    await fsp.rm(part, { force: true });
    if (entry.defaultsFile) {
      // Fills only the settings this user has not set (electron/light-defaults.js).
      const r = require('./light-defaults').applyDefaultsPackage(o.dataDir, JSON.parse(await fsp.readFile(entry.defaultsFile, 'utf8')));
      entry.defaultsApplied = r;
      emit({ type: 'defaults', applied: r.applied, added: r.added });
    }
    const st = readState();
    st.installed = { ...(st.installed || {}), [p.id]: { ...entry, installedAt: Date.now() } };
    writeState(st);
    setPkg(p.id, { state: 'done', received: p.size });
  }

  async function runOnce() {
    progress = {};
    abort = new AbortController();
    last = { phase: 'checking', error: '', code: '' };
    emit({ type: 'phase', phase: 'checking' });
    try {
      if (!o.netAllowed()) {
        const e = new Error(require('./net-policy').offMessage('lightPackages') + ' Turn it on to finish setting up Akron.');
        e.code = 'blocked';
        throw e;
      }
      await registerKeys();
      const manifest = await fetchManifest();
      const todo = plan(manifest);
      for (const p of todo) setPkg(p.id, { state: 'queued', size: p.size, received: 0, kind: p.kind, version: p.version, label: p.label || p.id });
      last = { phase: 'downloading', error: '', code: '' };
      emit({ type: 'phase', phase: 'downloading', total: todo.length });
      const failures = [];
      let next = 0;
      const worker = async () => {
        while (next < todo.length) {
          const p = todo[next++];
          try { await installOne(p, manifest); } catch (e) {
            setPkg(p.id, { state: 'error', error: e.message, code: e.code || '' });
            failures.push(e);
            if (e.code === 'offline' || e.code === 'paused') { next = todo.length; }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length || 1) }, worker));
      if (failures.length) {
        const f = failures.find((e) => e.code === 'paused') || failures.find((e) => e.code === 'offline') || failures[0];
        last = { phase: f.code === 'paused' ? 'paused' : 'error', error: f.message, code: f.code || 'failed' };
      } else {
        const st = readState();
        st.seq = Number(manifest.seq) || 0;
        st.checkedAt = Date.now();
        st.complete = true;
        st.required = manifest.packages.map((p) => p.id);
        writeState(st);
        last = { phase: 'done', error: '', code: '' };
      }
    } catch (e) {
      last = { phase: e.code === 'paused' ? 'paused' : 'error', error: e.message, code: e.code || 'failed' };
    } finally { abort = null; }
    emit({ type: 'phase', ...last });
    return status();
  }

  function start() { if (!running) running = runOnce().finally(() => { running = null; }); return running; }
  function pause() { if (abort) abort.abort(); return status(); }
  function status() {
    const st = readState();
    const required = st.required || [];
    const installed = st.installed || {};
    return {
      phase: running && last.phase === 'idle' ? 'checking' : last.phase,
      error: last.error, code: last.code,
      complete: Boolean(st.complete) && required.every((id) => installed[id]),
      packages: Object.values(progress),
      installed: Object.values(installed).map(({ id, kind, version }) => ({ id, kind, version })),
    };
  }
  /** Protected packages for protected-core.unlockInstalled(). */
  function installedCore() { return Object.values(readState().installed || {}).filter((p) => p.protected && p.file && p.grantFile); }
  /** The current folder of an installed package, or ''. */
  function currentDir(kind, id) {
    try {
      const v = fs.readFileSync(path.join(o.root, kind, id, 'current.ptr'), 'utf8').trim();
      const d = path.join(o.root, kind, id, v);
      return v && fs.existsSync(d) ? d : '';
    } catch (_) { return ''; }
  }

  return { start, pause, retry: start, status, plan, fetchManifest, registerKeys, installedCore, currentDir, readState, _downloadForTest: download };
}

module.exports = { createLightSetup, CONCURRENCY };
