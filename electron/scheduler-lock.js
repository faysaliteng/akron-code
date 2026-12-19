'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LEASE_FILENAME = 'scheduler.lock.json';
const DEFAULT_STALE_MS = 25_000;

function leasePathFor(dataDir) {
  return path.join(String(dataDir || '.'), LEASE_FILENAME);
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function readSchedulerLease(dataDir) {
  const lp = leasePathFor(dataDir);
  try {
    if (!fs.existsSync(lp)) return null;
    const raw = fs.readFileSync(lp, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function writeLeaseAtomic(lp, lease) {
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  const tmp = `${lp}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(lease, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, lp);
}

function isLeaseActiveForOther(lease, { owner, pid, staleMs = DEFAULT_STALE_MS, now = Date.now() }) {
  if (!lease) return false;
  if (lease.owner === owner && Number(lease.pid) === Number(pid)) return false;
  if (!isPidAlive(lease.pid)) return false;
  const hb = Number(lease.heartbeatAt || lease.acquiredAt || 0);
  if (!hb || (now - hb) > staleMs) return false;
  return true;
}

function sameHolder(lease, owner, pid) {
  return !!lease && lease.owner === String(owner || 'desktop') && Number(lease.pid) === Number(pid);
}

/**
 * Create the lease file only if it does not exist yet. The content is written to a temp file first and then hard-linked
 * into place (`link` fails with EEXIST when the lease exists), so a reader never sees an empty or half-written lease.
 * → true / false (someone else has it)
 */
function createLeaseExclusive(lp, lease) {
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  const tmp = `${lp}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.new`;
  fs.writeFileSync(tmp, JSON.stringify(lease, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    try {
      fs.linkSync(tmp, lp);
      return true;
    } catch (err) {
      if (err && err.code === 'EEXIST') return false;
      if (err && ['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EINVAL'].includes(err.code)) {
        // No hard links on this file system: fall back to exclusive create of the full content in one write.
        try { fs.writeFileSync(lp, JSON.stringify(lease, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' }); return true; } catch (e2) {
          if (e2 && e2.code === 'EEXIST') return false;
          throw e2;
        }
      }
      throw err;
    }
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
  }
}

/**
 * Remove a lease that looks stale. Only one process at a time may do this (an exclusive `.takeover` guard made
 * with `wx`), and inside the guard the lease is read again: a fresh one written meanwhile is left alone. The
 * caller then creates its own lease with `wx`, so at most one process ends up holding it.
 * A guard left by a crashed taker is removed only when its content (pid, ts) was read, shows a dead pid or an old
 * timestamp, and still reads the same right before it is unlinked.
 * → true (stale one removed, go and create yours) / false (stand down)
 */
function clearStaleGuard(guard) {
  let raw;
  try { raw = fs.readFileSync(guard, 'utf8'); } catch (_) { return; }
  let g = null;
  try { g = JSON.parse(raw); } catch (_) { g = null; }
  let old;
  if (g && typeof g === 'object') old = !isPidAlive(g.pid) || Date.now() - Number(g.ts || 0) > 10_000;
  else { try { old = Date.now() - fs.statSync(guard).mtimeMs > 10_000; } catch (_) { return; } } // empty / old-format guard: by age
  if (!old) return;
  try { if (fs.readFileSync(guard, 'utf8') !== raw) return; } catch (_) { return; } // replaced meanwhile: not ours to remove
  try { fs.unlinkSync(guard); } catch (_) {}
}

function clearStaleLease(lp, opts) {
  const guard = `${lp}.takeover`;
  const guardBody = JSON.stringify({ pid: process.pid, ts: Date.now(), n: crypto.randomBytes(4).toString('hex') });
  try {
    fs.writeFileSync(guard, guardBody, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err && err.code === 'EEXIST') clearStaleGuard(guard);
    return false;
  }
  try {
    let raw = null;
    try { raw = fs.readFileSync(lp, 'utf8'); } catch (err) {
      // Already gone: nothing to remove. Never unlink here: a taker that needs no guard (createLeaseExclusive)
      // may create a fresh lease between this read and an unlink, and deleting it let two processes hold the lease.
      if (err && err.code === 'ENOENT') return true;
      return false;
    }
    const cur = (() => { try { return JSON.parse(raw); } catch (_) { return null; } })();
    if (cur && sameHolder(cur, opts.owner, opts.pid)) return false;
    if (cur && isLeaseActiveForOther(cur, opts)) return false;
    // The file read above is stale or corrupt. It can't be replaced meanwhile: creating needs the path free and
    // only a guard holder removes it, so this unlink removes exactly what was judged stale.
    try { fs.unlinkSync(lp); } catch (_) {}
    return true;
  } finally {
    // Remove the guard only if it is still the one we made.
    try { if (fs.readFileSync(guard, 'utf8') === guardBody) fs.unlinkSync(guard); } catch (_) {}
  }
}

function acquireSchedulerLease({ dataDir, owner = 'desktop', pid = process.pid, staleMs = DEFAULT_STALE_MS } = {}) {
  const lp = leasePathFor(dataDir);
  const me = { owner: String(owner || 'desktop'), pid: Number(pid) };
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = Date.now();
    const lease = { ...me, acquiredAt: now, heartbeatAt: now };
    let created = false;
    try { created = createLeaseExclusive(lp, lease); } catch (_) { return { acquired: false, holder: null, leasePath: lp, error: 'cannot write the lease' }; }
    if (created) return { acquired: true, lease, leasePath: lp };
    const current = readSchedulerLease(dataDir);
    if (current && sameHolder(current, me.owner, me.pid)) {
      const mine = { ...me, acquiredAt: current.acquiredAt || now, heartbeatAt: now };
      writeLeaseAtomic(lp, mine);
      return { acquired: true, lease: mine, leasePath: lp };
    }
    if (current && isLeaseActiveForOther(current, { ...me, staleMs, now })) {
      return { acquired: false, holder: current, leasePath: lp };
    }
    // Stale (or unreadable) lease: take it over atomically.
    if (!clearStaleLease(lp, { ...me, staleMs, now: Date.now() })) {
      const h = readSchedulerLease(dataDir);
      if (h && sameHolder(h, me.owner, me.pid)) continue;
      if (h && isLeaseActiveForOther(h, { ...me, staleMs, now: Date.now() })) return { acquired: false, holder: h, leasePath: lp };
      // Still stale (the guard was a crashed taker's, now cleared, or another taker is mid-way): look again.
    }
  }
  return { acquired: false, holder: readSchedulerLease(dataDir), leasePath: lp };
}

/** Does the lease file on disk (read back right now) name this process as the holder? */
function ownsSchedulerLease({ dataDir, owner = 'desktop', pid = process.pid } = {}) {
  return sameHolder(readSchedulerLease(dataDir), owner, pid);
}

function refreshSchedulerLease({ dataDir, owner = 'desktop', pid = process.pid, staleMs = DEFAULT_STALE_MS } = {}) {
  const lp = leasePathFor(dataDir);
  const current = readSchedulerLease(dataDir);
  if (current && sameHolder(current, owner, pid)) {
    const lease = { ...current, heartbeatAt: Date.now() };
    writeLeaseAtomic(lp, lease);
    return { ok: true, lease };
  }
  // Not ours (missing, stale or another holder): only the atomic acquire can take it.
  const r = acquireSchedulerLease({ dataDir, owner, pid, staleMs });
  return r.acquired ? { ok: true, lease: r.lease } : { ok: false, holder: r.holder || current };
}

function releaseSchedulerLease({ dataDir, owner = 'desktop', pid = process.pid } = {}) {
  const lp = leasePathFor(dataDir);
  const current = readSchedulerLease(dataDir);
  if (!current) return { ok: true, released: false };
  if (sameHolder(current, owner, pid) || !isPidAlive(current.pid)) {
    try { fs.unlinkSync(lp); } catch (_) {}
    return { ok: true, released: true };
  }
  return { ok: false, released: false, holder: current };
}

/**
 * May this process run scheduled tasks right now? Only when the lease file read back from disk names it
 * (re-verified on every call; a free or stale lease is taken atomically first). After sleep/wake, or when
 * another process took the lease over, this turns false.
 */
function canOwnerRunScheduler({ dataDir, owner = 'desktop', pid = process.pid, staleMs = DEFAULT_STALE_MS } = {}) {
  const current = readSchedulerLease(dataDir);
  if (current && sameHolder(current, owner, pid)) {
    const hb = Number(current.heartbeatAt || 0);
    if (Date.now() - hb > staleMs) { // our own heartbeat went stale (sleep): renew it, then check we still hold it
      refreshSchedulerLease({ dataDir, owner, pid, staleMs });
      return ownsSchedulerLease({ dataDir, owner, pid });
    }
    return true;
  }
  if (current && isLeaseActiveForOther(current, { owner, pid, staleMs })) return false;
  return acquireSchedulerLease({ dataDir, owner, pid, staleMs }).acquired;
}

module.exports = {
  LEASE_FILENAME,
  DEFAULT_STALE_MS,
  leasePathFor,
  isPidAlive,
  readSchedulerLease,
  acquireSchedulerLease,
  refreshSchedulerLease,
  releaseSchedulerLease,
  ownsSchedulerLease,
  canOwnerRunScheduler,
};
