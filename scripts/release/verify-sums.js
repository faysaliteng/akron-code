'use strict';
// Hunt 53: checks a release folder the way the app's updater does (electron/updater.js, 46v): SHA256SUMS.txt
// must carry a valid Ed25519 signature (SHA256SUMS.txt.sig) from Akron Logic's release key, whose public half is
// pinned in electron/release-key.js; every other file in the folder must be listed in it by its exact name and
// match its hash. .github/workflows/mirror-latest.yml runs it before anything reaches GitHub Releases, so a
// download server that served an unsigned or altered list could never be mirrored (the mirror used to trust the
// list from the same origin and matched names as substrings: "X.zip" passed when only "X.zip.blockmap" was listed).
//
//   node scripts/release/verify-sums.js <folder> [--key <public-key.pem>] [--allow-unlisted name ...]
//
// Exit 0 when everything checks out, 1 with the reason on stderr otherwise. --key is for tests (a throwaway pair);
// a release is only ever checked against the pinned key.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LIST = 'SHA256SUMS.txt';
const SIG = 'SHA256SUMS.txt.sig';

/** `<hex>  name` / `<hex> *name` lines → Map(name → hex). Names are exact (no basename folding). */
function parseSumsExact(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m) map.set(m[2], m[1].toLowerCase());
  }
  return map;
}

/** True when `sigBase64` is an Ed25519 signature over `sums` by the key in `publicKeyPem`. Never throws. */
function verifySignature(sums, sigBase64, publicKeyPem) {
  try {
    const sig = Buffer.from(String(sigBase64).trim(), 'base64');
    if (!sig.length) return false;
    return crypto.verify(null, Buffer.isBuffer(sums) ? sums : Buffer.from(String(sums)), crypto.createPublicKey(publicKeyPem), sig);
  } catch (_) { return false; }
}

function sha256File(p) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) { const n = fs.readSync(fd, buf, 0, buf.length, null); if (!n) break; h.update(buf.subarray(0, n)); }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/**
 * Checks `dir`. Returns { ok, problems: string[], listed: string[] }. With `allowUnlisted`, those names may sit in
 * the folder without being listed (nothing else may).
 */
function verifyReleaseDir(dir, { publicKeyPem = require('../../electron/release-key').RELEASE_PUBLIC_KEY_PEM, allowUnlisted = [] } = {}) {
  const problems = [];
  const listPath = path.join(dir, LIST);
  const sigPath = path.join(dir, SIG);
  if (!fs.existsSync(listPath)) return { ok: false, problems: [`${LIST} missing`], listed: [] };
  if (!fs.existsSync(sigPath)) return { ok: false, problems: [`${SIG} missing: the release is not signed`], listed: [] };
  const sums = fs.readFileSync(listPath);
  if (!verifySignature(sums, fs.readFileSync(sigPath, 'utf8'), publicKeyPem)) {
    return { ok: false, problems: [`${LIST} is not signed by the release key (${SIG} does not verify)`], listed: [] };
  }
  const map = parseSumsExact(sums.toString('utf8'));
  if (!map.size) problems.push(`${LIST} lists no files`);
  const skip = new Set([LIST, SIG, ...allowUnlisted]);
  for (const name of fs.readdirSync(dir).sort()) {
    if (skip.has(name)) continue;
    const st = fs.lstatSync(path.join(dir, name));
    if (!st.isFile()) { problems.push(`${name} is not a plain file`); continue; }
    const want = map.get(name);
    if (!want) { problems.push(`${name} is not in the signed ${LIST}`); continue; }
    const got = sha256File(path.join(dir, name));
    if (got !== want) problems.push(`${name} does not match ${LIST}`);
  }
  return { ok: problems.length === 0, problems, listed: [...map.keys()] };
}

function main(argv) {
  const args = argv.slice();
  let dir = null; let keyPath = null; const allowUnlisted = [];
  while (args.length) {
    const a = args.shift();
    if (a === '--key') keyPath = args.shift();
    else if (a === '--allow-unlisted') { while (args.length && !args[0].startsWith('--')) allowUnlisted.push(args.shift()); }
    else if (!dir) dir = a;
    else { console.error(`unexpected argument: ${a}`); return 2; }
  }
  if (!dir) { console.error('usage: verify-sums.js <folder> [--key <public-key.pem>] [--allow-unlisted name ...]'); return 2; }
  const opts = { allowUnlisted };
  if (keyPath) opts.publicKeyPem = fs.readFileSync(keyPath, 'utf8');
  const r = verifyReleaseDir(dir, opts);
  if (!r.ok) { for (const p of r.problems) console.error(`refused: ${p}`); return 1; }
  console.log(`${LIST} signed by the release key; ${r.listed.length} listed files, every file in ${dir} listed and matching`);
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { LIST, SIG, parseSumsExact, verifySignature, sha256File, verifyReleaseDir, main };
