'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F20 (5 Dec 2026, round 27): Claude Code's own check-in ("The user hasn't heard from you in a while — say in
// a few words what you're doing, then continue.") ended the turn on a one-line status. Akron now sees that in the
// session log and asks once, in the same live session, for the rest.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ck = require('../electron/claude-checkin');

const NUDGE = { type: 'api-request-blob', sessionId: 's1', message: { role: 'system', content: [{ type: 'text', text: "The user hasn't heard from you in a while — say in a few words what you're doing, then continue." }] } };
const toolResult = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } };
const status = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: "I filled in the three fields; I'm writing up the result now." }], stop_reason: 'end_turn' } };
const prompt = { type: 'user', message: { role: 'user', content: 'Fill the form and read it back.' } };
const toolCall = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'mcp__akron__ext_browser', input: {} }] } };

test('F20: a turn that ended on the reply to the check-in is caught; ordinary endings are not', () => {
  assert.equal(ck.endedOnCheckInReply([prompt, toolCall, toolResult, NUDGE, { type: 'api-request' }, { type: 'data-flow-records' }, status]), true);
  assert.equal(ck.endedOnCheckInReply([prompt, toolCall, toolResult, status]), false, 'no check-in');
  assert.equal(ck.endedOnCheckInReply([prompt, NUDGE, toolCall, toolResult, status]), false, 'the check-in was earlier, the model went on working');
  assert.equal(ck.endedOnCheckInReply([prompt, toolCall, toolResult, NUDGE, toolCall]), false, 'it answered with a tool call');
  assert.equal(ck.endedOnCheckInReply([]), false);
  const other = { ...NUDGE, message: { role: 'system', content: 'Some other reminder.' } };
  assert.equal(ck.endedOnCheckInReply([prompt, toolCall, toolResult, other, status]), false, 'only that check-in');
});

test('F20: the session log is found under CLAUDE_CONFIG_DIR by cwd, read from the tail, and doubt means no', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-'));
  const proj = path.join(dir, 'projects', ck.projectSlug('/Users/Shared/video-tip'));
  assert.ok(proj.endsWith(`${path.sep}-Users-Shared-video-tip`));
  fs.mkdirSync(proj, { recursive: true });
  const lines = [prompt, toolCall, toolResult, NUDGE, status].map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(proj, 'abc-123.jsonl'), 'x'.repeat(5000) + '\n' + lines);
  const env = { CLAUDE_CONFIG_DIR: dir };
  assert.equal(ck.turnEndedOnCheckIn('abc-123', '/Users/Shared/video-tip', { env, bytes: 2048 }), true, 'tail read');
  assert.equal(ck.turnEndedOnCheckIn('abc-123', '/elsewhere', { env }), true, 'found by scanning projects');
  assert.equal(ck.turnEndedOnCheckIn('nope', '/Users/Shared/video-tip', { env }), false);
  assert.equal(ck.turnEndedOnCheckIn('../etc', '/x', { env }), false, 'no path tricks');
  assert.equal(ck.turnEndedOnCheckIn('', '/x', { env }), false);
});

test('F20: the go-on is only for a short one-paragraph reply, and the runner holds the settle while it looks', () => {
  assert.equal(ck.looksLikeCheckInReply("I filled in the three fields; I'm writing up the result now."), true);
  assert.equal(ck.looksLikeCheckInReply('Writing it up now.\n\n| Field | Value |\n|---|---|'), false, 'round 28: the answer came too');
  assert.equal(ck.looksLikeCheckInReply('x'.repeat(401)), false);
  assert.equal(ck.looksLikeCheckInReply(''), false);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.ok(src.includes("if (state.checkInPending) return;"), 'nothing settles while the log is read');
  assert.ok(src.includes("if (!state.boundarySeen) state.checkInSkipResults = 1;"), "the first turn's late result is skipped");
  assert.match(ck.CONTINUE_TEXT, /^Go on: finish the task and give me your full answer now\./);
});

// End to end through runCliTurn with a fake `claude` that keeps a session log like Claude Code's: on the first
// message it streams a short status reply and writes the check-in and that reply to its log 200 ms later (the race
// seen in round 28); on Akron's go-on it streams the answer.
test('F20 end to end: Akron asks once, the answer arrives in the same turn; a full answer is left alone', async () => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-checkin-e2e-'));
  const prevHome = process.env.AUTOBOT_HOME;
  const prevCfg = process.env.CLAUDE_CONFIG_DIR;
  process.env.AUTOBOT_HOME = path.join(TMP, 'autobot');
  process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude-home');
  const cliRunner = require('../electron/cli-runner');
  const bin = path.join(TMP, 'claude');
  const log = path.join(TMP, 'stdin.log');
  fs.writeFileSync(bin, [
    '#!/usr/bin/env node',
    'const fs = require("fs"), path = require("path");',
    'const args = process.argv.slice(2);',
    'const SID = "sess-" + process.pid;',
    'const dir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", path.resolve(process.cwd()).replace(/[^A-Za-z0-9]/g, "-"));',
    'fs.mkdirSync(dir, { recursive: true });',
    'const logf = path.join(dir, SID + ".jsonl");',
    'const put = (o) => fs.appendFileSync(logf, JSON.stringify(o) + "\\n");',
    'const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
    'const say = (text, done) => { out({ type: "system", subtype: "init", session_id: SID });',
    '  out({ type: "stream_event", event: { type: "message_start", message: { model: "claude-sonnet-5-5" } } });',
    '  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });',
    '  out({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { input_tokens: 3, output_tokens: 2 } } });',
    '  setTimeout(done, 200); };',
    'let buf = "";',
    'process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;',
    '  const content = String(JSON.parse(line).message.content || "");',
    '  fs.appendFileSync(process.env.STDIN_LOG, content.slice(0, 40).replace(/\\n/g, " ") + "\\n");',
    '  if (content.startsWith("Go on: finish")) { put({ type: "user", message: { role: "user", content } });',
    '    say("Name: Round 27, size: large, onion: ticked.", () => { put({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Name: Round 27, size: large, onion: ticked." }] } }); out({ type: "result", result: "x" }); }); continue; }',
    '  const long = content.includes("LONG");',
    '  const text = long ? "Writing it up now.\\n\\n| Field | Value |\\n|---|---|\\n| Name | Round 28 |" : "I filled in the three fields; I am writing up the result now.";',
    '  put({ type: "user", message: { role: "user", content } });',
    '  put({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "mcp__akron__ext_browser", input: {} }] } });',
    '  put({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });',
    '  say(text, () => { put({ type: "api-request-blob", message: { role: "system", content: [{ type: "text", text: "The user hasn\\u2019t heard from you in a while \\u2014 say in a few words what you\\u2019re doing, then continue." }] } });',
    '    put({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });',
    '    setTimeout(() => out({ type: "result", result: text }), 100); });',
    '} });',
    'process.stdin.on("end", () => process.exit(0));',
  ].join('\n'), { mode: 0o755 });
  process.env.STDIN_LOG = log;
  const provider = { transport: 'cli', cliKind: 'claude', cliBin: bin, model: 'claude-sonnet-5-5' };
  try {
    const r1 = await cliRunner.runCliTurn({ provider, messages: [{ role: 'user', content: 'Fill the form and read it back.' }], cwd: TMP, permissions: 'auto', conversationId: 'ck-1' });
    assert.match(r1.content, /I am writing up the result now\.[\s\S]*Name: Round 27, size: large, onion: ticked\./, 'the status line and then the answer');
    const sent = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(sent.length, 2, `one prompt and one go-on: ${JSON.stringify(sent)}`);
    assert.match(sent[1], /^Go on: finish the task/);
    // The same live session takes the next turn normally (the first turn's late result was not taken for it).
    const r2 = await cliRunner.runCliTurn({ provider, messages: [{ role: 'user', content: 'Fill the form and read it back.' }, { role: 'assistant', content: r1.content }, { role: 'user', content: 'LONG please' }], cwd: TMP, permissions: 'auto', conversationId: 'ck-1' });
    assert.match(r2.content, /\| Name \| Round 28 \|/);
    const sent2 = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(sent2.length, 3, `a reply that carries the answer gets no go-on: ${JSON.stringify(sent2)}`);
  } finally {
    cliRunner.disposeAllCliSessions('test');
    if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome;
    if (prevCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevCfg;
    delete process.env.STDIN_LOG;
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  }
});
