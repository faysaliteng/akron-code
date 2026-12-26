#!/usr/bin/env node
'use strict';
/**
 * Apple's signature for a built Mac app, from the inside out, and a look at every program file in it.
 *   node scripts/mac-sign.js identity                       the "Developer ID Application" certificate in the Keychain: "<SHA-1> <name>"
 *   node scripts/mac-sign.js sign  <X.app|X.dmg> <SHA-1>    signs it with hardened runtime and Apple's time stamp
 *   node scripts/mac-sign.js check <X.app>                  lists every file that Apple's notary service would refuse; exit 1 when there is one
 *   node scripts/mac-sign.js pack  <X.app> <folder>         the .dmg and .zip of a release out of a signed app
 *   node scripts/mac-sign.js finish <folder>                what has to be written when these are final
 *   node scripts/mac-sign.js problems < log.json            the notary service's log in plain lines; exit 1 when there is an error in it
 * "-" instead of the SHA-1, and `check --adhoc`: a rehearsal without a certificate (scripts/mac-sign-notarize.sh --rehearse).
 * What belongs to this app alone is in mac-sign.config.js. The rules are Apple's: "Resolving common notarization issues".
 */
const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawnSync } = require('child_process');

const KIND = 'Developer ID Application'; const LIBRARY = 'com.apple.security.cs.disable-library-validation'; const DEBUG = 'com.apple.security.get-task-allow';
const config = () => require('./mac-sign.config'); const ROOT = path.join(__dirname, '..');
const said = (text) => Object.assign(new Error(text), { said: true });
const run = (cmd, args, o = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64e6, ...o }); if (r.error) throw r.error; return { ok: r.status === 0, out: r.stdout || '', err: r.stderr || '' }; };
const must = (cmd, args, o) => { const r = run(cmd, args, o); if (!r.ok) throw said(`${cmd} ${args[0]}: ${(r.err || r.out).trim().slice(-1200)}`); return r.out; };

// ---- what is in the app ----

/** { type, sdk } of a program file, null for any other. type: 2 a program, 6 a library, 8 a plug-in. sdk: the oldest one in it, 0 when it does not say. */
function macho(file) {
  const f = fs.openSync(file, 'r');
  try {
    const read = (at, n) => { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(f, b, 0, n, at)); };
    const thin = (at) => {
      const h = read(at, 32); if (h.length < 28) return null; const m = h.readUInt32LE(0); const big = m === 0xcefaedfe || m === 0xcffaedfe; if (![0xfeedface, 0xfeedfacf].includes(m) && !big) return null;
      const u = (b, i) => (big ? b.readUInt32BE(i) : b.readUInt32LE(i)); const size = u(h, 20); const lc = read(at + ([0xfeedfacf, 0xcffaedfe].includes(m) ? 32 : 28), size); let sdk = 0;
      for (let i = 0, n = 0; n < u(h, 16) && i + 16 <= lc.length; n++) { const cmd = u(lc, i); if (cmd === 0x32) sdk = u(lc, i + 16); if (cmd === 0x24) sdk = u(lc, i + 12); const step = u(lc, i + 4); if (step < 8) break; i += step; }
      return { type: u(h, 12), sdk };
    };
    const h = read(0, 8); if (h.length < 8) return null; const fat = h.readUInt32BE(0); const count = h.readUInt32BE(4);
    if (![0xcafebabe, 0xcafebabf].includes(fat)) return thin(0); if (count > 20) return null; // a Java class begins with the same four letters
    const wide = fat === 0xcafebabf; const all = []; for (let i = 0; i < count; i++) { const a = read(8 + i * (wide ? 32 : 20), 32); all.push(thin(wide ? Number(a.readBigUInt64BE(8)) : a.readUInt32BE(8))); }
    return all.length && all.every(Boolean) ? { type: all[0].type, sdk: Math.min(...all.map((x) => x.sdk)) } : null;
  } finally { fs.closeSync(f); }
}

/** Everything below a folder: { files, folders, links }, as paths inside it. */
function walk(root) {
  const all = { files: [], folders: [], links: [] };
  const go = (rel) => { for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) { const p = path.join(rel, e.name); if (e.isSymbolicLink()) all.links.push(p); else if (e.isDirectory()) { all.folders.push(p); go(p); } else if (e.isFile()) all.files.push(p); } };
  go(''); return all;
}

/** The program a bundle starts with, as a path inside the app; '' when the folder is no bundle. */
function mainOf(app, rel) {
  const at = path.join(app, rel); const flat = path.extname(rel) === '.framework';
  for (const info of flat ? ['Versions/Current/Resources/Info.plist', 'Resources/Info.plist'] : ['Contents/Info.plist']) {
    if (!fs.existsSync(path.join(at, info))) continue; const r = run('plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', path.join(at, info)]); const name = r.out.trim(); if (!r.ok || !name) continue;
    const exe = flat ? path.join(at, 'Versions/Current', name) : path.join(at, 'Contents/MacOS', name); if (fs.existsSync(exe)) return path.relative(fs.realpathSync(app), fs.realpathSync(exe));
  }
  return '';
}

/** What gets a signature of its own, deepest first and the app last: { rel, exe, bundle, type, sdk }. A bundle stands for its main program. */
function parts(app) {
  const { files, folders } = walk(app); const found = new Map(); for (const rel of files) { const m = macho(path.join(app, rel)); if (m) found.set(rel, { rel, exe: rel, bundle: false, ...m }); }
  for (const rel of ['', ...folders.filter((f) => /\.(?:app|framework|xpc|appex|bundle|plugin)$/.test(f))]) { const exe = mainOf(app, rel); if (found.has(exe)) { const m = found.get(exe); found.delete(exe); found.set(`${rel}/`, { ...m, rel, exe, bundle: true }); } }
  const deep = (p) => (p.rel ? p.rel.split(path.sep).length : 0); return [...found.values()].sort((a, b) => deep(b) - deep(a) || Number(a.bundle) - Number(b.bundle) || (a.rel < b.rel ? -1 : 1));
}

/** Program files hidden in archives: the notary service opens these too, and nothing can sign them there. */
function packed(app, files) {
  const bad = []; const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-sign-'));
  try {
    const look = (file, name, depth) => {
      const f = fs.openSync(file, 'r'); const b = Buffer.alloc(264); const n = fs.readSync(f, b, 0, 264, 0); fs.closeSync(f); if (n < 8) return; const gz = b[0] === 0x1f && b[1] === 0x8b; if (!gz && b.readUInt32LE(0) !== 0x04034b50 && b.toString('latin1', 257, 262) !== 'ustar') return;
      const to = fs.mkdtempSync(path.join(tmp, 'x-')); if (!run('/usr/bin/bsdtar', ['-xf', file, '-C', to]).ok && gz) { const r = spawnSync('/usr/bin/gzip', ['-dc', file], { maxBuffer: 1e9 }); if (r.stdout && r.stdout.length) fs.writeFileSync(path.join(to, 'file'), r.stdout); }
      for (const rel of walk(to).files) { const at = path.join(to, rel); if (macho(at)) bad.push(`${name} > ${rel}`); else if (depth < 3) look(at, `${name} > ${rel}`, depth + 1); } fs.rmSync(to, { recursive: true, force: true });
    };
    for (const rel of files) look(path.join(app, rel), rel, 0);
    for (const rel of files.filter((f) => f.endsWith('.asar'))) { // Electron's own archive: a program in it could never be started
      const file = path.join(app, rel); const f = fs.openSync(file, 'r'); const size = Buffer.alloc(16); fs.readSync(f, size, 0, 16, 0); const head = Buffer.alloc(size.readUInt32LE(12)); fs.readSync(f, head, 0, head.length, 16); const base = 8 + size.readUInt32LE(4); const one = Buffer.alloc(8);
      const go = (dir, name) => { for (const [k, v] of Object.entries(dir.files || {})) { const p = name ? `${name}/${k}` : k; if (v.files) go(v, p); else if (v.offset && v.size > 28) { fs.readSync(f, one, 0, 8, base + Number(v.offset)); const m = one.readUInt32BE(0); if ([0xcffaedfe, 0xcefaedfe, 0xcafebabf].includes(m) || (m === 0xcafebabe && one.readUInt32BE(4) < 20)) bad.push(`${rel} > ${p}`); } } };
      go(JSON.parse(head.toString('utf8')), ''); fs.closeSync(f);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return bad;
}

// ---- what each program may do ----

/** The entitlements of one part, out of the first rule in mac-sign.config.js that fits. Only a program has any; a library takes over those of its program. */
function rights(p, { adhoc = false, rules = config().entitlements, root = ROOT } = {}) {
  if (p.type !== 2) return {}; const rule = rules.find(([re]) => re.test(p.rel)); const out = rule ? JSON.parse(must('plutil', ['-convert', 'json', '-o', '-', path.join(root, rule[1])])) : {};
  return adhoc ? { ...out, [LIBRARY]: true } : out; // without a certificate there is no team, and a program would refuse the libraries of its own app
}

// ---- the certificate ----

/** The certificate, by its kind and not by its name. `team` (MAC_SIGN_TEAM): which one, when there are several teams. */
function identity({ team = process.env.MAC_SIGN_TEAM || '' } = {}) {
  const list = (args) => run('security', ['find-identity', ...args, '-p', 'codesigning']).out.split('\n').map((l) => /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+?)"/.exec(l)).filter((m) => m && m[2].startsWith(`${KIND}: `)).map((m) => ({ sha: m[1], name: m[2], team: (/\(([A-Z0-9]{10})\)$/.exec(m[2]) || [])[1] || '' }));
  const good = list(['-v']); const mine = team ? good.filter((i) => i.team === team) : good;
  if (!good.length && list([]).length) throw said(`There is a "${KIND}" certificate in the Keychain, but macOS does not accept it: it has expired, or Apple's intermediate certificate "Developer ID Certification Authority" is missing (https://www.apple.com/certificateauthority/).`);
  if (!mine.length) throw said(`There is no "${KIND}" certificate${team ? ` of the team ${team}` : ''} with its private key in the Keychain, so nothing was signed.`);
  if (new Set(mine.map((i) => i.team)).size > 1) throw said(`There are "${KIND}" certificates of several teams in the Keychain: set MAC_SIGN_TEAM to one of ${[...new Set(mine.map((i) => i.team))].join(', ')}.`);
  return mine[0];
}

// ---- signing ----

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** codesign, again when Apple's time server does not answer. */
function codesign(sha, files, { rights: file = '', runtime = true, prefix = '', waits = [3000, 10000, 30000, 60000] } = {}) {
  const args = ['--force', '--sign', sha, sha === '-' ? '--timestamp=none' : '--timestamp', ...(runtime ? ['--options', 'runtime'] : []), ...(prefix ? ['--prefix', prefix] : []), ...(file ? ['--entitlements', file] : []), ...files];
  for (let n = 0; ; n++) {
    const r = run('codesign', args); if (r.ok) return; const why = r.err.split('\n').filter((l) => l && !/replacing existing signature/.test(l)).join('\n').trim();
    if (/timestamp|A timestamp was expected/i.test(why) && n < waits.length) { sleep(waits[n]); continue; }
    throw said(/errSecInternalComponent|User interaction is not allowed|user canceled/i.test(why) ? `The key of the certificate could not be used: the Keychain is locked, or its question was not answered with "Always Allow".\n${why}` : `codesign: ${why}`);
  }
}

function sign(app, sha, { log = console.log, rules, root, usage = config().usage, last = config().last } = {}) {
  if (!app.endsWith('.app')) { codesign(sha, [app], { runtime: false }); return; }
  const adhoc = sha === '-'; const info = path.join(app, 'Contents', 'Info.plist'); const id = must('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', info]).trim(); const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-sign-'));
  try {
    must('xattr', ['-cr', app]); for (const [k, v] of Object.entries(usage || {})) must('plutil', ['-replace', k, '-string', v, info]);
    const known = new Map(); const clean = (r) => { const key = JSON.stringify(r); if (key === '{}') return ''; if (!known.has(key)) { const f = path.join(tmp, `${known.size}.plist`); must('plutil', ['-convert', 'xml1', '-o', f, '-'], { input: key }); known.set(key, f); } return known.get(key); };
    const all = parts(app); let first = true;
    for (let i = 0; i < all.length;) {
      if (!all[i].rel && last) last(app); // every program in the app has its signature; the app itself is the only one left
      const r = clean(rights(all[i], { adhoc, rules, root })); const group = [all[i++]]; // the first one alone: when the key cannot be used, it ends at once
      while (!first && !group[0].bundle && i < all.length && !all[i].bundle && group.length < 20 && clean(rights(all[i], { adhoc, rules, root })) === r) group.push(all[i++]);
      codesign(sha, group.map((p) => path.join(app, p.rel)), { rights: r, prefix: `${id}.` }); first = false; if (process.stdout.isTTY) process.stdout.write(`\r  signed ${i} of ${all.length}`);
    }
    if (process.stdout.isTTY) process.stdout.write('\r'); log(`  signed ${all.length} program files, the app last`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ---- the check ----

/** What is wrong with the app in the eyes of the notary service: [{ file, why }], and how many program files were looked at. */
function check(app, { adhoc = false, rules, root } = {}) {
  const bad = []; const no = (file, why) => bad.push({ file: file || path.basename(app), why }); const all = parts(app); const { files, links } = walk(app); let team = '';
  for (const p of [...all].reverse()) { // the app first: its team is the one that all others must have
    const at = path.join(app, p.rel); const v = run('codesign', ['--verify', '--strict', '--all-architectures', at]); if (!v.ok) no(p.rel, v.err.split('\n').map((l) => l.replace(`${at}: `, '').trim()).filter(Boolean).join('; ') || 'the signature is not valid');
    const d = run('codesign', ['-dvvv', '--entitlements', '-', '--xml', at]); if (!d.ok) continue; const has = (re) => (re.exec(d.err) || [])[1] || '';
    if (adhoc) { if (!/^Signature=adhoc$/m.test(d.err)) no(p.rel, 'not signed for the rehearsal'); } else {
      const by = has(/^Authority=(.+)$/m); const t = has(/^TeamIdentifier=([A-Z0-9]{10})$/m); if (!by.startsWith(`${KIND}: `)) no(p.rel, by ? `signed with "${by}", which is no ${KIND} certificate` : 'signed ad hoc, not with a certificate'); else { if (!p.rel) team = t; if (t !== team) no(p.rel, `signed by another team (${t || 'none'}) than the app (${team || 'none'})`); }
      if (!/^Timestamp=/m.test(d.err)) no(p.rel, 'no secure time stamp');
    }
    if (!(parseInt(has(/flags=0x([0-9a-f]+)/), 16) & 0x10000)) no(p.rel, 'no hardened runtime');
    let ent = {}; if (d.out.trim()) { const j = run('plutil', ['-convert', 'json', '-o', '-', '-'], { input: d.out }); if (j.ok) ent = JSON.parse(j.out); else no(p.rel, 'its entitlements cannot be read'); }
    if (ent[DEBUG]) no(p.rel, `asks for ${DEBUG}`); const want = rights(p, { adhoc, rules, root }); const more = Object.keys(ent).filter((k) => ent[k] && !want[k] && k !== DEBUG); const less = Object.keys(want).filter((k) => !ent[k]);
    if (more.length) no(p.rel, `has entitlements that are not in its rule: ${more.join(', ')}`); if (less.length) no(p.rel, `lacks entitlements of its rule: ${less.join(', ')}`); if (p.sdk < 0x000a0900) no(p.rel, `built with an SDK older than macOS 10.9 (${p.sdk ? `${p.sdk >> 16}.${(p.sdk >> 8) & 255}` : 'it does not say which'})`);
  }
  for (const [re, file, absent] of rules || config().entitlements) if (!all.some((p) => p.type === 2 && re.test(p.rel)) && !(absent && absent(app))) no(file, `no program in the app fits its rule ${re}: something was renamed, and has lost its entitlements`);
  for (const f of packed(app, files)) no(f, 'a program file inside an archive, where it cannot be signed');
  for (const l of links) { const to = path.resolve(path.dirname(path.join(app, l)), fs.readlinkSync(path.join(app, l))); if (path.isAbsolute(fs.readlinkSync(path.join(app, l))) || !`${to}${path.sep}`.startsWith(`${path.resolve(app)}${path.sep}`)) no(l, 'a link that leads out of the app'); }
  for (const why of config().look ? config().look(app) : []) no('', why);
  const whole = run('codesign', ['--verify', '--deep', '--strict', app]); if (!whole.ok) no('', `as a whole: ${whole.err.trim().split('\n').join('; ')}`);
  return { bad, count: all.length, team };
}

/** The notary service's log: a line for each thing it found. */
function problems(text) { const j = JSON.parse(text); const list = Array.isArray(j.issues) ? j.issues : []; return { status: String(j.status || ''), lines: list.map((i) => `${i.severity || 'note'}: ${i.path || j.archiveFilename || ''}${i.architecture ? ` (${i.architecture})` : ''}: ${i.message || ''}${i.docUrl ? ` (${i.docUrl})` : ''}`), bad: list.some((i) => i.severity === 'error') }; }

module.exports = { macho, parts, packed, rights, identity, sign, check, problems, codesign, said };

if (require.main === module) {
  (async () => {
    const [what, ...rest] = process.argv.slice(2); const adhoc = rest.includes('--adhoc'); const [a, b] = rest.filter((x) => !x.startsWith('--')); const app = a ? path.resolve(a) : '';
    if (what === 'identity') { const i = identity(); console.log(`${i.sha} ${i.name}`); } else if (what === 'sign' && app && b) sign(app, b);
    else if (what === 'check' && app) { const r = check(app, { adhoc }); for (const x of r.bad) console.log(`  ${x.file}: ${x.why}`); console.log(r.bad.length ? `  ${r.bad.length} faults in ${r.count} program files` : `  all ${r.count} program files are in order`); if (r.bad.length) process.exitCode = 1; } else if (what === 'pack' && app && b) for (const f of await config().pack(app, path.resolve(b))) console.log(f);
    else if (what === 'finish' && app) { if (config().finish) await config().finish(app); } else if (what === 'problems') { const p = problems(fs.readFileSync(0, 'utf8')); for (const l of p.lines) console.log(`  ${l}`); if (p.bad) process.exitCode = 1; } else { console.error('usage: node scripts/mac-sign.js identity | sign <app|dmg> <SHA-1> | check <app> | pack <app> <folder> | finish <folder> | problems'); process.exitCode = 2; }
  })().catch((e) => { console.error(e.said ? e.message : e.stack); process.exit(1); });
}
