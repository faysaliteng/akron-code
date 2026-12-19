'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Re-hunt round 2, 12 Dec 2026: detached-HEAD worktree removal lost commits; swarm per-file fallback copied a
// rename; browser (SSO) sign-in was blocked by the license gate; a trial got a stale end date; non-object
// tool arguments reached MCP servers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

test('a detached-HEAD worktree with commits on no branch is not safe to remove', async () => {
  const ws = require('../electron/worktree-safety');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akr-wt-')));
  const repo = path.join(root, 'r');
  const g = (args, cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
  fs.mkdirSync(repo);
  g(['init', '-q']); g(['config', 'user.email', 't@example.com']); g(['config', 'user.name', 't']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); g(['add', '.']); g(['commit', '-qm', 'a']);
  const wt = path.join(root, 'wt');
  g(['worktree', 'add', '-q', '--detach', wt]);
  fs.writeFileSync(path.join(wt, 'b.txt'), 'b'); g(['add', '.'], wt); g(['commit', '-qm', 'b'], wt);
  const c = await ws.checkWorktree(wt);
  assert.equal(c.orphanCommits, 1);
  assert.equal(c.safe, false);
  assert.ok(c.reasons.some((r) => /on no branch/.test(r)));
  const r = await ws.safeRemove(wt, {});
  assert.notEqual(r && r.ok, true);
  assert.ok(fs.existsSync(wt));
});

test('swarm lists renames as delete + add for the per-file fallback', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /'diff', '--no-renames', '--name-only', `HEAD\.\.\.\$\{branch\}`/);
});

test('browser (SSO) sign-in channels are open before a license exists', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'license-guard.js'), 'utf8');
  const open = src.slice(src.indexOf('const OPEN'), src.indexOf(']);', src.indexOf('const OPEN')));
  assert.match(open, /'autobot:licenseLinkStart'/);
  assert.match(open, /'autobot:licenseLinkPoll'/);
});

test('a trialing license carries the trial end, not an older paid_until', { skip: privatePart('website/app') }, async () => {
  const { createLicenseSigner } = await import('../website/app/lib/licsign.js');
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const signer = createLicenseSigner(privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'));
  const now = Date.parse('2026-12-12T00:00:00Z');
  const decode = (tok) => JSON.parse(Buffer.from(tok.split('.')[0], 'base64url').toString('utf8'));
  const trial = decode(signer.sign({ id: 1, email: 'a@example.com' }, 'd', { active: true, status: 'trialing', paid_until: '2026-11-01T00:00:00Z', trial_ends_at: '2026-12-30T00:00:00Z' }, now));
  assert.equal(trial.end, Date.parse('2026-12-30T00:00:00Z'));
  const paid = decode(signer.sign({ id: 1, email: 'a@example.com' }, 'd', { active: true, status: 'active', paid_until: '2027-01-12T00:00:00Z', trial_ends_at: '2026-10-01T00:00:00Z' }, now));
  assert.equal(paid.end, Date.parse('2027-01-12T00:00:00Z'));
});

test('MCP tools never receive unparsed arguments', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  const i = src.indexOf('Promise.resolve(opts.callMcpTool(name, args');
  assert.ok(i > 0);
  assert.match(src.slice(i - 900, i), /if \(args && args\._parse_error\) \{/);
});

test('owner rule: card and password fields do not stop the browser bot; the final pay click still asks', () => {
  const v2 = require('../electron/browser-bot-v2');
  const g = v2.detectHumanGate({ url: 'https://shop.example/checkout', text: 'Credit card number CVC Place your order' });
  assert.equal(g.gated, false);
  assert.equal(g.gateType, 'checkout');
  assert.match(g.note, /card details/);
  assert.match(g.note, /before the final Place order \/ Pay click/);
  assert.equal(v2.detectHumanGate({ text: 'verify you are human' }).gated, true);
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'resources', 'akron-browser-bot', 'background', 'prompts.js'), 'utf8');
  assert.match(prompt, /You may type the emails, passwords and card details/);
  assert.doesNotMatch(prompt, /Never type passwords, card numbers/);
});

test('a released lane gives its Redis database number back', async () => {
  const ldb = require('../electron/lanes-db');
  const lanes = require('../electron/lanes');
  const vars = { REDIS_URL: 'redis://127.0.0.1:6379/0' };
  const a = ldb.redisForLane(vars, 901);
  await lanes.releaseLane({ index: 901 });
  const b = ldb.redisForLane(vars, 902);
  assert.equal(JSON.stringify(b.url || b), JSON.stringify(a.url || a).replace('901', '902'));
  await lanes.releaseLane({ index: 902 });
});

test('the agent\'s Write tool cannot change the folder-trust record', () => {
  const sandbox = require('../electron/sandbox');
  const home = process.env.AUTOBOT_HOME;
  const r = sandbox.isWriteAllowed(path.join(home, 'project-trust.json'));
  assert.equal(r.allowed, false);
  assert.match(r.reason, /Allow for this folder/);
  assert.equal(sandbox.isWriteAllowed(path.join(home, 'notes.txt')), true);
});

test('compaction holds the send lock and keeps messages that arrived while it ran', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  const i = src.indexOf('const compactConversation = useCallback');
  const body = src.slice(i, i + 2500);
  assert.match(body, /sendingLocksRef\.current\.add\(targetConvId\)/);
  assert.match(body, /finally \{ if \(lockedHere\) \{ sendingLocksRef\.current\.delete\(targetConvId\)/);
  assert.match(body, /messages: \[\.\.\.res\.compactedMessages, \.\.\.\(c\.messages \|\| \[\]\)\.filter\(\(m\) => !snap\.has\(mkey\(m\)\)\)\]/);
});

test('the sign-in screen can open the browser and read the version before a license exists', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'license-guard.js'), 'utf8');
  const set = src.slice(src.indexOf('const OPEN = new Set(['), src.indexOf(']);', src.indexOf('const OPEN = new Set([')));
  const live = set.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  for (const ch of ['autobot:openExternal', 'autobot:getVersion', 'autobot:licenseLinkPoll', 'autobot:getAppearance']) assert.ok(live.includes(`'${ch}'`), ch);
});
