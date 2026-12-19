'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test of item 81, 4 Dec 13:16: Akron's terminal card showed the answer's markdown as written
// ("a count of **5**", `wc -l`). A terminal shows bold as bold and code in colour, without the marks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const src = fs.readFileSync(path.join(__dirname, '..', 'src/utils/agentTerminals.js'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', esbuild.transformSync(src, { format: 'cjs', target: 'node20' }).code)(mod, mod.exports);
const T = mod.exports;
const S = T.TERM_STYLE;
const plain = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
// What a card shows: the terminal's text with its tables drawn (item 81 F25), wide unless told.
const view = (k, cols) => T.drawTables(T.agentTerminalText(k, 'main'), cols);

test('bold and inline code show as styles, without their marks', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('m1', { type: 'delta', text: 'The sub-agent ran `wc -l` on `tip.test.js` and reported a count of **5**.\n' });
  T.feedAgentTerminal('m1', { type: 'done' });
  const raw = T.agentTerminalText('m1', 'main');
  assert.match(plain(raw), /The sub-agent ran wc -l on tip\.test\.js and reported a count of 5\.\r\n/);
  assert.ok(raw.includes(S.bold + '5'), 'the 5 is bold');
  assert.ok(raw.includes(S.cyan + 'wc -l'), 'the command is in colour');
});

test('marks split between two pieces still pair up', () => {
  T._resetAgentTerminals();
  for (const piece of ['a count of *', '*5*', '* and `w', 'c` done\n']) T.feedAgentTerminal('m2', { type: 'delta', text: piece });
  const raw = T.agentTerminalText('m2', 'main');
  assert.strictEqual(plain(raw), 'a count of 5 and wc done\r\n');
  assert.ok(raw.includes(S.bold + '5'));
});

test('fenced code, list stars and a lone mark stay as written; a mark held at the end is written at the next event', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('m3', { type: 'delta', text: '```js\nconst x = 2 ** 3; // `a`\n```\n* one item\nends with *' });
  T.feedAgentTerminal('m3', { type: 'tool', id: 'r', name: 'Read', args: { file_path: 'a.js' } });
  const text = plain(T.agentTerminalText('m3', 'main'));
  assert.ok(text.includes('```js\r\nconst x = 2 ** 3; // `a`\r\n```\r\n'), text);
  assert.ok(text.includes('* one item\r\n'));
  assert.ok(text.includes('ends with *'), 'the held star is written before the tool line');
});

test('an unclosed style ends at the end of its line', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('m4', { type: 'delta', text: 'open **bold\nnext line\n' });
  const raw = T.agentTerminalText('m4', 'main');
  const second = raw.split('\r\n')[1];
  assert.strictEqual(second, 'next line');
});

// Item 81 F24 (hand test 4 Dec, 13:40): a table showed as its markdown lines, columns ragged.
test('F24: a table is drawn with its columns lined up, the header bold and a rule under it', () => {
  T._resetAgentTerminals();
  const pieces = ['| Helper | Model | Answer |\n|---|', '---|---|\n| Reads `package.json` with Read | haiku | Version `1.0.0` |\n| Runs grep with Bash | sonnet | **3** |\n', '\nThe 3 is the number of lines.\n'];
  for (const p of pieces) T.feedAgentTerminal('t1', { type: 'delta', text: p });
  T.feedAgentTerminal('t1', { type: 'done' });
  const raw = view('t1');
  const lines = plain(raw).split('\r\n');
  assert.deepStrictEqual(lines.slice(0, 4), [
    'Helper                       │ Model  │ Answer',
    '─────────────────────────────┼────────┼──────────────',
    'Reads package.json with Read │ haiku  │ Version 1.0.0',
    'Runs grep with Bash          │ sonnet │ 3',
  ]);
  assert.strictEqual(lines[4], '');
  assert.strictEqual(lines[5], 'The 3 is the number of lines.');
  assert.ok(!plain(raw).includes('|---'), 'no dash row');
  assert.ok(raw.includes(S.bold + 'Helper'), 'the header is bold');
  assert.ok(raw.includes(S.cyan + 'package.json'), 'code in a cell is in colour');
  assert.ok(raw.includes(S.bold + '3'), 'bold in a cell');
});

test('F24: a table at the end of the words is drawn at the turn\'s end or the next call; other events leave it waiting', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('t2', { type: 'delta', text: 'Done:\n| a | b |\n| --- | ---: |\n| 1 | 22 |' });
  T.feedAgentTerminal('t2', { type: 'usage', tokens: 5 });
  assert.ok(!plain(view('t2')).includes('22'), 'still held after an event that writes nothing');
  T.feedAgentTerminal('t2', { type: 'delta', text: '\n| 333 | 4 |\n' });
  T.feedAgentTerminal('t2', { type: 'tool', id: 'x', name: 'Read', args: { file_path: 'f.js' } });
  const lines = plain(view('t2')).split('\r\n');
  assert.deepStrictEqual(lines.slice(0, 5), ['Done:', 'a   │ b', '────┼───', '1   │ 22', '333 │ 4']);
  T._resetAgentTerminals();
  T.feedAgentTerminal('t3', { type: 'delta', text: '| x | y |\n|---|---|\n| 1 | 2 |' });
  T.feedAgentTerminal('t3', { type: 'done' });
  assert.match(plain(view('t3')), /^x │ y\r\n──┼──\r\n1 │ 2\r\n── finished ──/);
});

test('F24: pipe lines that are not a table, and pipes inside a fence, stay as written', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('t4', { type: 'delta', text: '| just a line with **bold**\nnext\n```\n| a | b |\n|---|---|\n```\n' });
  T.feedAgentTerminal('t4', { type: 'done' });
  const text = plain(view('t4'));
  assert.ok(text.startsWith('| just a line with bold\r\nnext\r\n```\r\n| a | b |\r\n|---|---|\r\n```\r\n'), text);
  assert.strictEqual(T.mdTableText(['| a | b |', '|---|']), '| a | b |\n|---|\n', 'a dash row with another cell count is no table');
});

// Item 81 F25 (hand test 4 Dec, 13:50): in the side panel's card (about 46 columns) the table was
// wider than the card; each row wrapped and its last column fell onto the next line.
const HAND_TABLE = '| Helper | Model | Answer |\n|---|---|---|\n| Reads `package.json` with Read | haiku | Version `1.0.0` |\n| Runs `grep -c test tip.test.js` with Bash | sonnet | **3** |\n';

test('F25: the terminal keeps a table as a mark; a card draws it at its own width', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('w1', { type: 'delta', text: 'Both ran:\n' + HAND_TABLE + '\nDone.\n' });
  T.feedAgentTerminal('w1', { type: 'done' });
  const raw = T.agentTerminalText('w1', 'main');
  assert.ok(raw.includes(T.AGENT_TABLE_MARK) && !raw.includes('│'), 'the text holds the mark, not a drawn table');
  const wide = plain(view('w1', 80)).split('\r\n');
  assert.deepStrictEqual(wide.slice(0, 5), [
    'Both ran:',
    'Helper                                  │ Model  │ Answer',
    '────────────────────────────────────────┼────────┼──────────────',
    'Reads package.json with Read            │ haiku  │ Version 1.0.0',
    'Runs grep -c test tip.test.js with Bash │ sonnet │ 3',
  ]);
  const narrow = plain(view('w1', 46)).split('\r\n');
  assert.deepStrictEqual(narrow.slice(0, 10), [
    'Both ran:',
    'Helper  Reads package.json with Read',
    'Model   haiku',
    'Answer  Version 1.0.0',
    '─'.repeat(42),
    'Helper  Runs grep -c test tip.test.js with',
    '        Bash',
    'Model   sonnet',
    'Answer  3',
    '',
  ]);
  assert.strictEqual(narrow[10], 'Done.');
  assert.ok(narrow.every((l) => l.length <= 46), 'nothing wider than the card');
  const styled = view('w1', 46);
  assert.ok(styled.includes(S.bold + 'Helper' + S.reset), 'the header names are bold');
  assert.ok(styled.includes(S.cyan + 'package.json'), 'code in colour');
  assert.ok(styled.includes(S.bold + '3'), 'bold kept');
});

test('F25: row by row, a word longer than the card is cut and short rows keep their labels', () => {
  const text = T.mdTableText(['| Name | Path |', '|---|---|', '| a | ' + 'x'.repeat(30) + ' |', '| b |'], 20);
  assert.deepStrictEqual(plain(text).split('\n'), [
    'Name  a',
    'Path  ' + 'x'.repeat(14),
    '      ' + 'x'.repeat(14),
    '      xx',
    '─'.repeat(20),
    'Name  b',
    'Path',
    '',
  ]);
  assert.match(plain(T.mdTableText(['| a | b |', '|---|---|'], 3)), /^a │ b\n──┼──\n$/, 'a table with no rows stays a header');
});

test('F25: trimming an agent\'s long text never starts inside a table\'s mark', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('w2', { type: 'delta', text: 'x'.repeat(60000) + '\n' });
  T.feedAgentTerminal('w2', { type: 'delta', text: '| a |\n|---|\n| ' + 'y'.repeat(160000) + ' |\n' + 'z'.repeat(50000) + '\n' });
  const raw = T.agentTerminalText('w2', 'main');
  assert.ok(raw.length <= T.AGENT_TERMINAL_MAX, 'trimmed');
  assert.ok(!raw.includes('akron-table') && !raw.includes('%7C') && !raw.includes('\u0007'), 'no piece of a mark is left');
  assert.match(plain(view('w2', 80)), /^…\[earlier output not kept\]…\r\n\r\nz{50000}\r\n$/, 'it starts after the mark');
});

test('F25/F27: a card draws tables and breaks lines at its width, and again when its width changes', () => {
  const jsx = fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/AgentTerminals.jsx'), 'utf8');
  assert.match(jsx, /const out = wordWrap\(wrap, drawTables\(s, term\.cols\), term\.cols\);/);
  assert.match(jsx, /if \(wrap\.hold\) holdTimer = setTimeout\(\(\) => \{ holdTimer = null; term\.write\(wordWrap\(wrap, '', term\.cols, true\)\); \}, 120\);/, 'a held word is written a moment later if nothing follows');
  assert.match(jsx, /const drawAll = \(s\) => \{ clearTimeout\(holdTimer\); wrap\.col = 0; wrap\.hold = ''; return wordWrap\(wrap, drawTables\(s, term\.cols\), term\.cols, true\); \};/);
  assert.match(jsx, /term\.write\(drawAll\(first\)\)/);
  assert.match(jsx, /term\.write\(draw\(s\)\)/);
  assert.match(jsx, /if \(cols && term\.cols !== cols\) \{ clearTimeout\(redrawTimer\); redrawTimer = setTimeout\(redraw, 150\); \}/);
  assert.match(jsx, /if \(all\) \{ term\.reset\(\); term\.write\(drawAll\(all\)\); \}/, 'any width change draws the text again (F27), not only with a table');
  assert.match(jsx, /clearTimeout\(holdTimer\); if \(ro\) ro\.disconnect\(\);/);
});

// Item 81 F27 (hand test 4 Dec, 14:17): the agent's sentences broke mid-word at the card's edge.
const lines = (s) => plain(s).split('\r\n');
test('F27: an agent\'s sentence breaks between words at the card\'s width', () => {
  const text = 'The Haiku sub-agent got these counts by running \u001b[36mwc -l\u001b[0m with Bash. I didn\'t run the command myself for this request.\r\n';
  const st = { col: 0, hold: '' };
  const out = T.wordWrap(st, text, 46, true);
  const ls = lines(out);
  assert.deepStrictEqual(ls, [
    'The Haiku sub-agent got these counts by ',
    'running wc -l with Bash. I didn\'t run the ',
    'command myself for this request.',
    '',
  ]);
  assert.ok(ls.every((l) => l.length <= 46));
  assert.strictEqual(plain(out).replace(/ ?\r\n/g, ' ').trim(), plain(text).replace(/\r\n/g, '').trim(), 'nothing lost or added but the breaks');
  assert.ok(out.includes('\u001b[36mwc'), 'styles kept');
  assert.strictEqual(st.col, 0);
});

test('F27: a line that fills the card exactly never pushes its space onto the next line', () => {
  // Hand test 14:27: "…exactly as wc printed them." filled the card; the next line read " Do not modify anything."
  const st = { col: 0, hold: '' };
  const first = 'Report both line counts exactly as wc printed them.'; // 51 characters
  const out = T.wordWrap(st, `${first} Do not modify anything.\r\n`, first.length, true);
  assert.deepStrictEqual(lines(out), [first, 'Do not modify anything.', '']);
});

test('F27: a word split between two pieces is held, not broken at the edge', () => {
  const st = { col: 0, hold: '' };
  let out = T.wordWrap(st, 'I didn\'t run the command myself for t', 38);
  assert.strictEqual(st.hold, 't', 'the start of a word waits');
  assert.strictEqual(plain(out), 'I didn\'t run the command myself for ');
  out += T.wordWrap(st, 'his request.\r\n', 38);
  assert.deepStrictEqual(lines(out), ['I didn\'t run the command myself for ', 'this request.', '']);
  // Nothing more comes: the card writes the held word as it is.
  const st2 = { col: 0, hold: '' };
  const a = T.wordWrap(st2, 'done in 3', 40);
  assert.strictEqual(plain(a + T.wordWrap(st2, '', 40, true)), 'done in 3');
});

test('F27: a word longer than a line, tables and command output keep the terminal\'s own breaks', () => {
  const st = { col: 0, hold: '' };
  const path = '/Users/someone/projects/tip-calc/tip.test.js'; // 44 characters
  const out = T.wordWrap(st, `       5 ${path}\r\n`, 30, true);
  assert.strictEqual(plain(out), `       5 ${path}\r\n`, 'longer than the card: left for the terminal to break');
  // A drawn table's lines (never wider than the card) pass through as they are.
  T._resetAgentTerminals();
  T.feedAgentTerminal('w7', { type: 'delta', text: '| File | Lines |\n|---|---|\n| `tip.test.js` | 5 |\n| `package.json` | 1 |\n' });
  T.feedAgentTerminal('w7', { type: 'done' });
  const drawn = T.drawTables(T.agentTerminalText('w7', 'main'), 46);
  assert.strictEqual(T.wordWrap({ col: 0, hold: '' }, drawn, 46, true), drawn);
  // Wide characters take two cells; escapes take none.
  const st3 = { col: 0, hold: '' };
  assert.deepStrictEqual(lines(T.wordWrap(st3, '漢字漢字 \u001b[1mbold\u001b[0m word', 12, true)), ['漢字漢字 ', 'bold word'], 'the four wide characters fill 8 of 12 cells, so "bold" goes on');
});
