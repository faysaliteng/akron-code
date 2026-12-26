'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Watching, folder lists and search: the Rust way (electron/native/files.js, src-tauri/native/src/areas/files) beside the
// one Akron always had, with the same questions to both. ripgrep's order changes from run to run, so both are sorted.
// AKRON_HEAVY=1 asks every question in every form and adds a file of 1 GB.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const native = require('../electron/native');
const files = require('../electron/native/files');
const { searchWorkspace, resolveRipgrep } = require('../electron/ide/search');
const { searchFiles } = require('../electron/search');
const fsWatcher = require('../electron/ide/fs-watcher');
const { executors } = require('../electron/tools');

const there = fs.existsSync(native.FILE) && process.env.AKRON_NATIVE !== '0' && native.area('files') !== null;
const rust = { skip: !there && 'the Rust library is not built' };
const rgBin = resolveRipgrep();
const both = { skip: rust.skip || (process.platform === 'win32' && 'needs a shell script as rg') || (!rgBin && 'no ripgrep to compare with') };
const names = { skip: rust.skip || (process.platform === 'win32' && 'Windows does not take these file names') };
const mac = { skip: rust.skip || (process.platform !== 'darwin' && 'only macOS watches in Rust') };
const heavy = process.env.AKRON_HEAVY === '1';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 8000) => { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await wait(20); return ok(); };
async function without(fn) { // the same call with Rust switched off
  const old = process.env.AKRON_NATIVE_OFF;
  process.env.AKRON_NATIVE_OFF = 'files';
  try { return await fn(); } finally { if (old === undefined) delete process.env.AKRON_NATIVE_OFF; else process.env.AKRON_NATIVE_OFF = old; }
}
const temp = (t, name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-${name}-`))); t.after(() => { try { fs.chmodSync(path.join(d, 'secret'), 0o755); } catch (_) {} fs.rmSync(d, { recursive: true, force: true }); }); return d; };

/** Puts questions to both ways and keeps every difference, so that one run shows them all. */
class Compare {
  constructor() { this.n = 0; this.different = []; }
  same(question, a, b) { // two lists of texts
    this.n++;
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const [A, B] = [new Set(a), new Set(b)];
    const short = (l) => l.slice(0, 4).map((x) => (x.length > 260 ? x.slice(0, 200) + ' … ' + x.slice(-50) : x));
    this.different.push({ question: JSON.stringify(question), onlyRust: short(a.filter((x) => !B.has(x))), onlyToday: short(b.filter((x) => !A.has(x))), sizes: [a.length, b.length] });
  }
  end(least) {
    assert.ok(this.n >= least, `${this.n} questions`);
    assert.equal(this.different.length, 0, `${this.different.length} of ${this.n} questions differ:\n${JSON.stringify(this.different.slice(0, 60), null, 1)}`);
  }
}

const late = (kb) => Buffer.concat([Buffer.from('needle first\n' + `line ${'-'.repeat(1018)}\n`.repeat(kb)), Buffer.from([0, 0]), Buffer.from('\nneedle after\n')]);
/** A project with everything that can make two searches differ. */
function project(t) {
  const root = temp(t, 'files');
  const put = (rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  put('.gitignore', '*.log\n/out/\ntmp*\n!keep.log\n\\#hash\nnested/deep/*.gen.js\n');
  put('src/.gitignore', '*.tmp\n!wanted.tmp\n/local.js\n');
  put('.ignore', 'ignored-by-ignore.txt\n'); put('.rgignore', 'ignored-by-rgignore.txt\n');
  for (const f of ['ignored-by-ignore.txt', 'ignored-by-rgignore.txt', 'a.log', 'keep.log', 'out/x.js', 'src/out/y.js', 'tmpfile', 'src/tmp1/z.js', '#hash', 'src/a.tmp', 'src/wanted.tmp', 'src/local.js', 'src/sub/local.js', 'nested/deep/a.gen.js', 'nested/a.gen.js']) put(f, `needle in ${f}\nfoo(1)\n`);
  for (const f of ['.hidden.js', '.config/app.js', 'dist/bundle.js', 'src/dist/inner.js', 'release/r.js', 'build/b.js', 'src/build/b.js', 'node_modules/pkg/index.js', 'src/node_modules/x.js', '.github/w.yml']) put(f, `const needle = '${f}';\nNeedle NEEDLE\n`);
  put('Größe/Übung.md', 'Die Größe der Nadel: needle\nÜBUNG übung Straße STRASSE\n');
  put('বাংলা/ফাইল.txt', 'আমার সোনার বাংলা needle\nবাংলা বাংলা\n');
  put('caf\u00e9-nfc.txt', 'caf\u00e9 needle\n'); put('cafe\u0301-nfd.txt', 'cafe\u0301 needle\n'); // composed and decomposed
  put('emoji \u{1F600}.txt', '\u{1F600}\u{1F600} needle \u{1F468}\u200D\u{1F469}\u200D\u{1F467} needle\n');
  put('with space & (sign) [x] {y}.txt', 'needle\tafter a tab\n'); put('back\\slash.txt', 'needle\n'); put('-dash.txt', 'needle\n');
  put('long.txt', 'x'.repeat(200000) + 'needle' + 'y'.repeat(200000) + '\nshort needle\n'); put('long-umlaut.txt', 'ä'.repeat(299) + '\u{1F600}needle' + 'ß'.repeat(500) + '\n');
  put('min.json', JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ id: i, needle: 'v' + i }))));
  put('binary.bin', Buffer.from([1, 2, 0, 110, 101, 101, 100, 108, 101, 10, 0])); put('late-binary.txt', late(2600)); // beyond any buffer that the long lines here leave behind in ripgrep
  put('latin1.txt', Buffer.from('needle gr\xf6\xdfe\nneedle ok\n', 'latin1')); put('utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('needle in utf16 ü\n', 'utf16le')])); put('bom.txt', '\uFEFFneedle bom\n');
  put('crlf.txt', 'needle one\r\nfoo\r\nneedle two\r\n'); put('noend.txt', 'foo\nneedle'); put('empty.txt', ''); put('newlines.txt', '\n\n\nneedle\n\n'); put('cr.txt', 'needle\rneedle\r');
  put('spaces.txt', '   \t \u00a0needle padded \u3000 \n\u0085needle nel\u0085\n'); put('many.txt', 'needle\n'.repeat(120));
  put('code/app.ts', "export function openSession(id: number) {\n  return needle(id);\n}\n\nfunction closeSession() {}\n"); put('code/app.py', 'def needle():\n    pass\n'); put('code/lib.rs', 'fn needle() -> u8 { 0 }\n'); put('code/a-b/x.ts', 'needle\n'); put('code/a/x.ts', 'needle\n');
  put('big.txt', 'needle\n' + 'z'.repeat(1024 * 1024)); put('just.txt', 'needle\n' + 'z'.repeat(1024 * 1024 - 7)); // one byte more than 1 MB, and 1 MB
  put('secret/key.txt', 'needle\n'); put('closed.txt', 'needle\n');
  fs.symlinkSync('..', path.join(root, 'src', 'circle')); fs.symlinkSync(root, path.join(root, 'nested', 'self')); fs.symlinkSync('loop-b', path.join(root, 'loop-a')); fs.symlinkSync('loop-a', path.join(root, 'loop-b'));
  fs.symlinkSync('code/app.ts', path.join(root, 'link.ts')); fs.symlinkSync('nowhere', path.join(root, 'broken.ts')); fs.symlinkSync(os.tmpdir(), path.join(root, 'outside'));
  fs.chmodSync(path.join(root, 'closed.txt'), 0); fs.chmodSync(path.join(root, 'secret'), 0);
  return root;
}

const words = ['needle', 'Needle', 'größe', 'übung', 'STRASSE', 'straße', 'বাংলা', 'caf\u00e9', 'cafe\u0301', '\u{1F600}', '\u{1F600}needle', 'foo(1)', "'", ' ', '\t', '.', 'x', 'zzqq_none', 'needle one\r', 'needle\nneedle', '\\', '$&', '-n', '--files', '\uFEFF'];
const regexes = ['need.e', '^needle', 'needle$', '\\bneedle\\b', 'n(e+)dle|foo', 'function\\s+\\w+Session', '(?i)NEEDLE', '^', '$', '^$', 'needle.*needle', '[ä-ü]', '\\p{Bengali}+', '\\w+', '\\d{2,}', '.{300,}', 'x*', '(?=needle)', '(needle)\\1', 'foo(', '[', '*', 'a{2,1}', '\\', '\\u0041', '(?<name>needle)', '\\x41', '\\n', 'needle\\s', '[^a-z]needle', '\\Bneedle', '(?s)needle.foo', '\\z'];

test('search in the workspace: the same answers as ripgrep and its fallback', both, async (t) => {
  const cwd = project(t);
  const linked = path.join(temp(t, 'link'), 'project'); fs.symlinkSync(cwd, linked);
  const both = new Compare();
  const ask = async (opts) => {
    const flat = ({ matches, ...r }) => [JSON.stringify(r), ...matches.map((m) => JSON.stringify(m)).sort()];
    const got = await searchWorkspace(opts);
    both.same({ ...opts, allowFile: String(opts.allowFile) }, flat(got), flat(await without(() => searchWorkspace(opts))));
    return got;
  };
  const all = { cwd, maxResults: 100000 };
  for (const caseSensitive of [false, true]) for (const wholeWord of heavy ? [false, true] : [caseSensitive]) {
    for (const query of words) await ask({ ...all, query, caseSensitive, wholeWord });
    for (const query of regexes) await ask({ ...all, query, isRegex: true, caseSensitive, wholeWord });
  }
  for (const includeGlob of ['*.ts', '*.{js,md}', 'src/**', '/src/*.js', 'code', '**/code/**', '*.log', '.hidden.js', '!*.txt', 'Größe/*', '*nfd*', '[', 'with space*', '{a,b', '*.TS']) await ask({ ...all, query: 'needle', includeGlob });
  for (const excludeGlobs of [['*.txt'], ['src/**', 'code'], ['!src'], ['/code/app.ts'], ['**/*.{ts,js}', ''], ['বাংলা'], ['caf\u00e9*']]) await ask({ ...all, query: 'needle', excludeGlobs, excludeGlob: 'keep.log' });
  for (const allowFile of [(f) => /\.txt$/.test(f), () => false, (f) => { if (/a/.test(path.basename(f))) throw new Error('no'); return true; }]) await ask({ ...all, query: 'needle', allowFile });
  for (const sub of ['src', 'code/a', 'বাংলা', 'src/circle', 'empty.txt', 'node_modules/pkg', 'dist', 'secret', 'outside-none']) await ask({ ...all, cwd: path.join(cwd, sub), query: 'needle' });
  assert.ok((await ask({ ...all, cwd: linked, query: 'needle' })).matches.length > 40);
  both.end(heavy ? 260 : 140);
});

test('search in the workspace: the limit, refused files, matches as they come, stopping', rust, async (t) => {
  const cwd = temp(t, 'limit');
  for (let i = 0; i < 400; i++) fs.writeFileSync(path.join(cwd, `f${String(i).padStart(3, '0')}.txt`), 'needle a\nneedle b\nneedle c\n');
  for (const maxResults of [1, 2, 7, 500, 1199]) {
    const r = await searchWorkspace({ cwd, query: 'needle', maxResults });
    assert.equal(r.matches.length, maxResults); assert.equal(r.truncated, true);
    assert.equal(new Set(r.matches.map((m) => m.file + m.line)).size, maxResults);
  }
  assert.equal((await searchWorkspace({ cwd, query: 'needle', maxResults: 1201 })).truncated, false);
  // Refused files never use up the limit: only one file may be read, and it is found however few matches are wanted.
  for (const only of ['f000.txt', 'f200.txt', 'f399.txt']) {
    const r = await searchWorkspace({ cwd, query: 'needle', maxResults: 3, allowFile: (f) => f.endsWith(only) });
    assert.deepEqual(r.matches.map((m) => m.relPath), [only, only, only]);
  }
  const parts = [];
  const r = await searchWorkspace({ cwd, query: 'needle', maxResults: 5000, onMatches: (l) => parts.push(...l) });
  assert.deepEqual(parts.map((m) => m.relPath + m.line).sort(), r.matches.map((m) => m.relPath + m.line).sort());
  const stop = new AbortController();
  const some = await searchWorkspace({ cwd, query: 'needle', maxResults: 5000, signal: stop.signal, onMatches: () => stop.abort() });
  assert.ok(some.matches.length > 0 && some.matches.length <= 1200);
  // Many at once, half of them given up, and nothing is left behind.
  const got = await Promise.all(Array.from({ length: 60 }, (_, i) => { const c = new AbortController(); if (i % 2) setTimeout(() => c.abort(), i % 7); return searchWorkspace({ cwd, query: 'needle b', maxResults: 5000, signal: c.signal }); }));
  for (let i = 0; i < 60; i += 2) assert.equal(got[i].matches.length, 400);
});

test('the Grep tool: the same text as ripgrep, sorted by path', both, async (t) => {
  const cwd = project(t);
  const bin = temp(t, 'bin'); // today's side takes `rg` from PATH: here ripgrep with a fixed order
  fs.writeFileSync(path.join(bin, 'rg'), `#!/bin/sh\nexec '${rgBin}' --sort path "$@"\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`; t.after(() => { process.env.PATH = oldPath; });
  const both = new Compare();
  // In a folder that cannot be entered no program starts, and today's `grep` says the same in its own words.
  const words2 = (text) => text.replace(/^(Error: )?(?:rg|grep): (?:(\/.*?): IO error for operation on \2)?/gm, '$1$2').replace(/ \(os error \d+\)$/gm, '').split('\n');
  const ask = async (args) => { const a = { cwd, head_limit: 10000, ...args }; const [x, y] = [words2(await executors.grep(a)), words2(await without(() => executors.grep(a)))]; const error = /^Error: \//.test(x[0]); both.same(args, error ? x.map((l) => l.replace('Error: ', '')).sort() : x, error ? y.map((l) => l.replace('Error: ', '')).sort() : y); };
  for (const output_mode of ['content', 'files_with_matches', 'count']) {
    if (heavy || output_mode === 'content') for (const pattern of [...words, ...regexes]) await ask({ pattern, output_mode });
    for (const glob of ['*.ts', '!*.txt', '*.{js,ts}', 'src/**', '[']) await ask({ pattern: 'needle', output_mode, glob });
    for (const type of ['ts', 'py', 'rust', 'nonsense']) await ask({ pattern: 'needle', output_mode, type });
    for (const p of ['crlf.txt', 'binary.bin', 'late-binary.txt', 'latin1.txt', 'utf16.txt', 'closed.txt', 'secret', 'link.ts', 'src/circle', '.hidden.js', 'a.log', 'node_modules', 'none.txt', 'Größe', 'big.txt', 'empty.txt']) await ask({ pattern: 'needle', output_mode, path: path.join(cwd, p) });
    for (const pattern of ['needle\\nfoo', 'foo\\(1\\)\\n', '(?s)export.*?\\}', 'needle', '^needle$', '\\n\\n', '(']) await ask({ pattern, output_mode, multiline: true });
    await ask({ pattern: 'NEEDLE', output_mode, '-i': true });
  }
  for (const context of [1, 3, '2', 'x', 1000]) for (const pattern of ['needle', 'foo', 'function']) for (const multiline of [false, true]) await ask({ pattern, context, multiline });
  for (const offset of [0, 3, 100000]) await ask({ pattern: 'needle', head_limit: 5, offset });
  const alone = temp(t, 'late'); fs.writeFileSync(path.join(alone, 'late.txt'), late(150)); // binary only after what is read first
  for (const output_mode of ['content', 'files_with_matches', 'count']) for (const pattern of ['needle', 'after', 'line']) await ask({ cwd: alone, pattern, output_mode });
  both.end(heavy ? 310 : 190);
});

test('search text: byte for byte what `rg --sort path` prints', both, async (t) => {
  const cwd = project(t);
  const both = new Compare();
  const ask = async (o) => {
    const q = { mode: 'content', cwd, target: cwd, globs: [], context: 0, maxOut: 1 << 28, ...o };
    const args = ['-n', '--no-heading', '--color', 'never', '--null', '--sort', 'path', ...(q.ignoreCase ? ['-i'] : []), ...(q.multiline ? ['-U'] : []), ...{ content: [], files: ['--files-with-matches'], count: ['--count'] }[q.mode],
      ...(q.context ? ['-C', String(q.context)] : []), ...q.globs.flatMap((g) => ['-g', g]), ...(q.type ? ['-t', q.type] : []), '--', q.pattern, q.target];
    const out = spawnSync(rgBin, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
    // How far ripgrep prints a file before it meets the zero byte in it hangs on what it read before: only the first line is compared.
    const lines = (text) => text.split('\n').filter((l) => !/late-binary\.txt(\0(?!1:)|: WARNING)/.test(l));
    both.same(o, lines((await files.grep(q)).out || ''), lines(out));
  };
  for (const mode of ['content', 'files', 'count']) for (const pattern of [...words, ...regexes]) {
    if (heavy || mode === 'content') for (const more of [{}, { ignoreCase: true }, { multiline: true }, { context: 2 }]) if (pattern !== '^' || !more.multiline) await ask({ mode, pattern, ...more }); // ^ across lines takes the engine seconds, in ripgrep too
  }
  for (const globs of [['*.ts'], ['!*.txt', 'src/**'], ['*.log'], ['.*']]) for (const type of [undefined, 'js', 'md']) await ask({ pattern: 'needle', globs, type });
  for (const f of ['crlf.txt', 'binary.bin', 'late-binary.txt', 'latin1.txt', 'utf16.txt', 'link.ts', '.hidden.js', 'a.log', 'many.txt', 'long.txt']) for (const mode of ['content', 'files', 'count']) await ask({ mode, pattern: 'needle', target: path.join(cwd, f) });
  both.end(heavy ? 700 : 260);
});

test('a file that is named itself is looked at in one piece, as ripgrep does outside macOS', both, async (t) => {
  const cwd = project(t); const target = path.join(cwd, 'late-binary.txt');
  const ask = async (o) => (await files.grep({ mode: 'content', cwd, target, globs: [], context: 0, maxOut: 1 << 28, pattern: 'needle', ...o })).out;
  const [parts, piece, own] = [await ask({ whole: false }), await ask({ whole: true }), await ask({})];
  assert.match(piece, /^2603:needle after$/m); assert.doesNotMatch(parts, /^2603:/m); assert.match(parts, /binary file matches/);
  assert.strictEqual(own, process.platform === 'darwin' ? parts : piece, 'each system its own way');
  assert.strictEqual(await ask({ target: path.join(cwd, 'crlf.txt'), whole: true }), await ask({ target: path.join(cwd, 'crlf.txt'), whole: false }));
  const big = path.join(cwd, 'larger.txt'); fs.writeFileSync(big, Buffer.alloc((64 << 20) + 1, 'a line\n'));
  assert.strictEqual((await files.grep({ mode: 'content', cwd, target: big, globs: [], context: 0, maxOut: 1 << 20, pattern: 'needle', whole: true })).big, true, 'ripgrep itself is asked');
});

test('the Grep tool ends at its time or when the run is stopped, even when a disk does not answer', { skip: both.skip }, async (t) => {
  const cwd = temp(t, 'slow');
  const pipe = path.join(cwd, 'disk'); // opening it waits for a writer, as a network folder that is gone
  execFileSync('mkfifo', [pipe]);
  const old = process.env.AKRON_GREP_TIMEOUT_MS;
  process.env.AKRON_GREP_TIMEOUT_MS = '250';
  t.after(() => { if (old === undefined) delete process.env.AKRON_GREP_TIMEOUT_MS; else process.env.AKRON_GREP_TIMEOUT_MS = old; });
  const ask = { mode: 'content', cwd, target: pipe, pattern: 'x' };
  let from = Date.now();
  assert.deepEqual(await files.grep(ask, { timeoutMs: 250 }), { stopped: 'timeout' });
  assert.ok(Date.now() - from < 3000);
  const c = new AbortController(); setTimeout(() => c.abort(), 50); from = Date.now();
  assert.deepEqual(await files.grep(ask, { signal: c.signal, timeoutMs: 60000 }), { stopped: 'aborted' });
  assert.ok(Date.now() - from < 3000);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'x\n');
  assert.deepEqual(await files.grep({ ...ask, target: path.join(cwd, 'a.txt') }), { out: '1:x\n' }); // others go on meanwhile
  const fd = fs.openSync(pipe, 'r+'); await wait(50); fs.closeSync(fd); // the two threads that waited end
});

test('lines and files too large for memory go to ripgrep, a large file is stopped at once', rust, async (t) => {
  const cwd = temp(t, 'large');
  const f = path.join(cwd, 'one-line.txt');
  fs.writeFileSync(f, Buffer.alloc(70 << 20, 'abcdefg ')); fs.appendFileSync(f, 'needle\n');
  assert.equal(await files.grep({ mode: 'files', cwd, target: cwd, pattern: 'needle' }), null);
  if (rgBin) assert.match(await executors.grep({ pattern: 'needle', cwd, output_mode: 'files_with_matches' }), /one-line\.txt/);
  fs.rmSync(f);
  const lines = path.join(cwd, 'lines.txt');
  const block = Buffer.alloc(64 << 20, 'some words in a line\n');
  for (let i = 0; i < (heavy ? 16 : 1); i++) fs.appendFileSync(lines, block);
  fs.appendFileSync(lines, '\nthe needle\n');
  const memory = process.memoryUsage().rss; const from = Date.now();
  const r = await files.grep({ mode: 'content', cwd, target: cwd, pattern: 'needle' });
  assert.match(r.out, /lines\.txt\0\d+:the needle\n$/);
  if (heavy) console.log(`${(fs.statSync(lines).size / 2 ** 30).toFixed(2)} GB: ${Date.now() - from} ms, ${((process.memoryUsage().rss - memory) / 2 ** 20).toFixed(0)} MB more memory`);
  const c = new AbortController(); const cut = Date.now(); setTimeout(() => c.abort(), 5);
  await files.grep({ mode: 'count', cwd, target: cwd, pattern: 'w[a-z]rds in (a|b) line$' }, { signal: c.signal });
  assert.ok(Date.now() - cut < 1500);
});

test('universal search: the same files and lines as with ripgrep', both, async (t) => {
  const cwd = project(t);
  const bin = temp(t, 'bin'); fs.symlinkSync(rgBin, path.join(bin, 'rg'));
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`; t.after(() => { process.env.PATH = oldPath; });
  const both = new Compare();
  const key = (l) => l.map((h) => JSON.stringify(h)).sort();
  // Not "x": ripgrep names each of the 400,000 in one line, more than today's 8 MB take, and the line is lost. Rust finds it.
  assert.ok((await searchFiles({ query: 'x', cwd, limit: 5000 })).some((h) => h.rel === 'long.txt'));
  for (const query of words.filter((w) => w !== 'x')) for (const glob of [undefined, '*.txt', '!src']) {
    const ask = () => searchFiles({ query, cwd, glob, limit: 5000 });
    both.same({ query, glob }, key(await ask()), key(await without(ask)));
  }
  both.end(70);
  assert.equal((await searchFiles({ query: 'needle', cwd, limit: 4 })).length, 4);
});

test('the Glob tool: the same list as the walk in JavaScript', names, async (t) => {
  const cwd = project(t);
  let when = 1e9; // two files with one time each: the order is by time, then by name
  fs.chmodSync(path.join(cwd, 'secret'), 0o755);
  const touch = (dir) => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) touch(p); else if (f.isFile() && f.name !== 'closed.txt') { when += 0.5; fs.utimesSync(p, Math.floor(when), Math.floor(when)); } } };
  touch(cwd);
  fs.chmodSync(path.join(cwd, 'secret'), 0);
  const both = new Compare();
  const ask = async (args) => { const a = { cwd, ...args }; const got = await executors.glob(a); both.same(args, got.split('\n'), (await without(() => executors.glob(a))).split('\n')); return got; };
  for (const pattern of ['**/*', '*', '**/*.ts', '**/*.{js,ts}', 'src/**', 'src/*.js', '**/node_modules/**', 'node_modules/*/index.js', '**/.*', '.*/**', '.github/*', '**/dist/*', 'Größe/*', '**/*.md', '*nf?.txt', 'caf\u00e9*', 'cafe\u0301*', '**/*[x]*', '**/*{y}*', '**/বাংলা/*', 'code/a*/x.ts', '**/x.ts', 'link.ts', 'broken.ts', 'src/circle/*', 'none', '../*', `${cwd}/code/*.ts`, '**/*\\*', '.git/**', '**/app.??', '[a-c]*']) {
    await ask({ pattern }); await ask({ pattern, path: path.join(cwd, 'src') });
  }
  assert.match(await ask({ pattern: '**/*.ts' }), /code\/a-b\/x\.ts/);
  let deep = cwd; for (let i = 0; i < 24; i++) { deep = path.join(deep, `d${i}`); } fs.mkdirSync(deep, { recursive: true }); fs.writeFileSync(path.join(deep, 'far.ts'), '');
  assert.match(await ask({ pattern: '**/*.ts' }), /truncated/);
  both.end(60);
});

test('the tree: the same as with readdir, cut at the same place', names, async (t) => {
  const cwd = project(t);
  for (let d = 0; d < 40; d++) { fs.mkdirSync(path.join(cwd, 'wide', `d${d}`, 'in'), { recursive: true }); for (let f = 0; f < d; f++) fs.writeFileSync(path.join(cwd, 'wide', `d${d}`, 'in', `F${f}.${f % 2 ? 'ts' : 'md'}`), ''); }
  for (const opts of [{}, { includeIgnored: true }, { maxEntries: 1 }, { maxEntries: 30 }, { maxEntries: 200 }, { maxEntries: 333 }, { maxDepth: 1 }, { maxDepth: 2, maxEntries: 60 }, { under: 'src' }, { under: 'wide/d7' }, { under: 'src/circle' }, { under: '../x' }, { exclude: ['*.ts', 'wide/d1*'] }, { under: 'wide', exclude: ['**/in'] }]) {
    const a = await fsWatcher.readTreeAsync(cwd, opts);
    assert.deepEqual(a, fsWatcher.readTree(cwd, opts), JSON.stringify(opts));
    assert.deepEqual(a, await without(() => fsWatcher.readTreeAsync(cwd, opts)), JSON.stringify(opts));
  }
});

/** No way back to fs.watch in this test: without this a watcher that silently is not Rust's would pass too. */
const onlyRust = (t) => { const real = fs.watch; fs.watch = () => { throw new Error('fs.watch was used'); }; t.after(() => { fs.watch = real; }); };
const seen = (events) => [...new Set(events.flat().map((e) => e.relPath))].sort();
/** Watches, does the work, and gives what was reported. */
async function watched(root, work, enough = () => true) {
  const got = [];
  const r = fsWatcher.watchWorkspace(root, (e) => { got.push(e); }, 'test');
  assert.equal(r.ok, true);
  await wait(350);
  got.length = 0;
  try { await work(); await until(() => got.length && enough(got)); await wait(400); } finally { fsWatcher.unwatchWorkspace(root, 'test'); }
  return got;
}

test('watching: the same paths as fs.watch, in the same form', mac, async (t) => {
  const step = (root) => async () => {
    const p = (f) => path.join(root, f);
    fs.writeFileSync(p('src/new.txt'), 'x'); fs.appendFileSync(p('src/old.txt'), 'x'); fs.renameSync(p('src/from.txt'), p('src/to.txt')); fs.rmSync(p('src/gone.txt')); fs.mkdirSync(p('src/dir/deeper'), { recursive: true });
    fs.writeFileSync(p('src/Größe.txt'), ''); fs.writeFileSync(p('src/cafe\u0301.txt'), ''); fs.writeFileSync(p('src/ফাইল.txt'), ''); fs.writeFileSync(p('src/build/kept.js'), '');
    for (const f of ['.git/index', 'node_modules/a/i.js', 'src/node_modules/b.js', 'dist/x.js', 'build/x.js', 'src/a.akron-tmp-1', 'src/__pycache__/c.pyc']) fs.writeFileSync(p(f), 'x');
    fs.writeFileSync(p('src/last.txt'), 'x');
  };
  const make = () => {
    const root = temp(t, 'watch');
    for (const d of ['src/build', '.git', 'node_modules/a', 'src/node_modules', 'dist', 'build', 'src/__pycache__']) fs.mkdirSync(path.join(root, d), { recursive: true });
    for (const f of ['old', 'from', 'gone']) fs.writeFileSync(path.join(root, `src/${f}.txt`), 'x');
    return root;
  };
  const last = (got) => seen(got).includes('src/last.txt');
  const [r1, r2] = [make(), make()];
  await wait(600); // what was made just now must not be told as news
  const a = await watched(r1, step(r1), last);
  const b = await without(() => watched(r2, step(r2), last));
  const own = (l) => l.filter((f) => f !== 'src'); // whether the folder's own time counts as a change is up to the system
  assert.deepEqual(own(seen(a)), own(seen(b)));
  assert.deepEqual(own(seen(a)), ['src/Größe.txt', 'src/build/kept.js', 'src/cafe\u0301.txt', 'src/dir', 'src/dir/deeper', 'src/from.txt', 'src/gone.txt', 'src/last.txt', 'src/new.txt', 'src/old.txt', 'src/to.txt', 'src/ফাইল.txt'].sort());
  const one = a.flat().find((e) => e.relPath === 'src/new.txt');
  assert.deepEqual(one, { cwd: r1, relPath: 'src/new.txt', path: path.join(r1, 'src/new.txt'), eventType: 'rename' });
  assert.deepEqual(Object.keys(b.flat()[0]), Object.keys(one));
});

test('watching: an install of packages says nothing, thousands of changes come joined and whole', mac, async (t) => {
  onlyRust(t);
  const root = temp(t, 'storm');
  fs.mkdirSync(path.join(root, 'node_modules')); fs.mkdirSync(path.join(root, 'src'));
  await wait(400);
  let lists = 0;
  const w = files.watch({ root, any: ['node_modules'], top: [], ms: 120, quiet: true }, () => { lists++; });
  for (let i = 0; i < 3000; i++) { if (i % 30 === 0) fs.mkdirSync(path.join(root, 'node_modules', `p${i / 30}`)); fs.writeFileSync(path.join(root, 'node_modules', `p${Math.floor(i / 30)}`, `${i}.js`), 'x'); }
  await wait(600);
  assert.equal(lists, 0);
  w.close();
  const got = await watched(root, () => { for (let i = 0; i < 4000; i++) fs.writeFileSync(path.join(root, 'src', `${i}.js`), 'x'); }, (g) => seen(g).filter((f) => f.endsWith('.js')).length === 4000 || seen(g).includes(''));
  if (!seen(got).includes('')) assert.equal(seen(got).filter((f) => f.endsWith('.js')).length, 4000); // '' = the system lost some and says so
  assert.ok(got.length < 40, `${got.length} lists for 4000 files`);
});

test('watching: a root that is renamed, deleted and made again', mac, async (t) => {
  onlyRust(t);
  const base = temp(t, 'root'); const root = path.join(base, 'project');
  fs.mkdirSync(root); await wait(400);
  const got = await watched(root, async () => {
    fs.renameSync(root, root + '-moved'); await wait(400);
    fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'again.txt'), 'x'); await wait(400);
    fs.rmSync(root, { recursive: true }); await wait(300);
    fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'third.txt'), 'x');
  }, (g) => seen(g).includes('third.txt'));
  assert.ok(seen(got).includes(''), 'the folder itself is reported');
  assert.ok(seen(got).includes('again.txt') && seen(got).includes('third.txt'), String(seen(got)));
});

test('watching: many folders, one inside another, each hears its own; after close nothing', mac, async (t) => {
  onlyRust(t);
  const base = temp(t, 'many');
  const got = new Map(); const open = [];
  for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(base, `p${i}`, 'in'), { recursive: true });
  await wait(400);
  const start = (key, root) => { got.set(key, new Set()); open.push([key, files.watch({ root, any: [], top: [], ms: 60 }, (l) => { for (const [p] of l) got.get(key).add(p); })]); };
  for (let i = 0; i < 30; i++) start(`p${i}`, path.join(base, `p${i}`));
  start('all', base); start('twin', path.join(base, 'p3')); start('inner', path.join(base, 'p3', 'in'));
  await wait(300);
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(base, `p${i}`, 'in', `f${i}.txt`), 'x');
  await until(() => [...got].every(([k, s]) => (k === 'all' ? s.size >= 30 : s.size >= 1)));
  for (let i = 0; i < 30; i++) { assert.ok(got.get(`p${i}`).has(`in/f${i}.txt`)); assert.ok(got.get('all').has(`p${i}/in/f${i}.txt`)); assert.equal([...got.get(`p${i}`)].filter((f) => f.endsWith('.txt')).length, 1); }
  assert.ok(got.get('twin').has('in/f3.txt') && got.get('inner').has('f3.txt'));
  for (const [k, w] of open.splice(0, 31)) { w.close(); got.get(k).clear(); }
  fs.writeFileSync(path.join(base, 'p3', 'in', 'later.txt'), 'x');
  await until(() => got.get('inner').has('later.txt'));
  assert.ok(got.get('inner').has('later.txt') && got.get('twin').has('in/later.txt'));
  assert.equal(got.get('p3').size + got.get('all').size, 0);
  for (const [, w] of open) { w.close(); w.close(); }
});

/** Tells every watched folder that the system gave up on it. */
const fail = () => { for (let id = 1; id < 20000; id++) native.area('files').emit('watchError', { id, error: 'the system gave up' }); };

test('watching: two owners, a window that is gone, an error of the system', mac, async (t) => {
  onlyRust(t);
  const root = temp(t, 'owners'); const write = (f) => fs.writeFileSync(path.join(root, f), 'x');
  await wait(400);
  let a = 0; let b = 0;
  t.after(() => fsWatcher.unwatchAll());
  assert.equal(fsWatcher.watchWorkspace(root, () => { a++; return false; }, 'A').alreadyWatching, undefined);
  assert.equal(fsWatcher.watchWorkspace(root, () => { b++; }, 'B').alreadyWatching, true);
  await wait(300); a = 0; b = 0;
  fsWatcher.watchWorkspace(root, () => { a++; return false; }, 'A');
  write('f.txt'); await until(() => b >= 1); await wait(300);
  const before = b;
  write('g.txt'); await until(() => b > before); await wait(300);
  assert.equal(a, 1, 'a callback that gives false is called once'); assert.ok(b > before);
  assert.doesNotThrow(fail);
  assert.equal(fsWatcher.watchWorkspace(root, () => { a++; }, 'A').alreadyWatching, undefined, 'after an error the folder can be watched again');
  await wait(300); a = 0; write('h.txt');
  assert.ok(await until(() => a >= 1));
});

test('watching: a task of the scheduler starts on its file, not on packages, and an error does not end the app', mac, async (t) => {
  onlyRust(t);
  const { createScheduler } = require('../electron/scheduler');
  const base = temp(t, 'sched'); const cwd = path.join(base, 'proj');
  for (const d of ['src', 'node_modules/a', '.claude']) fs.mkdirSync(path.join(cwd, d), { recursive: true });
  await wait(400);
  const runs = [];
  const sched = createScheduler({ dataDir: path.join(base, 'data'), durableFile: path.join(base, '.claude', 'scheduled_tasks.json') });
  t.after(() => { try { sched.stop(); } catch (_) {} });
  sched.create({ name: 'W', prompt: 'w', cwd, triggers: [{ id: 'w', type: 'watch', watchGlob: '*.ts', watchGit: false, debounceMs: 200 }] });
  sched.start(async (...a) => { runs.push(JSON.stringify(a)); return { output: 'ok' }; }, () => {});
  await wait(400);
  for (const f of ['node_modules/a/x.ts', '.claude/x.ts', 'src/readme.md']) fs.writeFileSync(path.join(cwd, f), 'x');
  await wait(900);
  assert.equal(runs.length, 0);
  fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'x');
  assert.ok(await until(() => runs.length === 1));
  assert.doesNotThrow(fail);
});

test('the code index of a project is the same with and without Rust, also after changes', rust, async (t) => {
  const index = require('../electron/ide/codebase-index'); await index._engineReady();
  const base = temp(t, 'index'); const root = path.join(base, 'project'); const put = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  put('.gitignore', 'out/\n*.log\n!keep.log\n'); put('lib/.gitignore', 'made.js\n');
  for (const [rel, text] of [['main.js', 'function first() { return 1; }\n'], ['b.py', 'def two():\n    return 2\n'], ['out/no.js', 'x'], ['x.log', 'x'], ['keep.log', 'x'], ['lib/made.js', 'x'], ['lib/a b ü.js', 'const c = 3;\n'], ['lib/deep/er/z.ts', 'export const z = 26;\n'], ['node_modules/p/index.js', 'x'], ['empty.js', ''], ['big.js', `// ${'x'.repeat(index.MAX_FILE_BYTES + 10)}\n`]]) put(rel, text);
  for (let n = 0; n < 300; n++) put(`many/${n % 7}/f${n}.js`, `const v${n} = ${n};\n`);
  if (process.platform !== 'win32') { fs.symlinkSync('main.js', path.join(root, 'link.js')); fs.symlinkSync('/', path.join(root, 'all')); }
  const old = new Date(1700000000123); fs.utimesSync(path.join(root, 'main.js'), old, old);
  const pass = (dbFile, more = {}) => { const r = index._engineRun('pass', { root, dbFile, ...more }); delete r.dbFile; return r; };
  const both = async (more) => [pass(path.join(base, 'rust.sqlite'), more), await without(() => pass(path.join(base, 'js.sqlite'), more))];
  const [a, b] = await both(); assert.deepEqual(a, b); assert.ok(a.indexed > 304 && a.indexed < 315, String(a.indexed)); assert.equal(a.truncated, false);
  fs.rmSync(path.join(root, 'b.py')); put('main.js', 'function other() { return 5; }\n'); put('new/one.js', 'const n = 1;\n');
  const [c, d] = await both(); assert.deepEqual(c, d); assert.deepEqual([c.indexed, c.removed], [2, 1]); assert.notEqual(c.merkleRoot, a.merkleRoot);
  const [e, f] = await both({ maxFiles: 50 }); assert.deepEqual(e, f); assert.equal(e.truncated, true);
  // What Rust wrote down is what JavaScript finds unchanged: the times of last change are the same to the millisecond.
  const g = await without(() => pass(path.join(base, 'rust.sqlite'))); assert.deepEqual([g.indexed, g.merkleRoot], [0, c.merkleRoot]);
  index._engineRun('closeAll');
});
