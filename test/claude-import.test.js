'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Import Claude Code conversations (owner, 2 Dec 2026, from Grok Build's
// "Import your Claude Code conversations"). Fixture sessions in a temp folder
// only: the real ~/.claude and ~/.autobot are never read or written here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ci = require('../electron/claude-import');

const SID = '11111111-2222-3333-4444-555555555555';
const at = (s) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();
const line = (o) => JSON.stringify(o);

function fixtureHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ccimport-'));
  const proj = path.join(home, 'projects', '-Users-test-notes');
  fs.mkdirSync(proj, { recursive: true });
  const base = { sessionId: SID, cwd: '/Users/test/notes', gitBranch: 'main', version: '2.1.334' };
  const rows = [
    { type: 'api-request', requestId: 'r1' },
    { type: 'mode', mode: 'default' },
    { ...base, type: 'user', uuid: 'u1', timestamp: at(0), message: { role: 'user', content: 'Write hello.py that prints hi, then run it.' } },
    { ...base, type: 'assistant', uuid: 'a1', timestamp: at(2), message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'secret reasoning' }] } },
    { ...base, type: 'assistant', uuid: 'a2', timestamp: at(3), message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: "I'll write the file." }] } },
    { ...base, type: 'assistant', uuid: 'a3', timestamp: at(4), message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: '/Users/test/notes/hello.py', content: 'print("hi")\n' } }] } },
    { ...base, type: 'user', uuid: 'u2', timestamp: at(5), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'File created' }] } },
    { ...base, type: 'assistant', uuid: 'a4', timestamp: at(6), message: { id: 'm2', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'python3 hello.py' } }] } },
    { ...base, type: 'user', uuid: 'u3', timestamp: at(8), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'hi' }], is_error: false }] } },
    { ...base, type: 'assistant', uuid: 'a5', timestamp: at(9), message: { id: 'm3', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done: it printed `hi`.' }] } },
    { ...base, type: 'user', uuid: 'u4', timestamp: at(10), isMeta: true, message: { role: 'user', content: 'Caveat: meta' } },
    { ...base, type: 'user', uuid: 'u5', timestamp: at(11), message: { role: 'user', content: '<command-name>/clear</command-name>' } },
    { ...base, type: 'assistant', uuid: 's1', timestamp: at(12), isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'sub-agent thread' }] } },
    { ...base, type: 'attachment', uuid: 'q1', timestamp: at(15), attachment: { type: 'queued_command', prompt: 'also add a docstring', commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true } },
    { ...base, type: 'attachment', uuid: 'q2', timestamp: at(16), attachment: { type: 'queued_command', prompt: '<task-notification>bg done</task-notification>', commandMode: 'task-notification', origin: { kind: 'task-notification', producer: 'session-task' } } },
    { ...base, type: 'attachment', uuid: 'q3', timestamp: at(17), attachment: { type: 'queued_command', prompt: 'Background command finished (exit code 0)', commandMode: 'task-notification', origin: { kind: 'task-notification' } } },
    { ...base, type: 'user', uuid: 'u6', timestamp: at(20), message: { role: 'user', content: [{ type: 'text', text: 'Now make it print the date too.' }, { type: 'image', source: {} }] } },
    { ...base, type: 'assistant', uuid: 'a6', timestamp: at(22), message: { id: 'm4', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id: 'toolu_3', name: 'Bash', input: { command: 'false' } }] } },
    { ...base, type: 'user', uuid: 'u7', timestamp: at(23), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_3', content: 'exit 1', is_error: true }] } },
    { type: 'custom-title', customTitle: 'Hello script', sessionId: SID },
  ];
  fs.writeFileSync(path.join(proj, SID + '.jsonl'), rows.map(line).join('\n') + '\n{"torn":');
  // A file with nothing but bookkeeping is not a conversation.
  fs.writeFileSync(path.join(proj, 'empty.jsonl'), line({ type: 'api-request' }) + '\n');
  return home;
}

test('one Claude Code session becomes one Akron conversation in Akron\'s own shape', () => {
  const home = fixtureHome();
  const files = ci.findSessionFiles(home);
  assert.equal(files.length, 2);
  const conv = ci.parseSession(files.find((f) => f.file.endsWith(SID + '.jsonl')).file);
  assert.equal(conv.id, 'cc_' + SID);
  assert.equal(conv.title, 'Hello script', 'the custom title wins');
  assert.equal(conv.cwd, '/Users/test/notes');
  assert.equal(conv.model, 'claude-sonnet-5-5', 'the last model used');
  assert.deepEqual(conv.messages.map((m) => m.role), ['user', 'assistant', 'user', 'user', 'assistant']);
  const [u1, a1, q1, u2, a2] = conv.messages;
  assert.equal(q1.content, 'also add a docstring', 'a message typed while the agent worked is a user turn');
  assert.equal(u1.content, 'Write hello.py that prints hi, then run it.');
  assert.equal(a1.content, "I'll write the file.\n\nDone: it printed `hi`.");
  assert.doesNotMatch(JSON.stringify(conv), /secret reasoning|sub-agent thread|Caveat: meta|command-name|bg done|Background command finished/, 'thinking, sub-agent threads, meta, slash-command noise and task notifications stay out');
  assert.deepEqual(a1.tools.map((t) => [t.name, t.status, t.result]), [['Write', 'done', 'File created'], ['Bash', 'done', 'hi']]);
  assert.equal(a1.tools[0].args.file_path, '/Users/test/notes/hello.py');
  assert.equal(a1.tools[1].durationMs, 2000);
  assert.equal(u2.content, 'Now make it print the date too.\n\n[1 image not imported]');
  assert.equal(a2.tools[0].status, 'error');
  assert.equal(a2.importedFrom, 'claude-code');
  assert.deepEqual(conv.messages.map((m) => m.id), [0, 1, 2, 3, 4].map((i) => `cc_${SID}_${i}`));
  assert.equal(conv.importedFrom.tool, 'claude-code');
  assert.equal(conv.importedFrom.sessionId, SID);
  assert.equal(conv.importedFrom.gitBranch, 'main');
  assert.equal(conv.updatedAt, Date.parse(at(22)));
});

test('scan lists sessions and says which are new, imported or changed; import skips unchanged ones', () => {
  const home = fixtureHome();
  const id = 'cc_' + SID;
  let rows = ci.scan({ home });
  assert.equal(rows.length, 1, 'the bookkeeping-only file is not offered');
  assert.equal(rows[0].state, 'new');
  assert.equal(rows[0].turns, 3);
  assert.equal(rows[0].title, 'Hello script');
  const first = ci.importSessions({ home });
  assert.equal(first.length, 1);
  const known = { [id]: first[0].importedFrom.mtimeMs };
  rows = ci.scan({ home, known });
  assert.equal(rows[0].state, 'imported');
  assert.equal(ci.importSessions({ home, known }).length, 0, 'nothing changed, nothing re-imported');
  assert.equal(ci.importSessions({ home, known, ids: [id] }).length, 1, 'asking for it by id imports it again');
  rows = ci.scan({ home, known: { [id]: 1 } });
  assert.equal(rows[0].state, 'changed');
});

test('long tool output is cut, a missing ~/.claude gives an empty list, and the module never writes', () => {
  const home = fixtureHome();
  const file = ci.findSessionFiles(home).find((f) => f.file.endsWith(SID + '.jsonl')).file;
  const big = fs.readFileSync(file, 'utf8').replace('"File created"', JSON.stringify('x'.repeat(30000)));
  fs.writeFileSync(file, big);
  const conv = ci.parseSession(file);
  const r = conv.messages[1].tools[0].result;
  assert.ok(r.length < 2200 && /28000 more characters not imported/.test(r));
  assert.deepEqual(ci.scan({ home: path.join(home, 'nope') }), []);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'claude-import.js'), 'utf8');
  assert.doesNotMatch(src, /writeFileSync|appendFileSync|rmSync|unlinkSync|renameSync/);
  assert.equal(ci.claudeHome({ CLAUDE_CONFIG_DIR: '/x/y' }), '/x/y');
});

test('the app wiring: IPC handlers, preload bridge, sidebar merge and the banner', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const ipc = require('./helpers/split-src').readSplit('electron/ipc/ipc-features.js');
  for (const ch of ['claudeImportPending', 'claudeImportScan', 'claudeImportRun']) {
    assert.match(ipc, new RegExp(`ipcMain\\.handle\\('autobot:${ch}'`), ch);
    assert.match(read('electron/preload.js'), new RegExp(`${ch}: \\(`), ch);
  }
  assert.match(ipc, /await sessionDb\.upsertConversation\(c\)/);
  assert.match(ipc, /broadcast\(\{ type: 'conversations-imported', conversations: convs, source: 'claude-code' \}\)/);
  assert.match(read('src/hooks/useAutobotEventStream.js'), /case 'conversations-imported':/);
  const banner = read('src/components/chat/ClaudeImportBanner.jsx');
  assert.match(banner, /Import your Claude Code conversations/);
  assert.match(banner, /data-testid="cc-import-go"/);
  assert.match(read('src/App.jsx'), /<ClaudeImportBanner convs=\{convs\} setNotice=\{setNotice\} \/>/);
});

test('pendingCount uses file names and times only', () => {
  const home = fixtureHome();
  assert.equal(ci.pendingCount({ home }), 2, 'both files count before any import (the cheap check does not parse)');
  const known = {};
  for (const f of ci.findSessionFiles(home)) known[ci.convIdFor(path.basename(f.file, '.jsonl'))] = f.mtimeMs;
  assert.equal(ci.pendingCount({ home, known }), 0);
});

test('import records every file it checked, so a file without a conversation stops counting', () => {
  const home = fixtureHome();
  const seen = {};
  const convs = ci.importSessions({ home, seen });
  assert.equal(convs.length, 1);
  assert.equal(Object.keys(seen).length, 2);
  const known = { ...seen, [convs[0].id]: convs[0].importedFrom.mtimeMs };
  assert.equal(ci.pendingCount({ home, known }), 0);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/ClaudeImportBanner.jsx'), 'utf8'), /localStorage\.setItem\(SEEN_KEY/);
});

test('a huge session keeps its latest 300 messages, starting on a user turn, with a note', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ccimport-big-'));
  const proj = path.join(home, 'projects', '-x');
  fs.mkdirSync(proj, { recursive: true });
  const rows = [];
  for (let i = 0; i < 400; i++) {
    rows.push(line({ type: 'user', sessionId: 'big', cwd: '/x', timestamp: at(i % 50), message: { role: 'user', content: `question ${i}` } }));
    rows.push(line({ type: 'assistant', sessionId: 'big', cwd: '/x', timestamp: at(i % 50), message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }] } }));
  }
  fs.writeFileSync(path.join(proj, 'big.jsonl'), rows.join('\n'));
  const conv = ci.parseSession(path.join(proj, 'big.jsonl'));
  assert.equal(conv.messages.length, 301);
  assert.match(conv.messages[0].content, /the 500 earliest messages of this session were left out/);
  assert.equal(conv.messages[1].content, 'question 250');
  assert.equal(conv.messages[300].content, 'answer 399');
  assert.equal(conv.messages[300].id, 'cc_big_300');
});

test('long tool arguments are cut but paths and commands stay whole', () => {
  const home = fixtureHome();
  const file = ci.findSessionFiles(home).find((f) => f.file.endsWith(SID + '.jsonl')).file;
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"print(\\"hi\\")\\n"', JSON.stringify('y'.repeat(5000))));
  const t = ci.parseSession(file).messages[1].tools[0];
  assert.equal(t.args.file_path, '/Users/test/notes/hello.py');
  assert.ok(t.args.content.length < 1100 && /4000 more characters not imported/.test(t.args.content));
});

test('a session over the size budget drops old tool outputs, then old bulky arguments, newest kept whole', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ccimport-budget-'));
  const proj = path.join(home, 'projects', '-x');
  fs.mkdirSync(proj, { recursive: true });
  const rows = [];
  let k = 0;
  for (let i = 0; i < 20; i++) {
    rows.push(line({ type: 'user', sessionId: 'fat', cwd: '/x', timestamp: at(1), message: { role: 'user', content: `step ${i}` } }));
    for (let j = 0; j < 20; j++, k++) {
      rows.push(line({ type: 'assistant', sessionId: 'fat', cwd: '/x', timestamp: at(2), message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${k}`, name: 'Write', input: { file_path: `/x/f${k}.js`, content: 'z'.repeat(900) } }] } }));
      rows.push(line({ type: 'user', sessionId: 'fat', cwd: '/x', timestamp: at(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${k}`, content: 'r'.repeat(1900) }] } }));
    }
  }
  fs.writeFileSync(path.join(proj, 'fat.jsonl'), rows.join('\n'));
  const conv = ci.parseSession(path.join(proj, 'fat.jsonl'));
  assert.ok(JSON.stringify(conv.messages).length <= 800000 + 5000, 'within budget');
  const first = conv.messages[1].tools[0];
  const lastTools = conv.messages[conv.messages.length - 1].tools;
  const last = lastTools[lastTools.length - 1];
  assert.equal(first.result, '(output not imported)');
  assert.equal(first.args.file_path, '/x/f0.js');
  assert.equal(last.result.length, 1900, 'the newest output is whole');
  assert.equal(last.args.content.length, 900);
});

test('an imported chat works in its Claude Code folder; "Last run" never shows an estimate', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  // Since 1.7.58 the same line also keeps the folder of a chat made by Continue in chat (item 63).
  assert.match(read('src/App.jsx'), /if \(conv && conv\.cwd && \(\(conv\.importedFrom && conv\.importedFrom\.tool === 'claude-code'\) \|\| conv\.cwdFromTerminal\)\) \{ setSessionCwd\(conv\.cwd, targetId\); return; \}/);
  const hook = read('src/hooks/useAutobotEventStream.js');
  assert.match(hook, /localStorage\.setItem\('autobot:workspace:' \+ c\.id, JSON\.stringify\(c\.cwd\)\)/);
  assert.match(hook, /window\.autobot\.setWorkspace\(c\.id, c\.cwd\)/);
  assert.match(read('src/components/chat/EnvPanelView.jsx'), /if \(!streaming && \(!completion \|\| \(!tu && base && base\.estimated\)\)\) return null;/);
});

test('Settings > Migration has the same import, for when the banner was hidden', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/settings/MigrationWizard.jsx'), 'utf8');
  assert.match(src, /data-testid="cc-import-settings"/);
  // Hunt 59: it imports with the chats already here (`known`), never `known: {}` (that re-imported every
  // session and replaced chats continued in Akron).
  assert.match(src, /window\.autobot\.claudeImportRun\(\{ known \}\)/);
  assert.match(src, /<ClaudeConversationsRow setNotice=\{setNotice\} convs=\{convs\} \/>/);
});

// Owner's screenshot, 3 Dec 12:03: a second profile (empty resume registry) offered and
// imported 11 of Akron's own Claude CLI runs, titled "<system_instructions>…".
test("Akron's own CLI runs are never offered, and titles leave out tag blocks", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ccimport-own-'));
  const proj = path.join(home, 'projects', '-Users-test-evals');
  fs.mkdirSync(proj, { recursive: true });
  const own = 'aaaaaaaa-0000-0000-0000-000000000001';
  const mine = 'aaaaaaaa-0000-0000-0000-000000000002';
  const wrapped = '<system_instructions>\n<current_mode>Build mode: plan mode is OFF.</current_mode>\nYou are Akron Code…\n</system_instructions>\n\nAdd a CHANGELOG.md';
  fs.writeFileSync(path.join(proj, own + '.jsonl'), [
    line({ type: 'session-owner', sessionId: own }),
    line({ type: 'queue-operation', operation: 'enqueue', sessionId: own, content: wrapped }),
    line({ type: 'user', sessionId: own, cwd: '/Users/test/evals', timestamp: at(0), message: { role: 'user', content: wrapped } }),
    line({ type: 'assistant', sessionId: own, timestamp: at(1), message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Done.' }] } }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(proj, mine + '.jsonl'), [
    line({ type: 'user', sessionId: mine, cwd: '/Users/test/evals', timestamp: at(0), message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>context</system-reminder>' }, { type: 'text', text: 'Why does the build fail on Node 22?' }] } }),
    line({ type: 'assistant', sessionId: mine, timestamp: at(1), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Because…' }] } }),
  ].join('\n') + '\n');
  const files = ci.findSessionFiles(home).map((f) => path.basename(f.file, '.jsonl'));
  assert.deepEqual(files, [mine], "Akron's run is left out");
  assert.equal(ci.pendingCount({ home }), 1);
  const rows = ci.scan({ home });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Why does the build fail on Node 22?');
  assert.equal(ci.startedByAkron(path.join(proj, own + '.jsonl')), true);
  assert.equal(ci.startedByAkron(path.join(proj, mine + '.jsonl')), false);
  // The title helper on its own.
  assert.equal(ci.cleanTitle(wrapped, '/x/evals'), 'Add a CHANGELOG.md');
  assert.equal(ci.cleanTitle('<command-name>/clear</command-name>', '/Users/test/notes'), 'Claude Code in notes');
  assert.equal(ci.cleanTitle('x'.repeat(120)).length, 80);
  // A message that still carries the block (a resumed session) shows only what the user typed.
  const conv = ci.parseSession(path.join(proj, own + '.jsonl'));
  assert.equal(conv.messages[0].content, 'Add a CHANGELOG.md');
  assert.equal(conv.title, 'Add a CHANGELOG.md');
});

test('chats imported before the fix are repaired when the list loads, nothing deleted', async () => {
  const { pathToFileURL } = require('node:url');
  const { repairImportedChats } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'importedTitles.js')).href);
  const wrapped = '<system_instructions>\nYou are Akron Code…\n</system_instructions>\n\nFix the footer spacing';
  const ok = { id: 'c1', title: 'Normal chat', messages: [{ role: 'user', content: 'hi' }] };
  const bad = { id: 'cc_1', title: '<system_instructions> <current_mode>Build mode', cwd: '/Users/test/shop', importedFrom: { tool: 'claude-code' }, messages: [{ role: 'user', content: wrapped }, { role: 'assistant', content: 'Done' }] };
  const list = [ok, bad];
  const out = repairImportedChats(list);
  assert.equal(out.length, 2);
  assert.equal(out[0], ok, 'untouched chats stay the same object');
  assert.equal(out[1].title, 'Fix the footer spacing');
  assert.equal(out[1].messages[0].content, 'Fix the footer spacing');
  assert.equal(out[1].messages[1].content, 'Done');
  assert.equal(repairImportedChats([ok]).length, 1);
  const same = [ok];
  assert.equal(repairImportedChats(same), same, 'nothing to repair: the same list');
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /useState\(\(\) => repairImportedChats\(loadJSON\('autobot:convs', \[\]\)\)\)/);
});

test('Rescan clears the last import result, which described the old list (46h window round 9, 5 Dec)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/settings/MigrationWizard.jsx'), 'utf8');
  const btn = src.split('\n').find((l) => l.includes('className="btn-mini"') && l.includes('runScan'));
  assert.ok(btn, 'the Rescan button is in the wizard');
  assert.match(btn, /setResult\(null\);\s*runScan\(\)/);
});

test('the global ~/.claude/CLAUDE.md row says Akron already reads it, starts unticked, and the skip names the real file (46h window round 26, 5 Dec)', () => {
  const { scanExternalConfigs, importSelected } = require('../electron/importer');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-r26-'));
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-r26-akron-'));
  try {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# rules\n- short answers\n');
    const { items } = scanExternalConfigs({ homeDir: home, cwd: home, targetDir: target });
    const it = items.find((i) => i.id === 'claude:global-md');
    assert.equal(it.scope, 'live');
    assert.ok(it.notes.some((n) => /already reads this file in every chat/.test(n)));
    const r = importSelected({ selectedIds: ['claude:global-md'], homeDir: home, cwd: home, targetDir: target });
    const row = r.summary.find((s) => s.id === 'claude:global-md');
    assert.equal(row.added.length, 0);
    assert.equal(row.skipped[0].name, '~/.claude/CLAUDE.md');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/settings/MigrationWizard.jsx'), 'utf8');
    assert.match(src, /filter\(\(i\) => i\.scope !== 'live' && /, 'the page leaves it unticked');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test('a second press of Import while one runs is ignored (46h window round 27, 5 Dec)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/settings/MigrationWizard.jsx'), 'utf8');
  const fn = src.slice(src.indexOf('const applyImport'), src.indexOf('return (', src.indexOf('const applyImport')));
  assert.match(fn, /importing\.current\) return;/);
  assert.match(fn, /importing\.current = true;/);
  assert.match(fn, /finally \{\s*importing\.current = false;/);
});

test('a double click on Import imports once and keeps the first result (46h round 27, again on 1.7.53)', () => {
  // On 1.7.53 the first import had finished before the second press, so the press guard did not help: the
  // rescan ticked every row again and the second import replaced "Added 2" with "Added 0, skipped 22".
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/components/settings/MigrationWizard.jsx'), 'utf8');
  const fn = src.slice(src.indexOf('const applyImport'), src.indexOf('return (', src.indexOf('const applyImport')));
  assert.match(fn, /const ids = \[\.\.\.selectedRef\.current\];/, 'the press reads the ticks as they are now');
  assert.match(fn, /!ids\.length \|\| importing\.current\) return;/, 'nothing ticked: nothing happens');
  assert.match(fn, /await runScan\(res && res\.ok \? \{ untick: new Set\(ids\) \} : \{\}\);\n\s*\}\n\s*\} finally \{\s*importing\.current = false;/,
    'presses stay ignored until the rescan has unticked what was imported');
  assert.match(src, /i\.scope !== 'live' && !\(untick && untick\.has\(i\.id\)\)/);
  assert.match(src, /const setTicks = \(next\) => \{ selectedRef\.current = next; setSelected\(next\); \};/);
  // Rescan by hand still ticks everything (no untick set).
  assert.match(src, /onClick=\{\(\) => \{ setResult\(null\); runScan\(\); \}\}/);
});
