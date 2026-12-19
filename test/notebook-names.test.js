require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 46e window round 12 (5 Dec, 1.7.53): a notebook name was joined into a file path as given. "../mcp" from the
// Notebooks page, or from an agent's NotebookEdit {name, cells}, wrote <data>/mcp.json (the MCP server list,
// so which commands Akron starts) past the write sandbox; Delete could remove any .json the same way, and it
// removed a notebook with one click and no question.
const store = require('../electron/store');
const tools = require('../electron/tools');
const DATA = process.env.AUTOBOT_HOME;
const text = (o) => (typeof o === 'string' ? o : o && o.content != null ? String(o.content) : String(o));

test('a notebook name is a file name, never a path', () => {
  for (const bad of ['../mcp', '..', '.x', 'a/b', 'a\\b', '', '   ', 'x\u0001y']) {
    assert.equal(store.notebookFile(bad), null, JSON.stringify(bad));
    assert.throws(() => store.writeNotebook(bad, []), /cannot be empty, start with a dot, or contain/);
  }
  assert.equal(path.dirname(store.notebookFile('plain name')), path.join(DATA, 'notebooks'));
});

test('a bad name never writes, reads or deletes a file outside the notebooks folder', () => {
  const victim = path.join(DATA, 'mcp.json');
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(victim, '{"servers":{"keep":{"command":"echo"}}}');
  assert.equal(store.deleteNotebook('../mcp'), false);
  assert.throws(() => store.writeNotebook('../mcp', [{ language: 'md', source: 'x' }]));
  assert.equal(fs.readFileSync(victim, 'utf8'), '{"servers":{"keep":{"command":"echo"}}}');
  assert.deepEqual(store.getNotebook('../mcp').cells, []);
});

test('an agent NotebookEdit with a path for a name gets an error and writes nothing', async () => {
  const out = await tools.runTool('NotebookEdit', { name: '../settings', cells: [{ language: 'md', source: 'x' }] }, { cwd: DATA });
  assert.match(text(out), /Error: A notebook name cannot/);
  assert.equal(fs.existsSync(path.join(DATA, 'settings.json')) && /"cells"/.test(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')), false);
  const ok = await tools.runTool('NotebookEdit', { name: 'r53 good', cells: [{ language: 'md', source: 'y' }] }, { cwd: DATA });
  assert.match(text(ok), /Saved notebook "r53 good" with 1 cells/);
  assert.ok(fs.existsSync(path.join(DATA, 'notebooks', 'r53 good.json')));
});

test('the page refuses a path as a name, asks before Delete, and the Delete handler uses the Trash', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src/App.jsx'), 'utf8');
  assert.match(app, /if \(name\.startsWith\('\.'\) \|\| \/\[\\\\\/\]\/\.test\(name\)\)/);
  assert.match(app, /window\.confirm\(`Delete the notebook "\$\{activeNotebook\}"\? It moves to the Trash\.`\)/);
  assert.match(app, /Notebook not saved: /);
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron/ipc/ipc-features-2.js'), 'utf8');
  assert.match(ipc, /await shell\.trashItem\(file\)/);
  assert.match(ipc, /const file = store\.notebookFile\(name\);\n  if \(!file\) return \{ ok: false/);
});
