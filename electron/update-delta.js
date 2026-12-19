'use strict';
/**
 * Item 80 (d): an update downloads only the parts of the installer that changed.
 *
 * Every release carries `<installer>.blockmap` (scripts/release/make-blockmaps.js: electron-builder's
 * content-defined chunks, gzip JSON version 2). The updater keeps the installer it downloaded last time
 * and that installer's blockmap in its updates folder. For the next release it compares the two maps:
 * a chunk the old installer already has (same hash, same size) is copied from it, every other run of
 * chunks is fetched from akroncode.dev with an HTTP Range request. The result is checked against the
 * signed checksum list exactly like a full download (electron/updater.js), so a wrong map, a changed
 * old file or a server that answers a range wrongly can only cost a full download, never a bad install.
 *
 * Pure Node (fs, zlib, crypto); `fetchImpl` is injected, so it is tested without a network.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MAX_BLOCKMAP_BYTES = 32 * 1024 * 1024;       // gzip'd; a 1.3 GB zip has a ~2 MB map
const MAX_BLOCKMAP_JSON = 128 * 1024 * 1024;
const MERGE_GAP = 64 * 1024;                        // fetch a small kept run instead of one more request
const MAX_REQUESTS = 400;                           // more ranges than this: widen the gap, then give up
const WORTH_IT = 0.85;                              // a delta that saves under 15% is not worth the risk

/** Parse a blockmap (gzip'd JSON) into blocks with absolute offsets; throws on anything malformed. */
function parseBlockmap(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length || buf.length > MAX_BLOCKMAP_BYTES) throw new Error('blockmap: bad size');
  const json = JSON.parse(zlib.gunzipSync(buf, { maxOutputLength: MAX_BLOCKMAP_JSON }).toString('utf8'));
  if (!json || String(json.version) !== '2' || !Array.isArray(json.files) || !json.files.length) throw new Error('blockmap: not version 2');
  const blocks = [];
  let end = 0;
  for (const f of json.files) {
    const sums = f && f.checksums; const sizes = f && f.sizes;
    if (!Array.isArray(sums) || !Array.isArray(sizes) || sums.length !== sizes.length) throw new Error('blockmap: checksums and sizes differ');
    let off = Number(f.offset) || 0;
    if (!Number.isSafeInteger(off) || off < end) throw new Error('blockmap: files overlap');
    for (let i = 0; i < sums.length; i++) {
      const size = sizes[i];
      if (!Number.isSafeInteger(size) || size <= 0 || typeof sums[i] !== 'string' || !sums[i]) throw new Error('blockmap: bad block');
      blocks.push({ hash: sums[i], size, offset: off });
      off += size;
    }
    end = off;
  }
  return { blocks, total: end };
}

/**
 * What to copy from the old installer and what to fetch, in the new file's order.
 * ops: { type: 'copy', from, size } (offset in the old file) | { type: 'fetch', start, size } (offset in the new file).
 */
function planDelta(oldMap, newMap, { mergeGap = MERGE_GAP, maxRequests = MAX_REQUESTS } = {}) {
  const have = new Map();
  for (const b of oldMap.blocks) {
    const k = b.hash + ':' + b.size;
    if (!have.has(k)) have.set(k, b.offset);
  }
  const raw = newMap.blocks.map((b) => {
    const from = have.get(b.hash + ':' + b.size);
    return from === undefined ? { type: 'fetch', start: b.offset, size: b.size } : { type: 'copy', from, size: b.size, at: b.offset };
  });
  for (let gap = mergeGap; ; gap *= 4) {
    // A short kept run between two fetched runs is fetched too (one request instead of two).
    const ops = [];
    for (let i = 0; i < raw.length; i++) {
      const op = raw[i];
      const prev = ops[ops.length - 1];
      if (op.type === 'copy' && prev && prev.type === 'fetch') {
        let j = i; let run = 0;
        while (j < raw.length && raw[j].type === 'copy') { run += raw[j].size; j++; }
        if (j < raw.length && run <= gap) { prev.size += run; i = j - 1; continue; }
      }
      if (prev && prev.type === op.type) {
        if (op.type === 'fetch' && prev.start + prev.size === op.start) { prev.size += op.size; continue; }
        if (op.type === 'copy' && prev.from + prev.size === op.from) { prev.size += op.size; continue; }
      }
      ops.push(op.type === 'fetch' ? { type: 'fetch', start: op.start, size: op.size } : { type: 'copy', from: op.from, size: op.size });
    }
    const requests = ops.filter((o) => o.type === 'fetch').length;
    if (requests <= maxRequests || gap > newMap.total) {
      const fetchBytes = ops.reduce((a, o) => a + (o.type === 'fetch' ? o.size : 0), 0);
      return { ops, requests, fetchBytes, copyBytes: newMap.total - fetchBytes, total: newMap.total };
    }
  }
}

/** True when the plan is worth doing instead of a full download. */
function worthIt(plan) {
  return !!plan && plan.total > 0 && plan.requests <= MAX_REQUESTS && plan.fetchBytes < plan.total * WORTH_IT;
}

/**
 * The installer from an earlier update that can serve as the base: same name except the version, an older
 * version than `newName`, with its own `.blockmap` beside it. The newest such file wins; null when none.
 */
function findBase(dir, newName, versionOf, isNewer) {
  const v = versionOf(newName);
  if (!v) return null;
  const i = newName.indexOf(v);
  const head = newName.slice(0, i); const tail = newName.slice(i + v.length);
  let best = null;
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return null; }
  for (const n of names) {
    if (n === newName || !n.startsWith(head) || !n.endsWith(tail) || n.length <= head.length + tail.length) continue;
    const ov = n.slice(head.length, n.length - tail.length);
    if (versionOf(n) !== ov || !isNewer(v, ov)) continue;
    if (!fs.existsSync(path.join(dir, n + '.blockmap'))) continue;
    if (!best || isNewer(ov, best.version)) best = { name: n, version: ov, path: path.join(dir, n), mapPath: path.join(dir, n + '.blockmap') };
  }
  return best;
}

/** Older installers of the same kind (and their maps) once a newer one is verified: they are 0.5–1.4 GB each. */
function pruneOlder(dir, keepName, versionOf, isNewer) {
  const v = versionOf(keepName);
  if (!v) return [];
  const i = keepName.indexOf(v);
  const head = keepName.slice(0, i); const tail = keepName.slice(i + v.length);
  const removed = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return removed; }
  for (const n of names) {
    const base = n.endsWith('.blockmap') ? n.slice(0, -'.blockmap'.length) : n;
    if (base === keepName || !base.startsWith(head) || !base.endsWith(tail) || base.length <= head.length + tail.length) continue;
    const ov = base.slice(head.length, base.length - tail.length);
    if (versionOf(base) !== ov || !isNewer(v, ov)) continue;
    try { fs.unlinkSync(path.join(dir, n)); removed.push(n); } catch (_) {}
  }
  return removed;
}

/** Close an answer the delta path will not read (a full 200 body to a Range request is the whole installer). */
function discard(res) {
  try { if (res && res.body && !res.body.locked) res.body.cancel().catch(() => {}); } catch (_) {}
}

async function readRange(res, size, onBytes) {
  if (!res || res.status !== 206 || !res.body) { discard(res); throw new Error('the server did not send a part of the file (HTTP ' + (res && res.status) + ')'); }
  const chunks = []; let got = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const b = Buffer.from(value);
    got += b.length;
    if (got > size) { try { reader.cancel(); } catch (_) {} throw new Error('the server sent more than the part asked for'); }
    chunks.push(b);
    if (onBytes) onBytes(b.length);
  }
  if (got !== size) throw new Error('the server sent ' + got + ' of ' + size + ' bytes');
  return Buffer.concat(chunks, got);
}

/**
 * Build the new installer at `outFile` from `baseFile` + ranges of `url`, in order, hashing as it goes.
 * Resolves { sha256, bytes, fetched }; throws on any problem (the caller then downloads the whole file).
 */
async function assemble({ url, baseFile, plan, outFile, fetchImpl, headers = {}, onProgress, signal }) {
  const fd = fs.openSync(baseFile, 'r');
  let out;
  try { out = fs.createWriteStream(outFile, { mode: 0o600 }); } catch (e) { fs.closeSync(fd); throw e; }
  // A write error (disk full, locked file) must reject, not leave 'drain' pending forever.
  let writeErr = null;
  out.on('error', (err) => { writeErr = writeErr || err; });
  const hash = crypto.createHash('sha256');
  let written = 0; let fetched = 0;
  const report = () => { if (typeof onProgress === 'function') onProgress({ received: written, total: plan.total, fetched, percent: plan.total ? Math.min(100, Math.round((written / plan.total) * 100)) : 0, delta: true }); };
  const put = async (buf) => {
    if (signal && signal.aborted) throw (signal.reason || new Error('aborted'));
    if (writeErr) throw writeErr;
    hash.update(buf); written += buf.length;
    if (!out.write(buf)) {
      await new Promise((resolve, reject) => {
        if (writeErr) { reject(writeErr); return; }
        const cleanup = () => { out.off('drain', onDrain); out.off('error', onErr); if (signal) signal.removeEventListener('abort', onAbort); };
        const onDrain = () => { cleanup(); resolve(); };
        const onErr = (err) => { cleanup(); reject(err); };
        const onAbort = () => { cleanup(); reject(signal.reason || new Error('aborted')); };
        out.once('drain', onDrain); out.once('error', onErr);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  };
  let ok = false;
  try {
    const step = 4 * 1024 * 1024;
    const tmp = Buffer.allocUnsafe(step);
    for (const op of plan.ops) {
      if (op.type === 'copy') {
        for (let done = 0; done < op.size;) {
          const n = fs.readSync(fd, tmp, 0, Math.min(step, op.size - done), op.from + done);
          if (n <= 0) throw new Error('the earlier update file is shorter than its map');
          await put(Buffer.from(tmp.subarray(0, n)));
          done += n;
        }
      } else {
        const end = op.start + op.size - 1;
        const res = await fetchImpl(url, { headers: { 'User-Agent': 'Akron-Code-Updater/1.5', ...headers, Accept: 'application/octet-stream', Range: `bytes=${op.start}-${end}` }, redirect: 'follow', signal });
        const cr = String((res && res.headers && res.headers.get && res.headers.get('content-range')) || '');
        if (!new RegExp(`^bytes ${op.start}-${end}/(\\d+|\\*)$`).test(cr)) { discard(res); throw new Error('the server answered the part request with another range'); }
        const buf = await readRange(res, op.size, (n) => { fetched += n; });
        await put(buf);
      }
      report();
    }
    ok = true;
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    if (!ok) {
      // Failed or aborted: do not wait for a stream that may never flush; drop it and the partial file.
      try { out.destroy(); } catch (_) {}
      try { fs.unlinkSync(outFile); } catch (_) {}
    } else {
      await new Promise((r) => { if (writeErr || out.destroyed) { r(); return; } out.once('error', () => r()); out.end(r); });
    }
  }
  if (writeErr) throw new Error('Could not save the update file: ' + (writeErr.message || writeErr));
  if (written !== plan.total) throw new Error('the rebuilt update has the wrong size');
  return { sha256: hash.digest('hex').toLowerCase(), bytes: written, fetched };
}

/** Fetch `<url>.blockmap` (small, capped); null when there is none or it does not parse. */
async function fetchBlockmap(url, { fetchImpl, headers = {}, timeoutMs = 20000 } = {}) {
  try {
    const r = await fetchImpl(url, { headers: { 'User-Agent': 'Akron-Code-Updater/1.5', ...headers }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (!r || !r.ok) return null;
    if (Number(r.headers && r.headers.get && r.headers.get('content-length')) > MAX_BLOCKMAP_BYTES) { discard(r); return null; }
    // Hunt 58: the body was read whole with arrayBuffer(), so a chunked answer with no length header was
    // buffered without limit. It is streamed now and dropped as soon as it passes the cap.
    let buf;
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader();
      const parts = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BLOCKMAP_BYTES) { try { await reader.cancel(); } catch (_) {} return null; }
        parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      buf = Buffer.concat(parts, total);
    } else {
      buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_BLOCKMAP_BYTES) return null;
    }
    parseBlockmap(buf);
    return buf;
  } catch (_) {
    return null;
  }
}

module.exports = { parseBlockmap, planDelta, worthIt, findBase, pruneOlder, assemble, fetchBlockmap, MAX_BLOCKMAP_BYTES, MERGE_GAP, MAX_REQUESTS, WORTH_IT };
