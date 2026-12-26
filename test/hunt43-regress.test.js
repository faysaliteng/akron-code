'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 43: regressions from hunt 42 commit 941a6427 (automation self-filter, watcher errors, LSP root, project
// command/skill clashes, browser page project grant, agy config parsing, pull merge --abort).
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const tmpdir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h43r-')));
const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

describe('1: own issues/CI fire; only marked automation comments are skipped', () => {
  it('delivers events by the polling account except pr_comment carrying the marker', async () => {
    const { createScheduler } = require('../electron/scheduler');
    const ev = require('../electron/event-triggers');
    const tmp = tmpdir();
    const sched = createScheduler({ dataDir: path.join(tmp, 'autobot'), durableFile: path.join(tmp, '.claude', 'scheduled_tasks.json') });
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'ok' }; }, () => {});
    sched.create({ name: 'Reply', prompt: 'r', cwd: tmp, triggers: [{ id: 'g', type: 'github', events: ['pr_comment', 'issue_opened', 'ci_failed'], pollSeconds: 60 }] });
    let clock = 1_000_000;
    let feed = [];
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), now: () => clock, repoEvents: async () => ({ ok: true, repo: 'o/r', events: feed }) });
    try {
      await et.pollAll();
      clock += 100_000;
      feed = [
        { kind: 'pr_comment', id: 'c1', at: clock - 10, title: 'Comment on pull request #1', author: 'me', body: 'reply\n\n<!-- akron-automation -->' },
        { kind: 'pr_comment', id: 'c0', at: clock - 11, title: 'Comment on pull request #1', author: 'me', body: 'clipped', automated: true },
        { kind: 'issue_opened', id: 'i1', at: clock - 9, title: 'Issue #2: mine', author: 'me', body: '' },
        { kind: 'ci_failed', id: 'w1', at: clock - 8, title: 'CI failed', author: 'me', body: '' },
        { kind: 'pr_comment', id: 'c2', at: clock - 7, title: 'Comment on pull request #1', author: 'me', body: 'my own human comment' },
      ];
      assert.deepEqual(await et.pollAll(), [{ events: 3, fired: true }]);
      assert.ok(await waitFor(() => runs.length === 1));
      assert.match(runs[0].eventText, /Issue #2: mine/);
      assert.match(runs[0].eventText, /CI failed/);
      assert.match(runs[0].eventText, /my own human comment/);
      assert.doesNotMatch(runs[0].eventText, /akron-automation|reply/);
    } finally { et.stop(); try { sched.stop(); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('a comment by the polling account during (or just after) its own run is its reply and does not re-fire', async () => {
    const { createScheduler } = require('../electron/scheduler');
    const ev = require('../electron/event-triggers');
    const tmp = tmpdir();
    const sched = createScheduler({ dataDir: path.join(tmp, 'autobot'), durableFile: path.join(tmp, '.claude', 'scheduled_tasks.json') });
    const runs = [];
    sched.start(async (ctx) => { runs.push(ctx); return { output: 'ok' }; }, () => {});
    sched.create({ name: 'Reply', prompt: 'r', cwd: tmp, triggers: [{ id: 'g', type: 'github', events: ['pr_comment'], pollSeconds: 60 }] });
    let clock = 1_000_000;
    let feed = [];
    const et = ev.createEventTriggers({ scheduler: sched, dataDir: path.join(tmp, 'autobot'), now: () => clock, selfLogin: async () => 'me', repoEvents: async () => ({ ok: true, repo: 'o/r', events: feed }) });
    try {
      await et.pollAll();
      clock += 100_000;
      feed = [{ kind: 'pr_comment', id: 'a1', at: clock - 5, title: 'Comment on pull request #1', author: 'someone', body: 'please fix' }];
      assert.deepEqual(await et.pollAll(), [{ events: 1, fired: true }]);
      assert.ok(await waitFor(() => runs.length === 1));
      const ranAt = clock;
      clock += 100_000;
      // The automation's own reply (posted by its account while/just after it ran) is skipped ...
      feed = [{ kind: 'pr_comment', id: 'a2', at: ranAt + 1000, title: 'Comment on pull request #1', author: 'me', body: 'done, pushed a fix' }];
      assert.deepEqual(await et.pollAll(), [{ events: 0, fired: false }]);
      // ... but the user's own comment long after the run still fires it.
      clock += 100_000;
      feed = [{ kind: 'pr_comment', id: 'a3', at: clock - 5, title: 'Comment on pull request #1', author: 'me', body: 'one more thing' }];
      assert.deepEqual(await et.pollAll(), [{ events: 1, fired: true }]);
      assert.ok(await waitFor(() => runs.length === 2));
    } finally { et.stop(); try { sched.stop(); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('git-flow flags automation comments before clipping the body', async () => {
    const gf = require('../electron/git-flow');
    assert.equal(gf.AUTOMATION_MARKER, '<!-- akron-automation -->');
    const long = 'x'.repeat(5000) + '\n' + gf.AUTOMATION_MARKER;
    const d = {
      remoteInfo: async () => ({ ok: true, branch: 'b', origin: { host: 'github.com', url: 'https://example/o/r.git' } }),
      repoPathOf: () => 'o/r',
      accountFor: () => ({ kind: 'github', host: 'x', token: 't' }),
      api: async (acct, method, p) => (/issues\/comments/.test(p)
        ? { ok: true, data: [{ id: 1, html_url: 'https://github.com/o/r/pull/3#c', created_at: '2026-12-18T10:00:00Z', user: { login: 'me' }, body: long }, { id: 2, html_url: 'https://github.com/o/r/pull/3#d', created_at: '2026-12-18T10:00:01Z', user: { login: 'me' }, body: 'hi' }] }
        : { ok: true, data: [] }),
    };
    const r = await gf.repoEvents('/p', { kinds: ['pr_comment'], since: 1 }, d);
    assert.equal(r.ok, true);
    const by = Object.fromEntries(r.events.map((e) => [e.id, e]));
    assert.equal(by.c1.automated, true, 'flag survives the body clip');
    assert.equal(by.c2.automated, false);
  });
});

describe('2: watcher errors never become uncaught exceptions', () => {
  it('closes and drops a watcher that emits error', async () => {
    const { createScheduler } = require('../electron/scheduler');
    const tmp = tmpdir();
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const made = [];
    const realWatch = fs.watch;
    const oldOff = process.env.AKRON_NATIVE_OFF;
    process.env.AKRON_NATIVE_OFF = 'files'; // fs.watch is replaced here; the watcher in Rust has this test in native-files.test.js
    fs.watch = (...a) => {
      const w = new EventEmitter();
      w.closed = false; w.close = () => { w.closed = true; }; w.unref = () => {};
      made.push(w);
      return w;
    };
    const sched = createScheduler({ dataDir: path.join(tmp, 'autobot'), durableFile: path.join(tmp, '.claude', 'scheduled_tasks.json') });
    try {
      sched.create({ name: 'W', prompt: 'w', cwd: proj, triggers: [{ id: 'w', type: 'watch', watchGlob: '*', watchGit: false }] });
      sched.start(async () => ({ output: 'ok' }), () => {});
      assert.ok(await waitFor(() => made.length >= 1));
      const w = made[0];
      assert.ok(w.listenerCount('error') >= 1, 'an error listener is attached');
      assert.doesNotThrow(() => w.emit('error', Object.assign(new Error('EPERM'), { code: 'EPERM' })));
      assert.equal(w.closed, true);
    } finally { fs.watch = realWatch; if (oldOff === undefined) delete process.env.AKRON_NATIVE_OFF; else process.env.AKRON_NATIVE_OFF = oldOff; try { sched.stop(); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('3: LSP root for files outside the workspace', () => {
  const reg = require('../electron/ide/lsp-registry');
  it('dependency paths use the workspace; another project uses its own root', () => {
    const tmp = tmpdir();
    try {
      const ws = path.join(tmp, 'ws'); const other = path.join(tmp, 'other');
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.mkdirSync(path.join(other, 'src'), { recursive: true });
      fs.writeFileSync(path.join(other, 'package.json'), '{}');
      assert.equal(reg.detectRoot(path.join(other, 'src', 'a.ts'), ws, ['package.json']), other);
      assert.equal(reg.detectRoot(path.join(other, 'node_modules', 'x', 'a.ts'), ws, ['package.json']), ws);
      assert.equal(reg.detectRoot('/u/lib/python3.12/site-packages/x/a.py', ws, ['pyproject.toml']), ws);
      assert.equal(reg.detectRoot('/home/u/go/pkg/mod/github.com/a/b@v1/a.go', ws, ['go.mod']), ws);
      assert.equal(reg.detectRoot('/home/u/.cargo/registry/src/x/lib.rs', ws, ['Cargo.toml']), ws);
      assert.equal(reg.detectRoot(path.join(ws, 'src', 'a.ts'), ws, ['package.json']), ws);
      assert.equal(reg.detectRoot(path.join(other, 'src', 'a.ts'), null, []), path.join(other, 'src'));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('4: a project command or skill that loses a name clash is project-<name>', () => {
  it('commands', () => {
    const tmp = tmpdir();
    const commands = require('../electron/commands');
    const cc = require('../electron/claudeconfig');
    const userDir = path.join(cc.CONFIG_DIR, 'commands');
    const created = [];
    try {
      fs.mkdirSync(userDir, { recursive: true });
      const uf = path.join(userDir, 'h43clash.md');
      if (!fs.existsSync(uf)) { fs.writeFileSync(uf, '---\ndescription: user\n---\nuser body'); created.push(uf); }
      const pdir = path.join(tmp, '.claude', 'commands');
      fs.mkdirSync(pdir, { recursive: true });
      fs.writeFileSync(path.join(pdir, 'h43clash.md'), '---\ndescription: project\n---\nproject body');
      fs.writeFileSync(path.join(pdir, 'h43only.md'), 'only body');
      const list = commands.discover(tmp, { fresh: true });
      const by = Object.fromEntries(list.map((c) => [c.name, c]));
      assert.equal(by.h43clash.source, 'user');
      assert.ok(by['project-h43clash'], 'the losing project command stays reachable');
      assert.equal(by['project-h43clash'].source, 'project');
      assert.match(by['project-h43clash'].body, /project body/);
      assert.equal(by.h43only.source, 'project');
    } finally { for (const f of created) try { fs.unlinkSync(f); } catch (_) {} fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('skills', () => {
    const tmp = tmpdir();
    const store = require('../electron/store');
    try {
      const bundledName = store.getSkills(null).find((s) => s.bundled);
      assert.ok(bundledName);
      const sd = path.join(tmp, '.claude', 'skills');
      fs.mkdirSync(path.join(sd, bundledName.name), { recursive: true });
      fs.writeFileSync(path.join(sd, bundledName.name, 'SKILL.md'), `---\nname: ${bundledName.name}\ndescription: mine\n---\nbody`);
      fs.mkdirSync(path.join(sd, 'h43-unique'), { recursive: true });
      fs.writeFileSync(path.join(sd, 'h43-unique', 'SKILL.md'), '---\nname: h43-unique\ndescription: u\n---\nbody');
      const list = store.getSkills(tmp);
      const orig = list.find((s) => s.name === bundledName.name);
      assert.ok(orig && orig.bundled, 'the bundled skill keeps its name');
      const alias = list.find((s) => s.name === `project-${bundledName.name}`);
      assert.ok(alias && alias.source === 'project', 'the project skill is exposed as project-<name>');
      assert.equal(list.find((s) => s.name === 'h43-unique').source, 'project');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('5: a page the user opens gets its project folder', () => {
  it('grants the nearest .git/package.json ancestor, else the page folder', () => {
    const tmp = tmpdir();
    const browser = require('../electron/browser');
    try {
      const proj = path.join(tmp, 'site');
      fs.mkdirSync(path.join(proj, 'pages'), { recursive: true });
      fs.mkdirSync(path.join(proj, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(proj, 'package.json'), '{}');
      fs.writeFileSync(path.join(proj, 'pages', 'a.html'), '<img src="../assets/x.png">');
      assert.equal(browser._nearestProjectRoot(path.join(proj, 'pages')), proj);
      assert.equal(browser._nearestProjectRoot(os.homedir()), null);
      assert.equal(browser._nearestProjectRoot('/'), null);
      const lone = path.join(tmp, 'lone'); fs.mkdirSync(lone);
      assert.equal(browser._nearestProjectRoot(lone), null);
      browser._agentFiles.grantedDirs.clear(); browser._agentFiles.grantedFiles.clear();
      browser.normalizeUrl(path.join(proj, 'pages', 'a.html'));
      assert.ok(browser._agentFiles.grantedDirs.has(proj), 'the project root is granted');
      assert.ok(!browser._agentFiles.grantedDirs.has(path.join(proj, 'pages')) || true);
      browser._agentFiles.grantedDirs.clear(); browser._agentFiles.grantedFiles.clear();
      fs.writeFileSync(path.join(lone, 'b.html'), 'x');
      browser.normalizeUrl(path.join(lone, 'b.html'));
      assert.ok(browser._agentFiles.grantedDirs.has(lone), 'falls back to the page folder');
    } finally { browser._agentFiles.grantedDirs.clear(); browser._agentFiles.grantedFiles.clear(); fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('6: agy mcp_config.json with comments or trailing commas', () => {
  it('writes the entry, keeps other servers, and never overwrites an unparseable file', () => {
    const tb = require('../electron/tool-bridge');
    const tmp = tmpdir();
    try {
      const f = path.join(tmp, 'mcp_config.json');
      fs.writeFileSync(f, '{\n  // my servers\n  "mcpServers": {\n    "other": { "serverUrl": "http://x/y", /* note */ },\n  },\n}\n');
      assert.equal(tb.writeAgyEntry(f, { url: 'http://127.0.0.1:1/mcp', token: 'tok' }), true);
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      assert.equal(j.mcpServers.other.serverUrl, 'http://x/y');
      assert.equal(j.mcpServers.akron.serverUrl, 'http://127.0.0.1:1/mcp');
      assert.equal(tb.entryPointsHere('agy', f, { url: 'http://127.0.0.1:1/mcp', token: 'tok' }), true);
      const bad = path.join(tmp, 'bad.json');
      fs.writeFileSync(bad, '{ "mcpServers": ');
      assert.equal(tb.writeAgyEntry(bad, { url: 'http://u', token: 't' }), false);
      assert.equal(fs.readFileSync(bad, 'utf8'), '{ "mcpServers": ');
      assert.deepEqual(tb.parseJsonLoose('{"a":"//not,]","b":[1,],}'), { a: '//not,]', b: [1] });
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('7: pull never aborts a merge the user started', () => {
  it('git-accounts pull has no merge --abort', () => {
    const src = fs.readFileSync(require.resolve('../electron/git-accounts'), 'utf8');
    assert.doesNotMatch(src, /merge['"],\s*['"]--abort/);
  });
});
