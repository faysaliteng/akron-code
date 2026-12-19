'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46h scripted round 21 on 1.7.55 (5 Dec): a Cursor ~/.cursor/mcp.json with a comment and a
// trailing comma (Cursor accepts it) gave no row in Import & Migrate, so its servers could not be
// imported. The old settings.json reader also removed ",}" inside strings.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const importer = require('../electron/importer');
const { parseJsonc } = require('../electron/import-sources');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'akron-46h-jsonc-')); }

test('a Cursor mcp.json with comments and trailing commas is offered and imported', () => {
  const home = tmp();
  const target = tmp();
  fs.mkdirSync(path.join(home, '.cursor'));
  fs.writeFileSync(path.join(home, '.cursor', 'mcp.json'),
    '{\n  // my servers\n  "mcpServers": {\n    "pg": { "command": "npx", "args": ["pg-mcp", "postgres://u@h/db"] }, // db\n  },\n}\n');
  const scan = importer.scanExternalConfigs({ homeDir: home, cwd: tmp(), vsCodeSettingsPath: path.join(home, 'none.json'), targetDir: target });
  const row = scan.items.find((i) => i.id === 'cursor:mcp');
  assert.ok(row, 'Cursor row offered');
  assert.deepStrictEqual(row.names, ['pg']);
  importer.importExternalConfigs({ items: scan.items, selectedIds: ['cursor:mcp'], targetDir: target });
  const mcp = JSON.parse(fs.readFileSync(path.join(target, 'mcp.json'), 'utf8')).mcpServers;
  assert.deepStrictEqual(mcp.pg.args, ['pg-mcp', 'postgres://u@h/db']);
});

test('a Windsurf mcp_config.json with a comment is read too', () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, '.codeium', 'windsurf'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codeium', 'windsurf', 'mcp_config.json'), '{ /* w */ "mcpServers": { "w1": { "command": "w", }, }, }');
  const scan = importer.scanExternalConfigs({ homeDir: home, cwd: tmp(), vsCodeSettingsPath: path.join(home, 'none.json'), targetDir: tmp() });
  assert.deepStrictEqual(scan.items.find((i) => i.id === 'windsurf:mcp').names, ['w1']);
});

test('commas and comment marks inside strings are kept', () => {
  assert.deepStrictEqual(parseJsonc('{"a": "x,}", "b": "y, ]", "u": "https://h/p", "c": "/* no */", "l": [1, 2, /* end */ ],}'),
    { a: 'x,}', b: 'y, ]', u: 'https://h/p', c: '/* no */', l: [1, 2] });
  assert.strictEqual(importer.parseJsonc, parseJsonc);
  assert.throws(() => parseJsonc('{nope'));
});
