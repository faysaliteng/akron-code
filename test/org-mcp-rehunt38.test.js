'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const op = require('../electron/org-policy');
const parity = require('../electron/parity');

let pol = null;
op._setClaimsSource(() => (pol ? { pol } : null));
const setPol = (p) => { pol = p; op.invalidate(); };
const POL = (o) => ({ v: 1, ...o });

test('Mcp tool refuses when mcp tool group disabled', async () => {
  setPol(POL({ disabled_tools: ['mcp'] }));
  let called = false;
  const r = await parity.HANDLERS.Mcp({ server: 'x', tool: 't' }, { mcpCallTool: async () => { called = true; return 'ok'; } });
  assert.equal(called, false);
  assert.equal(r.isError, true);
});

test('Mcp tool refuses connectors none and unlisted server, allows listed', async () => {
  let called = 0;
  const ctx = { mcpCallTool: async () => { called++; return 'ok'; } };
  setPol(POL({ connectors: 'none' }));
  assert.equal((await parity.HANDLERS.Mcp({ server: 'x', tool: 't' }, ctx)).isError, true);
  setPol(POL({ connectors: 'list', connector_list: ['y'] }));
  assert.equal((await parity.HANDLERS.Mcp({ server: 'x', tool: 't' }, ctx)).isError, true);
  assert.equal(called, 0);
  assert.equal(await parity.HANDLERS.Mcp({ server: 'y', tool: 't' }, ctx), 'ok');
  setPol(null);
  assert.equal(await parity.HANDLERS.Mcp({ server: 'x', tool: 't' }, ctx), 'ok');
});

test('enforceConnectedServers disconnects forbidden servers only', () => {
  const gone = [];
  const mcp = { servers: new Map([['x', { name: 'x' }], ['y', { name: 'y' }]]), disconnect: (id) => gone.push(id) };
  setPol(POL({ connectors: 'list', connector_list: ['y'] }));
  assert.deepEqual(op.enforceConnectedServers(mcp), ['x']);
  assert.deepEqual(gone, ['x']);
  setPol(null);
});
