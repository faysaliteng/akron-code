'use strict';
require('./helpers/seal-home');
// Hunt 53: the runners — CLI limit notices, akron-bg, the Duet/second-opinion review and the chat
// export. Every file here lives in a temp folder (the home is sealed); secrets are fakes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const POSIX = process.platform !== 'win32';
const FAKE_TOKEN = 'ghp_' + 'x'.repeat(36);
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 1. cli-notices

test('hunt53/1: a reply that mentions a limit in prose is an answer, a provider notice is a notice', () => {
  const n = require('../electron/cli-notices');
  assert.equal(n.classify('the weekly limit reached banner now clears'), null);
  assert.equal(n.classify('Fixed. The weekly limit reached banner now clears after the reset; see cli-notices.js.'), null);
  assert.equal(n.classify("Done — I made sure you've hit your usage limit is never shown twice."), null);
  assert.equal(n.classify('```\nusage limit reached · resets 6pm\n```\nThat is the string the test expects.'), null);
  // The real ones, as the CLIs print them.
  assert.equal(n.classify("You've hit your weekly limit · resets Dec 3 at 6pm (Europe/Warsaw)").kind, 'limit');
  assert.equal(n.classify("You've hit your Opus limit · resets 9pm (Europe/Warsaw)").family, 'opus');
  assert.equal(n.classify('5-hour limit reached ∙ resets 3am (Europe/Warsaw)').window, 'session');
  assert.equal(n.classify("You've hit your usage limit. Try again in 3 days 4 hours.").kind, 'limit');
  assert.equal(n.classify('⚠ Individual quota reached. Resets in 2h').kind, 'limit');
  assert.equal(n.classify("You've hit your usage limit for this model").scope, 'family');
  assert.equal(n.classify("There's an issue with the selected model (claude-x). It may not exist or you may not have access to it. Run --model to pick a different model.").kind, 'model');
  // A message the CLI itself marked synthetic is a notice whatever its shape.
  assert.equal(n.classify('the weekly limit reached banner now clears', { synthetic: true }).kind, 'limit');
  // The assistant-block call site skips text of a message that also calls tools.
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /const hasToolUse = ev\.message\.content\.some\(\(b\) => b && typeof b === 'object' && b\.type === 'tool_use'\)/);
  assert.match(src, /!state\.streamedText && \(synthetic \|\| !hasToolUse\)\) \{\n\s+const notice = cliNotices\.classify\(block\.text, \{ synthetic \}\)/);
});

// ---------------------------------------------------------------- 2-5. akron-bg

function bgHome() {
  const home = tmp('akron-h53-bg-');
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  const bg = require('../electron/bg-runner');
  const helper = bg.ensureHelper();
  const env = { ...process.env, AKRON_BG_DIR: bg.stateDir(), PATH: bg.binDir() + path.delimiter + process.env.PATH };
  const run = (args, cwd) => spawnSync(helper, args, { cwd, env, encoding: 'utf8' });
  const done = () => {
    try { bg.stopAll(); } catch (_) {}
    if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  };
  return { home, bg, helper, env, run, done };
}

test('hunt53/2: two parallel starts of the same name give one server (exclusive lock)', { skip: !POSIX }, async () => {
  const h = bgHome();
  try {
    const proj = path.join(h.home, 'proj'); fs.mkdirSync(proj);
    const one = () => new Promise((resolve) => {
      const c = spawn(h.helper, ['start', 'web', '--', 'sleep', '300'], { cwd: proj, env: h.env });
      let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
      c.on('close', () => resolve(out));
    });
    const outs = await Promise.all([one(), one()]);
    const started = outs.filter((o) => /^started: web/m.test(o)).length;
    const already = outs.filter((o) => /^already (running|starting): web/m.test(o)).length;
    assert.equal(started, 1, outs.join('\n---\n'));
    assert.equal(already, 1, outs.join('\n---\n'));
    const jobs = h.bg.list({ cwd: proj });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].command, 'sleep 300');
    // The lock is released: a third start reports the one server, and no .lock dir is left.
    assert.match(h.run(['start', 'web', '--', 'sleep', '300'], proj).stdout, /already running: web \(pid \d+\)/);
    assert.ok(!fs.existsSync(path.join(jobs[0].dir, 'web.lock')), 'lock released');
    assert.deepEqual(h.bg.stopAll(), ['web']);
  } finally { h.done(); }
});

test('hunt53/2b: the lock holds with a mkdir command that is slow and calls a lost race a success (Ubuntu 26.04)', { skip: !POSIX }, async () => {
  const h = bgHome();
  try {
    const proj = path.join(h.home, 'proj'); fs.mkdirSync(proj);
    const bin = path.join(h.home, 'fakebin'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'mkdir'), '#!/bin/sh\n[ "$1" = "-p" ] && exec /bin/mkdir "$@"\n[ -d "$1" ] && exit 1\nsleep 0.3\n/bin/mkdir "$1" 2>/dev/null\nexit 0\n', { mode: 0o755 });
    const env = { ...h.env, PATH: `${bin}:${h.env.PATH || process.env.PATH}` };
    const one = () => new Promise((resolve) => {
      const c = spawn(h.helper, ['start', 'web', '--', 'sleep', '300'], { cwd: proj, env });
      let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
      c.on('close', () => resolve(out));
    });
    const outs = await Promise.all([one(), one(), one()]);
    assert.equal(outs.filter((o) => /^started: web/m.test(o)).length, 1, outs.join('\n---\n'));
    assert.deepEqual(h.bg.stopAll(), ['web']);
  } finally { h.done(); }
});

test('hunt53/3: names are per project folder; cleaned names stay apart', { skip: !POSIX }, () => {
  const h = bgHome();
  try {
    const a = path.join(h.home, 'proj a'); const b = path.join(h.home, 'proj-b');
    fs.mkdirSync(a); fs.mkdirSync(b);
    assert.match(h.run(['start', 'web', '--', 'sleep', '300'], a).stdout, /^started: web/m);
    assert.match(h.run(['start', 'web', '--', 'sleep', '301'], b).stdout, /^started: web/m, 'project B gets its own web');
    assert.equal(h.bg.list().length, 2);
    assert.deepEqual(h.bg.list({ cwd: a }).map((j) => j.command), ['sleep 300']);
    assert.deepEqual(h.bg.list({ cwd: b }).map((j) => j.command), ['sleep 301']);
    assert.equal(h.bg.list({ cwd: b })[0].project, b);
    const own = h.run(['list'], b).stdout;
    assert.match(own, /sleep 301/); assert.doesNotMatch(own, /sleep 300/);
    const all = h.run(['list', '--all'], b).stdout;
    assert.match(all, /sleep 300/); assert.match(all, /sleep 301/); assert.match(all, /proj a/);
    assert.match(h.run(['logs', 'web'], a).stdout + h.run(['logs', 'web'], a).stderr, /^(?!no log)/);
    // `a/b` and `a b` were both `a-b`.
    assert.match(h.run(['start', 'a/b', '--', 'sleep', '302'], a).stdout, /^started: a-b-\d+/m);
    assert.match(h.run(['start', 'a b', '--', 'sleep', '303'], a).stdout, /^started: a-b-\d+/m);
    assert.equal(h.bg.list({ cwd: a }).length, 3);
    // stop from the right folder stops that folder's server only.
    assert.match(h.run(['stop', 'web'], b).stdout, /stopped: web/);
    assert.deepEqual(h.bg.list({ cwd: b }), []);
    assert.equal(h.bg.list({ cwd: a }).length, 3);
    assert.equal(h.bg.stopAll().length, 3);
  } finally { h.done(); }
});

test('hunt53/4: a pid record is trusted only when the start time matches (a recycled pid is stale)', { skip: !POSIX }, async () => {
  const h = bgHome();
  const child = spawn('sleep', ['300'], { stdio: 'ignore' });
  try {
    await sleep(150);
    const dir = path.join(h.bg.stateDir(), 'p-424242'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'project'), '/tmp/elsewhere\n');
    const pidf = path.join(dir, 'web.pid');
    // Wrong start time: another process got this pid after a reboot.
    fs.writeFileSync(pidf, `${child.pid}\nMon Jan  1 00:00:00 2001\nnpm start\n`);
    assert.deepEqual(h.bg.list(), []);
    assert.ok(!fs.existsSync(pidf), 'the stale record is removed');
    assert.deepEqual(h.bg.stopAll(), []);
    assert.equal(child.exitCode, null, 'the unrelated process was not signalled');
    assert.equal(child.killed, false);
    // The shell helper agrees: it does not kill it either.
    fs.writeFileSync(pidf, `${child.pid}\nMon Jan  1 00:00:00 2001\nnpm start\n`);
    assert.match(h.run(['stop', 'web'], '/tmp/elsewhere'.replace(/.*/, h.home)).stdout, /not running: web/);
    await sleep(100);
    assert.equal(child.exitCode, null, 'still alive after akron-bg stop on a stale record');
    // The right start time: listed, then stopped.
    const start = h.bg.startedAt(child.pid);
    assert.ok(start, 'ps reports a start time');
    fs.writeFileSync(pidf, `${child.pid}\n${start}\nnpm start\n`);
    assert.deepEqual(h.bg.list().map((j) => [j.name, j.pid, j.command, j.project]), [['web', child.pid, 'npm start', '/tmp/elsewhere']]);
    assert.deepEqual(h.bg.stopAll(), ['web']);
    await new Promise((r) => child.once('exit', r));
    assert.equal(child.signalCode, 'SIGTERM');
  } finally { try { child.kill('SIGKILL'); } catch (_) {} h.done(); }
});

test('hunt53/5: the log rotates at the cap and a torn or unreadable record never aborts list/stopAll', { skip: !POSIX }, async () => {
  const h = bgHome();
  try {
    // Rotation: the log writer with a 2000-byte cap, fed 5000 bytes.
    const logger = h.bg.SCRIPT.match(/perl -MPOSIX -e '([^']+)'/)[1].replace(String(h.bg.LOG_MAX_BYTES), '2000');
    assert.match(logger, /rename\(\$log, "\$log\.1"\)/);
    const logf = path.join(h.home, 'rot.log');
    const r = spawnSync('perl', ['-MPOSIX', '-e', logger, '--', logf, 'sh', '-c', 'yes | head -c 3000; sleep 0.3; yes | head -c 1000'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(logf + '.1') && fs.statSync(logf + '.1').size > 0, 'one rotated copy kept, with the older output');
    assert.ok(fs.statSync(logf).size <= 2000 + 65536, 'the live log is bounded by the cap plus one read');
    assert.equal(fs.statSync(logf).size + fs.statSync(logf + '.1').size, 4000, 'no output lost');
    assert.equal(fs.statSync(logf).size, 1000, 'the live log restarted after the cap');
    // Tolerance: a record that is a folder (EISDIR), a torn record and a dead legacy record beside a live one.
    const proj = path.join(h.home, 'proj'); fs.mkdirSync(proj);
    assert.match(h.run(['start', 'web', '--', 'sleep', '300'], proj).stdout, /^started: web/m);
    const dir = h.bg.list({ cwd: proj })[0].dir;
    fs.mkdirSync(path.join(dir, 'folder.pid'));
    fs.writeFileSync(path.join(dir, 'torn.pid'), 'garbage\n');
    fs.writeFileSync(path.join(h.bg.stateDir(), 'legacy.pid'), '999999\n');
    const jobs = h.bg.list();
    assert.deepEqual(jobs.map((j) => j.name), ['web']);
    assert.ok(!fs.existsSync(path.join(dir, 'torn.pid')) && !fs.existsSync(path.join(h.bg.stateDir(), 'legacy.pid')), 'dead records removed');
    assert.deepEqual(h.bg.stopAll(), ['web'], 'stopAll reached the live server past the bad records');
    await sleep(300);
    assert.deepEqual(h.bg.list(), []);
    // The shell `list` skips them too.
    assert.match(h.run(['list'], proj).stdout, /nothing running/);
  } finally { h.done(); }
});

// ---------------------------------------------------------------- 6-7. duet review / review gate

const duetSkip = require('./helpers/private-part').core('duet-review');

function fakeDiff(extraLine) {
  return [{
    relPath: 'src/auth.js', status: 'modified', added: 2, removed: 0,
    lines: [
      { type: 'context', text: 'const x = 1;', oldLine: 1, newLine: 1 },
      { type: 'add', text: `const token = "${FAKE_TOKEN}";`, newLine: 2 },
      { type: 'add', text: extraLine || 'function login() {}', newLine: 3 },
    ],
  }];
}

test('hunt53/6: nothing sent to the second-opinion model carries a secret', { skip: duetSkip }, () => {
  const duet = require('../electron/duet-review');
  const cwd = tmp('akron-h53-duet-');
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'src', 'auth.js'), `const token = "${FAKE_TOKEN}";\nfunction login() {}\n`);
  fs.writeFileSync(path.join(cwd, 'src', 'caller.js'), `login(); // GITHUB_TOKEN=${FAKE_TOKEN}\n`);
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), `Rules\nAPI_KEY=${FAKE_TOKEN}\n`);
  const b = duet.buildDuetBundle({ cwd, diffFiles: fakeDiff() });
  for (const k of ['diffText', 'fileContextText', 'callerText', 'guidelinesText']) {
    assert.ok(!String(b[k]).includes(FAKE_TOKEN), `${k} is scrubbed`);
  }
  assert.match(b.diffText, /REDACTED/);
  assert.match(b.fileContextText, /REDACTED/);
  // review-gate: the diff of changed files (non-git fallback here) and the messages built from it.
  const rg = require('../electron/review-gate');
  const d = rg.diffFor(cwd, [path.join(cwd, 'src', 'auth.js')]);
  assert.ok(!d.includes(FAKE_TOKEN) && /REDACTED/.test(d), 'diffFor scrubs');
  const msgs = rg.reviewMessages(`+ const t = "${FAKE_TOKEN}";`, `use token ${FAKE_TOKEN}`);
  assert.ok(!JSON.stringify(msgs).includes(FAKE_TOKEN), 'reviewMessages scrubs diff and goal');
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('hunt53/7: a reviewer that does not answer is not "0 issues", and the verifier sees the whole diff', { skip: duetSkip }, async () => {
  const duet = require('../electron/duet-review');
  const cwd = tmp('akron-h53-duet2-');
  const primary = { id: 'p', model: 'claude-opus-5-5', label: 'Claude' };
  const second = { id: 's', model: 'gpt-5-codex', label: 'Codex' };
  const run = (replies) => {
    const prompts = [];
    const chatFn = async ({ messages }) => { prompts.push(messages[0].content); return { content: replies[Math.min(prompts.length - 1, replies.length - 1)] }; };
    return duet.runDuetReview({ cwd, primaryProvider: primary, secondProvider: second, diffFiles: fakeDiff('x'.repeat(40000)), chatFn }).then((r) => ({ r, prompts }));
  };
  for (const bad of ['I cannot review this change.', '', "You've hit your usage limit. Try again in 3 hours."]) {
    const { r, prompts } = await run([bad]);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.error, 'reviewer did not answer');
    assert.match(r.summary, /reviewer did not answer/);
    if (bad) assert.ok(r.summary.includes(bad.slice(0, 20)), 'the raw head is in the message');
    assert.deepEqual(r.findings, []);
    assert.equal(prompts.length, 1, 'no verifier pass on a non-answer');
  }
  assert.deepEqual(duet.parseJsonResponse('nope'), { unanswered: true, raw: 'nope' });
  // A real answer with one finding past the 32000-char cut: the verifier gets the same diff span.
  const finding = { id: 'f1', severity: 'high', file: 'src/auth.js', line: 3, title: 'bad', detail: 'd', confidence: 90 };
  const { r, prompts } = await run([JSON.stringify({ summary: 'one', findings: [finding] }), JSON.stringify({ summary: 'ok', verified: [{ id: 'p1_1', verified: true, confidence: 95 }] })]);
  assert.equal(r.ok, true);
  assert.equal(r.findings.length, 1);
  const diffText = duet.buildDuetBundle({ cwd, diffFiles: fakeDiff('x'.repeat(40000)) }).diffText;
  assert.ok(diffText.length > 32000);
  assert.ok(prompts[1].includes(diffText), 'verifier prompt holds the whole reviewer diff');
  // A verifier that does not answer is reported, not silently treated as "unverified".
  const { r: r2 } = await run([JSON.stringify({ findings: [finding] }), 'Sorry, no.']);
  assert.equal(r2.ok, true);
  assert.match(r2.summary, /verifier did not answer/);
  assert.deepEqual(r2.warnings.length, 1);
  fs.rmSync(cwd, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 8. chat export

test('hunt53/8: a JSON export carries the archived messages, no attachment payloads and no home path', () => {
  const archive = require('../electron/chat-archive');
  const dir = tmp('akron-h53-arch-');
  const home = path.join(dir, 'home', 'me');
  const png = 'data:image/png;base64,' + 'A'.repeat(300);
  archive.append(dir, 'conv1', [
    { id: 'm1', role: 'user', content: 'first question', ts: 1 },
    { id: 'm2', role: 'assistant', content: `see ${home}/proj/a.js`, ts: 2, attachments: [{ name: 'shot.png', isImage: true, size: 300, dataUrl: png }] },
    { id: 'm3', role: 'user', content: 'kept in memory too', ts: 3 },
  ]);
  const conv = { id: 'conv1', title: 'T', messages: [
    { id: 'm3', role: 'user', content: 'kept in memory too', ts: 3 },
    { id: 'm4', role: 'assistant', content: `done in ${home}/proj`, ts: 4, attachments: [{ name: 'b.png', isImage: true, size: 9, dataUrl: png }] },
  ] };
  const out = JSON.parse(archive.exportContent(JSON.stringify(conv, null, 2), { defaultName: 'T.json', home, archiveDir: dir }));
  assert.deepEqual(out.messages.map((m) => m.id), ['m1', 'm2', 'm3', 'm4'], 'archived first, in order, no duplicate of m3');
  assert.equal(out.archivedCount, 2);
  assert.equal(out.messages[0].archived, true);
  assert.equal(out.messages[1].archived, true);
  assert.equal(out.messages[2].archived, undefined);
  for (const m of out.messages) for (const a of m.attachments || []) {
    assert.equal(a.dataUrl, undefined, 'payload stripped');
    assert.ok(a.name && a.size, 'name and size kept');
    assert.match(a.dataUrlOmitted, /\d+ chars/);
  }
  const text = JSON.stringify(out);
  assert.ok(!text.includes(home), 'home folder hidden');
  assert.ok(text.includes('~/proj/a.js') && text.includes('~/proj"'), 'paths now start with ~');
  assert.ok(!text.includes('A'.repeat(100)), 'no base64 left');
  // A conversation without an archive, or without an id, exports as before (payloads stripped, home hidden).
  const plain = JSON.parse(archive.exportContent(JSON.stringify({ id: 'nothing', messages: [{ role: 'user', content: 'x' }] }), { defaultName: 'p.json', home, archiveDir: dir }));
  assert.equal(plain.messages.length, 1); assert.equal(plain.archivedCount, undefined);
  // Markdown and HTML: only the home folder changes.
  const md = `# T\n\nsee ${home}/proj/a.js and ${home}\n![image](${png})`;
  const mdOut = archive.exportContent(md, { defaultName: 'T.md', home, archiveDir: dir });
  assert.equal(mdOut, md.split(home).join('~'));
  // Text that is not a conversation comes back unchanged (and nothing throws).
  assert.equal(archive.exportContent('{ not json', { defaultName: 'x.json', home, archiveDir: dir }), '{ not json');
  assert.equal(archive.exportContent(null, { home }), '');
  // The handler uses it before the secret scrub.
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  assert.match(src, /const body = require\('\.\.\/chat-archive'\)\.exportContent\(content, \{ defaultName \}\);\n\s+fs\.writeFileSync\(r\.filePath, require\('\.\.\/secret-scrub'\)\.scrubSecrets\(body\)/);
  fs.rmSync(dir, { recursive: true, force: true });
});
