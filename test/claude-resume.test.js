'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 38: a Claude conversation whose process is gone (restart, eviction) resumes its own
// session with --resume while the prompt cache is warm, sending only the new message.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-resume-'));
process.env.AUTOBOT_HOME = home;
const cr = require('../electron/claude-resume');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const longReply = 'A'.repeat(200) + ' middle part that may change ' + 'Z'.repeat(200);
const hist = [{ role: 'user', content: 'Build the login page' }, { role: 'assistant', content: longReply }];

test('record → planResume: warm, same settings, same history → only the new message', () => {
  assert.equal(cr.file(), path.join(home, 'claude-sessions.json'));
  cr.record('c1', { sessionId: 'sess-1', key: 'k', history: hist, cwd: '/p', now: 1000 });
  const r = cr.planResume('c1', { key: 'k', incoming: [...hist, { role: 'user', content: 'Now add a logout button' }], now: 1000 + 60_000 });
  assert.deepEqual(r, { ok: true, sessionId: 'sess-1', text: 'Now add a logout button' });
  assert.ok(fs.statSync(cr.file()).mode & 0o600);
  const saved = JSON.parse(fs.readFileSync(cr.file(), 'utf8')).entries.c1.history[1].content;
  assert.ok(saved.length < 340, 'long messages are kept as their two ends only');
});

test('no resume when the cache is cold, settings changed, history was edited or nothing new was said', () => {
  const next = [...hist, { role: 'user', content: 'More' }];
  assert.equal(cr.planResume('c1', { key: 'k', incoming: next, now: 1000 + cr.WARM_MS + 1 }).reason, 'cache_cold');
  assert.equal(cr.planResume('c1', { key: 'other-model', incoming: next, now: 2000 }).reason, 'config_changed');
  assert.equal(cr.planResume('c1', { key: 'k', incoming: [{ role: 'user', content: 'Build the signup page' }, hist[1], { role: 'user', content: 'x' }], now: 2000 }).reason, 'history_edited');
  assert.equal(cr.planResume('c1', { key: 'k', incoming: hist, now: 2000 }).reason, 'history_shrank');
  assert.equal(cr.planResume('nope', { key: 'k', incoming: next, now: 2000 }).reason, 'no_session');
  assert.equal(cr.forget('c1'), true);
  assert.equal(cr.planResume('c1', { key: 'k', incoming: next, now: 2000 }).reason, 'no_session');
});

test('a deleted chat leaves neither of its two sessions behind, and what was said in it goes with them', () => {
  cr.record('gone', { sessionId: 'sess-full', key: 'k', history: hist, now: 1000 }); cr.record('gone#solo', { sessionId: 'sess-solo', key: 'k', history: hist, now: 2000 }); cr.record('gone2#solo', { sessionId: 'sess-2', key: 'k', history: hist, now: 2000 });
  assert.equal(cr.forgetChat('gone'), true); assert.equal(cr.forgetChat('gone'), false);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(cr.file(), 'utf8')).entries).filter((k) => k.startsWith('gone')), ['gone2#solo']);
});

test('Akron-made sessions are owned and the Claude Code import skips them', () => {
  cr.record('c2', { sessionId: 'akron-made-1', key: 'k', history: hist, now: 5000 });
  assert.equal(cr.isOwned('akron-made-1'), true);
  assert.equal(cr.isOwned('users-own'), false);
  const claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-home-'));
  try {
    const proj = path.join(claudeHome, 'projects', '-p');
    fs.mkdirSync(proj, { recursive: true });
    const line = (sid, text) => JSON.stringify({ type: 'user', sessionId: sid, cwd: '/p', message: { role: 'user', content: text }, timestamp: '2026-12-03T05:00:00Z' });
    fs.writeFileSync(path.join(proj, 'akron-made-1.jsonl'), line('akron-made-1', 'from akron') + '\n');
    fs.writeFileSync(path.join(proj, 'users-own.jsonl'), line('users-own', 'from the user') + '\n');
    const files = require('../electron/claude-import').findSessionFiles(claudeHome).map((f) => path.basename(f.file));
    assert.deepEqual(files, ['users-own.jsonl']);
  } finally { fs.rmSync(claudeHome, { recursive: true, force: true }); }
});

test('wired: conversation processes keep their session and resume; the key survives a restart', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /if \(resumeSessionId\) args\.push\('--resume', String\(resumeSessionId\)\);/);
  assert.match(src, /String\(mcpCfg \|\| ''\)\.replace\(\/akron-mcp-\\d\+-\/, 'akron-mcp-'\)/);
  assert.match(src, /resume = require\('\.\/claude-resume'\)\.planResume\(id, \{ key, incoming \}\)/);
  assert.match(src, /payload: cliSessionUserLine\(spec\.protocol, resume \? resume\.text : o\.fullPrompt\)/);
  // Recorded under the session's own slot (the chat, or `<chat>#solo` for its solo session).
  assert.match(src, /require\('\.\/claude-resume'\)\.record\(session\.convId, \{ sessionId: session\.claudeSessionId/);
  assert.match(src, /else if \(warm && resolved\.kind === 'claude'\) state\.ephemeralSessionId = parsed\.session_id;/);
  assert.match(src, /require\('\.\/claude-resume'\)\.removeEphemeralSession\(eph\)/);
  const cli = require('../electron/cli-runner');
  const spec = cli.warmSpecForKind ? cli.warmSpecForKind('claude', '/x/claude', { model: 'claude-opus-5-5' }, { cwd: '/p', permissions: 'auto', mcpConfigFile: '/tmp/m.json', resumeSessionId: 'abc' }) : null;
  if (spec) {
    assert.ok(spec.args.includes('--resume') && spec.args[spec.args.indexOf('--resume') + 1] === 'abc');
    assert.ok(!spec.args.includes('--no-session-persistence'));
    assert.ok(!spec.args.includes('--system-prompt') && !spec.args.includes('--tools'), 'a full session keeps Claude Code\'s own instructions and tools');
  }
  // A solo session: Akron's short instructions and the coding tools.
  const solo = cli.warmSpecForKind('claude', '/x/claude', { model: 'claude-opus-5-5' }, { cwd: '/p', permissions: 'auto', mcpConfigFile: '/tmp/m.json', systemPrompt: 'SHORT', tools: 'Bash,Read' });
  assert.strictEqual(solo.args[solo.args.indexOf('--system-prompt') + 1], 'SHORT');
  assert.strictEqual(solo.args[solo.args.indexOf('--tools') + 1], 'Bash,Read');
});

test('a one-off turn\'s session file is removed; others are left alone', () => {
  const ch = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-eph-'));
  try {
    const proj = path.join(ch, 'projects', '-p');
    fs.mkdirSync(proj, { recursive: true });
    const sid = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
    fs.writeFileSync(path.join(proj, `${sid}.jsonl`), JSON.stringify({ type: 'user', sessionId: sid }) + '\n');
    const other = '11111111-2222-3333-4444-555555555555';
    fs.writeFileSync(path.join(proj, `${other}.jsonl`), JSON.stringify({ type: 'user', sessionId: 'different' }) + '\n');
    assert.equal(cr.removeEphemeralSession(sid, { claudeHome: ch }), true);
    assert.ok(!fs.existsSync(path.join(proj, `${sid}.jsonl`)));
    assert.equal(cr.removeEphemeralSession(other, { claudeHome: ch }), false, 'the id inside must match');
    assert.ok(fs.existsSync(path.join(proj, `${other}.jsonl`)));
    assert.equal(cr.removeEphemeralSession('../../etc', { claudeHome: ch }), false, 'only session ids');
  } finally { fs.rmSync(ch, { recursive: true, force: true }); }
});
