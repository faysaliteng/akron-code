'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 66: a teammate keeps its own MEMORY.md (electron/teammate-memory.js): the ```memory block and
// the teammate_remember tool, the 16 KB cap with the oldest notes trimmed, no secrets. Temp
// AUTOBOT_HOME only; nothing in the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tm-mem-'));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const tm = require('../electron/teammates');
const M = require('../electron/teammate-memory');
const tools = require('../electron/teammate-tools');
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

test('parseReply: ops from ```memory blocks; the block leaves the reply', () => {
  const reply = 'All tests pass.\n\n```memory\nThe user likes tabs.\nappend: Build\n- pnpm test, then pnpm build\nreplace: People\n- Ana reviews PRs\nremove: Old plan\n```\n';
  const p = M.parseReply(reply);
  assert.strictEqual(p.found, true);
  assert.strictEqual(p.clean, 'All tests pass.');
  assert.deepStrictEqual(p.ops.map((o) => [o.mode, o.section, o.lines.length]), [['append', '', 1], ['append', 'Build', 1], ['replace', 'People', 1], ['remove', 'Old plan', 0]]);
  // "## Section" is shorthand for append; ~~~ fences work; text after the block stays.
  const q = M.parseReply('Hi.\n~~~memory\n## Preferences\n- short answers\n~~~\nBye.');
  assert.deepStrictEqual(q.ops, [{ mode: 'append', section: 'Preferences', lines: ['- short answers'] }]);
  assert.strictEqual(q.clean, 'Hi.\n\nBye.');
  // Other code blocks are left alone.
  const none = M.parseReply('```js\nconst memory = 1;\n```');
  assert.strictEqual(none.found, false);
  assert.strictEqual(none.clean, '```js\nconst memory = 1;\n```');
});

test('applyOps: append (no duplicates), replace, remove; sections kept in order', () => {
  const start = '# What Rae remembers\n- old note\n\n## Build\n- npm test\n\n## Old plan\n- ship Friday\n';
  const r = M.applyOps(start, [
    { mode: 'append', section: '', lines: ['The user likes tabs.', 'old note'] },
    { mode: 'append', section: 'build', lines: ['- npm test', 'then npm run build'] },
    { mode: 'replace', section: 'People', lines: ['Ana reviews PRs'] },
    { mode: 'remove', section: 'Old plan' },
  ]);
  assert.strictEqual(r.changed, true);
  assert.strictEqual(r.text, '# What Rae remembers\n- old note\n- The user likes tabs.\n\n## Build\n- npm test\n- then npm run build\n\n## People\n- Ana reviews PRs\n');
  assert.deepStrictEqual(r.summary, { added: 2, replaced: ['People'], removed: ['Old plan'], dropped: 0, trimmed: 0, sections: ['', 'Build'] });
  assert.strictEqual(M.summaryLine(r.summary), 'Memory updated: 2 notes added to the top part, Build; People rewritten; Old plan removed.');
  // Nothing new: unchanged, no line.
  const same = M.applyOps(r.text, [{ mode: 'append', section: 'Build', lines: ['npm test'] }]);
  assert.strictEqual(same.changed, false);
  assert.strictEqual(same.text, r.text);
  assert.strictEqual(M.summaryLine(same.summary), '');
  // replace and remove need a section; a heading inside a body cannot start a new section.
  assert.strictEqual(M.applyOps(start, [{ mode: 'replace', section: '', lines: ['x'] }]).changed, false);
  const h = M.applyOps(start, [{ mode: 'append', section: 'Build', lines: ['## Sneaky'] }]);
  assert.ok(!/^## Sneaky/m.test(h.text));
});

test('secrets never reach memory: the line is left out and said so', () => {
  const r = M.applyOps('# What Rae remembers\n', [{ mode: 'append', section: 'Keys', lines: ['api_key: abc123', 'password = hunter2hunter2', 'token: ghp_aaaaaaaaaaaaaaaaaaaaaaaa', 'The deploy uses the staging host.'] }]);
  assert.strictEqual(r.summary.dropped, 3);
  assert.ok(!/abc123|hunter2|ghp_/.test(r.text));
  assert.match(r.text, /## Keys\n- The deploy uses the staging host\.\n$/);
  assert.match(M.summaryLine(r.summary), /3 lines left out \(looked like a secret\)/);
  const all = M.applyOps('# What Rae remembers\n', [{ mode: 'append', lines: ['use sk-ant-REDACTEDREDACTEDREDACTED'] }]);
  assert.strictEqual(all.changed, false);
  assert.strictEqual(M.summaryLine(all.summary), 'Memory not changed: 1 line left out (looked like a secret).');
  // The shared redaction filter (electron/audit-stream.js) is used too.
  assert.strictEqual(M.isSecret('AKIAABCDEFGHIJKLMNOP'), true);
  assert.strictEqual(M.isSecret('The user prefers pnpm.'), false);
});

test('16 KB cap: the oldest notes go first, a note at the top says how many', () => {
  const lines = Array.from({ length: 400 }, (_, i) => `note ${String(i).padStart(3, '0')} ${'x'.repeat(40)}`);
  const r = M.applyOps('# What Rae remembers\n', [{ mode: 'append', section: 'Log', lines: lines.slice(0, 40) }]);
  let text = r.text;
  for (let i = 40; i < 400; i += 40) text = M.applyOps(text, [{ mode: 'append', section: 'Log', lines: lines.slice(i, i + 40) }]).text;
  assert.ok(Buffer.byteLength(text) <= M.MEMORY_CAP, `under the cap (${Buffer.byteLength(text)})`);
  assert.match(text, /^# What Rae remembers\n_\d+ older notes were trimmed \(last on \d{4}-\d{2}-\d{2}\) to keep this memory under 16 KB\._\n/);
  assert.ok(!text.includes('note 000 '), 'the oldest note went');
  assert.ok(text.includes('note 399 '), 'the newest note stayed');
  const n = Number(/^_(\d+) older/m.exec(text)[1]);
  const kept = (text.match(/^- note /gm) || []).length;
  assert.strictEqual(n + kept, 400, 'the note counts every trimmed line');
  // A small cap shows the trimming in the summary line.
  const long = (c) => c.repeat(100);
  const small = M.applyOps(`# M\n- ${long('a')}\n- ${long('b')}\n- ${long('c')}\n`, [{ mode: 'append', lines: [long('d')] }], { cap: 400 });
  assert.ok(Buffer.byteLength(small.text) <= 400);
  assert.ok(small.summary.trimmed >= 1);
  assert.ok(!small.text.includes(long('a')) && small.text.includes(long('d')), 'oldest out, newest in');
  assert.match(M.summaryLine(small.summary), /older notes? trimmed to stay under 16 KB/);
});

test('teammate_remember: lines, sections and modes, the log, refusals; the Settings edit still works', () => {
  const t = tm.create({ name: 'Rae' }).teammate;
  assert.match(tools.remember({ teammate: t.id, line: 'The user wants PRs small.' }), /^Saved to your memory \(MEMORY\.md\)\. Memory updated: 1 note added\.$/);
  assert.match(tools.remember({ teammate: t.id, section: 'Build', lines: ['pnpm test', 'pnpm build'] }), /2 notes added to Build/);
  assert.match(tools.remember({ teammate: t.id, section: 'Build', mode: 'replace', lines: ['bun test'] }), /Build rewritten/);
  assert.match(tools.remember({ teammate: t.id, section: 'Build', lines: ['bun test'] }), /Already in your memory/);
  assert.match(tools.remember({ teammate: t.id, mode: 'replace', lines: ['x'] }), /^Error: replace needs a "section"/);
  assert.match(tools.remember({ teammate: t.id }), /^Error: nothing to remember/);
  assert.match(tools.remember({ teammate: t.id, line: 'api_key: abc123' }), /^Error: that looks like a password/);
  assert.match(tools.remember({ teammate: t.id, section: 'Nope', mode: 'remove' }), /There is no section "Nope"/);
  const mem = tm.get(t.id).memory;
  assert.strictEqual(mem, '# What Rae remembers\n- The user wants PRs small.\n\n## Build\n- bun test\n');
  const log = M.updatesSince(t.id, 0);
  assert.strictEqual(log.length, 3);
  assert.ok(log.every((e) => e.source === 'tool' && /^Memory updated/.test(e.line)));
  assert.ok(tm.update(t.id, { memory: '# What Rae remembers\n- edited by hand\n' }).ok, 'the user can still edit it');
  assert.match(tm.directiveFor(tm.get(t.id)), /edited by hand/);
  const def = tools.DEFS.find((d) => d.name === 'teammate_remember');
  assert.deepStrictEqual(Object.keys(def.parameters.properties), ['teammate', 'line', 'lines', 'section', 'mode']);
  assert.match(def.description, /16 KB/);
});

test('applyReply: a teammate\'s ```memory block lands in its MEMORY.md and leaves the reply', () => {
  const t = tm.create({ name: 'Ola' }).teammate;
  const r = M.applyReply(t.id, 'Done.\n```memory\nappend: Preferences\n- Short replies.\n```', { source: 'reply' });
  assert.deepStrictEqual(r, { clean: 'Done.', line: 'Memory updated: 1 note added to Preferences.', changed: true, found: true });
  assert.match(tm.get(t.id).memory, /## Preferences\n- Short replies\.\n$/);
  assert.strictEqual(M.updatesSince(t.id, 0)[0].source, 'reply');
  const plain = M.applyReply(t.id, 'No block here.');
  assert.deepStrictEqual(plain, { clean: 'No block here.', line: '', changed: false, found: false });
  // The directive tells the teammate how; the check-in prompt asks for the block.
  const d = tm.directiveFor(tm.get(t.id));
  assert.match(d, /You keep your memory yourself/);
  assert.match(d, /```memory\nappend: Preferences\n- one short line\n```/);
  assert.match(tm.checkinPrompt(t), /```memory block/);
});
