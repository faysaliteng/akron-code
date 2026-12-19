#!/usr/bin/env node
'use strict';
// Release builds ship the license code obfuscated (control-flow flattening, RC4-encrypted
// string tables, dead-code injection, self-defending) and cross-checked: the guard knows the
// SHA-256 of the shipped license.js and refuses to unlock if it was modified. Output goes to
// build/protected/electron/, which package.json "build.files" maps over the plain sources.
// (Real security is the server-signed license + main-process enforcement; this raises the
// cost of reading and patching the client, including by automated/AI deobfuscators.)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Obf = require('javascript-obfuscator');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'build', 'protected', 'electron');
fs.mkdirSync(OUT, { recursive: true });

const OPTS = {
  target: 'node',
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 1,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.5,
  identifierNamesGenerator: 'mangled-shuffled',
  numbersToExpressions: true,
  renameGlobals: false,
  selfDefending: true,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 4,
  stringArray: true,
  stringArrayEncoding: ['rc4'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 3,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersType: 'function',
  stringArrayThreshold: 1,
  transformObjectKeys: true,
  unicodeEscapeSequence: false,
};
const banner = '/* Akron Code. Copyright Akronlogic. Licensed software — see LICENSE.md. Reverse engineering, modification or circumvention of the license check is prohibited. */\n';

function obfuscate(src, seed) { return banner + Obf.obfuscate(src, { ...OPTS, seed }).getObfuscatedCode() + '\n'; }

/** Behavioural self-test of a protected pair: if the obfuscator broke anything, reject it. */
function selfTest(dir) {
  for (const f of ['license.js', 'license-guard.js']) delete require.cache[path.join(dir, f)];
  const os = require('os');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-protect-'));
  const prevHome = process.env.AUTOBOT_HOME; const prevGate = process.env.AKRON_LICENSE;
  process.env.AUTOBOT_HOME = home;
  // 46v: the guard checks IPC senders through window-security.js, which sits beside it in the package;
  // stage a copy for the test only, so the protected folder still holds just the two protected files.
  const wsCopy = path.join(dir, 'window-security.js');
  fs.copyFileSync(path.join(ROOT, 'electron', 'window-security.js'), wsCopy);
  delete require.cache[wsCopy];
  try {
    const lic = require(path.join(dir, 'license.js'));
    const guard = require(path.join(dir, 'license-guard.js'));
    // license.js: gate rules, signature verification, forgery and device binding
    if (lic.gateEnabled({}, true, true) !== true || lic.gateEnabled({ AKRON_LICENSE: 'off' }, true, true) !== true || lic.gateEnabled({}, false, true) !== false) throw new Error('gateEnabled');
    const kp = crypto.generateKeyPairSync('ed25519'); const pub = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const mk = (o, key = kp.privateKey) => { const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'a@b.c', did: 'd1', act: true, st: 'trialing', pl: null, end: Date.now() + 864e5, iat: Date.now(), ...o })).toString('base64url'); return p + '.' + crypto.sign(null, Buffer.from(p), key).toString('base64url'); };
    const st = (s) => ({ email: 'a@b.c', deviceId: 'd1', license: { signed: s } });
    if (lic.decide(st(mk({})), Date.now(), [pub]).allowed !== true) throw new Error('decide: valid license refused');
    if (lic.decide(st(mk({}, crypto.generateKeyPairSync('ed25519').privateKey)), Date.now(), [pub]).allowed !== false) throw new Error('decide: forged license accepted');
    if (lic.decide(st(mk({ did: 'other' })), Date.now(), [pub]).allowed !== false) throw new Error('decide: other device accepted');
    if (lic.decide({}, Date.now(), [pub]).allowed !== false) throw new Error('decide: signed-out accepted');
    // license-guard.js: arguments and return values pass through; gated channels refuse when unlicensed
    const h = {}; const fake = { handle: (c, fn) => { h[c] = fn; }, on: (c, fn) => { h['on:' + c] = fn; } };
    guard.install(fake);
    fake.handle('autobot:licensePassword', (e, a, b) => `${e && e.id}|${a}|${b}`);
    let seen = null; fake.on('autobot:licenseStatus', (e, a, b) => { seen = `${a}|${b}`; });
    const out = h['autobot:licensePassword']({ id: 7 }, 'x@y.z', 'pw');
    h['on:autobot:licenseStatus']({}, 'p', 'q');
    process.env.AKRON_LICENSE = 'on'; guard.invalidate();
    fake.handle('autobot:chatOnce', () => 'ran');
    const blocked = h['autobot:chatOnce']({});
    // 46v: a remote page or a sub-frame is refused before any handler runs, even on a sign-in channel
    const remote = h['autobot:licensePassword']({ id: 8, senderFrame: { url: 'https://evil.example/', parent: null } }, 'a', 'b');
    const sub = h['autobot:licensePassword']({ id: 9, senderFrame: { url: 'file:///app/index.html', parent: {} } }, 'a', 'b');
    // the app's own page lives inside the app (here: next to the staged copy); a local file elsewhere is refused
    const ownUrl = require('url').pathToFileURL(path.join(dir, 'dist', 'index.html')).href;
    const own = h['autobot:licensePassword']({ id: 10, senderFrame: { url: ownUrl, parent: null } }, 'a', 'b');
    const outside = h['autobot:licensePassword']({ id: 11, senderFrame: { url: 'file:///tmp/agent-wrote-this.html', parent: null } }, 'a', 'b');
    const refused = (pr, what) => Promise.resolve(pr).then(() => { throw new Error(`guard: ${what} was let through`); }, (e) => { if (!/Untrusted IPC sender/.test(e && e.message)) throw e; });
    return Promise.all([refused(remote, 'a remote page'), refused(sub, 'a sub-frame'), refused(outside, 'a local page outside the app'), Promise.resolve(own).then((v) => { if (v !== '10|a|b') throw new Error(`guard: the app's own page was refused (${v})`); })]).then(() => Promise.resolve(out)).then((v) => {
      if (v !== '7|x@y.z|pw') throw new Error(`guard: handle arguments not forwarded (${v})`);
      if (seen !== 'p|q') throw new Error('guard: on arguments not forwarded');
      return Promise.resolve(blocked).then(() => { throw new Error('guard: unlicensed call ran'); }, (e) => { if (!e || e.code !== 'LICENSE_REQUIRED') throw e; });
    });
  } finally {
    if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome;
    if (prevGate === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prevGate;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(wsCopy, { force: true });
  }
}

(async () => {
  const licSrc = fs.readFileSync(path.join(ROOT, 'electron', 'license.js'), 'utf8');
  const guardSrc = fs.readFileSync(path.join(ROOT, 'electron', 'license-guard.js'), 'utf8');
  if (!guardSrc.includes("'__LICENSE_SHA256__'")) throw new Error('license-guard.js: integrity placeholder missing');
  let sha = '';
  for (let attempt = 1; attempt <= 6; attempt++) {
    const seed = crypto.randomInt(1, 2 ** 31);
    const licOut = obfuscate(licSrc, seed);
    sha = crypto.createHash('sha256').update(licOut).digest('hex');
    fs.writeFileSync(path.join(OUT, 'license.js'), licOut);
    fs.writeFileSync(path.join(OUT, 'license-guard.js'), obfuscate(guardSrc.replace("'__LICENSE_SHA256__'", `'${sha}'`), seed + 1));
    try { await selfTest(OUT); break; } catch (e) {
      console.warn(`[protect-license] attempt ${attempt}: obfuscated build failed its self-test (${e.message}); retrying with a new seed`);
      if (attempt === 6) { console.error('[protect-license] no obfuscation passed the self-test; refusing to build'); process.exit(1); }
    }
  }
  console.log(`[protect-license] ${fs.readdirSync(OUT).join(', ')} → build/protected/electron (license sha256 ${sha.slice(0, 12)}…)`);
})().catch((e) => { console.error(e); process.exit(1); });
